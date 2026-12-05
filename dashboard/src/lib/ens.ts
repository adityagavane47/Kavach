import { keccak256, recoverMessageAddress, stringToHex, type Address, type Hex } from 'viem';
import { normalize } from 'viem/ens';
import addresses from '@shared/addresses.json';
import { ENS_RESOLVERS, ENS_ROOT, ERC8004, OWNER_EOA, UNIVERSAL_RESOLVER, publicClient } from './chain';

/**
 * ENSv2 resolution via Sepolia's Universal Resolver (viem getEnsText / getEnsAddress).
 * Names, resolver addresses, and ERC-8004 / ENSIP-25/26 keys come from shared/addresses.json (`ens` section).
 */

const NON_AGENT_KEYS = new Set(['kavach', 'treasury']);
export const AGENT_LABELS = Object.keys(ENS_RESOLVERS).filter((k) => !NON_AGENT_KEYS.has(k));

export const ensName = (label: string) => (label === 'kavach' ? ENS_ROOT : `${label}.${ENS_ROOT}`);
export const ensAppUrl = (name: string) => `https://sepolia.app.ens.domains/${encodeURIComponent(name)}`;

const agentIdMap = ERC8004.agentIds as Record<string, string>;
export const erc8004IdOf = (label: string): string | undefined => agentIdMap[label];
export const erc8004TokenUrl = (agentId: string) =>
  `https://sepolia.etherscan.io/token/${ERC8004.registry}?a=${encodeURIComponent(agentId)}`;
export const registrationKey = (agentId: string) =>
  ERC8004.recordKeys.registration
    .replace('<interopAddress>', ERC8004.interopAddress)
    .replace('<agentId>', agentId);

export interface EnsAgentRecords {
  label: string;
  ens: string;
  resolver?: Address;
  address: Address | null;
  status: string | null;
  role: string | null;
  model: string | null;
  limits: string | null;
  signal: string | null;
  erc8004Id?: string;
  erc8004Registered: boolean;
  endpointWeb: string | null;
  agentContext: string | null;
  accounts: string | null;
  consent: string | null;
  consentMessage: string | null;
  ownerConsent: string | null;
  ownerConsentMessage: string | null;
  paymentPreference: string | null;
}

export interface AccountConsentVerification {
  isTraderSeat: boolean;
  operatedAddress: Address | null;
  expectedSigner: Address | null;
  accountsValid: boolean;
  agentConsentMessage: string | null;
  agentRecovered: Address | null;
  agentConsentValid: boolean;
  ownerConsentMessage: string | null;
  ownerRecovered: Address | null;
  ownerConsentValid: boolean;
  onChainOwner: Address | null;
  onChainOwnerMatches: boolean;
  onChainHasTraderRole: boolean | null;
  allValid: boolean;
  failures: string[];
  paymentSummary: {
    valid: boolean;
    symbol: string;
    chainLabel: string;
    payTo: Address | null;
    payToMatches: boolean;
  };
}

export interface ParsedAnalystSignal {
  bias: string;
  volatility: string;
  maxSize: string;
  twapDevBps: number;
  updatedAtSec: number;
  updatedLabel: string;
}

const SIGNAL_STALE_SEC = 15 * 60;

function parseSignalTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
    }
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms) && ms > 0) return Math.floor(ms / 1000);
  }
  return null;
}

/**
 * Parse analyst `kavach.signal` JSON (bias, volatility, maxSize, twapDevBps, timestamp).
 * Returns null if missing, malformed, or stale (> 15 min).
 */
export function parseAnalystSignal(raw: string | null | undefined, nowSec: number | null): ParsedAnalystSignal | null {
  if (!raw || !raw.trim()) return null;
  let obj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    obj = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const bias = typeof obj.bias === 'string' ? obj.bias.trim() : '';
  const volatility =
    typeof obj.volatility === 'string'
      ? obj.volatility.trim()
      : typeof obj.volatility === 'number' && Number.isFinite(obj.volatility)
        ? String(obj.volatility)
        : '';
  const maxSize =
    typeof obj.maxSize === 'string'
      ? obj.maxSize.trim()
      : typeof obj.maxSize === 'number' && Number.isFinite(obj.maxSize)
        ? String(obj.maxSize)
        : '';
  const twapDevBps =
    typeof obj.twapDevBps === 'number'
      ? obj.twapDevBps
      : typeof obj.twapDevBps === 'string' && obj.twapDevBps.trim() !== ''
        ? Number(obj.twapDevBps)
        : NaN;

  const updatedAtSec = parseSignalTimestamp(obj.ts ?? obj.timestamp ?? obj.updatedAt ?? obj.updated_at ?? obj.time);

  if (!bias || !volatility || !maxSize || !Number.isFinite(twapDevBps) || updatedAtSec == null) {
    return null;
  }

  const refNow = nowSec ?? Math.floor(Date.now() / 1000);
  const ageSec = refNow - updatedAtSec;
  if (ageSec > SIGNAL_STALE_SEC) return null;

  const mins = Math.max(0, Math.floor(ageSec / 60));
  const updatedLabel = `updated ${mins}m ago`;
  return { bias, volatility, maxSize, twapDevBps, updatedAtSec, updatedLabel };
}

