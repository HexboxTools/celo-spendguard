// Self Agent ID: who is calling, and is there a real, unique person behind it?
// Implements Self's request-signing scheme (docs.self.xyz/docs/agent-id/sdk-integration#signing-scheme)
// and reads the SelfAgentRegistry on Celo mainnet directly, so there is no API key and no call to Self.
//   digest = keccak256(timestamp + METHOD + pathWithQuery + keccak256(rawBody)), signed with EIP-191 personal_sign
//   verified = isVerifiedAgent(agentKey) && isProofFresh(agentId)     (agentKey = address left-padded to 32 bytes)
import { keccak256, toBytes, recoverMessageAddress, createPublicClient, http, parseAbi, pad } from "viem";
import { celo } from "viem/chains";

export const SELF_REGISTRY = "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944"; // SelfAgentRegistry, Celo mainnet (42220)
export const MAX_AGE_MS = 5 * 60 * 1000;
const ABI = parseAbi([
  "function getAgentId(bytes32 agentKey) view returns (uint256)",
  "function isVerifiedAgent(bytes32 agentKey) view returns (bool)",
  "function isProofFresh(uint256 agentId) view returns (bool)",
  "function getHumanNullifier(uint256 agentId) view returns (uint256)",
  "function proofExpiresAt(uint256 agentId) view returns (uint256)",
]);

export const selfDigest = (timestamp, method, pathWithQuery, rawBody = "") =>
  keccak256(toBytes(String(timestamp) + String(method).toUpperCase() + pathWithQuery + keccak256(toBytes(rawBody || ""))));

// The onchain half, swappable in tests.
export function registryReader(env) {
  const client = createPublicClient({ chain: celo, transport: http(env.SELF_RPC || "https://forno.celo.org") });
  const address = env.SELF_REGISTRY || SELF_REGISTRY;
  const read = (functionName, args) => client.readContract({ address, abi: ABI, functionName, args });
  return {
    async lookup(agentAddress) {
      const key = pad(agentAddress, { size: 32 });
      const [verified, agentId] = await Promise.all([read("isVerifiedAgent", [key]), read("getAgentId", [key])]);
      if (!agentId) return { verified: false, agentId: 0n };
      const [fresh, nullifier, expiresAt] = await Promise.all([read("isProofFresh", [agentId]), read("getHumanNullifier", [agentId]), read("proofExpiresAt", [agentId])]);
      return { verified, fresh, agentId, nullifier, expiresAt };
    },
  };
}

// Returns { present:false } when the caller sent no Self headers (an anonymous agent),
// { present:true, ok:false, reason } when it claimed an identity that does not hold up,
// { present:true, ok:true, agentId, address, human } for a verified agent with a fresh proof.
// `human` is a short hash of the registry nullifier: the same for every agent the same person registered.
export async function checkSelfAgent(req, rawBody, env, opts = {}) {
  const sig = req.headers.get("x-self-agent-signature");
  const ts = req.headers.get("x-self-agent-timestamp");
  if (!sig && !ts) return { present: false };
  const fail = (reason) => ({ present: true, ok: false, reason });
  if (!sig || !ts) return fail("missing x-self-agent-signature or x-self-agent-timestamp");
  if (req.headers.get("x-self-agent-keytype")) return fail("only secp256k1 (EVM) agent keys are accepted here: the same key has to sign the x402 payment");
  const now = opts.now ?? Date.now();
  const t = Number(ts);
  if (!/^\d{12,14}$/.test(ts) || Math.abs(now - t) > MAX_AGE_MS) return fail("timestamp expired or invalid (must be unix ms within 5 minutes)");
  const url = new URL(req.url);
  let address;
  try { address = await recoverMessageAddress({ message: { raw: selfDigest(ts, req.method, url.pathname + url.search, rawBody) }, signature: sig }); }
  catch { return fail("bad signature"); }
  // Replay: a signature is good for one request.
  const kv = env.KV;
  const rkey = `sa:${keccak256(toBytes(sig)).slice(2, 34)}`;
  if (kv) { try { if (await kv.get(rkey)) return fail("replay detected: sign every request afresh"); } catch {} }
  let info;
  try { info = await (opts.reader || registryReader(env)).lookup(address); }
  catch (e) { return { present: true, ok: false, reason: "could not read the Self registry; retry in a minute", retry: true }; }
  if (kv) { try { await kv.put(rkey, "1", { expirationTtl: 600 }); } catch {} }
  if (!info.agentId || !info.verified) return { ...fail("agent not verified on-chain: no Self Agent ID with a human proof for this key"), address };
  if (!info.fresh) return { ...fail("the human proof behind this agent has expired"), address, agentId: String(info.agentId) };
  const human = keccak256(toBytes(`self-human:${String(info.nullifier)}`)).slice(2, 14);
  return { present: true, ok: true, address, agentId: String(info.agentId), human, expiresAt: Number(info.expiresAt || 0) };
}
