'use client';

import { useEffect, useState } from 'react';
import { useKavachFeed } from '@/lib/useKavachFeed';
import { useLiveFeed } from '@/lib/useLiveFeed';
import { Header } from './Header';
import { FleetPanel } from './FleetPanel';
import { ActivityFeed } from './ActivityFeed';
import { ApprovalQueue } from './ApprovalQueue';

function MockDashboard() {
  const { events, agents, queue, pendingRule } = useKavachFeed();
  return (
    <Layout header={<Header pendingRule={pendingRule} />}>
      <FleetPanel agents={agents} />
      <ActivityFeed events={events} hydrated={events.length > 0} />
      <ApprovalQueue queue={queue} />
    </Layout>
  );
}

function LiveDashboard() {
  const { events, agents, queue, pendingRule, bound, feedReconnecting, feedHydrated, refresh } = useLiveFeed();
  return (
    <Layout header={<Header pendingRule={pendingRule} live={bound} feedReconnecting={feedReconnecting} />}>
      <FleetPanel agents={agents} />
      <ActivityFeed events={events} hydrated={feedHydrated} live block={bound.block} />
      <ApprovalQueue queue={queue} live paused={bound.paused} onDone={refresh} />
    </Layout>
  );
}

function Layout({ header, children }: { header: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      {header}
      <main className="grid flex-1 grid-cols-1 gap-10 px-6 py-10 sm:px-12 lg:grid-cols-[260px_minmax(0,1fr)_340px] lg:gap-12 lg:pl-24 lg:pr-12">
        {children}
      </main>
    </div>
  );
}

/** Live Sepolia reads by default. `/fleet?mock=1` keeps the mock generator. */
export function Dashboard() {
  const [mode, setMode] = useState<'mock' | 'live' | null>(null);
  useEffect(() => {
    setMode(new URLSearchParams(window.location.search).get('mock') === '1' ? 'mock' : 'live');
  }, []);
  if (mode === null) return <div className="min-h-screen" />;
  return mode === 'mock' ? <MockDashboard /> : <LiveDashboard />;
}
