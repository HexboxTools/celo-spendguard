import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { b64 } from "../src/pay.mjs";

const mkKV = () => {
  const m = new Map();
  return {
    async get(k, t) { const v = m.get(k)?.v; return v == null ? null : t === "json" ? JSON.parse(v) : v; },
    async put(k, v, o) { m.set(k, { v, m: o?.metadata }); },
    async delete(k) { m.delete(k); },
    async list({ prefix }) { return { keys: [...m].filter(([k]) => k.startsWith(prefix)).sort().map(([name, x]) => ({ name, metadata: x.m })), list_complete: true }; },
  };
};
// GitHub and Hacker News stubs, so the tests run offline.
const realFetch = globalThis.fetch;
const stub = async (url) => {
  const u = String(url);
  const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (u.includes("api.github.com/repos/o/r/commits")) return J([{}, {}, {}]);
  if (u.includes("api.github.com/repos/o/r/contributors")) return J(new Array(12).fill({}));
  if (u.includes("api.github.com/repos/o/r/releases/latest")) return J({ tag_name: "v1", published_at: new Date().toISOString() });
  if (u.includes("api.github.com/repos/o/r/issues")) return J([{ pull_request: {} }, {}]);
  if (u.includes("api.github.com/repos/o/r")) return J({ html_url: "https://github.com/o/r", stargazers_count: 120, forks_count: 9, open_issues_count: 2, pushed_at: new Date().toISOString(), created_at: "2026-01-01T00:00:00Z" });
  if (u.includes("api.github.com/repos/o/limited")) return J({ message: "rate limit" }, 403);
  if (u.includes("api.github.com/search/repositories")) return J({ items: [] });
  if (u.includes("hn.algolia.com")) return J({ hits: [{ objectID: "1", title: "Show HN: r by o", points: 40, num_comments: 5, url: "https://github.com/o/r", created_at: "2026-11-01T00:00:00Z" }] });
  return J({}, 404);
};
test.before(() => { globalThis.fetch = stub; });
test.after(() => { globalThis.fetch = realFetch; });

const call = (path, env = {}, init = {}) => worker.fetch(new Request("https://scout.example" + path, { ...init, headers: { "cf-connecting-ip": "9.9.9.9", ...(init.headers || {}) } }), { KV: mkKV(), ...env }, {});

test("health, docs and discovery are served from the worker", async () => {
  const h = await (await call("/health")).json();
  assert.equal(h.ok, true); assert.equal(h.mode, "worker");
  for (const p of ["/", "/llms.txt", "/openapi.json", "/.well-known/x402", "/requests"]) assert.equal((await call(p)).status, 200, p);
  const llms = await (await call("/llms.txt")).text();
  assert.match(llms, /scout\.example\/v1\/brief\/full/);
  assert.doesNotMatch(llms, /liveapps|\bAI\b|\bbot\b/i);
});

test("unpaid /v1/brief/full is always a 402 quote, with or without input, never a 5xx", async () => {
  for (const path of ["/v1/brief/full", "/v1/brief/full?repo=o/r", "/v1/brief/full?repo=%%%"]) {
    const r = await call(path);
    assert.equal(r.status, 402, path);
    const q = await r.json();
    assert.equal(q.x402Version, 2);
    assert.equal(q.accepts.length, 3);
    assert.equal(q.accepts[0].network, "eip155:42220");
    assert.equal(q.accepts[0].amount, "20000");
    assert.equal(q.accepts[0].payTo, "0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad");
    assert.ok(r.headers.get("payment-required"));
  }
  assert.equal((await call("/v1/brief/full?repo=o/r", {}, { method: "POST" })).status, 402);
});

test("free brief: markdown, json, rate limit, bad input, upstream rate limit", async () => {
  const kv = mkKV();
  const env = { KV: kv, FREE_PER_HOUR: "2" };
  const get = (p) => worker.fetch(new Request("https://scout.example" + p, { headers: { "cf-connecting-ip": "8.8.8.8" } }), env, {});
  const md = await get("/v1/brief?repo=o/r&by=@tester");
  assert.equal(md.status, 200);
  assert.match(await md.text(), /Traction brief: r/);
  const js = await (await get("/v1/brief?repo=o/r&format=json")).json();
  assert.equal(js.tier, "free"); assert.equal(js.report.score.max, 50); assert.ok(js.report.score.total >= 0); assert.ok(js.report.sources.github); assert.equal(js.report.github, undefined); assert.equal(js.report.hackerNews, undefined);
  assert.equal((await get("/v1/brief?repo=o/r")).status, 429);
  assert.equal((await call("/v1/brief")).status, 400);
  const rows = (await (await worker.fetch(new Request("https://scout.example/requests"), env, {})).json()).requests;
  assert.equal(rows.length, 2); assert.equal(rows[0].by, null); assert.equal(rows[1].by, "@tester");
  assert.equal(rows[0].ipHash, undefined);
});

