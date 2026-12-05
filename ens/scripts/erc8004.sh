#!/usr/bin/env bash
# Registers alpha/gamma/risk/delta/analyst in the ERC-8004 IdentityRegistry and sets each agentURI to its generated registration
# file (data: URI). Owner EOA owns every entry. Signs ONLY via the Foundry keystore (`cast send --account owner`).
# Resumable: ids are kept in .plan/erc8004-ids.json; register() runs only for agents without an id.
# Usage: ens/scripts/erc8004.sh [--dry-run]     (REHEARSE=1 + ENS_RPC=<local anvil fork> -> impersonated owner; see rehearse-8004.sh)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; source "$HERE/config.sh"
RPC="${ENS_RPC:-${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}}"; ACCOUNT="${KEYSTORE_ACCOUNT:-owner}"
DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1; REHEARSE="${REHEARSE:-0}"
STATE="${ENS_ERC8004_IDS:-$HERE/.plan/erc8004-ids.json}"; export ENS_ERC8004_IDS="$STATE"
[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN_ID" ]] || { echo "wrong chain"; exit 1; }
if (( REHEARSE )); then case "$RPC" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "ABORT: REHEARSE=1 only against a local fork"; exit 1;; esac; fi
[[ -n "${DASHBOARD_URL:-}" ]] || { echo "set DASHBOARD_URL (public dashboard URL written into the registration files)"; exit 1; }
mkdir -p "$HERE/.plan"; [[ -f "$STATE" ]] || echo '{}' > "$STATE"
cd "$HERE"; npx --no-install tsx src/erc8004.ts || { echo "registry check failed"; exit 1; }
REG=0x8004A818BFB912233c491871b3d84c89A494BD9e
if (( REHEARSE )); then SIGN=(--unlocked --from "$OWNER"); else SIGN=(--account "$ACCOUNT"); fi
if (( ! DRY && ! REHEARSE )); then read -r -p "Send up to 10 tx from keystore '$ACCOUNT' on chain $CHAIN_ID? type 'yes': " A; [[ "$A" == yes ]] || exit 1; fi
py() { python3 -I -c "$@"; }
send() { # send <to> <sig> <args...>  -> prints receipt json; aborts on wrong signer / failure
  local OUT; OUT=$(cast send --rpc-url "$RPC" "${SIGN[@]}" --json "$@")
  py 'import json,sys; o=json.loads(sys.argv[1]); assert o["from"].lower()==sys.argv[2].lower(), "signer != OWNER"; assert o["status"] in ("0x1",1,"1"), "tx failed "+o["transactionHash"]; print(o["transactionHash"])' "$OUT" "$OWNER" >&2
  echo "$OUT"
}
REGTOPIC=$(cast keccak "Registered(uint256,string,address)")
for A in alpha gamma risk delta analyst; do
  ID=$(py 'import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2],""))' "$STATE" "$A")
  if [[ -z "$ID" ]]; then
    if (( DRY )); then echo "[dry-run] cast send --account $ACCOUNT $REG 'register()'   # $A -> new agentId"; ID="<id>"
    else
      echo ">> register() for $A"; OUT=$(send "$REG" 'register()')
      ID=$(py 'import json,sys; o=json.loads(sys.argv[1]); t=sys.argv[2].lower(); print(next(int(l["topics"][1],16) for l in o["logs"] if l["address"].lower()==sys.argv[3].lower() and l["topics"][0].lower()==t))' "$OUT" "$REGTOPIC" "$REG")
      py 'import json,sys; p=sys.argv[1]; d=json.load(open(p)); d[sys.argv[2]]=sys.argv[3]; json.dump(d,open(p,"w"),indent=2)' "$STATE" "$A" "$ID"
      echo "   $A agentId = $ID"
    fi
  else echo "== $A already has agentId $ID"; fi
  if (( DRY )); then echo "[dry-run] cast send --account $ACCOUNT $REG 'setAgentURI(uint256,string)' $ID <data: URI of .plan/registrations/$A.json>"; continue; fi
  URI=$(npx --no-install tsx src/erc8004.ts uri "$A" "$ID")
  CUR=$(cast call --rpc-url "$RPC" "$REG" 'tokenURI(uint256)(string)' "$ID" | python3 -I -c 'import sys,json; print(json.loads(sys.stdin.read()))')
  if [[ "$CUR" == "$URI" ]]; then echo "   agentURI already set"; else echo ">> setAgentURI($ID) for $A"; send "$REG" 'setAgentURI(uint256,string)' "$ID" "$URI" >/dev/null; fi
done
echo "done. Next: ENS_ERC8004_IDS=$STATE npm run plan (queues the ENSIP-25/26 records), then apply.sh; then record-addresses.ts --erc8004."
