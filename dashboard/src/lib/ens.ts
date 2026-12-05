import type { Address } from 'viem';
import { normalize } from 'viem/ens';
import { ENS_RESOLVERS, ENS_ROOT, ERC8004, UNIVERSAL_RESOLVER, publicClient } from './chain';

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

async function resolveAgentEns(label: string): Promise<EnsAgentRecords> {
  const ens = ensName(label);
  const erc8004Id = erc8004IdOf(label);
  const [address, status, role, model, limits, signal, reg, endpointWeb, agentContext] = await Promise.all([
    getAddr(ens),
    getText(ens, 'kavach.status'),
    getText(ens, 'kavach.role'),
    getText(ens, 'kavach.model'),
    getText(ens, 'kavach.limits'),
    label === 'analyst' ? getText(ens, 'kavach.signal').catch(() => null) : Promise.resolve(null),
    erc8004Id ? getText(ens, registrationKey(erc8004Id)) : Promise.resolve(null),
    getText(ens, ERC8004.recordKeys.endpointWeb),
    getText(ens, ERC8004.recordKeys.context),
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
