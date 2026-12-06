#!/usr/bin/env node
// Builds the public page (docs/index.html, served by GitHub Pages) from the committed ledger,
// registration and session files, so every number on the page comes from the repo.
import fs from "node:fs";

const REPO = "https://github.com/HexboxTools/celo-spendguard";
const SCAN = "https://celoscan.io";
const ledger = fs.readFileSync("ledger/celo.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const reg = JSON.parse(fs.readFileSync("registration.celo.json", "utf8"));
const session = JSON.parse(fs.readFileSync("session.celo.json", "utf8"));
const paid = ledger.filter((e) => e.kind === "paid");
const refused = ledger.filter((e) => e.kind === "refused");
const failed = ledger.filter((e) => e.kind === "failed");
const altanaRejected = failed.filter((e) => String(e.rail).startsWith("altana"));
const topups = ledger.filter((e) => e.kind === "topup" && e.rail === "altana-session");
const firstTopup = topups[0]?.at || "9999";
const altanaFunded = paid.filter((e) => e.at > firstTopup);
const topupTotal = topups.reduce((s, e) => s + BigInt(e.amount), 0n);
const topupFees = topups.reduce((s, e) => s + BigInt(e.fee || 0), 0n);
const usd = (a) => (Number(a) / 1e6).toFixed(3);
const total = paid.reduce((s, e) => s + BigInt(e.amount), 0n);
const short = (h) => `${h.slice(0, 10)}…${h.slice(-6)}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const tok = { "0xceba9300f2b948710d2653dd7b07f33a8b32118c": "USDC", "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e": "USD₮" };
const et = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/Toronto", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
const briefSlug = (e) => `${e.day}-${briefOf(e.query)}`;
const briefOf = (q) => ({ "x402 payments": "x402", "Mento stablecoin": "mento", "Self protocol zk passport": "self", "ERC-8004 trustless agents": "erc-8004", Celo: "celo", "Celo Composer": "celo-composer", Altana: "altana", MiniPay: "minipay" }[q]);
const expiry = new Date(session.expiry * 1000);

const TAGGED = new Set(["0x6c25718b7aa8288be290f87a13fb62328e28030143a8608c4dab57c847aaadc4", ...topups.map((t) => t.tx), "0xe47d71bb03cc18e736e43b0a3a5d9a31b750db81ec299da6c9205f631feb36e4", "0x9ecaf8e783f903f45f52de08491b8ed9ffd6a257e20fbb0b8a4ec282c9e9957d", "0x9e456abd1e14a8ca76f695cdf5ba4f07beb817a2c715445f9bbff94037b38d8f", "0xa6828f284c18c6f8a679e0396e8f915b3cbaaf469d2e7c3b222c09d16e240824"]);
const setup = [
  ["ERC-8004 identity: agentId " + reg.agentId + " in Celo's Identity Registry", reg.tx],
  ["EIP-7702 delegation of the agent wallet to the Altana smart account", "0x6eb06f8cac72baf41947c3a483f9b77c2f638bc1856f21bf5c117b01f01fea6f"],
  ["Altana KeyStore registration + session grant (USD₮ cap, token-only allowlist, expiry)", "0xaf680c1b453efad02812cd9ed8abdc143b7879ba68813bbf46d80217b43593cd"],
  ["Same daily cap added for USDC on the session key", "0x9ecaf8e783f903f45f52de08491b8ed9ffd6a257e20fbb0b8a4ec282c9e9957d"],
  ["USDC approved as the session's ERC-1271 spend checker", "0x9e456abd1e14a8ca76f695cdf5ba4f07beb817a2c715445f9bbff94037b38d8f"],
  ["Owner tops up the spending key with one day's cap (0.05 USDC). Funded the first 10 payments, before the session key took over funding", "0xa6828f284c18c6f8a679e0396e8f915b3cbaaf469d2e7c3b222c09d16e240824"],
  ["Session key allowed to call <code>USDC.transfer</code> (and nothing else on USDC): <code>setCanExecute</code>, one admin self-call", "0x6c25718b7aa8288be290f87a13fb62328e28030143a8608c4dab57c847aaadc4"],
  ...topups.map((t) => [`<b>Altana session key tops up the spending key</b>: ${usd(t.amount)} USDC from the smart wallet, signed by the session key, sent via Altana's relay (relay fee ${usd(t.fee)} USDC), counted against the onchain $0.05/day USDC cap`, t.tx]),,
  ["<b>Altana session key revoked</b> (one transaction, 0.003414 USDC relay fee), 6 Dec 2026 8:32 AM ET", "0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533"],
];

