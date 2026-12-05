'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { PressButton } from '@/components/Press';
import { PARAMS } from '@/lib/bound';
import { readLiveExplorerState } from '@/lib/chain';

const MAX_HOURS = 168; // 7 days
const LEFT = 72;
const RIGHT = 696;
const TOP = 24;
const BOTTOM = 286;
const CHART_W = RIGHT - LEFT;
const CHART_H = BOTTOM - TOP;

const NICE_STEPS = [50, 100, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000];

function computeYScale(maxVal: number): { yMax: number; ticks: number[] } {
  const target = Math.max(maxVal * 1.12, 200);
  const rawStep = target / 4;
  const step = NICE_STEPS.find((s) => s >= rawStep) ?? Math.ceil(rawStep / 10000) * 10000;
  const yMax = Math.ceil(target / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= yMax; v += step) ticks.push(v);
  return { yMax, ticks };
}

function formatDuration(hours: number): string {
  if (hours === 1) return '1 hour';
  if (hours < 24) return `${hours} hours`;
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? '24 hours' : `${days} days`;
  }
  return `${hours} hours`;
}

function fmtNum(v: number): string {
  return v.toLocaleString('en-US', { maximumFractionDigits: v < 100 ? 1 : 0 });
}

export function StolenKeysExplorer() {
  const reduce = !!useReducedMotion();
  const [reactHours, setReactHours] = useState(24);
  const [cFleetKusdc, setCFleetKusdc] = useState<number>(PARAMS.cFleet);
  const [sMaxPct, setSMaxPct] = useState<number>(PARAMS.sMax * 100);
  const [feePct, setFeePct] = useState<number>(PARAMS.fPool * 100);
  const [windowHours, setWindowHours] = useState<number>(PARAMS.windowHours);
  const [exposureKusdc, setExposureKusdc] = useState<number | null>(null);
  const [resetting, setResetting] = useState(false);
  const [loadError, setLoadError] = useState('');

  const applyLive = async (force: boolean) => {
    setLoadError('');
    if (force) setResetting(true);
    try {
      const s = await readLiveExplorerState(force);
      setCFleetKusdc(Math.min(100_000, Math.max(1000, Math.round(s.cFleetKusdc))));
      setSMaxPct(Math.min(5, Math.max(0.1, Number(s.sMaxPct.toFixed(1)))));
      setFeePct(s.feePct);
      setWindowHours(s.windowHours);
      setReactHours(s.reactHours);
      setExposureKusdc(s.exposureKusdc);
    } catch (err) {
      console.warn('[kavach] explorer live read failed', err);
      if (force) setLoadError('Could not read live Config values from Sepolia.');
    } finally {
      if (force) setResetting(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    readLiveExplorerState(false)
      .then((s) => {
        if (cancelled) return;
        setCFleetKusdc(Math.min(100_000, Math.max(1000, Math.round(s.cFleetKusdc))));
        setSMaxPct(Math.min(5, Math.max(0.1, Number(s.sMaxPct.toFixed(1)))));
        setFeePct(s.feePct);
        setWindowHours(s.windowHours);
        setReactHours(s.reactHours);
        setExposureKusdc(s.exposureKusdc);
      })
      .catch((err) => {
        console.warn('[kavach] explorer initial read failed', err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rate = sMaxPct / 100 + feePct / 100;
  const windows = Math.ceil(reactHours / windowHours);
  const kavachLoss = cFleetKusdc * windows * rate;
  const withoutLoss = exposureKusdc ?? 0;

  const { yMax, ticks } = useMemo(
    () => computeYScale(Math.max(kavachLoss, withoutLoss)),
    [kavachLoss, withoutLoss],
  );

  const xOf = (h: number) => LEFT + (h / MAX_HOURS) * CHART_W;
  const yOf = (val: number) => BOTTOM - (val / yMax) * CHART_H;

  // Fixed-vertex staircase (always 7 segments) so SVG path morphs smoothly on every slider move.
  const kavachPath = useMemo(() => {
    const perWindow = cFleetKusdc * rate;
    const pts: [number, number][] = [[0, 0]];
    for (let k = 0; k < 7; k++) {
      const wStart = k * windowHours;
      const wEnd = Math.min(MAX_HOURS, (k + 1) * windowHours);
      const val = wStart < reactHours ? Math.min(kavachLoss, (k + 1) * perWindow) : kavachLoss;
      const tA = Math.min(reactHours, wStart);
      const tB = Math.min(reactHours, wEnd);
      pts.push([tA, val], [tB, val]);
    }
    pts.push([MAX_HOURS, kavachLoss]);
    return pts.map(([t, v], idx) => `${idx === 0 ? 'M' : 'L'}${xOf(t).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ');
  }, [cFleetKusdc, rate, windowHours, reactHours, kavachLoss, yMax]);

  const withoutPath = useMemo(() => {
    const y0 = yOf(0).toFixed(1);
    const yVal = yOf(withoutLoss).toFixed(1);
    return `M${xOf(0).toFixed(1)},${y0} L${xOf(0.8).toFixed(1)},${yVal} L${xOf(MAX_HOURS).toFixed(1)},${yVal}`;
  }, [withoutLoss, yMax]);

  const pauseX = xOf(reactHours);
  const pauseY = yOf(kavachLoss);
  const labelRight = reactHours < 130;
  const transition = reduce ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] as const };

  const withoutDisplay = exposureKusdc == null ? '…' : fmtNum(exposureKusdc);

  return (
    <section id="stolen-keys" className="scroll-mt-8 border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">What if every key is stolen?</h2>

      <p className="tnum mt-4 max-w-4xl text-t21">
        If every agent key and the admin key are stolen and the guardian reacts after{' '}
        <span className="font-semibold">{formatDuration(reactHours)}</span>, the fleet loses at most{' '}
        <span className="font-semibold text-brass">{fmtNum(kavachLoss)} kUSDC</span>. Without Kavach:{' '}
        <span className="font-semibold text-steel">{withoutDisplay} kUSDC</span>, in the first minute.
      </p>

      <div className="mt-8 grid max-w-5xl grid-cols-1 gap-10 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-8">
          <svg
            viewBox="0 0 720 324"
            role="img"
            aria-label={`Comparison over 7 days: Without Kavach loses ${withoutDisplay} kUSDC immediately. With Kavach loses at most ${fmtNum(kavachLoss)} kUSDC when the guardian reacts after ${formatDuration(reactHours)}.`}
            className="block h-auto w-full max-w-full"
          >
            {/* y gridlines & labels */}
            {ticks.map((t) => {
              const y = yOf(t);
              return (
                <g key={t}>
                  <line
                    x1={LEFT}
                    y1={y}
                    x2={RIGHT}
                    y2={y}
                    stroke="#5C6E7B"
                    strokeOpacity={t === 0 ? 1 : 0.25}
                    strokeWidth={1}
                  />
                  <text
                    x={LEFT - 10}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="13"
                    fill="#5C6E7B"
                    className="tnum"
                  >
                    {fmtNum(t)}
                  </text>
                </g>
              );
            })}

            {/* y axis */}
            <line x1={LEFT} y1={TOP} x2={LEFT} y2={BOTTOM} stroke="#5C6E7B" strokeWidth={1} />

            {/* x axis day ticks */}
            {[0, 1, 2, 3, 4, 5, 6, 7].map((day) => {
              const x = xOf(day * 24);
              return (
                <g key={day}>
                  <line x1={x} y1={BOTTOM} x2={x} y2={BOTTOM + 5} stroke="#5C6E7B" strokeWidth={1} />
                  <text
                    x={x}
                    y={BOTTOM + 22}
                    textAnchor="middle"
                    fontSize="13"
                    fill="#5C6E7B"
                    className="tnum"
                  >
                    {day}d
                  </text>
                </g>
              );
            })}

            {/* Without Kavach line */}
            {exposureKusdc != null && (
              <>
                <motion.path
                  d={withoutPath}
                  fill="none"
                  stroke="#5C6E7B"
                  strokeWidth={2.5}
                  initial={false}
                  animate={{ d: withoutPath }}
                  transition={transition}
                />
                <motion.text
                  x={RIGHT - 4}
                  initial={false}
                  animate={{ y: Math.max(TOP + 14, yOf(withoutLoss) - 8) }}
                  transition={transition}
                  textAnchor="end"
                  fontSize="14"
                  fontWeight="600"
                  fill="#5C6E7B"
                >
                  Without Kavach ({fmtNum(withoutLoss)} kUSDC)
                </motion.text>
              </>
            )}

            {/* Guardian pause marker */}
            <motion.line
              initial={false}
              animate={{ x1: pauseX, x2: pauseX, y1: pauseY, y2: BOTTOM }}
              transition={transition}
              stroke="#10222F"
              strokeOpacity={0.35}
              strokeDasharray="4 4"
              strokeWidth={1.5}
            />

            {/* With Kavach staircase */}
            <motion.path
              d={kavachPath}
              fill="none"
              stroke="#A8772A"
              strokeWidth={3.5}
              strokeLinejoin="miter"
              initial={false}
              animate={{ d: kavachPath }}
              transition={transition}
            />

            <motion.circle
              r={5}
              fill="#A8772A"
              initial={false}
              animate={{ cx: pauseX, cy: pauseY }}
              transition={transition}
            />

            <motion.text
              initial={false}
              animate={{
                x: labelRight ? pauseX + 8 : pauseX - 8,
                y: Math.max(TOP + 16, pauseY - 10),
              }}
              transition={transition}
              textAnchor={labelRight ? 'start' : 'end'}
              fontSize="14"
              fontWeight="600"
              fill="#A8772A"
            >
              With Kavach: pauses at {formatDuration(reactHours)} ({fmtNum(kavachLoss)} kUSDC)
            </motion.text>
          </svg>
        </div>

        <div className="space-y-6 lg:col-span-4">
          <div>
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="react-slider" className="font-semibold">
                Guardian reacts after
              </label>
              <span className="tnum font-semibold">{formatDuration(reactHours)}</span>
            </div>
            <input
              id="react-slider"
              type="range"
              min={1}
              max={168}
              step={1}
              value={reactHours}
              onChange={(e) => setReactHours(Number(e.target.value))}
              className="mt-2 w-full accent-ink"
            />
            <div className="tnum mt-1 flex justify-between text-[13px] text-steel">
              <span>1 hour</span>
              <span>7 days</span>
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="cap-slider" className="font-semibold">
                Fleet cap per 24h
              </label>
              <span className="tnum font-semibold">{cFleetKusdc.toLocaleString('en-US')} kUSDC</span>
            </div>
            <input
              id="cap-slider"
              type="range"
              min={1000}
              max={100000}
              step={500}
              value={cFleetKusdc}
              onChange={(e) => setCFleetKusdc(Number(e.target.value))}
              className="mt-2 w-full accent-ink"
            />
            <div className="tnum mt-1 flex justify-between text-[13px] text-steel">
              <span>1,000 kUSDC</span>
              <span>100,000 kUSDC</span>
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-3">
              <label htmlFor="slip-slider" className="font-semibold">
                Max slippage
              </label>
              <span className="tnum font-semibold">{sMaxPct.toFixed(1)}%</span>
            </div>
            <input
              id="slip-slider"
              type="range"
              min={0.1}
              max={5}
              step={0.1}
              value={sMaxPct}
              onChange={(e) => setSMaxPct(Number(e.target.value))}
              className="mt-2 w-full accent-ink"
            />
            <div className="tnum mt-1 flex justify-between text-[13px] text-steel">
              <span>0.1%</span>
              <span>5%</span>
            </div>
          </div>

          <div>
            <PressButton
              type="button"
              disabled={resetting}
              onClick={() => applyLive(true)}
              className="rounded-ctl border border-ink px-4 py-2 text-t17 font-semibold hover:bg-ink/5 disabled:opacity-50"
            >
              {resetting ? 'Reading Config…' : 'Reset to live values'}
            </PressButton>
            {loadError && <p className="mt-2 text-oxblood">{loadError}</p>}
          </div>
        </div>
      </div>

      <p className="tnum mt-6 text-steel">
        Formula: B(T) = C<sub>fleet</sub> × ⌈T/W⌉ × (s<sub>max</sub> + f<sub>pool</sub>). Market moves on held
        positions are separate (see{' '}
        <Link href="/fleet" className="underline underline-offset-4 hover:text-ink">
          Market exposure
        </Link>
        ).
      </p>
    </section>
  );
}
