import {
  createPublicClient,
  decodeAbiParameters,
  decodeEventLog,
  formatUnits,
  hexToString,
  http,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import addresses from '@shared/addresses.json';
import routerAbiJson from '@shared/abis/KavachRouter.json';
import configAbiJson from '@shared/abis/Config.json';
import fleetCapAbiJson from '@shared/abis/FleetCap.json';
import { getQuoteAtTick } from '../../../mcp/src/readcore';

/**
 * Live Sepolia plumbing. Addresses and ABIs come from shared/ only (never hard-coded).
 * Reads use NEXT_PUBLIC_SEPOLIA_RPC. No keys here: writes are signed by the user's wallet.
 */
export const ROUTER = addresses.kavach.router as Address;
export const CONFIG = addresses.kavach.config as Address;
export const FLEET_CAP_ADDR = addresses.kavach.fleetCap as Address;
export const GUARDIAN = addresses.accounts.guardian as Address;
export const OWNER_EOA = (addresses.accounts.owner ?? addresses.roles?.owner) as Address;
export const ANALYST_SIGNER = addresses.accounts.signers.analyst as Address;
export const TRADER_ACCOUNTS = [
  addresses.accounts.alpha as Address,
  addresses.accounts.gamma as Address,
  addresses.accounts.delta as Address,
] as const;
export const KUSDC_ADDR = addresses.tokens.kUSDC.address as Address;
export const KWETH_ADDR = addresses.tokens.kWETH.address as Address;
export const POOL_ADDR = addresses.pool.address as Address;
export const POOL_FEE = addresses.pool.fee as number;

export const routerAbi = routerAbiJson as unknown as Abi;
export const configAbi = configAbiJson as unknown as Abi;
export const fleetCapAbi = fleetCapAbiJson as unknown as Abi;

export async function readOnChainGuardian(): Promise<Address> {
  return (await publicClient.readContract({
    address: CONFIG,
    abi: configAbi,
    functionName: 'guardian',
  })) as Address;
}

const ERC20_BAL_ABI = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

const POOL_OBSERVE_ABI = [
  {
    type: 'function',
    name: 'observe',
    stateMutability: 'view',
    inputs: [{ name: 'secondsAgos', type: 'uint32[]' }],
    outputs: [
      { name: 'tickCumulatives', type: 'int56[]' },
      { name: 'secondsPerLiquidityCumulativeX128s', type: 'uint160[]' },
    ],
  },
] as const;

/**
 * Sum over trader accounts (alpha, gamma, delta) of kUSDC balance + kWETH balance valued at the router's TWAP price.
 * Returns total value in kUSDC base units (6 decimals).
 */
export async function readMarketExposure(twapWindowSec: number, poolAddr?: Address): Promise<bigint> {
  const pool =
    poolAddr && poolAddr !== '0x0000000000000000000000000000000000000000'
      ? poolAddr
      : POOL_ADDR;
  const balCalls = TRADER_ACCOUNTS.flatMap((acct) => [
    publicClient.readContract({ address: KUSDC_ADDR, abi: ERC20_BAL_ABI, functionName: 'balanceOf', args: [acct] }),
    publicClient.readContract({ address: KWETH_ADDR, abi: ERC20_BAL_ABI, functionName: 'balanceOf', args: [acct] }),
  ]);
  const [bals, obs] = await Promise.all([
    Promise.all(balCalls),
    publicClient.readContract({
      address: pool,
      abi: POOL_OBSERVE_ABI,
      functionName: 'observe',
      args: [[twapWindowSec, 0]],
    }),
  ]);
  let totalUsdc = 0n;
  let totalWeth = 0n;
  for (let i = 0; i < TRADER_ACCOUNTS.length; i++) {
    totalUsdc += bals[i * 2] ?? 0n;
    totalWeth += bals[i * 2 + 1] ?? 0n;
  }
  if (totalWeth === 0n) return totalUsdc;

  const tickCumulatives = obs[0];
  const delta = tickCumulatives[1]! - tickCumulatives[0]!;
  const w = BigInt(twapWindowSec);
  let meanTick = delta / w;
  if (delta < 0n && delta % w !== 0n) meanTick -= 1n;
  const wethValue = getQuoteAtTick(Number(meanTick), totalWeth, KWETH_ADDR, KUSDC_ADDR);
  return totalUsdc + wethValue;
}

export interface ExplorerLiveState {
  cFleetKusdc: number;
  sMaxPct: number;
  feePct: number;
  windowHours: number;
  reactHours: number;
  exposureKusdc: number;
}

let explorerCache: { at: number; p: Promise<ExplorerLiveState> } | null = null;

/** Reads live C_fleet, s_max, fee, window, delay, and trader market exposure (cached 10s unless force=true). */
export function readLiveExplorerState(force = false): Promise<ExplorerLiveState> {
  if (!force && explorerCache && Date.now() - explorerCache.at < 10_000) {
    return explorerCache.p;
  }
  const p = (async (): Promise<ExplorerLiveState> => {
    const [cFleet, sMaxBps, windowSec, delaySec, twapWindow, poolAddr] = (await Promise.all([
      publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'cFleet' }),
      publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'sMaxBps' }),
      publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'FLEET_WINDOW' }),
      publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'DELAY' }),
      publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'twapWindow' }),
      publicClient.readContract({
        address: CONFIG,
        abi: configAbi,
        functionName: 'poolFor',
        args: [KWETH_ADDR, KUSDC_ADDR, POOL_FEE],
      }),
    ])) as [bigint, bigint, bigint, bigint, bigint | number, Address];

    const exposureRaw = await readMarketExposure(Number(twapWindow), poolAddr);
    const feePct = poolAddr && poolAddr !== '0x0000000000000000000000000000000000000000' ? POOL_FEE / 10_000 : 0.3;

    return {
      cFleetKusdc: Number(formatUnits(cFleet, QUOTE.decimals)),
      sMaxPct: Number(sMaxBps) / 100,
      feePct,
      windowHours: Math.max(1, Number(windowSec) / 3600),
      reactHours: Math.min(168, Math.max(1, Math.round(Number(delaySec) / 3600))),
      exposureKusdc: Number(formatUnits(exposureRaw, QUOTE.decimals)),
    };
  })().catch((err) => {
    explorerCache = null;
    throw err;
  });

  explorerCache = { at: Date.now(), p };
  return p;
}

