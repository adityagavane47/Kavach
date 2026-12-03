#!/usr/bin/env bash
# Register <LABEL>.eth on the ENSv2 Sepolia ETH Registrar. Signs ONLY via the Foundry keystore
# (`--account owner`, prompts for the password per tx). No private key is read from or written to any file.
# Usage: ens/scripts/register.sh [--dry-run]
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
source "$HERE/config.sh"
RPC="${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
ACCOUNT="${KEYSTORE_ACCOUNT:-owner}"
DRY=0; [[ "${1:-}" == "--dry-run" ]] && DRY=1
SECRET_FILE="$HERE/.secrets/$LABEL.secret"   # gitignored via ens/.gitignore
ZERO=0x0000000000000000000000000000000000000000
ZERO32=0x0000000000000000000000000000000000000000000000000000000000000000

[[ "$(cast chain-id --rpc-url "$RPC")" == "$CHAIN_ID" ]] || { echo "wrong chain"; exit 1; }
git -C "$HERE" check-ignore -q "$SECRET_FILE" || { echo "ABORT: $SECRET_FILE is not gitignored"; exit 1; }
[[ "$(cast call --rpc-url "$RPC" "$ETH_REGISTRAR" 'isAvailable(string)(bool)' "$LABEL")" == true ]] || { echo "ABORT: $LABEL.eth not available"; exit 1; }

jf() { python3 -I -c 'import json,sys; print(json.loads(sys.argv[2])[sys.argv[1]])' "$1" "$2"; }  # no jq dependency
send() { # send <desc> <to> <sig> <args...>  -> prints tx hash, checks sender == OWNER
  local desc="$1"; shift
  if (( DRY )); then echo "[dry-run] $desc: cast send $1 '$2' ${*:3}" | sed "s/${SECRET:-NOSECRET}/<secret>/g"; return; fi
  echo ">> $desc"
  local out; out=$(cast send --rpc-url "$RPC" --account "$ACCOUNT" --json "$@")
  local hash from status
  hash=$(jf transactionHash "$out"); from=$(jf from "$out"); status=$(jf status "$out")
  [[ "${from,,}" == "${OWNER,,}" ]] || { echo "ABORT: signer $from != OWNER $OWNER"; exit 1; }
  [[ "$status" == "0x1" || "$status" == "1" ]] || { echo "TX FAILED: $hash"; exit 1; }
  echo "   tx: $hash"; LAST_TX="$hash"
}

# 1. mint 20 MockUSDC to the owner (mint has no access control)
send "mint $((MINT_AMOUNT/1000000)) MockUSDC" "$MOCK_USDC" 'mint(address,uint256)' "$OWNER" "$MINT_AMOUNT"

# 2. commit (random secret, saved to the gitignored file so a retry can reuse it)
mkdir -p "$(dirname "$SECRET_FILE")"; chmod 700 "$(dirname "$SECRET_FILE")"
if [[ ! -s "$SECRET_FILE" ]]; then ( umask 077; echo "0x$(openssl rand -hex 32)" > "$SECRET_FILE" ); fi
SECRET="$(cat "$SECRET_FILE")"
COMMITMENT=$(cast call --rpc-url "$RPC" "$ETH_REGISTRAR" \
  'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)(bytes32)' \
  "$LABEL" "$OWNER" "$SECRET" "$ZERO" "$RESOLVER" "$DURATION" "$ZERO32")
send "commit" "$ETH_REGISTRAR" 'commit(bytes32)' "$COMMITMENT"
(( DRY )) || { echo "waiting 65s (MIN_COMMITMENT_AGE=60s)..."; sleep 65; }

# 3. approve EXACTLY the price, read right before sending
PRICE=$(cast call --rpc-url "$RPC" "$ETH_REGISTRAR" 'getRegisterPrice(string,uint64,address)(uint256)' \
  "$LABEL" "$DURATION" "$MOCK_USDC" | awk '{print $1}')
echo "price: $PRICE (6 decimals) = $(cast format-units "$PRICE" 6) USDC"
send "approve registrar for exactly $PRICE" "$MOCK_USDC" 'approve(address,uint256)' "$ETH_REGISTRAR" "$PRICE"

# 4. register (owner = OWNER, no subregistry, no referrer)
send "register $LABEL.eth for $DURATION s" "$ETH_REGISTRAR" \
  'register(string,address,bytes32,address,address,uint64,address,bytes32)' \
  "$LABEL" "$OWNER" "$SECRET" "$ZERO" "$RESOLVER" "$DURATION" "$MOCK_USDC" "$ZERO32"
REGISTER_TX="${LAST_TX:-}"

if (( ! DRY )); then
  # Wait for the register receipt, then retry the read: public RPC nodes can lag behind the receipt node.
  cast receipt --rpc-url "$RPC" "$REGISTER_TX" --confirmations 1 >/dev/null
  for i in $(seq 1 12); do
    AVAIL=$(cast call --rpc-url "$RPC" "$ETH_REGISTRAR" 'isAvailable(string)(bool)' "$LABEL")
    [[ "$AVAIL" == false ]] && { echo "OK: $LABEL.eth registered (isAvailable=false)"; exit 0; }
    echo "isAvailable still true (RPC lag?), retry $i/12..."; sleep 5
  done
  echo "WARN: register tx succeeded ($REGISTER_TX) but isAvailable still true after retries; check an explorer"; exit 1
fi
