// Bundles src/index.mjs (+ viem, x402) into one Worker module: dist-free, writes ./worker.js
import { build } from "esbuild";
import fs from "node:fs";
import crypto from "node:crypto";
// BUILD: first 12 hex of the sha256 over src/*.mjs (sorted, name + bytes). `npm run hash` prints the same value for a checkout, so /health `build` can be matched to this repo.
const srcHash = () => { const h = crypto.createHash("sha256"); for (const f of fs.readdirSync("src").filter((x) => x.endsWith(".mjs")).sort()) { h.update(f); h.update(fs.readFileSync(`src/${f}`)); } return h.digest("hex").slice(0, 12); };
if (process.argv[2] === "--hash") { console.log(srcHash()); process.exit(0); }
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
const bazaar = declareDiscoveryExtension({
  input: { repo: "celo-org/celo-composer", project: "Celo Composer", by: "@yourhandle" },
  inputSchema: { properties: { repo: { type: "string", description: "GitHub repo, owner/name or URL" }, project: { type: "string", description: "Name to search for (default: repo name)" }, by: { type: "string", description: "Optional: your handle, shown in the public request log" }, address: { type: "string", description: "Optional Celo address: txs sent, ERC-8004 identities owned" } }, required: ["repo"] },
  output: { example: { project: "Celo Composer", repo: "https://github.com/celo-org/celo-composer", score: { total: 61, max: 100, parts: { github: 27, hackerNews: 0, community: 20, recency: 14 } }, sources: { github: "https://github.com/celo-org/celo-composer", hackerNews: "https://hn.algolia.com/?query=Celo%20Composer&type=story" }, markdown: "# Traction brief: Celo Composer …" } },
});
bazaar.bazaar.info.input.method = "GET";
const r = await build({
  entryPoints: ["src/index.mjs"], bundle: true, format: "esm", platform: "neutral", target: "es2022", outfile: "worker.js", minify: true, legalComments: "none",
  mainFields: ["module", "main"], conditions: ["workerd", "worker", "browser", "import", "default"], logLevel: "warning", metafile: true,
  define: { __BUILD__: JSON.stringify(srcHash()), __BAZAAR__: JSON.stringify(bazaar), __VERIFY_HASH__: JSON.stringify(fs.readFileSync(new URL("./verify-hash.txt", import.meta.url), "utf8").trim()) },
});
console.log("worker.js", (fs.statSync("worker.js").size / 1024).toFixed(0), "KB");
