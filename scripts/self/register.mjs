// Starts a Self Agent ID registration (wallet-free, Celo mainnet, no disclosures = config 0) and watches it.
// The person behind the agent scans the QR in the Self app; nothing else is asked of them.
// When the registry mints the agent, the generated agent key is exported once and saved (0600).
//   node scripts/self/register.mjs start <label>   -> new session, QR PNG, deep link
//   node scripts/self/register.mjs watch <label>   -> poll until completed, export key (resumable)
import fs from "node:fs";
const API = "https://agent-api.self.xyz";
const [cmd, label = "a"] = process.argv.slice(2);
const SECRETS = process.env.SELF_SECRETS_DIR || "/home/box/secrets";
const sessFile = `${SECRETS}/self-agent-session-${label}.json`;
const keyFile = `${SECRETS}/self-agent-${label}.txt`;
const out = process.env.SELF_OUT_DIR || "/workspace/self-funding";
const save = (f, o) => { fs.writeFileSync(f, typeof o === "string" ? o : JSON.stringify(o, null, 2)); fs.chmodSync(f, 0o600); };
const log = (...a) => console.log(new Date().toISOString(), ...a);

if (cmd === "start") {
  if (fs.existsSync(sessFile)) throw new Error(`${sessFile} exists; refusing to start a second session for label ${label}`);
  const r = await fetch(`${API}/api/agent/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "wallet-free", network: "mainnet", disclosures: { minimumAge: 0, ofac: false } }) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(j)}`);
  save(sessFile, { startedAt: new Date().toISOString(), token: j.sessionToken, agentAddress: j.agentAddress, configIndex: j.configIndex, deepLink: j.deepLink, scanUrl: j.scanUrl, expiresAt: j.expiresAt, stage: j.stage, qrData: j.qrData });
  const png = `${out}/self-agent-qr${label === "a" ? "" : "-" + label}.png`;
  fs.writeFileSync(png, Buffer.from(j.qrImageBase64, "base64"));
  fs.writeFileSync(`${out}/self-agent-link${label === "a" ? "" : "-" + label}.txt`, j.deepLink + "\n");
  log("agentAddress", j.agentAddress, "configIndex", j.configIndex, "qr", png);
  log("deepLink", j.deepLink);
  log("instructions", JSON.stringify(j.humanInstructions));
} else if (cmd === "watch") {
  for (;;) {
    const s = JSON.parse(fs.readFileSync(sessFile, "utf8"));
    if (s.stage === "exported" && fs.existsSync(keyFile)) { log("already exported", s.agentAddress, "agentId", s.agentId); break; }
    let r, j;
    try { r = await fetch(`${API}/api/agent/register/status`, { headers: { authorization: `Bearer ${s.token}` } }); j = await r.json().catch(() => ({})); }
    catch (e) { log("poll error", e.message); await new Promise((k) => setTimeout(k, 15000)); continue; }
    // After the 30-minute window the API answers 410 until the agent is minted; a late scan is still picked up for ~24 h.
    if (r.status === 410) {
      if (Date.now() - Date.parse(s.startedAt) > 25 * 3600e3) { log("gave up: 25 h since start, no scan"); save(sessFile, { ...s, stage: "expired" }); process.exit(2); }
      save(sessFile, { ...s, lastPoll: new Date().toISOString(), last410: true }); await new Promise((k) => setTimeout(k, 20000)); continue;
    }
    if (!r.ok) { log("poll", r.status, JSON.stringify(j).slice(0, 200)); await new Promise((k) => setTimeout(k, 20000)); continue; }
    const next = { ...s, token: j.sessionToken || s.token, stage: j.stage, agentId: j.agentId ?? s.agentId, credentials: j.credentials ?? s.credentials, lastPoll: new Date().toISOString() };
    save(sessFile, next);
    if (j.stage === "completed") {
      const e = await fetch(`${API}/api/agent/register/export`, { method: "POST", headers: { authorization: `Bearer ${next.token}`, "content-type": "application/json" }, body: "{}" });
      const k = await e.json();
      if (!e.ok || !/^0x[0-9a-fA-F]{64}$/.test(k.privateKey || "")) { log("export failed", e.status, JSON.stringify({ ...k, privateKey: undefined })); await new Promise((r2) => setTimeout(r2, 10000)); continue; }
      save(keyFile, `private_key=${k.privateKey}\naddress=${k.agentAddress}\nagent_id=${k.agentId}\nnetwork=${k.network}\nmode=${k.mode}\nregistry=0xaC3DF9ABf80d0F5c020C06B04Cced27763355944\n`);
      save(sessFile, { ...next, stage: "exported", agentId: k.agentId });
      log("REGISTERED agentId", k.agentId, "address", k.agentAddress, "key saved", keyFile);
      break;
    }
    await new Promise((k) => setTimeout(k, 8000));
  }
} else { console.log("usage: register.mjs start|watch <label>"); process.exit(1); }
