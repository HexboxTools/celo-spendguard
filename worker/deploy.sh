#!/bin/bash
# Builds and deploys the Worker through the Cloudflare API (no wrangler needed).
# Needs: CF_API_TOKEN (Workers Scripts + KV edit), CF_ACCOUNT_ID, and for the first deploy SETTLER_KEY_FILE (a file holding the 0x private key
# that pays settlement gas). First deploy: ./deploy.sh --secrets. Later deploys keep the secrets. Optional: SELF_TOKEN_FILE (the owner's own test header value).
# `npm run hash` prints the build id that /health reports, so a deployed Worker can be matched to this checkout.
# PRICE defaults to 20000 (0.02 USD, 6 decimals) on every deploy unless EXTRA overrides it.
set -euo pipefail; cd "$(dirname "$0")"
NAME=${NAME:-hexbox-scout}; ACCOUNT=${CF_ACCOUNT_ID:?set CF_ACCOUNT_ID}
node build.mjs
NAME=$NAME ACCOUNT=$ACCOUNT SECRETS=${1:-} EXTRA=${EXTRA:-} python3 - <<'PY'
import json, urllib.request, uuid, pathlib, os
token=os.environ["CF_API_TOKEN"].strip()
acc=os.environ["ACCOUNT"]; name=os.environ["NAME"]
H={"Authorization":f"Bearer {token}"}
def api(method, path, data=None, headers=None):
    req=urllib.request.Request("https://api.cloudflare.com/client/v4"+path,data=data,method=method,headers={**H,**(headers or {})})
    try: return json.loads(urllib.request.urlopen(req).read().decode())
    except urllib.error.HTTPError as e: raise SystemExit(e.read().decode()[:1500])
# KV namespace (created once)
kvs=api("GET",f"/accounts/{acc}/storage/kv/namespaces?per_page=100")["result"]
kv=next((k for k in kvs if k["title"]==("hexbox-scout-kv" if name=="hexbox-scout" else name+"-kv")),None)
if not kv: kv=api("POST",f"/accounts/{acc}/storage/kv/namespaces",json.dumps({"title":name+"-kv" if name!="hexbox-scout" else "hexbox-scout-kv"}).encode(),{"Content-Type":"application/json"})["result"]
bindings=[{"type":"kv_namespace","name":"KV","namespace_id":kv["id"]}]
extra=dict(x.split("=",1) for x in filter(None, os.environ.get("EXTRA","").split(",")))
# Always set PRICE explicitly so a prior test binding cannot linger when EXTRA is omitted.
extra.setdefault("PRICE","20000")
for k,v in extra.items():
    bindings.append({"type":"plain_text","name":k,"text":v})
meta={"main_module":"worker.js","compatibility_date":"2026-11-06","bindings":bindings,"keep_bindings":["secret_text"]}
b=uuid.uuid4().hex
def part(n,c,fn=None,ct="application/json"):
    d=f'Content-Disposition: form-data; name="{n}"'+(f'; filename="{fn}"' if fn else "")
    return (f"--{b}\r\n{d}\r\nContent-Type: {ct}\r\n\r\n").encode()+c+b"\r\n"
blob=part("metadata",json.dumps(meta).encode())+part("worker.js",pathlib.Path("worker.js").read_bytes(),"worker.js","application/javascript+module")+f"--{b}--\r\n".encode()
r=api("PUT",f"/accounts/{acc}/workers/scripts/{name}",blob,{"Content-Type":f"multipart/form-data; boundary={b}"})
print("deployed", r["success"], "kv", kv["id"])
if os.environ.get("SECRETS")=="--secrets":
    import re
    key=re.search(r"0x[0-9a-fA-F]{64}", open(os.environ["SETTLER_KEY_FILE"]).read()).group(0)
    r=api("PUT",f"/accounts/{acc}/workers/scripts/{name}/secrets",json.dumps({"name":"SETTLER_KEY","text":key,"type":"secret_text"}).encode(),{"Content-Type":"application/json"})
    print("secret set", r["success"])
    if os.environ.get("SELF_TOKEN_FILE"):
        r=api("PUT",f"/accounts/{acc}/workers/scripts/{name}/secrets",json.dumps({"name":"SELF_TOKEN","text":open(os.environ["SELF_TOKEN_FILE"]).read().strip(),"type":"secret_text"}).encode(),{"Content-Type":"application/json"})
        print("self token set", r["success"])
r=api("POST",f"/accounts/{acc}/workers/scripts/{name}/subdomain",json.dumps({"enabled":True}).encode(),{"Content-Type":"application/json"})
print("subdomain", r["success"])
PY
echo "LIVE https://$NAME.hexboxtools.workers.dev/"
