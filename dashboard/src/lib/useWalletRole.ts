'use client';

import { useEffect, useState } from 'react';
import type { Address } from 'viem';
import { useAccount } from 'wagmi';
import { OWNER_EOA, readOnChainGuardian } from './chain';
import { SEPOLIA_CHAIN_ID } from './wagmi';

export type WalletRole = 'disconnected' | 'loading' | 'guardian' | 'owner' | 'visitor';

export interface WalletRoleState {
  mounted: boolean;
  isConnected: boolean;
  ready: boolean;
  hint: string;
  address?: Address;
  chainId?: number;
  role: WalletRole;
  guardianAddress: Address | null;
  banner: string | null;
}

let cachedGuardian: { at: number; p: Promise<Address> } | null = null;
function getGuardianCached(): Promise<Address> {
  if (!cachedGuardian || Date.now() - cachedGuardian.at > 15_000) {
    cachedGuardian = {
      at: Date.now(),
      p: readOnChainGuardian().catch((err) => {
        cachedGuardian = null;
        throw err;
      }),
    };
  }
  return cachedGuardian.p;
}

export function useWalletRole(): WalletRoleState {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const { isConnected, chainId, address } = useAccount();
  const [guardianAddress, setGuardianAddress] = useState<Address | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    if (!mounted || !isConnected || !address) {
      setGuardianAddress(null);
      setReading(false);
      return;
    }
    let cancelled = false;
    setReading(true);
    getGuardianCached()
      .then((g) => {
        if (!cancelled) {
          setGuardianAddress(g);
          setReading(false);
        }
      })
      .catch((err) => {
        console.error('[kavach] failed to read Config.guardian()', err);
        if (!cancelled) {
          setGuardianAddress(null);
          setReading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mounted, isConnected, address]);

  const connected = mounted && isConnected && !!address;
  const ready = connected && chainId === SEPOLIA_CHAIN_ID;
  const hint = !connected ? 'Connect MetaMask' : chainId !== SEPOLIA_CHAIN_ID ? 'Switch to Sepolia' : '';

  let role: WalletRole = 'disconnected';
  let banner: string | null = null;

  if (connected) {
    const addr = address.toLowerCase();
    if (reading && !guardianAddress) {
      role = 'loading';
      banner = 'Checking on-chain role…';
    } else if (guardianAddress && addr === guardianAddress.toLowerCase()) {
      role = 'guardian';
      banner = "You're connected as guardian.";
    } else if (OWNER_EOA && addr === OWNER_EOA.toLowerCase()) {
      role = 'owner';
      banner = 'You can sign rule changes; the guardian must submit them, and they wait 24h.';
    } else {
      role = 'visitor';
      banner = 'Watching as visitor (read-only)';
    }
  }

  return {
    mounted,
    isConnected: connected,
    ready,
    hint,
    address,
    chainId,
    role,
    guardianAddress,
    banner,
  };
}
