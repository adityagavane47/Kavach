'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { KavachEvent } from '@shared/events';
import { ASSUMPTIONS, BOUND } from '@/lib/bound';
import { etaCountdown, formatIst } from '@/lib/format';
import { SPRING } from '@/lib/motion';
import { useNow } from '@/lib/useKavachFeed';
import { navigateWithTransition } from '@/lib/viewTransition';
import type { LiveBound } from '@/lib/useLiveFeed';
import { WalletButton } from './WalletButton';
import { PressButton } from './Press';

type Queued = Extract<KavachEvent, { type: 'RuleChangeQueued' }>;

const BOUND_KEYS = new Set(['C_FLEET', 'S_MAX_BPS', 'PAIR']);

/** `live` is set on the Sepolia path (Config.bound() + FleetCap); absent in ?mock=1. */
export function Header({ pendingRule, live, feedReconnecting }: { pendingRule?: Queued; live?: LiveBound; feedReconnecting?: boolean }) {
  const [open, setOpen] = useState(false);
  const now = useNow();
  const amount = live ? (live.amount ?? '…') : BOUND.amount;
  const hours = live ? (live.windowHours ?? 24) : BOUND.windowHours;
  const critical = live ? !!live.critical && !!pendingRule : !!pendingRule;
  const frac = live?.cap ? Math.min(1, Number((live.used ?? 0n) * 10000n / live.cap) / 10000) : 0;
  const router = useRouter();

  const etaText = pendingRule
    ? now != null && pendingRule.executableAt <= now
      ? 'Executable now'
      : now != null
        ? `Executable in ${etaCountdown(pendingRule.executableAt, now)} (${formatIst(pendingRule.executableAt)})`
        : `Executable at ${formatIst(pendingRule.executableAt)}`
    : '';
  return (
    <header className="border-b border-steel px-6 py-6 sm:px-12 lg:pl-24 lg:pr-12">
      <div className="flex items-center justify-between gap-4">
        <Link
          href="/"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            if (navigateWithTransition(router, '/')) e.preventDefault();
          }}
          className="font-expanded text-t21"
        >
          Kavach
        </Link>
        <WalletButton />
      </div>

      {/* Bound panel. The border is always present (transparent) so nothing shifts when a warning appears. */}
      <div
        className={`relative -mx-4 mt-8 max-w-3xl border-2 p-4 ${critical ? 'border-oxblood' : 'border-transparent'}`}
        role={critical ? 'alert' : undefined}
      >
        {/* one outward pulse when a critical rule change appears */}
        <AnimatePresence>
          {pendingRule && critical && (
            <motion.span
              key={`${pendingRule.key}-${pendingRule.ts}`}
              aria-hidden
              className="pointer-events-none absolute -inset-0.5 border-2 border-oxblood"
              initial={{ scale: 1, opacity: 0.9 }}
              animate={{ scale: 1.04, opacity: 0 }}
              transition={{ duration: 0.9, ease: 'easeOut' }}
            />
          )}
        </AnimatePresence>

        <h1 className="text-t21">Max fleet loss, next {hours}h</h1>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <span
            className="font-expanded w-fit text-t66 sm:text-t104"
            style={{ viewTransitionName: 'bound-number' } as React.CSSProperties}
          >
            {amount} <span className="text-t33">{BOUND.token}</span>
          </span>
          {(!live || live.status === 'ok') && (
            <span className="flex items-center gap-2 text-settled">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
                <path d="M3 10.5 8 15.5 17 5" fill="none" stroke="currentColor" strokeWidth="2.5" />
              </svg>
              {live ? `Read from Config.bound(), block ${live.block}` : 'Verified on-chain'}
            </span>
          )}
          {live?.status === 'loading' && <span className="text-steel">Reading Sepolia</span>}
          {live?.status === 'error' && <span className="text-oxblood">Could not reach Sepolia RPC. This number is not verified.</span>}
          {live?.paused && <span className="font-semibold text-oxblood">Fleet paused</span>}
          {feedReconnecting && (
            <span className="border border-steel px-2 py-0.5 text-t17 text-steel" role="status">
              Feed reconnecting
            </span>
          )}
          <PressButton onClick={() => setOpen((o) => !o)} aria-expanded={open} className="underline underline-offset-4">
            Assumptions
          </PressButton>
        </div>

        {live?.status === 'ok' && live.cap != null && (
          <div className="mt-4 max-w-md">
            <p id="cap-label" className="tnum">
              Fleet spent {live.usedText} of {live.capText} kUSDC this window
            </p>
            <div
              className="mt-2 h-1.5 w-full overflow-hidden bg-steel"
              role="progressbar"
              aria-labelledby="cap-label"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(frac * 100)}
            >
              <motion.div
                className="h-full origin-left bg-brass"
                initial={false}
                animate={{ scaleX: frac }}
                transition={SPRING}
              />
            </div>
          </div>
        )}

        <AnimatePresence initial={false}>
          {pendingRule && (
            <motion.p
              key="rule-warning"
              role={critical ? undefined : 'status'}
              className={
                critical
                  ? 'tnum mt-3 text-oxblood'
                  : 'tnum mt-3 border-l-2 border-steel pl-3 text-ink'
              }
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -16 }}
              transition={SPRING}
            >
              {!live ? (
                <>
                  A rule change is waiting in the time-lock: {pendingRule.key} from {pendingRule.oldValue} to {pendingRule.newValue}.
                  {' '}The bound above does not change unless it executes. {etaText}. The guardian can cancel it.
                </>
              ) : critical ? (
                <>
                  A rule change is waiting in the time-lock: {pendingRule.key} {pendingRule.oldValue} → {pendingRule.newValue}.
                  {' '}It would replace the router, treasury, owner or guardian, so the bound above only holds if the guardian cancels it before it executes.
                  {' '}{etaText}. The guardian can cancel it.
                </>
              ) : (
                <>
                  Rule change in time-lock: {pendingRule.key} {pendingRule.oldValue} → {pendingRule.newValue}.
                  {' '}{BOUND_KEYS.has(pendingRule.key) ? 'Already reflected in the loss bound above.' : "Doesn't affect the loss bound."}
                  {' '}{etaText}. The guardian can cancel it.
                </>
              )}
            </motion.p>
          )}
        </AnimatePresence>

        {open && (
          <ol className="mt-4 list-decimal space-y-1 border-t border-steel pt-4 pl-6">
            {ASSUMPTIONS.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
        )}
      </div>
    </header>
  );
}
