import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { unb64 } from "../src/pay.mjs";

const mkKV = (init = {}) => { const m = new Map(Object.entries(init)); return { async get(k) { return m.get(k) ?? null; }, async put(k, v) { m.set(k, v); }, async delete(k) { m.delete(k); }, async list() { return { keys: [], list_complete: true }; } }; };
const call = (path, KV) => worker.fetch(new Request("https://scout.example" + path, { headers: { "cf-connecting-ip": "9.9.9.9" } }), { KV }, {});
const open = (n) => JSON.stringify({ open: true, remaining: n, amount: "250000" });

test("no rebate text anywhere while the offer is not open", async () => {
  for (const kv of [mkKV(), mkKV({ "rebate:state": JSON.stringify({ open: false, remaining: 2, amount: "250000" }) }), mkKV({ "rebate:state": open(0) })]) {
    for (const p of ["/", "/llms.txt", "/openapi.json", "/.well-known/x402", "/v1/brief/full?repo=o/r"]) { const t = await (await call(p, kv)).text(); assert.doesNotMatch(t, /rebate/i, p); }
    assert.equal((await (await call("/rebate", kv)).json()).status, "closed");
  }
});

test("open offer: machine-readable in 402 body, PAYMENT-REQUIRED extensions, header, discovery, llms.txt; wording matches what is left", async () => {
  const kv = mkKV({ "rebate:state": open(2) });
  const r = await call("/v1/brief/full?repo=o/r", kv);
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.equal(body.rebate.amount, "0.25"); assert.equal(body.rebate.asset, "USDC"); assert.equal(body.rebate.walletsLeft, 2);
  assert.match(body.rebate.text, /first 2 new payer wallets/);
  assert.match(r.headers.get("x-rebate"), /\$0\.25 USDC back on Celo/);
  const pr = unb64(r.headers.get("payment-required"));
  assert.equal(pr.extensions.rebate.walletsLeft, 2);
  assert.equal(pr.accepts.length, 3, "quote unchanged");
  assert.equal((await (await call("/", kv)).json()).rebate.status, "open");
  assert.equal((await (await call("/.well-known/x402", kv)).json()).rebate.amount, "0.25");
  assert.match((await (await call("/openapi.json", kv)).json()).info.description, /Launch rebate/);
  assert.match(await (await call("/llms.txt", kv)).text(), /Launch rebate/);
  const one = await (await call("/rebate", mkKV({ "rebate:state": open(1) }))).json();
  assert.match(one.text, /first 1 new payer wallet to make/);
});
