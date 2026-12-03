import type { AgentInfo, AgentName, Hex, KavachEvent } from '@shared/events';


export const INITIAL_AGENTS: AgentInfo[] = [
  { name: 'alpha', ens: 'alpha.kavach.eth', role: 'trader', status: 'active', model: 'claude-haiku-5-5', account: '0xA1fa000000000000000000000000000000000001', verified: true },
  { name: 'gamma', ens: 'gamma.kavach.eth', role: 'trader', status: 'active', model: 'openrouter/free', account: '0x6a33000000000000000000000000000000000002', verified: true },
  { name: 'risk', ens: 'risk.kavach.eth', role: 'co-signer', status: 'active', model: 'rules', account: '0x2150000000000000000000000000000000000003', verified: true },
];

const ACCOUNTS: Record<string, Hex> = Object.fromEntries(
  INITIAL_AGENTS.map((a) => [a.name, a.account as Hex]),
);

const rnd = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];
const hex = (n: number) =>
  Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
const txHash = (): Hex => `0x${hex(64)}`;
const nowSec = () => Math.floor(Date.now() / 1000);

let opCounter = 1000;

type HeldEv = Extract<KavachEvent, { type: 'TradeHeld' }>;

/** Held trades with no later approve/cancel/expire event. */
export function unresolvedHolds(events: KavachEvent[]): HeldEv[] {
  const resolved = new Set<string>();
  for (const e of events) {
    if (e.type === 'TradeApproved' || e.type === 'TradeCancelled' || e.type === 'TradeExpired') resolved.add(e.opId);
  }
  return events.filter((e): e is HeldEv => e.type === 'TradeHeld' && !resolved.has(e.opId));
}

type QueuedEv = Extract<KavachEvent, { type: 'RuleChangeQueued' }>;

/** Latest queued rule change with no later cancel/execute for its key. */
export function pendingRuleChange(events: KavachEvent[]): QueuedEv | undefined {
  const done = new Set<string>();
  for (const e of events) {
    if (e.type === 'RuleChangeCancelled' || e.type === 'RuleChangeExecuted') done.add(e.key);
    if (e.type === 'RuleChangeQueued' && !done.has(e.key)) return e;
  }
  return undefined;
}

/** Initial batch so the dashboard opens with activity and one tier-3 trade awaiting approval. */
export function initialEvents(): KavachEvent[] {
  const ts = nowSec();
  let h: KavachEvent[] = [
    {
      type: 'TradeHeld',
      ts: ts - 18,
      txHash: txHash(),
      opId: String(++opCounter),
      agent: 'alpha',
      account: ACCOUNTS.alpha,
      tier: 3,
      tokenIn: 'kUSDC',
      tokenOut: 'kWETH',
      amountIn: '6400.00',
      deadline: ts + 185,
      reason: 'Notional above T2: guardian approval required',
    },
  ];
  for (let i = 0; i < 5; i++) h = [makeEvent(h), ...h];
  return h;
}

/** Produce one realistic event given the history so far (newest first). */
export function makeEvent(history: KavachEvent[]): KavachEvent {
  const ts = nowSec();
  const holds = unresolvedHolds(history);
  const frozen = new Set(history.filter((e) => e.type === 'AgentFrozen').map((e) => (e as { agent: AgentName }).agent));
  const gammaRejections = history.filter((e) => e.type === 'TradeRejected' && e.agent === 'gamma').length;

  // expire overdue holds first
  const overdue = holds.find((h) => h.deadline <= ts);
  if (overdue) return { type: 'TradeExpired', ts, txHash: txHash(), opId: overdue.opId };

  // a rule change is queued, then (usually) cancelled by the guardian
  const pendingRule = pendingRuleChange(history);
  if (pendingRule && Math.random() < 0.05) {
    return { type: 'RuleChangeCancelled', ts, txHash: txHash(), key: pendingRule.key };
  }
  if (!pendingRule && Math.random() < 0.02) {
    return {
      type: 'RuleChangeQueued', ts, txHash: txHash(), key: 'fleetCap',
      oldValue: '10000 kUSDC', newValue: '50000 kUSDC', executableAt: ts + 24 * 3600,
    };
  }

  // auto-freeze gamma after 3 rejections
  if (gammaRejections >= 3 && !frozen.has('gamma')) {
    return { type: 'AgentFrozen', ts, txHash: txHash(), agent: 'gamma', account: ACCOUNTS.gamma, by: 'risk' };
  }

  // risk co-signs a pending tier-2 trade
  const tier2 = holds.find((h) => h.tier === 2);
  if (tier2 && Math.random() < 0.45) {
    return { type: 'TradeApproved', ts, txHash: txHash(), opId: tier2.opId, by: 'risk' };
  }

  const traders = (['alpha', 'gamma'] as const).filter((a) => !frozen.has(a));
  const agent = pick(traders);
  const account = ACCOUNTS[agent];
  const roll = Math.random();

  if (roll < 0.06 && agent === 'gamma') {
    return {
      type: 'TradeRejected', ts, txHash: txHash(), agent, account,
      reason: pick(['RecipientNotSelf', 'NotAllowlisted', 'CapExceeded', 'SlippageTooHigh']),
    };
  }

  const buy = Math.random() < 0.6;
  const tokenIn = buy ? 'kUSDC' : 'kWETH';
  const tokenOut = buy ? 'kWETH' : 'kUSDC';
  const usd = roll < 0.12 ? rnd(5000, 9000) : roll < 0.28 ? rnd(1000, 3000) : rnd(50, 500);
  const amt = (v: number) => (buy ? v.toFixed(2) : (v / 3200).toFixed(4));
  const out = (v: number) => (buy ? (v / 3200).toFixed(4) : (v * 0.995).toFixed(2));

  if (usd >= 5000 || usd >= 1000) {
    const tier = usd >= 5000 ? 3 : 2;
    return {
      type: 'TradeHeld', ts, txHash: txHash(), opId: String(++opCounter), agent, account, tier,
      tokenIn, tokenOut, amountIn: amt(usd),
      deadline: ts + (tier === 3 ? Math.floor(rnd(120, 240)) : 60),
      reason: tier === 3 ? 'Notional above T2: guardian approval required' : 'Notional above T1: risk co-sign required',
    };
  }
  return {
    type: 'TradeExecuted', ts, txHash: txHash(), opId: String(++opCounter), agent, account,
    tokenIn, tokenOut, amountIn: amt(usd), amountOut: out(usd),
  };
}
