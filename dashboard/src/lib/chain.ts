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

export const RPC_URL = process.env.NEXT_PUBLIC_SEPOLIA_RPC || undefined; // undefined = viem's public default

export const publicClient = createPublicClient({
  chain: sepolia,
  transport: http(RPC_URL),
  batch: { multicall: true },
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

/** getContractEvents over a block range, split in halves if the RPC refuses a range. */
export async function getEventsChunked(address: Address, abi: Abi, from: bigint, to: bigint, chunk = 5000n): Promise<any[]> {
  if (from > to) return [];
  const out: any[] = [];
  for (let start = from; start <= to; start += chunk) {
    const end = start + chunk - 1n > to ? to : start + chunk - 1n;
    out.push(...(await getRange(address, abi, start, end)));
  }
  return out;
}

async function getRange(address: Address, abi: Abi, from: bigint, to: bigint): Promise<any[]> {
  try {
    return await publicClient.getContractEvents({ address, abi, fromBlock: from, toBlock: to });
  } catch (err) {
    if (to - from < 100n) throw err;
    const mid = from + (to - from) / 2n;
    return [...(await getRange(address, abi, from, mid)), ...(await getRange(address, abi, mid + 1n, to))];
  }
}

export const DEPLOY_FLOOR = BigInt(addresses.pool.deployBlock);
export const WINDOW_SECONDS_FALLBACK = 24 * 3600;
