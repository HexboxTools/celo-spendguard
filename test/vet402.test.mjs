import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkBeforePay, resetVet402Cache } from "../src/vet402.mjs";

beforeEach(() => {
  resetVet402Cache();
});
import { SpendPolicy } from "../src/policy.mjs";
import { createEoaPayer } from "../src/payers/eoa.mjs";
import { createAltanaPayer } from "../src/payers/altana.mjs";

// Any 32 byte value works. This wallet never holds funds. The local seller never settles on a chain.
const TEST_KEY = "0x" + "11".repeat(32);
const VET_BASE = "https://vet402.test/api/v1";
const VET_KEY = "test-key";
const NET = "eip155:42220";
const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const PAYTO = "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function envWith(base = VET_BASE) {
  return { VET402_API_KEY: VET_KEY, VET402_BASE_URL: base };
}

function assertBearer(init) {
  assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${VET_KEY}`);
}

function requestUrl(input) {
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.href;
  return String(input);
}

test("no key: fetch is not called", async () => {
  let called = false;
  const fetchFn = async () => { called = true; throw new Error("fetch called"); };
  const absent = await checkBeforePay("https://seller.example/no-key", "GET", {}, fetchFn);
  const blank = await checkBeforePay("https://seller.example/blank-key", "GET", { VET402_API_KEY: "   " }, fetchFn);
  assert.deepEqual(absent, { checked: false });
  assert.deepEqual(blank, { checked: false });
  assert.equal(called, false);
});

test("ALLOW, WARN, and BLOCK are returned with role=payer and a bearer token", async () => {
  for (const recommendation of ["ALLOW", "WARN", "BLOCK"]) {
    const seller = `https://seller.example/${recommendation}`;
    const id = `res_${recommendation.toLowerCase()}`;
    const calls = [];
    const fetchFn = async (url, init) => {
      calls.push({ url, init });
      assertBearer(init);
      assert.ok(init?.signal);
      if (url.includes("/resolve?")) {
        assert.equal(url, `${VET_BASE}/resolve?method=GET&q=${encodeURIComponent(seller)}`);
        return json({ resource: { resource_id: id } });
      }
      assert.equal(url, `${VET_BASE}/resources/${id}/decision?role=payer`);
      return json({ recommendation });
    };
    const result = await checkBeforePay(seller, "GET", envWith(), fetchFn);
    assert.deepEqual(result, { checked: true, recommendation, resourceId: id });
    assert.equal(calls.length, 2);
  }
});

test("resolve without a resource is not checked", async () => {
  const seller = "https://seller.example/unlisted";
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(url);
    assertBearer(init);
    assert.equal(url, `${VET_BASE}/resolve?method=POST&q=${encodeURIComponent(seller)}`);
    return json({ endpoints: [] });
  };
  const result = await checkBeforePay(seller, "POST", envWith(), fetchFn);
  assert.deepEqual(result, { checked: false, note: "vet402: url not listed" });
  assert.equal(calls.length, 1);
});

test("a record for another method is not used", async () => {
  const seller = "https://seller.example/method-mismatch";
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(url);
    assertBearer(init);
    return json({
      endpoints: [{ canonical_url: seller, method: "GET" }],
      method_fallback: { matched_method: "GET" },
    });
  };
  const result = await checkBeforePay(seller, "POST", envWith(), fetchFn);
  assert.equal(result.checked, false);
  assert.equal(result.note, "vet402: method mismatch (only GET on record)");
  assert.equal(calls.length, 1);
});

test("HTTP 500 fails open", async () => {
  const seller = "https://seller.example/http-500";
  const fetchFn = async (url, init) => {
    assertBearer(init);
    assert.match(url, /\/resolve\?/);
    return new Response("down", { status: 500 });
  };
  const result = await checkBeforePay(seller, "GET", envWith(), fetchFn);
  assert.equal(result.checked, false);
  assert.equal(result.note, "vet402: vet402 HTTP 500");
});

