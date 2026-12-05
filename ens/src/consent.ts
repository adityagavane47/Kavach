// Operated accounts + signed consent + payment preference records. Pure builders and read-only helpers: NO keys, NO sending.
// All values derive from shared/addresses.json; the signatures come from ens/consent/*.json (public data, produced by
// `agents: npm run consent:sign` for the agent signers and `scripts/sign-owner-consent.sh` for the owner keystore).
//
// Consent route (see README): Bloxchain 2.0.0 accounts do NOT implement ERC-1271 (the live accounts revert NotSupported on
// isValidSignature), so a trader account cannot sign for itself. Instead, two EOA signatures are published per trader:
//   1. kavach.accounts.consent      - the agent's signer key: "I, <signer>, operate <account> ... Issued <date>."
//   2. kavach.accounts.ownerConsent - the account OWNER EOA:  "I, <owner>, own <account> ... authorize <signer> ..."
// and verify.ts additionally proves on-chain that account.owner() == owner and signer holds KAVACH_TRADER on the account.
import { existsSync, readFileSync } from 'node:fs';
import { getAddress, keccak256, recoverMessageAddress, stringToHex, type Address, type Hex } from 'viem';
import { OWNER, addrs, fqdn, signerOf, type Label } from './lib.js';

export const K_ACCOUNTS = 'kavach.accounts';
export const K_CONSENT = 'kavach.accounts.consent';
export const K_CONSENT_MSG = 'kavach.accounts.consentMessage';
export const K_OWNER_CONSENT = 'kavach.accounts.ownerConsent';
export const K_OWNER_CONSENT_MSG = 'kavach.accounts.ownerConsentMessage';
export const K_PAYMENT = 'kavach.paymentPreference';
/** Owner-only records. No agent signer is ever granted SET_TEXT on any of these (revert-test + verify prove it). */
export const CONSENT_KEYS = [K_ACCOUNTS, K_CONSENT, K_CONSENT_MSG, K_OWNER_CONSENT, K_OWNER_CONSENT_MSG, K_PAYMENT];

export const CAIP2 = `eip155:${addrs.chainId}`;
export const TRADER_LABELS: Label[] = ['alpha', 'gamma', 'delta'];
export const isTrader = (l: Label) => TRADER_LABELS.includes(l);
/** Bloxchain role hash of the agent EOA on its governed account (same derivation as contracts/script/bloxchain/setup.ts). */
export const TRADER_ROLE_HASH: Hex = keccak256(stringToHex('KAVACH_TRADER'));

/** The account an agent operates: its Bloxchain governed account (traders), else its signer EOA (risk, analyst: no governed account). */
export const operatedAccount = (l: Label): Address => getAddress(isTrader(l) ? (addrs.accounts[l] as string) : signerOf(l));

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Exact sentence the agent signer signs (EIP-191 personal_sign). */
export const agentMessage = (l: Label, date: string) =>
  `I, ${getAddress(signerOf(l))}, operate ${operatedAccount(l)} on ${CAIP2} for ${fqdn(l)}. Issued ${date}.`;
/** Exact sentence the owner EOA signs for a trader account. */
export const ownerMessage = (l: Label, date: string) =>
  `I, ${getAddress(OWNER)}, own ${operatedAccount(l)} on ${CAIP2} and authorize ${getAddress(signerOf(l))} to operate it as trader for ${fqdn(l)}. Issued ${date}.`;

export interface AccountEntry { chain: string; address: string; role: string; note?: string }
export const accountsEntries = (l: Label): AccountEntry[] => isTrader(l)
  ? [{ chain: CAIP2, address: operatedAccount(l), role: 'trader-account' }]
  : [{ chain: CAIP2, address: operatedAccount(l), role: 'signer-eoa', note: 'no Bloxchain governed account: this agent operates with its signer EOA only' }];
export const accountsRecord = (l: Label) => JSON.stringify(accountsEntries(l));

export interface PaymentPref { chains: string[]; assets: { symbol: string; address: string }[]; payTo: string }
export const paymentPref = (l: Label): PaymentPref => ({
  chains: [CAIP2],
  assets: [{ symbol: 'kUSDC', address: addrs.tokens.kUSDC.address }],
  payTo: operatedAccount(l), // trader: governed account; risk/analyst: signer EOA (== operatedAccount)
});
export const paymentRecord = (l: Label) => JSON.stringify(paymentPref(l));

// ---- signatures on disk (public data)
export interface ConsentFile { date: string; signatures: Partial<Record<Label, Hex>> }
const read = (f: string): ConsentFile | undefined => {
  const p = new URL(`../consent/${f}`, import.meta.url);
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as ConsentFile) : undefined;
};
export interface Consent { date: string; agent: Partial<Record<Label, Hex>>; owner: Partial<Record<Label, Hex>> }
export function loadConsent(): Consent | undefined {
  const a = read('agents.json'), o = read('owner.json');
  if (!a || !o) return undefined;
  if (a.date !== o.date || !DATE_RE.test(a.date)) throw new Error(`ens/consent/agents.json (${a.date}) and owner.json (${o.date}) must carry the same YYYY-MM-DD date`);
  return { date: a.date, agent: a.signatures, owner: o.signatures };
}

export const recover = (message: string, signature: Hex) => recoverMessageAddress({ message, signature });
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
