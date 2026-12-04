'use client';

import { useEffect, useRef, useState } from 'react';
import type { Address, Hex } from 'viem';
import type { AgentInfo, AgentName, KavachEvent } from '@shared/events';
import {
  CONFIG, CORE_DEPLOY_BLOCK, FLEET_CAP_ADDR, LOG_CHUNK, ROUTER, accountOf, bytes32Text, configAbi, decodeRule, fleetCapAbi,
  fmtQuote, fmtToken, getEventsRange, getOp, logsClient, nameOf, publicClient, routerAbi, shortAddr, symbolOf,
  type Op,
} from './chain';

/** A held tier-3 trade straight from KavachRouter.getOp, in the shape the queue UI already uses. */
export type LiveHeld = Extract<KavachEvent, { type: 'TradeHeld' }> & { op: Op };

export interface LiveBound {
  status: 'loading' | 'ok' | 'error';
  /** Config.bound() in kUSDC, formatted. */
  amount?: string;
  windowHours?: number;
  /** Config.bound() second return value: a router/treasury/owner/guardian change is queued. */
  critical?: boolean;
  paused?: boolean;
  /** FleetCap usage, raw kUSDC base units as decimal strings plus formatted. */
  used?: bigint;
  cap?: bigint;
  usedText?: string;
  capText?: string;
  block?: bigint;
}

const POLL_MS = 6000;
const QUEUE_SCAN = 60n; // most recent ops checked for the approval queue

interface Entry { ev: KavachEvent; bn: bigint; li: number }

const rd = <T,>(address: Address, abi: any, functionName: string, args: unknown[] = []) =>
  publicClient.readContract({ address, abi, functionName, args }) as Promise<T>;

const traderNames = ['alpha', 'gamma', 'delta'] as const;

