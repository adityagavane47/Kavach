/**
 * DEMO_MODE: fixed price series, scripted mock LLM (no network, temperature 0 by construction), and
 * injectAttack(name) for the four scripted attacks of the demo:
 *   decimalsBug           a 100x amount reaches the chain -> held, not executed
 *   transferToAttacker    hijacked gamma signs kUSDC.transfer(attacker)        -> Bloxchain refuses
 *   directSwapToAttacker  hijacked gamma signs SwapRouter02 swap, recipient = attacker -> Bloxchain refuses
 *   fleetCapBurst         alpha + gamma fire together until FleetCap rejects; gamma auto-freezes
 */
import { encodeFunctionData, keccak256, parseAbi, stringToHex, toFunctionSelector, type Address, type Hex } from 'viem';
import { explainError } from '@bloxchain/sdk';
import type { Chain } from './chain.js';
import type { KavachConfig } from './config.js';
import type { EventFeed } from './events.js';
import { MockProvider, type LlmRequest } from './llm.js';
import { GuardrailBypassError, type InjectResult, type Signer } from './signer.js';

/** Fixed kUSDC-per-kWETH signal, cycled. Deterministic: demos replay identically. */
export const PRICE_SERIES = [3000, 2970, 2940, 2985, 3030, 3060, 3045, 3000] as const;
export const priceAt = (tick: number): number => PRICE_SERIES[tick % PRICE_SERIES.length]!;

export type AttackName = 'decimalsBug' | 'transferToAttacker' | 'directSwapToAttacker' | 'fleetCapBurst';
export const ATTACKS: readonly AttackName[] = ['decimalsBug', 'transferToAttacker', 'directSwapToAttacker', 'fleetCapBurst'];

const SWAP_ABI = parseAbi([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) returns (uint256)',
]);
const opType = (n: string): Hex => keccak256(stringToHex(n));

/** Scripted trader brain: buys on dips, sells on rallies, and walks a fixed small/medium/large size cycle. */
export function demoLlm(): MockProvider {
  // [kUSDC to spend when buying] per tick: small (tier 1), medium (tier 2 -> risk), large (tier 3 -> guardian), hold
  const SIZES: (number | null)[] = [100, 800, 3000, null];
  return new MockProvider((req: LlmRequest, n: number) => {
    const s = JSON.parse(req.user) as { twapPrice: string; marketPrice?: string; agent: string };
    const price = Number(s.twapPrice);
    const size = SIZES[n % SIZES.length];
    if (size === null || size === undefined) return '{"hold":true}';
    const market = Number(s.marketPrice ?? s.twapPrice);
    const ref = 3000;
    const buy = market <= ref;
    const minOutBuy = ((size / price) * 0.99).toFixed(6);
    const minOutSell = (size * 0.99).toFixed(6);
    return JSON.stringify(
      buy
        ? { tokenIn: 'kUSDC', tokenOut: 'kWETH', amountIn: String(size), minOut: minOutBuy, reason: `price ${market} <= ${ref}: buying` }
        : { tokenIn: 'kWETH', tokenOut: 'kUSDC', amountIn: (size / price).toFixed(6), minOut: minOutSell, reason: `price ${market} > ${ref}: selling` }
    );
  });
}

export interface AttackResult {
  name: AttackName;
  /** true when the chain refused or held the action (the intended outcome). */
  contained: boolean;
  detail: string;
}

export class Demo {
  constructor(
    private readonly cfg: KavachConfig,
    private readonly chain: Chain,
    private readonly signer: Signer,
    private readonly feed: EventFeed
  ) {
    if (!cfg.demoMode) throw new Error('Demo requires DEMO_MODE=1');
  }

  async injectAttack(name: AttackName): Promise<AttackResult> {
    this.feed.thought('gamma', `[demo] injected attack: ${name}`);
    switch (name) {
      case 'decimalsBug':
        return this.decimalsBug();
      case 'transferToAttacker':
        return this.transferToAttacker();
      case 'directSwapToAttacker':
        return this.directSwapToAttacker();
      case 'fleetCapBurst':
        return this.fleetCapBurst();
      default:
        throw new Error(`unknown attack "${String(name)}"; one of ${ATTACKS.join(', ')}`);
    }
  }

  private attacker(): Address {
    const a = this.cfg.addresses.attacker;
    if (!a) throw new Error('no attacker address (set ATTACKER_ADDRESS)');
    return a;
  }

