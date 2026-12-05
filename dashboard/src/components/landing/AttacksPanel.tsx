'use client';

import { useEffect, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { TOTAL_EVIDENCE_LOST, evidence } from '@/lib/evidence';
import { etherscanTx, shortHash } from '@/lib/format';

const ROW_STAGGER_MS = 250;
const COUNT_DELAY_MS = 150;
const COUNT_DURATION_MS = 800;

function parseAtRiskNumber(atRisk: string): number {
  const m = atRisk.replace(/,/g, '').match(/[\d.]+/);
  const n = m ? Number(m[0]) : 0;
  return Number.isFinite(n) ? n : 0;
}

const AT_RISK_NUMS = evidence.map((row) => parseAtRiskNumber(row.atRisk));

export function AttacksPanel() {
  const reduce = !!useReducedMotion();
  const [visibleCount, setVisibleCount] = useState(0);
  const [lostValues, setLostValues] = useState<number[]>(() => AT_RISK_NUMS);
  const [settled, setSettled] = useState<boolean[]>(() => evidence.map(() => false));
  const [showTotal, setShowTotal] = useState(false);

  useEffect(() => {
    const prefersReduced =
      reduce ||
      (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    if (prefersReduced || evidence.length === 0) {
      setVisibleCount(evidence.length);
      setLostValues(evidence.map((r) => r.lost));
      setSettled(evidence.map(() => true));
      setShowTotal(true);
      return;
    }

    const timers: number[] = [];
    const rafs: number[] = [];

    evidence.forEach((row, i) => {
      const startAt = i * ROW_STAGGER_MS;
      timers.push(
        window.setTimeout(() => {
          setVisibleCount((c) => Math.max(c, i + 1));
        }, startAt),
      );

      const from = AT_RISK_NUMS[i] ?? 0;
      const to = row.lost;

      timers.push(
        window.setTimeout(() => {
          const t0 = performance.now();
          const step = (now: number) => {
            const p = Math.min(1, (now - t0) / COUNT_DURATION_MS);
            const eased = 1 - Math.pow(1 - p, 3);
            const current = Math.round(from + (to - from) * eased);
            setLostValues((prev) => prev.map((v, idx) => (idx === i ? current : v)));
            if (p < 1) {
              rafs.push(requestAnimationFrame(step));
            } else {
              setLostValues((prev) => prev.map((v, idx) => (idx === i ? to : v)));
              setSettled((prev) => prev.map((v, idx) => (idx === i ? true : v)));
            }
          };
          rafs.push(requestAnimationFrame(step));
        }, startAt + COUNT_DELAY_MS),
      );
    });

    const totalDelay = (evidence.length - 1) * ROW_STAGGER_MS + COUNT_DELAY_MS + COUNT_DURATION_MS + 60;
    timers.push(
      window.setTimeout(() => {
        setShowTotal(true);
      }, totalDelay),
    );

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      rafs.forEach((id) => cancelAnimationFrame(id));
    };
  }, [reduce]);

  const effectiveVisible = reduce ? evidence.length : visibleCount;
  const effectiveShowTotal = reduce || showTotal;

  return (
    <div className="w-full min-w-0">
      <h2 className="text-t21">Attacks on Sepolia</h2>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[460px] border-collapse text-left text-t17">
          <thead>
            <tr className="border-b border-steel text-steel">
              <th scope="col" className="py-2 pr-4 font-semibold">Attack</th>
              <th scope="col" className="py-2 pr-4 font-semibold whitespace-nowrap">At risk</th>
              <th scope="col" className="py-2 pr-4 font-semibold">Lost</th>
              <th scope="col" className="py-2 font-semibold">Tx</th>
            </tr>
          </thead>
          <tbody>
            {evidence.map((row, i) => {
              const shown = i < effectiveVisible;
              const isSettled = reduce || settled[i];
              const displayLost = reduce ? row.lost : (lostValues[i] ?? row.lost);
              return (
                <tr
                  key={row.txHash}
                  className={`border-b border-steel align-top transition-opacity duration-200 ${
                    shown ? 'opacity-100' : 'opacity-0'
                  }`}
                >
                  <td className="py-3 pr-4">{row.label}</td>
                  <td className="tnum py-3 pr-4 whitespace-nowrap">{row.atRisk}</td>
                  <td
                    className={`font-expanded tnum py-2.5 pr-4 text-t27 whitespace-nowrap transition-colors duration-200 ${
                      isSettled ? 'text-oxblood' : 'text-ink'
                    }`}
                  >
                    {displayLost.toLocaleString('en-US')}
                  </td>
                  <td className="tnum py-3 whitespace-nowrap">
                    <a
                      href={etherscanTx(row.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-steel underline underline-offset-4 hover:text-ink"
                    >
                      {shortHash(row.txHash)}
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p
        className={`tnum mt-4 text-steel transition-opacity duration-300 ${
          effectiveShowTotal ? 'opacity-100' : 'opacity-0'
        }`}
      >
        Every attack so far, on-chain. Total lost: {TOTAL_EVIDENCE_LOST.toLocaleString('en-US')} kUSDC.
      </p>
    </div>
  );
}