export interface EnsFleetSnapshot {
  rootLossBound: string | null;
  agents: EnsAgentRecords[];
}

export interface OnChainConfigSnapshot {
  cFleet: bigint;
  t1: bigint;
  t2: bigint;
  sMaxBps: bigint;
  twapWindow: bigint;
  holdPeriod: bigint;
  windowSec: bigint;
  delaySec: bigint;
  bound: bigint;
}

const getText = (name: string, key: string) =>
  publicClient.getEnsText({
    name: normalize(name),
    key,
    universalResolverAddress: UNIVERSAL_RESOLVER,
  });

const getAddr = (name: string) =>
  publicClient.getEnsAddress({
    name: normalize(name),
    universalResolverAddress: UNIVERSAL_RESOLVER,
  });

const TRADER_LABELS = new Set(['alpha', 'gamma', 'delta']);
const TRADER_ROLE_HASH = keccak256(stringToHex('KAVACH_TRADER'));
const ACCOUNT_CONSENT_ABI = [
  { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'hasRole', stateMutability: 'view', inputs: [{ type: 'bytes32' }, { type: 'address' }], outputs: [{ type: 'bool' }] },
] as const;

async function resolveAgentEns(label: string): Promise<EnsAgentRecords> {
  const ens = ensName(label);
  const erc8004Id = erc8004IdOf(label);
  const isTraderSeat = TRADER_LABELS.has(label);
  const [
    address,
    status,
    role,
    model,
    limits,
    signal,
    reg,
    endpointWeb,
    agentContext,
    accounts,
    consent,
    consentMessage,
    ownerConsent,
    ownerConsentMessage,
    paymentPreference,
  ] = await Promise.all([
    getAddr(ens),
    getText(ens, 'kavach.status'),
    getText(ens, 'kavach.role'),
    getText(ens, 'kavach.model'),
    getText(ens, 'kavach.limits'),
    label === 'analyst' ? getText(ens, 'kavach.signal').catch(() => null) : Promise.resolve(null),
    erc8004Id ? getText(ens, registrationKey(erc8004Id)) : Promise.resolve(null),
    getText(ens, ERC8004.recordKeys.endpointWeb),
    getText(ens, ERC8004.recordKeys.context),
    getText(ens, 'kavach.accounts').catch(() => null),
    getText(ens, 'kavach.accounts.consent').catch(() => null),
    getText(ens, 'kavach.accounts.consentMessage').catch(() => null),
    isTraderSeat ? getText(ens, 'kavach.accounts.ownerConsent').catch(() => null) : Promise.resolve(null),
    isTraderSeat ? getText(ens, 'kavach.accounts.ownerConsentMessage').catch(() => null) : Promise.resolve(null),
    getText(ens, 'kavach.paymentPreference').catch(() => null),
  ]);
  return {
    label,
    ens,
    resolver: ENS_RESOLVERS[label],
    address,
    status,
    role,
    model,
    limits,
    signal,
    erc8004Id,
    erc8004Registered: reg === '1',
    endpointWeb,
    agentContext,
    accounts,
    consent,
    consentMessage,
    ownerConsent,
    ownerConsentMessage,
    paymentPreference,
  };
}

const ENS_TTL_MS = 60_000;
let ensCache: { at: number; p: Promise<EnsFleetSnapshot> } | null = null;
let lastGoodSnapshot: EnsFleetSnapshot | null = null;

/**
 * Resolve root `kavach.lossBound` and all agent ENS records via Universal Resolver.
 * Cached for 60s (and deduplicated across concurrent callers) so frequent Config/FleetCap
 * polling does not burn RPC quota.
 */
export async function readEnsFleetCached(): Promise<EnsFleetSnapshot> {
  const now = Date.now();
  if (!ensCache || now - ensCache.at >= ENS_TTL_MS) {
    const p = (async (): Promise<EnsFleetSnapshot> => {
      const [rootLossBound, agents] = await Promise.all([
        getText(ENS_ROOT, 'kavach.lossBound'),
        Promise.all(AGENT_LABELS.map(resolveAgentEns)),
      ]);
      const snap = { rootLossBound, agents };
      lastGoodSnapshot = snap;
      return snap;
    })().catch((err) => {
      ensCache = null;
      if (lastGoodSnapshot) return lastGoodSnapshot;
      throw err;
    });
    ensCache = { at: now, p };
  }
  return ensCache.p;
}

