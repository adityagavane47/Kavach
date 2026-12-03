import { Providers } from '@/components/Providers';

export const metadata = { title: 'Kavach fleet' };

export default function FleetLayout({ children }: { children: React.ReactNode }) {
  return <Providers>{children}</Providers>;
}