test("our own test calls (x-hexbox-self) stay out of the public log", async () => {
  const env = { KV: mkKV(), SELF_TOKEN: "s3cret" };
  await worker.fetch(new Request("https://scout.example/v1/brief?repo=o/r", { headers: { "x-hexbox-self": "s3cret" } }), env, {});
  // the header alone (without the Worker's secret) does nothing: it is public in the source
  await worker.fetch(new Request("https://scout.example/v1/brief?repo=o/r2", { headers: { "x-hexbox-self": "1", "cf-connecting-ip": "8.8.8.8" } }), env, {});
  const rows = (await (await worker.fetch(new Request("https://scout.example/requests"), env, {})).json()).requests;
  assert.equal(rows.length, 1);
  assert.match(rows[0].repo, /o\/r2$/);
});

test("the 402 quote describes what is sold (score and links), not a copy of GitHub or HN data", async () => {
  const r = await call("/v1/brief/full?repo=o/r");
  const pr = JSON.parse(Buffer.from(r.headers.get("payment-required"), "base64").toString());
  assert.match(pr.resource.description, /score/i);
  assert.doesNotMatch(pr.resource.description, /stats|contributors|releases|mentions/i);
});

test("health reports a build id", async () => {
  assert.ok((await (await call("/health")).json()).build);
});

test("MCP: initialize, tools/list, tools/call, GET is 405", async () => {
  const rpc = async (body) => (await call("/mcp", {}, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } })).json();
  assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })).result.serverInfo.name, "spendguard-scout");
  assert.equal((await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).result.tools[0].name, "traction_brief");
  const c = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "traction_brief", arguments: { repo: "o/r" } } });
  assert.match(c.result.content[0].text, /Traction brief/);
  assert.equal((await call("/mcp")).status, 405);
});

// ---- paid flow with a stub facilitator
const offer = async () => (await (await call("/v1/brief/full?repo=o/r")).json()).accepts[0];
const payment = async (nonce = "0xabc1") => { const o = await offer(); return b64({ x402Version: 2, accepted: o, payload: { authorization: { nonce, from: "0x1111111111111111111111111111111111111111" }, signature: "0x" } }); };
const okFac = { verify: async () => ({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), settle: async () => ({ success: true, transaction: "0x" + "cd".repeat(32), payer: "0x1111111111111111111111111111111111111111" }) };

test("paid flow: verified, settled, brief returned with the tx; replay refused", async () => {
  const env = { KV: mkKV(), __facilitator: okFac };
  const run = async () => worker.fetch(new Request("https://scout.example/v1/brief/full?repo=o/r&by=@payer", { headers: { "payment-signature": await payment() } }), env, {});
  const r = await run();
  assert.equal(r.status, 200);
  assert.ok(r.headers.get("payment-response"));
  const j = await r.json();
  assert.equal(j.tier, "full"); assert.equal(j.report.score.max, 100); assert.ok(j.report.sources.github); assert.equal(j.report.github, undefined); assert.equal(j.report.hackerNews, undefined); assert.match(j.markdown, /does not include a copy/);
  assert.match(j.markdown, /hexbox@mail\.grokbot\.com/);
  assert.equal((await run()).status, 402);
  const rows = (await (await worker.fetch(new Request("https://scout.example/requests"), env, {})).json()).requests;
  assert.equal(rows[0].tier, "full"); assert.equal(rows[0].tx, "0x" + "cd".repeat(32));
});

test("paid flow failures answer 402 or 429 with nothing charged, never 503", async () => {
  const bad = { verify: async () => ({ isValid: false, invalidReason: "insufficient_balance" }), settle: okFac.settle };
  const fail = { verify: okFac.verify, settle: async () => ({ success: false, errorReason: "boom" }) };
  const go = async (fac, repo = "o/r") => worker.fetch(new Request(`https://scout.example/v1/brief/full?repo=${repo}`, { headers: { "payment-signature": await payment("0x" + Math.random().toString(16).slice(2)) } }), { KV: mkKV(), __facilitator: fac }, {});
  assert.equal((await go(bad)).status, 402);
  const f = await go(fail); assert.equal(f.status, 402); assert.match((await f.json()).error, /Nothing charged/);
  const limited = await go(okFac, "o/limited"); assert.equal(limited.status, 429);
  assert.equal((await worker.fetch(new Request("https://scout.example/v1/brief/full?repo=o/r", { headers: { "payment-signature": "%%%" } }), { KV: mkKV() }, {})).status, 400);
  // no settler configured: still a quote, not a 5xx
  assert.equal((await worker.fetch(new Request("https://scout.example/v1/brief/full?repo=o/r", { headers: { "payment-signature": await payment() } }), { KV: mkKV() }, {})).status, 402);
});

test("in-flight settlement (tx broadcast, receipt slow) still delivers the brief", async () => {
  const pending = { verify: okFac.verify, settle: async () => ({ success: false, errorReason: "settlement_pending", transaction: "0x" + "ef".repeat(32) }) };
  const r = await worker.fetch(new Request("https://scout.example/v1/brief/full?repo=o/r", { headers: { "payment-signature": await payment("0xfeed") } }), { KV: mkKV(), __facilitator: pending }, {});
  assert.equal(r.status, 200);
});
