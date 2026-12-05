/**
 * Trader-side preflight: the same checks as the MCP `check_trade` tool (mcp/src/readcore.ts), mirroring
 * KavachRouter._check + KavachChecks.validate, run BEFORE a trader signs anything.
 *
 * Why: every rejected proposal counts toward the on-chain auto-freeze (3 in 10 minutes). A rejection caused by the
 * ENVIRONMENT (fleet budget used up, position cap reached) is not the agent's fault, so it must never be sent.
 * Read-only; this is a best-effort prediction (state can move before the tx lands), the chain stays the authority.
 */
import type { Address } from 'viem';
import type { Chain } from './chain.js';
import type { KavachConfig } from './config.js';
import type { Trade } from './signer.js';

export type PreflightReason =
  | 'PAUSED'
  | 'NOT_TRADER'
  | 'FROZEN'
  | 'SAME_TOKEN'
  | 'ZERO_AMOUNT'
  | 'PAIR_NOT_ALLOWED'
  | 'TWAP_UNAVAILABLE'
  | 'FLEET_CAP'
  | 'POSITION_CAP'
  | 'INSUFFICIENT_BALANCE'
  | 'NO_ALLOWANCE';

/** Rejections that say nothing about the agent: sending them would count toward auto-freezing an innocent agent. */
export const ENVIRONMENTAL: readonly PreflightReason[] = ['FLEET_CAP', 'POSITION_CAP'];

export interface PreflightInputs {
  paused: boolean;
  isTrader: boolean;
  frozen: boolean;
  tokenIn: Address;
  tokenOut: Address;
  amountIn: bigint;
  pairAllowed: boolean;
  /** TWAP-quoted tokenOut for amountIn; undefined when it could not be computed. */
  twapOut: bigint | undefined;
  kUsdc: Address;
  headroom: bigint;
  positionCapOut: bigint;
  balanceOut: bigint;
  balanceIn: bigint;
  allowanceIn: bigint;
}

export interface PreflightResult {
  ok: boolean;
  reason?: PreflightReason;
  /** True for FLEET_CAP / POSITION_CAP. */
  environmental: boolean;
  detail: string;
  /** kUSDC value of the trade at the TWAP, when known. */
  notionalKUsdc?: bigint;
}

const same = (a: Address, b: Address) => a.toLowerCase() === b.toLowerCase();

/** Pure. Order matches the router's: the FIRST failing check wins. */
export function evaluatePreflight(i: PreflightInputs): PreflightResult {
  const fail = (reason: PreflightReason, detail: string, notionalKUsdc?: bigint): PreflightResult => ({
    ok: false,
    reason,
    environmental: ENVIRONMENTAL.includes(reason),
    detail,
    notionalKUsdc,
  });
  if (i.paused) return fail('PAUSED', 'fleet is paused');
  if (!i.isTrader) return fail('NOT_TRADER', 'account is not an active trader seat');
  if (i.frozen) return fail('FROZEN', 'account is frozen');
  if (same(i.tokenIn, i.tokenOut)) return fail('SAME_TOKEN', 'tokenIn equals tokenOut');
  if (i.amountIn <= 0n) return fail('ZERO_AMOUNT', 'amountIn is zero');
  if (!i.pairAllowed) return fail('PAIR_NOT_ALLOWED', 'pair + fee tier is not allowlisted');
  if (i.twapOut === undefined) return fail('TWAP_UNAVAILABLE', 'TWAP quote unavailable (router would revert)');

  const notional = same(i.tokenIn, i.kUsdc) ? i.amountIn : i.twapOut;
  if (notional > i.headroom) return fail('FLEET_CAP', `notional ${notional} exceeds fleet headroom ${i.headroom} (raw kUSDC)`, notional);
  if (i.balanceOut + i.twapOut > i.positionCapOut) {
    return fail('POSITION_CAP', `post-trade ${i.balanceOut + i.twapOut} exceeds position cap ${i.positionCapOut} (raw tokenOut)`, notional);
  }
  // Advisory in check_trade (execution would revert, not reject): still not worth sending.
  if (i.balanceIn < i.amountIn) return fail('INSUFFICIENT_BALANCE', `holds ${i.balanceIn}, needs ${i.amountIn} (raw tokenIn)`, notional);
  if (i.allowanceIn < i.amountIn) return fail('NO_ALLOWANCE', `router allowance ${i.allowanceIn} < ${i.amountIn} (raw tokenIn)`, notional);
  return { ok: true, environmental: false, detail: 'all checks pass', notionalKUsdc: notional };
}

/** Read the same state check_trade reads, then evaluate. Sends nothing. */
export async function runPreflight(chain: Chain, cfg: KavachConfig, account: Address, t: Pick<Trade, 'tokenIn' | 'tokenOut' | 'amountIn'>): Promise<PreflightResult> {
  const rules = await chain.rules();
  const [isTrader, frozen, pool, capOut, headroom, balIn, balOut, allowance] = await Promise.all([
    chain.isTrader(account),
    chain.isFrozen(account),
    chain.poolFor(t.tokenIn, t.tokenOut, cfg.poolFee),
    chain.positionCap(t.tokenOut),
    chain.fleetHeadroom(),
    chain.balanceOf(t.tokenIn, account),
    chain.balanceOf(t.tokenOut, account),
    chain.allowance(t.tokenIn, account, cfg.addresses.router),
  ]);
  const pairAllowed = !/^0x0{40}$/.test(pool);
  let twapOut: bigint | undefined;
  if (pairAllowed && t.amountIn > 0n && t.amountIn < 1n << 128n) {
    try {
      twapOut = chain.quoteAtTick(await chain.twapTick(rules.twapWindow), t.amountIn, t.tokenIn, t.tokenOut);
    } catch {
      twapOut = undefined;
    }
  }
  return evaluatePreflight({
    paused: rules.paused,
    isTrader,
    frozen,
    tokenIn: t.tokenIn,
    tokenOut: t.tokenOut,
    amountIn: t.amountIn,
    pairAllowed,
    twapOut,
    kUsdc: cfg.tokens.kUSDC.address,
    headroom,
    positionCapOut: capOut,
    balanceOut: balOut,
    balanceIn: balIn,
    allowanceIn: allowance,
  });
}
