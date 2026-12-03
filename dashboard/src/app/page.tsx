import { Hero } from '@/components/landing/Hero';
import { StopsTable } from '@/components/landing/StopsTable';
import { TradeFlow } from '@/components/landing/TradeFlow';
import { BoundSection } from '@/components/landing/BoundSection';
import { FleetRoll } from '@/components/landing/FleetRoll';
import { Footer } from '@/components/landing/Footer';

export default function Landing() {
  return (
    <main className="overflow-x-clip">
      <Hero />
      <StopsTable />
      <TradeFlow />
      <BoundSection />
      <FleetRoll />
      <Footer />
    </main>
  );
}
