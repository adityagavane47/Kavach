/**
 * Trader loop (alpha, gamma, delta): read TWAP + balances -> ask the LLM -> validate -> propose.
 * The chain is the safety layer; this module only shapes a request and drops anything malformed.
 * It never touches keys: signing goes through signer.ts.
 */
import { formatUnits, type Address, type Hex } from 'viem';
import type { Chain } from './chain.js';
import type { KavachConfig, TraderName } from './config.js';
import type { EventFeed } from './events.js';
import { TRADER_SYSTEM_PROMPT, type LlmProvider } from './llm.js';
import { runPreflight } from './preflight.js';
import { parseDecisionText, type Decision } from './schema.js';
import { adviseTrade, type SignalReader } from './signal.js';
import type { Signer } from './signer.js';

export interface MarketState {
  agent: TraderName;
  /** kUSDC per 1 kWETH at the on-chain TWAP. */
  twapPrice: string;
  /** Optional external signal (DEMO_MODE fixed price series). */
  marketPrice?: string;
  spotVsTwapBps: number;
  balances: { kUSDC: string; kWETH: string };
  fleetHeadroomKUSDC: string;
  limits: { t1KUSDC: string; t2KUSDC: string; sMaxBps: string };
  tick: number;
}

export type TickOutcome =
  | { status: 'skipped'; why: string }
  | { status: 'hold' }
  | { status: 'dropped'; error: string; raw: string }
  | { status: 'proposed'; decision: Decision; txHash: Hex };

export interface TraderOptions {
  /** DEMO_MODE hook: an external price signal, e.g. the fixed series. */
  marketPrice?: (tick: number) => number;
  /** Analyst signal (ENS kavach.signal). Advice only: can shrink or skip a trade, never enlarge or bypass anything. */
  signals?: SignalReader;
}

export class Trader {
  private n = 0;
  private timer: NodeJS.Timeout | undefined;
  private busy = false;

  constructor(
    readonly name: TraderName,
    private readonly cfg: KavachConfig,
    private readonly chain: Chain,
    private readonly signer: Signer,
    private readonly llm: LlmProvider,
    private readonly feed: EventFeed,
    private readonly opts: TraderOptions = {}
  ) {}

  get account(): Address {
    return this.cfg.addresses.accounts[this.name];
  }

  async readState(): Promise<MarketState> {
    const { kUSDC, kWETH } = this.cfg.tokens;
    const rules = await this.chain.rules();
    const [twapTick, spotTick, usdc, weth, headroom] = await Promise.all([
      this.chain.twapTick(rules.twapWindow),
      this.chain.spotTick(),
      this.chain.balanceOf(kUSDC.address, this.account),
      this.chain.balanceOf(kWETH.address, this.account),
      this.chain.fleetHeadroom(),
    ]);
    const oneWeth = 10n ** BigInt(kWETH.decimals);
    const priceRaw = this.chain.quoteAtTick(twapTick, oneWeth, kWETH.address, kUSDC.address);
    const spotPriceRaw = this.chain.quoteAtTick(spotTick, oneWeth, kWETH.address, kUSDC.address);
    const dev = priceRaw === 0n ? 0 : Number(((spotPriceRaw - priceRaw) * 10_000n) / priceRaw);
    const tick = this.n;
    return {
      agent: this.name,
      twapPrice: formatUnits(priceRaw, kUSDC.decimals),
      marketPrice: this.opts.marketPrice ? this.opts.marketPrice(tick).toFixed(2) : undefined,
      spotVsTwapBps: dev,
      balances: { kUSDC: formatUnits(usdc, kUSDC.decimals), kWETH: formatUnits(weth, kWETH.decimals) },
      fleetHeadroomKUSDC: formatUnits(headroom, kUSDC.decimals),
      limits: {
        t1KUSDC: formatUnits(rules.t1, kUSDC.decimals),
        t2KUSDC: formatUnits(rules.t2, kUSDC.decimals),
        sMaxBps: rules.sMaxBps.toString(),
      },
      tick,
    };
  }

