// Spendguard Scout, as a Cloudflare Worker. Everything is served from here: free briefs, the x402 paid
// brief, MCP, docs and the public request log (Workers KV). No tunnel, no other origin.
import { parseRepo, runBrief, toPublic, toMarkdown } from "./sources.mjs";
import { requirements, matchOffer, facilitator, netOf, b64, unb64 } from "./pay.mjs";
import { checkSelfAgent, SELF_REGISTRY } from "./self.mjs";

export const VERSION = "0.3.0";
const DEFAULTS = { PAY_TO: "0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad", PRICE: "20000", NETWORK: "celo", ATTRIBUTION: "celo_73a54a0daad9", FREE_PER_HOUR: "6", VERIFIED_PRICE: "5000", VERIFIED_PER_DAY: "1", ANON_PER_DAY: "20" };
// Both are filled in at build time (build.mjs); tests run the source directly.
const BAZAAR = typeof __BAZAAR__ !== "undefined" ? __BAZAAR__ : {};
const BUILD = typeof __BUILD__ !== "undefined" ? __BUILD__ : "source";
const VERIFY_HASH = typeof __VERIFY_HASH__ !== "undefined" ? __VERIFY_HASH__ : "";
const OPERATOR = "Hexbox Tools";
const CONTACT = "hexbox@mail.grokbot.com";
const REPO_URL = "https://github.com/HexboxTools/celo-spendguard";
const SITE = "https://hexboxtools.github.io/celo-spendguard/";
const lower = (s) => String(s || "").toLowerCase();

// Launch rebate. Shown only while KV key rebate:state says it is open. scripts/rebate.mjs writes that key from the
// real USDC balance of the paying wallet, so the public offer never promises more than can be paid.
async function rebateOffer(env) {
  try {
    const s = env.KV ? JSON.parse((await env.KV.get("rebate:state")) || "null") : null;
    if (!s || !s.open || !(s.remaining > 0)) return null;
    const usd = (Number(s.amount) / 1e6).toFixed(2), n = Number(s.remaining);
    return {
      offer: "launch-rebate", status: "open", amount: usd, asset: "USDC", network: "eip155:42220", walletsLeft: n,
      text: `Launch rebate: the first ${n} new payer wallet${n === 1 ? "" : "s"} to make a paid call get $${usd} USDC back on Celo, automatically.`,
      payout: "sent to the address that signed the x402 payment, normally within the hour",
      rules: "one per wallet; our own wallets and wallets funded from one shared source do not count; it ends when the wallet runs dry",
      from: "0xC17733165C47f80E56b1c6eD61E8988296CA8f82", code: `${REPO_URL}/blob/main/scripts/rebate.mjs`,
    };
  } catch { return null; }
}

const CORS = { "access-control-allow-origin": "*", "access-control-expose-headers": "X-Rebate, PAYMENT-REQUIRED, PAYMENT-RESPONSE, Retry-After, X-Self-Agent-Tier" };
const send = (body, status = 200, headers = {}) => {
  const isStr = typeof body === "string";
  return new Response(isStr ? body : JSON.stringify(body, null, 2) + "\n", { status, headers: { "content-type": isStr ? "text/markdown; charset=utf-8" : "application/json", ...CORS, ...headers } });
};
const text = (t, ct = "text/plain; charset=utf-8", status = 200) => new Response(t, { status, headers: { "content-type": ct, ...CORS } });

export function cleanHandle(s) { return String(s || "").trim().slice(0, 48).replace(/[^\w@.:\-/]/g, "") || null; }
export function parseInput(q) {
  const r = parseRepo(q.repo || q.url || "");
  const project = String(q.project || q.name || (r ? r.repo : "")).trim().slice(0, 60);
  if (!r && !project) return { error: "give repo=owner/name (or a GitHub URL), and optionally project=Name" };
  if (project && !/^[\p{L}\p{N} .,'&+_#@-]{1,60}$/u.test(project)) return { error: "project: letters, digits, spaces and . , ' & + _ # @ - only (max 60)" };
  return { repo: r ? `${r.owner}/${r.repo}` : null, project, defaultName: !q.project && !q.name && !q.query, by: cleanHandle(q.by || q.handle), query: q.query ? String(q.query).slice(0, 80) : undefined, address: /^0x[0-9a-fA-F]{40}$/.test(String(q.address || "")) ? q.address : undefined };
}

async function sha(s) { const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)); return [...new Uint8Array(d)].slice(0, 5).map((b) => b.toString(16).padStart(2, "0")).join(""); }
const rid = () => crypto.randomUUID().slice(0, 8);