/** Compare ENS `kavach.limits` + `kavach.lossBound` against live Config on-chain. */
export function verifyEnsRecords(
  limitsText: string | null,
  lossBoundText: string | null,
  cfg: OnChainConfigSnapshot,
): { verified: boolean; reason?: string } {
  const mismatches: string[] = [];

  if (!lossBoundText) {
    mismatches.push('missing kavach.lossBound');
  } else {
    try {
      if (BigInt(lossBoundText.trim()) !== cfg.bound) mismatches.push('lossBound');
    } catch {
      mismatches.push('lossBound');
    }
  }

  if (!limitsText) {
    mismatches.push('missing kavach.limits');
  } else {
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(limitsText);
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      mismatches.push('invalid kavach.limits');
    } else {
      const checks: [string, bigint][] = [
        ['cFleet', cfg.cFleet],
        ['t1', cfg.t1],
        ['t2', cfg.t2],
        ['sMaxBps', cfg.sMaxBps],
        ['twapWindow', cfg.twapWindow],
        ['holdPeriod', cfg.holdPeriod],
        ['windowSec', cfg.windowSec],
        ['delaySec', cfg.delaySec],
      ];
      for (const [k, expected] of checks) {
        const raw = parsed[k];
        if (raw === undefined || raw === null) {
          mismatches.push(k);
          continue;
        }
        try {
          if (BigInt(String(raw)) !== expected) mismatches.push(k);
        } catch {
          mismatches.push(k);
        }
      }
    }
  }

  if (mismatches.length === 0) return { verified: true };
  return {
    verified: false,
    reason: `Warning: ENS mismatch (${mismatches.join(', ')})`,
  };
}

