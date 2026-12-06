// fetch() that signs every request as a Self Agent ID agent (docs.self.xyz request-signing scheme).
// Each call gets a fresh timestamp and signature, so the x402 retry is not seen as a replay.
// Same digest as @selfxyz/agent-sdk's computeSigningMessage (checked against 0.3.1).
import { selfDigest } from "../../worker/src/self.mjs";
export function selfSignedFetch(account, base = globalThis.fetch) {
  return async (input, init) => {
    const req = new Request(input, init);
    const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.clone().text();
    const u = new URL(req.url);
    const ts = String(Date.now());
    const signature = await account.signMessage({ message: { raw: selfDigest(ts, req.method, u.pathname + u.search, body) } });
    const headers = new Headers(req.headers);
    headers.set("x-self-agent-signature", signature); headers.set("x-self-agent-timestamp", ts); headers.set("x-self-agent-address", account.address);
    return base(new Request(req, { headers }));
  };
}
