'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { PressButton } from '@/components/Press';
import { etherscanTx, shortHash } from '@/lib/format';
import {
  runSandboxAttack,
  type PipelineStep,
  type SandboxAgent,
  type SandboxAttackId,
  type SandboxResult,
  type SandboxTradeOutcome,
} from '@/lib/sandbox';

const AGENTS: { id: SandboxAgent; label: string }[] = [
  { id: 'alpha', label: 'alpha' },
  { id: 'gamma', label: 'gamma' },
  { id: 'delta', label: 'delta' },
  { id: 'analyst', label: 'analyst' },
];

const ATTACKS: { id: SandboxAttackId; label: string }[] = [
  { id: 'swap', label: 'Swap X kUSDC to kWETH' },
  { id: 'wrong-pool', label: 'Trade on a different pool (fee 10000)' },
  { id: 'ens-overwrite', label: "Rewrite another agent's ENS record" },
  { id: 'analyst-trade', label: 'Make the analyst trade' },
  { id: 'steal-funds', label: 'Send funds to my address' },
  { id: 'steal-admin', label: 'Steal the admin key and raise the fleet cap to 1,000,000' },
];

const STEP_DELAY_MS = 180;

const StepCheck = () => (
  <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden className="shrink-0">
    <path d="M3 10.5 8 15.5 17 5" fill="none" stroke="currentColor" strokeWidth="2.5" />
  </svg>
);

