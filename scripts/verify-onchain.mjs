#!/usr/bin/env node
// Re-checks every onchain claim this repo makes against Celo mainnet. Read-only, no keys.
//   node scripts/verify-onchain.mjs            (CELO_RPC overrides the RPC)
// Exit code 1 if any claim fails. Runs in CI on push, daily, and on demand (.github/workflows/verify-onchain.yml).
import fs from "node:fs";
import * as v from "viem";

// Public Celo RPC nodes are load-balanced and some backends answer "null" for old receipts, so a null is retried
// across several endpoints before it counts as "not found". A tx that really doesn't exist still fails.
const RPCS = [process.env.CELO_RPC, "https://forno.celo.org", "https://rpc.ankr.com/celo", "https://celo.drpc.org"].filter(Boolean);
const clients = RPCS.map((u) => v.createPublicClient({ transport: v.http(u, { retryCount: 2, retryDelay: 500, timeout: 15000 }) }));
const pub = clients[0];
async function anyClient(fn, accept = (x) => x != null) {
  let lastErr;
  for (let round = 0; round < 3; round++) {
    for (const c of clients) {
      try { const x = await fn(c); if (accept(x)) return x; } catch (e) { lastErr = e; }
    }
    await new Promise((r) => setTimeout(r, 700));
  }
  if (lastErr) throw lastErr;
  return null;
}

const AGENT_WALLET = "0xC17733165C47f80E56b1c6eD61E8988296CA8f82"; // Altana smart wallet = ERC-8004 owner = payout wallet
const SPENDING_KEY = "0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad"; // x402 payer for payments 1-14, and the Worker's payTo
const BUY_PAYTO = "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B";
const USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
const REGISTRY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const AGENT_ID = 10134n;
const TAG = "celo_73a54a0daad9";
const ERC8021_MARKER = "80218021802180218021802180218021";
const REVOKE_TX = "0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533";
const REVOKE_BLOCK = 84663194n;
const OWNER_TOPUP_TX = "0xa6828f284c18c6f8a679e0396e8f915b3cbaaf469d2e7c3b222c09d16e240824";
const SESSION_TOPUP_TX = "0xb460d2bd872edc4d19c1f85e63adc174564439cabe66ac01141b0b8d3f1c0227";
// Txs the README says carry the hackathon ERC-8021 tag (EOA calls or Altana's appCode).
const TAGGED = {
  "ERC-8004 registration": "0xe47d71bb03cc18e736e43b0a3a5d9a31b750db81ec299da6c9205f631feb36e4",
  "USDC cap added to the session key": "0x9ecaf8e783f903f45f52de08491b8ed9ffd6a257e20fbb0b8a4ec282c9e9957d",
  "USDC set as ERC-1271 checker": "0x9e456abd1e14a8ca76f695cdf5ba4f07beb817a2c715445f9bbff94037b38d8f",
  "owner top-up (0.05 USDC)": OWNER_TOPUP_TX,
  "USDC.transfer permission": "0x6c25718b7aa8288be290f87a13fb62328e28030143a8608c4dab57c847aaadc4",
  "session-key top-up (relayed)": SESSION_TOPUP_TX,
};
// The relayed top-up goes through Altana's relay contract, which carries the tag inside its payload (appCode), not as the final bytes.
const RELAYED = new Set([SESSION_TOPUP_TX]);
const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const TRANSFER = v.parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

let failed = 0, passed = 0;
const rows = [];
function check(name, ok, detail = "") {
  if (ok) passed++; else failed++;
  rows.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  console.log(rows.at(-1));
}
async function receipt(hash) {
  try { return await anyClient((c) => c.getTransactionReceipt({ hash }).catch(() => null)); } catch (e) { return null; }
}
function transfers(r, token) {
  return r.logs.filter((l) => eq(l.address, token)).flatMap((l) => {
    try { const d = v.decodeEventLog({ abi: [TRANSFER], data: l.data, topics: l.topics }); return [d.args]; } catch { return []; }
  });
}

