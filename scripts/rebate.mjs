#!/usr/bin/env node
// Launch rebate for Spendguard Scout: the first N new outside payer wallets that make a real paid call get a
// fixed USDC rebate on Celo. Open code, so anyone can check the rules.
//
//   node scripts/rebate.mjs                 dry run (default): print who would be paid, send nothing
//   node scripts/rebate.mjs --send          pay eligible wallets (needs the offer armed first)
//   node scripts/rebate.mjs --arm           start the offer now: only calls after this moment count
//   node scripts/rebate.mjs --status        cap, spent, balance
//   flags: --requests-file f.json (use saved /requests output), --include-own (dry run only: do not exclude our wallets, for testing)
//
// Rules, all enforced here from the ledger (REBATE_DIR/ledger.jsonl), not from memory:
//  - a row must be a paid x402 call (tier "full") in the Worker's public /requests log, newer than the arm time
//  - the settlement tx must exist on Celo, succeeded, and really move >= the row's amount from the payer to payTo
//  - one rebate per wallet; at most MAX_WALLETS wallets and MAX_TOTAL USDC in total; ledger writes happen BEFORE the transfer
//  - our own wallets and every address in our own ledgers are excluded
//  - wallets funded from one source (several payers with the same first funder, exchanges aside) are held, not paid
import fs from "node:fs";
import path from "node:path";
import { createWalletClient, createPublicClient, http, parseAbi, getAddress, decodeEventLog, formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo } from "viem/chains";
import { withAttribution } from "@celo/attribution-tags";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIR = process.env.REBATE_DIR || "/workspace/self-funding/rebate";
const SCOUT = process.env.SCOUT_URL || "https://hexbox-scout.hexboxtools.workers.dev";
const PAY_TO = getAddress("0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad");
const OWNER = getAddress("0xC17733165C47f80E56b1c6eD61E8988296CA8f82");
const USDC = getAddress("0xcebA9300f2b948710d2653dD7B07f33A8B32118C");
const TOKENS = new Set(["0xceba9300f2b948710d2653dd7b07f33a8b32118c", "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e", "0xd2ab3c9a02dbbab236bfec45d1d755df4267f771"]);
const RPC = process.env.CELO_RPC || "https://forno.celo.org";
const BLOCKSCOUT = "https://celo.blockscout.com/api/v2";
const KEYFILE = process.env.REBATE_KEYFILE || "/home/box/secrets/celo-hexbox.txt"; // the owner wallet: has the gas and the key on the box
const ATTR = "celo_73a54a0daad9";
const CFG_FILE = `${DIR}/config.json`, LEDGER = `${DIR}/ledger.jsonl`, LOCK = `${DIR}/lock`;
const EARN = "/workspace/self-funding/earnings-log.md";
const DEFAULT = { amount: "250000", maxWallets: 20, maxTotal: "5000000", minPaid: process.env.REBATE_MIN_PAID_TEST && !SEND_ENV() ? process.env.REBATE_MIN_PAID_TEST : "5000", armedAt: null, expiresAt: null, sender: OWNER };

