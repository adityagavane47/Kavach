// Prints the exact owner-consent sentences (one "label<TAB>message" per trader) for scripts/sign-owner-consent.sh. No keys, no chain access.
import { DATE_RE, ownerMessage, TRADER_LABELS } from './consent.js';
const date = process.argv[2] ?? '';
if (!DATE_RE.test(date)) { console.error('usage: consent-messages.ts YYYY-MM-DD'); process.exit(2); }
for (const l of TRADER_LABELS) console.log(`${l}\t${ownerMessage(l, date)}`);
