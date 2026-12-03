'use client';

import { useRouter } from 'next/navigation';
import { MotionLink, PRESS } from '../Press';
import { navigateWithTransition } from '@/lib/viewTransition';

export function OpenFleetLink() {
  const router = useRouter();
  return (
    <MotionLink
      href="/fleet"
      whileTap={{ scale: 0.97 }}
      transition={PRESS}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        if (navigateWithTransition(router, '/fleet')) e.preventDefault();
      }}
      className="inline-block rounded-ctl bg-brass px-6 py-3 text-t21 font-bold text-ink"
    >
      Open the live fleet
    </MotionLink>
  );
}
