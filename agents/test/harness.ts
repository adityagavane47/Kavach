/**
 * Test harness: an Anvil fork of Sepolia prepared with the contracts/ dry-run (Bloxchain accounts, core,
 * configure). Uses Anvil's unlocked dev accounts by address, so no private key exists anywhere in the tests.
 *
 *  - KAVACH_TEST_RPC=http://127.0.0.1:8546  reuse an already-prepared fork (fast; tests snapshot/revert around it)
 *  - otherwise: spawn anvil on port 8547 and run the contracts/ setup (a few minutes), tear down at the end.
 * Fork upstream: FORK_URL (default: the public Sepolia endpoint).
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { Chain } from '../src/chain.js';
import { REPO_DIR, loadConfig, type KavachConfig } from '../src/config.js';

const CONTRACTS = join(REPO_DIR, 'contracts');
const DEFAULT_FORK_URL = 'https://ethereum-sepolia-rpc.publicnode.com';
const ERC20 = parseAbi([
  'function owner() view returns (address)',
  'function mint(address,uint256)',
  'function balanceOf(address) view returns (uint256)',
]);

/**
 * The fork shares chain id 11155111 with real Sepolia, so forge's chain-id-keyed broadcast/cache output would land on
 * top of the real deployment records. Fork runs therefore write broadcast + cache to a temp dir, and these guards
 * abort if that is not so or if anything under contracts/broadcast or the real contracts/deployments files changes.
 */
const FORGE_SCRATCH = mkdtempSync(join(tmpdir(), 'kavach-forge-'));
const FORGE_ENV = { FOUNDRY_BROADCAST: join(FORGE_SCRATCH, 'broadcast'), FOUNDRY_CACHE_PATH: join(FORGE_SCRATCH, 'cache') };

function assertScratchOutsideRepo(): void {
  for (const d of Object.values(FORGE_ENV)) {
    if (!relative(CONTRACTS, resolve(d)).startsWith('..')) throw new Error(`refusing: forge output dir ${d} is inside contracts/`);
  }
}

/** sha256 of every file that holds real deployment records (never the fork's deployments/local). */
function protectedFingerprint(): string {
  const h = createHash('sha256');
  const walk = (dir: string, keep: (rel: string) => boolean) => {
    if (!existsSync(dir)) return;
    for (const n of readdirSync(dir).sort()) {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) walk(p, keep);
      else if (keep(relative(CONTRACTS, p))) h.update(relative(CONTRACTS, p)).update(readFileSync(p));
    }
  };
  walk(join(CONTRACTS, 'broadcast'), () => true);
  walk(join(CONTRACTS, 'deployments'), (rel) => !rel.startsWith('deployments/local/'));
  return h.digest('hex');
}

/** Run a forge step with redirected output and abort if the protected records changed underneath it. */
function guardedForge(args: string[], env: Record<string, string>): void {
  assertScratchOutsideRepo();
  const before = protectedFingerprint();
  try {
    execFileSync('forge', args, { cwd: CONTRACTS, env: { ...process.env, ...env, ...FORGE_ENV }, stdio: 'pipe' });
  } finally {
    if (protectedFingerprint() !== before) {
      throw new Error('ABORT: a fork run modified contracts/broadcast or contracts/deployments (real Sepolia records). Restore with git checkout.');
    }
  }
}

export interface Fork {
  rpc: string;
  env: Record<string, string>;
  cfg: KavachConfig;
  client: PublicClient;
  chain: Chain;
  /** Anvil dev accounts [owner, guardian, recovery, alpha, gamma, delta, risk, relayer, attacker]. */
  dev: Address[];
  snapshot(): Promise<Hex>;
  revert(id: Hex): Promise<void>;
  /** Run `fn` as `who` through anvil impersonation (guardian actions, token mints). */
  as<T>(who: Address, fn: (w: ReturnType<typeof createWalletClient>) => Promise<T>): Promise<T>;
  mint(token: Address, to: Address, amount: bigint): Promise<void>;
  advance(seconds: number): Promise<void>;
  /** Run contracts/script/DeepenPool.s.sol on the fork as the token owner (impersonated). */
  deepenPool(): Promise<void>;
  stop(): void;
}

async function rpcCall(rpc: string, method: string, params: unknown[] = []): Promise<unknown> {
  const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}

