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

/** Palette only: Settled = executed, Oxblood = rejected, Ink = held (awaiting a human), Steel = frozen/fired/other. */
export type Tone = 'settled' | 'ink' | 'oxblood' | 'steel';

export const TONE: Record<Tone, { text: string; dot: string }> = {
  settled: { text: 'text-settled', dot: 'bg-settled' },
  ink: { text: 'text-ink', dot: 'border-2 border-ink bg-transparent' },
  oxblood: { text: 'text-oxblood', dot: 'bg-oxblood' },
  steel: { text: 'text-steel', dot: 'bg-steel' },
};

export function toneOf(e: KavachEvent): Tone {
  switch (e.type) {
    case 'TradeExecuted':
    case 'TradeApproved':
    case 'AgentSpawned':
      return 'settled';
    case 'TradeHeld':
    case 'RuleChangeQueued':
      return 'ink';
    case 'TradeRejected':
    case 'AttackBlocked':
    case 'TradeCancelled':
    case 'TradeExpired':
    case 'RuleChangeCancelled':
      return 'oxblood';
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
