#!/usr/bin/env bash
# Full rehearsal on a LOCAL anvil fork of Sepolia: impersonates the owner (no keys), applies the plan,
# then runs verify + revert-test. Nothing touches the real chain.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
source "$HERE/config.sh"
UP="${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
PORT=8546; export ENS_RPC="http://127.0.0.1:$PORT"
anvil --fork-url "$UP" --port $PORT --silent & APID=$!
trap 'kill $APID 2>/dev/null' EXIT
for _ in $(seq 1 40); do cast chain-id --rpc-url "$ENS_RPC" >/dev/null 2>&1 && break; sleep 0.5; done
cast rpc --rpc-url "$ENS_RPC" anvil_impersonateAccount "$OWNER" >/dev/null
cast rpc --rpc-url "$ENS_RPC" anvil_setBalance "$OWNER" 0x56BC75E2D63100000 >/dev/null   # fork-only gas
REHEARSE=1 "$HERE/scripts/apply.sh"
cd "$HERE" && npx --no-install tsx src/verify.ts && npx --no-install tsx src/revert-test.ts
