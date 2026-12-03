type Router = { push: (href: string) => void };

let pending: (() => void) | null = null;

/** Called by MotionProvider once the new route has committed. */
export function resolveNavTransition() {
  pending?.();
  pending = null;
}

/**
 * Navigate inside a View Transition so elements sharing a view-transition-name
 * (the bound number) morph between pages. Returns false when unsupported or when the
 * user prefers reduced motion; the caller should then let the normal navigation run.
 */
export function navigateWithTransition(router: Router, href: string): boolean {
  const doc = document as Document & {
    startViewTransition?: (cb: () => Promise<void>) => unknown;
  };
  if (!doc.startViewTransition) return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  doc.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        pending = resolve;
        router.push(href);
        window.setTimeout(resolveNavTransition, 1500); // never hang the page
      }),
  );
  return true;
}
