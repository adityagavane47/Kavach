/**
 * Contract events -> shared/events.ts types, appended to agents/events.jsonl for the dashboard.
 * Watches BOTH KavachRouter and Config (Config emits freeze/pause/rule-change events, not the router).
 * One poller feeds the file and any in-process subscribers (risk).
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { decodeEventLog, formatUnits, hexToString, type Address, type Hex, type Log } from 'viem';
import type { AgentName, KavachEvent } from '../../shared/events.js';
import { Chain, CONFIG_ABI, ROUTER_ABI } from './chain.js';
import { agentOfAccount, type KavachConfig } from './config.js';

export type Emit = (e: KavachEvent, raw?: DecodedLog) => void | Promise<void>;

export interface DecodedLog {
  source: 'router' | 'config';
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  blockTimestamp: number;
  txHash: Hex;
  logIndex: number;
}

const b32 = (h: Hex): string => hexToString(h, { size: 32 }).replace(/\0+$/g, '');

export class EventFeed {
  private cursor: bigint | undefined;
  private subs: Emit[] = [];
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private inflight: Promise<unknown>[] = [];

  constructor(
    private readonly cfg: KavachConfig,
    private readonly chain: Chain,
    private readonly file: string = cfg.eventsFile
  ) {
    mkdirSync(dirname(file), { recursive: true });
  }

  subscribe(fn: Emit): void {
    this.subs.push(fn);
  }

  /** Write one event (also used by agents for AgentThought etc.). */
  emit(e: KavachEvent, raw?: DecodedLog): void {
    appendFileSync(this.file, JSON.stringify(e) + '\n');
    for (const s of this.subs) {
      try {
        const r = s(e, raw);
        if (r) this.inflight.push(r.catch((err) => console.error('[events] subscriber failed:', (err as Error).message)));
      } catch (err) {
        console.error('[events] subscriber failed:', (err as Error).message);
      }
    }
  }

  thought(agent: AgentName, text: string): void {
    this.emit({ type: 'AgentThought', ts: Math.floor(Date.now() / 1000), agent, text: text.slice(0, 500) });
  }

  /** Start following from `fromBlock` (default: the current head, so no replay). */
  async start(fromBlock?: bigint): Promise<void> {
    this.cursor = fromBlock ?? (await this.chain.client.getBlockNumber({ cacheTime: 0 })) + 1n;
    this.timer = setInterval(() => void this.poll().catch((e) => console.error('[events] poll:', (e as Error).message)), this.cfg.pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Fetch + map everything since the cursor. Safe to call manually (tests do). */
  async poll(): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    try {
      const head = await this.chain.client.getBlockNumber({ cacheTime: 0 });
      if (this.cursor === undefined) this.cursor = head + 1n;
      if (head < this.cursor) return 0;
      const from = this.cursor;
      const [rl, cl] = await Promise.all([
        this.chain.client.getLogs({ address: this.cfg.addresses.router, fromBlock: from, toBlock: head }),
        this.chain.client.getLogs({ address: this.cfg.addresses.config, fromBlock: from, toBlock: head }),
      ]);
      const all: [Log, 'router' | 'config'][] = [
        ...rl.map((l) => [l, 'router'] as [Log, 'router']),
        ...cl.map((l) => [l, 'config'] as [Log, 'config']),
      ];
      all.sort((a, b) => Number(a[0].blockNumber! - b[0].blockNumber!) || a[0].logIndex! - b[0].logIndex!);
      const tsCache = new Map<bigint, number>();
      let n = 0;
      for (const [log, source] of all) {
        let ts = tsCache.get(log.blockNumber!);
        if (ts === undefined) {
          ts = Number((await this.chain.client.getBlock({ blockNumber: log.blockNumber! })).timestamp);
          tsCache.set(log.blockNumber!, ts);
        }
        let dec;
        try {
          dec = decodeEventLog({ abi: source === 'router' ? ROUTER_ABI : CONFIG_ABI, data: log.data, topics: log.topics });
        } catch {
          continue; // an event we have no ABI for
        }
        const raw: DecodedLog = {
          source,
          eventName: String(dec.eventName),
          args: (dec.args ?? {}) as Record<string, unknown>,
          blockNumber: log.blockNumber!,
          blockTimestamp: ts,
          txHash: log.transactionHash!,
          logIndex: log.logIndex!,
        };
        const mapped = await this.map(raw);
        if (mapped) {
          this.emit(mapped, raw);
          n++;
        }
      }
      this.cursor = head + 1n;
      // Let subscribers (risk) finish their on-chain reactions before the next poll.
      const pending = this.inflight;
      this.inflight = [];
      await Promise.all(pending);
      return n;
    } finally {
      this.ticking = false;
    }
  }

  // ---- mapping --------------------------------------------------------------------------------------

  private sym(token: Address): string {
    const { kUSDC, kWETH } = this.cfg.tokens;
    if (token.toLowerCase() === kUSDC.address.toLowerCase()) return kUSDC.symbol;
    if (token.toLowerCase() === kWETH.address.toLowerCase()) return kWETH.symbol;
    return token;
  }
  private fmt(token: Address, v: bigint): string {
    const { kUSDC, kWETH } = this.cfg.tokens;
    const dec = token.toLowerCase() === kWETH.address.toLowerCase() ? kWETH.decimals : kUSDC.decimals;
    return formatUnits(v, dec);
  }
  private who(a: Address): AgentName {
    return agentOfAccount(this.cfg, a) ?? 'alpha';
  }
  private by(a: Address): 'risk' | 'guardian' {
    return a.toLowerCase() === this.cfg.addresses.guardian.toLowerCase() ? 'guardian' : 'risk';
  }
  /** AgentFrozen.by: the router itself means the on-chain auto-freeze after 3 rejections. */
  private freezer(a: Address): 'risk' | 'guardian' | 'router' {
    return a.toLowerCase() === this.cfg.addresses.router.toLowerCase() ? 'router' : this.by(a);
  }

  private async map(r: DecodedLog): Promise<KavachEvent | undefined> {
    const base = { ts: r.blockTimestamp, txHash: r.txHash };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const a: any = r.args;
    switch (r.eventName) {
      case 'TradeExecuted': {
        const op = await this.chain.getOp(a.opId);
        return {
          ...base,
          type: 'TradeExecuted',
          opId: String(a.opId),
          agent: this.who(a.account),
          account: a.account,
          tokenIn: this.sym(op.tokenIn),
          tokenOut: this.sym(op.tokenOut),
          amountIn: this.fmt(op.tokenIn, a.amountIn),
          amountOut: this.fmt(op.tokenOut, a.amountOut),
        };
      }
      case 'TradeHeld': {
        const op = await this.chain.getOp(a.opId);
        const tier = Number(a.tier) as 2 | 3;
        return {
          ...base,
          type: 'TradeHeld',
          opId: String(a.opId),
          agent: this.who(a.account),
          account: a.account,
          tier,
          tokenIn: this.sym(op.tokenIn),
          tokenOut: this.sym(op.tokenOut),
          amountIn: this.fmt(op.tokenIn, op.amountIn),
          deadline: Number(a.deadline),
          reason: tier === 2 ? 'notional above T1: held for the risk co-signer' : 'notional above T2: held for the guardian',
        };
      }
      case 'TradeApproved':
        return { ...base, type: 'TradeApproved', opId: String(a.opId), by: this.by(a.by) };
      case 'TradeCancelled':
        return { ...base, type: 'TradeCancelled', opId: String(a.opId), by: 'guardian' };
      case 'TradeExpired':
        return { ...base, type: 'TradeExpired', opId: String(a.opId) };
      case 'TradeRejected':
        return { ...base, type: 'TradeRejected', agent: this.who(a.account), account: a.account, reason: b32(a.reason) };
      case 'AgentFrozen':
        return { ...base, type: 'AgentFrozen', agent: this.who(a.account), account: a.account, by: this.freezer(a.by) };
      case 'AgentActivated': {
        const agent = this.who(a.account);
        return { ...base, type: 'AgentSpawned', agent, account: a.account, ens: `${agent}.${this.cfg.ensRoot}` };
      }
      case 'FundsRecalled':
        return {
          ...base,
          type: 'FundsRecalled',
          agent: this.who(a.account),
          account: a.account,
          token: this.sym(a.token),
          amount: this.fmt(a.token, a.amount),
        };
      case 'FleetPaused':
        return { ...base, type: 'FleetPaused' };
      case 'BoundUpdated':
        return { ...base, type: 'BoundUpdated', bound: formatUnits(a.bound, 6), token: 'kUSDC', windowHours: 24 };
      case 'RuleChangeQueued':
        return {
          ...base,
          type: 'RuleChangeQueued',
          key: b32(a.key),
          oldValue: this.ruleValue(b32(a.key), a.oldData),
          newValue: this.ruleValue(b32(a.key), a.newData),
          executableAt: Number(a.eta),
        };
      case 'RuleChangeCancelled':
        return { ...base, type: 'RuleChangeCancelled', key: b32(a.key) };
      case 'RuleChangeExecuted':
        return { ...base, type: 'RuleChangeExecuted', key: b32(a.key), newValue: this.ruleValue(b32(a.key), a.newData) };
      default:
        return undefined; // AgentUnfrozen, FleetUnpaused, FleetCapConsumed...: no shared type
    }
  }

  /** Human string for a Config rule payload. Money values print as whole kUSDC. */
  private ruleValue(key: string, data: Hex): string {
    if (!data || data === '0x') return '';
    try {
      const w = (i: number) => BigInt('0x' + data.slice(2 + i * 64, 2 + (i + 1) * 64));
      switch (key) {
        case 'C_FLEET':
          return `${formatUnits(w(0), 6)} kUSDC`;
        case 'THRESHOLDS':
          return `T1 ${formatUnits(w(0), 6)} / T2 ${formatUnits(w(1), 6)} kUSDC`;
        case 'S_MAX_BPS':
          return `${w(0)} bps`;
        case 'TWAP_WINDOW':
        case 'HOLD_PERIOD':
          return `${w(0)} s`;
        default:
          return data;
      }
    } catch {
      return data;
    }
  }
}