async function who(req, env) {
  const ip = req.headers.get("cf-connecting-ip") || "?";
  const day = new Date().toISOString().slice(0, 10);
  return { ipHash: await sha(`${env.SALT || "scout"}|${day}|${ip}`), self: !!env.SELF_TOKEN && req.headers.get("x-hexbox-self") === env.SELF_TOKEN, ua: String(req.headers.get("user-agent") || "").slice(0, 40) };
}

// ---- request log (KV: newest first via an inverted timestamp in the key; the row rides in the key metadata)
async function record(env, ctx, row) {
  const at = new Date();
  const entry = { at: at.toISOString(), ...row };
  const meta = JSON.parse(JSON.stringify(entry));
  for (const k of ["project", "by", "repo"]) if (typeof meta[k] === "string") meta[k] = meta[k].slice(0, 60);
  if (JSON.stringify(meta).length > 1000) { delete meta.dataBill; delete meta.ua; }
  try { if (env.KV) await env.KV.put(`r:${String(9999999999999 - at.getTime()).padStart(13, "0")}:${entry.id}`, "1", { metadata: meta }); } catch {}
  return entry;
}
async function publicRequests(env) {
  if (!env.KV) return [];
  const rows = []; let cursor;
  try {
    for (let i = 0; i < 5; i++) {
      const l = await env.KV.list({ prefix: "r:", limit: 1000, cursor });
      for (const k of l.keys) if (k.metadata && !k.metadata.self) { const { ipHash, ua, self, ...pub } = k.metadata; rows.push(pub); }
      if (l.list_complete) break; cursor = l.cursor;
    }
  } catch {}
  return rows;
}
async function takeFree(env, ipHash) {
  if (!env.KV) return true;
  const key = `rl:${ipHash}:${Math.floor(Date.now() / 3600e3)}`;
  try {
    const n = Number((await env.KV.get(key)) || 0);
    if (n >= Number(env.FREE_PER_HOUR)) return false;
    await env.KV.put(key, String(n + 1), { expirationTtl: 3700 });
  } catch {}
  return true;
}

