#!/usr/bin/env bash
# Owner consent for each trader account: EIP-191 signature by the owner EOA via the Foundry keystore (prompts for the password
# once per signature). No private key is read or printed; only the signatures are written to ens/consent/owner.json.
# Usage: ens/scripts/sign-owner-consent.sh YYYY-MM-DD
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
source "$HERE/config.sh"
DATE="${1:?usage: sign-owner-consent.sh YYYY-MM-DD}"
ACCOUNT="${KEYSTORE_ACCOUNT:-owner}"
mkdir -p "$HERE/consent"
OUT="$HERE/consent/owner.json"
TMP="$(mktemp)"; trap 'rm -f "$TMP"' EXIT
echo '{}' > "$TMP"
while IFS=$'\t' read -r LABEL MSG; do
  echo "signing owner consent for $LABEL: $MSG" >&2
  SIG=$(cast wallet sign --account "$ACCOUNT" "$MSG")
  python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); d[sys.argv[2]]=sys.argv[3]; json.dump(d,open(sys.argv[1],"w"))' "$TMP" "$LABEL" "$SIG"
done < <(cd "$HERE" && npx --no-install tsx src/consent-messages.ts "$DATE")
python3 -I -c 'import json,sys; json.dump({"date":sys.argv[2],"signatures":json.load(open(sys.argv[1]))},open(sys.argv[3],"w"),indent=2); open(sys.argv[3],"a").write("\n")' "$TMP" "$DATE" "$OUT"
echo "wrote $OUT (signatures only). Next: npm run plan (it re-checks every signature recovers to the owner)." >&2
