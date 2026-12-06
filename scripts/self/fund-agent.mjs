// Moves a few cents of USDC to the Self-registered agent so it can pay for briefs over x402 (the agent itself needs no CELO).
// From the owner wallet (celo-hexbox.txt, pays its own gas) and, if asked, the old spending key's balance via an EIP-3009
// authorization that the owner wallet submits. Every tx carries the hackathon attribution tag.
//   node scripts/self/fund-agent.mjs <agentKeyFile> <ownerMicroUSDC> [--spender-too]
import fs from "node:fs"; import * as v from "viem"; import { privateKeyToAccount } from "viem/accounts"; import { celo } from "viem/chains";
import { withAttribution } from "@celo/attribution-tags"; import { readKey } from "../../src/agent.mjs";
const [agentFile, ownerAmt = "0", flag] = process.argv.slice(2);
const agent = privateKeyToAccount(readKey(agentFile));
const owner = privateKeyToAccount(readKey("/home/box/secrets/celo-hexbox.txt"));
const spender = privateKeyToAccount(readKey("/home/box/secrets/celo-hexbox-spender.txt"));
const USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
const pub = v.createPublicClient({ chain: celo, transport: v.http("https://forno.celo.org") });
const w = v.createWalletClient({ account: owner, chain: celo, transport: v.http("https://forno.celo.org") }).extend(withAttribution("celo_73a54a0daad9"));
const bal = (a) => pub.readContract({ address: USDC, abi: v.erc20Abi, functionName: "balanceOf", args: [a] });
const out = [];
if (BigInt(ownerAmt) > 0n) {
  const h = await w.writeContract({ address: USDC, abi: v.erc20Abi, functionName: "transfer", args: [agent.address, BigInt(ownerAmt)] });
  const r = await pub.waitForTransactionReceipt({ hash: h }); out.push({ from: owner.address, amount: ownerAmt, tx: h, status: r.status });
}
if (flag === "--spender-too") {
  const value = await bal(spender.address);
  if (value > 0n) {
    const nonce = v.toHex(crypto.getRandomValues(new Uint8Array(32)));
    const validBefore = BigInt(Math.floor(Date.now() / 1000) + 600);
    const sig = await spender.signTypedData({ domain: { name: "USDC", version: "2", chainId: 42220, verifyingContract: USDC }, primaryType: "TransferWithAuthorization",
      types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
      message: { from: spender.address, to: agent.address, value, validAfter: 0n, validBefore, nonce } });
    const abi = v.parseAbi(["function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)"]);
    const h = await w.writeContract({ address: USDC, abi, functionName: "transferWithAuthorization", args: [spender.address, agent.address, value, 0n, validBefore, nonce, sig] });
    const r = await pub.waitForTransactionReceipt({ hash: h }); out.push({ from: spender.address, amount: String(value), tx: h, status: r.status });
  }
}
for (const o of out) fs.appendFileSync("ledger/celo-self.jsonl", JSON.stringify({ at: new Date().toISOString(), network: "eip155:42220", kind: "fund-agent", to: agent.address, ...o }) + "\n");
console.log(JSON.stringify(out, null, 1));
console.log("agent USDC", Number(await bal(agent.address)) / 1e6);
