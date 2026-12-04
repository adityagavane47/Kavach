import {
  createPublicClient,
  formatUnits,
  http,
  hexToString,
  decodeAbiParameters,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { sepolia } from 'viem/chains';
import addresses from '@shared/addresses.json';
import routerAbiJson from '@shared/abis/KavachRouter.json';
import configAbiJson from '@shared/abis/Config.json';
import fleetCapAbiJson from '@shared/abis/FleetCap.json';

/**
 * Live Sepolia plumbing. Addresses and ABIs come from shared/ only (never hard-coded).
 * Reads use NEXT_PUBLIC_SEPOLIA_RPC. No keys here: writes are signed by the user's wallet.
 */
export const ROUTER = addresses.kavach.router as Address;
export const CONFIG = addresses.kavach.config as Address;
export const FLEET_CAP_ADDR = addresses.kavach.fleetCap as Address;
export const GUARDIAN = addresses.accounts.guardian as Address;

export const routerAbi = routerAbiJson as unknown as Abi;
export const configAbi = configAbiJson as unknown as Abi;
export const fleetCapAbi = fleetCapAbiJson as unknown as Abi;

export const ENS_ROOT = addresses.ens.name;
export const UNIVERSAL_RESOLVER = addresses.ens.universalResolver as Address;
export const ENS_RESOLVERS = addresses.ens.resolvers as Record<string, Address>;
export const ERC8004 = addresses.ens.erc8004;

export const RPC_URL = process.env.NEXT_PUBLIC_SEPOLIA_RPC || undefined; // undefined = viem's public default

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

export const isBeyondHeadError = (e: any) =>
  e?.name === 'InvalidParamsRpcError' ||
  e?.code === -32602 ||
  /beyond current head|block range extends|after current head/i.test(
    String(e?.details ?? e?.shortMessage ?? e?.message ?? e),
  );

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

/**
 * getContractEvents over [from, to] via the LOGS client. Halves the range on range errors and backs off
 * exponentially (with jitter) on 429s and timeouts.
 */
export async function getEventsRange(address: Address, abi: Abi, from: bigint, to: bigint): Promise<any[]> {
  if (from > to) return [];
  let delay = 500;
  for (let attempt = 0; ; attempt++) {
    try {
      return await logsClient.getContractEvents({ address, abi, fromBlock: from, toBlock: to });
    } catch (err) {
      if (isBeyondHeadError(err)) throw err;
      if (to > from && isRangeError(err)) {
        const mid = from + (to - from) / 2n;
        return [...(await getEventsRange(address, abi, from, mid)), ...(await getEventsRange(address, abi, mid + 1n, to))];
      }
      if (attempt >= 5 || !isRetryable(err)) throw err;
      await sleep(delay + Math.random() * 250);
      delay *= 2;
    }
  }
}

/**
 * Core deployment block: where the backfill starts. Not in shared/addresses.json (its pool.deployBlock is
 * the earlier token/pool deploy), so it is configurable.
 */
export const CORE_DEPLOY_BLOCK = BigInt(process.env.NEXT_PUBLIC_CORE_DEPLOY_BLOCK || 12267375);
