import Link from 'next/link';

const REPO_URL = 'https://github.com/adityagavane47/Kavach';
const AUTHOR_GITHUB_URL = 'https://github.com/adityagavane47';

export function Footer() {
  return (
    <footer className="border-t border-steel px-6 py-12 sm:px-12 lg:pl-24 lg:pr-12">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <a href={REPO_URL} className="underline underline-offset-4" target="_blank" rel="noreferrer">
          GitHub
        </a>
        <Link href="/docs" className="underline underline-offset-4">
          Docs
        </Link>
        <Link href="/fleet" className="underline underline-offset-4">
          Fleet
        </Link>
      </div>
      <p className="mt-3 text-steel">Unaudited hackathon code. Ethereum Sepolia.</p>
      <p className="mt-1 text-steel">
        Built by Aditya Gavane ·{' '}
        <a
          href={AUTHOR_GITHUB_URL}
          className="underline underline-offset-4 hover:text-ink"
          target="_blank"
          rel="noreferrer"
        >
          GitHub
        </a>
      </p>
    </footer>
  );
}