const sameAddr = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function parseJsonSafe(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function formatChainCaip(chain: string | undefined): string {
  if (!chain) return 'unknown chain';
  if (chain === `eip155:${addresses.chainId}`) return 'Sepolia';
  return chain;
}

/**
 * Verify kavach.accounts, EIP-191 consent signatures (via viem recoverMessageAddress in the browser),
 * on-chain account.owner() + hasRole(KAVACH_TRADER, signer) for traders, and kavach.paymentPreference.
 */
export async function verifyAgentAccounts(rec: EnsAgentRecords): Promise<AccountConsentVerification> {
  const isTraderSeat = TRADER_LABELS.has(rec.label);
  const accts = addresses.accounts as Record<string, unknown>;
  const signers = (accts.signers ?? {}) as Record<string, string | undefined>;
  const expectedSigner = (
    isTraderSeat || rec.label === 'analyst' ? signers[rec.label] : (accts[rec.label] as string | undefined)
  ) as Address | undefined;
  const operatedAddress = (isTraderSeat ? (accts[rec.label] as string | undefined) : expectedSigner) as
    | Address
    | undefined;
  const chainCaip = `eip155:${addresses.chainId}`;

  const failures: string[] = [];

  // 1. kavach.accounts
  const parsedAccounts = parseJsonSafe(rec.accounts);
  const expectedRole = isTraderSeat ? 'trader-account' : 'signer-eoa';
  const accountsValid =
    Array.isArray(parsedAccounts) &&
    parsedAccounts.length === 1 &&
    parsedAccounts[0]?.chain === chainCaip &&
    sameAddr(parsedAccounts[0]?.address, operatedAddress) &&
    parsedAccounts[0]?.role === expectedRole;
  if (!accountsValid) {
    failures.push('kavach.accounts missing or does not match shared/addresses.json');
  }
  const listedAddress =
    Array.isArray(parsedAccounts) && typeof parsedAccounts[0]?.address === 'string'
      ? (parsedAccounts[0].address as Address)
      : (operatedAddress ?? null);

  // 2. Agent consent signature recovery
  const cMsg = rec.consentMessage;
  const m =
    /^I, (0x[0-9a-fA-F]{40}), operate (0x[0-9a-fA-F]{40}) on (eip155:\d+) for (\S+)\. Issued (\d{4}-\d{2}-\d{2})\.$/.exec(
      cMsg ?? '',
    );
  const agentMsgMatches =
    !!m && sameAddr(m[1], expectedSigner) && sameAddr(m[2], operatedAddress) && m[3] === chainCaip && m[4] === rec.ens;
  let agentRecovered: Address | null = null;
  if (cMsg && rec.consent) {
    try {
      agentRecovered = await recoverMessageAddress({ message: cMsg, signature: rec.consent as Hex });
    } catch {
      agentRecovered = null;
    }
  }
  const agentConsentValid = agentMsgMatches && sameAddr(agentRecovered, expectedSigner);
  if (!agentConsentValid) {
    if (!cMsg || !rec.consent) failures.push('missing agent consent record');
    else if (!agentMsgMatches) failures.push('agent consent message does not match signer/account/ENS name');
    else failures.push('agent consent signature did not recover to expected signer');
  }

  // 3. Owner consent + on-chain owner() & KAVACH_TRADER role (traders only)
  let ownerRecovered: Address | null = null;
  let ownerConsentValid = !isTraderSeat;
  let onChainOwner: Address | null = null;
  let onChainOwnerMatches = !isTraderSeat;
  let onChainHasTraderRole: boolean | null = isTraderSeat ? null : true;

  if (isTraderSeat) {
    const oMsg = rec.ownerConsentMessage;
    const om =
      /^I, (0x[0-9a-fA-F]{40}), own (0x[0-9a-fA-F]{40}) on (eip155:\d+) and authorize (0x[0-9a-fA-F]{40}) to operate it as trader for (\S+)\. Issued (\d{4}-\d{2}-\d{2})\.$/.exec(
        oMsg ?? '',
      );
    const ownerMsgMatches =
      !!om &&
      sameAddr(om[1], OWNER_EOA) &&
      sameAddr(om[2], operatedAddress) &&
      om[3] === chainCaip &&
      sameAddr(om[4], expectedSigner) &&
      om[5] === rec.ens &&
      om[6] === m?.[5];
    if (oMsg && rec.ownerConsent) {
      try {
        ownerRecovered = await recoverMessageAddress({ message: oMsg, signature: rec.ownerConsent as Hex });
      } catch {
        ownerRecovered = null;
      }
    }
    ownerConsentValid = ownerMsgMatches && sameAddr(ownerRecovered, OWNER_EOA);
    if (!ownerConsentValid) {
      if (!oMsg || !rec.ownerConsent) failures.push('missing owner consent record');
      else if (!ownerMsgMatches) failures.push('owner consent message mismatch');
      else failures.push('owner consent signature did not recover to owner EOA');
    }

    if (operatedAddress && expectedSigner) {
      const [ownerRes, roleRes] = await Promise.all([
        publicClient
          .readContract({
            address: operatedAddress,
            abi: ACCOUNT_CONSENT_ABI,
            functionName: 'owner',
          })
          .catch(() => null),
        publicClient
          .readContract({
            address: operatedAddress,
            abi: ACCOUNT_CONSENT_ABI,
            functionName: 'hasRole',
            args: [TRADER_ROLE_HASH, expectedSigner],
          })
          .catch(() => null),
      ]);
      onChainOwner = ownerRes as Address | null;
      onChainOwnerMatches = sameAddr(onChainOwner, OWNER_EOA);
      onChainHasTraderRole = typeof roleRes === 'boolean' ? roleRes : null;
      if (!onChainOwnerMatches) failures.push('on-chain account.owner() does not match owner EOA');
      if (onChainHasTraderRole !== true) failures.push('signer does not hold KAVACH_TRADER role on-chain');
    } else {
      onChainOwnerMatches = false;
      onChainHasTraderRole = false;
      failures.push('missing trader account or signer in shared/addresses.json');
    }
  }

  // 4. kavach.paymentPreference
  const parsedPay = parseJsonSafe(rec.paymentPreference) as {
    chains?: unknown;
    assets?: unknown;
    payTo?: unknown;
  } | null;
  const chains = Array.isArray(parsedPay?.chains) ? (parsedPay.chains as string[]) : [];
  const assets = Array.isArray(parsedPay?.assets)
    ? (parsedPay.assets as { symbol?: string; address?: string }[])
    : [];
  const payTo = typeof parsedPay?.payTo === 'string' && /^0x[0-9a-fA-F]{40}$/.test(parsedPay.payTo)
    ? (parsedPay.payTo as Address)
    : null;
  const payValid =
    chains.length > 0 &&
    assets.length > 0 &&
    typeof assets[0]?.symbol === 'string' &&
    /^0x[0-9a-fA-F]{40}$/.test(assets[0]?.address ?? '') &&
    payTo != null;

  const allValid =
    accountsValid &&
    agentConsentValid &&
    (!isTraderSeat || (ownerConsentValid && onChainOwnerMatches && onChainHasTraderRole === true));

  return {
    isTraderSeat,
    operatedAddress: listedAddress,
    expectedSigner: expectedSigner ?? null,
    accountsValid,
    agentConsentMessage: rec.consentMessage,
    agentRecovered,
    agentConsentValid,
    ownerConsentMessage: rec.ownerConsentMessage,
    ownerRecovered,
    ownerConsentValid,
    onChainOwner,
    onChainOwnerMatches,
    onChainHasTraderRole,
    allValid,
    failures,
    paymentSummary: {
      valid: payValid,
      symbol: assets[0]?.symbol ?? 'kUSDC',
      chainLabel: formatChainCaip(chains[0]),
      payTo,
      payToMatches: payValid && sameAddr(payTo, operatedAddress),
    },
  };
}
