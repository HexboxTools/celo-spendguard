// Free public sources, called straight from the Worker: GitHub REST and the Hacker News Algolia API.
// GitHub answers are cached in KV (fresh for an hour, kept a week as a stale fallback) because
// unauthenticated GitHub calls from a shared Cloudflare address are rate limited.
const UA = { "user-agent": "spendguard-scout (+https://github.com/HexboxTools/celo-spendguard)", accept: "application/vnd.github+json" };

export function parseRepo(s) {
  if (!s) return null;
  const m = String(s).match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i) || String(s).match(/^([\w.-]+)\/([\w.-]+)$/);
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/, "") } : null;
}

const STOP = new Set(["the", "and", "for", "with", "protocol", "payments", "agents", "agent", "network", "app"]);
export function keyTerm(query) {
  const w = String(query).replace(/["'()]/g, " ").toLowerCase().split(/\s+/).filter((x) => x.length >= 3 && !STOP.has(x));
  return w[0] || null;
}
export function mentions(text, query) {
  const k = keyTerm(query);
  if (!k) return true;
  const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i").test(String(text));
}

async function getJson(url, f, headers = {}, ms = 8000) {
  const r = await f(url, { headers: { ...UA, ...headers }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) { const e = new Error(`${new URL(url).host}${new URL(url).pathname} -> ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

async function cached(kv, key, ttlMs, load, now = Date.now()) {
  let hit = null;
  if (kv) { try { hit = await kv.get(key, "json"); } catch {} }
  if (hit && now - hit.at < ttlMs) return { data: hit.data, stale: false };
  try {
    const data = await load();
    if (kv) { try { await kv.put(key, JSON.stringify({ at: now, data }), { expirationTtl: 7 * 86400 }); } catch {} }
    return { data, stale: false };
  } catch (e) {
    if (hit) return { data: hit.data, stale: true, staleAt: new Date(hit.at).toISOString() };
    throw e;
  }
}

export async function githubStats(repoRef, { f = fetch, kv = null, token = null, full = false } = {}) {
  const r = parseRepo(repoRef);
  if (!r) return null;
  const h = token ? { authorization: `Bearer ${token}` } : {};
  const base = `https://api.github.com/repos/${r.owner}/${r.repo}`;
  const since = new Date(Date.now() - 30 * 86400e3).toISOString();
  const key = `gh:${full ? "f" : "b"}:${r.owner}/${r.repo}`.toLowerCase();
  const out = await cached(kv, key, 3600e3, async () => {
    // Core REST first. Unauthenticated calls share a rate-limited address, so on 403/429 fall back to the
    // search API (its own bucket) for the repo facts and to the public commits feed for commit counts.
    let repo, viaSearch = false;
    try { repo = await getJson(base, f, h); }
    catch (e) {
      if (![403, 429].includes(e.status)) throw e;
      const sr = await getJson(`https://api.github.com/search/repositories?q=${encodeURIComponent(`repo:${r.owner}/${r.repo}`)}`, f, h);
      repo = sr.items?.[0];
      if (!repo) throw e;
      viaSearch = true;
    }
    const atom = () => f(`https://github.com/${r.owner}/${r.repo}/commits.atom`, { headers: { "user-agent": UA["user-agent"] }, signal: AbortSignal.timeout(8000) }).then(async (x) => { if (!x.ok) throw new Error(String(x.status)); const t = await x.text(); const cut = Date.now() - 30 * 86400e3; return [...t.matchAll(/<updated>([^<]+)<\/updated>/g)].slice(1).filter((m) => Date.parse(m[1]) >= cut).length; });
    const [commits, contributors, release, issues] = await Promise.all([
      getJson(`${base}/commits?since=${since}&per_page=100`, f, h).then((c) => c.length).catch(() => atom().catch(() => null)),
      full ? getJson(`${base}/contributors?per_page=100`, f, h).then((c) => c.length).catch(() => null) : null,
      full ? getJson(`${base}/releases/latest`, f, h).then((x) => ({ tag: x.tag_name, at: x.published_at })).catch(() => null) : null,
      full ? getJson(`${base}/issues?state=all&since=${since}&per_page=100`, f, h).then((x) => ({ total: x.length, pulls: x.filter((i) => i.pull_request).length })).catch(() => null) : null,
    ]);
    return {
      url: repo.html_url, stars: repo.stargazers_count, forks: repo.forks_count, openIssues: repo.open_issues_count, pushedAt: repo.pushed_at, createdAt: repo.created_at,
      commits30d: commits, description: repo.description, language: repo.language, license: repo.license?.spdx_id || null, archived: !!repo.archived,
      ...(viaSearch ? { via: "github search" } : {}),
      ...(full ? { contributors, latestRelease: release, issuesAndPulls30d: issues } : {}),
    };
  });
  return { ...out.data, ...(out.stale ? { stale: true, staleAt: out.staleAt } : {}) };
}

export async function hnMentions(query, { f = fetch, days = 365, repoUrl = null, kv = null } = {}) {
  const since = Math.floor(Date.now() / 1000) - days * 86400;
  const q = async (term, attr) => (await getJson(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(term)}&tags=story&restrictSearchableAttributes=${attr}&typoTolerance=false&numericFilters=created_at_i>${since}&hitsPerPage=50`, f)).hits || [];
  const out = await cached(kv, `hn:${repoUrl ? "u" : "t"}:${query}|${repoUrl || ""}`.toLowerCase().slice(0, 450), 3600e3, async () => {
    // Title-only, no typo tolerance, then a whole-word check: "Celo" must not match "Cello".
    const byTitle = (await q(query, "title")).filter((h) => mentions(h.title || "", query));
    const byUrl = repoUrl ? (await q(repoUrl.replace(/^https?:\/\//, ""), "url").catch(() => [])).filter((h) => String(h.url || "").toLowerCase().includes(repoUrl.replace(/^https?:\/\//, "").toLowerCase())) : [];
    const seen = new Set();
    const hits = [...byTitle, ...byUrl].filter((h) => !seen.has(h.objectID) && seen.add(h.objectID)).map((h) => ({ title: h.title, points: h.points || 0, comments: h.num_comments || 0, url: `https://news.ycombinator.com/item?id=${h.objectID}`, at: h.created_at }));
    return { stories: hits.length, points: hits.reduce((s, h) => s + h.points, 0), comments: hits.reduce((s, h) => s + h.comments, 0), linkingToRepo: byUrl.length, top: hits.sort((a, b) => b.points - a.points).slice(0, 3) };
  });
  return out.data;
}

export async function celoOnchain(address, { rpc = "https://forno.celo.org", registry = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432", f = fetch } = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(address || ""))) return null;
  const call = async (method, params) => {
    const r = await f(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  };
  const a = address.toLowerCase();
  const [nonce, code, owned] = await Promise.all([
    call("eth_getTransactionCount", [a, "latest"]),
    call("eth_getCode", [a, "latest"]),
    call("eth_call", [{ to: registry, data: "0x70a08231" + a.slice(2).padStart(64, "0") }, "latest"]).catch(() => "0x0"),
  ]);
  return { address, txSent: Number(BigInt(nonce)), isContract: code !== "0x" && !String(code).toLowerCase().startsWith("0xef0100"), erc8004Owned: Number(BigInt(owned || "0x0")), explorer: `https://celoscan.io/address/${address}` };
}

const lg = (v, k) => Math.min(1, Math.log10(1 + (v || 0)) / k);
export function score({ gh, hn }, full = false) {
  const parts = {
    github: gh ? 30 * (0.6 * lg(gh.stars, 3.5) + 0.4 * lg(gh.commits30d, 2)) : 0,
    hackerNews: hn ? 20 * lg(hn.points, 3) : 0,
  };
  if (full) {
    const days = gh?.pushedAt ? (Date.now() - Date.parse(gh.pushedAt)) / 86400e3 : 9999;
    const relDays = gh?.latestRelease?.at ? (Date.now() - Date.parse(gh.latestRelease.at)) / 86400e3 : 9999;
    parts.community = gh ? 12 * lg(gh.contributors, 2) + 10 * lg(gh.issuesAndPulls30d?.total, 2) + (relDays < 180 ? 8 : 0) : 0;
    parts.recency = gh ? 20 * Math.max(0, 1 - days / 180) : 0;
  }
  for (const k in parts) parts[k] = Math.round(parts[k]);
  return { total: Object.values(parts).reduce((a, b) => a + b, 0), max: full ? 100 : 50, parts };
}

export async function runBrief({ project, repo, query, address, full = false, f = fetch, kv = null, token = null, rpc }) {
  const q = query || `"${project}"`;
  const errors = [];
  const started = new Date().toISOString();
  const [gh, hn, onchain] = await Promise.all([
    repo ? githubStats(repo, { f, kv, token, full }).catch((e) => (errors.push(`github: ${e.message}`), null)) : null,
    hnMentions(q, { f, kv, repoUrl: full && repo ? `https://github.com/${repo}` : null }).catch((e) => (errors.push(`hn: ${e.message}`), null)),
    address ? celoOnchain(address, { f, rpc }).catch((e) => (errors.push(`onchain: ${e.message}`), null)) : null,
  ]);
  const s = score({ gh, hn }, full);
  return { project, query: q, repo: gh?.url || (repo ? `https://github.com/${repo}` : null), tier: full ? "full" : "free", started, finished: new Date().toISOString(), score: s, github: gh, hackerNews: hn, onchain, errors };
}

export function toMarkdown(r) {
  const L = [];
  const p = r.score.parts;
  L.push(`# Traction brief: ${r.project}`, "", r.tier === "free"
    ? `Checked ${r.finished.slice(0, 16).replace("T", " ")} UTC. Free tier score **${r.score.total}/50** (GitHub ${p.github}/30, Hacker News ${p.hackerNews}/20; community and recency are in the full brief).`
    : `Checked ${r.finished.slice(0, 16).replace("T", " ")} UTC. Score **${r.score.total}/100** (GitHub ${p.github}/30, Hacker News ${p.hackerNews}/20, Community ${p.community}/30, Recency ${p.recency}/20).`, "");
  const g = r.github;
  if (g) {
    L.push(`- **GitHub** [${g.url}](${g.url}): ${g.stars} stars, ${g.forks} forks, ${g.commits30d ?? "?"} commits in 30 days, last push ${String(g.pushedAt).slice(0, 10)}.${g.stale ? ` (cached ${g.staleAt?.slice(0, 16).replace("T", " ")} UTC; GitHub is rate limiting)` : ""}`);
    if (r.tier === "full") {
      L.push(`- **Community**: ${g.contributors ?? "?"} contributors (first 100), ${g.issuesAndPulls30d ? `${g.issuesAndPulls30d.total} issues and PRs touched in 30 days (${g.issuesAndPulls30d.pulls} PRs)` : "issue activity unavailable"}, ${g.latestRelease ? `latest release ${g.latestRelease.tag} on ${String(g.latestRelease.at).slice(0, 10)}` : "no tagged release"}${g.language ? `, ${g.language}` : ""}${g.license ? `, ${g.license}` : ""}${g.archived ? ", ARCHIVED" : ""}.`);
    }
  }
  const h = r.hackerNews;
  if (h) {
    L.push(`- **Hacker News** (12 months): ${h.stories} stories, ${h.points} points${r.tier === "full" ? `, ${h.comments} comments, ${h.linkingToRepo} linking straight to the repo` : ""}.${h.top[0] ? ` Top: [${h.top[0].title}](${h.top[0].url}) (${h.top[0].points}).` : ""}`);
    if (r.tier === "full") for (const t of h.top.slice(1)) L.push(`  - [${t.title}](${t.url}) (${t.points} points, ${t.comments} comments)`);
  }
  const o = r.onchain;
  if (o) L.push(`- **Celo onchain** [\`${o.address.slice(0, 10)}…\`](${o.explorer}): ${o.txSent} transactions sent, ${o.erc8004Owned} ERC-8004 agent identit${o.erc8004Owned === 1 ? "y" : "ies"} owned${o.isContract ? " (contract)" : ""}. Not scored.`);
  if (r.errors.length) L.push("", `Sources that failed this time: ${r.errors.join("; ")}.`);
  L.push("", "_Spendguard Scout, by Hexbox Tools. https://github.com/HexboxTools/celo-spendguard_", "");
  return L.join("\n");
}
