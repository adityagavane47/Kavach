import { createConfig, http } from 'wagmi';
import { sepolia } from 'wagmi/chains';
// Deliberately NOT 'wagmi/connectors': its index pulls in baseAccount → @coinbase/cdp-sdk → x402.
import { injected } from '@wagmi/core';

// Sepolia only (chain id 11155111). Public RPC; no keys in the frontend.
export const SEPOLIA_CHAIN_ID = sepolia.id;

export const wagmiConfig = createConfig({
  chains: [sepolia],
  connectors: [injected({ target: 'metaMask' })],
  transports: { [sepolia.id]: http() },
  ssr: true,
});
