/**
 * Kavach read core: tool definitions, pure math, and the read-only tool implementations.
 *
 * ZERO imports on purpose. Everything chain-facing (RPC clients, ABIs, addresses, event decoding, ENS normalize) is
 * injected through `CoreDeps`, so this exact file runs unchanged under the stdio server (mcp/) and inside the
 * dashboard's Next.js route (dashboard/src/app/api/mcp/route.ts) without that app having to resolve mcp/'s packages.
 *
 * Nothing here can sign or send a transaction: every dependency is a read method.
 */

// ------------------------------------------------------------------------------------------ types

export type Hex = `0x${string}`;

/** The subset of a viem PublicClient this file uses (structural, so no viem import is needed). */
export interface ReadClient {
  readContract(a: { address: string; abi: unknown; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
  getBlock(a?: { blockNumber?: bigint }): Promise<{ number: bigint; timestamp: bigint }>;
  getBlockNumber(): Promise<bigint>;
  getEnsText(a: { name: string; key: string; universalResolverAddress?: Hex }): Promise<string | null>;
  getEnsAddress(a: { name: string; universalResolverAddress?: Hex }): Promise<string | null>;
  getLogs(a: { address: string; fromBlock: bigint; toBlock: bigint }): Promise<RawLog[]>;
}

export interface RawLog {
  address: string;
  data: Hex;
  topics: readonly Hex[];
  blockNumber: bigint | null;
  transactionHash: Hex | null;
  logIndex: number | null;
}

/** The parts of shared/addresses.json this file reads. */
export interface SharedAddresses {
  chainId: number;
  tokens: { kUSDC: { address: string; decimals: number }; kWETH: { address: string; decimals: number } };
  pool: { address: string; fee: number };
  ens: {
    name: string;
    universalResolver: string;
    resolvers: Record<string, string>;
    erc8004: { registry: string; interopAddress: string; agentIds: Record<string, string>; recordKeys: { registration: string } };
  };
  kavach: { config: string; fleetCap: string; router: string };
  accounts: {
    treasury: string;
    alpha: string;
    gamma: string;
    delta: string;
    guardian: string;
    risk: string;
    owner: string;
    relayer: string;
  } & Record<string, unknown>;
}

export interface CoreDeps {
  client: ReadClient;
  /** eth_getLogs goes through its own client (free RPC tiers cap log ranges). */
  logsClient: ReadClient;
  addresses: SharedAddresses;
  abis: { router: unknown; config: unknown; fleetCap: unknown };
  decodeEventLog(a: { abi: unknown; data: Hex; topics: readonly Hex[] }): { eventName?: string; args?: unknown };
  normalize(name: string): string;
  /**
   * OPTIONAL: EIP-191 signer recovery (viem recoverMessageAddress). When absent (e.g. a host that has not wired it),
   * get_fleet reports consent as "unverifiable" instead of trusting the record.
   */
  recoverMessageAddress?(a: { message: string; signature: Hex }): Promise<string>;
  /** First block worth scanning for activity (the core deployment). */
  coreDeployBlock: bigint;
}

// ------------------------------------------------------------------------------------------ tool definitions

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** All tools in this file are read-only; propose_trade lives in stdio.ts and is never listed here. */
  annotations: { readOnlyHint: true; openWorldHint: true };
}

const RO = { readOnlyHint: true, openWorldHint: true } as const;
const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false };

export const READ_TOOLS: ToolDef[] = [
  {
    name: 'get_bound',
    description:
      'The Kavach loss bound: the maximum the whole agent fleet can lose in the next 24h, even if every agent key and the admin key are stolen. Reads Config.bound() live and returns the formula, its inputs, the assumptions it depends on, and the block it was read at.',
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: 'get_limits',
    description:
      'Current on-chain rules: approval tiers T1/T2, max slippage s_max, TWAP window, hold period, fleet cap, per-token position caps, pause state, and FleetCap spent/remaining in the current sliding window.',
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: 'get_fleet',
    description:
      'The agents in the fleet: ENS name, kavach.status / kavach.role / kavach.model records (via the ENS Universal Resolver), resolved address, ERC-8004 id and ENSIP-25 registration flag, plus on-chain trader/frozen state of the governed account. Also each agent\'s operated accounts (kavach.accounts), its signed-consent check (signatures RECOVERED LIVE and compared with addresses.json and, for trader accounts, the on-chain owner and KAVACH_TRADER role; never trusted from the record) and its payment preference (kavach.paymentPreference).',
    inputSchema: NO_ARGS,
    annotations: RO,
  },
  {
    name: 'get_activity',
    description:
      'Most recent KavachRouter and Config events (trades executed/held/rejected/approved, freezes, pauses, rule changes), decoded, newest first.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50, default: 10, description: 'How many events to return (1-50).' } },
      additionalProperties: false,
    },
    annotations: RO,
  },
  {
    name: 'check_trade',
    description:
      'Simulate-only preview of a trade through the same checks the router runs: approval tier, TWAP-derived minOut floor, fleet-cap and position-cap headroom, and the exact reason it would be rejected, if any. Sends nothing and needs no key. tokenOut is always the other token of the one pool; there is no recipient.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: { type: 'string', enum: ['alpha', 'gamma', 'delta'], description: 'Which trader seat proposes the trade.' },
        tokenIn: { type: 'string', description: 'kUSDC, kWETH, or the token address.' },
        amountIn: { type: 'string', description: 'Human decimal amount of tokenIn, e.g. "250" or "0.5".' },
      },
      required: ['agent', 'tokenIn', 'amountIn'],
      additionalProperties: false,
    },
    annotations: RO,
  },
];

