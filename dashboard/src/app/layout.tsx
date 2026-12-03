import type { Metadata } from 'next';
import { Archivo } from 'next/font/google';
import './globals.css';
import { MotionProvider } from '@/components/MotionProvider';

// One family. Variable weight + width axis; next/font self-hosts it so there is no layout shift.
const archivo = Archivo({
  subsets: ['latin'],
  axes: ['wdth'],
  variable: '--font-archivo',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Kavach: a fixed ceiling on what your agent fleet can lose',
  description:
    'Kavach is a bounded-loss control plane for AI agent fleets. The worst-case loss is a published number, even if agents and the admin key are hacked.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={archivo.variable}>
      <body className="min-h-screen bg-fog font-sans text-ink antialiased"><MotionProvider>{children}</MotionProvider></body>
    </html>
  );
}
