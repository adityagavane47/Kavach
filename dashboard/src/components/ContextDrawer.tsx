'use client';

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { etherscanAddr, shortAddr } from '@/lib/chain';

function AddressChip({ addr }: { addr: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(addr);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <span className="inline-flex items-baseline gap-1">
      <a
        href={etherscanAddr(addr)}
        target="_blank"
        rel="noreferrer"
        title={addr}
        className="tnum underline underline-offset-4 hover:text-ink"
      >
        {shortAddr(addr)}
      </a>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy address ${addr}`}
        className="rounded-ctl border border-steel/60 px-1.5 py-0.5 text-[12px] leading-none text-steel hover:border-ink hover:text-ink"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

const INLINE_RE = /(\*\*[^*]+\*\*|https?:\/\/[^\s)]+|\b0x[a-fA-F0-9]{40}\b)/g;

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let idx = 0;

  for (const m of text.matchAll(INLINE_RE)) {
    const start = m.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    let token = m[0];
    let trailing = '';

    if (token.startsWith('http://') || token.startsWith('https://')) {
      const punct = /[.,;:!?]+$/.exec(token);
      if (punct) {
        trailing = punct[0];
        token = token.slice(0, -trailing.length);
      }
      nodes.push(
        <a
          key={`u-${idx++}`}
          href={token}
          target="_blank"
          rel="noreferrer"
          className="break-all underline underline-offset-4 hover:text-ink"
        >
          {token}
        </a>,
      );
      if (trailing) nodes.push(trailing);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`b-${idx++}`} className="font-semibold text-ink">
          {renderInline(token.slice(2, -2))}
        </strong>,
      );
    } else if (/^0x[a-fA-F0-9]{40}$/.test(token)) {
      nodes.push(<AddressChip key={`a-${idx++}`} addr={token} />);
    } else {
      nodes.push(token);
    }

    last = start + m[0].length;
  }

  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function ReadableMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let bullets: string[] = [];
  let keyIdx = 0;

  const flushBullets = () => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul key={`ul-${keyIdx++}`} className="list-disc space-y-2 pl-5">
        {bullets.map((b, i) => (
          <li key={i}>{renderInline(b)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushBullets();
      continue;
    }
    if (line.startsWith('### ')) {
      flushBullets();
      blocks.push(
        <h4 key={`h3-${keyIdx++}`} className="pt-2 text-t17 font-semibold text-ink">
          {renderInline(line.slice(4))}
        </h4>,
      );
    } else if (line.startsWith('## ')) {
      flushBullets();
      blocks.push(
        <h3 key={`h2-${keyIdx++}`} className="pt-2 text-t21 font-semibold text-ink">
          {renderInline(line.slice(3))}
        </h3>,
      );
    } else if (line.startsWith('# ')) {
      flushBullets();
      blocks.push(
        <h3 key={`h1-${keyIdx++}`} className="text-t21 font-semibold text-ink">
          {renderInline(line.slice(2))}
        </h3>,
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      bullets.push(line.slice(2));
    } else {
      flushBullets();
      blocks.push(
        <p key={`p-${keyIdx++}`} className="text-ink">
          {renderInline(line)}
        </p>,
      );
    }
  }
  flushBullets();

  return <div className="space-y-3 text-t17 leading-relaxed">{blocks}</div>;
}

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
}

export function ContextDrawer({
  target,
  onClose,
}: {
  target: { name: string; text: string } | null;
  onClose: () => void;
}) {
  const reduce = !!useReducedMotion();
  const [tab, setTab] = useState<'readable' | 'raw'>('readable');
  const panelRef = useRef<HTMLElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (target) setTab('readable');
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = getFocusable(panelRef.current);
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey) {
          if (document.activeElement === first || !panelRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last.focus();
          }
        } else if (document.activeElement === last || !panelRef.current.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      prevFocus?.focus?.();
    };
  }, [target, onClose]);

  return (
    <AnimatePresence>
      {target && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <motion.div
            aria-hidden
            onClick={onClose}
            initial={reduce ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={reduce ? undefined : { opacity: 0 }}
            transition={reduce ? { duration: 0 } : { duration: 0.2 }}
            className="fixed inset-0 bg-ink/35"
          />

          <motion.aside
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="context-drawer-title"
            initial={reduce ? false : { x: '100%' }}
            animate={{ x: 0 }}
            exit={reduce ? undefined : { x: '100%' }}
            transition={reduce ? { duration: 0 } : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 flex h-full w-full flex-col border-l border-steel bg-fog text-ink sm:w-[560px]"
          >
            <div className="flex items-baseline justify-between gap-4 border-b border-steel px-6 py-5">
              <h2 id="context-drawer-title" className="break-all text-t21 font-semibold">
                {target.name} · agent-context
              </h2>
              <button
                ref={closeBtnRef}
                type="button"
                onClick={onClose}
                className="shrink-0 rounded-ctl border border-ink px-3 py-1 text-[15px] font-semibold hover:bg-ink/5"
              >
                Close
              </button>
            </div>

            <div role="tablist" aria-label="Context view" className="flex gap-6 border-b border-steel px-6">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'readable'}
                onClick={() => setTab('readable')}
                className={`border-b-2 py-3 text-[15px] font-semibold ${
                  tab === 'readable' ? 'border-ink text-ink' : 'border-transparent text-steel hover:text-ink'
                }`}
              >
                Readable
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'raw'}
                onClick={() => setTab('raw')}
                className={`border-b-2 py-3 text-[15px] font-semibold ${
                  tab === 'raw' ? 'border-ink text-ink' : 'border-transparent text-steel hover:text-ink'
                }`}
              >
                Raw record
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-6 py-6">
              {tab === 'readable' ? (
                <ReadableMarkdown text={target.text} />
              ) : (
                <div>
                  <p className="text-[14px] text-steel">
                    Read live from ENS: <span className="font-semibold text-ink">{target.name}</span> →{' '}
                    <code>agent-context</code> (ENSIP-26)
                  </p>
                  <pre className="mt-3 whitespace-pre-wrap break-words rounded-ctl bg-ink p-4 font-mono text-[14px] leading-relaxed text-fog">
                    {target.text}
                  </pre>
                </div>
              )}
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
