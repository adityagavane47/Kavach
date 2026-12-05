'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { decodeFunctionData, encodeFunctionData, type Address } from 'viem';
import { useWriteContract } from 'wagmi';
import type { KavachEvent } from '@shared/events';
import { SPRING } from '@/lib/motion';
import { countdown, etherscanTx } from '@/lib/format';
import {
  GUARDIAN, OP_STATUS, ROUTER, fmtToken, getOp, publicClient, routerAbi, shortAddr, symbolOf, etherscanAddr, type Op,
} from '@/lib/chain';
import { useNow } from '@/lib/useKavachFeed';
import { useSigner } from './WalletButton';
import { PressButton } from './Press';

type Held = Extract<KavachEvent, { type: 'TradeHeld' }> & { op?: Op };

/** Which guardian call the user is reviewing. */
type Action = { fn: 'approve' | 'cancel'; opId: string } | { fn: 'pause' };

/** Circular countdown: remaining share of the hold window. Turns Oxblood in the last fifth. */
function CountdownRing({ h, now }: { h: Held; now: number | null }) {
  const total = Math.max(1, h.deadline - h.ts);
  const frac = now == null ? 1 : Math.min(1, Math.max(0, (h.deadline - now) / total));
  const color = frac < 0.2 ? '#8A2E37' : '#10222F';
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" className="-rotate-90" aria-hidden>
      <circle cx="16" cy="16" r="13" fill="none" stroke="#5C6E7B" strokeWidth="1.5" />
      <motion.circle
        cx="16"
        cy="16"
        r="13"
        fill="none"
        stroke={color}
        strokeWidth="3"
        initial={false}
        animate={{ pathLength: frac }}
        transition={{ duration: 1, ease: 'linear' }}
      />
    </svg>
  );
}

/** Thin live countdown bar draining toward expiry. */
function CountdownBar({ h, now, reduce }: { h: Held; now: number | null; reduce: boolean }) {
  const total = Math.max(1, h.deadline - h.ts);
  const frac = now == null ? 1 : Math.min(1, Math.max(0, (h.deadline - now) / total));
  const color = frac < 0.2 ? 'bg-oxblood' : 'bg-brass';
  return (
    <div className="mt-2 h-1 w-full overflow-hidden bg-steel/25" aria-hidden>
      <motion.div
        className={`h-full origin-left ${color}`}
        initial={false}
        animate={{ scaleX: frac }}
        transition={reduce ? { duration: 0 } : { duration: 0.9, ease: 'linear' }}
      />
    </div>
  );
}

/**
 * Decoded view of the exact transaction that will be sent, shown BEFORE MetaMask opens.
 * The calldata is built here, then decoded back with the ABI, so what you read is what gets signed.
 */
