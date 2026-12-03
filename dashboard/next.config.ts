import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // shared/ lives outside this folder (types only, read-only from here)
  experimental: { externalDir: true },
  webpack: (config) => {
    // We only support injected/MetaMask wallets. Some wagmi connector bundles reference optional
    // Coinbase/x402 packages we deliberately do not install; stub them out so the build can't fail on them.
    config.resolve.alias = {
      ...config.resolve.alias,
      '@x402/core/client': false,
      '@x402/evm/exact/client': false,
      '@x402/evm/upto/client': false,
    };
    return config;
  },
};

export default nextConfig;
