import { BOUND } from '@/lib/bound';
import { Ceiling } from './Ceiling';
import { OpenFleetLink } from './OpenFleetLink';
import { SpendBar } from './SpendBar';

export function Hero() {
  return (
    <section className="px-6 pb-20 pt-8 sm:px-12 lg:pl-24 lg:pr-12">
      <p className="font-expanded text-t21">Kavach</p>
      <div className="mt-12 grid grid-cols-1 gap-12 lg:grid-cols-12 lg:gap-8">
        <div className="min-w-0 lg:col-span-6">
          <h1 className="font-expanded text-t33 md:text-t42">
            Your agents can be hacked. Your treasury still can&apos;t lose more than this.
          </h1>
          {/* Shares a view-transition-name with the dashboard's bound panel so it morphs on navigation. */}
          <p
            className="font-expanded mt-10 flex w-fit max-w-full flex-wrap items-baseline gap-x-3 gap-y-1"
            style={{ viewTransitionName: 'bound-number' } as React.CSSProperties}
            aria-label={`${BOUND.amount} ${BOUND.token}`}
          >
            <span className="text-t66 sm:text-t104" aria-hidden>{BOUND.amount}</span>
            <span className="text-t27 sm:text-t33" aria-hidden>{BOUND.token}</span>
          </p>
          <p className="mt-1 text-t21 text-steel">per {BOUND.windowHours} hours</p>
          <SpendBar />
          <div className="mt-10 flex flex-wrap items-center gap-x-8 gap-y-4">
            <OpenFleetLink />
            <a href="#bound" className="text-t17 underline underline-offset-4">
              How the bound holds
            </a>
          </div>
        </div>
        <div className="min-w-0 lg:col-span-6">
          <Ceiling bound={`${BOUND.amount} ${BOUND.token} per ${BOUND.windowHours} hours`} />
        </div>
      </div>
    </section>
  );
}