// ------------------------------------------------------------------------------------------ pure helpers

const BPS = 10_000n;
const Q96 = 1n << 96n;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT128 = (1n << 128n) - 1n;
export const MAX_TICK = 887272;

/** Uniswap v3 TickMath.getSqrtRatioAtTick (Q64.96), ported from v3-core. */
export function getSqrtRatioAtTick(tick: number): bigint {
  if (!Number.isInteger(tick) || Math.abs(tick) > MAX_TICK) throw new Error(`tick out of range: ${tick}`);
  const abs = BigInt(Math.abs(tick));
  let ratio = abs & 1n ? 0xfffcb933bd6fad37aa2d162d1a594001n : 0x100000000000000000000000000000000n;
  const steps: [bigint, bigint][] = [
    [0x2n, 0xfff97272373d413259a46990580e213an],
    [0x4n, 0xfff2e50f5f656932ef12357cf3c7fdccn],
    [0x8n, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
    [0x10n, 0xffcb9843d60f6159c9db58835c926644n],
    [0x20n, 0xff973b41fa98c081472e6896dfb254c0n],
    [0x40n, 0xff2ea16466c96a3843ec78b326b52861n],
    [0x80n, 0xfe5dee046a99a2a811c461f1969c3053n],
    [0x100n, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
    [0x200n, 0xf987a7253ac413176f2b074cf7815e54n],
    [0x400n, 0xf3392b0822b70005940c7a398e4b70f3n],
    [0x800n, 0xe7159475a2c29b7443b29c7fa6e889d9n],
    [0x1000n, 0xd097f3bdfd2022b8845ad8f792aa5825n],
    [0x2000n, 0xa9f746462d870fdf8a65dc1f90e061e5n],
    [0x4000n, 0x70d869a156d2a1b890bb3df62baf32f7n],
    [0x8000n, 0x31be135f97d08fd981231505542fcfa6n],
    [0x10000n, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
    [0x20000n, 0x5d6af8dedb81196699c329225ee604n],
    [0x40000n, 0x2216e584f5fa1ea926041bedfe98n],
    [0x80000n, 0x48a170391f7dc42444e8fa2n],
  ];
  for (const [bit, mul] of steps) if (abs & bit) ratio = (ratio * mul) >> 128n;
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n);
}

/** Uniswap OracleLibrary.getQuoteAtTick: value of baseAmount of baseToken in quoteToken at `tick` (floor). */
export function getQuoteAtTick(tick: number, baseAmount: bigint, baseToken: string, quoteToken: string): bigint {
  const sqrt = getSqrtRatioAtTick(tick);
  const baseIsToken0 = BigInt(baseToken) < BigInt(quoteToken);
  if (sqrt <= MAX_UINT128) {
    const r192 = sqrt * sqrt;
    return baseIsToken0 ? (r192 * baseAmount) >> 192n : ((1n << 192n) * baseAmount) / r192;
  }
  const r128 = (sqrt * sqrt) >> 64n;
  return baseIsToken0 ? (r128 * baseAmount) >> 128n : ((1n << 128n) * baseAmount) / r128;
}

/** KavachChecks.tierOf: < t1 now, t1..t2 inclusive risk, > t2 guardian. */
export function tierOf(notional: bigint, t1: bigint, t2: bigint): 1 | 2 | 3 {
  if (notional < t1) return 1;
  if (notional <= t2) return 2;
  return 3;
}

/** KavachChecks.effectiveMinOut floor: ceil(twapOut * (1 - sMax)). */
export function minOutFloor(twapOut: bigint, sMaxBps: bigint): bigint {
  const num = twapOut * (BPS - sMaxBps);
  return (num + BPS - 1n) / BPS;
}

/** KavachChecks.lossBound: C_fleet * ceil(T / W) * (s_max + f_pool), rounded up. */
export function lossBound(cFleet: bigint, horizonSec: bigint, windowSec: bigint, sMaxBps: bigint, feePips: bigint): bigint {
  const windows = (horizonSec + windowSec - 1n) / windowSec;
  const ratePips = sMaxBps * 100n + feePips;
  const num = cFleet * windows * ratePips;
  return (num + 999_999n) / 1_000_000n;
}

export function formatUnits(v: bigint, decimals: number): string {
  const neg = v < 0n;
  const s = (neg ? -v : v).toString().padStart(decimals + 1, '0');
  const i = s.slice(0, s.length - decimals);
  const f = s.slice(s.length - decimals).replace(/0+$/, '');
  return `${neg ? '-' : ''}${i}${f ? '.' + f : ''}`;
}

export function parseDecimal(s: string, decimals: number): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) throw new Error(`amountIn must be a plain decimal number, got "${s}"`);
  const [i = '0', f = ''] = t.split('.');
  if (f.length > decimals) throw new Error(`amountIn has more than ${decimals} decimal places`);
  return BigInt(i) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, '0') || '0');
}

const amt = (v: bigint, decimals: number) => ({ raw: v.toString(), human: formatUnits(v, decimals) });
const iso = (sec: bigint | number) => new Date(Number(sec) * 1000).toISOString();

function bytes32Text(h: string): string {
  let s = '';
  for (let i = 2; i < h.length; i += 2) {
    const c = parseInt(h.slice(i, i + 2), 16);
    if (c === 0) continue;
    s += c >= 32 && c < 127 ? String.fromCharCode(c) : '?';
  }
  return s || h;
}

const word = (data: string, i: number): bigint => BigInt('0x' + (data.slice(2 + i * 64, 2 + (i + 1) * 64) || '0'));
const wordAddr = (data: string, i: number): string => '0x' + data.slice(2 + i * 64 + 24, 2 + (i + 1) * 64);

