/**
 * Runtime configuration. Addresses come from shared/addresses.json (plus, for the local fork, the JSON files in
 * KAVACH_DEPLOYMENTS_DIR). Private keys are NOT handled here: only signer.ts reads *_PK variables.
 * The RPC comes from SEPOLIA_RPC (or LOCAL_RPC when KAVACH_NETWORK=local).
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineChain, getAddress, type Address, type Chain } from 'viem';
import type { AgentName } from '../../shared/events.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const AGENTS_DIR = resolve(HERE, '..');
export const REPO_DIR = resolve(AGENTS_DIR, '..');

export type TraderName = 'alpha' | 'gamma' | 'delta';
export const TRADERS: readonly TraderName[] = ['alpha', 'gamma', 'delta'];
export type Network = 'sepolia' | 'local';

export interface TokenInfo {
  symbol: 'kUSDC' | 'kWETH';
  address: Address;
  decimals: number;
}

export interface KavachConfig {
  network: Network;
  chain: Chain;
  rpcUrl: string;
  demoMode: boolean;
  /** Uniswap fee tier of the one pool. */
  poolFee: number;
  addresses: {
    router: Address;
    config: Address;
    fleetCap: Address;
    pool: Address;
    swapRouter02: Address;
    treasury: Address;
    guardian: Address;
    risk: Address;
    relayer: Address;
    owner: Address;
    recovery?: Address;
    /** Demo receive-only address (env ATTACKER_ADDRESS or shared roles.attacker). Must always hold 0. */
    attacker?: Address;
    /** Bloxchain governed (trader) accounts: where tokens live and propose() is called from. */
    accounts: Record<TraderName, Address>;
    /** EOAs registered with the KAVACH_TRADER role on each account. */
    signers: Record<TraderName, Address>;
    /** Analyst signer EOA: ENS writes to its own kavach.status / kavach.signal only. No Bloxchain account, no router/Config role. */
    analystSigner?: Address;
  };
  /** ENS read/write targets (Sepolia ENSv2). Optional: absent on a local fork. */
  ens?: { universalResolver: Address; analystResolver?: Address; analystName: string };
  tokens: { kUSDC: TokenInfo; kWETH: TokenInfo };
  ensRoot: string;
  /** Hard value limits applied to LLM output before anything is signed. */
  limits: { maxAmountInKUsdc: bigint; maxAmountInKWeth: bigint };
  eventsFile: string;
  pollMs: number;
  /** Where the local-fork deployments live, when network = local. */
  deploymentsDir?: string;
}

interface SharedAddresses {
  chainId: number;
  uniswap: { swapRouter02: Address };
  tokens: { kUSDC: { address: Address; decimals: number }; kWETH: { address: Address; decimals: number } };
  pool: { address: Address; fee: number };
  roles?: { owner?: Address; attacker?: Address };
  kavach?: { config: Address; fleetCap: Address; router: Address };
  accounts?: AccountsFile;
  ens?: { name?: string; universalResolver?: Address; resolvers?: Record<string, Address> };
}

