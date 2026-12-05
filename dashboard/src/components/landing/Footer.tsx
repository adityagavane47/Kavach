import Link from 'next/link';
import { GITHUB_URL } from '@/lib/bound';

export function Footer() {
  return (
    <footer className="border-t border-steel px-6 py-12 sm:px-12 lg:pl-24 lg:pr-12">
      <p>Built on ENS, Uniswap and Bloxchain Protocol for ETHGlobal Agentic Markets.</p>
      <p className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
        <Link href="/fleet" className="underline underline-offset-4">
          Live fleet
        </Link>
        <Link href="/docs" className="underline underline-offset-4">
          Docs
        </Link>
        <a href={GITHUB_URL} className="underline underline-offset-4" target="_blank" rel="noreferrer">
          Kavach on GitHub
        </a>
      </p>
    </footer>
  );
}