test("timeout fails open", async () => {
  const seller = "https://seller.example/timeout";
  const fetchFn = async (_url, init) => {
    assertBearer(init);
    assert.ok(init?.signal);
    assert.equal(init.signal.aborted, false);
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  };
  const result = await checkBeforePay(seller, "GET", envWith(), fetchFn);
  assert.equal(result.checked, false);
  assert.match(result.note, /^vet402: The operation was aborted due to timeout/);
});

test("second call does not resolve again", async () => {
  const seller = "https://seller.example/cached";
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(url);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer k");
    if (url.includes("/resolve?")) {
      const method = new URL(url).searchParams.get("method");
      return json({ resource: { resource_id: `res_${method}` } });
    }
    assert.match(url, /\/decision\?role=payer$/);
    return json({ recommendation: "ALLOW" });
  };
  const env = { VET402_API_KEY: "k", VET402_BASE_URL: `${VET_BASE}/` };
  const first = await checkBeforePay(seller, "GET", env, fetchFn);
  const second = await checkBeforePay(seller, "GET", env, fetchFn);
  const otherMethod = await checkBeforePay(seller, "POST", env, fetchFn);
  assert.equal(first.resourceId, "res_GET");
  assert.equal(second.resourceId, "res_GET");
  assert.equal(otherMethod.resourceId, "res_POST");
  assert.deepEqual(calls.filter((url) => url.includes("/resolve?")), [
    `${VET_BASE}/resolve?method=GET&q=${encodeURIComponent(seller)}`,
    `${VET_BASE}/resolve?method=POST&q=${encodeURIComponent(seller)}`,
  ]);
  assert.equal(calls.filter((url) => url.includes("/decision?")).length, 3);
});

test("lowercase block is treated as BLOCK", async () => {
  const seller = "https://seller.example/block-lower";
  const id = "res_block_lower";
  const fetchFn = async (url, init) => {
    assertBearer(init);
    if (String(url).includes("/resolve?")) return json({ resource: { resource_id: id } });
    return json({ recommendation: " block " });
  };
  const result = await checkBeforePay(seller, "GET", envWith(), fetchFn);
  assert.deepEqual(result, { checked: true, recommendation: "BLOCK", resourceId: id });
});

test("an unknown recommendation fails open with a note", async () => {
  const seller = "https://seller.example/maybe";
  const fetchFn = async (url, init) => {
    assertBearer(init);
    if (String(url).includes("/resolve?")) return json({ resource: { resource_id: "res_maybe" } });
    return json({ recommendation: "MAYBE" });
  };
  const result = await checkBeforePay(seller, "GET", envWith(), fetchFn);
  assert.deepEqual(result, { checked: false, note: "vet402: unknown recommendation" });
});

test("decision HTTP 500 drops the cached id so the next call resolves again", async () => {
  const seller = "https://seller.example/decision-500";
  let decisions = 0;
  const calls = [];
  const fetchFn = async (url, init) => {
    const href = String(url);
    calls.push(href);
    assertBearer(init);
    if (href.includes("/resolve?")) return json({ resource: { resource_id: "res_d500" } });
    decisions += 1;
    if (decisions === 1) return new Response("down", { status: 500 });
    return json({ recommendation: "ALLOW" });
  };
  const env = envWith();
  const first = await checkBeforePay(seller, "GET", env, fetchFn);
  assert.equal(first.checked, false);
  assert.equal(first.note, "vet402: vet402 HTTP 500");
  const second = await checkBeforePay(seller, "GET", env, fetchFn);
  assert.deepEqual(second, { checked: true, recommendation: "ALLOW", resourceId: "res_d500" });
  const third = await checkBeforePay(seller, "GET", env, fetchFn);
  assert.equal(third.checked, true);
  assert.equal(calls.filter((url) => url.includes("/resolve?")).length, 2);
  assert.equal(calls.filter((url) => url.includes("/decision?")).length, 3);
});

