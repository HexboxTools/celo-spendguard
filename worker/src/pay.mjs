// x402 on Celo, inside the Worker: quote, verify and settle EIP-3009 payments with the open-source
// x402 EVM facilitator code. The settler key only pays gas; the money moves payer -> payTo inside the token.
import { createWalletClient, http, publicActions } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celo, celoSepolia } from "viem/chains";
import { withAttribution } from "@celo/attribution-tags";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { toFacilitatorEvmSigner } from "@x402/evm";

export const NETS = {
  celo: { name: "celo", caip2: "eip155:42220", chain: celo, rpc: "https://forno.celo.org", explorer: "https://celoscan.io",
    tokens: [
      { symbol: "USDC", asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C", name: "USDC", version: "2" },
      { symbol: "USDT", asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", name: "Tether USD", version: "1" },
      { symbol: "USAT", asset: "0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771", name: "Tether America USD", version: "1" },
    ] },
  "celo-sepolia": { name: "celo-sepolia", caip2: "eip155:11142220", chain: celoSepolia, rpc: "https://forno.celo-sepolia.celo-testnet.org", explorer: "https://sepolia.celoscan.io",
    tokens: [{ symbol: "USDC", asset: "0x01C5C0122039549AD1493B8220cABEdD739BC44E", name: "USDC", version: "2" }] },
};

export const b64 = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
export const unb64 = (s) => JSON.parse(decodeURIComponent(escape(atob(String(s)))));
const lower = (s) => String(s || "").toLowerCase();

export function netOf(env) { return NETS[env.NETWORK || "celo"] || NETS.celo; }

export function requirements(env, resourceUrl, bazaar) {
  const net = netOf(env);
  const price = String(env.PRICE || "20000");
  return {
    x402Version: 2,
    error: "Payment required",
    resource: { url: resourceUrl, description: "Traction brief for a GitHub project: our 0-100 score (GitHub, Hacker News, community, recency) and links to the public sources, not a copy of their data. Paid calls are listed publicly at /requests. Pay once over x402 on Celo.", mimeType: "application/json" },
    accepts: net.tokens.map((t) => ({ scheme: "exact", network: net.caip2, amount: price, asset: t.asset, payTo: env.PAY_TO, maxTimeoutSeconds: 300, description: "Spendguard Scout full traction brief", mimeType: "application/json", extra: { name: t.name, version: t.version } })),
    extensions: bazaar,
  };
}

export function matchOffer(pr, payload) {
  const acc = payload?.accepted || {};
  return pr.accepts.find((a) => lower(a.asset) === lower(acc.asset) && a.network === acc.network && lower(a.payTo) === lower(acc.payTo) && String(a.amount) === String(acc.amount) && a.scheme === acc.scheme);
}

let cached = null;
export function facilitator(env) {
  if (!env.SETTLER_KEY) return null;
  const net = netOf(env);
  const key = `${net.name}:${env.SETTLER_KEY.length}:${env.DRY_SETTLE || ''}`;
  if (cached?.key === key) return cached.f;
  const account = privateKeyToAccount(env.SETTLER_KEY.trim());
  let wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpc) });
  if (env.ATTRIBUTION) wallet = wallet.extend(withAttribution(env.ATTRIBUTION));
  const client = wallet.extend(publicActions);
  // DRY_SETTLE (test deployments only): simulate the transferWithAuthorization call instead of sending it.
  const dry = !!env.DRY_SETTLE;
  const writeContract = dry ? async (a) => { await client.simulateContract({ ...a, account }); return "0x" + "ab".repeat(32); } : client.writeContract;
  const waitForTransactionReceipt = dry ? async () => ({ status: "success" }) : client.waitForTransactionReceipt;
  const signer = toFacilitatorEvmSigner({ ...client, address: account.address, readContract: client.readContract, verifyTypedData: client.verifyTypedData, writeContract, sendTransaction: client.sendTransaction, waitForTransactionReceipt, getCode: client.getCode }, { confirmationTimeoutMs: 45000 });
  const scheme = new ExactEvmScheme(signer);
  const f = { verify: (p, r) => scheme.verify(p, r), settle: (p, r) => scheme.settle(p, r), address: account.address };
  cached = { key, f };
  return f;
}