export const ENS_ROOT = addresses.ens.name;
export const UNIVERSAL_RESOLVER = addresses.ens.universalResolver as Address;
export const ENS_RESOLVERS = addresses.ens.resolvers as Record<string, Address>;
export const ERC8004 = addresses.ens.erc8004;

// Browser: NEXT_PUBLIC_SEPOLIA_RPC (domain-allowlisted Alchemy key; undefined = viem's public default).
// Server (api/mcp, sandbox, SSR): requests carry no Origin, so a domain-allowlisted key is rejected. Use SEPOLIA_RPC_SERVER.
export const RPC_URL =
  typeof window === 'undefined'
    ? process.env.SEPOLIA_RPC_SERVER || 'https://ethereum-sepolia-rpc.publicnode.com'
    : process.env.NEXT_PUBLIC_SEPOLIA_RPC || undefined;

const sepoliaWithEnsV2 = {
  ...sepolia,
  contracts: {
    ...sepolia.contracts,
    ensUniversalResolver: { address: UNIVERSAL_RESOLVER },
  },
} as const;

/** Reads: eth_call, getBlock, multicall, readContract, ENS Universal Resolver. */
export const publicClient = createPublicClient({
  chain: sepoliaWithEnsV2,
  transport: http(RPC_URL),
  batch: { multicall: true },
});