test("a decision network error drops the cached id", async () => {
  const seller = "https://seller.example/decision-network";
  let decisions = 0;
  const calls = [];
  const fetchFn = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/resolve?")) return json({ resource: { resource_id: "res_net" } });
    decisions += 1;
    if (decisions === 1) throw new TypeError("network down");
    return json({ recommendation: "WARN" });
  };
  const env = envWith();
  const first = await checkBeforePay(seller, "GET", env, fetchFn);
  assert.equal(first.checked, false);
  assert.match(first.note ?? "", /network down/);
  const second = await checkBeforePay(seller, "GET", env, fetchFn);
  assert.deepEqual(second, { checked: true, recommendation: "WARN", resourceId: "res_net" });
  assert.equal(calls.filter((url) => url.includes("/resolve?")).length, 2);
});

test("the id cache is keyed by base url, method, and url", async () => {
  const seller = "https://seller.example/base-key";
  const calls = [];
  const fetchFn = async (url) => {
    const href = String(url);
    calls.push(href);
    if (href.includes("/resolve?")) {
      const id = href.startsWith("https://other.test/") ? "res_b" : "res_a";
      return json({ resource: { resource_id: id } });
    }
    return json({ recommendation: "ALLOW" });
  };
  const first = await checkBeforePay(seller, "GET", envWith(`${VET_BASE}/`), fetchFn);
  const again = await checkBeforePay(seller, "GET", envWith(), fetchFn);
  const other = await checkBeforePay(seller, "GET", envWith("https://other.test/api/v1"), fetchFn);
  assert.equal(first.resourceId, "res_a");
  assert.equal(again.resourceId, "res_a");
  assert.equal(other.resourceId, "res_b");
  assert.deepEqual(calls.filter((url) => url.includes("/resolve?")), [
    `${VET_BASE}/resolve?method=GET&q=${encodeURIComponent(seller)}`,
    `https://other.test/api/v1/resolve?method=GET&q=${encodeURIComponent(seller)}`,
  ]);
});

test("resolve encodes the method", async () => {
  const seller = "https://seller.example/encode-method";
  const method = "FOO BAR/baz";
  let href = "";
  const fetchFn = async (url) => {
    href = String(url);
    return json({ endpoints: [] });
  };
  const result = await checkBeforePay(seller, method, envWith(), fetchFn);
  assert.equal(result.note, "vet402: url not listed");
  assert.equal(href, `${VET_BASE}/resolve?method=${encodeURIComponent(method)}&q=${encodeURIComponent(seller)}`);
});

test("the id cache drops the oldest entry past 500", async () => {
  const fetchFn = async (url) => {
    const href = String(url);
    if (href.includes("/resolve?")) {
      const q = new URL(href).searchParams.get("q") ?? "";
      return json({ resource: { resource_id: `id:${q}` } });
    }
    return json({ recommendation: "ALLOW" });
  };
  const env = envWith();
  for (let i = 0; i < 500; i++) {
    const result = await checkBeforePay(`https://seller.example/cap/${i}`, "GET", env, fetchFn);
    assert.equal(result.resourceId, `id:https://seller.example/cap/${i}`);
  }
  await checkBeforePay("https://seller.example/cap/500", "GET", env, fetchFn);
  let resolves = 0;
  const counting = async (url, init) => {
    if (String(url).includes("/resolve?")) resolves += 1;
    return fetchFn(url, init);
  };
  await checkBeforePay("https://seller.example/cap/1", "GET", env, counting);
  assert.equal(resolves, 0);
  await checkBeforePay("https://seller.example/cap/0", "GET", env, counting);
  assert.equal(resolves, 1);
});