console.log(`RPCs ${RPCS.join(", ")}\nchain ${await pub.getChainId()}  head ${await pub.getBlockNumber()}\n`);
check("RPC is Celo mainnet (42220)", (await pub.getChainId()) === 42220);

// 1. Payments 1-14: every "paid" row in the ledger settled onchain as USDC from the spending key to buy's payTo.
const ledger = fs.readFileSync("ledger/celo.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const paid = ledger.filter((e) => e.kind === "paid");
check("ledger has 14 settled payments", paid.length === 14, `(${paid.length})`);
check("payments total $0.070 at $0.005 each", paid.reduce((s, e) => s + BigInt(e.amount), 0n) === 70000n && paid.every((e) => e.amount === "5000"));
check("all 14 payment txs are distinct", new Set(paid.map((e) => e.tx)).size === 14);
for (const [i, e] of paid.entries()) {
  const r = await receipt(e.tx);
  const hit = r && transfers(r, e.asset).some((t) => eq(t.from, e.payer) && eq(t.to, BUY_PAYTO) && t.value === 5000n);
  check(`payment ${i + 1}/14 ${e.tx.slice(0, 12)}…  settled, 0.005 ${eq(e.asset, USDC) ? "USDC" : "USD₮"} ${e.payer.slice(0, 8)}… → buy payTo`, !!r && r.status === "success" && hit);
}

// 2. Funding: payments 1-10 by the owner top-up, 11-14 by the session key's relayed top-up.
for (const [label, tx, to, amount] of [["owner top-up 0.05 USDC → spending key", OWNER_TOPUP_TX, SPENDING_KEY, 50000n], ["session-key top-up 0.025 USDC from the smart wallet → spending key", SESSION_TOPUP_TX, SPENDING_KEY, 25000n]]) {
  const r = await receipt(tx);
  const hit = r && transfers(r, USDC).some((t) => eq(t.to, to) && t.value === amount);
  check(label, !!r && r.status === "success" && hit, tx.slice(0, 12) + "…");
}
{
  const r = await receipt(SESSION_TOPUP_TX);
  const fromWallet = r && transfers(r, USDC).some((t) => eq(t.from, AGENT_WALLET) && eq(t.to, SPENDING_KEY));
  check("session-key top-up was paid out of the Altana smart wallet", !!fromWallet);
}

// 3. Attribution tag celo_73a54a0daad9 as an ERC-8021 calldata suffix on the txs the README lists.
for (const [label, hash] of Object.entries(TAGGED)) {
  let tx = null; try { tx = await anyClient((c) => c.getTransaction({ hash }).catch(() => null)); } catch {}
  const input = (tx?.input || "").toLowerCase();
  const tagHex = Buffer.from(TAG).toString("hex");
  const ok = !!tx && input.includes(tagHex) && (RELAYED.has(hash) || input.endsWith(ERC8021_MARKER));
  check(`tag ${TAG} in calldata${RELAYED.has(hash) ? " (inside the Altana relay payload)" : ", ERC-8021 suffix"}: ${label}`, ok, hash.slice(0, 12) + "…");
}

// 4. Revoke tx.
{
  const r = await receipt(REVOKE_TX);
  check("revoke tx succeeded", !!r && r.status === "success", REVOKE_TX.slice(0, 12) + "…");
  check(`revoke tx is in block ${REVOKE_BLOCK}`, !!r && r.blockNumber === REVOKE_BLOCK, r ? `(block ${r.blockNumber})` : "");
  if (r) {
    const b = await anyClient((c) => c.getBlock({ blockNumber: r.blockNumber }));
    check("revoke tx timestamp is 6 Dec 2026 (America/Toronto)", new Date(Number(b.timestamp) * 1000).toLocaleDateString("en-CA", { timeZone: "America/Toronto" }) === "2026-12-06", new Date(Number(b.timestamp) * 1000).toISOString());
  }
}

// 5. The revoke did something: one session key existed in the block before it, none exists now, and its permissions are gone.
{
  const abi = v.parseAbi([
    "function getKeys() view returns ((uint40 expiry,uint8 keyType,bool isSuperAdmin,bytes publicKey)[] keys, bytes32[] keyHashes)",
    "function canExecutePackedInfos(bytes32 keyHash) view returns (bytes32[])",
    "function spendInfos(bytes32 keyHash) view returns ((address token,uint8 period,uint256 limit,uint256 spent,uint256 lastUpdated,uint256 currentSpent,uint256 current)[])",
  ]);
  const read = (functionName, args, blockNumber) => anyClient((c) => c.readContract({ address: AGENT_WALLET, abi, functionName, args, blockNumber }));
  let before = null, hashBefore = null;
  try { // needs an archive node for the old block; the list above includes one
    const [keys, hashes] = await read("getKeys", undefined, REVOKE_BLOCK - 1n);
    before = keys.filter((k) => !k.isSuperAdmin); hashBefore = hashes[0];
    check(`before the revoke (block ${REVOKE_BLOCK - 1n}): exactly one session key on the account`, before.length === 1 && keys.length === 1, `(key hash ${hashBefore.slice(0, 12)}…)`);
    const callsBefore = await read("canExecutePackedInfos", [hashBefore], REVOKE_BLOCK - 1n);
    const spendBefore = await read("spendInfos", [hashBefore], REVOKE_BLOCK - 1n);
    check("before the revoke: that key had call permissions and two daily spend caps", callsBefore.length > 0 && spendBefore.length === 2 && spendBefore.every((x) => x.limit === 50000n), `(${callsBefore.length} call rules, ${spendBefore.length} caps of ${spendBefore.map((x) => Number(x.limit) / 1e6).join("/")} USD)`);
  } catch (e) {
    check("before the revoke: session key existed (archive read)", false, String(e.shortMessage || e.message).slice(0, 120));
  }
  const [keys] = await read("getKeys", undefined, undefined);
  check("now: account's getKeys() lists no session key (revoked)", keys.filter((k) => !k.isSuperAdmin).length === 0, `(${keys.length} key(s) total)`);
  if (hashBefore) {
    const calls = await read("canExecutePackedInfos", [hashBefore], undefined);
    const spend = await read("spendInfos", [hashBefore], undefined);
    check("now: the revoked key has no call permissions and no spend limits left", calls.length === 0 && spend.length === 0, `(calls ${calls.length}, caps ${spend.length})`);
  }
}

// 6. ERC-8004 agent 10134 is owned by the Altana wallet, and its tokenURI is the repo's agent.json.
{
  const abi = v.parseAbi(["function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)"]);
  const owner = await pub.readContract({ address: REGISTRY, abi, functionName: "ownerOf", args: [AGENT_ID] });
  check(`ERC-8004 agent ${AGENT_ID} owner is ${AGENT_WALLET.slice(0, 8)}…`, eq(owner, AGENT_WALLET), `(${owner})`);
  const uri = await pub.readContract({ address: REGISTRY, abi, functionName: "tokenURI", args: [AGENT_ID] });
  check("ERC-8004 tokenURI is the repo's agent.json", uri === "https://raw.githubusercontent.com/HexboxTools/celo-spendguard/main/agent.json", `(${uri})`);
  const reg = JSON.parse(fs.readFileSync("registration.celo.json", "utf8"));
  const r = await receipt(reg.tx);
  check("ERC-8004 registration tx succeeded", !!r && r.status === "success" && reg.agentId === String(AGENT_ID), reg.tx.slice(0, 12) + "…");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Onchain claims re-checked against Celo mainnet\n\n${passed} passed, ${failed} failed\n\n\`\`\`\n${rows.join("\n")}\n\`\`\`\n`);
process.exit(failed ? 1 : 0);
