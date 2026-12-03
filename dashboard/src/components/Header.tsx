'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { KavachEvent } from '@shared/events';
import { ASSUMPTIONS, BOUND } from '@/lib/bound';
import { SPRING } from '@/lib/motion';
import { navigateWithTransition } from '@/lib/viewTransition';
import { WalletButton } from './WalletButton';
import { PressButton } from './Press';

type Queued = Extract<KavachEvent, { type: 'RuleChangeQueued' }>;

export function Header({ pendingRule }: { pendingRule?: Queued }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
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
        className={`relative -mx-4 mt-8 max-w-3xl border-2 p-4 ${pendingRule ? 'border-oxblood' : 'border-transparent'}`}
        role={pendingRule ? 'alert' : undefined}
      >
        {/* one outward pulse when a rule change appears */}
        <AnimatePresence>
          {pendingRule && (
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

        <h1 className="text-t21">Max fleet loss, next {BOUND.windowHours}h</h1>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-6 gap-y-2">
          <span
            className="font-expanded w-fit text-t66 sm:text-t104"
            style={{ viewTransitionName: 'bound-number' } as React.CSSProperties}
          >
            {BOUND.amount} <span className="text-t33">{BOUND.token}</span>
          </span>
          <span className="flex items-center gap-2 text-settled">
            <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden>
              <path d="M3 10.5 8 15.5 17 5" fill="none" stroke="currentColor" strokeWidth="2.5" />
            </svg>
            Verified on-chain
          </span>
          <PressButton onClick={() => setOpen((o) => !o)} aria-expanded={open} className="underline underline-offset-4">
            Assumptions
          </PressButton>
        </div>

        <AnimatePresence initial={false}>
          {pendingRule && (
            <motion.p
              key="rule-warning"
              className="mt-3 text-oxblood"
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -16 }}
              transition={SPRING}
            >
              A rule change is waiting in the time-lock: {pendingRule.key} from {pendingRule.oldValue} to {pendingRule.newValue}.
              The bound above does not change unless it executes. The guardian can cancel it.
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
