/** Read-side wiring for the stdio server: viem clients, shared ABIs/addresses -> readcore deps. No keys here. */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, decodeEventLog, http, recoverMessageAddress, type Abi, type PublicClient } from 'viem';
import { sepolia } from 'viem/chains';
import { normalize } from 'viem/ens';
import { createReadTools, type CoreDeps, type Hex, type SharedAddresses } from './readcore.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_DIR = resolve(HERE, '..', '..');
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

export const addresses = readJson<SharedAddresses & Record<string, any>>(join(REPO_DIR, 'shared', 'addresses.json'));
const abi = (n: string) => readJson<Abi>(join(REPO_DIR, 'shared', 'abis', `${n}.json`));
export const ROUTER_ABI = abi('KavachRouter');
export const CONFIG_ABI = abi('Config');
export const FLEETCAP_ABI = abi('FleetCap');

const PUBLIC_SEPOLIA = 'https://ethereum-sepolia-rpc.publicnode.com';
export const RPC_URL = process.env.SEPOLIA_RPC || PUBLIC_SEPOLIA;
/** eth_getLogs gets its own endpoint: free-tier read RPCs cap log ranges at ~10 blocks. */
export const LOGS_RPC_URL = process.env.SEPOLIA_LOGS_RPC || PUBLIC_SEPOLIA;
export const CORE_DEPLOY_BLOCK = BigInt(process.env.KAVACH_CORE_DEPLOY_BLOCK || 12267375);

export const chain = {
  ...sepolia,
  contracts: { ...sepolia.contracts, ensUniversalResolver: { address: addresses.ens.universalResolver as Hex } },
} as const;

export const publicClient = createPublicClient({ chain, transport: http(RPC_URL), batch: { multicall: true } }) as PublicClient;
const logsClient = createPublicClient({ chain: sepolia, transport: http(LOGS_RPC_URL, { retryCount: 1, timeout: 15_000 }) }) as PublicClient;

export const deps: CoreDeps = {
  client: publicClient as unknown as CoreDeps['client'],
  logsClient: logsClient as unknown as CoreDeps['logsClient'],
  addresses,
  abis: { router: ROUTER_ABI, config: CONFIG_ABI, fleetCap: FLEETCAP_ABI },
  decodeEventLog: (a) => decodeEventLog({ abi: a.abi as Abi, data: a.data, topics: a.topics as [Hex, ...Hex[]] }) as any,
  normalize,
  recoverMessageAddress: (a) => recoverMessageAddress({ message: a.message, signature: a.signature }),
  coreDeployBlock: CORE_DEPLOY_BLOCK,
};

export const readTools = createReadTools(deps);
export const txUrl = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