// ------------------------------------------------------------------------------------------ small ABIs

const ERC20_ABI = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
  { type: 'function', name: 'allowance', stateMutability: 'view', inputs: [{ name: '', type: 'address' }, { name: '', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
];
const POOL_ABI = [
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
];

// ------------------------------------------------------------------------------------------ narrative constants

export const ASSUMPTIONS = [
  'Owner and guardian are not compromised together, and the guardian can pause the fleet within the time-lock T.',
  'Rule changes (caps, allowlists, router address, roles) happen only through the time-locked path, never through a meta-transaction or broadcaster.',
  'No agent path can reach delegatecall or an upgrade.',
  'The TWAP cannot move more than s_max within one observation window. This is a known weakness on a thin test pool.',
  'Kavach contracts are correct. They are unaudited hackathon code.',
];

export const NOT_COVERED = [
  'Market price moves. Each token has a separate position cap, but those losses are not part of B.',
  'Bugs in Kavach contracts. The code is unaudited.',
  'An owner and guardian compromised together, or a guardian who is not watching during the time-lock.',
];

// ------------------------------------------------------------------------------------------ the tools

export type ToolResult = Record<string, unknown>;
export const TRADERS = ['alpha', 'gamma', 'delta'] as const;
export type Trader = (typeof TRADERS)[number];

export class ToolInputError extends Error {}

export function createReadTools(deps: CoreDeps) {
  const { client, addresses: A } = deps;
  const CONFIG = A.kavach.config;
  const ROUTER = A.kavach.router;
  const FLEETCAP = A.kavach.fleetCap;
  const cfgRead = <T>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: CONFIG, abi: deps.abis.config, functionName, args }) as Promise<T>;
  const routerRead = <T>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: ROUTER, abi: deps.abis.router, functionName, args }) as Promise<T>;
  const capRead = <T>(functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: FLEETCAP, abi: deps.abis.fleetCap, functionName, args }) as Promise<T>;
  const erc20 = <T>(token: string, functionName: string, args: readonly unknown[]) =>
    client.readContract({ address: token, abi: ERC20_ABI, functionName, args }) as Promise<T>;

  const Q = A.tokens.kUSDC;
  const W = A.tokens.kWETH;
  const symbolOf = (a: string) =>
    a.toLowerCase() === Q.address.toLowerCase() ? 'kUSDC' : a.toLowerCase() === W.address.toLowerCase() ? 'kWETH' : a;
  const decimalsOf = (a: string) => (a.toLowerCase() === W.address.toLowerCase() ? W.decimals : Q.decimals);

  const known: Record<string, string> = {};
  for (const [k, v] of Object.entries(A.accounts)) if (typeof v === 'string') known[v.toLowerCase()] = k;
  known[A.kavach.router.toLowerCase()] = 'router';
  known[A.kavach.config.toLowerCase()] = 'config';
  const nameOf = (a: string) => known[a.toLowerCase()];

  const head = async () => {
    const b = await client.getBlock();
    return { number: b.number.toString(), timestamp: Number(b.timestamp), iso: iso(b.timestamp) };
  };

  // ---- get_bound
  async function getBound(): Promise<ToolResult> {
    const [bnd, paused, cFleet, window, delay, sMax, pending, block] = await Promise.all([
      cfgRead<readonly [bigint, boolean]>('bound'),
      cfgRead<boolean>('paused'),
      cfgRead<bigint>('cFleet'),
      cfgRead<bigint>('FLEET_WINDOW'),
      cfgRead<bigint>('DELAY'),
      cfgRead<bigint>('sMaxBps'),
      cfgRead<readonly bigint[]>('pendingChanges'),
      head(),
    ]);
    const [b, critical] = bnd;
    const hours = Number(delay) / 3600;
    const fromFormula = lossBound(cFleet, delay, window, sMax, BigInt(A.pool.fee));
    const human = formatUnits(b, Q.decimals);
    return {
      statement: `Max fleet loss in the next ${hours}h: ${human} kUSDC — even if every agent key and the admin key are stolen.`,
      bound: { token: 'kUSDC', ...amt(b, Q.decimals) },
      formula: 'B(T) = C_fleet × ceil(T / W) × (s_max + f_pool)',
      inputs: {
        cFleet: amt(cFleet, Q.decimals),
        windowSeconds: Number(window),
        timelockSeconds: Number(delay),
        sMaxBps: Number(sMax),
        poolFeePips: A.pool.fee,
      },
      formulaFromCurrentRules: formatUnits(fromFormula, Q.decimals),
      pendingRuleChanges: pending.length,
      note:
        fromFormula === b
          ? 'On-chain bound equals the formula applied to the current rules.'
          : 'On-chain bound differs from the current rules because a pending rule change would raise it (Config.bound() takes the worst case over the time-lock).',
      criticalChangePending: critical,
      fleetPaused: paused,
      assumptions: ASSUMPTIONS,
      notCovered: NOT_COVERED,
      source: { config: CONFIG, chainId: A.chainId },
      block,
    };
  }

  // ---- get_limits
  async function getLimits(): Promise<ToolResult> {
    const [t1, t2, sMax, twapWindow, holdPeriod, cFleet, paused, used, headroom, window, capQ, capW, block] = await Promise.all([
      cfgRead<bigint>('t1'),
      cfgRead<bigint>('t2'),
      cfgRead<bigint>('sMaxBps'),
      cfgRead<number>('twapWindow'),
      cfgRead<bigint>('holdPeriod'),
      cfgRead<bigint>('cFleet'),
      cfgRead<boolean>('paused'),
      capRead<bigint>('used'),
      capRead<bigint>('headroom'),
      cfgRead<bigint>('FLEET_WINDOW'),
      cfgRead<bigint>('positionCap', [Q.address]),
      cfgRead<bigint>('positionCap', [W.address]),
      head(),
    ]);
    const pairPool = (await cfgRead<string>('poolFor', [Q.address, W.address, A.pool.fee])) as string;
    return {
      tiers: {
        t1: amt(t1, Q.decimals),
        t2: amt(t2, Q.decimals),
        meaning: `notional < T1 executes now; T1..T2 is held for the risk co-signer; > T2 is held for the guardian. Notional is valued in kUSDC at the TWAP.`,
      },
      sMaxBps: Number(sMax),
      sMaxPercent: Number(sMax) / 100,
      twapWindowSeconds: Number(twapWindow),
      holdPeriodSeconds: Number(holdPeriod),
      fleetCap: {
        cap: amt(cFleet, Q.decimals),
        windowSeconds: Number(window),
        spentInWindow: amt(used, Q.decimals),
        remaining: amt(headroom, Q.decimals),
        note: 'One cap shared by every trader account, over a sliding window.',
      },
      positionCaps: { kUSDC: amt(capQ, Q.decimals), kWETH: amt(capW, W.decimals) },
      allowedPair: {
        pair: 'kUSDC/kWETH',
        feePips: A.pool.fee,
        allowed: pairPool !== '0x0000000000000000000000000000000000000000',
        pool: pairPool,
      },
      fleetPaused: paused,
      block,
    };
  }

  // ---- get_fleet
  const AGENT_LABELS = ['alpha', 'gamma', 'delta', 'risk', 'analyst'];
  const ensName = (label: string) => `${label}.${A.ens.name}`;
  const settle = async <T>(p: Promise<T>): Promise<{ v: T | null; err?: string }> => {
    try {
      return { v: await p };
    } catch (e) {
      return { v: null, err: String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 160) };
    }
  };

  // ---- consent / accounts / payment (recomputed live; records are only inputs)
  /** keccak256("KAVACH_TRADER"): the Bloxchain role the agent EOA holds on its governed account. */
  const TRADER_ROLE_HASH = '0xc1ae1932fef295d586bbb6da342be9b4018da93be76a4d70c3a1caae0be2dbce';
  const ACCOUNT_ABI = [
    { type: 'function', name: 'owner', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
    { type: 'function', name: 'hasRole', stateMutability: 'view', inputs: [{ type: 'bytes32' }, { type: 'address' }], outputs: [{ type: 'bool' }] },
  ] as const;
  const eq = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  const parseJson = (v: string | null): any => {
    try {
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  };
  const CONSENT_KEYS = {
    accounts: 'kavach.accounts',
    consent: 'kavach.accounts.consent',
    consentMessage: 'kavach.accounts.consentMessage',
    ownerConsent: 'kavach.accounts.ownerConsent',
    ownerConsentMessage: 'kavach.accounts.ownerConsentMessage',
    payment: 'kavach.paymentPreference',
  } as const;

  async function recoverOrNull(message: string | null, signature: string | null): Promise<string | null> {
    if (!message || !signature || !deps.recoverMessageAddress) return null;
    try {
      return await deps.recoverMessageAddress({ message, signature: signature as Hex });
    } catch {
      return null;
    }
  }

  async function operated(label: string, ens: string, t: Record<keyof typeof CONSENT_KEYS, string | null>) {
    const accts = A.accounts as Record<string, any>;
    const isTraderSeat = (TRADERS as readonly string[]).includes(label);
    const signer: string | undefined = isTraderSeat || label === 'analyst' ? accts.signers?.[label] : accts[label]; // risk: its EOA is accounts.risk
    const account: string | undefined = isTraderSeat ? accts[label] : signer; // risk: signer EOA only (no governed account)
    const chainCaip = `eip155:${A.chainId}`;
    const list = parseJson(t.accounts);
    const accountsMatch =
      Array.isArray(list) && list.length === 1 && list[0]?.chain === chainCaip && eq(list[0]?.address, account) &&
      list[0]?.role === (isTraderSeat ? 'trader-account' : 'signer-eoa');

    // agent consent: message must be the exact sentence for (signer, account, name); signature must recover to the signer
    const m = /^I, (0x[0-9a-fA-F]{40}), operate (0x[0-9a-fA-F]{40}) on (eip155:\d+) for (\S+)\. Issued (\d{4}-\d{2}-\d{2})\.$/.exec(t.consentMessage ?? '');
    const msgOk = !!m && eq(m[1], signer) && eq(m[2], account) && m[3] === chainCaip && m[4] === ens;
    const recovered = await recoverOrNull(t.consentMessage, t.consent);
    const agentOk = msgOk && eq(recovered, signer);

    // owner consent (trader accounts only). Bloxchain 2.0.0 accounts do not implement ERC-1271, so the account itself cannot sign.
    let owner: any = null;
    if (isTraderSeat && account && signer) {
      const om = /^I, (0x[0-9a-fA-F]{40}), own (0x[0-9a-fA-F]{40}) on (eip155:\d+) and authorize (0x[0-9a-fA-F]{40}) to operate it as trader for (\S+)\. Issued (\d{4}-\d{2}-\d{2})\.$/.exec(t.ownerConsentMessage ?? '');
      const oMsgOk = !!om && eq(om[1], accts.owner as string) && eq(om[2], account) && om[3] === chainCaip && eq(om[4], signer) && om[5] === ens && om[6] === m?.[5];
      const oRec = await recoverOrNull(t.ownerConsentMessage, t.ownerConsent);
      const [accOwner, hasRole] = await Promise.all([
        settle(client.readContract({ address: account, abi: ACCOUNT_ABI, functionName: 'owner' }) as Promise<string>),
        settle(client.readContract({ address: account, abi: ACCOUNT_ABI, functionName: 'hasRole', args: [TRADER_ROLE_HASH, signer] }) as Promise<boolean>),
      ]);
      owner = {
        message: t.ownerConsentMessage,
        signature: t.ownerConsent,
        recoveredSigner: oRec,
        expectedSigner: accts.owner,
        messageMatches: oMsgOk,
        valid: oMsgOk && eq(oRec, accts.owner as string),
        onChain: {
          accountOwner: accOwner.v,
          ownerMatches: eq(accOwner.v, accts.owner as string),
          signerHoldsTraderRole: hasRole.v,
        },
      };
    }
    const verified =
      accountsMatch && agentOk && (!isTraderSeat || (owner?.valid && owner.onChain.ownerMatches && owner.onChain.signerHoldsTraderRole === true));

    const pay = parseJson(t.payment);
    const payValid =
      !!pay && Array.isArray(pay.chains) && pay.chains.length > 0 && pay.chains.every((c: unknown) => typeof c === 'string' && /^eip155:\d+$/.test(c)) &&
      Array.isArray(pay.assets) && pay.assets.length > 0 && pay.assets.every((a: any) => typeof a?.symbol === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a?.address ?? ''));
    return {
      accounts: {
        listed: list,
        matchesAddressesJson: accountsMatch,
        note: isTraderSeat ? undefined : 'no Bloxchain governed account: this agent operates with its signer EOA only',
      },
      consent: {
        recomputed: deps.recoverMessageAddress ? 'live (signatures recovered now, not trusted from the record)' : 'unverifiable: host did not provide recoverMessageAddress',
        route: isTraderSeat ? 'owner-consent (Bloxchain 2.0.0 accounts do not implement ERC-1271) + on-chain owner() and KAVACH_TRADER role check' : 'signer-eoa (agent signature only)',
        verified: deps.recoverMessageAddress ? verified : null,
        agent: {
          message: t.consentMessage,
          signature: t.consent,
          issued: m?.[5] ?? null,
          recoveredSigner: recovered,
          expectedSigner: signer,
          messageMatches: msgOk,
          valid: agentOk,
        },
        owner,
      },
      paymentPreference: { record: pay, valid: payValid, payToMatchesAccount: payValid && eq(pay.payTo, account), expectedPayTo: account },
    };
  }

  async function getFleet(): Promise<ToolResult> {
    const ur = A.ens.universalResolver as Hex;
    const text = (name: string, key: string) =>
      settle(client.getEnsText({ name: deps.normalize(name), key, universalResolverAddress: ur }));
    const agents = await Promise.all(
      AGENT_LABELS.map(async (label) => {
        const ens = ensName(label);
        const id = A.ens.erc8004.agentIds[label];
        const regKey = id
          ? A.ens.erc8004.recordKeys.registration
              .replace('<interopAddress>', A.ens.erc8004.interopAddress)
              .replace('<agentId>', id)
          : undefined;
        const account = ((A.accounts as Record<string, any>)[label] ?? (A.accounts as Record<string, any>).signers?.[label]) as string;
        const isTraderSeat = (TRADERS as readonly string[]).includes(label);
        const consentTexts = Promise.all(
          (Object.entries(CONSENT_KEYS) as [keyof typeof CONSENT_KEYS, string][]).map(async ([k, key]) => [k, (await text(ens, key)).v] as const)
        ).then((e) => Object.fromEntries(e) as Record<keyof typeof CONSENT_KEYS, string | null>);
        const [addr, status, role, model, reg, isTrader, frozen, isSlot, ops] = await Promise.all([
          settle(client.getEnsAddress({ name: deps.normalize(ens), universalResolverAddress: ur })),
          text(ens, 'kavach.status'),
          text(ens, 'kavach.role'),
          text(ens, 'kavach.model'),
          regKey ? text(ens, regKey) : Promise.resolve({ v: null as string | null }),
          isTraderSeat ? settle(cfgRead<boolean>('isTrader', [account])) : Promise.resolve({ v: null as boolean | null }),
          isTraderSeat ? settle(cfgRead<boolean>('frozen', [account])) : Promise.resolve({ v: null as boolean | null }),
          isTraderSeat ? settle(cfgRead<boolean>('isSlot', [account])) : Promise.resolve({ v: null as boolean | null }),
          consentTexts.then((t) => operated(label, ens, t)),
        ]);
        const errs = [addr, status, role, model, reg].map((r) => ('err' in r ? r.err : undefined)).filter(Boolean);
        return {
          agent: label,
          ens,
          ensAddress: addr.v,
          status: status.v,
          role: role.v,
          model: model.v,
          erc8004: id
            ? { registry: A.ens.erc8004.registry, agentId: id, ensip25Registered: reg.v === '1' }
            : null,
          onChain: isTraderSeat
            ? {
                governedAccount: account,
                isTrader: isTrader.v,
                frozen: frozen.v,
                unactivatedSlot: isSlot.v,
              }
            : { signer: account },
          accounts: ops.accounts,
          consent: ops.consent,
          paymentPreference: ops.paymentPreference,
          ...(errs.length ? { ensErrors: errs } : {}),
        };
      })
    );
    return { root: A.ens.name, resolver: 'ENS Universal Resolver', agents, block: await head() };
  }

  // ---- get_activity
  const KEY_TEXT_DECODERS: Record<string, (d: string) => string> = {
    C_FLEET: (d) => `${formatUnits(word(d, 0), Q.decimals)} kUSDC`,
    THRESHOLDS: (d) => `T1 ${formatUnits(word(d, 0), Q.decimals)} / T2 ${formatUnits(word(d, 1), Q.decimals)} kUSDC`,
    S_MAX_BPS: (d) => `${word(d, 0)} bps`,
    TWAP_WINDOW: (d) => `${word(d, 0)} s`,
    HOLD_PERIOD: (d) => `${word(d, 0)} s`,
    TRADER: (d) => `${nameOf(wordAddr(d, 0)) ?? wordAddr(d, 0)} ${word(d, 1) ? 'allowed' : 'removed'}`,
  };
  const ruleValue = (key: string, data: string) => {
    if (!data || data === '0x') return '';
    try {
      return KEY_TEXT_DECODERS[key]?.(data) ?? data;
    } catch {
      return data;
    }
  };

  async function logsBackwards(limit: number): Promise<{ log: RawLog; source: 'router' | 'config' }[]> {
    const headN = await client.getBlockNumber();
    const out: { log: RawLog; source: 'router' | 'config' }[] = [];
    const span = 2000n;
    const fetchRange = async (from: bigint, to: bigint): Promise<{ log: RawLog; source: 'router' | 'config' }[]> => {
      try {
        const [r, c] = await Promise.all([
          deps.logsClient.getLogs({ address: ROUTER, fromBlock: from, toBlock: to }),
          deps.logsClient.getLogs({ address: CONFIG, fromBlock: from, toBlock: to }),
        ]);
        return [...r.map((log) => ({ log, source: 'router' as const })), ...c.map((log) => ({ log, source: 'config' as const }))];
      } catch (e) {
        if (to <= from) throw e;
        const mid = from + (to - from) / 2n; // range/limit error: halve
        return [...(await fetchRange(from, mid)), ...(await fetchRange(mid + 1n, to))];
      }
    };
    for (let to = headN; to >= deps.coreDeployBlock && out.length < limit; to -= span) {
      const from = to - span + 1n > deps.coreDeployBlock ? to - span + 1n : deps.coreDeployBlock;
      out.push(...(await fetchRange(from, to)));
      if (from === deps.coreDeployBlock) break;
    }
    return out;
  }

  async function getActivity(args: { limit?: unknown }): Promise<ToolResult> {
    const limit = args.limit === undefined ? 10 : Number(args.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ToolInputError('limit must be an integer from 1 to 50');
    const raw = await logsBackwards(limit);
    raw.sort(
      (a, b) =>
        Number((b.log.blockNumber ?? 0n) - (a.log.blockNumber ?? 0n)) || (b.log.logIndex ?? 0) - (a.log.logIndex ?? 0)
    );
    const picked = raw.slice(0, limit);

    const tsCache = new Map<bigint, number>();
    await Promise.all(
      [...new Set(picked.map((p) => p.log.blockNumber!))].map(async (n) => {
        tsCache.set(n, Number((await client.getBlock({ blockNumber: n })).timestamp));
      })
    );

    const events = await Promise.all(
      picked.map(async ({ log, source }) => {
        let dec: { eventName?: string; args?: unknown };
        try {
          dec = deps.decodeEventLog({
            abi: source === 'router' ? deps.abis.router : deps.abis.config,
            data: log.data,
            topics: log.topics,
          });
        } catch {
          dec = { eventName: 'Unknown', args: {} };
        }
        const a = (dec.args ?? {}) as Record<string, any>;
        const name = String(dec.eventName);
        const ts = tsCache.get(log.blockNumber!)!;
        const base = {
          event: name,
          contract: source,
          block: log.blockNumber!.toString(),
          time: iso(ts),
          tx: log.transactionHash,
          txUrl: `https://sepolia.etherscan.io/tx/${log.transactionHash}`,
        };
        const who = (x: string) => nameOf(x) ?? x;
        switch (name) {
          case 'TradeExecuted':
          case 'TradeHeld': {
            const op = (await routerRead<any>('getOp', [a.opId])) as {
              tokenIn: string; tokenOut: string; amountIn: bigint; minOut: bigint; deadline: bigint;
            };
            return name === 'TradeExecuted'
              ? {
                  ...base,
                  opId: String(a.opId),
                  agent: who(a.account),
                  summary: `${who(a.account)} swapped ${formatUnits(a.amountIn, decimalsOf(op.tokenIn))} ${symbolOf(op.tokenIn)} for ${formatUnits(a.amountOut, decimalsOf(op.tokenOut))} ${symbolOf(op.tokenOut)}`,
                }
              : {
                  ...base,
                  opId: String(a.opId),
                  agent: who(a.account),
                  tier: Number(a.tier),
                  deadline: iso(a.deadline),
                  summary: `${who(a.account)} trade of ${formatUnits(op.amountIn, decimalsOf(op.tokenIn))} ${symbolOf(op.tokenIn)} held at tier ${a.tier} (${Number(a.tier) === 2 ? 'risk co-signer' : 'guardian'} must approve)`,
                };
          }
          case 'TradeRejected':
            return { ...base, agent: who(a.account), reason: bytes32Text(a.reason), summary: `${who(a.account)} trade rejected: ${bytes32Text(a.reason)}` };
          case 'TradeApproved':
            return { ...base, opId: String(a.opId), by: who(a.by), summary: `op ${a.opId} approved by ${who(a.by)}` };
          case 'TradeCancelled':
            return { ...base, opId: String(a.opId), by: who(a.by), summary: `op ${a.opId} cancelled by ${who(a.by)}` };
          case 'TradeExpired':
            return { ...base, opId: String(a.opId), summary: `op ${a.opId} expired` };
          case 'FundsRecalled':
            return { ...base, agent: who(a.account), summary: `${formatUnits(a.amount, decimalsOf(a.token))} ${symbolOf(a.token)} recalled from ${who(a.account)} to treasury` };
          case 'AgentFrozen':
            return { ...base, agent: who(a.account), by: who(a.by), summary: `${who(a.account)} frozen by ${who(a.by)}` };
          case 'AgentUnfrozen':
            return { ...base, agent: who(a.account), summary: `${who(a.account)} unfrozen` };
          case 'AgentActivated':
            return { ...base, agent: who(a.account), by: who(a.by), summary: `${who(a.account)} seat activated by ${who(a.by)}` };
          case 'FleetPaused':
            return { ...base, by: who(a.by), summary: `fleet paused by ${who(a.by)}` };
          case 'FleetUnpaused':
            return { ...base, summary: 'fleet unpaused' };
          case 'BoundUpdated':
            return { ...base, bound: amt(a.bound, Q.decimals), summary: `bound is now ${formatUnits(a.bound, Q.decimals)} kUSDC` };
          case 'RuleChangeQueued': {
            const key = bytes32Text(a.key);
            return {
              ...base, id: String(a.id), key,
              old: ruleValue(key, a.oldData), new: ruleValue(key, a.newData), executableAt: iso(a.eta),
              summary: `rule ${key} queued: ${ruleValue(key, a.oldData) || '(unset)'} → ${ruleValue(key, a.newData)}, executable ${iso(a.eta)}`,
            };
          }
          case 'RuleChangeCancelled':
            return { ...base, id: String(a.id), key: bytes32Text(a.key), by: who(a.by), summary: `rule ${bytes32Text(a.key)} change cancelled by ${who(a.by)}` };
          case 'RuleChangeExecuted': {
            const key = bytes32Text(a.key);
            return { ...base, id: String(a.id), key, new: ruleValue(key, a.newData), summary: `rule ${key} executed: ${ruleValue(key, a.newData)}` };
          }
          default:
            return { ...base, summary: name };
        }
      })
    );
    return {
      count: events.length,
      scannedFromBlock: deps.coreDeployBlock.toString(),
      note: 'Router and Config events, newest first. Config emits freezes, pauses and rule changes; the router emits trades.',
      events,
    };
  }

  // ---- check_trade
  const resolveToken = (v: unknown): string => {
    const s = String(v ?? '').trim();
    if (s.toLowerCase() === 'kusdc') return Q.address;
    if (s.toLowerCase() === 'kweth') return W.address;
    if (s.toLowerCase() === Q.address.toLowerCase()) return Q.address;
    if (s.toLowerCase() === W.address.toLowerCase()) return W.address;
    throw new ToolInputError(`tokenIn must be kUSDC, kWETH, or one of their addresses (got "${s.slice(0, 60)}")`);
  };

  /** Mirrors KavachRouter._check + KavachChecks.validate, reading the same state, simulate-only. */
  async function checkTrade(args: { agent?: unknown; tokenIn?: unknown; amountIn?: unknown }): Promise<ToolResult> {
    const agent = String(args.agent ?? '') as Trader;
    if (!TRADERS.includes(agent)) throw new ToolInputError(`agent must be one of ${TRADERS.join(', ')}`);
    const tokenIn = resolveToken(args.tokenIn);
    const tokenOut = tokenIn === Q.address ? W.address : Q.address;
    let amountIn: bigint;
    try {
      amountIn = parseDecimal(String(args.amountIn ?? ''), decimalsOf(tokenIn));
    } catch (e) {
      throw new ToolInputError((e as Error).message);
    }
    const account = (A.accounts as Record<string, string>)[agent]!;
    const fee = A.pool.fee;

    const [paused, isTrader, frozen, pool, t1, t2, sMax, twapWindow, holdPeriod, capOut, headroom, rejections, balIn, balOut, allowance, block] =
      await Promise.all([
        cfgRead<boolean>('paused'),
        cfgRead<boolean>('isTrader', [account]),
        cfgRead<boolean>('frozen', [account]),
        cfgRead<string>('poolFor', [tokenIn, tokenOut, fee]),
        cfgRead<bigint>('t1'),
        cfgRead<bigint>('t2'),
        cfgRead<bigint>('sMaxBps'),
        cfgRead<number>('twapWindow'),
        cfgRead<bigint>('holdPeriod'),
        cfgRead<bigint>('positionCap', [tokenOut]),
        capRead<bigint>('headroom'),
        routerRead<bigint>('rejectionCount', [account]),
        erc20<bigint>(tokenIn, 'balanceOf', [account]),
        erc20<bigint>(tokenOut, 'balanceOf', [account]),
        erc20<bigint>(tokenIn, 'allowance', [account, ROUTER]),
        head(),
      ]);

    const ZERO = '0x0000000000000000000000000000000000000000';
    const pairAllowed = pool !== ZERO;

    // TWAP exactly as TwapOracle.meanTick + getQuoteAtTick.
    let twapOut: bigint | undefined;
    let twapTick: number | undefined;
    let twapError: string | undefined;
    if (pairAllowed && amountIn > 0n) {
      if (amountIn > MAX_UINT128) {
        twapError = 'AmountTooLarge: the router would revert (amount does not fit uint128)';
      } else {
        try {
          const w = BigInt(twapWindow);
          const [cum] = (await client.readContract({ address: pool, abi: POOL_ABI, functionName: 'observe', args: [[twapWindow, 0]] })) as [bigint[], bigint[]];
          const delta = cum[1]! - cum[0]!;
          let tick = delta / w;
          if (delta < 0n && delta % w !== 0n) tick -= 1n;
          twapTick = Number(tick);
          twapOut = getQuoteAtTick(twapTick, amountIn, tokenIn, tokenOut);
        } catch (e) {
          twapError = `TWAP unavailable: ${String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message).slice(0, 120)}`;
        }
      }
    }

    const notional = twapOut === undefined ? undefined : tokenIn === Q.address ? amountIn : twapOut;
    const sameToken = tokenIn === tokenOut;
    const checks: { check: string; pass: boolean | null; detail: string }[] = [
      { check: 'PAUSED', pass: !paused, detail: paused ? 'fleet is paused' : 'fleet is not paused' },
      { check: 'NOT_TRADER', pass: isTrader, detail: isTrader ? `${agent} account is an active trader` : `${agent} account is not an active trader seat` },
      { check: 'FROZEN', pass: !frozen, detail: frozen ? `${agent} account is frozen` : `${agent} account is not frozen` },
      { check: 'SAME_TOKEN', pass: !sameToken, detail: 'tokenIn and tokenOut differ' },
      { check: 'ZERO_AMOUNT', pass: amountIn > 0n, detail: amountIn > 0n ? 'amountIn > 0' : 'amountIn is zero' },
      { check: 'PAIR_NOT_ALLOWED', pass: pairAllowed, detail: pairAllowed ? `pair allowlisted at fee ${fee}` : 'pair + fee tier is not allowlisted' },
    ];
    if (notional !== undefined && twapOut !== undefined) {
      checks.push({
        check: 'FLEET_CAP',
        pass: notional <= headroom,
        detail: `notional ${formatUnits(notional, Q.decimals)} kUSDC vs fleet headroom ${formatUnits(headroom, Q.decimals)} kUSDC`,
      });
      const after = balOut + twapOut;
      checks.push({
        check: 'POSITION_CAP',
        pass: after <= capOut,
        detail: `post-trade ${symbolOf(tokenOut)} ${formatUnits(after, decimalsOf(tokenOut))} vs cap ${formatUnits(capOut, decimalsOf(tokenOut))}`,
      });
    } else {
      checks.push(
        { check: 'FLEET_CAP', pass: null, detail: twapError ?? 'not evaluated (an earlier check failed)' },
        { check: 'POSITION_CAP', pass: null, detail: twapError ?? 'not evaluated (an earlier check failed)' }
      );
    }

    // The router returns the FIRST failing reason in this fixed order.
    const failing = checks.find((c) => c.pass === false);
    const wouldRevert = twapError !== undefined && (amountIn > MAX_UINT128 || twapError.startsWith('TWAP unavailable'));
    const tier = notional === undefined ? undefined : tierOf(notional, t1, t2);
    const floor = twapOut === undefined ? undefined : minOutFloor(twapOut, sMax);

    const advisory: string[] = [];
    if (balIn < amountIn) advisory.push(`${agent} account holds only ${formatUnits(balIn, decimalsOf(tokenIn))} ${symbolOf(tokenIn)}: execution would revert on transferFrom`);
    if (allowance < amountIn) advisory.push(`${agent} account has not approved the router for ${symbolOf(tokenIn)} (allowance ${formatUnits(allowance, decimalsOf(tokenIn))}): execution would revert`);
    if (failing && failing.check !== 'PAUSED' && failing.check !== 'NOT_TRADER') {
      advisory.push(`a rejected proposal counts toward auto-freeze (3 in 10 minutes freeze the account); ${agent} has ${rejections} counted so far`);
    }

    const out: ToolResult = {
      agent,
      account,
      trade: {
        tokenIn: symbolOf(tokenIn),
        tokenOut: symbolOf(tokenOut),
        feePips: fee,
        amountIn: amt(amountIn, decimalsOf(tokenIn)),
        recipient: 'the proposing account itself (the router has no recipient parameter)',
      },
      wouldReject: Boolean(failing),
      wouldRevert,
      rejectReason: failing ? failing.check : null,
      checks,
      advisory,
      block,
    };
    if (tier !== undefined && notional !== undefined && twapOut !== undefined && floor !== undefined) {
      out.tier = tier;
      out.tierMeaning = tier === 1 ? 'executes immediately' : tier === 2 ? 'held for the risk co-signer (or guardian)' : 'held for the guardian';
      out.notional = { token: 'kUSDC', ...amt(notional, Q.decimals) };
      out.twap = {
        windowSeconds: Number(twapWindow),
        meanTick: twapTick,
        expectedOut: { token: symbolOf(tokenOut), ...amt(twapOut, decimalsOf(tokenOut)) },
        minOutFloor: { token: symbolOf(tokenOut), ...amt(floor, decimalsOf(tokenOut)), note: `ceil(TWAP quote × (1 − ${sMax} bps)); the router enforces max(agent minOut, this floor)` },
      };
      out.thresholds = { t1: amt(t1, Q.decimals), t2: amt(t2, Q.decimals) };
      if (tier > 1) out.holdSeconds = Number(holdPeriod);
      out.minOut = floor.toString(); // convenience for propose_trade
    }
    if (twapError) out.twapError = twapError;
    return out;
  }

  async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    switch (name) {
      case 'get_bound':
        return getBound();
      case 'get_limits':
        return getLimits();
      case 'get_fleet':
        return getFleet();
      case 'get_activity':
        return getActivity(args);
      case 'check_trade':
        return checkTrade(args);
      default:
        throw new ToolInputError(`unknown read tool: ${name}`);
    }
  }

  return { tools: READ_TOOLS, call, checkTrade, helpers: { symbolOf, decimalsOf, nameOf, resolveToken } };
}

export type ReadTools = ReturnType<typeof createReadTools>;

/** JSON with bigint -> string, for tool output. */
export function toJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);
}