/** ALL eth_getLogs go through this client (never the Alchemy read RPC, whose free tier caps ranges at 10 blocks). */
export const LOGS_RPC_URL = process.env.NEXT_PUBLIC_LOGS_RPC || 'https://ethereum-sepolia-rpc.publicnode.com';
export const logsClient = createPublicClient({
  chain: sepolia,
  transport: http(LOGS_RPC_URL, { retryCount: 0, timeout: 15_000 }), // retries/backoff are handled below
});

// ---------------------------------------------------------------- names and tokens

const NAMES = ['alpha', 'gamma', 'delta', 'risk', 'treasury'] as const;
export type KnownName = (typeof NAMES)[number];

const accountMap = addresses.accounts as unknown as Record<string, string>;
const BY_ADDRESS = new Map<string, KnownName>(
  NAMES.map((n) => [accountMap[n].toLowerCase(), n] as [string, KnownName]),
);

export const nameOf = (a: string): KnownName | undefined => BY_ADDRESS.get(a.toLowerCase());
export const accountOf = (n: KnownName) => accountMap[n] as Address;
export const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const etherscanAddr = (a: string) => `https://sepolia.etherscan.io/address/${a}`;

const TOKENS = Object.entries(addresses.tokens).map(([symbol, t]) => ({
  symbol,
  address: t.address.toLowerCase(),
  decimals: t.decimals,
}));
export const QUOTE = addresses.tokens.kUSDC;

export const symbolOf = (a: string) => TOKENS.find((t) => t.address === a.toLowerCase())?.symbol ?? shortAddr(a);
export const decimalsOf = (a: string) => TOKENS.find((t) => t.address === a.toLowerCase())?.decimals ?? 18;

