'use client';

import { motion } from 'motion/react';
import { SPRING } from '@/lib/motion';
import { FLEET_CAP, SPENT } from '@/lib/bound';

const fmt = (n: number) => n.toLocaleString('en-US');

/** Mock: SPENT later comes from FleetCap. The fill springs to its value on load (scaleX = transform only). */
export function SpendBar() {
  const frac = Math.min(1, SPENT / FLEET_CAP);
  return (
    <div className="mt-6 max-w-md">
      <p id="spend-label" className="tnum">
        Fleet spent {fmt(SPENT)} of {fmt(FLEET_CAP)} kUSDC today
      </p>
      <div
        className="mt-2 h-1.5 w-full overflow-hidden bg-steel"
        role="progressbar"
        aria-labelledby="spend-label"
        aria-valuemin={0}
        aria-valuemax={FLEET_CAP}
        aria-valuenow={SPENT}
      >
        <motion.div
          className="h-full origin-left bg-brass"
          initial={{ scaleX: 0 }}
          animate={{ scaleX: frac }}
          transition={SPRING}
        />
      </div>
    </div>
  );
}
