#!/usr/bin/env node
// Exports deployed addresses (and, once built, ABIs) from contracts/ into shared/.
// Inputs: config/sepolia.json (external protocol addresses), deployments/*.json (our deployments),
//         broadcast/<script>/11155111/run-latest.json (deployer + block). Never reads keys.
// Usage: node script/export-shared.mjs            (from contracts/)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shared = join(root, '..', 'shared');
const read = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const opt = (p) => (existsSync(join(root, p)) ? read(p) : null);

const cfg = read('config/sepolia.json');
const tp = read('deployments/11155111-tokens-pool.json');
const tpRun = read('broadcast/DeployTokensAndPool.s.sol/11155111/run-latest.json');
if (tpRun.receipts.some((r) => r.status !== '0x1')) throw new Error('DeployTokensAndPool has a failed tx');

const [token0, token1] = [tp.kUSDC, tp.kWETH].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
const { cloneBloxGasLimit, ...bloxchain } = cfg.bloxchain;

const out = {
  chainId: cfg.chainId,
  uniswap: cfg.uniswap,
  bloxchain: { ...bloxchain, cloneBloxGasLimit },
  tokens: {
    kUSDC: { address: tp.kUSDC, decimals: 6 },
    kWETH: { address: tp.kWETH, decimals: 18 },
  },
  pool: {
    address: tp.pool,
    fee: tp.poolFee,
    token0,
    token1,
    observationCardinalityNext: tp.observationCardinalityNext,
    positionId: tp.positionId,
    deployBlock: Number(BigInt(tpRun.receipts[0].blockNumber)),
  },
  roles: {
    owner: tpRun.transactions[0].transaction.from,
  },
};

// Filled in by later steps (Config, FleetCap, KavachRouter, Bloxchain accounts) when their files exist.
const core = opt('deployments/11155111-core.json');
if (core) out.kavach = core;
const accounts = opt('deployments/11155111-accounts.json');
if (accounts) out.accounts = accounts;

writeFileSync(join(shared, 'addresses.json'), JSON.stringify(out, null, 2) + '\n');
console.log('wrote shared/addresses.json');

// ABIs: exported for our own contracts once they are built.
const abiNames = ['TestToken', 'Config', 'FleetCap', 'KavachRouter'];
mkdirSync(join(shared, 'abis'), { recursive: true });
for (const name of abiNames) {
  const p = `out/${name}.sol/${name}.json`;
  const art = opt(p);
  if (!art) continue;
  writeFileSync(join(shared, 'abis', `${name}.json`), JSON.stringify(art.abi, null, 2) + '\n');
  console.log(`wrote shared/abis/${name}.json`);
}
