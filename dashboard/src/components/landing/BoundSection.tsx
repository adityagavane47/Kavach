'use client';

import { ASSUMPTIONS, BOUND, NOT_COVERED, PARAMS } from '@/lib/bound';
import { useBoundReads } from '@/lib/useBoundReads';

const pct = (n: number) => `${+(n * 100).toFixed(2)}%`;

export function BoundSection() {
  const r = useBoundReads();
  const live = r.status === 'ok';
  const wait = r.status === 'error' ? 'unavailable' : '…';
  const params: [string, string, string][] = [
    ['C', 'fleet', `${live ? r.capText : wait} ${PARAMS.token} per window`],
    ['W', '', `${live ? r.windowHours : wait} hours`],
    ['T', '', `${live ? r.timelockHours : wait} hours (the rule-change time-lock)`],
    ['s', 'max', `${live ? pct(r.sMaxBps! / 10000) : wait} (maximum slippage against the TWAP)`],
    ['f', 'pool', `${pct(PARAMS.fPool)} (Uniswap pool fee)`],
  ];
  return (
    <section id="bound" className="scroll-mt-8 border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">How the bound holds</h2>
      <p className="mt-4">
        The bound B is the most the fleet can lose to theft or bad execution while a rule change waits in the time-lock.
        The contracts enforce it, so it does not depend on the agents behaving.
      </p>

      <p className="tnum mt-10 text-t27 sm:text-t33" aria-label="B equals C fleet times ceiling of T over W times s max plus f pool">
        B = C<sub className="text-t17">fleet</sub> × ⌈T/W⌉ × (s<sub className="text-t17">max</sub> + f<sub className="text-t17">pool</sub>)
      </p>

      <div className="mt-8 grid grid-cols-1 gap-12 lg:grid-cols-12">
        <dl className="tnum lg:col-span-6">
          {params.map(([sym, sub, val]) => (
            <div key={sym + sub} className="grid grid-cols-[5rem_1fr] border-b border-steel py-2">
              <dt>
                {sym}
                {sub && <sub className="text-[13px]">{sub}</sub>}
              </dt>
              <dd>{val}</dd>
            </div>
          ))}
          <div className="grid grid-cols-[5rem_1fr] py-3">
            <dt className="font-semibold">B</dt>
            <dd className="font-semibold">{live ? r.amount : wait} {BOUND.token} per {live ? r.windowHours : BOUND.windowHours} hours</dd>
          </div>
        </dl>

        <div className="lg:col-span-6">
          <h3 className="text-t21">What you have to trust</h3>
          <ol className="mt-3 list-decimal space-y-2 pl-6">
            {ASSUMPTIONS.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
          <h3 className="mt-10 text-t21">What this does not cover</h3>
          <ul className="mt-3 list-disc space-y-2 pl-6">
            {NOT_COVERED.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
