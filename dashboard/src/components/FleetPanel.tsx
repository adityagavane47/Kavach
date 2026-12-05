'use client';

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { AgentInfo } from '@shared/events';
import { etherscanAddr, shortAddr } from '@/lib/chain';
import { ensAppUrl, parseAnalystSignal } from '@/lib/ens';
import { useNow } from '@/lib/useKavachFeed';
import type { FleetAgent } from '@/lib/useLiveFeed';
import { SPRING } from '@/lib/motion';
import { ContextDrawer } from './ContextDrawer';

const STATUS: Record<AgentInfo['status'], string> = {
  active: 'text-settled border-settled',
  frozen: 'text-oxblood border-oxblood',
  fired: 'text-steel border-steel',
};

const Lock = () => (
  <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden className="shrink-0">
    <rect x="4" y="9" width="12" height="8" fill="none" stroke="currentColor" strokeWidth="2" />
    <path d="M7 9V6a3 3 0 0 1 6 0v3" fill="none" stroke="currentColor" strokeWidth="2" />
  </svg>
);

const Check = () => (
  <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden className="shrink-0">
    <path d="M3 10.5 8 15.5 17 5" fill="none" stroke="currentColor" strokeWidth="2.5" />
  </svg>
);

/** Crossfades when the status changes. Frozen shows a lock and flashes once when newly frozen. */
function StatusPill({
  status,
  label,
  flash,
  reduce,
}: {
  status: AgentInfo['status'];
  label?: string;
  flash: boolean;
  reduce: boolean;
}) {
  const text = label || status;
  return (
    <span className="relative inline-grid shrink-0">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          initial={reduce ? false : { opacity: 0 }}
          animate={
            flash && !reduce
              ? { opacity: 1, backgroundColor: ['rgba(138, 46, 55, 0.28)', 'rgba(138, 46, 55, 0)'] }
              : { opacity: 1 }
          }
          exit={reduce ? undefined : { opacity: 0 }}
          transition={
            flash && !reduce
              ? { opacity: SPRING, backgroundColor: { duration: 0.85, ease: 'easeOut' } }
              : reduce
                ? { duration: 0 }
                : SPRING
          }
          className={`inline-flex items-center gap-1 border px-1.5 py-0.5 text-[13px] font-semibold leading-none ${STATUS[status]}`}
        >
          {status === 'frozen' && <Lock />}
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function AgentRow({
  a,
  now,
  reduce,
  onOpenContext,
}: {
  a: FleetAgent;
  now: number | null;
  reduce: boolean;
  onOpenContext: (target: { name: string; text: string }) => void;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isAnalyst = a.name === 'analyst';
  const name = a.ens || a.name;
  const url = a.ensUrl ?? (a.ens ? ensAppUrl(a.ens) : undefined);
  const roleText = isAnalyst ? 'analyst: no trading seat' : (a.live ? (a.ensRole || 'role unset') : a.role);
  const modelText = a.live ? (a.ensModel || 'model unset') : a.model;
  const roleModel = [roleText, modelText].filter(Boolean).join(' · ');

  const effectiveStatus: AgentInfo['status'] = a.onChainFrozen ? 'frozen' : a.status;
  const statusLabel = effectiveStatus === 'frozen' ? 'frozen' : (a.live ? (a.ensStatus || 'unset') : a.status);
  const isFrozen = effectiveStatus === 'frozen';
  const signal = isAnalyst && a.live ? parseAnalystSignal(a.ensSignal, now) : null;

  const prevStatusRef = useRef<AgentInfo['status']>(effectiveStatus);
  const [flashFrozen, setFlashFrozen] = useState(false);

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = effectiveStatus;
    if (prev !== 'frozen' && effectiveStatus === 'frozen' && !reduce) {
      setFlashFrozen(true);
      const id = window.setTimeout(() => setFlashFrozen(false), 900);
      return () => window.clearTimeout(id);
    }
  }, [effectiveStatus, reduce]);

  const dimClass = `${reduce ? '' : 'transition-opacity duration-500 '}${isFrozen ? 'opacity-60' : 'opacity-100'}`;
  const hasDetails =
    a.live &&
    (Boolean(a.ensResolver) ||
      Boolean(a.agentContext) ||
      Boolean(a.onChainFrozen) ||
      Boolean(a.accountConsent) ||
      typeof a.onChainTrader === 'boolean' ||
      !a.verified);
  const ac = a.accountConsent;

  return (
    <li className="border-t border-steel py-4 first:border-t-0 last:border-b">
      <div className="space-y-1">
        {/* Line 1: ENS name + verified check + status badge */}
        <div className="flex items-center justify-between gap-2">
          <div className={`flex min-w-0 items-center gap-1.5 ${dimClass}`}>
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                title={name}
                className="truncate font-semibold underline underline-offset-4"
              >
                {name}
              </a>
            ) : (
              <span title={name} className="truncate font-semibold">
                {name}
              </span>
            )}
            {a.verified && (
              <span className="inline-flex shrink-0 items-center text-settled" title="Verified against on-chain limits">
                <Check />
                <span className="sr-only">Verified against on-chain limits</span>
              </span>
            )}
          </div>
          <StatusPill status={effectiveStatus} label={statusLabel} flash={flashFrozen} reduce={reduce} />
        </div>

        {!a.verified && (
          <p className={`text-[13px] leading-snug text-oxblood ${dimClass}`} role="status">
            {a.verifyReason ?? 'ENS limits do not match on-chain'}
          </p>
        )}

        {/* Line 2: role · model */}
        <p className={`truncate text-[15px] leading-snug text-steel ${dimClass}`} title={roleModel}>
          {roleModel}
        </p>

        {/* Line 3: address · ERC-8004 #id + ENSIP-25 · details ▸ */}
        <div className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[14px] leading-snug text-steel ${dimClass}`}>
          {a.account ? (
            <a
              href={etherscanAddr(a.account)}
              target="_blank"
              rel="noreferrer"
              className="tnum underline underline-offset-4 hover:text-ink"
            >
              {shortAddr(a.account)}
            </a>
          ) : a.live ? (
            <span className="text-oxblood">No ENS addr</span>
          ) : null}

          {a.live && a.erc8004Id && (
            <>
              {a.account && <span aria-hidden>·</span>}
              <span className="inline-flex items-center gap-1">
                <a
                  href={a.erc8004Url}
                  target="_blank"
                  rel="noreferrer"
                  className="tnum underline underline-offset-4 hover:text-ink"
                >
                  ERC-8004 #{a.erc8004Id}
                </a>
                {a.erc8004Registered && (
                  <span className="inline-flex items-center text-settled" title="ENSIP-25 agent-registration verified">
                    <Check />
                    <span className="sr-only">ENSIP-25 registered</span>
                  </span>
                )}
              </span>
            </>
          )}

          {hasDetails && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                onClick={() => setDetailsOpen((o) => !o)}
                aria-expanded={detailsOpen}
                className="underline underline-offset-4 hover:text-ink"
              >
                {detailsOpen ? 'details ▾' : 'details ▸'}
              </button>
            </>
          )}
        </div>

        {/* Compact operated account + consent & payment preference lines */}
        {a.live && ac && (
          <div className={`space-y-0.5 text-[14px] leading-snug ${dimClass}`}>
            <p className="tnum text-steel">
              Operates{' '}
              {ac.operatedAddress ? (
                <a
                  href={etherscanAddr(ac.operatedAddress)}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-4 hover:text-ink"
                >
                  {shortAddr(ac.operatedAddress)}
                </a>
              ) : (
                'unset'
              )}{' '}
              ·{' '}
              <span className={ac.allValid ? 'font-semibold text-settled' : 'font-semibold text-oxblood'}>
                consent {ac.allValid ? '✓' : '✗'}
              </span>
            </p>
            <p className="tnum text-steel">
              {ac.paymentSummary.valid && ac.paymentSummary.payTo ? (
                <>
                  Paid in {ac.paymentSummary.symbol} on {ac.paymentSummary.chainLabel} →{' '}
                  <a
                    href={etherscanAddr(ac.paymentSummary.payTo)}
                    target="_blank"
                    rel="noreferrer"
                    className="underline underline-offset-4 hover:text-ink"
                  >
                    {shortAddr(ac.paymentSummary.payTo)}
                  </a>
                </>
              ) : (
                'Payment preference unset'
              )}
            </p>
          </div>
        )}

        {/* Line 3b (analyst): live parsed signal always visible */}
        {isAnalyst && a.live && (
          <div className={`border-l-2 border-steel pl-2 text-[14px] leading-snug ${dimClass}`}>
            {signal ? (
              <p className="tnum text-ink">
                <span className="font-semibold">{signal.bias}</span>
                <span className="text-steel">
                  {' '}
                  · vol {signal.volatility} · max {signal.maxSize} · {signal.twapDevBps} bps ·{' '}
                </span>
                <span className="text-settled">{signal.updatedLabel}</span>
              </p>
            ) : (
              <p className="text-steel">No current signal: traders use neutral, minimum size</p>
            )}
          </div>
        )}

        {/* Expandable details drawer */}
        <AnimatePresence initial={false}>
          {detailsOpen && hasDetails && (
            <motion.div
              key="details"
              initial={reduce ? false : { height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={reduce ? undefined : { height: 0, opacity: 0 }}
              transition={reduce ? { duration: 0 } : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className={`overflow-hidden ${dimClass}`}
            >
              <div className="mt-2 space-y-1 border-l-2 border-steel/60 pl-2.5 text-[14px] leading-snug text-steel">
                {a.ensResolver && (
                  <p className="tnum">
                    Resolver:{' '}
                    <a
                      href={etherscanAddr(a.ensResolver)}
                      target="_blank"
                      rel="noreferrer"
                      className="underline underline-offset-4 hover:text-ink"
                    >
                      {shortAddr(a.ensResolver)}
                    </a>
                  </p>
                )}
                {isAnalyst ? (
                  <p>On-chain trader: no trading seat (advisory only)</p>
                ) : (
                  <>
                    {typeof a.onChainTrader === 'boolean' && (
                      <p>On-chain trader (Config): {a.onChainTrader ? 'active' : 'inactive'}</p>
                    )}
                    {a.onChainFrozen && (
                      <p className="font-semibold text-oxblood">Frozen on-chain (Config)</p>
                    )}
                  </>
                )}
                {!a.verified && (
                  <p className="text-oxblood">
                    Limits mismatch: {a.verifyReason ?? 'ENS limits do not match on-chain'}
                  </p>
                )}
                {ac && (
                  <div className="space-y-1.5 border-t border-steel/40 pt-1.5">
                    {!ac.allValid && ac.failures.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-oxblood">
                        {ac.failures.map((f) => (
                          <li key={f}>{f}</li>
                        ))}
                      </ul>
                    )}
                    <div>
                      <p className="font-semibold text-ink">Agent consent</p>
                      <p className="break-words">{ac.agentConsentMessage ?? 'missing'}</p>
                      <p className="tnum">
                        Recovered:{' '}
                        <span className={ac.agentConsentValid ? 'text-settled' : 'text-oxblood'}>
                          {ac.agentRecovered ? shortAddr(ac.agentRecovered) : 'unrecoverable'}
                        </span>
                        {ac.expectedSigner && ` (expected ${shortAddr(ac.expectedSigner)})`}
                      </p>
                    </div>
                    {ac.isTraderSeat && (
                      <div>
                        <p className="font-semibold text-ink">Owner consent</p>
                        <p className="break-words">{ac.ownerConsentMessage ?? 'missing'}</p>
                        <p className="tnum">
                          Recovered:{' '}
                          <span className={ac.ownerConsentValid ? 'text-settled' : 'text-oxblood'}>
                            {ac.ownerRecovered ? shortAddr(ac.ownerRecovered) : 'unrecoverable'}
                          </span>
                        </p>
                        <p className="tnum">
                          On-chain owner():{' '}
                          <span className={ac.onChainOwnerMatches ? 'text-settled' : 'text-oxblood'}>
                            {ac.onChainOwner ? shortAddr(ac.onChainOwner) : 'unavailable'}{' '}
                            {ac.onChainOwnerMatches ? '✓' : '✗'}
                          </span>
                        </p>
                        <p className="tnum">
                          hasRole(KAVACH_TRADER):{' '}
                          <span className={ac.onChainHasTraderRole === true ? 'text-settled' : 'text-oxblood'}>
                            {ac.onChainHasTraderRole === null
                              ? 'unavailable'
                              : ac.onChainHasTraderRole
                                ? 'true ✓'
                                : 'false ✗'}
                          </span>
                        </p>
                      </div>
                    )}
                  </div>
                )}
                {a.agentContext && (
                  <p>
                    <button
                      type="button"
                      onClick={() => onOpenContext({ name, text: a.agentContext! })}
                      className="underline underline-offset-4 hover:text-ink"
                    >
                      View context
                    </button>
                  </p>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </li>
  );
}

const DEFAULT_ENDPOINT_WEB = 'https://kavach-ebon.vercel.app';

export function FleetPanel({ agents }: { agents: FleetAgent[] }) {
  const now = useNow();
  const reduce = !!useReducedMotion();
  const [contextTarget, setContextTarget] = useState<{ name: string; text: string } | null>(null);
  const rawEndpoint = agents.find((a) => a.endpointWeb)?.endpointWeb ?? DEFAULT_ENDPOINT_WEB;
  const endpointHref = /^https?:\/\//.test(rawEndpoint) ? rawEndpoint : `https://${rawEndpoint}`;
  const endpointDisplay = rawEndpoint.replace(/^https?:\/\//, '').replace(/\/+$/, '');

  return (
    <section aria-labelledby="fleet-h">
      <h2 id="fleet-h" className="text-t21">Fleet</h2>
      <p className="mt-1 text-[14px] leading-snug text-steel">
        <code>agent-endpoint[web]</code> for all agents:{' '}
        <a href={endpointHref} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-ink">
          {endpointDisplay}
        </a>
      </p>
      <ul className="mt-3">
        {agents.map((a) => (
          <AgentRow
            key={a.ens || a.name}
            a={a}
            now={now}
            reduce={reduce}
            onOpenContext={setContextTarget}
          />
        ))}
        {agents.length === 0 && <li className="text-steel">Resolving fleet from ENS</li>}
      </ul>
      <ContextDrawer target={contextTarget} onClose={() => setContextTarget(null)} />
    </section>
  );
}
