'use client';

import { AnimatePresence, motion } from 'motion/react';
import type { AgentInfo } from '@shared/events';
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

/** Crossfades when the status changes. Frozen shows a lock. */
function StatusPill({ status }: { status: AgentInfo['status'] }) {
  return (
    <span className="relative inline-grid">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={status}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={SPRING}
          className={`inline-flex items-center gap-1.5 border px-2 py-0.5 font-semibold ${STATUS[status]}`}
        >
          {status === 'frozen' && <Lock />}
          {status}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export function FleetPanel({ agents }: { agents: AgentInfo[] }) {
  return (
    <section aria-labelledby="fleet-h">
      <h2 id="fleet-h" className="text-t21">Fleet</h2>
      <ul className="mt-4">
        {agents.map((a) => (
          <li key={a.ens || a.name} className="border-t border-steel py-4 last:border-b">
            <div className="flex items-baseline justify-between gap-3">
              <span className="break-all font-semibold">{a.ens || a.name}</span>
              <StatusPill status={a.status} />
            </div>
            <p className="mt-1 text-steel">{[a.role, a.model].filter(Boolean).join(', ')}</p>
            {a.account && !a.ens && (
              <a
                href={`https://sepolia.etherscan.io/address/${a.account}`}
                target="_blank"
                rel="noreferrer"
                className="tnum mt-1 block text-steel underline underline-offset-4"
              >
                {a.account.slice(0, 6)}…{a.account.slice(-4)}
              </a>
            )}
            {a.ens && (
              <p className={`mt-1 ${a.verified ? 'text-settled' : 'text-oxblood'}`}>
                {a.verified ? 'Verified against on-chain limits' : 'ENS limits do not match on-chain'}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
