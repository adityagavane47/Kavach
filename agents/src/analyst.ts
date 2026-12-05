/**
 * Analyst: a read-only market analyst with NO trading seat.
 *
 * Every ANALYST_EVERY_MS (default 5 min) it reads the pool (spot vs TWAP, recent volatility, liquidity) and the FleetCap
 * headroom, computes a signal DETERMINISTICALLY (signal.ts), and publishes it to its own ENS text record
 * kavach.signal on analyst.kavach.eth. An optional LLM only writes a one-line summary for the feed; it never influences
 * the record. The write is skipped when nothing a trader could act on changed.
 *
 * Its key (ANALYST_PK, read only inside signer.ts) can write that one record and nothing else: no Bloxchain account,
 * no router or Config role.
 */
import type { Chain } from './chain.js';
import type { KavachConfig } from './config.js';
import type { EventFeed } from './events.js';
import type { LlmProvider } from './llm.js';
import { computeSignal, ensSignalSource, parseSignal, serializeSignal, shouldSkipWrite, type Signal, type SignalInputs, type SignalSource, type SignalView } from './signal.js';
import type { Signer } from './signer.js';

const BUCKETS = 6; // 6 x 5 min = the 30 min window
export type AnalystMode = 'dry' | 'live';

export type AnalystOutcome =
  | { action: 'skipped-unchanged'; signal: Signal; current: SignalView }
  | { action: 'dry-run'; signal: Signal; current: SignalView; text: string; simulation: 'ok' | string }
  | { action: 'written'; signal: Signal; current: SignalView; text: string; txHash: `0x${string}` };

export interface AnalystOptions {
  mode: AnalystMode;
  windowSec?: number;
  source?: SignalSource;
  llm?: LlmProvider;
  now?: () => number;
}

export const ANALYST_SUMMARY_PROMPT = `You summarize a numeric market signal for a dashboard in ONE short plain sentence (max 25 words).
The input is JSON with only numbers and enums. Do not give trading instructions. Reply with the sentence only.`;

export class Analyst {
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private readonly source: SignalSource;
  private readonly now: () => number;
  private readonly windowSec: number;

  constructor(
    private readonly cfg: KavachConfig,
    private readonly chain: Chain,
    private readonly signer: Signer,
    private readonly feed: EventFeed,
    private readonly opts: AnalystOptions
  ) {
    this.source = opts.source ?? ensSignalSource(cfg, chain.client);
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
    this.windowSec = opts.windowSec ?? 1800;
  }

  /** Read the chain and compute the signal (no writes). */
  async compute(): Promise<{ signal: Signal; inputs: SignalInputs }> {
    const bucket = this.windowSec / BUCKETS;
    const ago = Array.from({ length: BUCKETS + 1 }, (_, k) => this.windowSec - k * bucket); // [1800,1500,...,0]
    const [cum, spotTick, liquidity, headroom, rules] = await Promise.all([
      this.chain.tickCumulatives(ago),
      this.chain.spotTick(),
      this.chain.poolLiquidity(),
      this.chain.fleetHeadroom(),
      this.chain.rules(),
    ]);
    const bucketTicks: number[] = [];
    for (let k = 0; k < BUCKETS; k++) bucketTicks.push(meanTick(cum[k + 1]! - cum[k]!, bucket));
    const twapTick = meanTick(cum[BUCKETS]! - cum[0]!, this.windowSec);
    const inputs: SignalInputs = {
      spotTick,
      twapTick,
      bucketTicks,
      liquidity,
      headroom,
      t1: rules.t1,
      kUsdcDecimals: this.cfg.tokens.kUSDC.decimals,
      nowSec: this.now(),
    };
    return { signal: computeSignal(inputs), inputs };
  }

  async tick(): Promise<AnalystOutcome> {
    const { signal } = await this.compute();
    const current = parseSignal(await this.source.readText().catch(() => null), this.now());
    if (shouldSkipWrite(current, signal, this.now())) {
      return { action: 'skipped-unchanged', signal, current };
    }
    const text = serializeSignal(signal);
    await this.summarize(signal);
    if (this.opts.mode === 'dry') {
      let simulation: 'ok' | string = 'ok';
      try {
        await this.signer.analystSimulateSignal(text); // eth_call only
      } catch (e) {
        simulation = (e as Error).message.split('\n')[0]!.slice(0, 200);
      }
      return { action: 'dry-run', signal, current, text, simulation };
    }
    const txHash = await this.signer.analystPublishSignal(text);
    this.feed.thought('analyst', `published kavach.signal ${text} (${txHash})`);
    return { action: 'written', signal, current, text, txHash };
  }

  /** Optional one-line LLM summary for the feed. Numbers in, one sentence out; never touches the record. */
  private async summarize(s: Signal): Promise<void> {
    if (!this.opts.llm) return;
    try {
      const out = await this.opts.llm.complete({ system: ANALYST_SUMMARY_PROMPT, user: JSON.stringify(s) });
      this.feed.thought('analyst', out.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200));
    } catch {
      /* the summary is optional */
    }
  }

  start(intervalMs: number): void {
    const run = () => {
      if (this.busy) return;
      this.busy = true;
      this.tick()
        .catch((e) => this.feed.thought('analyst', `error: ${(e as Error).message.slice(0, 200)}`))
        .finally(() => (this.busy = false));
    };
    run();
    this.timer = setInterval(run, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

/** Mean tick over `secs`, rounded toward -inf like Uniswap (same as Chain.twapTick). */
function meanTick(delta: bigint, secs: number): number {
  const w = BigInt(secs);
  let t = delta / w;
  if (delta < 0n && delta % w !== 0n) t -= 1n;
  return Number(t);
}
