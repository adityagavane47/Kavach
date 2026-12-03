'use client';

import { useEffect, useMemo, useState } from 'react';
import type { AgentInfo, KavachEvent } from '@shared/events';
import { INITIAL_AGENTS, initialEvents, makeEvent, pendingRuleChange, unresolvedHolds } from './mock';

/** Mock data source. Emits one event every 2s. Swap for live Sepolia data later. */
export function useKavachFeed() {
  const [events, setEvents] = useState<KavachEvent[]>([]);

  useEffect(() => {
    // randomness is client-only to avoid hydration mismatch
    setEvents((prev) => (prev.length === 0 ? initialEvents() : prev));
    const id = setInterval(() => setEvents((prev) => [makeEvent(prev), ...prev].slice(0, 200)), 2000);
    return () => clearInterval(id);
  }, []);

  const agents: AgentInfo[] = useMemo(() => {
    const frozen = new Set(events.filter((e) => e.type === 'AgentFrozen').map((e) => (e as { agent: string }).agent));
    return INITIAL_AGENTS.map((a) => (frozen.has(a.name) ? { ...a, status: 'frozen' as const } : a));
  }, [events]);

  const queue = useMemo(() => unresolvedHolds(events).filter((h) => h.tier === 3), [events]);

  const pendingRule = useMemo(() => pendingRuleChange(events), [events]);

  return { events, agents, queue, pendingRule };
}

/** Current unix time in seconds, ticking every second (null until mounted). */
export function useNow(): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}
