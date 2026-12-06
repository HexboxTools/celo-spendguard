// Self Agent ID policy: real EIP-191 signatures from throwaway keys, the registry read stubbed.
import test from "node:test";
import assert from "node:assert/strict";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import worker from "../src/index.mjs";
import { selfDigest, checkSelfAgent } from "../src/self.mjs";
import { b64 } from "../src/pay.mjs";

const mkKV = () => { const m = new Map(); return { async get(k) { return m.get(k)?.v ?? null; }, async put(k, v, o) { m.set(k, { v, m: o?.metadata }); }, async delete(k) { m.delete(k); }, async list({ prefix }) { return { keys: [...m].filter(([k]) => k.startsWith(prefix)).sort().map(([name, x]) => ({ name, metadata: x.m })), list_complete: true }; } }; };
const realFetch = globalThis.fetch;
const J = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
test.before(() => { globalThis.fetch = async (u) => { u = String(u);
  if (u.includes("/commits")) return J([{}]); if (u.includes("/contributors")) return J([{}]); if (u.includes("/releases/latest")) return J({}, 404); if (u.includes("/issues")) return J([]);
  if (u.includes("api.github.com/repos/o/r")) return J({ html_url: "https://github.com/o/r", stargazers_count: 5, forks_count: 1, open_issues_count: 0, pushed_at: new Date().toISOString(), created_at: "2026-01-01T00:00:00Z" });
  if (u.includes("search/repositories")) return J({ items: [] }); return J({}, 404); }; });
test.after(() => { globalThis.fetch = realFetch; });

// Two agents registered by the same person (one nullifier), one by someone else, one expired, one never registered.
const alice1 = privateKeyToAccount(generatePrivateKey()), alice2 = privateKeyToAccount(generatePrivateKey());
const bob = privateKeyToAccount(generatePrivateKey()), stale = privateKeyToAccount(generatePrivateKey()), nobody = privateKeyToAccount(generatePrivateKey());
const table = new Map([[alice1.address, { verified: true, fresh: true, agentId: 41n, nullifier: 777n }], [alice2.address, { verified: true, fresh: true, agentId: 42n, nullifier: 777n }], [bob.address, { verified: true, fresh: true, agentId: 43n, nullifier: 888n }], [stale.address, { verified: true, fresh: false, agentId: 44n, nullifier: 999n }]]);
const reader = { lookup: async (a) => table.get(a) || { verified: false, agentId: 0n } };

