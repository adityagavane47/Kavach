'use client';

import { MotionConfig } from 'motion/react';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { resolveNavTransition } from '@/lib/viewTransition';

/** Reduced-motion users get final states instantly (transform/layout animations are disabled). */
export function MotionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // Tells a pending View Transition that the new route has rendered.
  useEffect(() => {
    const id = requestAnimationFrame(resolveNavTransition);
    return () => cancelAnimationFrame(id);
  }, [pathname]);
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}
