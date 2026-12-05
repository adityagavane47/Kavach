'use client';

import { useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import type { BoundReads } from '@/lib/useBoundReads';

/** Live FleetCap.used() against Config.cFleet. Animates width from 0 on first load, then smooth transitions. */
export function SpendBar({ reads }: { reads: BoundReads }) {
  const reduce = !!useReducedMotion();
  const [firstLoad, setFirstLoad] = useState(true);

  if (reads.status !== 'ok' || !reads.cap) {
    return (
      <p className="mt-6 max-w-md text-steel" role="status">
        {reads.status === 'error' ? 'Fleet spend unavailable: could not read Sepolia.' : 'Reading fleet spend from Sepolia'}
      </p>
    );
  }
  const frac = Math.min(1, Number(((reads.used ?? 0n) * 10000n) / reads.cap) / 10000);
  const widthPct = `${(frac * 100).toFixed(2)}%`;

  return (
    <div className="mt-6 max-w-md">
      <p id="spend-label" className="tnum">
        Fleet spent {reads.usedText} of {reads.capText} kUSDC this window
      </p>
      <div
        className="mt-2 h-1.5 w-full overflow-hidden bg-steel"
        role="progressbar"
        aria-labelledby="spend-label"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(frac * 100)}
      >
        <motion.div
          className="h-full bg-brass"
          initial={reduce ? false : { width: '0%' }}
          animate={{ width: widthPct }}
          transition={
            reduce
              ? { duration: 0 }
              : { duration: firstLoad ? 0.7 : 0.45, ease: [0.22, 1, 0.36, 1] }
          }
          onAnimationComplete={() => {
            if (firstLoad) setFirstLoad(false);
          }}
        />
      </div>
    </div>
  );
}