function hangUntilAbort(init) {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) {
      reject(new Error("missing signal"));
      return;
    }
    const abort = () => {
      const reason = signal.reason;
      reject(reason instanceof Error ? reason : new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    };
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function withDeadline(ms, work) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still running after ${ms}ms`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

test("a fetch that hangs until abort fails open within one short budget", async () => {
  const timeoutMs = 300;
  const env = { ...envWith(), VET402_TIMEOUT_MS: String(timeoutMs) };
  const seller = "https://seller.example/hang-budget";
  const started = Date.now();
  const result = await withDeadline(5_500, checkBeforePay(seller, "GET", env, (_url, init) => hangUntilAbort(init)));
  const elapsed = Date.now() - started;
  assert.equal(result.checked, false);
  assert.match(result.note ?? "", /aborted due to timeout/);
  assert.ok(elapsed < 5_500, `elapsed ${elapsed}`);
  assert.ok(elapsed < timeoutMs + 1_000, `elapsed ${elapsed}`);

  const signals = [];
  const shared = "https://seller.example/shared-budget";
  const fetchFn = (url, init) => {
    const signal = init?.signal;
    assert.ok(signal);
    signals.push(signal);
    if (String(url).includes("/resolve?")) return Promise.resolve(json({ resource: { resource_id: "res_budget" } }));
    return hangUntilAbort(init);
  };
  const startedShared = Date.now();
  const second = await withDeadline(5_500, checkBeforePay(shared, "POST", env, fetchFn));
  const elapsedShared = Date.now() - startedShared;
  assert.equal(second.checked, false);
  assert.match(second.note ?? "", /aborted due to timeout/);
  assert.equal(signals.length, 2);
  assert.equal(signals[0], signals[1]);
  assert.ok(elapsedShared < 5_500, `elapsed ${elapsedShared}`);
  assert.ok(elapsedShared < timeoutMs + 1_000, `elapsed ${elapsedShared}`);

  let resolvedAgain = 0;
  const third = await checkBeforePay(shared, "POST", env, async (url) => {
    if (String(url).includes("/resolve?")) {
      resolvedAgain += 1;
      return json({ resource: { resource_id: "res_budget" } });
    }
    return json({ recommendation: "ALLOW" });
  });
  assert.equal(resolvedAgain, 1);
  assert.deepEqual(third, { checked: true, recommendation: "ALLOW", resourceId: "res_budget" });
});

function seller() {
  const hits = [];
  const seen = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url);
    const pay = req.headers["payment-signature"] || req.headers["x-payment"];
    if (!pay) {
      const pr = { x402Version: 2, resource: { url: `http://${req.headers.host}${req.url}`, description: "t", mimeType: "application/json" },
        accepts: [{ scheme: "exact", network: NET, amount: "5000", asset: USDT, payTo: PAYTO, maxTimeoutSeconds: 300, extra: { name: "Tether USD", version: "1" } }] };
      res.writeHead(402, { "content-type": "application/json", "payment-required": Buffer.from(JSON.stringify(pr)).toString("base64") });
      return res.end("{}");
    }
    seen.push(JSON.parse(Buffer.from(pay, "base64").toString()));
    const settle = { success: true, transaction: "0x" + "ab".repeat(32), network: NET };
    res.writeHead(200, { "content-type": "application/json", "payment-response": Buffer.from(JSON.stringify(settle)).toString("base64") });
    res.end(JSON.stringify({ ok: true }));
  });
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => r({
    srv, hits, seen, url: (p) => `http://127.0.0.1:${srv.address().port}${p}`,
  })));
}

const policy = () => new SpendPolicy({
  network: NET, maxPerCall: 10000, dailyCap: 50000, allowedPayTo: [PAYTO], allowedHosts: [], allowedAssets: [USDT],
  ledgerFile: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "sg-")), "l.jsonl"),
});

