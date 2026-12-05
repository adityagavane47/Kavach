import { Hero } from '@/components/landing/Hero';
import { StopsTable } from '@/components/landing/StopsTable';
import { TradeFlow } from '@/components/landing/TradeFlow';
import { BoundSection } from '@/components/landing/BoundSection';
import { ProvenOnSepolia } from '@/components/landing/ProvenOnSepolia';
import { FleetRoll } from '@/components/landing/FleetRoll';
import { BuiltWith } from '@/components/landing/BuiltWith';
import { AgentMcpSection } from '@/components/landing/AgentMcpSection';
import { Footer } from '@/components/landing/Footer';

export default function Landing() {
  return (
    <main className="overflow-x-clip">
      <Hero />
      <StopsTable />
      <TradeFlow />
      <BoundSection />
      <ProvenOnSepolia />
      <FleetRoll />
      <BuiltWith />
      <AgentMcpSection />
      <Footer />
    </main>
  );
}