const args = process.argv.slice(2);
function SEND_ENV() { return process.argv.includes("--send"); }
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const SEND = flag("--send"), DRY = !SEND, OWN = flag("--include-own");
if (SEND && OWN) throw new Error("--include-own is for dry runs only");
fs.mkdirSync(DIR, { recursive: true });
const cfg = () => ({ ...DEFAULT, ...(fs.existsSync(CFG_FILE) ? JSON.parse(fs.readFileSync(CFG_FILE, "utf8")) : {}) });
const readLedger = () => fs.existsSync(LEDGER) ? fs.readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const append = (o) => fs.appendFileSync(LEDGER, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");
const log = (...a) => console.log(...a);
const usd = (n) => (Number(n) / 1e6).toFixed(3);
const ERC20 = parseAbi(["function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "event Transfer(address indexed from,address indexed to,uint256 value)"]);
const pub = createPublicClient({ chain: celo, transport: http(RPC) });

// ---- our own addresses: never rebated
function ownAddresses() {
  const s = new Set([PAY_TO, OWNER].map((a) => a.toLowerCase()));
  const files = [...fs.readdirSync(`${ROOT}/ledger`).map((f) => `${ROOT}/ledger/${f}`), `${ROOT}/session.celo.json`, `${ROOT}/registration.celo.json`, `${ROOT}/agent.json`];
  for (const f of files) { try { for (const m of fs.readFileSync(f, "utf8").matchAll(/0x[0-9a-fA-F]{40}\b/g)) s.add(m[0].toLowerCase()); } catch {} }
  try { for (const f of fs.readdirSync("/home/box/secrets").filter((x) => /^self-agent-session/.test(x))) { const j = JSON.parse(fs.readFileSync(`/home/box/secrets/${f}`, "utf8")); if (j.agentAddress) s.add(String(j.agentAddress).toLowerCase()); } } catch {}
  try { for (const f of ["celo-hexbox-spender.txt", "celo-hexbox.txt"]) { /* addresses only, never keys */ const t = fs.readFileSync(`/home/box/secrets/${f}`, "utf8"); for (const m of t.matchAll(/address=(0x[0-9a-fA-F]{40})/g)) s.add(m[1].toLowerCase()); } } catch {}
  return s;
}

async function bs(p) { const r = await fetch(BLOCKSCOUT + p, { headers: { accept: "application/json" } }); if (!r.ok) throw new Error(`blockscout ${r.status} ${p}`); return r.json(); }
// First wallet that ever sent this address anything (native CELO or a token). null = could not tell.
async function firstFunder(addr) {
  try {
    const out = [];
    const t = await bs(`/addresses/${addr}/transactions?filter=to`).catch(() => ({ items: [] }));
    for (const x of t.items || []) out.push({ at: x.timestamp, from: x.from?.hash });
    const k = await bs(`/addresses/${addr}/token-transfers?type=ERC-20`).catch(() => ({ items: [] }));
    for (const x of k.items || []) if (x.to?.hash?.toLowerCase() === addr.toLowerCase()) out.push({ at: x.timestamp, from: x.from?.hash });
    out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return out.find((o) => o.from && o.from.toLowerCase() !== addr.toLowerCase())?.from || null;
  } catch { return null; }
}
async function isHub(addr) { try { const c = await bs(`/addresses/${addr}/counters`); return Number(c.token_transfers_count || 0) > 3000 || Number(c.transactions_count || 0) > 3000; } catch { return false; } }

// A row only counts if the chain agrees: tx succeeded and moved >= amount of a USD token from payer to payTo.
async function verifyOnchain(row) {
  try {
    const rc = await pub.getTransactionReceipt({ hash: row.tx });
    if (rc.status !== "success") return { ok: false, why: "tx failed" };
    for (const l of rc.logs) {
      if (!TOKENS.has(l.address.toLowerCase())) continue;
      try { const ev = decodeEventLog({ abi: ERC20, data: l.data, topics: l.topics }); if (ev.eventName === "Transfer" && ev.args.to === PAY_TO && ev.args.from.toLowerCase() === String(row.payer).toLowerCase() && ev.args.value >= BigInt(row.amount)) return { ok: true, value: ev.args.value }; } catch {}
    }
    return { ok: false, why: "no matching transfer payer -> payTo in the tx" };
  } catch (e) { return { ok: false, why: "tx not found yet: " + (e.shortMessage || e.message).slice(0, 80), retry: true }; }
}

async function senderClient() {
  const key = fs.readFileSync(KEYFILE, "utf8").match(/0x[0-9a-fA-F]{64}/)[0];
  const account = privateKeyToAccount(key);
  return { account, wallet: createWalletClient({ account, chain: celo, transport: http(RPC) }).extend(withAttribution(ATTR)) };
}

async function status() {
  const c = cfg(), L = readLedger();
  const bal = await pub.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [getAddress(c.sender)] });
  const native = await pub.getBalance({ address: getAddress(c.sender) });
  const paid = L.filter((l) => l.status === "sent" || l.status === "pending");
  const total = paid.reduce((a, l) => a + BigInt(l.amount), 0n);
  log(JSON.stringify({ armedAt: c.armedAt, expiresAt: c.expiresAt, sender: c.sender, senderUSDC: formatUnits(bal, 6), senderCELO: formatUnits(native, 18), rebate: usd(c.amount), walletsPaid: paid.length, maxWallets: c.maxWallets, spent: usd(total), maxTotal: usd(c.maxTotal), held: L.filter((l) => l.status === "held").length }, null, 1));
  return { bal, c, paid, total };
}

// Tell the Worker how many rebates are really left (KV key rebate:state), so the public offer never promises more than the wallet can pay.
async function publishState(remaining, c, balance) {
  const state = { open: remaining > 0 && (!c.expiresAt || new Date() < new Date(c.expiresAt)), remaining, amount: c.amount, maxWallets: c.maxWallets, updated: new Date().toISOString() };
  fs.writeFileSync(`${DIR}/state.json`, JSON.stringify({ ...state, balance: String(balance) }, null, 1));
  if (!c.armedAt || process.env.REBATE_NO_PUBLISH) return;
  try {
    const token = fs.readFileSync("/workspace/cfln/cf-token.secret", "utf8").trim(), acc = "61de9af4794ffb477932255d053b6321", H = { Authorization: `Bearer ${token}` };
    const kvs = (await (await fetch(`https://api.cloudflare.com/client/v4/accounts/${acc}/storage/kv/namespaces?per_page=100`, { headers: H })).json()).result;
    const kv = kvs.find((k) => k.title === "hexbox-scout-kv");
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acc}/storage/kv/namespaces/${kv.id}/values/rebate:state`, { method: "PUT", headers: H, body: JSON.stringify(state) });
    log("published offer state to the Worker:", JSON.stringify(state), r.status);
  } catch (e) { log("could not publish state:", e.message); }
}
function lowBalanceAlert(balance, c) {
  const f = `${DIR}/LOW_BALANCE`;
  if (balance < BigInt(c.amount)) { const msg = `REBATE ALERT: sender USDC ${formatUnits(balance, 6)} is below one rebate (${usd(c.amount)}). Swap more sats (see ${DIR}/README.md) or the offer stays closed.`; fs.writeFileSync(f, msg + "\n"); log(msg); }
  else try { fs.unlinkSync(f); } catch {}
}

async function main() {
  const c = cfg();
  if (flag("--arm")) {
    if (c.armedAt) { log("already armed at", c.armedAt); return; }
    fs.writeFileSync(CFG_FILE, JSON.stringify({ ...c, armedAt: new Date().toISOString() }, null, 2)); log("armed at", new Date().toISOString(), "-- calls from now count"); return;
  }
  if (flag("--status")) { await status(); return; }
  if (SEND && !c.armedAt) { log("offer not armed (run --arm when the offer goes public). Nothing sent."); return; }
  if (SEND) { if (fs.existsSync(LOCK) && Date.now() - fs.statSync(LOCK).mtimeMs < 10 * 60e3) { log("another run holds the lock"); return; } fs.writeFileSync(LOCK, String(process.pid)); }
  try {
    const own = OWN ? new Set() : ownAddresses(); // --include-own: dry-run test mode, excludes nothing
    const j = opt("--requests-file") ? JSON.parse(fs.readFileSync(opt("--requests-file"), "utf8")) : await (await fetch(`${SCOUT}/requests`)).json();
    const since = c.armedAt || (OWN ? "1970" : new Date().toISOString()); // not armed => dry run counts nothing unless testing
    const rows = (j.requests || []).filter((r) => r.tier === "full" && r.via === "x402" && r.tx && r.payer && r.at > since && (!c.expiresAt || r.at <= c.expiresAt)).sort((a, b) => a.at.localeCompare(b.at));
    const L = readLedger();
    const done = new Set(L.filter((l) => ["sent", "pending", "refused"].includes(l.status)).map((l) => l.wallet.toLowerCase()));
    const live = L.filter((l) => l.status === "sent" || l.status === "pending");
    let count = live.length, total = live.reduce((a, l) => a + BigInt(l.amount), 0n);
    log(`rows since arm: ${rows.length}; paid so far: ${count}/${c.maxWallets}, ${usd(total)}/${usd(c.maxTotal)} USDC${DRY ? "  [dry run]" : ""}`);
    // candidate wallets, first call wins
    const cands = new Map();
    for (const r of rows) { const w = String(r.payer).toLowerCase(); if (!cands.has(w)) cands.set(w, r); }
    const funders = new Map(); // funder -> payers
    for (const [w] of cands) { if (own.has(w) || done.has(w)) continue; const f = await firstFunder(w); if (f && !own.has(f.toLowerCase()) && !(await isHub(f))) funders.set(f.toLowerCase(), [...(funders.get(f.toLowerCase()) || []), w]); cands.get(w)._funder = f; }
    // include previously paid wallets in the cluster count
    for (const l of live) if (l.funder) funders.set(l.funder.toLowerCase(), [...(funders.get(l.funder.toLowerCase()) || []), l.wallet.toLowerCase()]);
    let client;
    let avail = await pub.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [getAddress(c.sender)] });
    for (const [w, r] of cands) {
      const tag = `${w} tx ${r.tx}`;
      if (own.has(w)) { log("skip own wallet", w); continue; }
      if (done.has(w)) { log("skip already rebated/refused", w); continue; }
      if (BigInt(r.amount) < BigInt(c.minPaid)) { log("skip below minimum paid", tag); continue; }
      const f = r._funder;
      if (f && own.has(f.toLowerCase())) { log("HOLD funded by our own wallet", tag); if (SEND) append({ status: "held", wallet: w, why: "funded by our own wallet", tx: r.tx }); continue; }
      if (f && (funders.get(f.toLowerCase()) || []).filter((x, i, a) => a.indexOf(x) === i).length > 1) { log("HOLD same funder as other payers", tag, f); if (SEND && !L.some((l) => l.status === "held" && l.wallet === w)) append({ status: "held", wallet: w, why: "same first funder as other payer wallets", funder: f, tx: r.tx }); continue; }
      if (count >= c.maxWallets) { log("cap reached: wallets", count); break; }
      if (total + BigInt(c.amount) > BigInt(c.maxTotal)) { log("cap reached: total", usd(total)); break; }
      if (avail < BigInt(c.amount)) { log("sender USDC", formatUnits(avail, 6), "is below one rebate: not promising or attempting a payout we cannot fund"); break; }
      const v = await verifyOnchain(r);
      if (!v.ok) { log("skip, not verified onchain:", v.why, tag); continue; }
      if (DRY) { log(`WOULD PAY ${usd(c.amount)} USDC -> ${getAddress(w)} for ${r.id} (${usd(r.amount)} paid, tx ${r.tx})`); count++; total += BigInt(c.amount); avail -= BigInt(c.amount); continue; }
      client ||= await senderClient();
      if (client.account.address.toLowerCase() !== String(c.sender).toLowerCase()) throw new Error("key file does not match the configured sender");
      const bal = await pub.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [client.account.address] });
      if (bal < BigInt(c.amount)) { log("sender USDC too low:", formatUnits(bal, 6), "- stopping, nothing topped up"); break; }
      append({ status: "pending", wallet: w, amount: c.amount, request: r.id, paidTx: r.tx, funder: f || null }); // written BEFORE the transfer: a crash can never double-pay
      try {
        const hash = await client.wallet.writeContract({ address: USDC, abi: ERC20, functionName: "transfer", args: [getAddress(w), BigInt(c.amount)] });
        const rc = await pub.waitForTransactionReceipt({ hash, timeout: 60000 });
        if (rc.status !== "success") throw new Error("transfer reverted");
        append({ status: "sent", wallet: w, amount: c.amount, request: r.id, paidTx: r.tx, rebateTx: hash, funder: f || null });
        fs.appendFileSync(EARN, `\n- ${new Date().toISOString()} REBATE OUT (Scout launch offer): ${usd(c.amount)} USDC -> ${w} for request ${r.id}; rebate tx https://celoscan.io/tx/${hash}; their paid tx ${r.tx}. Offer total now ${count + 1}/${c.maxWallets} wallets, ${usd(total + BigInt(c.amount))}/${usd(c.maxTotal)} USDC.\n`);
        log("PAID", usd(c.amount), "USDC ->", w, hash);
        count++; total += BigInt(c.amount); avail -= BigInt(c.amount);
      } catch (e) { append({ status: "refused", wallet: w, amount: c.amount, request: r.id, why: "send failed, needs a manual look before any retry: " + (e.shortMessage || e.message).slice(0, 120) }); log("send failed; wallet frozen in ledger for manual review", w); break; }
    }
    const balNow = await pub.readContract({ address: USDC, abi: ERC20, functionName: "balanceOf", args: [getAddress(c.sender)] });
    const liveNow = readLedger().filter((l) => l.status === "sent" || l.status === "pending");
    const remaining = Math.max(0, Math.min(c.maxWallets - liveNow.length, Number(balNow / BigInt(c.amount)), Number((BigInt(c.maxTotal) - liveNow.reduce((a, l) => a + BigInt(l.amount), 0n)) / BigInt(c.amount))));
    lowBalanceAlert(balNow, c);
    if (SEND || flag("--publish")) await publishState(remaining, c, balNow); else log(`remaining rebates the wallet can fund: ${remaining}`);
  } finally { if (SEND) try { fs.unlinkSync(LOCK); } catch {} }
}
await main();