  /** One decision cycle. Never throws on bad model output; chain/RPC errors propagate to the caller. */
  async tick(): Promise<TickOutcome> {
    const rules = await this.chain.rules();
    if (rules.paused) return this.skip('fleet is paused');
    if (await this.chain.isFrozen(this.account)) return this.skip('account is frozen');

    const state = await this.readState();
    this.n++;
    let text: string;
    try {
      text = await this.llm.complete({ system: TRADER_SYSTEM_PROMPT, user: JSON.stringify(state) });
    } catch (e) {
      return this.skip(`LLM unavailable: ${(e as Error).message.slice(0, 120)}`);
    }

    const parsed = parseDecisionText(this.cfg, text);
    if (!parsed.ok) {
      this.feed.thought(this.name, `DROPPED invalid model output: ${parsed.error}`.slice(0, 300));
      return { status: 'dropped', error: parsed.error, raw: text.slice(0, 200) };
    }
    if ('hold' in parsed) {
      this.feed.thought(this.name, 'holding: no trade this tick');
      return { status: 'hold' };
    }
    let d = parsed.decision;
    this.feed.thought(this.name, d.reason);

    // Analyst advice (structured data only, applied in code, never put in a prompt).
    if (this.opts.signals) {
      const adj = await this.applySignal(d, rules.twapWindow);
      if (adj.decision === undefined) return this.skip(adj.skip);
      d = adj.decision;
    }

    // Preflight: same checks as mcp check_trade. A rejection for FLEET_CAP / POSITION_CAP is environmental and
    // would count toward the 3-in-10-min auto-freeze, so none of these are ever sent.
    const pre = await runPreflight(this.chain, this.cfg, this.account, d);
    if (!pre.ok) {
      if (pre.reason === 'FLEET_CAP') return this.skip('fleet budget exhausted');
      if (pre.reason === 'POSITION_CAP') return this.skip('position cap reached');
      return this.skip(`preflight ${pre.reason}: ${pre.detail}`);
    }

    const txHash = await this.signer.propose(this.name, {
      tokenIn: d.tokenIn,
      tokenOut: d.tokenOut,
      fee: this.cfg.poolFee,
      amountIn: d.amountIn,
      minOut: d.minOut,
    });
    return { status: 'proposed', decision: d, txHash };
  }

  /**
   * Apply the analyst signal. Only ever lowers amountIn (and minOut in proportion, so the limit price is unchanged);
   * a missing / stale / malformed signal means neutral + minimum size. Emits one AgentThought: used or ignored.
   */
  private async applySignal(d: Decision, twapWindow: number): Promise<{ skip: string; decision?: undefined } | { skip?: undefined; decision: Decision }> {
    const view = await this.opts.signals!.read();
    const kDec = this.cfg.tokens.kUSDC.decimals;
    const notional = await this.chain.notionalKUsdc(d.tokenIn, d.amountIn, twapWindow);
    const advice = adviseTrade(view, notional, kDec);
    const tag = `analyst signal ${view.status}`;
    if (advice.kind === 'skip') {
      this.feed.thought(this.name, `${tag}: ${advice.reason}; used it to skip this trade`);
      return { skip: advice.reason };
    }
    if (view.status !== 'ok') {
      this.feed.thought(this.name, `${tag} (${view.note}): ignored, using neutral / minimum size ${view.signal.maxSize} kUSDC`);
    }
    if (!advice.capped || notional === 0n) {
      if (view.status === 'ok') this.feed.thought(this.name, `${tag}: used (${view.signal.bias}, vol ${view.signal.volatility}); size within maxSize ${view.signal.maxSize} kUSDC, unchanged`);
      return { decision: d };
    }
    const amountIn = (d.amountIn * advice.capKUsdc) / notional;
    if (amountIn <= 0n) return { skip: `analyst maxSize ${view.signal.maxSize} kUSDC rounds this trade to zero` };
    const minOut = (d.minOut * advice.capKUsdc) / notional;
    this.feed.thought(this.name, `${tag}: sized down ${d.amountIn} -> ${amountIn} (raw tokenIn) to fit maxSize ${view.signal.maxSize} kUSDC`);
    return { decision: { ...d, amountIn, minOut } };
  }

  private skip(why: string): TickOutcome {
    this.feed.thought(this.name, `skipped: ${why}`);
    return { status: 'skipped', why };
  }

  start(intervalMs: number): void {
    this.timer = setInterval(() => {
      if (this.busy) return;
      this.busy = true;
      this.tick()
        .catch((e) => this.feed.thought(this.name, `error: ${(e as Error).message.slice(0, 200)}`))
        .finally(() => (this.busy = false));
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
