'use client';

import { useEffect, useState } from 'react';
import type { Address } from 'viem';
import { CONFIG, FLEET_CAP_ADDR, configAbi, fleetCapAbi, fmtQuote, publicClient } from './chain';

/**
 * The bound and fleet-cap usage. Reads only (eth_call via NEXT_PUBLIC_SEPOLIA_RPC): this never touches
 * eth_getLogs, so a failing log query can never make the bound look unverified.
 */
export interface BoundReads {
  status: 'loading' | 'ok' | 'error';
  amount?: string; // Config.bound() in kUSDC
  critical?: boolean;
  paused?: boolean;
  windowHours?: number; // Config.FLEET_WINDOW
  timelockHours?: number; // Config.DELAY
  sMaxBps?: number;
  used?: bigint; // FleetCap.used()
  cap?: bigint; // Config.cFleet
  usedText?: string;
  capText?: string;
  block?: bigint;
}

const rd = <T,>(address: Address, abi: any, functionName: string) =>
  publicClient.readContract({ address, abi, functionName }) as Promise<T>;

export async function readBound(): Promise<BoundReads> {
  const [bnd, paused, cFleet, used, window, delay, sMax, block] = await Promise.all([
    rd<readonly [bigint, boolean]>(CONFIG, configAbi, 'bound'),
    rd<boolean>(CONFIG, configAbi, 'paused'),
    rd<bigint>(CONFIG, configAbi, 'cFleet'),
    rd<bigint>(FLEET_CAP_ADDR, fleetCapAbi, 'used'),
    rd<bigint>(CONFIG, configAbi, 'FLEET_WINDOW'),
    rd<bigint>(CONFIG, configAbi, 'DELAY'),
    rd<bigint>(CONFIG, configAbi, 'sMaxBps'),
    publicClient.getBlockNumber(),
  ]);
  return {
    status: 'ok', amount: fmtQuote(bnd[0]), critical: bnd[1], paused,
    windowHours: Number(window) / 3600, timelockHours: Number(delay) / 3600, sMaxBps: Number(sMax),
    used, cap: cFleet, usedText: fmtQuote(used), capText: fmtQuote(cFleet), block,
  };
}

// One shared in-flight/cached read so several components on a page cost one set of RPC calls.
let cache: { at: number; p: Promise<BoundReads> } | null = null;
const shared = () => {
  if (!cache || Date.now() - cache.at > 5000) cache = { at: Date.now(), p: readBound() };
  return cache.p;
};

export function useBoundReads(pollMs = 15000): BoundReads {
  const [s, setS] = useState<BoundReads>({ status: 'loading' });
  useEffect(() => {
    let stopped = false;
    const run = () =>
      shared().then(
        (r) => !stopped && setS(r),
        (err) => {
          console.error('[kavach] bound read failed', err);
          cache = null;
          if (!stopped) setS((p) => (p.status === 'ok' ? p : { status: 'error' }));
        },
      );
    run();
    const id = setInterval(run, pollMs);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [pollMs]);
  return s;
}
