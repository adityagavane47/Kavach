'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FLEET_ROLL } from '@/lib/bound';
import { navigateWithTransition } from '@/lib/viewTransition';

export function FleetRoll() {
  const router = useRouter();
  return (
    <section className="border-t border-steel px-6 py-20 sm:px-12 lg:pl-24 lg:pr-12">
      <h2 className="text-t33">The fleet</h2>
      <p className="mt-4">Every agent is an ENS name under kavach.eth. Role and model are read from its records.</p>
      <ul className="mt-10 max-w-3xl">
        {FLEET_ROLL.map((a) => (
          <li key={a.ens} className="border-t border-steel last:border-b">
            <Link
              href="/fleet"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                if (navigateWithTransition(router, '/fleet')) e.preventDefault();
              }}
              className="grid grid-cols-1 gap-x-6 py-4 underline-offset-4 hover:underline sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,2fr)]"
            >
              <span className="font-semibold">{a.ens}</span>
              <span>{a.role}</span>
              <span className="text-steel">{a.model}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
