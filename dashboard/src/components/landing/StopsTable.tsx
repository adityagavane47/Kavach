'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, useInView, useReducedMotion } from 'motion/react';
import { SPRING } from '@/lib/motion';

const LAYERS = ['Router checks', 'Fleet cap', 'Time-lock', 'Guardian pause'] as const;

const ROWS: { attack: string; sentence: string; stops: boolean[] }[] = [
  {
    attack: 'Decimals bug, 100× trade',
    sentence: 'The router holds any trade above the large limit until you approve it, and the fleet cap bounds whatever gets through.',
    stops: [true, true, false, true],
  },
  {
    attack: 'Prompt-injected agent',
    sentence: 'The router rejects the call, and after three rejections the agent is frozen.',
    stops: [true, false, false, true],
  },
  {
    attack: 'Every agent at once',
    sentence: 'One fleet cap covers all agents together, so ten agents spend no more than one.',
    stops: [false, true, false, true],
  },
  {
    attack: 'Stolen admin key',
    sentence: 'A cap increase waits in the time-lock, and the guardian can pause the fleet and cancel the change.',
    stops: [false, false, true, true],
  },
  {
    attack: 'Send funds to an outside wallet',
    sentence: 'The router always sends swap output to the agent’s own account. There is no recipient field to abuse.',
    stops: [true, false, false, false],
  },
];

const Check = () => (
  <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden className="block">
    <path d="M3 10.5 8 15.5 17 5" fill="none" stroke="#2E6F62" strokeWidth="2.5" />
  </svg>
);

function Dot({ id }: { id: string }) {
  return <motion.span layoutId={id} transition={SPRING} className="block h-3 w-3 rounded-full bg-oxblood" />;
}

function AttackRow({ row, index, play, instant }: { row: (typeof ROWS)[number]; index: number; play: boolean; instant: boolean }) {
  const stop = row.stops.indexOf(true); // first layer that blocks the attack
  const [step, setStep] = useState(-1); // -1 = still in the attack cell
  const [done, setDone] = useState(false);
  const finished = instant || done;

  useEffect(() => {
    if (!play || instant) return;
    const timers: number[] = [];
    let t = index * 150 + 150; // rows staggered 0.15s
    for (let s = 0; s <= stop; s++) {
      t += 280;
      timers.push(window.setTimeout(() => setStep(s), t));
    }
    timers.push(window.setTimeout(() => setDone(true), t + 300));
    return () => timers.forEach(clearTimeout);
  }, [play, instant, index, stop]);

  const dotId = `attack-dot-${index}`;
  return (
    <tr className="border-b border-steel align-top">
      <th scope="row" className="relative py-5 pr-10 font-normal">
        <span className="block font-semibold">{row.attack}</span>
        <span className="mt-1 block max-w-[48ch] text-steel">{row.sentence}</span>
        <span className="absolute right-2 top-6 block h-3 w-3">{!finished && step === -1 && <Dot id={dotId} />}</span>
      </th>
      {row.stops.map((s, k) => (
        <td key={LAYERS[k]} className="px-3 py-5 text-center">
          <span className="mx-auto flex h-5 items-center justify-center">
            {!finished && step === k && <Dot id={dotId} />}
            {s && finished && (
              <motion.span
                initial={instant ? false : { opacity: 0, scale: 0.4 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ ...SPRING, delay: k === stop || instant ? 0 : 0.25 }}
              >
                <Check />
              </motion.span>
            )}
          </span>
          <span className="sr-only">{s ? 'Stops it' : 'Not involved'}</span>
        </td>
      ))}
    </tr>
  );
}

export function StopsTable() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: '0px 0px -20% 0px' });
  const instant = !!useReducedMotion();
  return (
    <section className="border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">What stops what</h2>
      <p className="mt-4">Each attack is stopped on-chain by at least one layer. A check mark shows which layers act on it.</p>
      <p className="mt-2 text-steel sm:hidden">Scroll the table sideways to see all four layers.</p>
      <div ref={ref} className="mt-8 w-full max-w-full overflow-x-auto sm:mt-10" tabIndex={0} role="region" aria-label="What stops what, scrollable table">
        <table className="w-full min-w-[560px] border-collapse text-left text-t17 sm:min-w-[680px]">
          <thead>
            <tr className="border-b border-steel">
              <th scope="col" className="w-[34%] py-3 pr-6 font-semibold sm:w-[40%]">Attack</th>
              {LAYERS.map((l) => (
                <th key={l} scope="col" className="px-3 py-3 text-center font-semibold">{l}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r, i) => (
              <AttackRow key={r.attack} row={r} index={i} play={inView} instant={instant} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
