export type RuleSeverity = 'red' | 'amber' | 'neutral';

export interface RuleClassification {
  severity: RuleSeverity;
  headline: string;
  detail: string;
}

export interface ClassifiableRule {
  key: string;
  oldValue: string;
  newValue: string;
  twapDecreased?: boolean;
}

const RED_KEYS = new Set(['C_FLEET', 'S_MAX_BPS', 'PAIR', 'fleetCap']);
const CRITICAL_KEYS = new Set(['ROUTER', 'TREASURY', 'OWNER', 'GUARDIAN']);

function parseSeconds(v: string): number | null {
  const m = /^(\d+)\s*s$/i.exec(v.trim());
  return m ? Number(m[1]) : null;
}

export function isTwapDecrease(rule: ClassifiableRule): boolean {
  if (rule.key !== 'TWAP_WINDOW') return false;
  if (typeof rule.twapDecreased === 'boolean') return rule.twapDecreased;
  const oldSec = parseSeconds(rule.oldValue);
  const newSec = parseSeconds(rule.newValue);
  return oldSec != null && newSec != null && newSec < oldSec;
}

/**
 * Security-review classification of pending Config rule changes:
 * - Red: C_FLEET, S_MAX_BPS, PAIR/fee, or Config.criticalChangePending() (ROUTER/TREASURY/OWNER/GUARDIAN)
 * - Amber: TWAP_WINDOW decrease (weakens the s_max assumption)
 * - Neutral: HOLD_PERIOD, THRESHOLDS, POSITION_CAP, adding a TRADER, etc.
 */
export function classifyPendingRule(rule: ClassifiableRule, criticalChangePending = false): RuleClassification {
  const isCriticalKey = CRITICAL_KEYS.has(rule.key);
  if (criticalChangePending || isCriticalKey || RED_KEYS.has(rule.key)) {
    const detail =
      criticalChangePending || isCriticalKey
        ? 'Changes the loss bound: a critical role, router, or treasury change is queued, so the bound above only holds if the guardian cancels it before it executes (Config.bound() already shows worst case for parameter changes).'
        : 'Changes the loss bound (Config.bound() above already shows worst case).';
    return {
      severity: 'red',
      headline: 'Changes the loss bound',
      detail,
    };
  }

  if (isTwapDecrease(rule)) {
    return {
      severity: 'amber',
      headline: 'Weakens an assumption behind the bound',
      detail:
        'Weakens an assumption behind the bound: a shorter TWAP window is easier to move, so the s_max guarantee is weaker. The guardian can cancel.',
    };
  }

  if (rule.key === 'UNPAUSE') {
    return {
      severity: 'neutral',
      headline: "Doesn't change the maximum loss.",
      detail: "Resumes trading after the guardian's pause. Doesn't change the maximum loss.",
    };
  }

  return {
    severity: 'neutral',
    headline: "Doesn't change the maximum loss.",
    detail: "Doesn't change the maximum loss.",
  };
}
