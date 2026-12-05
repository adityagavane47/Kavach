/** Read-side chain helpers: clients, ABIs from shared/abis, TWAP quotes, balances. No keys here. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createPublicClient,
  http,
  parseAbi,
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import { REPO_DIR, type KavachConfig } from './config.js';

const abi = (n: string) => JSON.parse(readFileSync(join(REPO_DIR, 'shared', 'abis', `${n}.json`), 'utf8')) as Abi;
export const ROUTER_ABI = abi('KavachRouter');
export const CONFIG_ABI = abi('Config');
export const FLEETCAP_ABI = abi('FleetCap');

export const ERC20_ABI = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
  'function symbol() view returns (string)',
]);
export const POOL_ABI = parseAbi([
  'function observe(uint32[] secondsAgos) view returns (int56[] tickCumulatives, uint160[] secondsPerLiquidityCumulativeX128s)',
  'function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)',
  'function token0() view returns (address)',
  'function liquidity() view returns (uint128)',
]);

export function makeClient(cfg: KavachConfig): PublicClient {
  return createPublicClient({ chain: cfg.chain, transport: http(cfg.rpcUrl) }) as PublicClient;
}

/** price of token1 per token0 in raw units = 1.0001^tick. Advisory only: the contract does its own check. */
function rawPriceFromTick(tick: number): number {
  return Math.pow(1.0001, tick);
}

export interface Rules {
  t1: bigint;
  t2: bigint;
  sMaxBps: bigint;
  twapWindow: number;
  holdPeriod: bigint;
  cFleet: bigint;
  paused: boolean;
}

export class Chain {
  constructor(
    readonly cfg: KavachConfig,
    readonly client: PublicClient = makeClient(cfg)
  ) {}

  private cfgRead<T>(functionName: string, args: unknown[] = []): Promise<T> {
    return this.client.readContract({
      address: this.cfg.addresses.config,
      abi: CONFIG_ABI,
      functionName,
      args,
    } as never) as Promise<T>;
  }

  async rules(): Promise<Rules> {
    const [t1, t2, sMaxBps, twapWindow, holdPeriod, cFleet, paused] = await Promise.all([
      this.cfgRead<bigint>('t1'),
      this.cfgRead<bigint>('t2'),
      this.cfgRead<bigint>('sMaxBps'),
      this.cfgRead<number>('twapWindow'),
      this.cfgRead<bigint>('holdPeriod'),
      this.cfgRead<bigint>('cFleet'),
      this.cfgRead<boolean>('paused'),
    ]);
    return { t1, t2, sMaxBps, twapWindow: Number(twapWindow), holdPeriod, cFleet, paused };
  }

  /** Config.poolFor: the allowlisted pool for (tokenIn, tokenOut, fee), or the zero address. */
  poolFor(tokenIn: Address, tokenOut: Address, fee: number): Promise<Address> {
    return this.cfgRead<Address>('poolFor', [tokenIn, tokenOut, fee]);
  }
  positionCap(token: Address): Promise<bigint> {
    return this.cfgRead<bigint>('positionCap', [token]);
  }
  isFrozen(account: Address): Promise<boolean> {
    return this.cfgRead<boolean>('frozen', [account]);
  }
  isTrader(account: Address): Promise<boolean> {
    return this.cfgRead<boolean>('isTrader', [account]);
  }
  async bound(): Promise<{ b: bigint; criticalChangePending: boolean }> {
    const [b, criticalChangePending] = (await this.cfgRead<[bigint, boolean]>('bound')) as [bigint, boolean];
    return { b, criticalChangePending };
  }

  fleetHeadroom(): Promise<bigint> {
    return this.client.readContract({
      address: this.cfg.addresses.fleetCap,
      abi: FLEETCAP_ABI,
      functionName: 'headroom',
    }) as Promise<bigint>;
  }

  balanceOf(token: Address, who: Address): Promise<bigint> {
    return this.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [who] });
  }

  allowance(token: Address, owner: Address, spender: Address): Promise<bigint> {
    return this.client.readContract({ address: token, abi: ERC20_ABI, functionName: 'allowance', args: [owner, spender] });
  }

  poolLiquidity(): Promise<bigint> {
    return this.client.readContract({ address: this.cfg.addresses.pool, abi: POOL_ABI, functionName: 'liquidity' }) as Promise<bigint>;
  }

  /** Cumulative ticks at each `secondsAgo` (oldest first). Throws if the pool has no observation that old. */
  async tickCumulatives(secondsAgos: number[]): Promise<bigint[]> {
    const [cum] = (await this.client.readContract({
      address: this.cfg.addresses.pool,
      abi: POOL_ABI,
      functionName: 'observe',
      args: [secondsAgos],
    })) as [bigint[], bigint[]];
    return cum;
  }

  async getOp(opId: bigint) {
    return (await this.client.readContract({
      address: this.cfg.addresses.router,
      abi: ROUTER_ABI,
      functionName: 'getOp',
      args: [opId],
    })) as {
      account: Address;
      tokenIn: Address;
      tokenOut: Address;
      fee: number;
      tier: number;
      status: number;
      deadline: bigint;
      amountIn: bigint;
      minOut: bigint;
    };
  }

  /** Mean tick over [window, 0] from pool.observe(), as the on-chain TwapOracle computes it. */
  async twapTick(window: number): Promise<number> {
    const [cum] = (await this.client.readContract({
      address: this.cfg.addresses.pool,
      abi: POOL_ABI,
      functionName: 'observe',
      args: [[window, 0]],
    })) as [bigint[], bigint[]];
    const delta = cum[1]! - cum[0]!;
    let tick = delta / BigInt(window);
    if (delta < 0n && delta % BigInt(window) !== 0n) tick -= 1n; // round toward -inf like Uniswap
    return Number(tick);
  }

  async spotTick(): Promise<number> {
    const s0 = (await this.client.readContract({
      address: this.cfg.addresses.pool,
      abi: POOL_ABI,
      functionName: 'slot0',
    })) as readonly [bigint, number, ...unknown[]];
    return Number(s0[1]);
  }

  /** Expected output of swapping amountIn at a given tick (no fee, no impact). Advisory. */
  quoteAtTick(tick: number, amountIn: bigint, tokenIn: Address, tokenOut: Address): bigint {
    const { kUSDC, kWETH } = this.cfg.tokens;
    const token0 = BigInt(kUSDC.address) < BigInt(kWETH.address) ? kUSDC.address : kWETH.address;
    const raw = rawPriceFromTick(tick); // token1 raw per token0 raw
    const zeroForOne = tokenIn.toLowerCase() === token0.toLowerCase();
    void tokenOut;
    const p = zeroForOne ? raw : 1 / raw;
    // keep 1e-12 relative precision through a scaled bigint multiply
    const scaled = BigInt(Math.round(p * 1e12));
    return (amountIn * scaled) / 10n ** 12n;
  }

  async twapQuote(amountIn: bigint, tokenIn: Address, tokenOut: Address): Promise<bigint> {
    const r = await this.rules();
    return this.quoteAtTick(await this.twapTick(r.twapWindow), amountIn, tokenIn, tokenOut);
  }

  /** kUSDC value of `amount` of `token` at the TWAP (kUSDC is the quote token). */
  async notionalKUsdc(token: Address, amount: bigint, window: number): Promise<bigint> {
    const { kUSDC, kWETH } = this.cfg.tokens;
    if (token.toLowerCase() === kUSDC.address.toLowerCase()) return amount;
    return this.quoteAtTick(await this.twapTick(window), amount, kWETH.address, kUSDC.address);
  }
}