/** Human amount, trimmed to at most `max` decimals, no trailing zeros. */
export function fmtUnits(v: bigint, decimals: number, max = 4): string {
  const s = formatUnits(v, decimals);
  const [i, f = ''] = s.split('.');
  const frac = f.slice(0, max).replace(/0+$/, '');
  return `${Number(i).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}
export const fmtToken = (v: bigint, token: string, max = 4) => fmtUnits(v, decimalsOf(token), max);
export const fmtQuote = (v: bigint, max = 2) => fmtUnits(v, QUOTE.decimals, max);

export const bytes32Text = (b: Hex): string => {
  try {
    return hexToString(b, { size: 32 }).replace(/\0+$/g, '') || b;
  } catch {
    return b;
  }
};

// ---------------------------------------------------------------- Op

export const OP_STATUS = ['None', 'Held', 'Executed', 'Cancelled', 'Expired'] as const;

export interface Op {
  account: Address;
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  tier: number;
  status: number;
  deadline: number;
  amountIn: bigint;
  minOut: bigint;
}

export async function getOp(opId: bigint): Promise<Op> {
  const r = (await publicClient.readContract({
    address: ROUTER,
    abi: routerAbi,
    functionName: 'getOp',
    args: [opId],
  })) as unknown as {
    account: Address; tokenIn: Address; tokenOut: Address; fee: number; tier: number; status: number;
    deadline: bigint | number; amountIn: bigint; minOut: bigint;
  };
  return {
    account: r.account, tokenIn: r.tokenIn, tokenOut: r.tokenOut, fee: Number(r.fee), tier: Number(r.tier),
    status: Number(r.status), deadline: Number(r.deadline), amountIn: r.amountIn, minOut: r.minOut,
  };
}

// ---------------------------------------------------------------- rule-change values

const dec = (types: string[], data: Hex) =>
  decodeAbiParameters(types.map((type) => ({ type })), data) as readonly unknown[];

/** Decode a Config rule-change payload into text. Falls back to raw hex. */
export function decodeRule(key: string, data: Hex): string {
  if (key === 'UNPAUSE') {
    if (!data || data === '0x') return 'unpause fleet';
    try {
      return (dec(['bool'], data)[0] as boolean) ? 'paused' : 'active';
    } catch {
      return 'unpause fleet';
    }
  }
  if (!data || data === '0x') return 'unset';
  try {
    switch (key) {
      case 'C_FLEET': return `${fmtQuote(dec(['uint256'], data)[0] as bigint)} ${'kUSDC'}`;
      case 'THRESHOLDS': {
        const [a, b] = dec(['uint256', 'uint256'], data) as bigint[];
        return `T1 ${fmtQuote(a)}, T2 ${fmtQuote(b)} kUSDC`;
      }
      case 'S_MAX_BPS': return `${Number(dec(['uint256'], data)[0]) / 100}%`;
      case 'TWAP_WINDOW': return `${dec(['uint32'], data)[0]}s`;
      case 'HOLD_PERIOD': return `${dec(['uint256'], data)[0]}s`;
      case 'POSITION_CAP': {
        const [t, c] = dec(['address', 'uint256'], data) as [Address, bigint];
        return `${symbolOf(t)} ${fmtToken(c, t)}`;
      }
      case 'PAIR': {
        const [a, b, f, ok] = dec(['address', 'address', 'uint24', 'bool'], data) as [Address, Address, number, boolean];
        return `${symbolOf(a)}/${symbolOf(b)} at ${Number(f) / 10000}% ${ok ? 'allowed' : 'blocked'}`;
      }
      case 'TRADER': {
        const [a, ok] = dec(['address', 'bool'], data) as [Address, boolean];
        return `${nameOf(a) ?? shortAddr(a)} ${ok ? 'trader on' : 'trader off'}`;
      }
      case 'ROUTER': case 'TREASURY': case 'GUARDIAN': case 'RISK': case 'OWNER': {
        const a = dec(['address'], data)[0] as Address;
        return nameOf(a) ?? shortAddr(a);
      }
      case 'UNFREEZE': {
        const a = dec(['address'], data)[0] as Address;
        return `unfreeze ${nameOf(a) ?? shortAddr(a)}`;
      }
      case 'UNPAUSE': return 'unpause fleet';
    }
  } catch {
    /* fall through */
  }
  return data;
}

// ---------------------------------------------------------------- bounded log reads

export const LOG_CHUNK = 2000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function isBeyondHeadError(e: any): boolean {
  const walked = typeof e?.walk === 'function'
    ? e.walk((x: any) => x?.name === 'InvalidParamsRpcError' || x?.code === -32602)
    : null;
  if (walked) return true;
  if (e?.name === 'InvalidParamsRpcError' || e?.code === -32602 || e?.cause?.code === -32602) return true;
  const msg = [e?.details, e?.shortMessage, e?.message, e?.cause?.details, e?.cause?.message]
    .filter(Boolean)
    .join(' ');
  return /beyond current head|block range extends|after current head/i.test(msg);
}

const isRangeError = (e: any) =>
  !isBeyondHeadError(e) &&
  /range|limit|exceed|too many|too large|10 block|response size|query returned more/i.test(
    String(e?.details ?? e?.shortMessage ?? e?.message ?? e),
  );
const isRetryable = (e: any) =>
  !isBeyondHeadError(e) &&
  (/429|rate|timeout|timed out|fetch failed|network|503|502|504|HTTP request failed/i.test(
    String(e?.details ?? e?.shortMessage ?? e?.message ?? e),
  ) ||
    e?.status === 429);

export interface LogSource {
  address: Address;
  abi: Abi;
}

export interface DecodedLog {
  address: Address;
  blockNumber: bigint;
  logIndex: number;
  transactionHash: Hex;
  eventName: string;
  args: Record<string, any>;
}

/**
 * Combined eth_getLogs over [from, to] for an address array via `logsClient` (NEXT_PUBLIC_LOGS_RPC).
 * Halves on range errors, backs off exponentially on 429/timeouts, and rethrows beyond-head errors immediately.
 */
async function getLogsCombined(addresses: Address[], from: bigint, to: bigint): Promise<any[]> {
  if (from > to || addresses.length === 0) return [];
  let delay = 500;
  for (let attempt = 0; ; attempt++) {
    try {
      return await logsClient.getLogs({ address: addresses, fromBlock: from, toBlock: to });
    } catch (err) {
      if (isBeyondHeadError(err)) throw err;
      if (to > from && isRangeError(err)) {
        const mid = from + (to - from) / 2n;
        return [...(await getLogsCombined(addresses, from, mid)), ...(await getLogsCombined(addresses, mid + 1n, to))];
      }
      if (attempt >= 5 || !isRetryable(err)) throw err;
      await sleep(delay + Math.random() * 250);
      delay *= 2;
    }
  }
}

function decodeLogsForSources(rawLogs: any[], sources: readonly LogSource[]): DecodedLog[] {
  const abiByAddr = new Map<string, Abi>(sources.map((s) => [s.address.toLowerCase(), s.abi]));
  const out: DecodedLog[] = [];
  for (const log of rawLogs) {
    if (log.removed || log.blockNumber == null || !log.transactionHash) continue;
    const abi = abiByAddr.get(String(log.address).toLowerCase());
    if (!abi || !log.topics?.length) continue;
    try {
      const dec = decodeEventLog({ abi, data: log.data, topics: log.topics, strict: false }) as {
        eventName: string;
        args?: Record<string, any>;
      };
      out.push({
        address: log.address,
        blockNumber: BigInt(log.blockNumber),
        logIndex: Number(log.logIndex ?? 0),
        transactionHash: log.transactionHash,
        eventName: dec.eventName,
        args: dec.args ?? {},
      });
    } catch {
      /* ignore logs not present in the contract ABI */
    }
  }
  return out;
}

/**
 * Core deployment block: where the backfill starts. Not in shared/addresses.json (its pool.deployBlock is
 * the earlier token/pool deploy), so it is configurable.
 */
export const CORE_DEPLOY_BLOCK = BigInt(process.env.NEXT_PUBLIC_CORE_DEPLOY_BLOCK || 12267375);

/**
 * Single shared eth_getLogs poller for ALL contracts (router, Config, FleetCap, etc.).
 * - Gets head from `logsClient`, clamps `toBlock = head - 2n`, skips if `fromBlock > toBlock`
 * - Queries all target addresses in ONE combined `getLogs` call per chunk
 * - Treats beyond-head / InvalidParamsRpcError as a soft retry (no cursor advance, console.warn only)
 */
export async function pollContractLogs(opts: {
  sources: readonly LogSource[];
  cursor: { current: bigint | null };
  startBlock?: bigint;
  shouldStop?: () => boolean;
  onChunk: (logs: DecodedLog[]) => Promise<void> | void;
}): Promise<'ok' | 'soft_retry'> {
  const { sources, cursor, startBlock = CORE_DEPLOY_BLOCK, shouldStop, onChunk } = opts;
  const head = await logsClient.getBlockNumber();
  const safeHead = head > 2n ? head - 2n : 0n;
  let from = cursor.current == null ? startBlock : cursor.current + 1n;
  if (from > safeHead) return 'ok';

  const addresses = sources.map((s) => s.address);
  while (from <= safeHead && !shouldStop?.()) {
    const to = from + LOG_CHUNK - 1n > safeHead ? safeHead : from + LOG_CHUNK - 1n;
    let rawLogs: any[];
    try {
      rawLogs = await getLogsCombined(addresses, from, to);
    } catch (err) {
      if (isBeyondHeadError(err)) {
        console.warn('[kavach] eth_getLogs beyond current head, retrying next poll', {
          from: String(from),
          to: String(to),
        });
        return 'soft_retry';
      }
      throw err;
    }
    const decoded = decodeLogsForSources(rawLogs, sources).sort(
      (x, y) => Number(x.blockNumber - y.blockNumber) || x.logIndex - y.logIndex,
    );
    await onChunk(decoded);
    cursor.current = to;
    from = to + 1n;
  }
  return 'ok';
}
