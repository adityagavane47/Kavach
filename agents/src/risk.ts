/**
 * risk: NO LLM, plain rules.
 *  1. Tier-2 held trades (TradeHeld tier 2): re-check against the TWAP, fleet-cap headroom and position caps.
 *     All pass -> router.approve(opId). Any fail -> do nothing and let the hold expire (never approve on doubt).
 *  2. Rejections: 3 TradeRejected for one account within 10 minutes -> router.freeze(account)
 *     (the router also auto-freezes on-chain; this is the second line).
 * The router re-runs every check at approval time; these rules are an additional, stricter filter.
 */
import type { Address } from 'viem';
import type { KavachEvent } from '../../shared/events.js';
import type { Chain } from './chain.js';
import { agentOfAccount, type KavachConfig } from './config.js';
import type { DecodedLog, EventFeed } from './events.js';
import type { Signer } from './signer.js';

export const REJECT_LIMIT = 3;
export const REJECT_WINDOW_SEC = 600;
/** Do not approve with less than this many seconds of hold left: the tx could land after the deadline. */
const MIN_SECONDS_LEFT = 20;
/** Spot may differ from the TWAP by at most this fraction of s_max before we refuse (manipulation guard). */
const SPOT_DEV_FACTOR = 1;

const STATUS_HELD = 1;

export type Verdict = { approve: true } | { approve: false; why: string };

export class Risk {
  private rejects = new Map<string, number[]>();
  private inFlight = new Set<string>();
  private pending = new Map<string, { opId: bigint; deadline: number }>();

  constructor(
    private readonly cfg: KavachConfig,
    private readonly chain: Chain,
    private readonly signer: Signer,
    private readonly feed: EventFeed
  ) {}

  attach(): void {
    this.feed.subscribe(async (e, raw) => {
      if (!raw) return;
      try {
        await this.onEvent(e, raw);
      } catch (err) {
        this.feed.thought('risk', `error: ${(err as Error).message.slice(0, 200)}`);
      }
    });
  }

  async onEvent(e: KavachEvent, raw: DecodedLog): Promise<void> {
    if (e.type === 'TradeHeld' && e.tier === 2) {
      await this.handleHeld(BigInt(e.opId));
    } else if (e.type === 'TradeRejected') {
      await this.handleRejected(raw.args.account as Address, raw.blockTimestamp, e.reason);
    } else if (e.type === 'TradeApproved' || e.type === 'TradeCancelled' || e.type === 'TradeExpired' || e.type === 'TradeExecuted') {
      this.pending.delete(e.opId);
    }
  }

  // ---- tier-2 co-signing ----------------------------------------------------------------------------

  async evaluate(opId: bigint): Promise<Verdict> {
    const op = await this.chain.getOp(opId);
    if (op.status !== STATUS_HELD) return { approve: false, why: 'not held any more' };
    if (op.tier !== 2) return { approve: false, why: `tier ${op.tier} is for the guardian` };
    const now = (await this.chain.client.getBlock()).timestamp;
    if (now + BigInt(MIN_SECONDS_LEFT) > op.deadline) return { approve: false, why: 'hold deadline too close' };
    if (agentOfAccount(this.cfg, op.account) === undefined) return { approve: false, why: 'unknown account' };

    const rules = await this.chain.rules();
    if (rules.paused) return { approve: false, why: 'fleet is paused' };
    if (await this.chain.isFrozen(op.account)) return { approve: false, why: 'account is frozen' };

    // Slippage: the agent's own minOut must already respect the TWAP floor (agents may raise it, never lower it).
    const twapTick = await this.chain.twapTick(rules.twapWindow);
    const twapOut = this.chain.quoteAtTick(twapTick, op.amountIn, op.tokenIn, op.tokenOut);
    const floor = (twapOut * (10_000n - rules.sMaxBps)) / 10_000n;
    if (op.minOut < floor) return { approve: false, why: `agent minOut ${op.minOut} below TWAP floor ${floor}` };

    // Spot vs TWAP: refuse while the pool is displaced by more than s_max (possible manipulation).
    const spotOut = this.chain.quoteAtTick(await this.chain.spotTick(), op.amountIn, op.tokenIn, op.tokenOut);
    const dev = twapOut === 0n ? 0n : ((spotOut > twapOut ? spotOut - twapOut : twapOut - spotOut) * 10_000n) / twapOut;
    if (dev > rules.sMaxBps * BigInt(SPOT_DEV_FACTOR)) return { approve: false, why: `spot deviates ${dev} bps from TWAP` };

    // Fleet-cap headroom.
    const notional = await this.chain.notionalKUsdc(op.tokenIn, op.amountIn, rules.twapWindow);
    const headroom = await this.chain.fleetHeadroom();
    if (notional > headroom) return { approve: false, why: `notional ${notional} exceeds fleet headroom ${headroom}` };

    // Position cap on tokenOut.
    const cap = await this.chain.positionCap(op.tokenOut);
    const bal = await this.chain.balanceOf(op.tokenOut, op.account);
    if (bal + twapOut > cap) return { approve: false, why: `position cap: ${bal + twapOut} > ${cap}` };

    return { approve: true };
  }

  private async handleHeld(opId: bigint): Promise<void> {
    const key = opId.toString();
    if (this.inFlight.has(key)) return;
    this.inFlight.add(key);
    try {
      const op = await this.chain.getOp(opId);
      this.pending.set(key, { opId, deadline: Number(op.deadline) });
      const v = await this.evaluate(opId);
      if (v.approve) {
        const tx = await this.signer.riskApprove(opId);
        this.feed.thought('risk', `approved op ${key} (tx ${tx.slice(0, 10)}…)`);
      } else {
        this.feed.thought('risk', `not approving op ${key}: ${v.why}; letting it expire`);
      }
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Housekeeping: mark our own un-approved holds Expired once past the deadline. */
  async sweepExpired(): Promise<number> {
    const now = Number((await this.chain.client.getBlock()).timestamp);
    let n = 0;
    for (const [key, p] of [...this.pending]) {
      if (now <= p.deadline) continue;
      this.pending.delete(key);
      try {
        await this.signer.riskExpire(p.opId);
        n++;
      } catch {
        /* someone else expired it */
      }
    }
    return n;
  }

  // ---- rejection counting -------------------------------------------------------------------------

  private async handleRejected(account: Address, ts: number, reason: string): Promise<void> {
    if (reason === 'PAUSED' || reason === 'NOT_TRADER') return; // the router does not count these either
    if (agentOfAccount(this.cfg, account) === undefined) return;
    const k = account.toLowerCase();
    const list = (this.rejects.get(k) ?? []).filter((t) => ts - t <= REJECT_WINDOW_SEC);
    list.push(ts);
    this.rejects.set(k, list);
    if (list.length < REJECT_LIMIT) return;
    if (await this.chain.isFrozen(account)) return; // the router already auto-froze it
    try {
      const tx = await this.signer.riskFreeze(account);
      this.feed.thought('risk', `froze ${agentOfAccount(this.cfg, account)}: ${list.length} rejections in ${REJECT_WINDOW_SEC / 60} min (tx ${tx.slice(0, 10)}…)`);
    } catch (e) {
      this.feed.thought('risk', `freeze failed: ${(e as Error).message.slice(0, 160)}`);
    }
  }
}