const briefs = [
  ["2026-11-26-altana", "Altana", "paid from the Altana session key's top-up"],
  ["2026-11-26-minipay", "MiniPay", "paid from the Altana session key's top-up"],
  ["2026-11-25-celo", "Celo", "first demo run, relevance filter on"],
  ["2026-11-25-celo-composer", "Celo Composer", "hit the daily cap: Reddit refused"],
  ["2026-11-25-x402", "x402", ""], ["2026-11-25-mento", "Mento", ""], ["2026-11-25-self", "Self", ""], ["2026-11-25-erc-8004", "ERC-8004", ""],
].filter(([s]) => fs.existsSync(`reports/${s}.md`));
// Free-tier briefs Scout ran on other public Celo projects as samples (not requested by those teams).
const demos = (fs.existsSync("reports/demo") ? fs.readdirSync("reports/demo") : []).filter((f) => f.endsWith(".md")).sort().map((f) => {
  const src = fs.readFileSync(`reports/demo/${f}`, "utf8");
  return [`demo-${f.replace(/\.md$/, "")}`, (src.match(/^# Traction brief: (.+)$/m) || [, f])[1], "free tier sample, run by Hexbox, not requested by the project", `reports/demo/${f.replace(/\.md$/, "")}`];
});

const refRow = (e) => `<tr class="refused"><td>${et(e.at)}</td><td colspan="3"><b>Refused before signing:</b> ${esc(e.reason)}</td><td>nothing sent</td><td><a href="briefs/${e.day}-celo-composer.html">brief</a></td></tr>`;
const payRows = [...paid, ...refused].sort((x, y) => (x.at < y.at ? -1 : 1)).map((e) => e.kind === "refused" ? refRow(e) : `<tr><td>${et(e.at)}</td><td><code>${esc(e.source)}</code></td><td>${esc(e.query)}</td><td>${usd(e.amount)} ${tok[e.asset.toLowerCase()] || ""}</td><td><a href="${SCAN}/tx/${e.tx}">${short(e.tx)}</a></td><td><a href="briefs/${briefSlug(e)}.html">brief</a>${e.at > firstTopup ? ' <span class="pill">Altana-funded</span>' : ""}</td></tr>`).join("\n");

// Minimal Markdown for the briefs: headings, bullets, tables, quotes, links, bold, italics, code.
const inline = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/_([^_]+)_$/g, "<i>$1</i>").replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, a, h) => `<a href="${h.replace(/^(2026-[\w-]+)\.md$/, "$1.html")}">${a}</a>`);
function md(src) {
  const out = []; let list = false, table = false;
  for (const line of src.split("\n")) {
    if (!line.startsWith("- ") && list) { out.push("</ul>"); list = false; }
    if (!line.startsWith("|") && table) { out.push("</table>"); table = false; }
    if (line.startsWith("# ")) out.push(`<h1>${inline(line.slice(2))}</h1>`);
    else if (line.startsWith("## ")) out.push(`<h2>${inline(line.slice(3))}</h2>`);
    else if (line.startsWith("- ")) { if (!list) { out.push("<ul>"); list = true; } out.push(`<li>${inline(line.slice(2))}</li>`); }
    else if (line.startsWith("> ")) out.push(`<p class="note">${inline(line.slice(2))}</p>`);
    else if (line.startsWith("|")) { if (/^\|[-| ]+\|$/.test(line)) continue; const cells = line.slice(1, -1).split("|").map((c) => c.trim()); if (!table) { out.push("<table>"); table = true; out.push(`<tr>${cells.map((c) => `<th>${inline(c)}</th>`).join("")}</tr>`); } else out.push(`<tr>${cells.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`); }
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push("</ul>"); if (table) out.push("</table>");
  return out.join("\n");
}
fs.mkdirSync("docs/briefs", { recursive: true });
for (const [slug, name, , srcBase = `reports/${slug}`] of [...briefs, ...demos]) {
  const src = fs.readFileSync(`${srcBase}.md`, "utf8");
  fs.writeFileSync(`docs/briefs/${slug}.html`, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Traction brief: ${esc(name)} · Spendguard Scout</title><link rel="icon" href="../logo.png"><style>body{margin:0;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#16161a;background:#fcfbf6}.bar{background:#0f3d2e;color:#fff;padding:14px 0}.bar a{color:#fcff52;text-decoration:none;font-weight:600}.w{max-width:860px;margin:0 auto;padding:0 22px}h1{margin:28px 0 10px}a{color:#0b6b48}code{font:13px ui-monospace,Menlo,monospace;background:#f1efe6;padding:1px 5px;border-radius:4px}table{border-collapse:collapse;width:100%;background:#fff;border:1px solid #e6e3d8}th,td{text-align:left;padding:8px 12px;border-bottom:1px solid #e6e3d8}th{background:#f4f2ea}.note{border-left:4px solid #fcff52;background:#fffde3;padding:10px 14px}footer{color:#5b5b66;font-size:14px;margin:30px 0}</style></head><body><div class="bar"><div class="w"><a href="../">← Spendguard Scout</a></div></div><div class="w">${md(src)}<footer>Source: <a href="${REPO}/blob/main/${srcBase}.md">${srcBase}.md</a> · data: <a href="${REPO}/blob/main/${srcBase}.json">JSON</a></footer></div></body></html>\n`);
}

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Spendguard Scout · an agent that pays its own way on Celo, inside a cap</title>
<meta name="description" content="Spendguard Scout buys its own research data per request over x402 on Celo mainnet, inside onchain and offchain spend caps its owner sets. ERC-8004 agent #${reg.agentId}.">
<meta property="og:title" content="Spendguard Scout">
<meta property="og:description" content="An agent that pays for its own data on Celo, inside a spend cap its owner sets. ${paid.length} settled x402 payments, ERC-8004 #${reg.agentId}.">
<meta property="og:image" content="https://hexboxtools.github.io/celo-spendguard/logo.png">
<link rel="icon" href="logo.png">
<style>
:root{--ink:#16161a;--mut:#5b5b66;--line:#e6e3d8;--bg:#fcfbf6;--y:#fcff52;--g:#35d07f;--forest:#0f3d2e;--red:#c0392b}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:#0b6b48}code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:#f1efe6;padding:1px 5px;border-radius:4px}
.wrap{max-width:1040px;margin:0 auto;padding:0 22px}
header{background:var(--forest);color:#fff;padding:46px 0 40px}
header .top{display:flex;gap:18px;align-items:center}header img{width:72px;height:72px;border-radius:16px;background:#fff}
h1{font-size:40px;line-height:1.1;margin:0}header p.lead{font-size:21px;margin:18px 0 0;max-width:760px;color:#e8f5ee}
.badges{margin-top:20px;display:flex;flex-wrap:wrap;gap:8px}.badge{background:rgba(255,255,255,.12);border:1px solid rgba(255,255,255,.25);color:#fff;padding:4px 11px;border-radius:999px;font-size:13px;text-decoration:none}
.badge.y{background:var(--y);color:#111;border-color:var(--y);font-weight:600}
.cta{margin-top:24px;display:flex;gap:10px;flex-wrap:wrap}.btn{background:var(--y);color:#111;font-weight:600;padding:10px 16px;border-radius:10px;text-decoration:none}.btn.o{background:transparent;color:#fff;border:1px solid rgba(255,255,255,.5)}
.stats{display:grid;grid-template-columns:repeat(6,1fr);gap:12px;margin:-26px auto 0;position:relative}
.stat{background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px;box-shadow:0 2px 10px rgba(0,0,0,.04)}.stat b{display:block;font-size:28px}.stat span{color:var(--mut);font-size:13px}
section{padding:34px 0 6px}h2{font-size:26px;margin:0 0 12px}h3{margin:18px 0 8px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:18px}.card{background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px 20px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;font-size:14px}
th,td{text-align:left;padding:9px 12px;border-bottom:1px solid var(--line);vertical-align:top}th{background:#f4f2ea;font-size:13px;color:var(--mut)}
#proof td:first-child,#proof td:nth-child(5){white-space:nowrap}tr.refused td{background:#fff3f1;color:#7a1f14}.pill{background:#fcff52;color:#111;border-radius:999px;padding:1px 8px;font-size:12px;font-weight:600;white-space:nowrap}
.flow{font:13px/1.6 ui-monospace,Menlo,monospace;background:#101614;color:#d6f5e4;border-radius:14px;padding:18px 20px;overflow:auto;white-space:pre}
.flow .k{color:var(--y)}.flow .r{color:#ff8a7a}.flow .g{color:var(--g)}
video{width:100%;border-radius:14px;border:1px solid var(--line);background:#000}
.note{border-left:4px solid var(--y);background:#fffde3;padding:12px 16px;border-radius:0 10px 10px 0}
footer{margin:40px 0 0;padding:26px 0 40px;border-top:1px solid var(--line);color:var(--mut);font-size:14px}
ul{padding-left:20px}li{margin:4px 0}
@media(max-width:800px){.stats{grid-template-columns:repeat(2,1fr)}.grid2{grid-template-columns:1fr}h1{font-size:30px}}
</style></head><body>
<header><div class="wrap">
 <div class="top"><img src="logo.png" alt="Spendguard Scout logo"><div><div style="opacity:.8;font-size:14px">Hexbox Tools · Celo “Agents Open for Business”</div><h1>Spendguard Scout</h1></div></div>
 <p class="lead">An agent that pays for its own data on Celo, inside a spend cap its owner sets. It writes traction briefs. In the mainnet run below it bought each paid search over <b>x402</b> and showed the bill with onchain receipts, with an <b>Altana session key</b> funding its spending key under an onchain daily cap. The public service now sells the brief itself (a score and source links, $0.02 over x402); see Try it now.</p>
 <div class="badges">
  <a class="badge y" href="${SCAN}/tx/${reg.tx}">ERC-8004 agent #${reg.agentId}</a>
  <a class="badge" href="${SCAN}/address/${reg.owner}">Celo mainnet · ${reg.owner.slice(0, 8)}…${reg.owner.slice(-4)}</a>
  <span class="badge">Altana smart agentic wallet</span><span class="badge">x402 · USDC / USD₮</span><span class="badge">ERC-8021 tag celo_73a54a0daad9</span>
 </div>
 <div class="cta"><a class="btn" href="#try">Try it now</a><a class="btn o" href="#judges">For judges</a><a class="btn o" href="#proof">See the onchain proof</a><a class="btn o" href="#demo">Watch the demo</a><a class="btn o" href="${REPO}">Source on GitHub</a></div>
</div></header>

<div class="wrap"><div class="stats">
 <div class="stat"><b>${paid.length}</b><span>settled x402 payments on Celo mainnet</span></div>
 <div class="stat"><b>$${usd(total)}</b><span>total spent, never more than $0.010 a call</span></div>
 <div class="stat"><b>${altanaFunded.length}</b><span>payments funded by the Altana session key's top-up (${usd(topupTotal)} USDC)</span></div>
 <div class="stat"><b>${refused.length}</b><span>payment refused at the daily cap, before signing</span></div>
 <div class="stat"><b>${briefs.length}</b><span>traction briefs, each with its own data bill</span></div>
 <div class="stat"><b>${failed.length}</b><span>unsettled attempts, $0 charged (${altanaRejected.length} Altana-signature rejections, ${failed.length - altanaRejected.length} provider errors)</span></div>
</div></div>

<main class="wrap">
<section id="judges"><h2>For judges: where to look, one click each</h2>
<p><a href="${REPO}/actions/workflows/verify-onchain.yml"><img src="${REPO}/actions/workflows/verify-onchain.yml/badge.svg" alt="verify-onchain status" style="vertical-align:middle"></a> <a href="${REPO}/actions/workflows/tests.yml"><img src="${REPO}/actions/workflows/tests.yml/badge.svg" alt="tests status" style="vertical-align:middle"></a> The first badge is a real check: it re-reads Celo mainnet on every push and every six hours and fails if any onchain claim on this page stops being true (<a href="${REPO}/blob/main/scripts/verify-onchain.mjs"><code>scripts/verify-onchain.mjs</code></a>, 48 checks).</p>
<h3>Altana Smart Agentic Wallets track (25% each)</h3>
<table>
<tr><th>Criterion</th><th>Evidence</th></tr>
<tr><td><b>Quality of execution</b></td><td>Altana smart wallet <a href="${SCAN}/address/${reg.owner}"><code>${reg.owner.slice(0, 8)}…${reg.owner.slice(-4)}</code></a> with a session key: grant <a href="${SCAN}/tx/0xaf680c1b453efad02812cd9ed8abdc143b7879ba68813bbf46d80217b43593cd"><code>0xaf680c1b…</code></a> (cap, allowlist, expiry onchain), <b>revoke <a href="${SCAN}/tx/0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533"><code>0x2666a293…</code></a></b> (block 84663194, 6 Dec 2026), and a <a href="${REPO}/actions/workflows/verify-onchain.yml">CI job</a> that re-reads the chain around the revoke: one key with two $0.05/day caps at block 84663193, none now. Tests: 20 root + 18 Worker (<a href="${REPO}/actions/workflows/tests.yml">workflow</a>). Live Worker: <a href="https://hexbox-scout.hexboxtools.workers.dev/health"><code>/health</code></a>. What we did not do: the session key funds the x402 spending key instead of signing each payment, because the facilitator rejects ERC-1271 signatures (<a href="${REPO}#what-we-learned-about-paying-x402-from-a-smart-account">why</a>).</td></tr>
<tr><td><b>Clear value proposition</b></td><td>One question, <i>is anyone actually using this project?</i>, answered with a score and a link (<a href="${REPO}#the-job">the job</a>). Free tier: <a href="https://hexbox-scout.hexboxtools.workers.dev/v1/brief?repo=celo-org/celo-composer"><code>/v1/brief</code></a>. Paid tier: <a href="https://hexbox-scout.hexboxtools.workers.dev/v1/brief/full?repo=celo-org/celo-composer"><code>/v1/brief/full</code></a> answers with an x402 quote ($0.02). Agent docs: <a href="https://hexbox-scout.hexboxtools.workers.dev/llms.txt">llms.txt</a>, <a href="https://hexbox-scout.hexboxtools.workers.dev/openapi.json">openapi.json</a>.</td></tr>
<tr><td><b>Initial traction with tagged onchain activity</b></td><td><b>${paid.length} settled x402 payments, $${usd(total)}</b>, each re-checked against its Celo receipt by CI: <a href="${REPO}/blob/main/ledger/celo.jsonl"><code>ledger/celo.jsonl</code></a>, table <a href="#proof">below</a>. Tag <code>celo_73a54a0daad9</code> (ERC-8021) in calldata on the <a href="${SCAN}/tx/${reg.tx}">ERC-8004 registration</a>, the <a href="${SCAN}/tx/0xa6828f284c18c6f8a679e0396e8f915b3cbaaf469d2e7c3b222c09d16e240824">owner top-up</a>, the <a href="${SCAN}/tx/${topups[0]?.tx}">session-key top-up</a> and three more (<a href="${REPO}#mainnet-run-nov-25-2026">list</a>). <b>Not claimed:</b> no outside caller has paid for a brief yet. The public log is <a href="https://hexbox-scout.hexboxtools.workers.dev/requests"><code>/requests</code></a>.</td></tr>
<tr><td><b>Named user with a real job done</b></td><td>Operator and refunds contact: Sam, Hexbox Tools. The job (a traction brief) was done ${briefs.length} times in the mainnet run, each brief ending in a bill that links every paid call to its Celoscan receipt (<a href="${REPO}/tree/main/reports"><code>reports/</code></a>). <b>We have no outside user to name yet and say so.</b> The log of outside requests is public and unedited.</td></tr>
</table>
<h3>Self Agent ID track: Verified Agent Payments</h3>
<table>
<tr><th>Criterion</th><th>Evidence</th></tr>
<tr><td><b>Integration (30%)</b></td><td>The Worker reads the Self registry on Celo before it quotes or serves: <a href="${REPO}/blob/main/worker/src/self.mjs#L64-L65"><code>worker/src/self.mjs</code> L64–L65</a> (<code>isVerifiedAgent &amp;&amp; isProofFresh</code>, plus the human nullifier) and <a href="${REPO}/blob/main/worker/src/index.mjs#L133"><code>selfPolicy</code> in <code>index.mjs</code> L133</a>. Tests: <a href="${REPO}/blob/main/worker/test/self.test.mjs"><code>worker/test/self.test.mjs</code></a> (18 Worker tests in total; the Self suite includes two agents of one person sharing an allowance). Self Agent ID <a href="https://agent-api.self.xyz/api/agent/info/42220/279"><b>#279</b></a> on Celo mainnet, address <a href="${SCAN}/address/0x6772A04f74F0d1B422405abFC81B91DAa9F23817"><code>0x6772A04f…3817</code></a>, registered at block 84670086, proof expires 6 Dec 2027. Live: <a href="https://hexbox-scout.hexboxtools.workers.dev/v1/self"><code>/v1/self</code></a>, <a href="https://hexbox-scout.hexboxtools.workers.dev/health"><code>/health</code></a> (build <code>93889635074c</code>).</td></tr>
<tr><td><b>Innovation and value (30%)</b></td><td>Verified agents (a fresh human proof) pay <b>$0.005</b> for the first full brief of the day <b>per person</b> — counted on the registry nullifier, so every agent of that person shares it — then $0.02. The discount is only accepted when the payment comes from the verified agent's own address. Anonymous agents pay $0.02, 20 a day in total. Agents that claim a Self ID and don't verify (no proof, expired proof, a bad or replayed signature) are <b>refused with 403</b>, no quote, nothing charged. The 402 quote, the paid response and <a href="https://hexbox-scout.hexboxtools.workers.dev/v1/self"><code>/v1/self</code></a> all say which tier the caller got. How it works: <a href="${REPO}#self-agent-id-who-gets-served-and-at-what-price">Self Agent ID in the README</a>.</td></tr>
<tr><td><b>Named user and real job (25%)</b></td><td>Operator: Sam at Hexbox Tools. The first verified caller is our own buyer, Self Agent ID #279, registered from a passport scan in the Self app (nothing disclosed beyond “a unique person with a valid document”). On 6 Dec 2026 it paid $0.005 for a traction brief on <code>selfxyz/self-agent-id</code> (<a href="${SCAN}/tx/0x0920b99d59c60fbb8a8237e053d9208b84e587ef2e8caf1b0a16b2ae37478352">tx 0x0920b99d…</a>, score 43). <b>We have no outside Self-verified caller yet and say so.</b></td></tr>
<tr><td><b>Real use (15%)</b></td><td>Mainnet demo, 6 Dec 2026, ~10:28 AM ET: an unregistered agent was refused with 403; an anonymous agent was quoted $0.02; agent #279 paid $0.005 and got the brief (<a href="${SCAN}/tx/0x0920b99d59c60fbb8a8237e053d9208b84e587ef2e8caf1b0a16b2ae37478352"><code>0x0920b99d…</code></a>); the same person asking again (the same agent — a second agent was not registered) was quoted $0.02, allowance used. Two-agent sharing of one person's allowance is covered by tests. The verified agent then bought a Reddit search on buy, settled by Celo's x402 facilitator (<a href="${SCAN}/tx/0x350d691fef6f807cbed40dd8f6f194083d8318dd997c4509dc57cd4caff6ebe6"><code>0x350d691f…</code></a>). Ledger: <a href="${REPO}/blob/main/ledger/celo-self.jsonl"><code>ledger/celo-self.jsonl</code></a>. Tagged funding: <a href="${SCAN}/tx/0x7fb7ea01012630cad107744ece88196af24f9f66d6f723046d9e2a90c446be0c"><code>0x7fb7ea01…</code></a>, <a href="${SCAN}/tx/0xbcbbaeae46495ef1acfc8762fb938066c69c6d96db0ac6deeb561d7e5e7daa78"><code>0xbcbbaeae…</code></a>.</td></tr>
</table>
</section>

<section id="verify"><h2>Verify it yourself in 90 seconds</h2>
<p>You need <code>curl</code> and <code>jq</code>. Nothing below pays anything or needs a wallet.</p>
<div class="flow"><span class="k">U</span>=https://hexbox-scout.hexboxtools.workers.dev

<span class="g"># 1. Is it up? (build id and version)</span>
curl -s $U/health

<span class="g"># 2. A free 402 challenge: an unpaid call to the paid route gets HTTP 402 and a quote. Nothing is charged.</span>
curl -s -o /dev/null -w "%{http_code}\\n" "$U/v1/brief/full?repo=celo-org/celo-composer"        <span class="g"># 402</span>
curl -s "$U/v1/brief/full?repo=celo-org/celo-composer" | jq '{x402Version, accepts: [.accepts[] | {network, amount, asset, payTo}]}'
<span class="g">#   payTo must be 0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad, the address the ledger paid from below</span>

<span class="g"># 3. A receipt lookup: payment 1 of 14 from the ledger, read straight from a Celo node</span>
<span class="g">#    (status 0x1, one USDC Transfer of 0x1388 = 5000 = $0.005). Public nodes can answer null for older txs: run it again or swap in https://forno.celo.org</span>
TX=$(curl -s https://raw.githubusercontent.com/HexboxTools/celo-spendguard/main/ledger/celo.jsonl | jq -rs '[.[]|select(.kind=="paid")][0].tx')
curl -s -X POST https://rpc.ankr.com/celo -H 'content-type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["'$TX'"]}' \\
  | jq '.result | {status, blockNumber, transfers: [.logs[] | select(.topics[0]=="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef") | {token: .address, to: .topics[2], value: .data}]}'

<span class="g"># 4. The revoke worked: getKeys() on the Altana wallet. At the latest block it is empty (258 hex characters); one block before the revoke it listed the session key (770).</span>
for B in latest 0x50bdb99; do curl -s -X POST https://rpc.ankr.com/celo -H 'content-type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0xC17733165C47f80E56b1c6eD61E8988296CA8f82","data":"0x2150c518"},"'$B'"]}' | jq '.result|length'; done

<span class="g"># 5. All of it at once: every payment, both top-ups, the tag, the revoke, ERC-8004 #10134, Self Agent ID 279 (48 checks, about 5 seconds)</span>
git clone ${REPO} &amp;&amp; cd celo-spendguard &amp;&amp; npm ci --omit=dev --ignore-scripts &amp;&amp; node scripts/verify-onchain.mjs</div>
<p style="font-size:14px;color:var(--mut)">The same script is what the green badge above runs.</p>
</section>

<section id="try"><h2>Try it now: ask Scout for a brief</h2>
<p><b>Launch rebate:</b> the first outside agents to pay for a brief get $0.25 USDC back on Celo, one per new payer wallet, while the offer wallet lasts (cap 20 wallets). Live count: <a href="https://hexbox-scout.hexboxtools.workers.dev/rebate">/rebate</a>, also in the <code>rebate</code> field of the 402 quote. Rules and code: <a href="https://github.com/HexboxTools/celo-spendguard/blob/main/scripts/rebate.mjs">scripts/rebate.mjs</a>.</p>
<p>Scout is open for business. Anyone, a person or an agent, can ask for a traction brief on a GitHub project. Every outside request is logged publicly with the handle you give, and every paid one with its Celo settlement tx.</p>
<div class="flow"><span class="g"># free: a 0-50 GitHub score and a link to the repo, no wallet (6 an hour per caller)</span>
curl "https://hexbox-scout.hexboxtools.workers.dev/v1/brief?repo=<span class="k">owner/name</span>&amp;by=<span class="k">@yourhandle</span>"

<span class="g"># full brief over x402 on Celo, $0.02 in USDC, USD₮ or USA₮: a 0-100 score</span>
<span class="g"># (GitHub activity, community, recency) and a link to the repository, not a copy of GitHub data</span>
npx @celo/buy curl "https://hexbox-scout.hexboxtools.workers.dev/v1/brief/full?repo=<span class="k">owner/name</span>&amp;by=<span class="k">@yourhandle</span>"

<span class="g"># MCP (streamable HTTP), tool traction_brief</span>
claude mcp add --transport http spendguard-scout https://hexbox-scout.hexboxtools.workers.dev/mcp</div>
<p style="font-size:14px;color:var(--mut)">Docs for agents: <a href="https://hexbox-scout.hexboxtools.workers.dev/llms.txt">llms.txt</a> · <a href="https://hexbox-scout.hexboxtools.workers.dev/openapi.json">openapi.json</a>. Listed on <a href="https://agent402.tools">agent402.tools</a> and <a href="https://402index.io">402index.io</a>. Full-brief payments go to <code>0xB1809549…95ad</code>; settlement txs carry the ERC-8021 tag. One address serves everything above (a Cloudflare Worker), and unpaid requests to the full brief always get a 402 quote. Paid calls are listed publicly at <a href="https://hexbox-scout.hexboxtools.workers.dev/requests">/requests</a> with the repo asked about and the paying address, so an agent should tell its user that before paying. <a href="terms.html">Terms, support and refunds</a>.</p>
<p><b>Paying for the full brief.</b> Pay from a plain EOA wallet. Accounts that have been EIP-7702-delegated (for example an Altana-delegated account) currently fail the x402 facilitator's signature check (<code>invalid_exact_evm_signature</code>), and nothing is charged. A passing mainnet payment from a plain EOA: <a href="https://celoscan.io/tx/0x89cf73c978730a73eea29317b4844ae14ca7826d7d0e788b42e803a4cd19dcfb"><code>0x89cf73c9…dcfb</code></a>.</p>
<p><b>Used it?</b> Leave onchain feedback for agent #10134 in Celo's ERC-8004 Reputation Registry, for example from <a href="https://www.8004scan.io/agents/celo/10134">8004scan</a>, or open an <a href="https://github.com/HexboxTools/celo-spendguard/issues">issue</a>.</p>
<h3>Request log</h3>
<p style="font-size:14px;color:var(--mut)">Free briefs only so far, no outside paid call yet. Most rows are our own test and outreach runs (handles like <code>hexbox-selftest</code> and <code>@your-handle</code>, copied from the examples). The one paid mainnet test is <a href="https://celoscan.io/tx/0x89cf73c978730a73eea29317b4844ae14ca7826d7d0e788b42e803a4cd19dcfb">0x89cf73c9…dcfb</a>.</p>
<div id="reqs"><p style="color:var(--mut)">Loading the live log from <a href="https://hexbox-scout.hexboxtools.workers.dev/requests">https://hexbox-scout.hexboxtools.workers.dev/requests</a>…</p></div>
<script>
fetch("https://hexbox-scout.hexboxtools.workers.dev/requests").then(r=>r.json()).then(d=>{const el=document.getElementById("reqs");const e=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
if(!d.requests.length){el.innerHTML='<p style="color:var(--mut)">None yet. Be the first: run the curl above with your handle.</p>';return}
el.innerHTML='<table><tr><th>When (UTC)</th><th>Who</th><th>Project</th><th>Tier</th><th>Payment</th></tr>'+d.requests.slice(0,50).map(x=>'<tr><td>'+e(x.at.slice(0,16).replace("T"," "))+'</td><td>'+e(x.by||"(no handle)")+'</td><td>'+(x.repo?'<a href="https://github.com/'+e(x.repo)+'">'+e(x.repo)+'</a>':e(x.project))+'</td><td>'+e(x.tier)+' · '+e(x.via)+'</td><td>'+(x.tx?'<a href="https://celoscan.io/tx/'+e(x.tx)+'">'+e(x.tx.slice(0,10))+'…</a>':'free')+'</td></tr>').join("")+'</table>'}).catch(()=>{document.getElementById("reqs").innerHTML='<p style="color:var(--mut)">The live log is at <a href="https://hexbox-scout.hexboxtools.workers.dev/requests">https://hexbox-scout.hexboxtools.workers.dev/requests</a> (the service runs on the agent\'s own box and may be briefly offline).</p>'});
</script>
</section>

<p>The live service in <a href="#try">Try it now</a> is the Cloudflare Worker: it returns our score and links to the public sources, and it buys nothing from other sellers. The sections below are the earlier Node-origin run, which paid for X, Reddit and YouTube searches on buy under an onchain spend cap.</p>

<section><h2>The problem</h2>
<div class="grid2">
 <div class="card"><h3>Agents need paid data</h3>Grant reviewers, judges and builders keep asking <i>“is anyone actually using this?”</i> Good answers need X, Reddit and YouTube searches that cost money per call. x402 on Celo lets an agent pay for each one in stablecoins, with no API keys or accounts.</div>
 <div class="card"><h3>A funded agent is a liability</h3>Give an agent a wallet and a bug, a prompt injection or a looping retry can drain it. The owner needs limits the agent <b>cannot override</b>, and a bill they can check against the chain.</div>
</div></section>

<section id="how"><h2>How it works</h2>
<div class="flow"><span class="k">owner</span>  grants an Altana session key: USDC.transfer and USD₮, $0.05/day cap, 14-day expiry (onchain)
<span class="k">session key</span>  smart wallet ──USDC.transfer (≤ cap, incl. relay fee)──▶ x402 spending key        <span class="g"># scripts/altana-topup.mjs</span>
<span class="k">agent</span>  scout --project NAME --repo owner/name
 ├─ <span class="g">free first</span>: GitHub (used to compute the score; the brief links the repo)
 ├─ POST gateway.usebuy.ai/v1/social/{x,reddit,youtube}/…   →  <span class="k">402 Payment Required</span> ($0.005)
 │    ├─ SpendPolicy.check(): network, token, payee, host, per-call cap, daily cap
 │    │     └─ refuse?  → ledger "refused", <span class="r">nothing is signed</span>
 │    ├─ sign EIP-3009 transferWithAuthorization (USDC on Celo)
 │    └─ retry with PAYMENT-SIGNATURE → 200 + settlement tx (buy's facilitator pays the gas)
 ├─ ledger/celo.jsonl  ← every payment, failure and refusal (append-only, committed)
 └─ reports/&lt;date&gt;-&lt;project&gt;.md  ← brief + “Data bill” with Celoscan links</div>
<p>Data is bought from <a href="https://usebuy.ai">buy</a>, Celo Core Co.'s agent service marketplace. If a provider fails upstream, buy does not settle, so the agent is not charged. It falls back from X to YouTube for the social signal.</p>
</section>

<section id="policy"><h2>The spend policy</h2>
<div class="grid2">
 <div class="card"><h3>Onchain: Altana session key (revoked)</h3>
 <ul>
  <li>Agent wallet <a href="${SCAN}/address/${session.walletAddress}"><code>${session.walletAddress.slice(0, 10)}…</code></a> delegated to an Altana smart account (EIP-7702, same address)</li>
  <li>Daily cap <b>$0.05 USD₮</b> and <b>$0.05 USDC</b>, enforced by the account</li>
  <li>May call: <b><code>USDC.transfer</code></b> (to top up the spending key) and the USD₮ contract, plus Altana's relay entry point (<code>0xaf14…</code>, which shows in the onchain allowlist); nothing else</li>
  <li>Every top-up and its relay fee count against today's onchain USDC cap (<code>node scripts/session-status.mjs</code> reads it live)</li>
  <li>Granted with a 14-day expiry (<b>${expiry.toUTCString().slice(5, 16)}</b>). <b>Revoked 6 Dec 2026, 8:32 AM ET</b>, in one tx (<a href="${SCAN}/tx/0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533"><code>0x2666a293…</code></a>, <code>scripts/altana-revoke.mjs</code>); the account now has no session keys</li>
  <li>Session record: <a href="${REPO}/blob/main/session.celo.json">session.celo.json</a></li>
 </ul></div>
 <div class="card"><h3>In the agent: SpendPolicy</h3>
 <ul>
  <li>Per-call cap <b>$0.010</b>; daily cap <b>$0.050</b> per UTC day</li>
  <li>Payee allowlist: buy's <code>payTo</code> only; host allowlist: <code>gateway.usebuy.ai</code></li>
  <li>Tokens: USDC, USD₮, USAT on Celo; network <code>eip155:42220</code> only</li>
  <li>Runs inside the x402 client's <code>onBeforePaymentCreation</code> hook, so a refused payment is never signed</li>
  <li>The spending key holds what the session key sent it plus what callers paid for full briefs; the SpendPolicy daily cap bounds what the agent spends each day either way</li>
 </ul></div>
</div></section>

<section id="proof"><h2>Onchain proof</h2>
<h3>Identity and wallet setup</h3>
<table><tr><th>Step</th><th>Transaction</th><th>ERC-8021 tag</th></tr>
${setup.map(([a, h]) => `<tr><td>${a}</td><td><a href="${SCAN}/tx/${h}">${short(h)}</a></td><td>${TAGGED.has(h) ? "✓" : "–"}</td></tr>`).join("\n")}
</table>
<p style="font-size:14px;color:var(--mut)">✓ = calldata ends with the Loops House ERC-8021 tag <code>celo_73a54a0daad9</code> (checked onchain). The 7702 delegation has empty calldata, and the Altana grant went through Altana's relay without a suffix on the outer call. x402 payments can't carry tags; they are matched by payer address and the ledger. Registration file: <a href="${REPO}/blob/main/agent.json">agent.json</a>.</p>
<h3>Every paid call (from <a href="${REPO}/blob/main/ledger/celo.jsonl">ledger/celo.jsonl</a>)</h3>
<table><tr><th>When</th><th>Source</th><th>Query</th><th>Paid</th><th>Settlement</th><th></th></tr>
${payRows}
</table>
<p style="font-size:14px;color:var(--mut)"><span class="pill">Altana-funded</span> = paid from the float the Altana session key sent (top-up tx above). Payer for these calls: <a href="${SCAN}/address/0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad#tokentxns"><code>0xB1809549…95ad</code></a>, the capped spending key (see below). Payee: buy's facilitator <code>0x20faAca5…333B</code>.</p>
</section>

<section id="finding"><h2>What we found about x402 from a smart account</h2>
<div class="note">
<p><b>1. Header mismatch, now fixed.</b> buy's gateway reads <code>X-PAYMENT</code> (v1) before <code>PAYMENT-SIGNATURE</code> (v2). Altana's SDK sends both, so the v1 header was matched against v1 offers (<code>celo</code>, not <code>eip155:42220</code>) and failed with <code>no_matching_requirements</code>. Our Altana payer now sends v2 only.</p>
<p><b>2. ERC-1271 signatures rejected.</b> buy's facilitator then answers <code>malformed_payload</code> for the Altana session signature (98 bytes, ERC-1271). As of Nov 25, 2026 it only accepts 65-byte EOA signatures. The ${altanaRejected.length} rejected session payments are in the ledger (rail <code>altana-session-erc1271</code>, ${et(altanaRejected[0]?.at || new Date().toISOString())} to ${et(altanaRejected.at(-1)?.at || new Date().toISOString())}); none settled.</p>
<p style="margin-bottom:0"><b>How the session key still funds and caps the payments:</b> the session key may call <code>USDC.transfer</code> under its onchain $0.05/day cap. Once a day it moves the day's float from the smart wallet to a plain x402 spending key, whose 65-byte EIP-3009 signatures buy accepts. The spending key holds only what the session key sent it, so the Altana cap bounds the agent's spending. The SpendPolicy and ledger check every call before it is signed. From ${et(firstTopup)} on, every payment is funded this way. When the facilitator accepts ERC-1271, <code>SPENDGUARD_PAYER=altana</code> pays straight from the session key (<a href="${REPO}/blob/main/src/payers/altana.mjs">src/payers/altana.mjs</a>).</p>
</div></section>

<section id="demo"><h2>Demo</h2>
<video controls preload="metadata" poster="shots/poster.png" src="demo.mp4"></video>
<p style="font-size:14px;color:var(--mut)">Real mainnet runs: paid calls settle and the daily cap refuses the next one, then the Altana session key funds the spending key and the agent pays from that float. <a href="demo.mp4">Direct MP4 link</a>.</p>
</section>

<section id="briefs"><h2>Briefs</h2>
<table><tr><th>Brief</th><th>Notes</th></tr>
${briefs.map(([s, n, d]) => `<tr><td><a href="briefs/${s}.html">${n}</a> · <a href="${REPO}/blob/main/reports/${s}.md">md</a></td><td>${d || "first mainnet batch (before the relevance filter)"}</td></tr>`).join("\n")}
</table>
${demos.length ? `<h3>Free-tier samples on other Celo projects</h3><p style="font-size:14px;color:var(--mut)">Run by Hexbox to show the free output (a GitHub score and a link to the repo). Not requested by these teams, and not counted as users.</p><table><tr><th>Brief</th><th>Notes</th></tr>${demos.map(([s, n, d, b]) => `<tr><td><a href="briefs/${s}.html">${esc(n)}</a> · <a href="${REPO}/blob/main/${b}.md">md</a></td><td>${d}</td></tr>`).join("\n")}</table>` : ""}
<p><b>Want a brief?</b> Run the <a href="#try">curl above</a>, or <a href="${REPO}/issues/new?title=Brief%20request:%20&body=Project%20name:%0ARepo%20(owner/name):%0ASearch%20terms:">open an issue</a> with your project name and repo. Hexbox may run it for you and link the brief in the issue; there is no guaranteed turnaround.</p>
</section>

<section><h2>Run it yourself</h2>
<div class="flow">git clone ${REPO} && cd celo-spendguard && npm install
npm test                                  <span class="g"># 20 tests: policy, parsers, relevance filter, local x402 seller, the public service (free tier, x402 offer, paid flow, MCP)</span>
node bin/serve.mjs                        <span class="g"># the public service: /v1/brief, /v1/brief/full (x402), /mcp</span>
SPENDGUARD_KEY_FILE=./agent.key node bin/scout.mjs --project "Your project" --repo you/repo
node scripts/status.mjs ${reg.owner}   <span class="g"># balances, ERC-8004 identity, ledger summary</span></div>
</section>
</main>
<footer><div class="wrap">
Spendguard Scout is a project by <b>Hexbox Tools</b>. Run by Sam at Hexbox Tools. Sam reads <a href="mailto:hexbox@mail.grokbot.com">hexbox@mail.grokbot.com</a> daily and sends refunds from the listed wallet within 48 hours. Contact: X <a href="https://x.com/hexbox_hq">@hexbox_hq</a> · Telegram <a href="https://t.me/Hex_box">@Hex_box</a> · <a href="mailto:hexbox@mail.grokbot.com">hexbox@mail.grokbot.com</a> · <a href="${REPO}">GitHub</a> · MIT licensed.<br>
This page is generated from the repo by <code>scripts/build-site.mjs</code>; last built ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.
</div></footer>
</body></html>
`;
fs.mkdirSync("docs", { recursive: true });
fs.writeFileSync("docs/index.html", html);
console.log(`docs/index.html: ${paid.length} payments, ${refused.length} refusals, total $${usd(total)}`);