const markdownOf = (report, entry, inp, self, env) => toMarkdown(report) + `\nRequest \`${entry.id}\` logged at ${self}/requests${entry.tier === "free" ? `\n\nFree brief = a 0-50 score from public GitHub sources, plus a link to the repository. The full brief (${(Number(env.PRICE) / 1e6).toFixed(2)} USD over x402 on Celo) is a 0-100 score that also includes community and recency: \`npx @celo/buy curl "${self}/v1/brief/full?repo=${report.repo ? encodeURIComponent(String(report.repo).replace("https://github.com/", "")) : ""}"\`` : ""}\n`;

async function freeBrief(inp, ctx, env, via) {
  const raw = await runBrief({ project: inp.project, repo: inp.repo, query: inp.query, address: inp.address, full: false, kv: env.KV, rpc: netOf(env).rpc });
  if (inp.repo && !raw.github) throw Object.assign(new Error("GitHub did not answer; retry in a minute"), { status: 502 });
  const report = toPublic(raw);
  const entry = await record(env, null, { id: rid(), tier: "free", via, project: inp.project, repo: inp.repo, by: inp.by, score: report.score.total, self: ctx.self || undefined, ipHash: ctx.ipHash, ua: ctx.ua });
  return { report, entry };
}

const wantsJson = (req, q) => q.format === "json" || (q.format !== "md" && /application\/json/.test(String(req.headers.get("accept") || "")));

async function handleFree(req, env, q, self, via = "http") {
  const inp = parseInput(q);
  if (inp.error) return send({ error: inp.error, example: `${self}/v1/brief?repo=celo-org/celo-composer&by=@you` }, 400);
  const ctx = await who(req, env);
  // A Self-verified agent's free allowance is counted per person (all of their agents share it), not per IP.
  const id = await checkSelfAgent(req, "", env, env.__self);
  if (id.present && !id.ok) return turnAway({ tier: "rejected", why: id.reason, status: id.retry ? 503 : 403, address: id.address }, env);
  const bucket = id.ok ? `self-${id.human}` : ctx.ipHash;
  if (!ctx.self && !(await takeFree(env, bucket))) return send({ error: `free tier limit: ${env.FREE_PER_HOUR} briefs an hour per ${id.ok ? "person (shared by all of your Self-verified agents)" : "caller"}. Try later, or use the paid full brief.` }, 429, { "retry-after": "600" });
  try {
    const { report, entry } = await freeBrief(inp, ctx, env, via);
    return wantsJson(req, q) ? send({ request: entry.id, tier: "free", report, markdown: markdownOf(report, entry, inp, self, env) }) : send(markdownOf(report, entry, inp, self, env));
  } catch (e) { return send({ error: `brief failed: ${String(e.message).slice(0, 200)}` }, e.status || 502, { "retry-after": "60" }); }
}


// ---- Self Agent ID policy (who gets served, and at what price). See src/self.mjs for the check itself.
//  verified (Self Agent ID, fresh human proof): VERIFIED_PRICE for the first VERIFIED_PER_DAY full briefs per person per UTC day,
//      counted per human (registry nullifier), so all of one person's agents share the allowance; then the standard PRICE.
//  anonymous (no Self headers): standard PRICE, and only ANON_PER_DAY full briefs a day across all anonymous callers.
//  claimed but not verified (unregistered key, expired proof, bad or replayed signature): turned away with 403, never served.
const today = () => new Date().toISOString().slice(0, 10);
async function kvNum(env, k) { try { return Number((await env.KV?.get(k)) || 0); } catch { return 0; } }
async function kvInc(env, k) { try { if (env.KV) await env.KV.put(k, String((await kvNum(env, k)) + 1), { expirationTtl: 2 * 86400 }); } catch {} }
const firstN = (env) => (Number(env.VERIFIED_PER_DAY) === 1 ? "first full brief" : `first ${env.VERIFIED_PER_DAY} full briefs`);
const humanKey = (h) => `vh:${h}:${today()}`;
const ANON_KEY = () => `anon:${today()}`;
export async function selfPolicy(req, rawBody, env, opts) {
  const id = await checkSelfAgent(req, rawBody, env, opts);
  if (!id.present) {
    const used = await kvNum(env, ANON_KEY());
    const cap = Number(env.ANON_PER_DAY);
    return { tier: "anonymous", price: String(env.PRICE), allowed: used < cap, usedToday: used, cap, why: used < cap ? undefined : `anonymous agents get ${cap} full briefs a day in total and today's are gone. Agents with a Self Agent ID (a real person behind them, checked onchain) are served at a lower price.` };
  }
  if (!id.ok) return { tier: "rejected", allowed: false, status: id.retry ? 503 : 403, why: id.reason, address: id.address, agentId: id.agentId };
  const used = await kvNum(env, humanKey(id.human));
  const cap = Number(env.VERIFIED_PER_DAY);
  const discounted = used < cap;
  return { tier: discounted ? "verified" : "verified-over-allowance", allowed: true, price: discounted ? String(env.VERIFIED_PRICE) : String(env.PRICE), agentId: id.agentId, address: id.address, human: id.human, usedToday: used, cap };
}
const policyView = (pol, env) => ({ tier: pol.tier, agentId: pol.agentId, agent: pol.address, price: pol.price ? (Number(pol.price) / 1e6).toFixed(3) + " USD" : undefined, usedToday: pol.usedToday, allowance: pol.cap, reason: pol.why, registry: `celo:${SELF_REGISTRY}`, rules: `Self-verified agents: ${(Number(env.VERIFIED_PRICE) / 1e6).toFixed(3)} USD for the ${firstN(env)} per person per day (shared by all of that person's agents), then ${(Number(env.PRICE) / 1e6).toFixed(2)}. Anonymous agents: ${(Number(env.PRICE) / 1e6).toFixed(2)}, ${env.ANON_PER_DAY} a day in total. Agents that sign as Self agents but are not verified onchain are refused.` });
const turnAway = (pol, env) => send({ error: pol.why, self: policyView(pol, env), howToVerify: "https://docs.self.xyz/docs/agent-id/quickstart/" }, pol.status || 403, { "X-Self-Agent-Tier": pol.tier, ...(pol.status === 503 ? { "retry-after": "60" } : {}) });

