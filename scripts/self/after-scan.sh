#!/bin/bash
# Run once the Self app scan is done and register.mjs has saved /home/box/secrets/self-agent-a.txt.
# 1) check the agent on Self's API, 2) fund it with ~0.01 USDC (tagged), 3) run the mainnet demo, 4) print what to paste.
set -euo pipefail; cd "$(dirname "$0")/../.."
K=/home/box/secrets/self-agent-a.txt
[ -f "$K" ] || { echo "no agent key yet (scan not done, or watcher not running: node scripts/self/register.mjs watch a)"; exit 1; }
ID=$(sed -n 's/^agent_id=//p' "$K"); ADDR=$(sed -n 's/^address=//p' "$K")
echo "agent $ID $ADDR"; curl -s "https://agent-api.self.xyz/api/agent/info/42220/$ID"; echo
node scripts/self/fund-agent.mjs "$K" "${OWNER_MICRO:-6000}" --spender-too
node scripts/self/demo.mjs "$@"