// pay() reads process.env. Put the test key on the payer fetch, and vet402 on global fetch.
async function withPay(onVet, fn, extra = {}) {
  const s = await seller();
  const p = policy();
  const origFetch = globalThis.fetch;
  const saved = { VET402_API_KEY: process.env.VET402_API_KEY, VET402_BASE_URL: process.env.VET402_BASE_URL };
  const payer = createEoaPayer({ privateKey: TEST_KEY, policy: p, fetchImpl: origFetch, ...(extra.log ? { log: extra.log } : {}) });
  const vetCalls = [];
  globalThis.fetch = async (input, init) => {
    const url = requestUrl(input);
    if (url.startsWith(VET_BASE) || url.includes("://vet402.")) {
      vetCalls.push({ url, init });
      if (!onVet) throw new Error(`vet402 called: ${url}`);
      return onVet(url, init);
    }
    return origFetch(input, init);
  };
  try {
    await fn({ s, p, payer, vetCalls });
  } finally {
    globalThis.fetch = origFetch;
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    s.srv.close();
  }
}

function useVetEnv() {
  process.env.VET402_API_KEY = VET_KEY;
  process.env.VET402_BASE_URL = VET_BASE;
}

test("no key: a paid call does not ask vet402", async () => {
  delete process.env.VET402_API_KEY;
  delete process.env.VET402_BASE_URL;
  await withPay(null, async ({ s, p, payer, vetCalls }) => {
    const before = p.entries().length;
    const r = await payer.pay(s.url("/no-key"), { method: "POST" });
    assert.equal(r.paid, true);
    assert.equal(s.seen.length, 1);
    assert.equal(vetCalls.length, 0);
    assert.equal(p.spentToday(), 5000n);
    assert.equal(p.entries().length, before + 1);
  });
});

test("ALLOW and WARN pay, with role=payer and a bearer token", async () => {
  await withPay((url, init) => {
    assertBearer(init);
    const sellerUrl = new URL(url).searchParams.get("q");
    if (url.includes("/resolve?")) {
      assert.equal(new URL(url).searchParams.get("method"), "POST");
      const id = sellerUrl.endsWith("/allow") ? "res_allow" : "res_warn";
      return json({ resource: { resource_id: id } });
    }
    assert.match(url, /\/decision\?role=payer$/);
    const id = url.includes("res_allow") ? "res_allow" : "res_warn";
    return json({ recommendation: id === "res_allow" ? "ALLOW" : "WARN" });
  }, async ({ s, p, payer, vetCalls }) => {
    useVetEnv();
    for (const path of ["/allow", "/warn"]) {
      const spent = p.spentToday();
      const r = await payer.pay(s.url(path), { method: "POST" });
      assert.equal(r.paid, true, path);
      assert.equal(p.spentToday(), spent + 5000n);
    }
    assert.equal(s.seen.length, 2);
    assert.ok(s.seen.every((payload) => payload.payload?.authorization));
    const decisions = vetCalls.filter((c) => c.url.includes("/decision?"));
    assert.equal(decisions.length, 2);
    assert.ok(decisions.every((c) => c.url.includes("role=payer")));
  });
});

test("BLOCK pays nothing and leaves the spend record unchanged", async () => {
  const id = "res_paid_block";
  const lines = [];
  await withPay((url, init) => {
    assertBearer(init);
    if (url.includes("/resolve?")) {
      assert.equal(new URL(url).searchParams.get("method"), "POST");
      return json({ resource: { resource_id: id } });
    }
    assert.equal(url, `${VET_BASE}/resources/${id}/decision?role=payer`);
    return json({ recommendation: "BLOCK" });
  }, async ({ s, p, payer }) => {
    useVetEnv();
    const url = s.url("/block");
    const reason = `vet402 BLOCK (resource ${id})`;
    const spent = p.spentToday();
    const before = p.entries().length;
    const pending = p.pending;
    const r = await payer.pay(url, { method: "POST" });
    assert.equal(r.paid, false);
    assert.equal(r.refused, reason);
    assert.equal(r.res.status, 403);
    assert.equal(await r.res.text(), reason);
    assert.equal(s.hits.length, 0);
    assert.equal(s.seen.length, 0);
    assert.equal(p.spentToday(), spent);
    assert.equal(p.pending, pending);
    const added = p.entries().slice(before);
    assert.equal(added.length, 1);
    assert.equal(added[0].kind, "refused");
    assert.equal(added[0].url, url);
    assert.equal(added[0].reason, reason);
    assert.equal(added[0].payer, payer.address);
    assert.equal("amount" in added[0], false);
    assert.equal("payTo" in added[0], false);
    assert.deepEqual(lines, [`REFUSED by vet402: ${reason}. Nothing signed.`]);
  }, { log: (line) => lines.push(line) });
});