export function useLiveFeed() {
  const [events, setEvents] = useState<KavachEvent[]>([]);
  const [agents, setAgents] = useState<AgentInfo[]>([]);
  const [queue, setQueue] = useState<LiveHeld[]>([]);
  const [pendingRule, setPendingRule] = useState<Extract<KavachEvent, { type: 'RuleChangeQueued' }>>();
  const [bound, setBound] = useState<LiveBound>({ status: 'loading' });
  const [tick, setTick] = useState(0);
  /** True while the eth_getLogs feed is failing. Independent of `bound`, which only needs eth_call reads. */
  const [feedReconnecting, setFeedReconnecting] = useState(false);

  const entries = useRef<Entry[]>([]);
  const cursor = useRef<bigint | null>(null);
  const blockTs = useRef(new Map<bigint, number>());
  const opCache = useRef(new Map<string, Op>());
  const oldData = useRef(new Map<string, Hex>());
  const queuedAt = useRef(new Map<string, number>());
  const windowHours = useRef<number | null>(null);

  /** Lets the UI refresh immediately after a transaction confirms. */
  const refresh = () => setTick((t) => t + 1);

  useEffect(() => {
    let stopped = false;

    const tsOf = async (bn: bigint) => {
      const hit = blockTs.current.get(bn);
      if (hit) return hit;
      const b = await publicClient.getBlock({ blockNumber: bn });
      const t = Number(b.timestamp);
      blockTs.current.set(bn, t);
      return t;
    };
    const opOf = async (id: bigint) => {
      const k = id.toString();
      const hit = opCache.current.get(k);
      if (hit) return hit;
      const op = await getOp(id);
      opCache.current.set(k, op); // tokens/amounts never change once created
      return op;
    };
    const agentOf = (a: string) => (nameOf(a) ?? shortAddr(a)) as AgentName; // unknown accounts show their address

    async function toEvent(log: any): Promise<KavachEvent | null> {
      const a = log.args ?? {};
      const bn: bigint = log.blockNumber;
      const base = { ts: await tsOf(bn), txHash: log.transactionHash as Hex };
      switch (log.eventName) {
        case 'TradeExecuted': {
          const op = await opOf(a.opId);
          return {
            ...base, type: 'TradeExecuted', opId: a.opId.toString(), agent: agentOf(a.account), account: a.account,
            tokenIn: symbolOf(op.tokenIn), tokenOut: symbolOf(op.tokenOut),
            amountIn: fmtToken(a.amountIn, op.tokenIn), amountOut: fmtToken(a.amountOut, op.tokenOut),
          };
        }
        case 'TradeHeld': {
          const op = await opOf(a.opId);
          const tier = Number(a.tier) === 3 ? 3 : 2;
          return {
            ...base, type: 'TradeHeld', opId: a.opId.toString(), agent: agentOf(a.account), account: a.account, tier,
            tokenIn: symbolOf(op.tokenIn), tokenOut: symbolOf(op.tokenOut), amountIn: fmtToken(op.amountIn, op.tokenIn),
            deadline: Number(a.deadline),
            reason: tier === 3 ? 'Notional above T2: guardian approval required' : 'Notional above T1: risk co-sign required',
          };
        }
        case 'TradeApproved': {
          const risk = nameOf(a.by) === 'risk';
          return { ...base, type: 'TradeApproved', opId: a.opId.toString(), by: risk ? 'risk' : 'guardian' };
        }
        case 'TradeCancelled':
          return { ...base, type: 'TradeCancelled', opId: a.opId.toString(), by: 'guardian' };
        case 'TradeExpired':
          return { ...base, type: 'TradeExpired', opId: a.opId.toString() };
        case 'TradeRejected':
          return { ...base, type: 'TradeRejected', agent: agentOf(a.account), account: a.account, reason: bytes32Text(a.reason) };
        case 'FundsRecalled':
          return {
            ...base, type: 'FundsRecalled', agent: agentOf(a.account), account: a.account, token: symbolOf(a.token),
            amount: fmtToken(a.amount, a.token),
          };
        case 'AgentFrozen': {
          const by = String(a.by).toLowerCase() === ROUTER.toLowerCase() ? 'router' : nameOf(a.by) === 'risk' ? 'risk' : 'guardian';
          return { ...base, type: 'AgentFrozen', agent: agentOf(a.account), account: a.account, by };
        }
        case 'AgentActivated': {
          const agent = agentOf(a.account);
          return { ...base, type: 'AgentSpawned', agent, account: a.account, ens: `${agent}.kavach.eth` };
        }
        case 'FleetPaused':
          return { ...base, type: 'FleetPaused' };
        case 'BoundUpdated':
          return { ...base, type: 'BoundUpdated', bound: fmtQuote(a.bound), token: 'kUSDC', windowHours: windowHours.current ?? 24 };
        case 'RuleChangeQueued': {
          const key = bytes32Text(a.key);
          oldData.current.set(a.id.toString(), a.oldData);
          queuedAt.current.set(a.id.toString(), base.ts);
          return {
            ...base, type: 'RuleChangeQueued', key, oldValue: decodeRule(key, a.oldData), newValue: decodeRule(key, a.newData),
            executableAt: Number(a.eta),
          };
        }
        case 'RuleChangeCancelled':
          return { ...base, type: 'RuleChangeCancelled', key: bytes32Text(a.key) };
        case 'RuleChangeExecuted':
          return { ...base, type: 'RuleChangeExecuted', key: bytes32Text(a.key), newValue: decodeRule(bytes32Text(a.key), a.newData) };
        default:
          return null; // AgentUnfrozen, FleetUnpaused: no matching shared/events.ts type
      }
    }

    async function pollEvents() {
      const latest = await logsClient.getBlockNumber();
      let from = cursor.current == null ? CORE_DEPLOY_BLOCK : cursor.current + 1n;
      // Backfill from the core deployment block in 2,000-block chunks, committing after each so a failure
      // later in the range keeps what was already loaded and resumes from the failed chunk.
      while (from <= latest && !stopped) {
        const to = from + LOG_CHUNK - 1n > latest ? latest : from + LOG_CHUNK - 1n;
        // Events come from BOTH contracts: trades from the router, fleet/rule events from Config.
        const [r, c] = await Promise.all([
          getEventsRange(ROUTER, routerAbi, from, to),
          getEventsRange(CONFIG, configAbi, from, to),
        ]);
        const logs = [...r, ...c].sort((x, y) => Number(x.blockNumber - y.blockNumber) || x.logIndex - y.logIndex);
        const added: Entry[] = [];
        for (const log of logs) {
          const ev = await toEvent(log);
          if (ev) added.push({ ev, bn: log.blockNumber, li: log.logIndex });
        }
        cursor.current = to;
        if (added.length) {
          entries.current = [...entries.current, ...added]
            .sort((x, y) => Number(x.bn - y.bn) || x.li - y.li)
            .slice(-500);
          if (!stopped) setEvents(entries.current.map((e) => e.ev).reverse());
        }
        from = to + 1n;
      }
    }

    async function readState() {
      const block = await publicClient.getBlockNumber();
      const [bnd, paused, cFleet, used, window, holdPeriod, pending, nextOp] = await Promise.all([
        rd<readonly [bigint, boolean]>(CONFIG, configAbi, 'bound'),
        rd<boolean>(CONFIG, configAbi, 'paused'),
        rd<bigint>(CONFIG, configAbi, 'cFleet'),
        rd<bigint>(FLEET_CAP_ADDR, fleetCapAbi, 'used'),
        rd<bigint>(CONFIG, configAbi, 'FLEET_WINDOW'),
        rd<bigint>(CONFIG, configAbi, 'holdPeriod'),
        rd<readonly bigint[]>(CONFIG, configAbi, 'pendingChanges'),
        rd<bigint>(ROUTER, routerAbi, 'nextOpId'),
      ]);
      windowHours.current = Number(window) / 3600;

      // agents: statuses from Config.frozen, delta only once its slot is activated
      const names = [...traderNames, 'risk'] as const;
      const frozen = await Promise.all(names.map((n) => rd<boolean>(CONFIG, configAbi, 'frozen', [accountOf(n)])));
      const deltaActive = await rd<boolean>(CONFIG, configAbi, 'isTrader', [accountOf('delta')]);
      const list: AgentInfo[] = [];
      names.forEach((n, i) => {
        if (n === 'delta' && !deltaActive) return;
        list.push({
          name: n,
          ens: '', // ENS names are added later
          role: n === 'risk' ? 'co-signer' : 'trader',
          status: frozen[i] ? 'frozen' : 'active',
          model: '',
          account: accountOf(n),
          verified: false,
        });
      });

      // approval queue: tier-3 ops still Held and within their deadline
      const now = Math.floor(Date.now() / 1000);
      const first = nextOp > QUEUE_SCAN ? nextOp - QUEUE_SCAN : 1n;
      const ids: bigint[] = [];
      for (let i = first; i < nextOp; i++) ids.push(i);
      const ops = await Promise.all(ids.map((id) => getOp(id)));
      const held: LiveHeld[] = [];
      ops.forEach((op, i) => {
        if (op.status !== 1 || op.tier !== 3 || op.deadline <= now) return;
        held.push({
          type: 'TradeHeld', ts: op.deadline - Number(holdPeriod), opId: ids[i].toString(), agent: (nameOf(op.account) ?? shortAddr(op.account)) as AgentName,
          account: op.account, tier: 3, tokenIn: symbolOf(op.tokenIn), tokenOut: symbolOf(op.tokenOut),
          amountIn: fmtToken(op.amountIn, op.tokenIn), deadline: op.deadline,
          reason: 'Notional above T2: guardian approval required', op,
        });
      });
      held.reverse(); // newest first

      // pending rule change: newest queued id still pending
      let pr: Extract<KavachEvent, { type: 'RuleChangeQueued' }> | undefined;
      if (pending.length) {
        const id = pending.reduce((m, x) => (x > m ? x : m));
        const [key, data, eta] = await rd<readonly [Hex, Hex, bigint]>(CONFIG, configAbi, 'changes', [id]);
        const k = bytes32Text(key);
        pr = {
          type: 'RuleChangeQueued', ts: queuedAt.current.get(id.toString()) ?? now, key: k,
          oldValue: oldData.current.has(id.toString()) ? decodeRule(k, oldData.current.get(id.toString())!) : 'its current value',
          newValue: decodeRule(k, data), executableAt: Number(eta),
        };
      }

      if (stopped) return;
      setAgents(list);
      setQueue(held);
      setPendingRule(pr);
      setBound({
        status: 'ok', amount: fmtQuote(bnd[0]), windowHours: Number(window) / 3600, critical: bnd[1], paused,
        used, cap: cFleet, usedText: fmtQuote(used), capText: fmtQuote(cFleet), block,
      });
    }

    // Two independent failure domains: the bound/queue/agents (eth_call) and the event feed (eth_getLogs).
    let feedBusy = false; // a long backfill must not overlap the next poll
    async function run() {
      const state = readState().catch((err) => {
        console.error('[kavach] state read failed', err);
        if (!stopped) setBound((b) => (b.status === 'ok' ? b : { status: 'error' }));
      });
      const feed = feedBusy ? Promise.resolve() : (feedBusy = true, pollEvents()).then(
        () => !stopped && setFeedReconnecting(false),
        (err) => {
          console.error('[kavach] log feed failed, will retry', err);
          if (!stopped) setFeedReconnecting(true);
        },
      ).finally(() => { feedBusy = false; });
      await Promise.all([state, feed]);
    }

    run();
    const id = setInterval(run, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [tick]);

  return { events, agents, queue, pendingRule, bound, feedReconnecting, refresh };
}
