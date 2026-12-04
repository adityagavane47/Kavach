'use client';

import { motion } from 'motion/react';
import { SPRING } from '@/lib/motion';
import type { BoundReads } from '@/lib/useBoundReads';

/** Live FleetCap.used() against Config.cFleet. The fill springs to its value (scaleX = transform only). */
export function SpendBar({ reads }: { reads: BoundReads }) {
  if (reads.status !== 'ok' || !reads.cap) {
    return (
      <p className="mt-6 max-w-md text-steel" role="status">
        {reads.status === 'error' ? 'Fleet spend unavailable: could not read Sepolia.' : 'Reading fleet spend from Sepolia'}
      </p>
    );
  }
  const frac = Math.min(1, Number(((reads.used ?? 0n) * 10000n) / reads.cap) / 10000);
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
        <motion.div className="h-full origin-left bg-brass" initial={{ scaleX: 0 }} animate={{ scaleX: frac }} transition={SPRING} />
      </div>
    </div>
  );
}
