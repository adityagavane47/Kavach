#!/usr/bin/env bash
# Rehearsal of the ERC-8004 + ENSIP-25/26 rollout on a LOCAL anvil fork of Sepolia (impersonated owner, no keys).
# Registers the 4 agents, sets their agentURIs, writes the ENS records, then runs verify + revert-test.
# Ids go to .plan/erc8004-ids.rehearse.json (fork-only); shared/addresses.json is NOT touched.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; source "$HERE/config.sh"
UP="${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
PORT=8547; export ENS_RPC="http://127.0.0.1:$PORT"
export DASHBOARD_URL="${DASHBOARD_URL:-https://rehearsal.invalid}"      # placeholder, fork-only unless you export the real one
export ENS_ERC8004_IDS="$HERE/.plan/erc8004-ids.rehearse.json"; mkdir -p "$HERE/.plan"; echo '{}' > "$ENS_ERC8004_IDS"
anvil --fork-url "$UP" --port $PORT --silent & APID=$!
trap 'kill $APID 2>/dev/null' EXIT
for _ in $(seq 1 40); do cast chain-id --rpc-url "$ENS_RPC" >/dev/null 2>&1 && break; sleep 0.5; done
cast rpc --rpc-url "$ENS_RPC" anvil_impersonateAccount "$OWNER" >/dev/null
cast rpc --rpc-url "$ENS_RPC" anvil_setBalance "$OWNER" 0x56BC75E2D63100000 >/dev/null
REHEARSE=1 "$HERE/scripts/erc8004.sh"
REHEARSE=1 "$HERE/scripts/apply.sh"
cd "$HERE" && npx --no-install tsx src/erc8004.ts && npx --no-install tsx src/verify.ts && npx --no-install tsx src/revert-test.ts
