'use client';

import { motion } from 'motion/react';
import type { KavachEvent } from '@shared/events';
import { countdown } from '@/lib/format';
import { useNow } from '@/lib/useKavachFeed';
import { useSigner } from './WalletButton';
import { PressButton } from './Press';

type Held = Extract<KavachEvent, { type: 'TradeHeld' }>;

/** Circular countdown: remaining share of the hold window. Turns Oxblood in the last fifth. */
function CountdownRing({ h, now }: { h: Held; now: number | null }) {
  const total = Math.max(1, h.deadline - h.ts);
  const frac = now == null ? 1 : Math.min(1, Math.max(0, (h.deadline - now) / total));
  const color = frac < 0.2 ? '#8A2E37' : '#10222F';
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" className="-rotate-90" aria-hidden>
      <circle cx="16" cy="16" r="13" fill="none" stroke="#5C6E7B" strokeWidth="1.5" />
      <motion.circle
        cx="16"
        cy="16"
        r="13"
        fill="none"
        stroke={color}
        strokeWidth="3"
        initial={false}
        animate={{ pathLength: frac }}
        transition={{ duration: 1, ease: 'linear' }}
      />
    </svg>
  );
}

export function ApprovalQueue({ queue }: { queue: Held[] }) {
  const now = useNow();
  const { ready, hint } = useSigner();
  const btn = 'rounded-ctl px-4 py-2 text-t17 font-bold disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <section aria-labelledby="queue-h" className="flex flex-col">
      <h2 id="queue-h" className="text-t21">Approval queue ({queue.length})</h2>
      <ul className="mt-4">
        {queue.map((h) => (
          <li key={h.opId} className="border-t border-steel py-4 last:border-b">
            <div className="flex items-center justify-between gap-3">
              <span className="font-semibold">Op #{h.opId}, tier {h.tier}</span>
              <span className="flex items-center gap-2 tnum">
                {countdown(h.deadline, now)} left
                <CountdownRing h={h} now={now} />
              </span>
            </div>
            <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-y-1">
              <dt className="text-steel">Agent</dt><dd>{h.agent}.kavach.eth</dd>
              <dt className="text-steel">Amount</dt><dd className="tnum">{h.amountIn} {h.tokenIn}</dd>
              <dt className="text-steel">Swap</dt><dd>{h.tokenIn} for {h.tokenOut}</dd>
              <dt className="text-steel">Recipient</dt><dd className="text-settled">own account</dd>
            </dl>
            <div className="mt-3 flex gap-3">
              <PressButton
                disabled={!ready}
                onClick={() => console.log('[kavach] approve', { opId: h.opId })}
                className={`${btn} bg-brass text-ink`}
              >
                Approve
              </PressButton>
              <PressButton
                disabled={!ready}
                onClick={() => console.log('[kavach] cancel', { opId: h.opId })}
                className={`${btn} border border-ink`}
              >
                Cancel
              </PressButton>
            </div>
          </li>
        ))}
        {queue.length === 0 && <li className="text-steel">No trades are waiting for you.</li>}
      </ul>

      <div className="mt-8">
        <PressButton
          disabled={!ready}
          onClick={() => console.log('[kavach] pause fleet')}
          className={`${btn} w-full bg-oxblood py-3 text-fog`}
        >
          Pause fleet
        </PressButton>
        {hint && <p className="mt-2 text-steel">{hint} to sign as guardian.</p>}
      </div>
    </section>
  );
}