async function waitUp(rpc: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    try {
      await rpcCall(rpc, 'eth_chainId');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('anvil did not start');
}

export async function startFork(extraEnv: Record<string, string> = {}): Promise<Fork> {
  let proc: ChildProcess | undefined;
  let rpc = process.env.KAVACH_TEST_RPC;
  if (!rpc) {
    const port = 8547;
    rpc = `http://127.0.0.1:${port}`;
    proc = spawn('anvil', ['--fork-url', process.env.FORK_URL ?? DEFAULT_FORK_URL, '--port', String(port), '--silent'], { stdio: 'ignore' });
    await waitUp(rpc);
    const before = protectedFingerprint();
    prepareContracts(rpc);
    if (protectedFingerprint() !== before) throw new Error('ABORT: fork preparation modified contracts/broadcast or contracts/deployments');
  } else {
    await waitUp(rpc);
  }

  const dev = (await rpcCall(rpc, 'eth_accounts')) as Address[];
  const env: Record<string, string> = {
    KAVACH_NETWORK: 'local',
    LOCAL_RPC: rpc,
    KAVACH_DEPLOYMENTS_DIR: 'contracts/deployments/local',
    DEMO_MODE: '1',
    ATTACKER_ADDRESS: dev[8]!,
    EVENTS_FILE: join(mkdtempSync(join(tmpdir(), 'kavach-events-')), 'events.jsonl'),
    POLL_MS: '200',
    ...extraEnv,
  };
  const cfg = loadConfig(env);
  const client = createPublicClient({ chain: cfg.chain, transport: http(rpc) }) as PublicClient;
  const chain = new Chain(cfg, client);

  const as: Fork['as'] = async (who, fn) => {
    await rpcCall(rpc!, 'anvil_impersonateAccount', [who]);
    await rpcCall(rpc!, 'anvil_setBalance', [who, '0x56BC75E2D63100000']);
    try {
      return await fn(createWalletClient({ account: who, chain: cfg.chain, transport: http(rpc) }));
    } finally {
      await rpcCall(rpc!, 'anvil_stopImpersonatingAccount', [who]);
    }
  };

  return {
    rpc,
    env,
    cfg,
    client,
    chain,
    dev,
    snapshot: async () => (await rpcCall(rpc!, 'evm_snapshot')) as Hex,
    revert: async (id) => void (await rpcCall(rpc!, 'evm_revert', [id])),
    as,
    async mint(token, to, amount) {
      const owner = (await client.readContract({ address: token, abi: ERC20, functionName: 'owner' })) as Address;
      await as(owner, async (w) => {
        const hash = await w.writeContract({ address: token, abi: ERC20, functionName: 'mint', args: [to, amount], account: owner, chain: cfg.chain });
        await client.waitForTransactionReceipt({ hash });
      });
    },
    async advance(seconds) {
      await rpcCall(rpc!, 'evm_increaseTime', [seconds]);
      await rpcCall(rpc!, 'evm_mine');
    },
    async deepenPool() {
      const owner = (await client.readContract({ address: cfg.tokens.kUSDC.address, abi: ERC20, functionName: 'owner' })) as Address;
      await rpcCall(rpc!, 'anvil_impersonateAccount', [owner]);
      await rpcCall(rpc!, 'anvil_setBalance', [owner, '0x56BC75E2D63100000']);
      try {
        guardedForge(['script', 'script/DeepenPool.s.sol', '--rpc-url', rpc!, '--unlocked', '--sender', owner, '--broadcast'], {
          KAVACH_DEPLOYMENTS_DIR: 'deployments/local',
        });
      } finally {
        await rpcCall(rpc!, 'anvil_stopImpersonatingAccount', [owner]);
      }
    },
    stop: () => void proc?.kill('SIGTERM'),
  };
}

/** contracts/README "local dry run", steps accounts -> DeployCore -> configure. Writes contracts/deployments/local/. */
function prepareContracts(rpc: string): void {
  const run = (cmd: string, args: string[], env: Record<string, string> = {}) =>
    execFileSync(cmd, args, { cwd: CONTRACTS, env: { ...process.env, LOCAL_RPC: rpc, ...env }, stdio: 'pipe' });
  mkdirSync(join(CONTRACTS, 'deployments/local'), { recursive: true });
  copyFileSync(join(CONTRACTS, 'deployments/11155111-tokens-pool.json'), join(CONTRACTS, 'deployments/local/11155111-tokens-pool.json'));
  assertScratchOutsideRepo();
  const S = ['--prefix', 'script/bloxchain', 'tsx', 'script/bloxchain/setup.ts'];
  run('npx', [...S, 'accounts']);
  guardedForge(['script', 'script/DeployCore.s.sol', '--rpc-url', rpc, '--unlocked', '--sender', '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', '--broadcast'], { LOCAL_RPC: rpc, KAVACH_DEPLOYMENTS_DIR: 'deployments/local' });
  run('npx', [...S, 'configure']);
  if (!existsSync(join(CONTRACTS, 'deployments/local/11155111-core.json'))) throw new Error('core deployment missing');
}
