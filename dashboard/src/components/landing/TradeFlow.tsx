'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, useInView, useReducedMotion } from 'motion/react';
import { SPRING } from '@/lib/motion';

type Loc = 'n0' | 'n1' | 'n2' | 'n3' | 'small' | 'medium' | 'large' | 'n4';

// The token walks the steps, then takes each size branch in turn and ends at the swap.
const SEQ: Loc[] = ['n0', 'n1', 'n2', 'n3', 'small', 'n4', 'n3', 'medium', 'n4', 'n3', 'large', 'n4'];
const TICK_MS = 850;

function Slot({ at, loc }: { at: Loc; loc: Loc | null }) {
  return (
    <span className="inline-block h-3 w-3 shrink-0">
      {loc === at && (
        <motion.span layoutId="trade-token" transition={SPRING} className="block h-3 w-3 rounded-full bg-ink" />
      )}
    </span>
  );
}

export function TradeFlow() {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { margin: '-10% 0px -10% 0px' }); // pauses off-screen
  const instant = !!useReducedMotion();
  const [idx, setIdx] = useState(0);
  const [branchRun, setBranchRun] = useState(0);

  useEffect(() => {
    if (!inView || instant) return;
    const id = window.setInterval(() => {
      setIdx((i) => (i + 1) % SEQ.length);
    }, TICK_MS);
    return () => clearInterval(id);
  }, [inView, instant, branchRun]);

  const loc: Loc | null = instant ? null : SEQ[idx];

  // Hovering or focusing a tier replays that branch immediately: step 4 -> tier -> step 5.
  const replay = (tier: 'small' | 'medium' | 'large') => {
    if (instant) return;
    const at = SEQ.indexOf(tier);
    setIdx(Math.max(0, at - 1));
    setBranchRun((r) => r + 1);
  };

  const num = (n: number) => (
    <span className="flex items-center gap-3">
      <span className="font-expanded text-t27">{n}</span>
      <Slot at={`n${n - 1}` as Loc} loc={loc} />
    </span>
  );

  const tier = (t: 'small' | 'medium' | 'large', name: string, text: string) => (
    <li>
      <button
        type="button"
        onMouseEnter={() => replay(t)}
        onFocus={() => replay(t)}
        className="flex items-center gap-2 rounded-ctl text-left"
      >
        <Slot at={t} loc={loc} />
        <span>
          <span className="font-semibold text-ink">{name}:</span> {text}
        </span>
      </button>
    </li>
  );

  return (
    <section ref={ref} className="border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">How a trade moves</h2>
      <ol className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-5 lg:gap-0">
        <li className="lg:pr-6">
          {num(1)}
          <h3 className="mt-3 text-t21">Agent proposes</h3>
          <p className="mt-2 text-steel">The agent submits a swap from its own account. It can call nothing else.</p>
        </li>
        <li className="lg:pr-6">
          {num(2)}
          <h3 className="mt-3 text-t21">Router checks</h3>
          <p className="mt-2 text-steel">Price against the TWAP, recipient, token allowlist and position limits.</p>
        </li>
        <li className="lg:pr-6">
          {num(3)}
          <h3 className="mt-3 text-t21">Fleet cap</h3>
          <p className="mt-2 text-steel">The trade counts against one cap shared by every agent.</p>
        </li>
        <li className="lg:pr-6">
          {num(4)}
          <h3 className="mt-3 text-t21">Size decides who signs</h3>
          <ul className="mt-2 space-y-1 text-steel">
            {tier('small', 'Small', 'executes now.')}
            {tier('medium', 'Medium', 'the risk agent co-signs.')}
            {tier('large', 'Large', 'you approve.')}
          </ul>
        </li>
        <li className="lg:pr-6">
          {num(5)}
          <h3 className="mt-3 text-t21">Uniswap swap</h3>
          <p className="mt-2 text-steel">Tokens go back to the agent’s own account, never anywhere else.</p>
        </li>
      </ol>
    </section>
  );
}
