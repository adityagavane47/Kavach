import type { KavachEvent } from '@shared/events';

export const etherscanTx = (hash: string) => `https://sepolia.etherscan.io/tx/${hash}`;
export const shortHash = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`;
/** Stable key for an event (events carry no id). */
export const eventKey = (e: KavachEvent) => (e.txHash ? `${e.txHash}:${JSON.stringify(e)}` : JSON.stringify(e));

export function timeAgo(ts: number, now: number | null): string {
  if (now == null) return '';
  const d = Math.max(0, now - ts);
  if (d < 60) return `${d}s ago`;
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  return `${Math.floor(d / 3600)}h ago`;
}

export function countdown(deadline: number, now: number | null): string {
  if (now == null) return '--:--';
  const d = deadline - now;
  if (d <= 0) return 'expired';
  return `${String(Math.floor(d / 60)).padStart(2, '0')}:${String(d % 60).padStart(2, '0')}`;
}

/** Live countdown for multi-hour time-locks (e.g. "23h 01m 05s"), or "Executable now" once passed. */
export function etaCountdown(eta: number, now: number | null): string {
  if (now == null) return '--';
  const d = eta - now;
  if (d <= 0) return 'Executable now';
  const h = Math.floor(d / 3600);
  const m = Math.floor((d % 3600) / 60);
  const s = d % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

export function formatIst(tsSec: number): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(tsSec * 1000));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('day')} ${get('month')}, ${get('hour')}:${get('minute')} IST`;
}

/**
 * Category tones:
 * - settled (green): executed
 * - brass: held / approved-pending
 * - oxblood: rejected / blocked / frozen / paused
 * - steel: admin / rule changes
 */
export type Tone = 'settled' | 'brass' | 'oxblood' | 'steel';

export const TONE: Record<Tone, { text: string; dot: string }> = {
  settled: { text: 'text-settled', dot: 'bg-settled' },
  brass: { text: 'text-brass', dot: 'bg-brass' },
  oxblood: { text: 'text-oxblood', dot: 'bg-oxblood' },
  steel: { text: 'text-steel', dot: 'bg-steel' },
};

export function toneOf(e: KavachEvent): Tone {
  switch (e.type) {
    case 'TradeExecuted':
      return 'settled';
    case 'TradeHeld':
    case 'TradeApproved':
      return 'brass';
    case 'TradeRejected':
    case 'AttackBlocked':
    case 'TradeCancelled':
    case 'TradeExpired':
    case 'AgentFrozen':
    case 'FleetPaused':
      return 'oxblood';
    case 'RuleChangeQueued':
    case 'RuleChangeCancelled':
    case 'RuleChangeExecuted':
    case 'BoundUpdated':
    case 'FundsRecalled':
    case 'AgentFired':
    case 'AgentSpawned':
    default:
      return 'steel';
  }
}

export function describe(e: KavachEvent): { title: string; detail: string } {
  switch (e.type) {
    case 'TradeExecuted':
      return { title: `${e.agent} executed`, detail: `${e.amountIn} ${e.tokenIn} for ${e.amountOut} ${e.tokenOut}` };
    case 'TradeHeld':
      return { title: `${e.agent} held, tier ${e.tier}`, detail: `${e.amountIn} ${e.tokenIn} for ${e.tokenOut}. ${e.reason}` };
    case 'TradeApproved':
      return { title: `Op #${e.opId} approved`, detail: `by ${e.by}` };
    case 'TradeCancelled':
      return { title: `Op #${e.opId} cancelled`, detail: `by ${e.by}` };
    case 'TradeExpired':
      return { title: `Op #${e.opId} expired`, detail: 'Never executed' };
    case 'TradeRejected':
      return { title: `${e.agent} rejected`, detail: e.reason };
    case 'AgentFrozen':
      return { title: `${e.agent} frozen`, detail: `by ${e.by}` };
    case 'FundsRecalled':
      return { title: `${e.agent} funds recalled`, detail: `${e.amount} ${e.token}` };
    case 'AgentFired':
      return { title: `${e.agent} fired`, detail: e.ens };
    case 'AgentSpawned':
      return { title: `${e.agent} spawned`, detail: e.ens };
    case 'RuleChangeQueued':
      return { title: 'Rule change queued', detail: `${e.key}: ${e.oldValue} to ${e.newValue}` };
    case 'RuleChangeCancelled':
      return { title: 'Rule change cancelled', detail: e.key };
    case 'RuleChangeExecuted':
      return { title: 'Rule change executed', detail: `${e.key} is now ${e.newValue}` };
    case 'FleetPaused':
      return { title: 'Fleet paused', detail: 'by the guardian' };
    case 'BoundUpdated':
      return { title: 'Bound updated', detail: `${e.bound} ${e.token} per ${e.windowHours} hours` };
    case 'AttackBlocked':
      return { title: `${e.agent} blocked by Bloxchain RBAC`, detail: `${e.attack} → ${e.reason}` };
    case 'AgentThought':
      return { title: `${e.agent} thinks`, detail: e.text };
  }
}

export interface FeedItem {
  key: string;
  ts: number;
  txHash?: string;
  title: string;
  detail: string;
  tone: Tone;
}

