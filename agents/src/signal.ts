/**
 * The analyst's `kavach.signal` record: schema, deterministic computation, and the trader-side reader.
 *
 * Trust model: the record is DATA from a key that has no trading seat. Traders validate it strictly, treat anything
 * missing / stale / malformed as "neutral, minimum size", and may only use it to SHRINK or SKIP a trade. It can never
 * raise a size or bypass a limit (the chain enforces the real limits regardless). Free text never enters a prompt.
 */
import { z } from 'zod';
import type { Address, PublicClient } from 'viem';
import { normalize } from 'viem/ens';
import type { KavachConfig } from './config.js';

export const SIGNAL_KEY = 'kavach.signal';
/** A signal older than this is stale (traders fall back to neutral / minimum size). */
export const STALE_AFTER_SEC = 15 * 60;
/** Unchanged signals are still re-published after this, so they never reach STALE_AFTER_SEC. */
export const REFRESH_AFTER_SEC = 10 * 60;
/** Tolerated clock skew for a signal timestamped "in the future". Beyond it the signal is malformed. */
const FUTURE_SKEW_SEC = 120;
const MAX_TEXT_LEN = 512;

export type Bias = 'buy' | 'sell' | 'neutral';
export type Volatility = 'low' | 'med' | 'high';

export interface Signal {
  /** buy = buy kWETH with kUSDC (spot below TWAP: mean reversion); sell = the reverse. Advice only. */
  bias: Bias;
  volatility: Volatility;
  /** Whole kUSDC. Upper bound on a trade's notional, only ever used to shrink a trade. */
  maxSize: string;
  /** (spot - TWAP) / TWAP in basis points, rounded to TWAP_DEV_STEP_BPS. */
  twapDevBps: number;
  /** Unix seconds when the analyst computed it. */
  ts: number;
}

const SignalSchema = z
  .object({
    bias: z.enum(['buy', 'sell', 'neutral']),
    volatility: z.enum(['low', 'med', 'high']),
    maxSize: z.string().regex(/^\d{1,18}$/, 'maxSize must be a whole-number decimal string'),
    twapDevBps: z.number().int().min(-10_000).max(10_000),
    ts: z.number().int().positive(),
  })
  .strict();

/** Fixed key order so equal signals serialize to equal strings. */
export function serializeSignal(s: Signal): string {
  return JSON.stringify({ bias: s.bias, volatility: s.volatility, maxSize: s.maxSize, twapDevBps: s.twapDevBps, ts: s.ts });
}

export type SignalStatus = 'ok' | 'missing' | 'stale' | 'malformed';

/** What a trader acts on. `signal` is the EFFECTIVE advice: the real one when status is ok, else neutral / minimum size. */
export interface SignalView {
  status: SignalStatus;
  signal: Signal;
  note: string;
}

/** Whole kUSDC used as maxSize when there is no usable signal. Env SIGNAL_MIN_SIZE_KUSDC overrides (default 10). */
export function minSizeKUsdc(env: Record<string, string | undefined> = process.env): bigint {
  const v = env.SIGNAL_MIN_SIZE_KUSDC;
  return v && /^\d{1,12}$/.test(v) ? BigInt(v) : 10n;
}

function fallback(status: Exclude<SignalStatus, 'ok'>, note: string, nowSec: number, min: bigint): SignalView {
  return { status, note, signal: { bias: 'neutral', volatility: 'med', maxSize: min.toString(), twapDevBps: 0, ts: nowSec } };
}

/** Validate a raw record. Never throws. */
export function parseSignal(text: string | null | undefined, nowSec: number, min: bigint = minSizeKUsdc()): SignalView {
  if (text === null || text === undefined || text.trim() === '') return fallback('missing', 'no kavach.signal record', nowSec, min);
  if (text.length > MAX_TEXT_LEN) return fallback('malformed', 'record too long', nowSec, min);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return fallback('malformed', 'not valid JSON', nowSec, min);
  }
  const p = SignalSchema.safeParse(json);
  if (!p.success) return fallback('malformed', p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 160), nowSec, min);
  const s = p.data;
  if (s.ts > nowSec + FUTURE_SKEW_SEC) return fallback('malformed', `ts ${s.ts} is in the future`, nowSec, min);
  const age = nowSec - s.ts;
  if (age > STALE_AFTER_SEC) return fallback('stale', `signal is ${age}s old (> ${STALE_AFTER_SEC}s)`, nowSec, min);
  return { status: 'ok', note: `signal ${age}s old`, signal: s };
}

// ---- deterministic computation (analyst side) ----------------------------------------------------------

export const TWAP_DEV_STEP_BPS = 5;
export const BIAS_THRESHOLD_BPS = 30;
export const VOL_MED_BPS = 25;
export const VOL_HIGH_BPS = 100;

export interface SignalInputs {
  spotTick: number;
  twapTick: number;
  /** Mean ticks of consecutive equal-length buckets, oldest first (>= 2 for a volatility reading). */
  bucketTicks: number[];
  liquidity: bigint;
  /** FleetCap headroom and Config T1, raw kUSDC units (6 decimals). */
  headroom: bigint;
  t1: bigint;
  kUsdcDecimals: number;
  nowSec: number;
}