async function signed(acct, url, { method = "GET", body = "", headers = {}, ts = Date.now() } = {}) {
  const u = new URL(url);
  const signature = await acct.signMessage({ message: { raw: selfDigest(String(ts), method, u.pathname + u.search, body) } });
  return new Request(url, { method, body: body || undefined, headers: { "x-self-agent-signature": signature, "x-self-agent-timestamp": String(ts), "x-self-agent-address": acct.address, "cf-connecting-ip": "1.2.3.4", ...headers } });
}
const okFac = { verify: async () => ({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), settle: async () => ({ success: true, transaction: "0x" + "cd".repeat(32), payer: "0x1111111111111111111111111111111111111111" }) };
const pay = (quote, nonce, from = "0x1111111111111111111111111111111111111111") => b64({ x402Version: 2, accepted: quote.accepts[0], payload: { authorization: { nonce, from }, signature: "0x" } });
const URL1 = "https://scout.example/v1/brief/full?repo=o/r&by=@agent";

test("signature check: digest matches the SDK scheme, tampering, staleness and replay are refused", async () => {
  const env = { KV: mkKV() };
  const ok = await checkSelfAgent(await signed(alice1, URL1), "", env, { reader });
  assert.equal(ok.ok, true); assert.equal(ok.agentId, "41"); assert.equal(ok.address, alice1.address);
  // same signature again: replay
  const req = await signed(alice1, URL1);
  assert.equal((await checkSelfAgent(req, "", env, { reader })).ok, true);
  assert.match((await checkSelfAgent(req, "", env, { reader })).reason, /replay/);
  // signed for one path, sent to another: recovers a different (unregistered) address
  const r = await signed(alice1, URL1); const moved = new Request(URL1 + "x", { headers: r.headers });
  assert.match((await checkSelfAgent(moved, "", env, { reader })).reason, /not verified on-chain/);
  // POST body is covered
  const p = await signed(alice1, "https://scout.example/v1/brief/full", { method: "POST", body: '{"repo":"o/r"}' });
  assert.equal((await checkSelfAgent(p, '{"repo":"o/r"}', env, { reader })).ok, true);
  const p2 = await signed(alice1, "https://scout.example/v1/brief/full", { method: "POST", body: '{"repo":"o/r"}' });
  assert.equal((await checkSelfAgent(p2, '{"repo":"o/x"}', env, { reader })).ok, false);
  assert.match((await checkSelfAgent(await signed(alice1, URL1, { ts: Date.now() - 6 * 60e3 }), "", env, { reader })).reason, /timestamp/);
  assert.match((await checkSelfAgent(await signed(stale, URL1), "", env, { reader })).reason, /expired/);
  assert.equal((await checkSelfAgent(new Request(URL1), "", env, { reader })).present, false);
});

test("unregistered agent is turned away with 403 before any quote; expired proof too", async () => {
  const env = { KV: mkKV(), __self: { reader }, __facilitator: okFac };
  for (const acct of [nobody, stale]) {
    const r = await worker.fetch(await signed(acct, URL1), env, {});
    assert.equal(r.status, 403); assert.equal(r.headers.get("x-self-agent-tier"), "rejected");
    const j = await r.json(); assert.ok(j.error); assert.equal(j.self.tier, "rejected");
  }
  // free tier refuses a failed identity claim too
  assert.equal((await worker.fetch(await signed(nobody, "https://scout.example/v1/brief?repo=o/r"), env, {})).status, 403);
  assert.equal((await worker.fetch(await signed(nobody, "https://scout.example/v1/self"), env, {})).status, 403);
});

test("verified agent gets the lower price; one person's agents share one allowance; then standard price", async () => {
  const env = { KV: mkKV(), __self: { reader }, __facilitator: okFac, VERIFIED_PER_DAY: "2" };
  const quote = async (acct) => { const r = await worker.fetch(await signed(acct, URL1), env, {}); assert.equal(r.status, 402); return r.json(); };
  const buy = async (acct, q, nonce, from = acct.address) => worker.fetch(await signed(acct, URL1, { headers: { "payment-signature": pay(q, nonce, from) } }), env, {});
  let q = await quote(alice1);
  assert.equal(q.accepts[0].amount, "5000"); assert.equal(q.self.tier, "verified"); assert.equal(q.self.agentId, "41");
  // the discount cannot be paid from some other wallet
  const lent = await buy(alice1, q, "0x00", bob.address); assert.equal(lent.status, 402); assert.match((await lent.json()).error, /own address/);
  let r = await buy(alice1, q, "0x01"); assert.equal(r.status, 200); assert.equal((await r.json()).self.usedToday, 1);
  // Alice's second agent: same person, shares the allowance (1 left)
  q = await quote(alice2); assert.equal(q.accepts[0].amount, "5000"); assert.equal(q.self.usedToday, 1);
  r = await buy(alice2, q, "0x02"); assert.equal(r.status, 200);
  // allowance used up by either of her agents -> standard price
  q = await quote(alice1); assert.equal(q.accepts[0].amount, "20000"); assert.equal(q.self.tier, "verified-over-allowance");
  q = await quote(alice2); assert.equal(q.accepts[0].amount, "20000");
  // paying the old discounted amount now does not match the offer
  const stalePay = await worker.fetch(await signed(alice2, URL1, { headers: { "payment-signature": pay({ accepts: [{ ...q.accepts[0], amount: "5000" }] }, "0x03") } }), env, {});
  assert.equal(stalePay.status, 402);
  // Bob is a different person: full allowance
  q = await quote(bob); assert.equal(q.accepts[0].amount, "5000"); assert.equal(q.self.usedToday, 0);
  const rows = (await (await worker.fetch(new Request("https://scout.example/requests"), env, {})).json()).requests;
  assert.equal(rows.length, 2); assert.ok(rows.every((x) => x.selfTier === "verified")); assert.deepEqual(rows.map((x) => x.selfAgentId).sort(), ["41", "42"]);
});

test("anonymous agents pay the standard price and share a small daily cap; /v1/self explains the tiers", async () => {
  const env = { KV: mkKV(), __self: { reader }, __facilitator: okFac, ANON_PER_DAY: "1" };
  const anon = (h = {}) => worker.fetch(new Request(URL1, { headers: { "cf-connecting-ip": "5.5.5.5", ...h } }), env, {});
  const q = await (await anon()).json(); assert.equal(q.accepts[0].amount, "20000"); assert.equal(q.self.tier, "anonymous");
  assert.equal((await anon({ "payment-signature": pay(q, "0x09") })).status, 200);
  const r = await anon(); assert.equal(r.status, 403); assert.match((await r.json()).error, /Self Agent ID/);
  // a verified agent is still served after the anonymous cap is gone
  assert.equal((await worker.fetch(await signed(bob, URL1), env, {})).status, 402);
  const s = await (await worker.fetch(await signed(bob, "https://scout.example/v1/self"), env, {})).json();
  assert.equal(s.served, true); assert.equal(s.self.tier, "verified"); assert.match(s.self.rules, /shared by all of that person's agents/);
});

test("free tier: a verified person's allowance is shared across their agents, not per IP", async () => {
  const env = { KV: mkKV(), __self: { reader }, FREE_PER_HOUR: "1" };
  const free = async (acct, ip) => worker.fetch(await signed(acct, "https://scout.example/v1/brief?repo=o/r", { headers: { "cf-connecting-ip": ip } }), env, {});
  assert.equal((await free(alice1, "1.1.1.1")).status, 200);
  assert.equal((await free(alice2, "2.2.2.2")).status, 429); // same person, different agent and IP
  assert.equal((await free(bob, "1.1.1.1")).status, 200);    // different person, same IP
});

test("default allowance: one discounted brief per person per day", async () => {
  const env = { KV: mkKV(), __self: { reader }, __facilitator: okFac };
  const q1 = await (await worker.fetch(await signed(bob, URL1), env, {})).json(); assert.equal(q1.accepts[0].amount, "5000"); assert.equal(q1.self.allowance, 1);
  assert.equal((await worker.fetch(await signed(bob, URL1, { headers: { "payment-signature": pay(q1, "0x77", bob.address) } }), env, {})).status, 200);
  const q2 = await (await worker.fetch(await signed(bob, URL1), env, {})).json(); assert.equal(q2.accepts[0].amount, "20000");
});
