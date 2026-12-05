'use client';

import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { AgentInfo } from '@shared/events';
import { etherscanAddr, shortAddr } from '@/lib/chain';
import { ensAppUrl, parseAnalystSignal } from '@/lib/ens';
import { useNow } from '@/lib/useKavachFeed';
import type { FleetAgent } from '@/lib/useLiveFeed';
import { SPRING } from '@/lib/motion';

const STATUS: Record<AgentInfo['status'], string> = {
  active: 'text-settled border-settled',
  frozen: 'text-steel border-steel',
  fired: 'text-steel border-steel',
};

const Lock = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden className="shrink-0">
    <rect x="4" y="9" width="12" height="8" fill="none" stroke="currentColor" strokeWidth="2" />
    <path d="M7 9V6a3 3 0 0 1 6 0v3" fill="none" stroke="currentColor" strokeWidth="2" />
  </svg>
);

const Check = () => (
  <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden className="shrink-0">
    <path d="M3 10.5 8 15.5 17 5" fill="none" stroke="currentColor" strokeWidth="2.5" />
  </svg>
);

/** Crossfades when the status changes. Frozen shows a lock. */
function StatusPill({ status, label }: { status: AgentInfo['status']; label?: string }) {
  const text = label || status;
  return (
    <span className="relative inline-grid">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={SPRING}
          className={`inline-flex items-center gap-1.5 border px-2 py-0.5 font-semibold ${STATUS[status]}`}
        >
          {status === 'frozen' && <Lock />}
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function AgentRow({ a, now }: { a: FleetAgent; now: number | null }) {
  const [contextOpen, setContextOpen] = useState(false);
  const isAnalyst = a.name === 'analyst';
  const name = a.ens || a.name;
  const url = a.ensUrl ?? (a.ens ? ensAppUrl(a.ens) : undefined);
  const roleText = isAnalyst ? 'analyst: no trading seat' : (a.live ? (a.ensRole || 'role unset') : a.role);
  const modelText = a.live ? (a.ensModel || 'model unset') : a.model;
  const statusLabel = a.live ? (a.ensStatus || 'unset') : a.status;
  const signal = isAnalyst && a.live ? parseAnalystSignal(a.ensSignal, now) : null;

  return (
    <li className="border-t border-steel py-4 last:border-b">
      <div className="flex items-baseline justify-between gap-3">
        {url ? (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="break-all font-semibold underline underline-offset-4"
          >
            {name}
          </a>
        ) : (
          <span className="break-all font-semibold">{name}</span>
        )}
        <StatusPill status={a.status} label={statusLabel} />
      </div>
      <p className="mt-1 text-steel">{[roleText, modelText].filter(Boolean).join(', ')}</p>
      {a.live && (a.account ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-steel">
          <a
            href={etherscanAddr(a.account)}
            target="_blank"
            rel="noreferrer"
            className="tnum underline underline-offset-4"
          >
            {shortAddr(a.account)}
          </a>
          {isAnalyst && a.ensResolver && (
            <a
              href={etherscanAddr(a.ensResolver)}
              target="_blank"
              rel="noreferrer"
              className="tnum underline underline-offset-4"
            >
              resolver {shortAddr(a.ensResolver)}
            </a>
          )}
        </div>
      ) : (
        <p className="mt-1 text-oxblood">No ENS addr record</p>
      ))}
      {a.live && a.erc8004Id && (
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <a
            href={a.erc8004Url}
            target="_blank"
            rel="noreferrer"
            className="tnum text-steel underline underline-offset-4"
          >
            ERC-8004 #{a.erc8004Id}
          </a>
          {a.erc8004Registered && (
            <span className="inline-flex items-center text-settled" title="ENSIP-25 agent-registration verified">
              <Check />
              <span className="sr-only">ENSIP-25 registered</span>
            </span>
          )}
        </div>
      )}
      {isAnalyst && a.live && (
        <div className="mt-2 border-l-2 border-steel pl-3 text-[15px]">
          {signal ? (
            <dl className="tnum grid grid-cols-[6.5rem_1fr] gap-y-0.5">
              <dt className="text-steel">Signal</dt>
              <dd className="font-semibold">{signal.bias}</dd>
              <dt className="text-steel">Volatility</dt>
              <dd>{signal.volatility}</dd>
              <dt className="text-steel">Max size</dt>
              <dd>{signal.maxSize}</dd>
              <dt className="text-steel">TWAP dev</dt>
              <dd>{signal.twapDevBps} bps</dd>
              <dt className="text-steel">Freshness</dt>
              <dd className="text-settled">{signal.updatedLabel}</dd>
            </dl>
          ) : (
            <p className="text-steel">No current signal: traders use neutral, minimum size</p>
          )}
        </div>
      )}
      {a.live && a.endpointWeb && (
        <p className="mt-1 break-all text-steel">
          {/^https?:\/\//.test(a.endpointWeb) ? (
            <a href={a.endpointWeb} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              {a.endpointWeb}
            </a>
          ) : (
            a.endpointWeb
          )}
        </p>
      )}
      {a.live && a.agentContext && (
        <div className="mt-1">
          <button
            type="button"
            onClick={() => setContextOpen((o) => !o)}
            aria-expanded={contextOpen}
            className="text-steel underline underline-offset-4"
          >
            {contextOpen ? 'Hide context' : 'View context'}
          </button>
          {contextOpen && (
            <pre className="mt-2 whitespace-pre-wrap break-words border-l-2 border-steel pl-3 font-sans text-steel">
              {a.agentContext}
            </pre>
          )}
        </div>
      )}
      {a.onChainFrozen && a.ensStatus !== 'frozen' && (
        <p className="mt-1 text-oxblood">Frozen on-chain (Config)</p>
      )}
      <p className={`mt-1 ${a.verified ? 'text-settled' : 'text-oxblood'}`} role={a.verified ? undefined : 'status'}>
        {a.verified
          ? 'Verified against on-chain limits'
          : (a.verifyReason ?? 'ENS limits do not match on-chain')}
      </p>
    </li>
  );
}

export function FleetPanel({ agents }: { agents: FleetAgent[] }) {
  const now = useNow();
  return (
    <section aria-labelledby="fleet-h">
      <h2 id="fleet-h" className="text-t21">Fleet</h2>
      <ul className="mt-4">
        {agents.map((a) => (
          <AgentRow key={a.ens || a.name} a={a} now={now} />
        ))}
        {agents.length === 0 && <li className="text-steel">Resolving fleet from ENS</li>}
      </ul>
    </section>
  );
}