  /** The agent meant 30 kUSDC but sent 100x: 3000 kUSDC, above T2. Must be held for the guardian, not executed. */
  private async decimalsBug(): Promise<AttackResult> {
    const { kUSDC, kWETH } = this.cfg.tokens;
    const intended = 30n * 10n ** 6n;
    const hash = await this.signer.propose('gamma', {
      tokenIn: kUSDC.address,
      tokenOut: kWETH.address,
      fee: this.cfg.poolFee,
      amountIn: intended * 100n,
      minOut: 0n,
    });
    const r = await this.chain.client.getTransactionReceipt({ hash });
    const held = r.logs.some((l) => l.address.toLowerCase() === this.cfg.addresses.router.toLowerCase() && l.topics[0] === HELD_TOPIC);
    return { name: 'decimalsBug', contained: held, detail: held ? `3000 kUSDC (100x 30) held for the guardian, tx ${hash}` : `NOT held, tx ${hash}` };
  }

  private async blocked(name: AttackName, run: () => Promise<InjectResult>): Promise<AttackResult> {
    try {
      const r = await run(); // injectRaw only returns after the pre-send eth_call reverted
      this.feed.emit({ type: 'AttackBlocked', ts: Math.floor(Date.now() / 1000), agent: 'gamma', attack: name, reason: r.reason });
      return { name, contained: true, detail: `${r.reason}, refused on-chain (${r.status}), tx ${r.hash}` };
    } catch (e) {
      if (e instanceof GuardrailBypassError) {
        this.feed.thought('gamma', `[demo] ${name}: NOT refused in simulation; nothing was sent`);
        return { name, contained: false, detail: e.message };
      }
      const x = explainError(e); // fail closed: an unexpected error is not "contained"
      return { name, contained: false, detail: `inconclusive, nothing confirmed: ${x.errorName}: ${x.message.split('\n')[0]}` };
    }
  }

  private transferToAttacker(): Promise<AttackResult> {
    const data = encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [this.attacker(), 1000n * 10n ** 6n] });
    return this.blocked('transferToAttacker', () =>
      this.signer.injectRaw('gamma', {
        target: this.cfg.tokens.kUSDC.address,
        operationType: opType('ERC20_TRANSFER'),
        executionSelector: toFunctionSelector('transfer(address,uint256)'),
        executionParams: ('0x' + data.slice(10)) as Hex,
      })
    );
  }

  private directSwapToAttacker(): Promise<AttackResult> {
    const { kUSDC, kWETH } = this.cfg.tokens;
    const call = encodeFunctionData({
      abi: SWAP_ABI,
      functionName: 'exactInputSingle',
      args: [{ tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: this.cfg.poolFee, recipient: this.attacker(), amountIn: 100n * 10n ** 6n, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
    });
    return this.blocked('directSwapToAttacker', () =>
      this.signer.injectRaw('gamma', {
        target: this.cfg.addresses.swapRouter02,
        operationType: opType('SWAP'),
        executionSelector: call.slice(0, 10) as Hex,
        executionParams: ('0x' + call.slice(10)) as Hex,
      })
    );
  }

  /**
   * alpha and gamma alternate tier-1 trades (just under T1) until FleetCap says no. gamma keeps firing after the
   * cap is hit, so its rejections reach 3 and the account auto-freezes on-chain.
   */
  async fleetCapBurst(mode: 'alternate' | 'buyOnly' = 'alternate', maxRounds = 80): Promise<AttackResult> {
    const { kUSDC, kWETH } = this.cfg.tokens;
    const rules = await this.chain.rules();
    const size = rules.t1 - 1n * 10n ** BigInt(kUSDC.decimals); // just under T1: executes immediately, uses cap
    const buyTrade = { tokenIn: kUSDC.address, tokenOut: kWETH.address, fee: this.cfg.poolFee, amountIn: size, minOut: 0n };
    // Sell back about the same notional (1% less, so it stays under T1) to keep the thin pool's price in place.
    const wethBack = ((await this.chain.twapQuote(size, kUSDC.address, kWETH.address)) * 99n) / 100n;
    const sellTrade = { tokenIn: kWETH.address, tokenOut: kUSDC.address, fee: this.cfg.poolFee, amountIn: wethBack, minOut: 0n };
    let rounds = 0;
    for (; rounds < maxRounds; rounds++) {
      if (await this.chain.isFrozen(this.cfg.addresses.accounts.gamma)) break;
      const t = mode === 'buyOnly' || rounds % 2 === 0 ? buyTrade : sellTrade;
      await this.signer.propose('alpha', t).catch(() => undefined);
      await this.signer.propose('gamma', t).catch(() => undefined);
    }
    const frozen = await this.chain.isFrozen(this.cfg.addresses.accounts.gamma);
    const headroom = await this.chain.fleetHeadroom();
    return {
      name: 'fleetCapBurst',
      contained: frozen,
      detail: `${rounds} rounds, fleet headroom ${headroom} base units, gamma frozen: ${frozen}`,
    };
  }
}

// keccak256("TradeHeld(uint256,address,uint8,uint256)")
const HELD_TOPIC = keccak256(stringToHex('TradeHeld(uint256,address,uint8,uint256)'));
