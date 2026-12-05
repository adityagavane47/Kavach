#!/usr/bin/env bash
# Owner-signed status changes. Signs ONLY via the Foundry keystore (`cast send --account owner`).
#   status.sh fire  <alpha|gamma|risk|delta|analyst> [--dry-run]   set kavach.status=fired AND revoke the agent's scoped role(s) (analyst: status + signal)
#   status.sh spawn <delta> [--dry-run]                     set kavach.status=active (run Config.activate FIRST, as guardian)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; source "$HERE/config.sh"
RPC="${ENS_RPC:-${SEPOLIA_RPC:-https://ethereum-sepolia-rpc.publicnode.com}}"; ACCOUNT="${KEYSTORE_ACCOUNT:-owner}"
CMD="${1:?fire|spawn}"; AGENT="${2:?agent}"; DRY=0; [[ "${3:-}" == "--dry-run" ]] && DRY=1
cd "$HERE"
# prints: <resolver> <signer> <dnsName> <statusResource> [<signalResource>, analyst only]  (all derived from shared/addresses.json + deterministic salts)
read -r RES SIGNER DNSNAME RESOURCE RESOURCE2 < <(npx --no-install tsx src/agent-info.ts "$AGENT")
send() { if (( DRY )); then echo "[dry-run] cast send --account $ACCOUNT $*"; else cast send --rpc-url "$RPC" --account "$ACCOUNT" "$@"; fi; }
case "$CMD" in
  fire)  send "$RES" 'setText(bytes,string,string)' "$DNSNAME" kavach.status fired
         send "$RES" 'revokeRoles(uint256,uint256,address)' "$RESOURCE" 16 "$SIGNER"   # 16 = ROLE_SET_TEXT (1<<4)
         [[ -z "${RESOURCE2:-}" ]] || send "$RES" 'revokeRoles(uint256,uint256,address)' "$RESOURCE2" 16 "$SIGNER" ;;
  spawn) send "$RES" 'setText(bytes,string,string)' "$DNSNAME" kavach.status active ;;
  *) echo "usage"; exit 1 ;;
esac
