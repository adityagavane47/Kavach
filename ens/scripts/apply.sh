#!/usr/bin/env bash
# Sends the pending ENS setup transactions from .plan/plan.json. Signs ONLY via the Foundry keystore
# (`cast send --account owner`, prompts for the password per tx). No private key is read, stored or accepted.
# Usage: ens/scripts/apply.sh [--dry-run]     (REHEARSE=1 + ENS_RPC=<anvil fork> uses impersonation; see rehearse.sh)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
source "$HERE/config.sh"
RPC="${ENS_RPC:-${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}}"
ACCOUNT="${KEYSTORE_ACCOUNT:-owner}"
DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1
REHEARSE="${REHEARSE:-0}"
[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN_ID" ]] || { echo "wrong chain"; exit 1; }
if (( REHEARSE )); then
  case "$RPC" in http://127.0.0.1:*|http://localhost:*) ;; *) echo "ABORT: REHEARSE=1 only allowed against a local fork"; exit 1;; esac
fi

cd "$HERE" && npx --no-install tsx src/plan.ts > "$HERE/.plan/plan.txt" 2>&1 || { cat "$HERE/.plan/plan.txt"; exit 1; }
cat "$HERE/.plan/plan.txt"
N=$(python3 -I -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["steps"]))' "$HERE/.plan/plan.json")
(( N > 0 )) || { echo "nothing pending."; exit 0; }
if (( ! DRY && ! REHEARSE )); then read -r -p "Send $N tx from keystore '$ACCOUNT' on chain $CHAIN_ID? type 'yes': " A; [[ "$A" == yes ]] || exit 1; fi

jf() { python3 -I -c 'import json,sys; print(json.loads(sys.argv[2])[sys.argv[1]])' "$1" "$2"; }
for i in $(seq 0 $((N-1))); do
  DESC=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["steps"][int(sys.argv[2])]["desc"])' "$HERE/.plan/plan.json" "$i")
  TO=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["steps"][int(sys.argv[2])]["to"])' "$HERE/.plan/plan.json" "$i")
  DATA=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["steps"][int(sys.argv[2])]["data"])' "$HERE/.plan/plan.json" "$i")
  if (( REHEARSE )); then SIGN=(--unlocked --from "$OWNER"); else SIGN=(--account "$ACCOUNT"); fi
  if (( DRY )); then echo "[dry-run] cast send --rpc-url \$RPC ${SIGN[*]} $TO <${#DATA} hex chars>   # $DESC"; continue; fi
  echo ">> $DESC"
  OUT=$(cast send --rpc-url "$RPC" "${SIGN[@]}" --json "$TO" "$DATA")
  FROM=$(jf from "$OUT"); ST=$(jf status "$OUT"); TX=$(jf transactionHash "$OUT")
  [[ "${FROM,,}" == "${OWNER,,}" ]] || { echo "ABORT: signer $FROM != OWNER $OWNER"; exit 1; }
  [[ "$ST" == "0x1" || "$ST" == "1" ]] || { echo "TX FAILED: $TX"; exit 1; }
  echo "   tx: $TX"
done
echo "done."
