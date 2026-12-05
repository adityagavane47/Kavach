'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { KavachEvent } from '@shared/events';
import { buildFeedItems, etherscanTx, shortHash, timeAgo, TONE } from '@/lib/format';
import { SPRING } from '@/lib/motion';
import { useNow } from '@/lib/useKavachFeed';

export function ActivityFeed({
  events,
  hydrated = true,
  live = false,
  block,
}: {
  events: KavachEvent[];
  hydrated?: boolean;
  live?: boolean;
  block?: bigint;
}) {
  const now = useNow();
  const reduce = !!useReducedMotion();
  const visible = useMemo(() => buildFeedItems(events), [events]);

  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const [freshKeys, setFreshKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const keys = visible.map((item) => item.key);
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

  const blockStr = block != null ? block.toString() : null;

  return (
    <section aria-labelledby="feed-h">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="feed-h" className="text-t21">Activity</h2>
        {live && (
          <div className="flex items-center gap-2 text-[15px] text-steel" role="status">
            <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
              {!reduce && (
                <motion.span
                  className="absolute inset-0 rounded-full bg-settled"
                  animate={{ scale: [1, 1.9], opacity: [0.65, 0] }}
                  transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut' }}
                />
              )}
              <span className="relative inline-block h-2 w-2 rounded-full bg-settled" />
            </span>
            <span className="tnum">
              Live ·{' '}
              {blockStr ? (
                <>
                  block{' '}
                  <AnimatePresence mode="wait" initial={false}>
                    <motion.span
                      key={blockStr}
                      initial={reduce ? false : { opacity: 0.25 }}
                      animate={{ opacity: 1 }}
                      exit={reduce ? undefined : { opacity: 0.25 }}
                      transition={{ duration: 0.25 }}
                      className="inline-block"
                    >
                      {blockStr}
                    </motion.span>
                  </AnimatePresence>
                </>
              ) : (
                'syncing'
              )}
            </span>
          </div>
        )}
      </div>

      <ul className="mt-4">
        {visible.map((item, idx) => {
          const tone = TONE[item.tone];
          const isNew = !reduce && hydrated && primedRef.current && (!seenRef.current.has(item.key) || freshKeys.has(item.key));
          const isFirst = idx === 0;
          const isLast = idx === visible.length - 1;
          const railClass =
            isFirst && isLast
              ? 'hidden'
              : isFirst
                ? 'top-[1.35rem] bottom-0'
                : isLast
                  ? 'top-0 h-[1.35rem]'
                  : 'top-0 bottom-0';

          return (
            <motion.li
              key={item.key}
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
                      backgroundColor: { duration: 1.5, ease: 'easeOut' },
                    }
                  : { duration: 0 }
              }
              className="relative border-t border-steel py-3 pl-6 pr-2 last:border-b"
            >
              {/* Thin vertical rail connecting row dots */}
              <span aria-hidden className={`absolute left-[9px] w-px bg-steel/40 ${railClass}`} />
              <span
                aria-hidden
                className={`absolute left-[5px] top-[1.15rem] z-10 inline-block h-2.5 w-2.5 rounded-full ${tone.dot}`}
              />

              <div className="flex items-baseline justify-between gap-3">
                <span className={`font-semibold ${tone.text}`}>{item.title}</span>
                <span className="tnum shrink-0 text-steel">{timeAgo(item.ts, now)}</span>
              </div>
              <p className="mt-0.5">{item.detail}</p>
              {item.txHash && (
                <a href={etherscanTx(item.txHash)} target="_blank" rel="noreferrer" className="tnum text-steel underline underline-offset-4">
                  {shortHash(item.txHash)} on Etherscan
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