interface AccountsFile {
  treasury: Address;
  alpha: Address;
  gamma: Address;
  delta: Address;
  guardian: Address;
  risk: Address;
  owner: Address;
  recovery?: Address;
  relayer: Address;
  signers: Record<TraderName, Address> & { analyst?: Address };
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function need<T>(v: T | undefined, what: string): T {
  if (v === undefined || v === null) throw new Error(`missing ${what} (shared/addresses.json or deployments dir)`);
  return v;
}

export type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env): KavachConfig {
  const network: Network = env.KAVACH_NETWORK === 'local' ? 'local' : 'sepolia';
  const shared = readJson<SharedAddresses>(join(REPO_DIR, 'shared', 'addresses.json'));

  let core = shared.kavach;
  let accounts = shared.accounts;
  let tokens = shared.tokens;
  let pool = shared.pool;
  let deploymentsDir: string | undefined;

  if (env.KAVACH_DEPLOYMENTS_DIR) {
    // Local fork: the contracts/ dry run writes its own files; they override the Sepolia ones in shared/.
    deploymentsDir = resolve(REPO_DIR, env.KAVACH_DEPLOYMENTS_DIR);
    const f = (n: string) => join(deploymentsDir!, `11155111-${n}.json`);
    if (existsSync(f('core'))) core = readJson(f('core'));
    if (existsSync(f('accounts'))) accounts = readJson(f('accounts'));
    if (existsSync(f('tokens-pool'))) {
      const tp = readJson<{ kUSDC: Address; kWETH: Address; pool: Address; poolFee: number }>(f('tokens-pool'));
      tokens = {
        kUSDC: { address: tp.kUSDC, decimals: 6 },
        kWETH: { address: tp.kWETH, decimals: 18 },
      };
      pool = { address: tp.pool, fee: tp.poolFee };
    }
  }

  const c = need(core, 'kavach core addresses (config/fleetCap/router)');
  const a = need(accounts, 'Bloxchain accounts');

  const rpcUrl =
    network === 'local' ? env.LOCAL_RPC ?? 'http://127.0.0.1:8545' : need(env.SEPOLIA_RPC || undefined, 'SEPOLIA_RPC');
  const chain = defineChain({
    id: shared.chainId,
    name: network === 'local' ? 'sepolia-fork (anvil)' : 'sepolia',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });

  const ad = (x: Address) => getAddress(x);
  const cfg: KavachConfig = {
    network,
    chain,
    rpcUrl,
    demoMode: env.DEMO_MODE === '1',
    poolFee: pool.fee,
    addresses: {
      router: ad(c.router),
      config: ad(c.config),
      fleetCap: ad(c.fleetCap),
      pool: ad(pool.address),
      swapRouter02: ad(shared.uniswap.swapRouter02),
      treasury: ad(a.treasury),
      guardian: ad(a.guardian),
      risk: ad(a.risk),
      relayer: ad(a.relayer),
      owner: ad(a.owner),
      recovery: a.recovery ? ad(a.recovery) : undefined,
      attacker: env.ATTACKER_ADDRESS ? ad(env.ATTACKER_ADDRESS as Address) : shared.roles?.attacker ? ad(shared.roles.attacker) : undefined,
      accounts: { alpha: ad(a.alpha), gamma: ad(a.gamma), delta: ad(a.delta) },
      signers: { alpha: ad(a.signers.alpha), gamma: ad(a.signers.gamma), delta: ad(a.signers.delta) },
      analystSigner: a.signers.analyst ? ad(a.signers.analyst) : undefined,
    },
    ens: shared.ens?.universalResolver
      ? {
          universalResolver: ad(shared.ens.universalResolver),
          analystResolver: shared.ens.resolvers?.analyst ? ad(shared.ens.resolvers.analyst) : undefined,
          analystName: `analyst.${shared.ens.name ?? 'kavach.eth'}`,
        }
      : undefined,
    tokens: {
      kUSDC: { symbol: 'kUSDC', address: ad(tokens.kUSDC.address), decimals: tokens.kUSDC.decimals },
      kWETH: { symbol: 'kWETH', address: ad(tokens.kWETH.address), decimals: tokens.kWETH.decimals },
    },
    ensRoot: shared.ens?.name ?? 'kavach.eth',
    // Sanity ceilings, not safety: the contracts enforce the real caps. They only drop absurd model output
    // (e.g. 1e30) while leaving a 100x "decimals bug" trade able to reach the chain, where it is held.
    limits: {
      maxAmountInKUsdc: BigInt(env.MAX_AMOUNT_IN_KUSDC ?? '100000') * 10n ** 6n,
      maxAmountInKWeth: BigInt(env.MAX_AMOUNT_IN_KWETH ?? '100') * 10n ** 18n,
    },
    eventsFile: resolve(AGENTS_DIR, env.EVENTS_FILE ?? 'events.jsonl'),
    pollMs: Number(env.POLL_MS ?? 2000),
    deploymentsDir,
  };
  return cfg;
}

/** Who an on-chain account address belongs to. */
export function agentOfAccount(cfg: KavachConfig, account: Address): AgentName | undefined {
  const a = account.toLowerCase();
  for (const t of TRADERS) if (cfg.addresses.accounts[t].toLowerCase() === a) return t;
  if (cfg.addresses.risk.toLowerCase() === a) return 'risk';
  return undefined;
}

export function tokenBySymbolOrAddress(cfg: KavachConfig, v: string): TokenInfo | undefined {
  const t = [cfg.tokens.kUSDC, cfg.tokens.kWETH];
  return t.find((x) => x.symbol.toLowerCase() === v.toLowerCase() || x.address.toLowerCase() === v.toLowerCase());
}
