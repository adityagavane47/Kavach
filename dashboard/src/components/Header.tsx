'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ASSUMPTIONS, BOUND } from '@/lib/bound';
import { etaCountdown, formatIst } from '@/lib/format';
import { SPRING } from '@/lib/motion';
import { classifyPendingRule } from '@/lib/ruleClassification';
import { useNow } from '@/lib/useKavachFeed';
import type { LiveBound, PendingRuleChange } from '@/lib/useLiveFeed';
import { useWalletRole, type WalletRole } from '@/lib/useWalletRole';
import { navigateWithTransition } from '@/lib/viewTransition';
import { PressButton } from './Press';
import { WalletButton } from './WalletButton';

const ROLE_BANNER_STYLE: Record<Exclude<WalletRole, 'disconnected'>, string> = {
  loading: 'border-l-2 border-steel pl-3 text-steel',
  guardian: 'border-l-2 border-settled pl-3 font-semibold text-settled',
  owner: 'border-l-2 border-brass bg-brass/10 py-1.5 pl-3 pr-3 text-ink',
  visitor: 'border-l-2 border-steel pl-3 text-steel',
};

/** `live` is set on the Sepolia path (Config.bound() + FleetCap); absent in ?mock=1. */
export function Header({
  pendingRule,
  live,
  feedReconnecting,
}: {
  pendingRule?: PendingRuleChange;
  live?: LiveBound;
  feedReconnecting?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [exposureNoteOpen, setExposureNoteOpen] = useState(false);
  const [spendFirstLoad, setSpendFirstLoad] = useState(true);
  const reduce = !!useReducedMotion();
  const now = useNow();
  const pathname = usePathname();
  const router = useRouter();
  const { role, banner } = useWalletRole();

  const amount = live ? (live.amount ?? '…') : BOUND.amount;
  const hours = live ? (live.windowHours ?? 24) : BOUND.windowHours;
  const critical = !!live?.critical;
  const classification = pendingRule
    ? classifyPendingRule(pendingRule, critical)
    : critical
      ? classifyPendingRule({ key: 'CRITICAL', oldValue: '', newValue: '' }, true)
      : null;

  const isRed = classification?.severity === 'red';
  const isAmber = classification?.severity === 'amber';
  const panelBorder = isRed ? 'border-oxblood' : isAmber ? 'border-brass' : 'border-transparent';

  const frac = live?.cap ? Math.min(1, Number((live.used ?? 0n) * 10000n / live.cap) / 10000) : 0;

  const etaText = pendingRule
    ? now != null && pendingRule.executableAt <= now
      ? 'Executable now'
      : now != null
        ? `Executable in ${etaCountdown(pendingRule.executableAt, now)} (${formatIst(pendingRule.executableAt)})`
        : `Executable at ${formatIst(pendingRule.executableAt)}`
    : '';

  return (
    <header className="border-b border-steel px-6 py-6 sm:px-12 lg:pl-24 lg:pr-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-6">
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
          <nav aria-label="Primary" className="flex items-center gap-5 text-t17">
            <Link
              href="/fleet"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                if (navigateWithTransition(router, '/fleet')) e.preventDefault();
              }}
              className={`underline-offset-4 hover:underline ${pathname === '/fleet' ? 'font-semibold underline' : 'text-steel hover:text-ink'}`}
            >
              Fleet
            </Link>
            <Link
              href="/docs"
              className={`underline-offset-4 hover:underline ${pathname === '/docs' ? 'font-semibold underline' : 'text-steel hover:text-ink'}`}
            >
              Docs
            </Link>
          </nav>
        </div>
        <WalletButton />
      </div>

      {role !== 'disconnected' && banner && (
        <div className={`mt-4 max-w-3xl text-t17 ${ROLE_BANNER_STYLE[role]}`} role="status">
          {banner}
        </div>
      )}

      {/* Bound panel. The border is always present (transparent) so nothing shifts when a warning appears. */}
      <div
        className={`relative -mx-4 mt-8 max-w-3xl border-2 p-4 ${panelBorder}`}
        role={isRed ? 'alert' : undefined}
      >
        {/* one outward pulse when a red rule change appears */}
        <AnimatePresence>
          {pendingRule && isRed && (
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
          {live?.paused && (
            <span className="bg-oxblood px-2 py-0.5 text-t17 font-semibold text-fog" role="status">
              Fleet paused
            </span>
          )}
          {feedReconnecting && (
            <span className="border border-steel px-2 py-0.5 text-t17 text-steel" role="status">
              Feed reconnecting
            </span>
          )}
          <PressButton onClick={() => setOpen((o) => !o)} aria-expanded={open} className="underline underline-offset-4">
            Assumptions
          </PressButton>
        </div>

        {live?.paused && (
          <div
            className="mt-4 border-l-4 border-oxblood bg-oxblood/10 px-3 py-2 text-oxblood"
            role="status"
          >
            <span className="font-semibold">Fleet paused:</span> trading and trade approvals are halted on-chain until
            a time-locked <code>UNPAUSE</code> executes.
          </div>
        )}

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
                className="h-full bg-brass"
                initial={reduce ? false : { width: '0%' }}
                animate={{ width: `${(frac * 100).toFixed(2)}%` }}
                transition={
                  reduce
                    ? { duration: 0 }
                    : { duration: spendFirstLoad ? 0.7 : 0.45, ease: [0.22, 1, 0.36, 1] }
                }
                onAnimationComplete={() => {
                  if (spendFirstLoad) setSpendFirstLoad(false);
                }}
              />
            </div>
          </div>
        )}

        {live?.status === 'ok' && (
          <div className="mt-4 max-w-xl">
            <div className="flex flex-wrap items-center gap-2">
              <p className="tnum">
                Market exposure (not included in the bound):{' '}
                <span className="font-semibold">
                  {live.marketExposureText != null ? `${live.marketExposureText} kUSDC` : '…'}
                </span>
              </p>
              <button
                type="button"
                onClick={() => setExposureNoteOpen((o) => !o)}
                aria-expanded={exposureNoteOpen}
                aria-label="About market exposure"
                title="The bound covers losses from trading through Kavach (slippage + fees). Price moves on held positions are separate, capped per agent by position caps (20,000 kUSDC / 5 kWETH)."
                className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-steel text-[13px] font-semibold text-steel hover:border-ink hover:text-ink"
              >
                ?
              </button>
            </div>
            {exposureNoteOpen && (
              <p className="mt-2 border-l-2 border-steel pl-3 text-steel">
                The bound covers losses from trading through Kavach (slippage + fees). Price moves on held positions are
                separate, capped per agent by position caps (20,000 kUSDC / 5 kWETH).
              </p>
            )}
          </div>
        )}

        <AnimatePresence initial={false}>
          {pendingRule && classification && (
            <motion.div
              key="rule-warning"
              role={isRed ? undefined : 'status'}
              className={
                isRed
                  ? 'tnum mt-3 border-l-2 border-oxblood pl-3 text-oxblood'
                  : isAmber
                    ? 'tnum mt-3 border-l-2 border-brass bg-brass/10 py-2 pl-3 pr-3 text-ink'
                    : 'tnum mt-3 border-l-2 border-steel pl-3 text-ink'
              }
              initial={{ opacity: 0, y: -16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -16 }}
              transition={SPRING}
            >
              <p>
                <span
                  className={
                    isRed
                      ? 'mr-2 inline-block bg-oxblood px-2 py-0.5 text-[15px] font-semibold text-fog'
                      : isAmber
                        ? 'mr-2 inline-block bg-brass px-2 py-0.5 text-[15px] font-semibold text-ink'
                        : 'mr-2 inline-block border border-steel px-2 py-0.5 text-[15px] font-semibold text-steel'
                  }
                >
                  {isRed ? 'Changes the loss bound' : isAmber ? 'Weakens assumption' : 'Neutral rule change'}
                </span>
                Pending rule change: <span className="font-semibold">{pendingRule.key}</span>{' '}
                {pendingRule.oldValue} → {pendingRule.newValue}.
              </p>
              <p className="mt-1">
                {classification.detail}
                {etaText ? ` ${etaText}.` : ''}
                {!isAmber ? ' The guardian can cancel.' : ''}
              </p>
            </motion.div>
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
