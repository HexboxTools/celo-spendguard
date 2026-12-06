// Mainnet demo for the Self Agent ID track: the same Worker, four callers, four outcomes.
//   1. an agent that signs as a Self agent but has no human proof onchain   -> 403, turned away, nothing signed or paid
//   2. an anonymous agent (no Self headers)                                  -> quoted the standard 0.02
//   3. the Self-verified agent                                               -> quoted 0.005 (first brief of the day per person), pays over x402, gets the brief
//   4. the same person (either of their agents)                              -> allowance used: quoted 0.02
//   5. the verified agent buys a Reddit search on buy (usebuy.ai), settled by Celo's x402 facilitator
// Run only after the agent key exists (scripts/self/register.mjs) and holds >= 0.01 USDC (0.005 brief + 0.005 buy call) (scripts/self/fund-agent.mjs).
//   node scripts/self/demo.mjs [--dry]       --dry: quotes and refusals only, no payment
import fs from "node:fs";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { network } from "../../src/config.mjs";
import { readKey, defaultPolicy } from "../../src/agent.mjs";
import { createEoaPayer } from "../../src/payers/eoa.mjs";
import { selfSignedFetch } from "./self-fetch.mjs";

const BASE = process.env.SCOUT_BASE || "https://hexbox-scout.hexboxtools.workers.dev";
const DRY = process.argv.includes("--dry");
const LEDGER = "ledger/celo-self.jsonl";
const net = network("celo");
const keyA = "/home/box/secrets/self-agent-a.txt", keyB = "/home/box/secrets/self-agent-b.txt";
if (!fs.existsSync(keyA)) { console.error("no Self agent key yet: the registration scan has not happened"); process.exit(1); }
const A = privateKeyToAccount(readKey(keyA));
const B = fs.existsSync(keyB) ? privateKeyToAccount(readKey(keyB)) : null;
const idOf = (f) => (fs.readFileSync(f, "utf8").match(/agent_id=(\d+)/) || [])[1];
const row = (o) => { const r = { at: new Date().toISOString(), network: net.caip2, ...o }; fs.appendFileSync(LEDGER, JSON.stringify(r) + "\n"); console.log(JSON.stringify(r)); return r; };
const repoA = process.env.REPO_A || "selfxyz/self-agent-id", repoB = process.env.REPO_B || "celo-org/celo-composer";
const q = (repo, by) => `${BASE}/v1/brief/full?repo=${encodeURIComponent(repo)}&by=${encodeURIComponent(by)}`;

// 1. turned away
const stranger = privateKeyToAccount(generatePrivateKey());
let r = await selfSignedFetch(stranger)(q(repoA, "unverified-agent"));
let j = await r.json();
row({ step: 1, kind: "turned-away", caller: stranger.address, status: r.status, tier: j.self?.tier, reason: j.error });

// 2. anonymous quote
r = await fetch(q(repoA, "anonymous-agent")); j = await r.json();
row({ step: 2, kind: "quote", caller: "anonymous", status: r.status, tier: j.self?.tier, amount: j.accepts?.[0]?.amount });

// 3. verified: lower price, pays over x402, gets the brief. 4. the same person's allowance is now used, from either of their agents.
// 5. the verified agent also buys data on buy (usebuy.ai), settled by Celo's x402 facilitator.
const policy = (hosts, payTo) => defaultPolicy(net, { allowedHosts: hosts, allowedPayTo: payTo, maxPerCall: "20000", dailyCap: "50000", ledgerFile: LEDGER });
const s3 = await (await selfSignedFetch(A)(`${BASE}/v1/self`)).json();
row({ step: 3, kind: "tier", caller: A.address, selfAgentId: idOf(keyA), tier: s3.self?.tier, price: s3.self?.price, usedToday: s3.self?.usedToday, allowance: s3.self?.allowance });
if (!DRY && s3.self?.tier === "verified") {
  const payer = createEoaPayer({ privateKey: readKey(keyA), policy: policy([new URL(BASE).host], ["0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad"]), rpcUrl: net.rpc, fetchImpl: selfSignedFetch(A), log: console.error });
  const res = await payer.pay(q(repoA, `self-agent-${idOf(keyA)}`), {}, { selfAgentId: idOf(keyA), step: 3, rail: "x402-self-verified" });
  const body = await res.res.json().catch(() => ({}));
  console.log("step 3:", res.res.status, body.payment?.explorer || body.error || "", "score", body.report?.score?.total, JSON.stringify(body.self || {}));
}
for (const [acct, file] of [...(B ? [[B, keyB]] : []), [A, keyA]]) {
  r = await selfSignedFetch(acct)(q(repoB, "after-allowance")); j = await r.json();
  row({ step: 4, kind: "quote", caller: acct.address, selfAgentId: idOf(file), status: r.status, tier: j.self?.tier, amount: j.accepts?.[0]?.amount, usedToday: j.self?.usedToday, note: "same person: shared allowance" });
}
if (!DRY && !process.argv.includes("--no-buy")) {
  const { BUY_GATEWAY } = await import("../../src/config.mjs");
  const payer = createEoaPayer({ privateKey: readKey(keyA), policy: policy([new URL(BUY_GATEWAY).host], ["0x20faAca5F980E29639A0FCC6dcA6988E18ed333B"]), rpcUrl: net.rpc, log: console.error });
  const res = await payer.pay(`${BUY_GATEWAY}/v1/social/reddit/posts/search`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "self agent id", sort: "new", timeRange: "month" }) }, { selfAgentId: idOf(keyA), step: 5, source: "reddit.posts.search", rail: "x402-celo-facilitator" });
  console.log("step 5 (buy, Celo facilitator):", res.res.status, res.entry?.tx || "");
}