function Review({
  action, onConfirm, onClose, busy, error, canSign, guardianAddress,
}: {
  action: Action; onConfirm: () => void; onClose: () => void; busy: string; error: string; canSign: boolean; guardianAddress: Address;
}) {
  const [op, setOp] = useState<Op | null>(null);
  const [opErr, setOpErr] = useState('');
  const args = action.fn === 'pause' ? [] : [BigInt(action.opId)];
  const data = encodeFunctionData({ abi: routerAbi, functionName: action.fn, args });
  const decoded = decodeFunctionData({ abi: routerAbi, data });

  useEffect(() => {
    if (action.fn === 'pause') return;
    getOp(BigInt(action.opId)).then(setOp, (e) => setOpErr(String(e?.shortMessage ?? e)));
  }, [action]);

  const stale = op != null && (op.status !== 1 || op.deadline <= Math.floor(Date.now() / 1000));
  return (
    <div className="mt-3 border-2 border-ink p-3" role="group" aria-label="Review transaction before signing">
      <p className="font-semibold">Review before signing</p>
      <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-y-1 break-all">
        <dt className="text-steel">Contract</dt>
        <dd><a className="underline underline-offset-4" href={etherscanAddr(ROUTER)} target="_blank" rel="noreferrer">KavachRouter {shortAddr(ROUTER)}</a></dd>
        <dt className="text-steel">Call</dt>
        <dd className="tnum">{decoded.functionName}({(decoded.args ?? []).map(String).join(', ')})</dd>
        <dt className="text-steel">Calldata</dt>
        <dd className="tnum text-steel">{data}</dd>
        <dt className="text-steel">Signer</dt>
        <dd>guardian {shortAddr(guardianAddress)}</dd>
        {action.fn === 'pause' && (
          <>
            <dt className="text-steel">Effect</dt>
            <dd>Freezes all fleet trading at once. Unpausing is time-locked.</dd>
          </>
        )}
        {op && (
          <>
            <dt className="text-steel">Effect</dt>
            <dd>
              {action.fn === 'approve'
                ? 'Executes this swap now. The router re-checks TWAP, FleetCap and position caps and reverts if any fails.'
                : 'Cancels this trade. It will never execute.'}
            </dd>
            <dt className="text-steel">Swap</dt>
            <dd className="tnum">{fmtToken(op.amountIn, op.tokenIn)} {symbolOf(op.tokenIn)} for {symbolOf(op.tokenOut)}, pool fee {op.fee / 10000}%</dd>
            <dt className="text-steel">Min out</dt>
            <dd className="tnum">{fmtToken(op.minOut, op.tokenOut)} {symbolOf(op.tokenOut)} (router also enforces the TWAP floor)</dd>
            <dt className="text-steel">Account</dt>
            <dd><a className="underline underline-offset-4" href={etherscanAddr(op.account)} target="_blank" rel="noreferrer">{shortAddr(op.account)}</a></dd>
            <dt className="text-steel">Recipient</dt>
            <dd className="text-settled">that same account (the router has no recipient field)</dd>
            <dt className="text-steel">Status</dt>
            <dd className={stale ? 'text-oxblood' : ''}>{OP_STATUS[op.status] ?? op.status}, tier {op.tier}{stale ? ': no longer actionable' : ''}</dd>
          </>
        )}
      </dl>
      {opErr && <p className="mt-2 text-oxblood">Could not read the op: {opErr}</p>}
      {error && <p className="mt-2 break-words text-oxblood" role="alert">{error}</p>}
      <div className="mt-3 flex gap-3">
        <PressButton
          disabled={!canSign || !!busy || stale || (action.fn !== 'pause' && !op)}
          onClick={onConfirm}
          className="rounded-ctl bg-ink px-4 py-2 text-t17 font-bold text-fog disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy || 'Sign in MetaMask'}
        </PressButton>
        <PressButton disabled={!!busy} onClick={onClose} className="rounded-ctl border border-ink px-4 py-2 text-t17 font-bold">
          Close
        </PressButton>
      </div>
    </div>
  );
}

