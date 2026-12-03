'use client';

import { useRef } from 'react';
import { motion } from 'motion/react';
import type { KavachEvent } from '@shared/events';
import { describe, etherscanTx, eventKey, shortHash, timeAgo, toneOf, TONE } from '@/lib/format';
import { SPRING } from '@/lib/motion';
import { useNow } from '@/lib/useKavachFeed';

export function ActivityFeed({ events }: { events: KavachEvent[] }) {
  const now = useNow();
  const visible = events.filter((e) => e.type !== 'AgentThought').slice(0, 60); // newest first
  // Items present on first paint don't animate; later arrivals spring in from the top once.
  const initial = useRef<Set<string> | null>(null);
  if (initial.current === null && visible.length > 0) initial.current = new Set(visible.map(eventKey));

  return (
    <section aria-labelledby="feed-h">
      <h2 id="feed-h" className="text-t21">Activity</h2>
      <ul className="mt-4">
        {visible.map((e) => {
          const key = eventKey(e);
          const tone = TONE[toneOf(e)];
          const { title, detail } = describe(e);
          const isNew = initial.current !== null && !initial.current.has(key);
          return (
            <motion.li
              key={key}
              layout="position"
              initial={isNew ? { opacity: 0, y: -24 } : false}
              animate={{ opacity: 1, y: 0 }}
              transition={SPRING}
              className="border-t border-steel py-3 last:border-b"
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
