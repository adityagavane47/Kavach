'use client';

import { useRef, useState } from 'react';
import { animate, motion, useReducedMotion } from 'motion/react';
import { SPRING } from '@/lib/motion';
import { PressButton } from '@/components/Press';

// Geometry lives inside one responsive viewBox so the chart never exceeds its column.
const B_Y = 72;
const BASE_Y = 296;
const LEFT = 28;
const RIGHT = 656;

// Each attack rises steeply, meets B at hitX, then flattens along B to endX.
// All curves finish rising by x=185, so labels (right-aligned to endX, starting >= x=235)
// sit just below the ceiling, left of each line's end, with zero overlap.
const ATTACKS = [
  { label: 'Decimals bug, 100× trade', rise: `M${LEFT},${BASE_Y} C62,286 72,${B_Y} 95,${B_Y}`, hitX: 95, endX: 432 },
  { label: 'Prompt-injected agent', rise: `M${LEFT},${BASE_Y} C78,290 98,${B_Y} 125,${B_Y}`, hitX: 125, endX: 504 },
  { label: 'Every agent at once', rise: `M${LEFT},${BASE_Y} C96,294 126,${B_Y} 155,${B_Y}`, hitX: 155, endX: 578 },
  { label: 'Stolen admin key', rise: `M${LEFT},${BASE_Y} C114,296 156,${B_Y} 185,${B_Y}`, hitX: 185, endX: 650 },
].map((a, i) => ({ ...a, labelY: B_Y + 28 + i * 28 }));

const originCenter = { transformBox: 'fill-box', transformOrigin: 'center' } as const;

export function Ceiling({ bound }: { bound: string }) {
  const reduce = !!useReducedMotion();
  const [run, setRun] = useState(0);
  const [hits, setHits] = useState<boolean[]>(() => ATTACKS.map(() => false));
  const [ripples, setRipples] = useState<number[]>([]);
  const hitRef = useRef<boolean[]>(ATTACKS.map(() => false));
  const line = useRef<SVGPathElement>(null);

  const onHit = (i: number) => {
    if (reduce || hitRef.current[i]) return;
    hitRef.current[i] = true;
    setHits((h) => h.map((v, j) => (j === i ? true : v)));
    setRipples((r) => (r.includes(i) ? r : [...r, i]));
    if (line.current) animate(line.current, { opacity: [1, 0.3, 1] }, { duration: 0.45 });
  };

  const replay = () => {
    hitRef.current = ATTACKS.map(() => false);
    setHits(ATTACKS.map(() => false));
    setRipples([]);
    setRun((r) => r + 1);
  };

  return (
    <figure className="m-0 w-full min-w-0 max-w-full overflow-hidden">
      <svg
        viewBox="0 0 680 324"
        role="img"
        aria-label={`Chart of value lost over time. Four replayed attacks each rise and flatten at the bound B, ${bound}. None crosses it.`}
        className="block h-auto w-full max-w-full"
      >
        {/* axes */}
        <path d={`M${LEFT},24 V${BASE_Y} H${RIGHT}`} fill="none" stroke="#5C6E7B" strokeWidth="1" />

        {/* the bound */}
        <path ref={line} d={`M${LEFT},${B_Y} H${RIGHT}`} stroke="#A8772A" strokeWidth="3.5" />
        <text x={RIGHT} y={B_Y - 14} textAnchor="end" fontSize="28" fontWeight="800" fill="#A8772A">
          B
        </text>

        <g key={run}>
          {ATTACKS.map((a, i) => {
            const shown = reduce || hits[i];
            return (
              <g key={a.label}>
                <motion.path
                  d={a.rise}
                  fill="none"
                  stroke="#8A2E37"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  initial={reduce ? false : { pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={reduce ? { duration: 0 } : { ...SPRING, delay: i * 0.25 }}
                  onUpdate={(latest) => {
                    if (!reduce && typeof latest.pathLength === 'number' && latest.pathLength >= 0.96) {
                      onHit(i);
                    }
                  }}
                  onAnimationComplete={() => onHit(i)}
                />
                {shown && (
                  <>
                    <motion.path
                      d={`M${a.hitX},${B_Y} H${a.endX}`}
                      fill="none"
                      stroke="#8A2E37"
                      strokeWidth="2.5"
                      initial={reduce ? false : { pathLength: 0 }}
                      animate={{ pathLength: 1 }}
                      transition={reduce ? { duration: 0 } : SPRING}
                    />
                    <motion.g
                      initial={reduce ? false : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      transition={reduce ? { duration: 0 } : { ...SPRING, delay: 0.2 }}
                    >
                      <circle cx={a.endX} cy={B_Y} r="4.5" fill="#8A2E37" />
                      <text
                        x={a.endX - 6}
                        y={a.labelY}
                        textAnchor="end"
                        fontSize="16"
                        fontWeight="600"
                        fill="#8A2E37"
                        className="hidden sm:inline"
                      >
                        {a.label}
                      </text>
                      <text
                        x={a.endX}
                        y={B_Y + 34}
                        textAnchor="middle"
                        fontSize="22"
                        fontWeight="700"
                        fill="#8A2E37"
                        className="sm:hidden"
                      >
                        {i + 1}
                      </text>
                    </motion.g>
                  </>
                )}
                {ripples.includes(i) && (
                  <motion.circle
                    cx={a.hitX}
                    cy={B_Y}
                    r="10"
                    fill="none"
                    stroke="#8A2E37"
                    strokeWidth="2"
                    style={originCenter}
                    initial={{ scale: 0.3, opacity: 0.75 }}
                    animate={{ scale: 3.4, opacity: 0 }}
                    transition={{ duration: 0.85, ease: 'easeOut' }}
                  />
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <figcaption className="mt-3 text-t17 text-steel">
        Value lost over time. Each red line is a replayed attack. None crosses the bound B.
      </figcaption>
      <ol className="mt-3 list-decimal space-y-1 pl-6 text-t17 sm:hidden">
        {ATTACKS.map((a) => (
          <li key={a.label}>{a.label}</li>
        ))}
      </ol>
      {!reduce && (
        <PressButton
          type="button"
          onClick={replay}
          className="mt-3 rounded-ctl text-t17 underline underline-offset-4"
        >
          Replay attacks
        </PressButton>
      )}
    </figure>
  );
}