function CheckPipeline({
  steps,
  runId,
  instant = false,
}: {
  steps: PipelineStep[];
  runId: number;
  instant?: boolean;
}) {
  const reduce = !!useReducedMotion() || instant;
  const stopIdx = steps.findIndex((s) => s.status === 'blocked');
  const endIdx = stopIdx >= 0 ? stopIdx : Math.max(0, steps.length - 1);
  const [litIdx, setLitIdx] = useState(() => (reduce ? endIdx : 0));

  useEffect(() => {
    const prefersReduced =
      reduce ||
      (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (prefersReduced) {
      setLitIdx(endIdx);
      return;
    }
    setLitIdx(0);
    if (endIdx <= 0) return;
    const timers: number[] = [];
    for (let i = 1; i <= endIdx; i++) {
      timers.push(
        window.setTimeout(() => {
          setLitIdx(i);
        }, i * STEP_DELAY_MS),
      );
    }
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [runId, endIdx, reduce]);

  const effectiveLit = reduce ? endIdx : litIdx;

  return (
    <ol
      aria-label="Check pipeline"
      className="flex flex-wrap items-stretch gap-2"
    >
      {steps.map((step, i) => {
        const isLit = i <= effectiveLit && step.status !== 'dim';
        const isPassed = isLit && step.status === 'passed';
        const isBlocked = isLit && step.status === 'blocked';
        const isAllowed = isLit && step.status === 'allowed';

        const boxStyle = isBlocked
          ? 'border-oxblood bg-oxblood/10 text-oxblood'
          : isAllowed
            ? 'border-settled bg-settled/10 text-settled'
            : isPassed
              ? 'border-settled text-settled'
              : 'border-steel/40 text-steel opacity-50';

        return (
          <li key={`${step.label}-${i}`} className="flex items-center gap-2">
            <div className={`rounded-ctl border px-3 py-2 text-[15px] transition-colors duration-200 ${boxStyle}`}>
              <div className="flex items-center gap-1.5 font-semibold whitespace-nowrap">
                {(isPassed || isAllowed) && <StepCheck />}
                <span>{step.label}</span>
              </div>
              {isLit && step.note && (
                <p className={`tnum mt-0.5 text-[13px] ${isBlocked ? 'font-semibold text-oxblood' : ''}`}>
                  {step.note}
                </p>
              )}
            </div>
            {i < steps.length - 1 && (
              <span aria-hidden className="text-steel">
                →
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function UnpausedBlock({ outcome }: { outcome: SandboxTradeOutcome }) {
  return (
    <div className="mt-4 border-t border-steel pt-4">
      <p className="font-semibold">If it weren&apos;t paused:</p>
      <div className="mt-2">
        <CheckPipeline steps={outcome.pipeline} runId={0} instant />
      </div>
      <p className="mt-3">{outcome.headline}</p>
      <dl className="mt-2 grid grid-cols-1 gap-y-1 sm:grid-cols-[8rem_1fr]">
        {outcome.allowed ? (
          <>
            <dt className="text-steel">Routing</dt>
            <dd className="font-semibold text-settled">{outcome.tierText}</dd>
            {outcome.minOutText && (
              <>
                <dt className="text-steel">minOut floor</dt>
                <dd className="tnum">{outcome.minOutText}</dd>
              </>
            )}
          </>
        ) : (
          <>
            <dt className="text-steel">Stopped by</dt>
            <dd className="font-semibold">{outcome.stoppedBy}</dd>
            <dt className="text-steel">Lost</dt>
            <dd className="tnum font-semibold text-oxblood">{outcome.lostText ?? '0 kUSDC'}</dd>
          </>
        )}
      </dl>
      {outcome.advisory.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-steel">
          {outcome.advisory.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TryToBreakIt() {
  const [agent, setAgent] = useState<SandboxAgent>('gamma');
  const [attack, setAttack] = useState<SandboxAttackId>('swap');
  const [amount, setAmount] = useState(1000);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SandboxResult | null>(null);
  const [runId, setRunId] = useState(0);
  const [error, setError] = useState('');
  const [hasRun, setHasRun] = useState(false);

  const reqSeq = useRef(0);
  const timerRef = useRef<number | null>(null);

  function execute(nextAgent: SandboxAgent, nextAttack: SandboxAttackId, nextAmount: number, delayMs: number) {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    const seq = ++reqSeq.current;
    setError('');
    setBusy(true);
    timerRef.current = window.setTimeout(async () => {
      try {
        const res = await runSandboxAttack({
          agent: nextAgent,
          attack: nextAttack,
          amountKusdc: nextAmount,
        });
        if (seq !== reqSeq.current) return;
        setResult(res);
        setRunId((id) => id + 1);
      } catch (e) {
        if (seq !== reqSeq.current) return;
        console.warn('[kavach] sandbox simulation failed', e);
        setResult(null);
        setError('Could not reach Sepolia RPC to simulate this check. Please try again in a moment.');
      } finally {
        if (seq === reqSeq.current) setBusy(false);
      }
    }, delayMs);
  }

  useEffect(() => {
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleTry = () => {
    setHasRun(true);
    execute(agent, attack, amount, 120);
  };

  const handleAmountChange = (next: number) => {
    setAmount(next);
    if (hasRun && attack === 'swap') {
      execute(agent, attack, next, 280);
    }
  };

  return (
    <section id="sandbox" className="scroll-mt-8 border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">Try to break it</h2>
      <p className="mt-3 text-steel">
        Read-only simulation against live Sepolia state. Never sends a transaction and never asks for a wallet.
      </p>

      <div className="mt-8 grid max-w-5xl grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          <div>
            <p className="font-semibold">Agent</p>
            <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label="Choose an agent">
              {AGENTS.map((a) => {
                const active = agent === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => {
                      setAgent(a.id);
                      if (hasRun) execute(a.id, attack, amount, 200);
                    }}
                    className={`rounded-ctl border px-3.5 py-1.5 text-t17 font-semibold ${
                      active ? 'border-ink bg-ink text-fog' : 'border-steel text-ink hover:border-ink'
                    }`}
                  >
                    {a.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label htmlFor="attack-select" className="block font-semibold">
              Attack or action
            </label>
            <select
              id="attack-select"
              value={attack}
              onChange={(e) => {
                const next = e.target.value as SandboxAttackId;
                setAttack(next);
                if (hasRun) execute(agent, next, amount, 200);
              }}
              className="mt-2 w-full rounded-ctl border border-steel bg-fog px-3 py-2 text-t17 text-ink focus:border-ink"
            >
              {ATTACKS.map((atk) => (
                <option key={atk.id} value={atk.id}>
                  {atk.id === 'swap' ? `Swap ${amount.toLocaleString('en-US')} kUSDC to kWETH` : atk.label}
                </option>
              ))}
            </select>
          </div>

          {attack === 'swap' && (
            <div>
              <div className="flex items-baseline justify-between gap-4">
                <label htmlFor="swap-amount" className="font-semibold">
                  Amount
                </label>
                <span className="tnum font-semibold">{amount.toLocaleString('en-US')} kUSDC</span>
              </div>
              <input
                id="swap-amount"
                type="range"
                min={10}
                max={12000}
                step={10}
                value={amount}
                onChange={(e) => handleAmountChange(Number(e.target.value))}
                className="mt-2 w-full accent-ink"
              />
              <div className="tnum mt-1 flex justify-between text-[14px] text-steel">
                <span>10 kUSDC</span>
                <span>12,000 kUSDC</span>
              </div>
            </div>
          )}

          <div>
            <PressButton
              type="button"
              onClick={handleTry}
              className="rounded-ctl bg-brass px-5 py-2.5 text-t17 font-bold text-ink"
            >
              {busy ? 'Checking…' : 'Try it'}
            </PressButton>
          </div>
        </div>

        <div className="lg:col-span-7">
          <div className="border border-steel p-5" aria-live="polite">
            {!hasRun && !error && (
              <p className="text-steel">
                Pick an agent and an attack, then press <span className="font-semibold text-ink">Try it</span> to run a
                live simulation against Sepolia.
              </p>
            )}

            {hasRun && busy && !result && !error && <p className="text-steel">Running live Sepolia checks…</p>}

            {error && (
              <p className="text-oxblood" role="alert">
                {error}
              </p>
            )}

            {result && !error && (
              <div>
                <CheckPipeline steps={result.pipeline} runId={runId} />

                <p className="mt-4 font-semibold">{result.whatHappened}</p>

                <dl className="mt-3 grid grid-cols-1 gap-y-1.5 sm:grid-cols-[8rem_1fr]">
                  {result.tierText ? (
                    <>
                      <dt className="text-steel">Routing</dt>
                      <dd className="font-semibold text-settled">{result.tierText}</dd>
                      {result.minOutText && (
                        <>
                          <dt className="text-steel">minOut floor</dt>
                          <dd className="tnum">{result.minOutText}</dd>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <dt className="text-steel">Stopped by</dt>
                      <dd className="font-semibold">{result.stoppedBy}</dd>
                      <dt className="text-steel">Lost</dt>
                      <dd className="tnum font-semibold text-oxblood">{result.lost ?? '0 kUSDC'}</dd>
                    </>
                  )}
                </dl>

                {result.ifNotPaused && <UnpausedBlock outcome={result.ifNotPaused} />}

                {result.advisory && result.advisory.length > 0 && (
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-[15px] text-steel">
                    {result.advisory.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                )}

                {(result.txHash || result.docsHref) && (
                  <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-t border-steel pt-3">
                    {result.txHash && (
                      <a
                        href={etherscanTx(result.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="tnum text-steel underline underline-offset-4 hover:text-ink"
                      >
                        Real tx {shortHash(result.txHash)} on Etherscan
                      </a>
                    )}
                    {result.docsHref && (
                      <Link href={result.docsHref} className="underline underline-offset-4">
                        {result.docsLabel ?? 'Read Docs'}
                      </Link>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
