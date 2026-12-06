# Scout Worker

The public Spendguard Scout service: one Cloudflare Worker, `https://hexbox-scout.hexboxtools.workers.dev`.
Nothing else sits behind it. No tunnel, no home machine.

| Path | What |
|---|---|
| `GET /health` | `{"ok":true,...}` |
| `GET /v1/brief?repo=owner/name` | free brief: our 0-50 score and links to the public sources. Six an hour per caller |
| `GET /v1/brief/full?repo=owner/name` | full brief: our 0-100 score and source links, x402 on Celo, $0.02 in USDC, USDT or USAT. Unpaid requests get a 402 quote, always. Paid calls are published at `/requests` with the repo and the paying address |
| `POST /mcp` | MCP over streamable HTTP, tool `traction_brief` |
| `GET /llms.txt`, `/openapi.json`, `/.well-known/x402`, `/requests` | docs, discovery and the public request log |

## How a paid call runs

1. Unpaid: 402 with an x402 v2 quote (`PAYMENT-REQUIRED` header and body). Scout's receive address is `0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad`.
2. Paid: the Worker checks the EIP-3009 authorization with `@x402/evm`'s facilitator code, builds the brief, then settles the authorization on Celo. The settler key only pays gas; the money moves payer → receive address inside the token contract.
3. If GitHub does not answer, the Worker answers 429 *before* settling, so nothing is charged. If settlement fails: 402, nothing charged. There is no daily data budget and no 503 on this route.

## Storage

One KV namespace (`KV`): the public request log (one key per request, newest first, the row in the key metadata), GitHub and Hacker News answers cached for an hour (kept a week as a stale fallback), per-caller rate-limit counters and used payment nonces.

## Build, test, deploy

```bash
cd worker
npm install
npm test          # offline: GitHub, Hacker News and the facilitator are stubbed
npm run build     # bundles src/ and the x402/viem code into worker.js
```

Deploy `worker.js` as an ES module with a `KV` namespace binding and the secret `SETTLER_KEY` (a funded Celo key used only for settlement gas). Optional vars: `PAY_TO`, `PRICE` (atomic units, default 20000), `NETWORK` (`celo` or `celo-sepolia`), `FREE_PER_HOUR`.

`../bin/serve.mjs` is the original Node origin. It also buys X and Reddit searches on buy under the SpendPolicy cap. The Worker route does not: the paid brief buys nothing from other sellers, and it returns our score plus source links, not a copy of GitHub or Hacker News data.

## Is the deployed Worker this code?

`GET /health` returns `build`, the first 12 hex of a sha256 over `src/*.mjs`. `npm run hash` in this directory prints the same value for your checkout. `./deploy.sh` (needs `CF_API_TOKEN`, `CF_ACCOUNT_ID`) builds and uploads it with `PRICE=20000` unless `EXTRA=PRICE=...` overrides. Settlement gas comes from a Worker secret; nothing secret is in this repo.