export function ApprovalQueue({
  queue,
  live = false,
  paused = false,
  onDone,
}: {
  queue: Held[];
  live?: boolean;
  paused?: boolean;
  onDone?: () => void;
}) {
  const now = useNow();
  const reduce = !!useReducedMotion();
  const { ready, hint, address, role, guardianAddress } = useSigner();
  const { writeContractAsync } = useWriteContract();
  const [review, setReview] = useState<Action | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [sent, setSent] = useState<{ label: string; hash: string } | null>(null);
  const btn = 'rounded-ctl px-4 py-2 text-t17 font-bold disabled:cursor-not-allowed disabled:opacity-50';

  const activeGuardian = guardianAddress ?? GUARDIAN;
  const isGuardian = !live || role === 'guardian';
  const canSign = !live || (ready && isGuardian);
  const why = !live
    ? ''
    : role === 'loading'
      ? 'Checking on-chain role…'
      : isGuardian
        ? (!ready ? `${hint} to sign as guardian.` : '')
        : role === 'owner'
          ? 'Owner wallet connected (read-only here). Guardian wallet required for Approve, Cancel, or Pause.'
          : role === 'visitor'
            ? 'Watching as visitor (read-only). Guardian wallet required for Approve, Cancel, or Pause.'
            : 'Connect MetaMask as guardian to approve, cancel, or pause.';

  const open = (a: Action) => {
    setError('');
    if (!live) return console.log('[kavach]', a); // ?mock=1: no transactions
    setReview(a);
  };

  async function send() {
    if (!review || !address) return;
    const args = review.fn === 'pause' ? [] : [BigInt(review.opId)];
    setError('');
    try {
      setBusy('Simulating');
      await publicClient.simulateContract({ account: address as Address, address: ROUTER, abi: routerAbi, functionName: review.fn, args });
      setBusy('Confirm in MetaMask');
      const hash = await writeContractAsync({ address: ROUTER, abi: routerAbi, functionName: review.fn, args });
      setBusy('Waiting for confirmation');
      const rc = await publicClient.waitForTransactionReceipt({ hash });
      if (rc.status !== 'success') throw new Error('Transaction reverted on-chain.');
      setSent({ label: review.fn === 'pause' ? 'Fleet paused' : `Op #${review.opId} ${review.fn === 'approve' ? 'approved' : 'cancelled'}`, hash });
      setReview(null);
      onDone?.();
    } catch (e: any) {
      setError(String(e?.shortMessage ?? e?.message ?? e).split('\n')[0]);
    } finally {
      setBusy('');
    }
  }

  const isPaused = live && paused;

  return (
    <section aria-labelledby="queue-h" className="flex flex-col">
      <h2 id="queue-h" className="text-t21">Approval queue ({queue.length})</h2>
      {isPaused && (
        <p className="mt-3 border-l-2 border-oxblood bg-oxblood/10 py-1.5 pl-3 pr-3 font-semibold text-oxblood" role="status">
          Fleet paused — approvals are halted on-chain.
        </p>
      )}
      <ul className="mt-4">
        <AnimatePresence initial={false} mode="popLayout">
          {queue.map((h) => (
            <motion.li
              key={h.opId}
              layout={reduce ? false : 'position'}
              initial={false}
              exit={
                reduce
                  ? undefined
                  : { opacity: 0, x: -36, height: 0, paddingTop: 0, paddingBottom: 0, overflow: 'hidden' }
              }
              transition={SPRING}
              className="border-t border-steel py-4 last:border-b"
            >
              <div className="flex items-center justify-between gap-3">
                <span className="font-semibold">Op #{h.opId}, tier {h.tier}</span>
                <span className="flex items-center gap-2 tnum">
                  {countdown(h.deadline, now)} left
                  <CountdownRing h={h} now={now} />
                </span>
              </div>
              <CountdownBar h={h} now={now} reduce={reduce} />
              <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-y-1">
                <dt className="text-steel">Agent</dt>
                <dd>{live ? <>{h.agent} <span className="tnum text-steel">{shortAddr(h.account)}</span></> : `${h.agent}.kavach.eth`}</dd>
                <dt className="text-steel">Amount</dt><dd className="tnum">{h.amountIn} {h.tokenIn}</dd>
                <dt className="text-steel">Swap</dt><dd>{h.tokenIn} for {h.tokenOut}</dd>
                <dt className="text-steel">Recipient</dt><dd className="text-settled">own account</dd>
              </dl>
              {isGuardian && (
                <div className="mt-3 flex gap-3">
                  <PressButton disabled={!canSign || !!busy || isPaused} onClick={() => open({ fn: 'approve', opId: h.opId })} className={`${btn} bg-brass text-ink`}>
                    Approve
                  </PressButton>
                  <PressButton disabled={!canSign || !!busy} onClick={() => open({ fn: 'cancel', opId: h.opId })} className={`${btn} border border-ink`}>
                    Cancel
                  </PressButton>
                </div>
              )}
              {live && isGuardian && review && 'opId' in review && review.opId === h.opId && (
                <Review
                  action={review}
                  onConfirm={send}
                  onClose={() => setReview(null)}
                  busy={busy}
                  error={error}
                  canSign={canSign}
                  guardianAddress={activeGuardian}
                />
              )}
            </motion.li>
          ))}
        </AnimatePresence>
        {queue.length === 0 && <li className="text-steel">No trades are waiting for you.</li>}
      </ul>

      <div className="mt-8">
        {isGuardian && (
          <>
            <PressButton disabled={!canSign || !!busy || isPaused} onClick={() => open({ fn: 'pause' })} className={`${btn} w-full bg-oxblood py-3 text-fog`}>
              {isPaused ? 'Fleet paused' : 'Pause fleet'}
            </PressButton>
            {live && review?.fn === 'pause' && (
              <Review
                action={review}
                onConfirm={send}
                onClose={() => setReview(null)}
                busy={busy}
                error={error}
                canSign={canSign}
                guardianAddress={activeGuardian}
              />
            )}
          </>
        )}
        {why && <p className="mt-2 text-steel">{why}</p>}
        {sent && (
          <p className="mt-2 text-settled" role="status">
            {sent.label}.{' '}
            <a className="tnum underline underline-offset-4" href={etherscanTx(sent.hash)} target="_blank" rel="noreferrer">View transaction</a>
          </p>
        )}
      </div>
    </section>
  );
}