const PRIORITY: Record<KavachEvent['type'], number> = {
  TradeExecuted: 100,
  AttackBlocked: 95,
  TradeRejected: 90,
  AgentFrozen: 85,
  FleetPaused: 80,
  TradeCancelled: 75,
  TradeExpired: 70,
  TradeHeld: 65,
  TradeApproved: 60,
  RuleChangeExecuted: 55,
  RuleChangeCancelled: 50,
  RuleChangeQueued: 45,
  FundsRecalled: 40,
  AgentSpawned: 35,
  AgentFired: 30,
  BoundUpdated: 10,
  AgentThought: 0,
};

/**
 * Merge events from the same transaction into one feed row and suppress redundant
 * BoundUpdated rows unless the bound value actually changed vs the previous BoundUpdated.
 */
export function buildFeedItems(events: KavachEvent[]): FeedItem[] {
  const visible = events.filter((e) => e.type !== 'AgentThought');
  // Chronological (oldest first) so we can track previous BoundUpdated value accurately.
  const chrono = [...visible].sort((a, b) => a.ts - b.ts);

  const groups: { key: string; ts: number; txHash?: string; items: KavachEvent[] }[] = [];
  const byTx = new Map<string, (typeof groups)[number]>();

  for (const ev of chrono) {
    if (ev.txHash) {
      const existing = byTx.get(ev.txHash);
      if (existing) {
        existing.items.push(ev);
        continue;
      }
      const g = { key: ev.txHash, ts: ev.ts, txHash: ev.txHash, items: [ev] };
      byTx.set(ev.txHash, g);
      groups.push(g);
    } else {
      groups.push({ key: eventKey(ev), ts: ev.ts, items: [ev] });
    }
  }

  let prevBound: string | null = null;
  const out: FeedItem[] = [];

  for (const g of groups) {
    const items = g.items;
    const boundEv = items.find((x): x is Extract<KavachEvent, { type: 'BoundUpdated' }> => x.type === 'BoundUpdated');
    const prevBoundBeforeTx = prevBound;
    const boundChanged = boundEv != null && prevBoundBeforeTx != null && prevBoundBeforeTx !== boundEv.bound;
    if (boundEv) prevBound = boundEv.bound;

    // Standalone BoundUpdated: show only when the bound value actually changed vs previous BoundUpdated.
    if (items.length === 1 && boundEv) {
      if (!boundChanged) continue;
      out.push({
        key: `${g.key}:bound:${boundEv.bound}`,
        ts: g.ts,
        txHash: g.txHash,
        title: 'Bound updated',
        detail: `${prevBoundBeforeTx} → ${boundEv.bound} ${boundEv.token}`,
        tone: 'steel',
      });
      continue;
    }

    // TradeApproved + TradeExecuted in the same tx (KavachRouter.approve)
    const approved = items.find((x): x is Extract<KavachEvent, { type: 'TradeApproved' }> => x.type === 'TradeApproved');
    const executed = items.find((x): x is Extract<KavachEvent, { type: 'TradeExecuted' }> => x.type === 'TradeExecuted');
    if (approved && executed) {
      out.push({
        key: g.key,
        ts: g.ts,
        txHash: g.txHash,
        title: `Op #${executed.opId} approved & executed`,
        detail: `${executed.agent} swapped ${executed.amountIn} ${executed.tokenIn} for ${executed.amountOut} ${executed.tokenOut} (by ${approved.by})`,
        tone: 'settled',
      });
      continue;
    }

    // TradeRejected + AgentFrozen in the same tx (3-strikes auto-freeze)
    const rejected = items.find((x): x is Extract<KavachEvent, { type: 'TradeRejected' }> => x.type === 'TradeRejected');
    const frozen = items.find((x): x is Extract<KavachEvent, { type: 'AgentFrozen' }> => x.type === 'AgentFrozen');
    if (rejected && frozen) {
      out.push({
        key: g.key,
        ts: g.ts,
        txHash: g.txHash,
        title: `${rejected.agent} rejected & frozen`,
        detail: `${rejected.reason} (frozen by ${frozen.by})`,
        tone: 'oxblood',
      });
      continue;
    }

    // Pick primary event (highest priority) and fold non-BoundUpdated companion details if any.
    const sorted = [...items].sort((a, b) => PRIORITY[b.type] - PRIORITY[a.type]);
    const primary = sorted[0]!;
    const base = describe(primary);
    const extras = sorted
      .slice(1)
      .filter((x) => x.type !== 'BoundUpdated')
      .map((x) => {
        const d = describe(x);
        return `${d.title}: ${d.detail}`;
      });
    if (boundChanged && boundEv) {
      extras.push(`bound ${prevBoundBeforeTx} → ${boundEv.bound} ${boundEv.token}`);
    }

    out.push({
      key: g.key,
      ts: g.ts,
      txHash: g.txHash,
      title: base.title,
      detail: extras.length ? `${base.detail} (${extras.join('; ')})` : base.detail,
      tone: toneOf(primary),
    });
  }

  return out.reverse().slice(0, 60);
}