test("altana BLOCK does not ask the seller", async () => {
  let sellerCalled = false;
  let signed = false;
  const p = policy();
  const payer = createAltanaPayer({
    session: { walletAddress: "0x0000000000000000000000000000000000000001", permissions: { spend: [] } },
    policy: p,
    fetchImpl: async () => { sellerCalled = true; throw new Error("seller fetched"); },
  });
  payer.client.fetchWithX402 = async () => { signed = true; throw new Error("signed"); };
  const id = "res_altana_block";
  const sellerUrl = "https://seller.example/altana-block";
  const reason = `vet402 BLOCK (resource ${id})`;
  const saved = { VET402_API_KEY: process.env.VET402_API_KEY, VET402_BASE_URL: process.env.VET402_BASE_URL };
  const orig = globalThis.fetch;
  process.env.VET402_API_KEY = VET_KEY;
  process.env.VET402_BASE_URL = VET_BASE;
  globalThis.fetch = async (input, init) => {
    const url = requestUrl(input);
    assertBearer(init);
    if (url.includes("/resolve?")) {
      assert.equal(url, `${VET_BASE}/resolve?method=POST&q=${encodeURIComponent(sellerUrl)}`);
      return json({ resource: { resource_id: id } });
    }
    assert.equal(url, `${VET_BASE}/resources/${id}/decision?role=payer`);
    return json({ recommendation: "BLOCK" });
  };
  try {
    const r = await payer.pay(sellerUrl, { method: "POST" });
    assert.equal(r.paid, false);
    assert.equal(r.refused, reason);
    assert.equal(r.res.status, 403);
    assert.equal(await r.res.text(), reason);
    assert.equal(sellerCalled, false);
    assert.equal(signed, false);
    const refused = p.entries().filter((e) => e.kind === "refused");
    assert.equal(refused.length, 1);
    assert.equal(refused[0].url, sellerUrl);
    assert.equal(refused[0].reason, reason);
    assert.equal(refused[0].payer, payer.address);
    assert.equal("amount" in refused[0], false);
    assert.equal("payTo" in refused[0], false);
  } finally {
    globalThis.fetch = orig;
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("an unlisted URL, HTTP 500, and a timeout still pay", async () => {
  const modes = {
    "/unlisted": () => json({ endpoints: [] }),
    "/http-500": () => new Response("down", { status: 500 }),
    "/timeout": () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); },
  };
  await withPay((url) => {
    const sellerUrl = url.includes("/resolve?") ? new URL(url).searchParams.get("q") : "";
    const path = new URL(sellerUrl).pathname;
    assert.ok(modes[path], url);
    return modes[path]();
  }, async ({ s, p, payer }) => {
    useVetEnv();
    for (const path of Object.keys(modes)) {
      const spent = p.spentToday();
      const r = await payer.pay(s.url(path), { method: "POST" });
      assert.equal(r.paid, true, path);
      assert.equal(p.spentToday(), spent + 5000n);
    }
    assert.equal(s.seen.length, 3);
    assert.equal(s.hits.filter((u) => u === "/unlisted" || u === "/http-500" || u === "/timeout").length, s.hits.length);
  });
});
