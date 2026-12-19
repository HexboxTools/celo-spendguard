# Spendguard Scout

**An agent that pays for its own data on Celo, inside a spend cap its owner sets.**

[![verify-onchain](https://github.com/HexboxTools/celo-spendguard/actions/workflows/verify-onchain.yml/badge.svg)](https://github.com/HexboxTools/celo-spendguard/actions/workflows/verify-onchain.yml) [![tests](https://github.com/HexboxTools/celo-spendguard/actions/workflows/tests.yml/badge.svg)](https://github.com/HexboxTools/celo-spendguard/actions/workflows/tests.yml)

The first badge is a real check: it re-reads Celo mainnet on every push and every six hours and fails if any onchain claim in this README stops being true ([`scripts/verify-onchain.mjs`](scripts/verify-onchain.mjs), 48 checks).

## For judges: where to look, one click each

**Altana Smart Agentic Wallets track** (25% each)

| Criterion | Evidence |
|---|---|
| **Quality of execution** | Altana smart wallet [`0xC1773316…8f82`](https://celoscan.io/address/0xC17733165C47f80E56b1c6eD61E8988296CA8f82) with a session key: grant [`0xaf680c1b…`](https://celoscan.io/tx/0xaf680c1b453efad02812cd9ed8abdc143b7879ba68813bbf46d80217b43593cd) (cap, allowlist, expiry onchain), **revoke [`0x2666a293…`](https://celoscan.io/tx/0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533)** (block 84663194, 6 Dec 2026), and a [CI job](https://github.com/HexboxTools/celo-spendguard/actions/workflows/verify-onchain.yml) that re-reads the chain before/after the revoke: one key with two $0.05/day caps at block 84663193, none now. Tests: 20 root + 18 Worker ([`tests` workflow](https://github.com/HexboxTools/celo-spendguard/actions/workflows/tests.yml)). Live Worker: [`/health`](https://hexbox-scout.hexboxtools.workers.dev/health). The one thing we did not do: the session key funds the x402 spending key rather than signing each payment, because the facilitator rejects ERC-1271 signatures ([why](#what-we-learned-about-paying-x402-from-a-smart-account)). |
| **Clear value proposition** | One question, *is anyone actually using this project?*, answered with a score and a link: [The job](#the-job). Free tier: `curl "https://hexbox-scout.hexboxtools.workers.dev/v1/brief?repo=celo-org/celo-composer"`. Paid tier: [`/v1/brief/full`](https://hexbox-scout.hexboxtools.workers.dev/v1/brief/full?repo=celo-org/celo-composer) returns an x402 quote ($0.02). Agent docs: [`llms.txt`](https://hexbox-scout.hexboxtools.workers.dev/llms.txt), [`openapi.json`](https://hexbox-scout.hexboxtools.workers.dev/openapi.json). |
| **Initial traction with tagged onchain activity** | **14 settled x402 payments, $0.070**, every one re-checked against its Celo receipt by CI: [`ledger/celo.jsonl`](ledger/celo.jsonl), table on the [site](https://hexboxtools.github.io/celo-spendguard/#proof). Tag `celo_73a54a0daad9` (ERC-8021) in calldata on the [ERC-8004 registration](https://celoscan.io/tx/0xe47d71bb03cc18e736e43b0a3a5d9a31b750db81ec299da6c9205f631feb36e4), the [owner top-up](https://celoscan.io/tx/0xa6828f284c18c6f8a679e0396e8f915b3cbaaf469d2e7c3b222c09d16e240824), the [session-key top-up](https://celoscan.io/tx/0xb460d2bd872edc4d19c1f85e63adc174564439cabe66ac01141b0b8d3f1c0227) and three more (list: [Mainnet run](#mainnet-run-nov-25-2026)). **Not claimed:** no outside caller has paid for a brief yet. The public log is [`/requests`](https://hexbox-scout.hexboxtools.workers.dev/requests). |
| **Named user with a real job done** | Operator and refunds contact: Sam, Hexbox Tools. The job (a traction brief) was done 8 times in the mainnet run, each brief ending in a bill that links every paid call to its Celoscan receipt: [`reports/`](reports/). **We have no outside user to name yet and say so.** The log of outside requests is public and unedited. |

**Self Agent ID track: Verified Agent Payments**

| Criterion | Evidence |
|---|---|
| **Integration (30%)** | The Worker reads the Self registry on Celo before it quotes or serves: [`worker/src/self.mjs` L64–L65](worker/src/self.mjs#L64-L65) (`isVerifiedAgent && isProofFresh`, plus the human nullifier) and [`selfPolicy`](worker/src/index.mjs#L133) in [`index.mjs` L133](worker/src/index.mjs#L133). Tests: [`worker/test/self.test.mjs`](worker/test/self.test.mjs) (18 Worker tests in total; the Self suite includes two agents of one person sharing an allowance). Self Agent ID **[#279](https://agent-api.self.xyz/api/agent/info/42220/279)** on Celo mainnet, address [`0x6772A04f…3817`](https://celoscan.io/address/0x6772A04f74F0d1B422405abFC81B91DAa9F23817), registered at block 84670086, proof expires 6 Dec 2027. Live: [`/v1/self`](https://hexbox-scout.hexboxtools.workers.dev/v1/self), [`/health`](https://hexbox-scout.hexboxtools.workers.dev/health) (build `5f0e99a63cd3`). |
| **Innovation and value (30%)** | Verified agents (a fresh human proof) pay **$0.005** for the first full brief of the day **per person** — counted on the registry nullifier, so every agent of that person shares it — then $0.02. The discount is only accepted when the payment comes from the verified agent's own address. Anonymous agents pay $0.02, 20 a day in total. Agents that claim a Self ID and don't verify (no proof, expired proof, a bad or replayed signature) are **refused with 403**, no quote, nothing charged. The 402 quote, the paid response and [`/v1/self`](https://hexbox-scout.hexboxtools.workers.dev/v1/self) all say which tier the caller got. How it works: [Self Agent ID](#self-agent-id-who-gets-served-and-at-what-price). |
| **Named user and real job (25%)** | Operator: Sam at Hexbox Tools. The first verified caller is our own buyer, Self Agent ID #279, registered from a passport scan in the Self app (nothing disclosed beyond “a unique person with a valid document”). On 6 Dec 2026 it paid $0.005 for a traction brief on `selfxyz/self-agent-id` ([tx 0x0920b99d…](https://celoscan.io/tx/0x0920b99d59c60fbb8a8237e053d9208b84e587ef2e8caf1b0a16b2ae37478352), score 43). **We have no outside Self-verified caller yet and say so.** |
| **Real use (15%)** | Mainnet demo, 6 Dec 2026, ~10:28 AM ET: an unregistered agent was refused with 403; an anonymous agent was quoted $0.02; agent #279 paid $0.005 and got the brief ([`0x0920b99d…`](https://celoscan.io/tx/0x0920b99d59c60fbb8a8237e053d9208b84e587ef2e8caf1b0a16b2ae37478352)); the same person asking again (the same agent — a second agent was not registered) was quoted $0.02, allowance used. Two-agent sharing of one person's allowance is covered by tests. The verified agent then bought a Reddit search on buy, settled by Celo's x402 facilitator ([`0x350d691f…`](https://celoscan.io/tx/0x350d691fef6f807cbed40dd8f6f194083d8318dd997c4509dc57cd4caff6ebe6)). Ledger: [`ledger/celo-self.jsonl`](ledger/celo-self.jsonl). Tagged funding: [`0x7fb7ea01…`](https://celoscan.io/tx/0x7fb7ea01012630cad107744ece88196af24f9f66d6f723046d9e2a90c446be0c), [`0xbcbbaeae…`](https://celoscan.io/tx/0xbcbbaeae46495ef1acfc8762fb938066c69c6d96db0ac6deeb561d7e5e7daa78). |

## Launch rebate (live now, small)

The first outside agents to pay for a brief get paid back: **$0.25 USDC on Celo to each new payer wallet, while the offer wallet lasts** (hard cap 20 wallets, $5; the live count is at [`/rebate`](https://hexbox-scout.hexboxtools.workers.dev/rebate) and in the `rebate` field of the 402 quote). One per wallet. Our own wallets and wallets funded from one shared source do not count. Payouts are plain USDC transfers from `0xC1773316…8f82` to the address that signed your x402 payment; the code that decides is [`scripts/rebate.mjs`](scripts/rebate.mjs).

## Verify it yourself in 90 seconds

You need `curl` and `jq`. Nothing below pays anything or needs a wallet.

```bash
U=https://hexbox-scout.hexboxtools.workers.dev

# 1. Is it up? (build id and version)
curl -s $U/health

# 2. A free 402 challenge: an unpaid call to the paid route gets HTTP 402 and a quote. Nothing is charged.
curl -s -o /dev/null -w "%{http_code}\n" "$U/v1/brief/full?repo=celo-org/celo-composer"        # 402
curl -s "$U/v1/brief/full?repo=celo-org/celo-composer" | jq '{x402Version, accepts: [.accepts[] | {network, amount, asset, payTo}]}'
#   payTo must be 0xB18095490A9f775d22Ffd7ce7b833AaC510A95ad, the address the ledger paid from below

# 3. A receipt lookup: payment 1 of 14 from the ledger, read straight from a Celo node (status 0x1, one USDC Transfer of 0x1388 = 5000 = $0.005)
#    Public nodes can answer null for older txs; run it again or swap in https://forno.celo.org
TX=$(curl -s https://raw.githubusercontent.com/HexboxTools/celo-spendguard/main/ledger/celo.jsonl | jq -rs '[.[]|select(.kind=="paid")][0].tx')
curl -s -X POST https://rpc.ankr.com/celo -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionReceipt","params":["'$TX'"]}' \
  | jq '.result | {status, blockNumber, transfers: [.logs[] | select(.topics[0]=="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef") | {token: .address, to: .topics[2], value: .data}]}'

# 4. The revoke worked: getKeys() on the Altana wallet. Right after the revoke block it is empty (258 hex characters); one block earlier it listed the session key (770).
for B in latest 0x50bdb99; do curl -s -X POST https://rpc.ankr.com/celo -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0xC17733165C47f80E56b1c6eD61E8988296CA8f82","data":"0x2150c518"},"'$B'"]}' | jq '.result|length'; done

# 5. All of it at once: every payment, both top-ups, the tag, the revoke, ERC-8004 #10134, Self Agent ID 279 (48 checks, about 5 seconds)
git clone https://github.com/HexboxTools/celo-spendguard && cd celo-spendguard && npm ci --omit=dev --ignore-scripts && node scripts/verify-onchain.mjs
```

The same script is what the green badge above runs.


Built by [Hexbox Tools](https://github.com/HexboxTools) for Celo's *Agents Open for Business* hackathon (Nov–Dec 2026). All code written from 20 Nov 2026.

**Live page:** https://hexboxtools.github.io/celo-spendguard/ · **Demo video (MP4):** https://hexboxtools.github.io/celo-spendguard/demo.mp4 · ERC-8004 agent **#10134** on Celo mainnet · 14 settled x402 payments, 1 refused at the cap · the Altana session key funded and capped the agent's spending key from Nov 25, 6:20 PM ET until it was **revoked on 6 Dec 2026** (tx below).

## Try it now (no install)

Scout runs as a public service. Ask it for a traction brief on any GitHub project:

```bash
# free: a 0-50 GitHub score and a link to the repo, no wallet, 6 an hour per caller
curl "https://hexbox-scout.hexboxtools.workers.dev/v1/brief?repo=celo-org/celo-composer&by=@yourhandle"

# full brief, paid over x402 on Celo ($0.02 in USDC, USD₮ or USA₮): a 0-100 score
# (GitHub activity, community, recency) and a link to the repository, not a copy of GitHub data
npx @celo/buy curl "https://hexbox-scout.hexboxtools.workers.dev/v1/brief/full?repo=celo-org/celo-composer&by=@yourhandle"

# MCP server (streamable HTTP), tool `traction_brief`
claude mcp add --transport http spendguard-scout https://hexbox-scout.hexboxtools.workers.dev/mcp
```

- Every outside request is logged publicly at [`/requests`](https://hexbox-scout.hexboxtools.workers.dev/requests) (newest first; the first rows, up to 26 Nov 2026, from the earlier Node origin are in [`ledger/requests.jsonl`](ledger/requests.jsonl), without IP hashes or user agents. Many rows are our own test runs). Paid calls publish the repo asked about, the paying address and the settlement tx, plus the handle you pass in `by` if you give one. An agent should tell its user that before paying.
- Full-brief payments go to Scout's receive address (`0xB1809549…95ad`). Unpaid requests always get a 402 quote. The Worker settles each payment itself (EIP-3009 `transferWithAuthorization`, gas paid by the settler key, ERC-8021 tag on the tx), using `@x402/evm`'s facilitator scheme. First mainnet settlement through this code: [0x5b6e067f…](https://celoscan.io/tx/0x5b6e067f6cb38fbd169396938a5af6bc6f56586253bceb49e4b15e2a63fa4c69) (a 0.001 USDC self-test between the agent's own wallets).
- Agent docs: [`llms.txt`](https://hexbox-scout.hexboxtools.workers.dev/llms.txt), [`openapi.json`](https://hexbox-scout.hexboxtools.workers.dev/openapi.json). Listed on [agent402.tools](https://agent402.tools) and [402index.io](https://402index.io). Code: [`worker/src/index.mjs`](worker/src/index.mjs). The Node origin that also buys X and Reddit data on buy ([`src/server.mjs`](src/server.mjs), `node bin/serve.mjs`) is kept as the reference implementation.
- The service is one Cloudflare Worker, source in [`worker/`](worker/) (`npm test`, `npm run build` there). It calls the GitHub API itself and keeps the request log in Workers KV. There is no tunnel and no other origin, so `/health`, `/v1/brief`, `/v1/brief/full` and `/mcp` answer whether or not any machine of ours is on.
- Operator: Run by Sam at Hexbox Tools. Sam reads hexbox@mail.grokbot.com daily and sends refunds from the listed wallet within 48 hours. Terms and support: [terms page](https://hexboxtools.github.io/celo-spendguard/terms.html).

### Paying for the full brief

Pay from a plain EOA wallet. Accounts that have been EIP-7702-delegated (for example an Altana-delegated account) currently fail the x402 facilitator's signature check (`invalid_exact_evm_signature`), and nothing is charged. A passing mainnet payment from a plain EOA: [0x89cf73c9…](https://celoscan.io/tx/0x89cf73c978730a73eea29317b4844ae14ca7826d7d0e788b42e803a4cd19dcfb).

## The job

Builders, grant reviewers and hackathon judges keep asking the same question: *is anyone actually using this project?* Spendguard Scout answers it with a short traction brief:

- **A score, not a data dump.** The public service reads GitHub to compute a score, and returns that score plus a link back to the repository. The brief does not include a copy of GitHub data.
- **Free brief:** a 0-50 score from GitHub activity, plus a link to the repository.
- **Full brief (the paid route at `/v1/brief/full`):** a 0-100 score from GitHub activity, community and recency, plus a link to the repository. This route buys nothing from other sellers: no X, Reddit or YouTube purchases, and no other paid upstream.

Earlier mainnet work with the Node origin, which did buy X, Reddit and YouTube searches on [buy](https://usebuy.ai) under a spend cap, is in [`reports/`](reports/) (for example [`reports/2026-11-25-celo.md`](reports/2026-11-25-celo.md)). That is not what the Worker route returns.

## Why the spend cap matters

An agent with a funded wallet is a liability unless something it cannot override bounds what it spends. Spendguard layers three bounds:

| Layer | Enforced by | What it bounds |
|---|---|---|
| **Altana session key** | the smart account onchain (EIP-7702, same address) | $0.05/day spend caps on USDC and USD₮; may call `USDC.transfer`, the USD₮ contract and Altana's relay entry point (`0xaf14…`, visible in the onchain allowlist), nothing else; 14-day expiry. **Revoked 6 Dec 2026** in one tx: [`0x2666a293…`](https://celoscan.io/tx/0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533) (`scripts/altana-revoke.mjs`). The session key funded the x402 spending key for payments 11–14 (`scripts/altana-topup.mjs`); payments 1–10 were funded by a one-day owner top-up of 0.05 USDC, which did not pass through the session key. |
| **SpendPolicy** (`src/policy.mjs`) | the agent process, before any signature | per-call cap, daily cap per UTC day, allowlisted payees (`payTo`), hosts, assets and network. Refusals are logged too. |
| **Working balance** | the chain | the spending key holds what the session key sent it plus what callers paid for full briefs; the SpendPolicy daily cap applies to all of it. |

Every payment, failure and refusal goes to an append-only ledger (`ledger/<network>.jsonl`) that is committed to this repo.

## How it works

```
owner        grants an Altana session key (USDC.transfer only, $0.05/day cap, expiry)   ← onchain
session key  smart wallet ──USDC.transfer──▶ x402 spending key   (scripts/altana-topup.mjs, ≤ cap incl. relay fee)
agent        scout --project NAME --repo owner/name
  ├─ GitHub (free)
  ├─ POST gateway.usebuy.ai/v1/social/{x,reddit,youtube}/…  → 402 Payment Required
  │    ├─ SpendPolicy.check(requirement)    refuse? → ledger "refused", nothing signed
  │    ├─ sign EIP-3009 transferWithAuthorization
  │    │     (EOA key, or Altana session key → ERC-1271 via the smart account)
  │    └─ retry with PAYMENT-SIGNATURE → 200 + PAYMENT-RESPONSE (settlement tx)
  ├─ ledger "paid" {amount, payTo, tx}
  └─ reports/<date>-<project>.{md,json}
```

- If the X provider fails upstream, buy refuses the call **before settlement** (no charge). Scout then buys a YouTube search for the social signal instead.
- The buyer needs no CELO for x402: buy's facilitator settles and pays the gas.

## Onchain identity and attribution

- **ERC-8004:** `scripts/register-8004.mjs` registers the agent in Celo's Identity Registry (`0x8004A169…a432`) from the agent wallet. The registration record is [`agent.json`](agent.json).
- **ERC-8021:** the agent's and owner's transactions carry the hackathon attribution tag, via `@celo/attribution-tags` (EOA) or Altana's `appCode` (smart wallet); exceptions are listed under *Mainnet run* below.
- x402 payments can't carry tags yet, so they're matched by the payer address and the ledger.

## Self Agent ID: who gets served, and at what price

Scout is a know-your-agent gateway in front of a paid API. Before it quotes or serves a full brief, the Worker asks one question: is there a real, unique person behind the agent calling? It answers it from Self Agent ID on Celo, with no API key and no call to Self.

| Caller | What Scout does |
| --- | --- |
| Agent with a Self Agent ID and a fresh human proof | Full brief at **$0.005** instead of $0.02, for the first brief of the day **per person**. The allowance is counted against the person (the registry's nullifier), so a second or tenth agent from the same person shares it. After that, the standard price. Its free-tier limit is also counted per person, not per IP. |
| Anonymous agent (no Self headers) | Standard $0.02, and only 20 full briefs a day across all anonymous callers. |
| Agent that signs as a Self agent but doesn't verify (no human proof, expired proof, bad or replayed signature) | **Refused with 403.** No quote, nothing signed, nothing charged. |

How the check works ([`worker/src/self.mjs`](worker/src/self.mjs)):

1. The agent signs each request with Self's scheme: `keccak256(timestamp + METHOD + path?query + keccak256(rawBody))`, EIP-191, in `x-self-agent-signature` / `x-self-agent-timestamp`. The Worker rejects timestamps more than 5 minutes off and any signature it has seen before (KV, 10 minutes).
2. It recovers the signer and reads the SelfAgentRegistry on Celo mainnet (`0xaC3DF9AB…5944`): `isVerifiedAgent(key) && isProofFresh(getAgentId(key))`, plus `getHumanNullifier(agentId)` for the per-person allowance ([`self.mjs` L64-L65](worker/src/self.mjs#L64-L65)).
3. The tier sets the x402 quote ([`index.mjs` selfPolicy](worker/src/index.mjs#L116)). The discounted price is only accepted when the EIP-3009 authorization comes from the verified agent's own address, so a verified agent can't lend its price to another wallet.
4. The 402 quote, the paid response and [`/v1/self`](https://hexbox-scout.hexboxtools.workers.dev/v1/self) all say which tier the caller got and why. Paid rows in [`/requests`](https://hexbox-scout.hexboxtools.workers.dev/requests) carry `selfTier` and `selfAgentId`.

Our own buyer is registered the same way: a passport scan in the Self app, wallet-free mode, no disclosures beyond "a unique human with a valid document" (verification config 0: no age, nationality or name). Its key signs both the Self headers and the x402 payment. Self agent ID: **[#279](https://agent-api.self.xyz/api/agent/info/42220/279)** (`0x6772A04f74F0d1B422405abFC81B91DAa9F23817`, registered at block 84670086, proof expires 6 Dec 2027). Paid brief: [0x0920b99d…](https://celoscan.io/tx/0x0920b99d59c60fbb8a8237e053d9208b84e587ef2e8caf1b0a16b2ae37478352). Buy call through Celo's x402 facilitator: [0x350d691f…](https://celoscan.io/tx/0x350d691fef6f807cbed40dd8f6f194083d8318dd997c4509dc57cd4caff6ebe6). ERC-8004 (Celo's Identity Registry): **#10134**.

Try it from your own Self-registered agent:

```js
import { SelfAgent } from "@selfxyz/agent-sdk";
const agent = new SelfAgent({ privateKey: process.env.AGENT_KEY }); // mainnet
console.log(await (await agent.fetch("https://hexbox-scout.hexboxtools.workers.dev/v1/self")).json());
```

The signature check is tested against throwaway keys and a stubbed registry in [`worker/test/self.test.mjs`](worker/test/self.test.mjs) (tampering, staleness, replay, expired proof, two agents of one person sharing an allowance, the discount refused from a different payer), and the digest was checked against `@selfxyz/agent-sdk` 0.3.1's `computeSigningMessage`. The mainnet demo is [`scripts/self/demo.mjs`](scripts/self/demo.mjs); its rows land in [`ledger/celo-self.jsonl`](ledger/celo-self.jsonl).

## Run it

```bash
npm install
npm test                                   # 20 tests: policy, parsers, relevance filter, local x402 seller, public service (free tier, x402 offer, paid flow, MCP)

# sandbox (Celo Sepolia, test USDC from buy's faucet, no money)
SPENDGUARD_NETWORK=celo-sepolia SPENDGUARD_KEY_FILE=./test.key \
  node bin/scout.mjs --project "x402" --repo x402-foundation/x402 --query "x402 payments"

# mainnet, EOA payer with SpendPolicy
SPENDGUARD_KEY_FILE=./agent.key node bin/scout.mjs --project "Your project" --repo you/repo

# mainnet, Altana session payer
ADMIN_KEY_FILE=./agent.key SESSION_KEY_FILE=./session.key SPENDGUARD_ATTRIBUTION_CODE=celo_xxx node scripts/altana-setup.mjs
SPENDGUARD_PAYER=altana ALTANA_SESSION_FILE=session.celo.json ALTANA_SESSION_KEY_FILE=./session.key \
  node bin/scout.mjs --project "Your project" --repo you/repo

node scripts/status.mjs 0xYourAgentAddress   # balances, ERC-8004 identity, ledger summary
node scripts/session-status.mjs             # the session key's onchain allowlist, caps and today's usage

# daily float: the session key tops up the spending key under its onchain cap
ALTANA_SESSION_KEY_FILE=./session.key SPENDGUARD_ATTRIBUTION_CODE=celo_xxx node scripts/altana-topup.mjs --amount 25000
```

Key files contain a line with the 0x-prefixed private key. Defaults: `SPENDGUARD_MAX_PER_CALL=10000` ($0.01) and `SPENDGUARD_DAILY_CAP=50000` ($0.05 a day). Paid hosts are limited to `gateway.usebuy.ai` and its `payTo` address.

`VET402_API_KEY` (optional): when set, each paid call asks vet402 about the URL before signing. A BLOCK decision skips payment. With no key, no answer, or any other decision, the call stays unchanged.
`VET402_BASE_URL` (optional): base URL for that check. Default `https://vet402.com/api/v1`.

## Want a brief?

Run the curl under *Try it now*, or open an issue with your project name and repo. Hexbox may run it for you and link the brief in the issue; there is no guaranteed turnaround.

## Status

See [`STATUS.md`](STATUS.md) for what's live on mainnet: agent address, ERC-8004 agent ID and tagged transactions.

## License

MIT


## Mainnet run (Nov 25, 2026)

Everything below is on Celo mainnet. The ERC-8004 registration, both USDC session-key calls, the owner top-up, the `USDC.transfer` permission and the relayed session-key top-up carry the Loops House attribution tag `celo_73a54a0daad9` as an ERC-8021 calldata suffix (checked onchain). Not tagged: the EIP-7702 delegation (empty calldata), the Altana grant sent through Altana's relay (no suffix found in the outer calldata), and the two Uniswap swaps that bought the stablecoin float.

| Step | Tx |
|---|---|
| ERC-8004 identity, **agentId 10134** | [0xe47d71bb…](https://celoscan.io/tx/0xe47d71bb03cc18e736e43b0a3a5d9a31b750db81ec299da6c9205f631feb36e4) |
| EIP-7702 delegation to the Altana account (self-sponsored; works around a stale relay authorization nonce) | [0x6eb06f8c…](https://celoscan.io/tx/0x6eb06f8cac72baf41947c3a483f9b77c2f638bc1856f21bf5c117b01f01fea6f) |
| Altana KeyStore registration and session grant (daily cap 0.05 USD₮, token-only allowlist, 14-day expiry) | [0xaf680c1b…](https://celoscan.io/tx/0xaf680c1b453efad02812cd9ed8abdc143b7879ba68813bbf46d80217b43593cd) |
| Same cap added for USDC on the session key, and USDC approved as its ERC-1271 checker (`scripts/altana-add-usdc.mjs`) | [0x9ecaf8e7…](https://celoscan.io/tx/0x9ecaf8e783f903f45f52de08491b8ed9ffd6a257e20fbb0b8a4ec282c9e9957d), [0x9e456abd…](https://celoscan.io/tx/0x9e456abd1e14a8ca76f695cdf5ba4f07beb817a2c715445f9bbff94037b38d8f) |
| Owner top-up of the agent's spending float: 0.05 USDC, one day's cap (funded payments 1–10) | [0xa6828f28…](https://celoscan.io/tx/0xa6828f284c18c6f8a679e0396e8f915b3cbaaf469d2e7c3b222c09d16e240824) |
| Session key allowed to call `USDC.transfer` (nothing else on USDC), one admin self-call (`scripts/altana-allow-usdc-transfer.mjs`) | [0x6c25718b…](https://celoscan.io/tx/0x6c25718b7aa8288be290f87a13fb62328e28030143a8608c4dab57c847aaadc4) |
| **Altana session key tops up the spending key**: 0.025 USDC from the smart wallet, signed by the session key, sent via Altana's relay (fee 0.005006 USDC), 0.030006 of the $0.05 onchain USDC cap used (`scripts/altana-topup.mjs`) | [0xb460d2bd…](https://celoscan.io/tx/0xb460d2bd872edc4d19c1f85e63adc174564439cabe66ac01141b0b8d3f1c0227) |
| 14 paid x402 calls to buy (Reddit and YouTube, $0.005 each), across 8 briefs; 1 refused at the daily cap. Payments 11–14 (Altana and MiniPay briefs) were paid from the session key's top-up | see `reports/` and `ledger/celo.jsonl` |
| **Altana session key revoked** (one transaction, 0.003414 USDC relay fee). Onchain `getKeys()` now returns no session keys | [0x2666a293…](https://celoscan.io/tx/0x2666a29304a613974eb8c91dc9119ee00aa50603b751020efe1b2d6d86e1e533) |

Briefs: [Altana](reports/2026-11-26-altana.md) and [MiniPay](reports/2026-11-26-minipay.md) (paid from the session key's top-up), [Celo](reports/2026-11-25-celo.md), [Celo Composer](reports/2026-11-25-celo-composer.md) (hit the daily cap), [x402](reports/2026-11-25-x402.md), [Mento](reports/2026-11-25-mento.md), [Self](reports/2026-11-25-self.md), [ERC-8004](reports/2026-11-25-erc-8004.md).

### What we learned about paying x402 from a smart account
- buy's gateway reads `X-PAYMENT` (v1) before `PAYMENT-SIGNATURE` (v2). Altana's SDK sends both, so the v1 header is matched against v1 offers (`celo`, not `eip155:42220`) and fails with `no_matching_requirements`. `src/payers/altana.mjs` now sends v2 only, and it pays on the token the session's onchain cap covers.
- With that fixed, the facilitator still answers `malformed_payload` for an ERC-1271 session signature (98 bytes). As of today it only takes 65-byte EOA signatures.
- **So the session key funds the payer instead of signing each payment:** it may call `USDC.transfer` under its onchain $0.05/day cap and moves the day's float to a plain spending key, whose EIP-3009 signatures buy accepts. The spending key holds only what the session key sent, so the Altana cap still bounds daily spending, and the SpendPolicy and ledger check every call before signing. Once the facilitator accepts ERC-1271, `SPENDGUARD_PAYER=altana` pays straight from the session key.