const tickDevBps = (dTicks: number): number => (Math.pow(1.0001, dTicks) - 1) * 10_000;

/** Pure and deterministic: the same inputs always give the same signal. */
export function computeSignal(i: SignalInputs): Signal {
  const devBps = tickDevBps(i.spotTick - i.twapTick);
  let stepBps = 0;
  for (let k = 1; k < i.bucketTicks.length; k++) stepBps = Math.max(stepBps, Math.abs(tickDevBps(i.bucketTicks[k]! - i.bucketTicks[k - 1]!)));
  const moveBps = Math.max(stepBps, Math.abs(devBps));

  let volatility: Volatility = moveBps >= VOL_HIGH_BPS ? 'high' : moveBps >= VOL_MED_BPS ? 'med' : 'low';
  if (i.liquidity === 0n) volatility = 'high'; // no liquidity: treat as the worst case

  let bias: Bias = 'neutral';
  if (volatility !== 'high') {
    if (devBps <= -BIAS_THRESHOLD_BPS) bias = 'buy';
    else if (devBps >= BIAS_THRESHOLD_BPS) bias = 'sell';
  }

  // Stay under T1 (tier 1 executes immediately) and under the fleet headroom; shrink with volatility.
  const unit = 10n ** BigInt(i.kUsdcDecimals);
  const tier1Max = i.t1 > 0n ? i.t1 - 1n : 0n;
  let size = i.headroom < tier1Max ? i.headroom : tier1Max;
  size = volatility === 'low' ? size : volatility === 'med' ? size / 2n : size / 10n;
  const maxSize = (size / unit).toString(); // whole kUSDC, rounded down

  const dev = Math.round(devBps / TWAP_DEV_STEP_BPS) * TWAP_DEV_STEP_BPS;
  return { bias, volatility, maxSize, twapDevBps: dev === 0 ? 0 : dev, ts: i.nowSec };
}

/** True when the next write would change nothing a trader could act on AND the on-chain ts is still fresh enough. */
export function shouldSkipWrite(prev: SignalView, next: Signal, nowSec: number): boolean {
  if (prev.status !== 'ok') return false;
  const p = prev.signal;
  const same = p.bias === next.bias && p.volatility === next.volatility && p.maxSize === next.maxSize && p.twapDevBps === next.twapDevBps;
  return same && nowSec - p.ts < REFRESH_AFTER_SEC;
}

// ---- trader-side advice --------------------------------------------------------------------------------

export type Advice =
  | { kind: 'skip'; reason: string }
  | { kind: 'use'; capKUsdc: bigint; capped: boolean };

/**
 * Advice only. Returns skip (volatility high) or a notional cap in raw kUSDC. The cap can only lower a trade:
 * callers apply min(notional, cap) and never scale up.
 */
export function adviseTrade(view: SignalView, notionalKUsdc: bigint, kUsdcDecimals: number): Advice {
  const s = view.signal;
  if (view.status === 'ok' && s.volatility === 'high') return { kind: 'skip', reason: 'analyst reports high volatility' };
  const cap = BigInt(s.maxSize) * 10n ** BigInt(kUsdcDecimals);
  return { kind: 'use', capKUsdc: cap, capped: notionalKUsdc > cap };
}

// ---- ENS read (Universal Resolver) ----------------------------------------------------------------------

export interface SignalSource {
  readText(): Promise<string | null>;
}

/** Reads analyst.kavach.eth `kavach.signal` through the ENSv2 Universal Resolver. */
export function ensSignalSource(cfg: KavachConfig, client: PublicClient): SignalSource {
  const ens = cfg.ens;
  if (!ens) throw new Error('no ens.universalResolver in shared/addresses.json: cannot read kavach.signal');
  return {
    readText: async () =>
      client.getEnsText({
        name: normalize(ens.analystName),
        key: SIGNAL_KEY,
        universalResolverAddress: ens.universalResolver as Address,
      }),
  };
}

/** Caches one read for ttlMs so alpha/gamma/delta share a single resolution. Read errors degrade to "missing". */
export class SignalReader {
  private cached: { at: number; view: SignalView } | undefined;
  private inflight: Promise<SignalView> | undefined;

  constructor(
    private readonly source: SignalSource,
    private readonly now: () => number = () => Math.floor(Date.now() / 1000),
    private readonly ttlSec = 30,
    private readonly min: bigint = minSizeKUsdc()
  ) {}

  async read(): Promise<SignalView> {
    const t = this.now();
    if (this.cached && t - this.cached.at < this.ttlSec) return this.cached.view;
    this.inflight ??= this.fetch(t).finally(() => (this.inflight = undefined));
    return this.inflight;
  }

  private async fetch(t: number): Promise<SignalView> {
    let view: SignalView;
    try {
      view = parseSignal(await this.source.readText(), t, this.min);
    } catch (e) {
      view = fallback('missing', `ENS read failed: ${(e as Error).message.slice(0, 100)}`, t, this.min);
    }
    this.cached = { at: t, view };
    return view;
  }
}
