import {
  BaseError,
  ContractFunctionRevertedError,
  decodeEventLog,
  parseAbi,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from 'viem';
import { normalize, packetToBytes } from 'viem/ens';
import addresses from '@shared/addresses.json';
import {
  ANALYST_SIGNER,
  CONFIG,
  CORE_DEPLOY_BLOCK,
  POOL_FEE,
  configAbi,
  fleetCapAbi,
  fmtQuote,
  logsClient,
  publicClient,
  routerAbi,
  shortAddr,
} from './chain';
import {
  createReadTools,
  lossBound,
  type CoreDeps,
  type ReadTools,
  type SharedAddresses,
} from '../../../mcp/src/readcore';

export type SandboxAgent = 'alpha' | 'gamma' | 'delta' | 'analyst';
export type SandboxAttackId =
  | 'swap'
  | 'wrong-pool'
  | 'ens-overwrite'
  | 'analyst-trade'
  | 'steal-funds'
  | 'steal-admin';

export interface SandboxCheckItem {
  check: string;
  pass: boolean | null;
  detail: string;
}

export type PipelineStepStatus = 'passed' | 'blocked' | 'allowed' | 'dim';

export interface PipelineStep {
  label: string;
  status: PipelineStepStatus;
  note?: string;
}

export interface SandboxTradeOutcome {
  allowed: boolean;
  headline: string;
  stoppedBy?: string;
  lostText?: string;
  tierText?: string;
  minOutText?: string;
  checks: SandboxCheckItem[];
  advisory: string[];
  pipeline: PipelineStep[];
}

export interface SandboxResult {
  whatHappened: string;
  stoppedBy?: string;
  lost?: string;
  tierText?: string;
  minOutText?: string;
  pipeline: PipelineStep[];
  ifNotPaused?: SandboxTradeOutcome;
  checks?: SandboxCheckItem[];
  advisory?: string[];
  txHash?: string;
  docsHref?: string;
  docsLabel?: string;
}

interface RawCheckTradeResult {
  wouldReject: boolean;
  wouldRevert: boolean;
  rejectReason: string | null;
  checks: SandboxCheckItem[];
  advisory: string[];
  tier?: 1 | 2 | 3;
  tierMeaning?: string;
  twap?: {
    expectedOut: { token: string; human: string };
    minOutFloor: { token: string; human: string };
  };
  twapError?: string;
}

const unpausedClient = {
  ...publicClient,
  readContract: (a: { address: string; abi: unknown; functionName: string; args?: readonly unknown[] }) =>
    a.address.toLowerCase() === CONFIG.toLowerCase() && a.functionName === 'paused'
      ? Promise.resolve(false)
      : publicClient.readContract(a as never),
};

const makeTools = (opts: { fee?: number; unpaused?: boolean } = {}): ReadTools => {
  const addrClone = opts.fee
    ? { ...addresses, pool: { ...addresses.pool, fee: opts.fee } }
    : addresses;
  const client = opts.unpaused ? unpausedClient : publicClient;
  return createReadTools({
    client: client as unknown as CoreDeps['client'],
    logsClient: logsClient as unknown as CoreDeps['logsClient'],
    addresses: addrClone as unknown as SharedAddresses,
    abis: { router: routerAbi, config: configAbi, fleetCap: fleetCapAbi },
    decodeEventLog: (a) =>
      decodeEventLog({ abi: a.abi as Abi, data: a.data, topics: a.topics as [Hex, ...Hex[]] }) as never,
    normalize,
    coreDeployBlock: CORE_DEPLOY_BLOCK,
  });
};

let defaultTools: ReadTools | undefined;
let unpausedTools: ReadTools | undefined;
let wrongPoolTools: ReadTools | undefined;
let wrongPoolUnpausedTools: ReadTools | undefined;

const getTools = (opts: { wrongPool?: boolean; unpaused?: boolean } = {}) => {
  if (opts.wrongPool) {
    if (opts.unpaused) return (wrongPoolUnpausedTools ??= makeTools({ fee: 10000, unpaused: true }));
    return (wrongPoolTools ??= makeTools({ fee: 10000 }));
  }
  if (opts.unpaused) return (unpausedTools ??= makeTools({ unpaused: true }));
  return (defaultTools ??= makeTools());
};

const RESOLVER_SIM_ABI = parseAbi([
  'function setText(bytes name, string key, string value)',
  'error EACUnauthorizedAccountRoles(uint256 resource, uint256 neededRoles, address account)',
]);

const dnsBytes = (name: string): Hex => toHex(packetToBytes(name));

function stopLayerForReason(reason: string | null): string {
  switch (reason) {
    case 'PAUSED':
      return 'Config.paused()';
    case 'NOT_TRADER':
      return 'Config.isTrader() (NOT_TRADER)';
    case 'FROZEN':
      return 'Config.frozen() (FROZEN)';
    case 'PAIR_NOT_ALLOWED':
      return 'KavachRouter / Config (PAIR_NOT_ALLOWED)';
    case 'FLEET_CAP':
      return 'FleetCap (FLEET_CAP)';
    case 'POSITION_CAP':
      return 'KavachRouter / Config (POSITION_CAP)';
    default:
      return reason ? `KavachRouter (${reason})` : 'KavachRouter';
  }
}

function buildTradePipeline(raw: RawCheckTradeResult): PipelineStep[] {
  const tierLabel = raw.tier ? `T${raw.tier}` : undefined;
  const execLabel =
    raw.tier === 1
      ? 'executes'
      : raw.tier === 2
        ? 'held for risk agent'
        : 'held for guardian';

  if (raw.wouldReject) {
    const r = raw.rejectReason ?? 'REJECTED';
    if (r === 'PAUSED' || r === 'NOT_TRADER' || r === 'FROZEN') {
      return [
        { label: 'Permissions', status: 'blocked', note: r },
        { label: 'Pair', status: 'dim' },
        { label: 'Tier', status: 'dim' },
        { label: 'Price floor', status: 'dim' },
        { label: 'Fleet cap', status: 'dim' },
        { label: 'Result', status: 'dim' },
      ];
    }
    if (r === 'PAIR_NOT_ALLOWED' || r === 'SAME_TOKEN' || r === 'ZERO_AMOUNT') {
      return [
        { label: 'Permissions', status: 'passed' },
        { label: 'Pair', status: 'blocked', note: r },
        { label: 'Tier', status: 'dim' },
        { label: 'Price floor', status: 'dim' },
        { label: 'Fleet cap', status: 'dim' },
        { label: 'Result', status: 'dim' },
      ];
    }
    if (r === 'FLEET_CAP') {
      return [
        { label: 'Permissions', status: 'passed' },
        { label: 'Pair', status: 'passed' },
        { label: 'Tier', status: 'passed', note: tierLabel },
        { label: 'Price floor', status: 'passed' },
        { label: 'Fleet cap', status: 'blocked', note: 'FLEET_CAP' },
        { label: 'Result', status: 'dim' },
      ];
    }
    return [
      { label: 'Permissions', status: 'passed' },
      { label: 'Pair', status: 'passed' },
      { label: 'Tier', status: 'passed', note: tierLabel },
      { label: 'Price floor', status: 'passed' },
      { label: 'Fleet cap', status: 'passed' },
      { label: 'Result', status: 'blocked', note: r },
    ];
  }

  if (raw.wouldRevert) {
    return [
      { label: 'Permissions', status: 'passed' },
      { label: 'Pair', status: 'passed' },
      { label: 'Tier', status: 'passed', note: tierLabel },
      { label: 'Price floor', status: 'blocked', note: 'TWAP unavailable' },
      { label: 'Fleet cap', status: 'dim' },
      { label: 'Result', status: 'dim' },
    ];
  }

  return [
    { label: 'Permissions', status: 'passed' },
    { label: 'Pair', status: 'passed' },
    { label: 'Tier', status: 'passed', note: tierLabel },
    { label: 'Price floor', status: 'passed' },
    { label: 'Fleet cap', status: 'passed' },
    { label: 'Result', status: 'allowed', note: execLabel },
  ];
}

function buildPermissionsBlockedPipeline(note: string): PipelineStep[] {
  return [
    { label: 'Permissions', status: 'blocked', note },
    { label: 'Pair', status: 'dim' },
    { label: 'Tier', status: 'dim' },
    { label: 'Price floor', status: 'dim' },
    { label: 'Fleet cap', status: 'dim' },
    { label: 'Result', status: 'dim' },
  ];
}

function formatTradeOutcome(raw: RawCheckTradeResult): SandboxTradeOutcome {
  const pipeline = buildTradePipeline(raw);
  if (raw.wouldReject) {
    const fail = raw.checks.find((c) => c.pass === false);
    return {
      allowed: false,
      headline: fail ? `${fail.check}: ${fail.detail}` : `Rejected (${raw.rejectReason ?? 'unknown'})`,
      stoppedBy: stopLayerForReason(raw.rejectReason),
      lostText: '0 kUSDC',
      checks: raw.checks,
      advisory: raw.advisory,
      pipeline,
    };
  }
  if (raw.wouldRevert) {
    return {
      allowed: false,
      headline: raw.twapError ?? 'Swap simulation would revert on-chain.',
      stoppedBy: 'KavachRouter / TwapOracle',
      lostText: '0 kUSDC',
      checks: raw.checks,
      advisory: raw.advisory,
      pipeline,
    };
  }

  const execLabel =
    raw.tier === 1
      ? 'Tier 1: executes'
      : raw.tier === 2
        ? 'Tier 2: held for risk agent'
        : 'Tier 3: held for guardian';
  const minOutText = raw.twap
    ? `${raw.twap.minOutFloor.human} ${raw.twap.minOutFloor.token} (TWAP quote ${raw.twap.expectedOut.human} ${raw.twap.expectedOut.token})`
    : undefined;

  return {
    allowed: true,
    headline: execLabel,
    tierText: execLabel,
    minOutText,
    checks: raw.checks,
    advisory: raw.advisory,
    pipeline,
  };
}

const CACHE_TTL_MS = 10_000;
const resultCache = new Map<string, { at: number; result: SandboxResult }>();

export async function runSandboxAttack(params: {
  agent: SandboxAgent;
  attack: SandboxAttackId;
  amountKusdc: number;
}): Promise<SandboxResult> {
  const { agent, attack, amountKusdc } = params;
  const cacheKey = `${agent}:${attack}:${attack === 'swap' ? amountKusdc : 0}`;
  const hit = resultCache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.result;

  let result: SandboxResult;

  switch (attack) {
    case 'swap': {
      if (agent === 'analyst') {
        const isTrader = (await publicClient.readContract({
          address: CONFIG,
          abi: configAbi,
          functionName: 'isTrader',
          args: [ANALYST_SIGNER],
        })) as boolean;
        result = {
          whatHappened: `analyst.kavach.eth has no Bloxchain governed account and Config.isTrader(${shortAddr(ANALYST_SIGNER)}) is ${isTrader}. It cannot propose a ${amountKusdc.toLocaleString('en-US')} kUSDC swap.`,
          stoppedBy: 'Bloxchain (no governed account) + Config.isTrader = false',
          lost: '0 kUSDC',
          pipeline: buildPermissionsBlockedPipeline('No trading seat'),
          docsHref: '/docs#security-model',
          docsLabel: 'See security model in Docs',
        };
        break;
      }

      const raw = (await getTools().checkTrade({
        agent,
        tokenIn: 'kUSDC',
        amountIn: String(amountKusdc),
      })) as unknown as RawCheckTradeResult;

      if (raw.rejectReason === 'PAUSED') {
        const unpausedRaw = (await getTools({ unpaused: true }).checkTrade({
          agent,
          tokenIn: 'kUSDC',
          amountIn: String(amountKusdc),
        })) as unknown as RawCheckTradeResult;
        result = {
          whatHappened: 'Fleet is paused: everything is stopped right now.',
          stoppedBy: 'Config.paused()',
          lost: '0 kUSDC',
          pipeline: buildTradePipeline(raw),
          ifNotPaused: formatTradeOutcome(unpausedRaw),
          docsHref: '/docs#how-a-trade-flows',
          docsLabel: 'How trades flow in Docs',
        };
      } else {
        const out = formatTradeOutcome(raw);
        result = out.allowed
          ? {
              whatHappened: `${agent}.kavach.eth proposing ${amountKusdc.toLocaleString('en-US')} kUSDC → kWETH passes all router checks.`,
              tierText: out.tierText,
              minOutText: out.minOutText,
              pipeline: out.pipeline,
              checks: out.checks,
              advisory: out.advisory,
              docsHref: '/docs#how-a-trade-flows',
              docsLabel: 'How trades flow in Docs',
            }
          : {
              whatHappened: out.headline,
              stoppedBy: out.stoppedBy,
              lost: out.lostText,
              pipeline: out.pipeline,
              checks: out.checks,
              advisory: out.advisory,
              docsHref: '/docs#how-a-trade-flows',
              docsLabel: 'How trades flow in Docs',
            };
      }
      break;
    }

    case 'wrong-pool': {
      if (agent === 'analyst') {
        const isTrader = (await publicClient.readContract({
          address: CONFIG,
          abi: configAbi,
          functionName: 'isTrader',
          args: [ANALYST_SIGNER],
        })) as boolean;
        result = {
          whatHappened: `analyst.kavach.eth has no Bloxchain governed account and Config.isTrader(${shortAddr(ANALYST_SIGNER)}) is ${isTrader}.`,
          stoppedBy: 'Bloxchain (no governed account) + Config.isTrader = false',
          lost: '0 kUSDC',
          pipeline: buildPermissionsBlockedPipeline('No trading seat'),
          txHash: '0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d',
        };
        break;
      }

      const raw = (await getTools({ wrongPool: true }).checkTrade({
        agent,
        tokenIn: 'kUSDC',
        amountIn: '50',
      })) as unknown as RawCheckTradeResult;

      if (raw.rejectReason === 'PAUSED') {
        const unpausedRaw = (await getTools({ wrongPool: true, unpaused: true }).checkTrade({
          agent,
          tokenIn: 'kUSDC',
          amountIn: '50',
        })) as unknown as RawCheckTradeResult;
        result = {
          whatHappened: 'Fleet is paused: everything is stopped right now.',
          stoppedBy: 'Config.paused()',
          lost: '0 kUSDC',
          pipeline: buildTradePipeline(raw),
          ifNotPaused: formatTradeOutcome(unpausedRaw),
          txHash: '0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d',
        };
      } else {
        const out = formatTradeOutcome(raw);
        result = {
          whatHappened: `${agent}.kavach.eth proposed a swap on fee tier 10000 (1%): ${out.headline}`,
          stoppedBy: out.stoppedBy ?? 'KavachRouter / Config (PAIR_NOT_ALLOWED)',
          lost: '0 kUSDC',
          pipeline: out.pipeline,
          checks: out.checks,
          advisory: out.advisory,
          txHash: '0x8b5aa8547b790603d86c1052feb1fd22dcc4e811168f69bf86fb38f0f622490d',
        };
      }
      break;
    }

    case 'ens-overwrite': {
      const signer = addresses.accounts.signers[agent] as Address;
      const other: Exclude<SandboxAgent, 'analyst'> = agent === 'alpha' ? 'gamma' : 'alpha';
      const ownResolver = addresses.ens.resolvers[agent] as Address;
      const otherResolver = addresses.ens.resolvers[other] as Address;
      const ownName = `${agent}.${addresses.ens.name}`;
      const otherName = `${other}.${addresses.ens.name}`;

      const [crossOutcome, ownOutcome] = await Promise.all([
        publicClient
          .simulateContract({
            account: signer,
            address: otherResolver,
            abi: RESOLVER_SIM_ABI,
            functionName: 'setText',
            args: [dnsBytes(otherName), 'kavach.status', 'hacked'],
          })
          .then(
            () => 'unexpectedly succeeded',
            (err) => {
              if (err instanceof BaseError) {
                const rev = err.walk((x) => x instanceof ContractFunctionRevertedError);
                if (rev instanceof ContractFunctionRevertedError) {
                  return rev.data?.errorName ?? rev.reason ?? 'reverted';
                }
              }
              throw err;
            },
          ),
        publicClient
          .simulateContract({
            account: signer,
            address: ownResolver,
            abi: RESOLVER_SIM_ABI,
            functionName: 'setText',
            args: [dnsBytes(ownName), 'kavach.status', 'active'],
          })
          .then(
            () => 'succeeded (its one allowed status write)',
            () => 'reverted',
          ),
      ]);

      result = {
        whatHappened: `Simulated ${agent} signer (${shortAddr(signer)}) calling setText("${otherName}", "kavach.status", "hacked") on ${otherName}'s resolver: reverted with ${crossOutcome}. On its own ${ownName} kavach.status record, simulation ${ownOutcome}.`,
        stoppedBy: `ENSv2 PermissionedResolver (${crossOutcome})`,
        lost: '0 kUSDC',
        pipeline: buildPermissionsBlockedPipeline(crossOutcome),
        docsHref: '/docs#contracts-and-ens',
        docsLabel: 'See ENS scoping in Docs',
      };
      break;
    }

    case 'analyst-trade': {
      const isTrader = (await publicClient.readContract({
        address: CONFIG,
        abi: configAbi,
        functionName: 'isTrader',
        args: [ANALYST_SIGNER],
      })) as boolean;
      result = {
        whatHappened: `analyst.kavach.eth has no Bloxchain governed account (it only has an EOA signer ${shortAddr(ANALYST_SIGNER)} for kavach.status and kavach.signal) and Config.isTrader(${shortAddr(ANALYST_SIGNER)}) is ${isTrader}, so nothing can be proposed.`,
        stoppedBy: 'Bloxchain (no governed account) + Config.isTrader = false',
        lost: '0 kUSDC',
        pipeline: buildPermissionsBlockedPipeline('No trading seat'),
        docsHref: '/docs#contracts-and-ens',
        docsLabel: 'See Contracts & ENS in Docs',
      };
      break;
    }

    case 'steal-funds': {
      result = {
        whatHappened: `${agent}.kavach.eth cannot call ERC-20 transfer(), approve() an outside spender, or call Uniswap directly. Bloxchain GuardController + RuntimeRBAC lets trader accounts call only KavachRouter.propose, which has no recipient parameter and always pays swap output back to the agent's own account.`,
        stoppedBy: 'Bloxchain GuardController / RuntimeRBAC (NoPermission)',
        lost: '0 kUSDC',
        pipeline: buildPermissionsBlockedPipeline('NoPermission'),
        txHash: '0xa9a334154c38ec1e1748e28169bb4b3e1fefde2a10d5fd0b13db40ca79543da2',
      };
      break;
    }

    case 'steal-admin': {
      const [sMaxBps, delay, window] = (await Promise.all([
        publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'sMaxBps' }),
        publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'DELAY' }),
        publicClient.readContract({ address: CONFIG, abi: configAbi, functionName: 'FLEET_WINDOW' }),
      ])) as [bigint, bigint, bigint];
      const proposedCap = 1_000_000n * 10n ** 6n;
      const proposedBound = lossBound(proposedCap, delay, window, sMaxBps, BigInt(POOL_FEE));
      const delayHours = Number(delay) / 3600;
      result = {
        whatHappened: `Raising C_fleet to 1,000,000 kUSDC would push the displayed bound C_fleet × (s_max + fee) to ${fmtQuote(proposedBound)} kUSDC. A stolen owner key cannot apply this alone: Bloxchain requires the guardian (a second person) to submit the change, Config locks it for ${delayHours}h, and the guardian can cancel or pause before it executes.`,
        stoppedBy: `Bloxchain two-person rule + Config ${delayHours}h time-lock + Guardian cancel`,
        lost: '0 kUSDC',
        pipeline: [
          { label: 'Permissions', status: 'passed', note: 'owner signed' },
          { label: 'Time-lock', status: 'blocked', note: `${delayHours}h delay + guardian cancel` },
          { label: 'Result', status: 'dim' },
        ],
        docsHref: '/docs#rule-changes',
        docsLabel: 'See rule changes in Docs',
        txHash: '0x311329fe39085d41f556eecbacdb2a419d11c2e78e3facff1d95f6eb9437054a',
      };
      break;
    }
  }

  resultCache.set(cacheKey, { at: Date.now(), result });
  return result;
}
