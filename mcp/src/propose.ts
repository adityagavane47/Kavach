/** propose_trade logic, with every side effect injected so tests can prove what is (not) sent. */
import type { Hex } from 'viem';
import { z } from 'zod';
import { ToolInputError, formatUnits, parseDecimal, type ReadTools } from './readcore.js';
import { envDryRun, type DeltaSigner } from './signer.js';

export interface ProposeCtx {
  readTools: ReadTools;
  signer: Pick<DeltaSigner, 'hasKeys' | 'simulate' | 'propose'>;
  deltaSeat(): Promise<{ active: true } | { active: false; reason: string; eta?: number }>;
  /** Reads the mined receipt and returns the router event for delta, if any. */
  readOutcome(hash: Hex, ctx: { symbol: string; decimals: number; tokenOut: Hex }): Promise<Record<string, unknown> | undefined>;
  addresses: { tokens: { kUSDC: { address: string }; kWETH: { address: string } }; pool: { fee: number } };
  txUrl(hash: string): string;
}

/** Sanity ceilings on amountIn, identical to agents/src/config.ts. The contracts enforce the real caps. */
const MAX_IN = {
  kUSDC: BigInt(process.env.MAX_AMOUNT_IN_KUSDC ?? '100000') * 10n ** 6n,
  kWETH: BigInt(process.env.MAX_AMOUNT_IN_KWETH ?? '100') * 10n ** 18n,
};

export const ProposeInput = z
  .object({
    tokenIn: z.string().min(1).max(64),
    amountIn: z.string().regex(/^\d+(\.\d+)?$/, 'amountIn must be a plain decimal number'),
    dry_run: z.boolean().optional(),
  })
  .strict(); // no recipient, no tokenOut, no minOut: unknown fields are errors

export async function proposeTrade(raw: unknown, ctx: ProposeCtx): Promise<Record<string, unknown>> {
  const parsed = ProposeInput.safeParse(raw);
  if (!parsed.success) throw new ToolInputError(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  const { amountIn: amountText, dry_run } = parsed.data;
  const dryRun = envDryRun() || dry_run === true; // read at call time

  const tokenIn = ctx.readTools.helpers.resolveToken(parsed.data.tokenIn);
  const symbol = ctx.readTools.helpers.symbolOf(tokenIn) as 'kUSDC' | 'kWETH';
  const decimals = ctx.readTools.helpers.decimalsOf(tokenIn);
  let amountIn: bigint;
  try {
    amountIn = parseDecimal(amountText, decimals);
  } catch (e) {
    throw new ToolInputError((e as Error).message);
  }
  if (amountIn === 0n) throw new ToolInputError('amountIn must be greater than zero');
  if (amountIn > MAX_IN[symbol]) {
    throw new ToolInputError(`amountIn exceeds the sanity ceiling of ${formatUnits(MAX_IN[symbol], decimals)} ${symbol} for this tool`);
  }

  // 1. Is the seat live?
  const seat = await ctx.deltaSeat();
  if (!seat.active) return { ok: false, error: seat.reason, ...(seat.eta ? { activatesAt: new Date(seat.eta * 1000).toISOString() } : {}) };

  // 2. Preview through the router's own checks. A proposal the router would reject is NOT sent: rejections count
  //    toward the 3-strikes auto-freeze of delta's account.
  const preview = (await ctx.readTools.checkTrade({ agent: 'delta', tokenIn, amountIn: amountText })) as Record<string, any>;
  const summary = {
    tier: preview.tier ?? null,
    notional: preview.notional ?? null,
    minOut: preview.twap?.minOutFloor ?? null,
    expectedOut: preview.twap?.expectedOut ?? null,
  };
  if (preview.wouldReject || preview.wouldRevert || !preview.minOut) {
    return {
      ok: true,
      status: 'rejected',
      reason: preview.rejectReason ?? preview.twapError ?? 'TWAP unavailable',
      sent: false,
      note: 'Preflight rejection: the router would reject or revert this proposal, so nothing was signed or sent and no rejection was recorded against delta.',
      checks: preview.checks,
      ...summary,
    };
  }

  const tokenOut = (tokenIn === ctx.addresses.tokens.kUSDC.address ? ctx.addresses.tokens.kWETH.address : ctx.addresses.tokens.kUSDC.address) as Hex;
  const trade = {
    tokenIn: tokenIn as Hex,
    tokenOut,
    fee: ctx.addresses.pool.fee,
    amountIn,
    minOut: BigInt(preview.minOut as string), // the TWAP floor; the router enforces max(this, floor) anyway
  };

  // 3. Dry run: sign and strictly simulate the relayer submission, send nothing.
  if (dryRun) {
    if (!ctx.signer.hasKeys()) {
      return {
        ok: true, status: 'dry-run', sent: false, signatureSimulated: false,
        note: 'DELTA_PK / RELAYER_PK are not set, so only the on-chain check preview ran. Nothing was signed or sent.',
        wouldBe: preview.tier === 1 ? 'executed' : 'held', ...summary, checks: preview.checks,
      };
    }
    const sim = await ctx.signer.simulate(trade);
    return {
      ok: sim.ok, status: 'dry-run', sent: false, signatureSimulated: true,
      simulation: sim.ok ? 'meta-tx signed and eth_call-simulated (nothing broadcast): would be accepted' : `simulation failed: ${sim.error}`,
      wouldBe: preview.tier === 1 ? 'executed' : 'held', ...summary, checks: preview.checks,
    };
  }

  // 4. Live: sign as delta, relayer submits.
  const hash = await ctx.signer.propose(trade, { dryRun }); // fails closed unless dryRun === false
  const result = await ctx.readOutcome(hash, { symbol, decimals, tokenOut });
  return {
    ok: true,
    sent: true,
    ...(result ?? { status: 'unknown', note: 'transaction mined but no router event for delta was found' }),
    tier: (result as any)?.tier ?? preview.tier ?? null,
    minOut: summary.minOut,
    tx: hash,
    txUrl: ctx.txUrl(hash),
  };
}

