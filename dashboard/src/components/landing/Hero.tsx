'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useBoundReads } from '@/lib/useBoundReads';
import { BOUND } from '@/lib/bound';
import { navigateWithTransition } from '@/lib/viewTransition';
import { Ceiling } from './Ceiling';
import { OpenFleetLink } from './OpenFleetLink';
import { SpendBar } from './SpendBar';

export function Hero() {
  // Live from Config.bound() and FleetCap on Sepolia. Nothing here is hard-coded.
  const r = useBoundReads();
  const router = useRouter();
  const amount = r.status === 'ok' ? r.amount! : r.status === 'error' ? 'unavailable' : '…';
  const hours = r.windowHours ?? BOUND.windowHours;
  return (
    <section className="px-6 pb-20 pt-8 sm:px-12 lg:pl-24 lg:pr-12">
      <header className="flex flex-wrap items-baseline justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-6">
          <Link href="/" className="font-expanded text-t21">
            Kavach
          </Link>
          <nav aria-label="Primary" className="flex items-center gap-5 text-t17">
            <Link
              href="/fleet"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                if (navigateWithTransition(router, '/fleet')) e.preventDefault();
              }}
              className="text-steel underline-offset-4 hover:text-ink hover:underline"
            >
              Fleet
            </Link>
            <Link href="/docs" className="text-steel underline-offset-4 hover:text-ink hover:underline">
              Docs
            </Link>
          </nav>
        </div>
      </header>
      <div className="mt-12 grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-8">
        <div className="min-w-0 lg:col-span-6">
          <h1 className="font-expanded text-t33 md:text-t42">
            Your agents can be hacked. Your treasury still can&apos;t lose more than this.
          </h1>
          {/* Shares a view-transition-name with the dashboard's bound panel so it morphs on navigation. */}
          <p
            className="font-expanded mt-10 flex w-fit max-w-full flex-wrap items-baseline gap-x-3 gap-y-1"
            style={{ viewTransitionName: 'bound-number' } as React.CSSProperties}
            aria-label={`${amount} ${BOUND.token}`}
          >
            <span className="text-t66 sm:text-t104" aria-hidden>{amount}</span>
            <span className="text-t27 sm:text-t33" aria-hidden>{BOUND.token}</span>
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="text-t21 text-steel">per {hours} hours</p>
            {r.status === 'ok' && r.paused && (
              <span
                className="border border-oxblood bg-oxblood/10 px-2.5 py-0.5 text-t17 font-semibold text-oxblood"
                role="status"
              >
                Fleet paused by guardian, resumes after time-lock
              </span>
            )}
          </div>
          <SpendBar reads={r} />
          <div className="mt-10 flex flex-wrap items-center gap-x-8 gap-y-4">
            <OpenFleetLink />
            <a href="#bound" className="text-t17 underline underline-offset-4">
              How the bound holds
            </a>
          </div>
        </div>
        <div className="min-w-0 lg:col-span-6">
          <Ceiling bound={`${amount} ${BOUND.token} per ${hours} hours`} />
        </div>
      </div>
    </section>
  );
}