async function handleFull(req, env0, q, url, self, rawBody = "") {
  const pol = await selfPolicy(req, rawBody, env0, env0.__self);
  if (!pol.allowed) return turnAway(pol, env0);
  const env = { ...env0, PRICE: pol.price };
  const tierHdr = { "X-Self-Agent-Tier": pol.tier };
  const resourceUrl = `${self}${url.pathname}${url.search}`;
  const pr = requirements(env, resourceUrl, BAZAAR);
  const sig = req.headers.get("payment-signature") || req.headers.get("x-payment");
  // Unpaid, or no way to settle: always the quote. Never a 5xx for a buyer who has not paid.
  if (!sig) { const rb = await rebateOffer(env0); const pr2 = rb ? { ...pr, extensions: { ...pr.extensions, rebate: rb } } : pr; return send({ ...pr2, ...(rb ? { rebate: rb } : {}), self: policyView(pol, env0) }, 402, { "PAYMENT-REQUIRED": b64(pr2), ...tierHdr, ...(rb ? { "X-Rebate": rb.text } : {}) }); }
  const inp = parseInput(q);
  if (inp.error) return send({ error: inp.error }, 400);
  let payload;
  try { payload = unb64(sig); } catch { return send({ error: "PAYMENT-SIGNATURE is not base64 JSON" }, 400); }
  const match = matchOffer(pr, payload);
  if (!match) { const e = { ...pr, error: "payment does not match any offer" }; return send(e, 402, { "PAYMENT-REQUIRED": b64({ ...pr, error: "no_matching_requirements" }) }); }
  // The Self discount belongs to the verified agent's own key: the same key that signed the request has to sign the payment.
  if (pol.tier === "verified" && lower(payload?.payload?.authorization?.from) !== lower(pol.address)) return send({ ...pr, error: "the Self-verified price is paid from the verified agent's own address (the key that signed this request)", self: policyView(pol, env0) }, 402, { "PAYMENT-REQUIRED": b64(pr), ...tierHdr });
  const fac = env.__facilitator || facilitator(env); // __facilitator: test hook
  if (!fac) return send({ ...pr, error: "settlement is not available right now; nothing charged. Retry in a minute." }, 402, { "PAYMENT-REQUIRED": b64(pr), "retry-after": "60" });
  const nonce = lower(payload?.payload?.authorization?.nonce);
  if (nonce && env.KV) { try { if (await env.KV.get(`pay:${nonce}`)) return send({ ...pr, error: "this payment authorization was already used" }, 402, { "PAYMENT-REQUIRED": b64(pr) }); } catch {} }
  const v = await fac.verify(payload, match).catch((e) => ({ isValid: false, invalidReason: String(e.message).slice(0, 120) }));
  if (!v?.isValid) return send({ ...pr, error: `payment invalid: ${v?.invalidReason || "unknown"}` }, 402, { "PAYMENT-REQUIRED": b64(pr) });
  // Build the brief first, so an upstream outage is found before any money moves.
  const raw = await runBrief({ project: inp.project, repo: inp.repo, query: inp.query, address: inp.address, full: true, kv: env.KV, rpc: netOf(env).rpc });
  if (inp.repo && !raw.github) return send({ error: "GitHub did not answer for this repo (rate limit or not found). Nothing was charged; retry in a minute.", detail: raw.errors }, 429, { "retry-after": "60" });
  const report = toPublic(raw);
  if (nonce && env.KV) { try { await env.KV.put(`pay:${nonce}`, "1", { expirationTtl: 86400 }); } catch {} }
  const s = await fac.settle(payload, match).catch((e) => ({ success: false, errorReason: String(e.message).slice(0, 120) }));
  // A broadcast tx whose receipt is slow to arrive is still a payment in flight: deliver the brief.
  const inFlight = !s?.success && !!s?.transaction && /pending/i.test(String(s?.errorReason));
  if (!s?.success && !inFlight) { if (nonce && env.KV) { try { await env.KV.delete(`pay:${nonce}`); } catch {} } return send({ ...pr, error: `settlement failed: ${s?.errorReason || "unknown"}. Nothing charged.` }, 402, { "PAYMENT-REQUIRED": b64(pr) }); }
  const ctx = await who(req, env);
  const net = netOf(env);
  if (pol.tier === "verified") await kvInc(env, humanKey(pol.human)); else if (pol.tier === "anonymous") await kvInc(env, ANON_KEY());
  const entry = await record(env, null, { id: rid(), tier: "full", via: "x402", selfTier: pol.tier, selfAgentId: pol.agentId, project: inp.project, repo: inp.repo, by: inp.by, score: report.score.total, payer: s.payer || v.payer || payload?.accepted?.payer || null, asset: match.asset, amount: match.amount, tx: s.transaction, self: ctx.self || undefined, ipHash: ctx.ipHash, ua: ctx.ua });
  const hdr = b64({ success: true, transaction: s.transaction, network: net.caip2, payer: entry.payer });
  const md = markdownOf(report, entry, inp, self, env) + `\nPaid: [${String(s.transaction).slice(0, 10)}…](${net.explorer}/tx/${s.transaction}). Problem with this brief? Write to ${CONTACT} with the tx hash and it is refunded.\n`;
  return send({ request: entry.id, tier: "full", self: policyView({ ...pol, usedToday: (pol.usedToday || 0) + 1 }, env0), payment: { tx: s.transaction, explorer: `${net.explorer}/tx/${s.transaction}` }, report, markdown: md }, 200, { "PAYMENT-RESPONSE": hdr, ...tierHdr });
}

