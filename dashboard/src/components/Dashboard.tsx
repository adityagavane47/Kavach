'use client';

import { useKavachFeed } from '@/lib/useKavachFeed';
import { Header } from './Header';
import { FleetPanel } from './FleetPanel';
import { ActivityFeed } from './ActivityFeed';
import { ApprovalQueue } from './ApprovalQueue';

export function Dashboard() {
  const { events, agents, queue, pendingRule } = useKavachFeed();
  return (
    <div className="flex min-h-screen flex-col">
      <Header pendingRule={pendingRule} />
      <main className="grid flex-1 grid-cols-1 gap-10 px-6 py-10 sm:px-12 lg:grid-cols-[260px_minmax(0,1fr)_340px] lg:gap-12 lg:pl-24 lg:pr-12">
        <FleetPanel agents={agents} />
        <ActivityFeed events={events} />
        <ApprovalQueue queue={queue} />
      </main>
    </div>
  );
}
