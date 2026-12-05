'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CONFIG, accountOf, configAbi, publicClient, type KnownName } from '@/lib/chain';
import { ensName, readEnsFleetCached } from '@/lib/ens';
import { navigateWithTransition } from '@/lib/viewTransition';

interface FleetRowItem {
  label: string;
  ens: string;
  role: string;
  status: string;
  tone: 'settled' | 'oxblood' | 'steel';
}

const ORDER = ['alpha', 'gamma', 'delta', 'risk', 'analyst'] as const;

const DEFAULT_ROLES: Record<(typeof ORDER)[number], string> = {
  alpha: 'trader',
  gamma: 'trader',
  delta: 'trader',
  risk: 'risk co-signer',
  analyst: 'analyst: no trading seat',
};

const INITIAL_ROWS: FleetRowItem[] = ORDER.map((label) => ({
  label,
  ens: ensName(label),
  role: DEFAULT_ROLES[label],
  status: 'reading…',
  tone: 'steel',
}));

function statusTone(status: string): FleetRowItem['tone'] {
  if (status === 'active') return 'settled';
  if (status === 'frozen') return 'oxblood';
  return 'steel';
}

const TONE_CLASS: Record<FleetRowItem['tone'], string> = {
  settled: 'text-settled',
  oxblood: 'text-oxblood',
  steel: 'text-steel',
};

export function FleetRoll() {
  const router = useRouter();
  const [rows, setRows] = useState<FleetRowItem[]>(INITIAL_ROWS);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const [snap, deltaActive, ...frozenFlags] = await Promise.all([
          readEnsFleetCached(),
          publicClient.readContract({
            address: CONFIG,
            abi: configAbi,
            functionName: 'isTrader',
            args: [accountOf('delta')],
          }) as Promise<boolean>,
          ...(['alpha', 'gamma', 'delta', 'risk'] as const).map(
            (l) =>
              publicClient.readContract({
                address: CONFIG,
                abi: configAbi,
                functionName: 'frozen',
                args: [accountOf(l as KnownName)],
              }) as Promise<boolean>,
          ),
        ]);

        if (cancelled) return;
        const byLabel = new Map(snap.agents.map((a) => [a.label, a]));
        const frozenMap = new Map<string, boolean>([
          ['alpha', frozenFlags[0] ?? false],
          ['gamma', frozenFlags[1] ?? false],
          ['delta', frozenFlags[2] ?? false],
          ['risk', frozenFlags[3] ?? false],
        ]);

        setRows(
          ORDER.map((label) => {
            const rec = byLabel.get(label);
            const role = label === 'analyst' ? DEFAULT_ROLES.analyst : (rec?.role || DEFAULT_ROLES[label]);
            const isFrozen = frozenMap.get(label) ?? false;
            const status = isFrozen
              ? 'frozen'
              : rec?.status || (label === 'delta' ? (deltaActive ? 'active' : 'inactive') : 'unknown');
            return {
              label,
              ens: rec?.ens ?? ensName(label),
              role,
              status,
              tone: statusTone(status),
            };
          }),
        );
      } catch (err) {
        console.warn('[kavach] landing fleet read failed', err);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  const goFleet = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    if (navigateWithTransition(router, '/fleet')) e.preventDefault();
  };

  return (
    <section className="border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">The fleet</h2>
      <p className="mt-4">Every agent is an ENS name under kavach.eth. Role and live status are read from its records.</p>
      <ul className="mt-10 max-w-3xl">
        {rows.map((a) => (
          <li key={a.ens} className="border-t border-steel last:border-b">
            <Link
              href="/fleet"
              onClick={goFleet}
              className="grid grid-cols-1 gap-x-6 py-4 underline-offset-4 hover:underline sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)]"
            >
              <span className="font-semibold">{a.ens}</span>
              <span className="text-steel">{a.role}</span>
              <span className={`font-semibold sm:text-right ${TONE_CLASS[a.tone]}`}>{a.status}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-6">
        <Link href="/fleet" onClick={goFleet} className="underline underline-offset-4">
          Open the live fleet
        </Link>
      </p>
    </section>
  );
}
