'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { KavachEvent } from '@shared/events';
import { describe, etherscanTx, eventKey, shortHash, timeAgo, toneOf, TONE } from '@/lib/format';
import { SPRING } from '@/lib/motion';
import { useNow } from '@/lib/useKavachFeed';

export function ActivityFeed({ events, hydrated = true }: { events: KavachEvent[]; hydrated?: boolean }) {
  const now = useNow();
  const reduce = !!useReducedMotion();
  const visible = useMemo(() => events.filter((e) => e.type !== 'AgentThought').slice(0, 60), [events]);

  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const [freshKeys, setFreshKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const keys = visible.map(eventKey);
    if (!hydrated) {
      for (const k of keys) seenRef.current.add(k);
      return;
    }
    if (!primedRef.current) {
      for (const k of keys) seenRef.current.add(k);
      primedRef.current = true;
      return;
    }

    const arrived: string[] = [];
    for (const k of keys) {
      if (!seenRef.current.has(k)) {
        seenRef.current.add(k);
        arrived.push(k);
      }
    }
    if (arrived.length === 0 || reduce) return;

    setFreshKeys((prev) => {
      const next = new Set(prev);
      for (const k of arrived) next.add(k);
      return next;
    });

    const id = window.setTimeout(() => {
      setFreshKeys((prev) => {
        const next = new Set(prev);
        for (const k of arrived) next.delete(k);
        return next;
      });
    }, 1500);
    return () => window.clearTimeout(id);
  }, [visible, hydrated, reduce]);

  return (
    <section aria-labelledby="feed-h">
      <h2 id="feed-h" className="text-t21">Activity</h2>
      <ul className="mt-4">
        {visible.map((e) => {
          const key = eventKey(e);
          const tone = TONE[toneOf(e)];
          const { title, detail } = describe(e);
          const isNew = !reduce && hydrated && primedRef.current && (!seenRef.current.has(key) || freshKeys.has(key));
          return (
            <motion.li
              key={key}
              layout={reduce ? false : 'position'}
              initial={isNew ? { opacity: 0, y: -20 } : false}
              animate={
                isNew
                  ? {
                      opacity: 1,
                      y: 0,
                      backgroundColor: ['rgba(168, 119, 42, 0.18)', 'rgba(168, 119, 42, 0)'],
                    }
                  : { opacity: 1, y: 0 }
              }
              transition={
                isNew
                  ? {
                      opacity: SPRING,
                      y: SPRING,
                      backgroundColor: { duration: 1.4, ease: 'easeOut' },
                    }
                  : { duration: 0 }
              }
              className="border-t border-steel px-2 -mx-2 py-3 last:border-b"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className={`flex items-center gap-2 font-semibold ${tone.text}`}>
                  <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
                  {title}
                </span>
                <span className="tnum shrink-0 text-steel">{timeAgo(e.ts, now)}</span>
              </div>
              <p className="mt-0.5">{detail}</p>
              {e.txHash && (
                <a href={etherscanTx(e.txHash)} target="_blank" rel="noreferrer" className="tnum text-steel underline underline-offset-4">
                  {shortHash(e.txHash)} on Etherscan
                </a>
              )}
            </motion.li>
          );
        })}
        {visible.length === 0 && <li className="text-steel">Waiting for events.</li>}
      </ul>
    </section>
  );
}