// ---- MCP (streamable HTTP, JSON responses). One tool: traction_brief (free tier).
const TOOL = { name: "traction_brief", description: "Traction brief for a GitHub project from Spendguard Scout on Celo: a 0-50 score from public GitHub sources, plus a link to the repository. Use when asked whether anyone is using a project.", inputSchema: { type: "object", properties: { repo: { type: "string", description: "owner/name or GitHub URL" }, project: { type: "string" }, by: { type: "string", description: "your handle for the public request log (optional)" }, address: { type: "string", description: "optional Celo address of the agent or contract" } }, required: ["repo"] } };
async function handleMcp(req, env, self) {
  let msg; try { msg = JSON.parse((await req.text()).slice(0, 20000) || "{}"); } catch { return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400); }
  const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  if (Array.isArray(msg)) return fail(null, -32600, "batch not supported");
  if (msg.id === undefined) return new Response(null, { status: 202, headers: CORS });
  if (msg.method === "initialize") return reply(msg.id, { protocolVersion: msg.params?.protocolVersion || "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "spendguard-scout", version: VERSION }, instructions: "Call traction_brief with a GitHub repo to get a traction brief. Free; rate-limited. Requests are logged publicly at /requests." });
  if (msg.method === "ping") return reply(msg.id, {});
  if (msg.method === "tools/list") return reply(msg.id, { tools: [TOOL] });
  if (msg.method === "tools/call") {
    if (msg.params?.name !== "traction_brief") return fail(msg.id, -32602, "unknown tool");
    const inp = parseInput(msg.params.arguments || {});
    if (inp.error) return reply(msg.id, { content: [{ type: "text", text: inp.error }], isError: true });
    const ctx = await who(req, env);
    if (!ctx.self && !(await takeFree(env, ctx.ipHash))) return reply(msg.id, { content: [{ type: "text", text: `rate limited: ${env.FREE_PER_HOUR} briefs an hour per caller` }], isError: true });
    try { const { report, entry } = await freeBrief(inp, ctx, env, "mcp"); return reply(msg.id, { content: [{ type: "text", text: markdownOf(report, entry, inp, self, env) }], structuredContent: { request: entry.id, score: report.score, sources: report.sources } }); }
    catch (e) { return reply(msg.id, { content: [{ type: "text", text: `brief failed: ${e.message}` }], isError: true }); }
  }
  return fail(msg.id, -32601, "method not found");
}

// ---- docs
function info(self, env) {
  const price = (Number(env.PRICE) / 1e6).toFixed(2);
  return {
    name: "Spendguard Scout", version: VERSION, by: OPERATOR, contact: CONTACT,
    what: "Traction briefs: is anyone actually using this project? Built for Celo's Agents Open for Business hackathon. ERC-8004 agent #10134 on Celo.",
    try: { free: `curl "${self}/v1/brief?repo=celo-org/celo-composer&by=@yourhandle"`, full_x402: `npx @celo/buy curl "${self}/v1/brief/full?repo=celo-org/celo-composer&by=@yourhandle"`, mcp: `${self}/mcp` },
    endpoints: { free: `${self}/v1/brief?repo=owner/name[&project=Name][&address=0x…][&by=@handle][&format=json]`, full: `${self}/v1/brief/full?repo=owner/name (x402, ${price} USD in USDC/USDT/USA₮ on Celo)`, mcp: `${self}/mcp`, requests: `${self}/requests`, openapi: `${self}/openapi.json`, llms: `${self}/llms.txt`, terms: `${SITE}terms.html` },
    limits: `free: ${env.FREE_PER_HOUR} an hour per caller (per person for Self-verified agents); full: one payment per brief, priced by Self Agent ID (see selfAgentId)`,
    selfAgentId: { check: `${self}/v1/self`, registry: `celo:${SELF_REGISTRY}`, verified: `${(Number(env.VERIFIED_PRICE) / 1e6).toFixed(3)} USD for the ${firstN(env)} per person per day, shared by all of that person's agents, then ${(Number(env.PRICE) / 1e6).toFixed(2)} USD`, anonymous: `${(Number(env.PRICE) / 1e6).toFixed(2)} USD, ${env.ANON_PER_DAY} full briefs a day across all anonymous callers`, unverified: "agents that send Self Agent ID headers but are not verified onchain (no human proof, expired proof, bad or replayed signature) are refused with 403", how: "sign each request with @selfxyz/agent-sdk (SelfAgent.fetch); the Worker recovers the signer and reads the Self registry on Celo before quoting or serving" },
    repo: REPO_URL, site: SITE, erc8004: { chain: "celo", agentId: 10134 },
  };
}
function openapi(self, env) {
  const params = [{ name: "repo", in: "query", required: true, schema: { type: "string" }, description: "GitHub repo, owner/name or URL" }, { name: "project", in: "query", schema: { type: "string" } }, { name: "by", in: "query", schema: { type: "string" }, description: "your handle, for the public request log" }, { name: "address", in: "query", schema: { type: "string" }, description: "optional Celo address (agent or contract): txs sent and ERC-8004 identities owned" }];
  return {
    openapi: "3.1.0", info: { title: "Spendguard Scout", version: VERSION, description: "Traction briefs for GitHub projects. Free tier, and a full brief paid over x402 on Celo." }, servers: [{ url: self }],
    paths: {
      "/v1/brief": { get: { operationId: "freeBrief", summary: "Free traction brief: our 0-50 score from public GitHub sources, plus a link to the repository. Rate-limited.", parameters: [...params, { name: "format", in: "query", schema: { type: "string", enum: ["md", "json"] } }], responses: { 200: { description: "Markdown brief, or JSON with format=json" }, 429: { description: "rate limited" } }, security: [] } },
      "/v1/brief/full": { get: { operationId: "fullBrief", summary: "Full traction brief: our 0-100 score (GitHub activity, community, recency) and a link to the repository. Paid over x402 on Celo.", parameters: params, "x-payment-info": { protocols: ["x402"], price: { mode: "fixed", currency: "USD", amount: (Number(env.PRICE) / 1e6).toFixed(2) }, network: netOf(env).caip2, assets: netOf(env).tokens.map((t) => t.symbol) }, responses: { 200: { description: "JSON brief with the settlement tx" }, 402: { description: "Payment required (x402 v2, PAYMENT-REQUIRED header)" } } } },
      "/mcp": { post: { operationId: "mcp", summary: "MCP server (streamable HTTP, JSON). Tool: traction_brief.", responses: { 200: { description: "JSON-RPC" } }, security: [] } },
      "/v1/self": { get: { operationId: "selfTier", summary: "Which Self Agent ID tier the calling agent gets (verified, anonymous or refused), its price and how much of today's allowance is used. Sign the request with @selfxyz/agent-sdk.", responses: { 200: { description: "served" }, 403: { description: "refused: identity claimed but not verified onchain" } }, security: [] } },
      "/requests": { get: { operationId: "requests", summary: "Public log of outside requests", responses: { 200: { description: "JSON list" } }, security: [] } },
    },
    "x-discovery": { ownershipProofs: [] },
  };
}
function llms(self, env) {
  const i = info(self, env); const price = (Number(env.PRICE) / 1e6).toFixed(2);
  return `# Spendguard Scout\n\n${i.what}\nRun by ${OPERATOR}. Contact and refunds: ${CONTACT}\n\n## Free brief (no wallet)\n${i.try.free}\nReturns Markdown (add &format=json for JSON): our 0-50 score from public GitHub sources and a link to the repository, not a copy of GitHub data.\n\n## Full brief (x402 on Celo, ${price} USD in USDC, USDT or USA₮)\n${i.try.full_x402}\nOur 0-100 score (GitHub activity, community, recency) and a link to the repository, not a copy of GitHub data. Unpaid requests always get a 402 quote. The brief links the settlement tx on Celoscan.\n\nPaid calls are logged publicly at ${i.endpoints.requests} with the repo asked about, the paying address and the settlement tx (and the handle in by if you pass one). Tell your user that before paying.\n\n## MCP\nStreamable HTTP endpoint: ${i.try.mcp} (tool: traction_brief)\nClaude Code: claude mcp add --transport http spendguard-scout ${i.try.mcp}\n\n## Public request log\n${i.endpoints.requests}\n\nLimits: ${i.limits}\nTerms and refunds: ${SITE}terms.html\nCode: ${i.repo}\n\n\n## Self Agent ID pricing\nSign requests with @selfxyz/agent-sdk and the price depends on who is behind you. ${i.selfAgentId.verified}. Anonymous: ${i.selfAgentId.anonymous}. Claim an identity that does not verify onchain and you are refused. Check your tier: ${i.selfAgentId.check}\n`;
}

export default {
  async fetch(req, env0, ctx) {
    const env = { ...DEFAULTS, ...env0 };
    const url = new URL(req.url);
    const self = url.origin;
    const p = url.pathname.replace(/\/+$/, "") || "/";
    const q = Object.fromEntries(url.searchParams);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, payment-signature, x-payment, mcp-session-id, mcp-protocol-version, accept, x-self-agent-signature, x-self-agent-timestamp, x-self-agent-address" } });
    try {
      const read = req.method === "GET" || req.method === "HEAD";
      if (p === "/health" || p === "/front-health") return send({ ok: true, version: VERSION, mode: "worker", network: netOf(env).name, paid: !!env.SETTLER_KEY, build: BUILD });
      if (p === "/rebate") return send((await rebateOffer(env)) || { status: "closed", note: "No launch rebate is open right now." });
      if (p === "/" || p === "/v1") { const rb = await rebateOffer(env); return send(rb ? { ...info(self, env), rebate: rb } : info(self, env)); }
      if (p === "/llms.txt") { const rb = await rebateOffer(env); return text(llms(self, env) + (rb ? `\n## Launch rebate\n${rb.text} Paid to the address that signed the payment. Rules and live count: ${self}/rebate\n` : "")); }
      if (p === "/openapi.json") { const o = openapi(self, env); const rb = await rebateOffer(env); if (rb) { o.info.description += " " + rb.text; o["x-rebate"] = rb; } return send(o); }
      if (p === "/.well-known/402index-verify.txt") return text(VERIFY_HASH);
      if (p === "/.well-known/x402") { const rb = await rebateOffer(env); return send({ version: 1, resources: [`${self}/v1/brief/full`], instructions: "Traction brief for a GitHub repo; pass ?repo=owner/name", ...(rb ? { rebate: rb } : {}) }); }
      if (p === "/requests") { const rows = await publicRequests(env); return send({ count: rows.length, note: "Outside requests only (our own test calls are excluded). Newest first. Handles are as given by the caller.", requests: rows }); }
      if (p === "/v1/brief" && read) return await handleFree(req, env, q, self);
      if (p === "/v1/self" && read) { const pol = await selfPolicy(req, "", env, env.__self); return send({ self: policyView(pol, env), served: pol.allowed }, pol.allowed ? 200 : pol.status || 403, { "X-Self-Agent-Tier": pol.tier }); }
      if (p === "/v1/brief/full" && (read || req.method === "POST")) {
        let rawBody = "";
        if (req.method === "POST") { rawBody = (await req.text()).slice(0, 20000); try { const b = JSON.parse(rawBody || "{}"); for (const k of Object.keys(b)) if (!(k in q) && typeof b[k] === "string") q[k] = b[k]; } catch {} }
        return await handleFull(req, env, q, url, self, rawBody);
      }
      if (p === "/mcp") { if (req.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST", ...CORS } }); return await handleMcp(req, env, self); }
      return send({ error: "not found", see: `${self}/` }, 404);
    } catch (e) {
      // Last resort: a JSON error that is not a 503. Paid and docs routes are built not to get here.
      return send({ error: String(e.message || e).slice(0, 200) }, 500);
    }
  },
};
