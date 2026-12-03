'use client';

import { useEffect, useState } from 'react';
import { useAccount, useConnect, useDisconnect, useSwitchChain } from 'wagmi';
import { SEPOLIA_CHAIN_ID } from '@/lib/wagmi';
import { PressButton } from './Press';

/** Wallet state for gating guardian buttons. */
export function useSigner() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { isConnected, chainId, address } = useAccount();
  const ready = mounted && isConnected && chainId === SEPOLIA_CHAIN_ID;
  const hint = !mounted || !isConnected ? 'Connect a wallet' : chainId !== SEPOLIA_CHAIN_ID ? 'Switch to Sepolia' : '';
  return { ready, hint, address };
}

export function WalletButton() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { isConnected, address, chainId } = useAccount();
  const { connectors, connect, isPending } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  const base = 'rounded-ctl border border-ink px-4 py-2 text-t17 font-semibold hover:bg-ink/5';
  if (!mounted) return <div className="h-[44px] w-40" />;

  if (!isConnected) {
    return (
      <PressButton className={base} disabled={isPending} onClick={() => connect({ connector: connectors[0], chainId: SEPOLIA_CHAIN_ID })}>
        {isPending ? 'Connecting wallet' : 'Connect MetaMask'}
      </PressButton>
    );
  }
  if (chainId !== SEPOLIA_CHAIN_ID) {
    return (
      <PressButton className={base} onClick={() => switchChain({ chainId: SEPOLIA_CHAIN_ID })}>
        Switch to Sepolia
      </PressButton>
    );
  }
  return (
    <PressButton className={`${base} tnum`} title="Disconnect wallet" onClick={() => disconnect()}>
      {address?.slice(0, 6)}…{address?.slice(-4)}
    </PressButton>
  );
}
