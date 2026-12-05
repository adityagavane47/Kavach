/**
 * Kavach Bloxchain setup: creates and configures the governed accounts (treasury, alpha, gamma, delta).
 *
 * Steps (each one is idempotent: it reads chain state first and sends only what is missing):
 *   accounts   Clone 4 BasicAccounts via the official BasicFactory (deterministic index 0..3).
 *              owner = owner EOA, broadcaster = guardian EOA, recovery = RECOVERY_ADDRESS, time-lock 24h.
 *              Writes <deployments>/11155111-accounts.json, which DeployCore reads.
 *   configure  Run after DeployCore. For each account, one guard batch, one role batch, then router approvals.
 *              Every batch and approval is a meta-tx: the OWNER signs it, the GUARDIAN (broadcaster) submits it.
 *   queue      Queue ONE Config change in Config's own 24h time-lock: --key <KEY> [--value <v[,v2]>] (UNPAUSE takes none).
 *              Owner signs the treasury meta-tx, guardian (broadcaster) submits it. Prints bound() before/after.
 *              Refuses (unless --allow-bound-change) any change that moves bound(); simulates first.
 *   execute    Config.executeChange(--id N) once eta has passed. Content was fixed at queue time and anyone may
 *              call it, so the guardian keystore sends it directly. Cancel stays guardian-direct:
 *              cast send <config> 'cancelChange(uint256)' <id> --account guardian
 *   demo       Local fork only. One allowed propose and several rejected actions, submitted by the relayer.
 *
 * What a trader account (alpha, gamma, delta) may do after `configure`:
 *   - KAVACH_TRADER role (the agent's EOA): may SIGN requestAndApproveExecution for
 *     KavachRouter.propose(Trade) only. The only whitelisted target for propose is KavachRouter.
 *   - KAVACH_RELAYER role (RELAYER EOA): may only SUBMIT those signed propose meta-txs.
 *   - OWNER signs + BROADCASTER (guardian) submits ERC20.approve(router, positionCap) on kUSDC/kWETH.
 *   Nothing else is registered, granted or whitelisted: no transfer(), no native-ETH transfer, no attached-payment
 *   recipient. Attached payments need a whitelisted recipient, and none is ever whitelisted.
 * Treasury: OWNER signs + guardian submits Config.queueChange / Config.cancelChange (Config's own 24h time-lock
 *   still applies to every queued change).
 *
 * Usage (from contracts/script/bloxchain):
 *   npx tsx setup.ts <accounts|configure|queue|execute|demo> [--network local|sepolia] [--dry-run]
 *   --network local    (default) Anvil fork of Sepolia at LOCAL_RPC (default http://127.0.0.1:8545). Uses Anvil's
 *                      unlocked dev accounts through JSON-RPC: no key is ever read. Writes deployments/local/.
 *   --network sepolia  Real Sepolia at SEPOLIA_RPC. Owner and guardian come from the Foundry keystores
 *                      (~/.foundry/keystores/owner, guardian); passwords are prompted and never stored or printed.
 *                      Addresses (no keys) from env: RECOVERY_ADDRESS, RISK_ADDRESS, RELAYER_ADDRESS,
 *                      ALPHA_SIGNER, GAMMA_SIGNER, DELTA_SIGNER (delta is fully configured at setup; spawn is
 *                      Config.activate(delta) + ENS only).
 *   --dry-run          Read chain state and print the plan; send nothing (no keys needed on sepolia).
 */
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeAbiParameters,
  decodeFunctionResult,
  encodeFunctionData,
  formatUnits,
  formatEther,
  formatGwei,
  custom,
  http,
  keccak256,
  parseAbi,
  parseAbiParameters,
  parseEventLogs,
  stringToHex,
  toFunctionSelector,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { decryptKeystoreJson } from 'ethers';
import {
  BasicFactory,
  EngineBlox,
  GuardController,
  MetaTransactionSigner,
  RuntimeRBAC,
  TxAction,
  GuardConfigActionType,
  RoleConfigActionType,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  GUARD_CONTROLLER_OPERATION_TYPES as GC_OP,
  RUNTIME_RBAC_FUNCTION_SELECTORS as RBAC_SEL,
  RUNTIME_RBAC_OPERATION_TYPES as RBAC_OP,
  createBitmapFromActions,
  getBitValue,
  encodeAddFunctionToRole,
  encodeAddTargetToWhitelist,
  encodeAddWallet,
  encodeCreateRole,
  encodeRegisterFunction,
  guardConfigBatchExecutionParams,
  roleConfigBatchExecutionParams,
  metaTxDeadlineFor,
  resolveOfficialNetwork,
  assertNetworkIsOfficial,
  getOfficialAddress,
  getOfficialBasicMint,
  basicFactorySendGasLimit,
  waitForTransactionAndAssertInner,
  explainError,
  type GuardConfigAction,
  type RoleConfigAction,
  type MetaTransaction,
  type OfficialAddressesFile,
} from '@bloxchain/sdk';
import officialAddresses from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };

// ============ constants ============

const CONTRACTS = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHAIN_ID = 11155111;
const TIMELOCK_SEC = 86_400n; // BasicAccount floor is 1 day; matches Config's own 24h delay
const META_TX_TTL_SEC = 3600;
const GUARD_BATCH_GAS = 20_000_000n; // inner gas; the outer tx gets BATCH_OVERHEAD more
const ROLE_BATCH_GAS = 30_000_000n; // trader role batch (2 roles, 2 wallets, 6 grants) measured ~18.0M
const BATCH_OVERHEAD = 5_000_000n; // trader guard batch (2 schemas, 3 targets) measured ~9.9M total
// requestAndApproveExecution: outer gas = inner gas + CALL_OVERHEAD (account bookkeeping measured ~1.4M).
// Inner gas: Sepolia reprices fresh storage writes; a first ERC-20 approve measured ~128k there.
const CALL_OVERHEAD = 3_000_000n;
const INNER_GAS_APPROVE = 300_000n;
const INNER_GAS_PROPOSE = 3_000_000n;
// queueChange writes a Change struct + bytes + set entry: ~830k measured on Sepolia (300k ran out of gas, inner txId 3).
const INNER_GAS_QUEUE_MIN = 500_000n;

const ACCOUNT_NAMES = ['treasury', 'alpha', 'gamma', 'delta'] as const;
type AccountName = (typeof ACCOUNT_NAMES)[number];
const TRADERS = ['alpha', 'gamma', 'delta'] as const;
type TraderName = (typeof TRADERS)[number];

const PROPOSE_SIG = 'propose((address,address,uint24,uint256,uint256))';
const APPROVE_SIG = 'approve(address,uint256)';
const QUEUE_SIG = 'queueChange(bytes32,bytes)';
const CANCEL_SIG = 'cancelChange(uint256)';
const SEL = {
  propose: toFunctionSelector(PROPOSE_SIG),
  approve: toFunctionSelector(APPROVE_SIG),
  queue: toFunctionSelector(QUEUE_SIG),
  cancel: toFunctionSelector(CANCEL_SIG),
  handler: GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR as Hex,
};
const OP_NAME = {
  propose: 'KAVACH_PROPOSE',
  approve: 'KAVACH_ERC20_APPROVE',
  queue: 'KAVACH_CONFIG_QUEUE',
  cancel: 'KAVACH_CONFIG_CANCEL',
} as const;
const opType = (name: string): Hex => keccak256(stringToHex(name));
const ROLE = { trader: 'KAVACH_TRADER', relayer: 'KAVACH_RELAYER' } as const;
const roleHash = (name: string): Hex => keccak256(stringToHex(name));
const META_ACTIONS = [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE];
const bitmap = (actions: TxAction[]) => getBitValue(createBitmapFromActions(actions));

const ERC20 = parseAbi([
  'function approve(address,uint256) returns (bool)',
  'function transfer(address,uint256) returns (bool)',
  'function allowance(address,address) view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function mint(address,uint256)',
  'function owner() view returns (address)',
]);
const ROUTER_ABI = parseAbi([
  'event TradeExecuted(uint256 indexed opId, address indexed account, uint256 amountIn, uint256 amountOut)',
  'event TradeRejected(address indexed account, bytes32 reason)',
]);
const SWAP_ROUTER_ABI = parseAbi([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
]);

// ============ CLI ============

const argv = process.argv.slice(2);
const step = argv[0] as 'accounts' | 'configure' | 'queue' | 'queued' | 'execute' | 'demo' | 'stolen-admin' | undefined;
const flag = (name: string) => argv.includes(name);
const opt = (name: string) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const network = (opt('--network') ?? 'local') as 'local' | 'sepolia';
const dryRun = flag('--dry-run');
/** stolen-admin live run (video): wait for Enter after Beat A's on-chain revert and before the guardian cancel. Default ON; --no-pause disables. */
const pauseForEnter = !flag('--no-pause');
const waitEnter = async (msg: string) => {
  if (dryRun || !pauseForEnter) return;
  await prompt(`\n>> ${msg} Press Enter to continue... `);
};
if (!step || !['accounts', 'configure', 'queue', 'queued', 'execute', 'demo', 'stolen-admin'].includes(step)) {
  throw new Error(
    'usage: npx tsx setup.ts <accounts|configure|demo> [--network local|sepolia] [--dry-run]\n' +
      '       npx tsx setup.ts queue --key <KEY> [--value <v[,v2]>] [--allow-bound-change] [--network ..] [--dry-run]\n' +
      '       npx tsx setup.ts queued --tx <hash> [--network ..]   (read-only: id/eta of a queued change)\n' +
      '       npx tsx setup.ts execute --id <N> [--network ..] [--dry-run]\n' +
      '       npx tsx setup.ts stolen-admin --network sepolia [--dry-run] [--allow-bound-change] [--pause-before-cancel (default on, live only)] [--no-pause]   (npm run demo:stolen-admin)'
  );
}
if (!['local', 'sepolia'].includes(network)) throw new Error(`unknown --network ${network}`);
if (step === 'demo' && network !== 'local') throw new Error('demo runs only against the local fork');

const DEPLOYMENTS = join(CONTRACTS, network === 'local' ? 'deployments/local' : 'deployments');

// ============ small helpers ============

const log = (s = '') => console.log(s);
const section = (t: string) => log(`\n${'='.repeat(78)}\n${t}\n${'='.repeat(78)}`);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

/** Env var wins; otherwise the public address from shared/addresses.json (addresses only, never keys). */
function sharedAddress(name: string): string | undefined {
  const a = readJson<{ accounts?: Record<string, unknown> & { signers?: Record<string, string> } }>(
    join(CONTRACTS, '..', 'shared', 'addresses.json')
  ).accounts;
  const map: Record<string, unknown> = {
    OWNER_ADDRESS: a?.owner,
    GUARDIAN_ADDRESS: a?.guardian,
    RECOVERY_ADDRESS: a?.recovery,
    RISK_ADDRESS: a?.risk,
    RELAYER_ADDRESS: a?.relayer,
    ALPHA_SIGNER: a?.signers?.alpha,
    GAMMA_SIGNER: a?.signers?.gamma,
    DELTA_SIGNER: a?.signers?.delta,
  };
  return typeof map[name] === 'string' ? (map[name] as string) : undefined;
}

function requireAddress(name: string): Address {
  const v = (process.env[name]?.trim() || sharedAddress(name))?.trim();
  if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error(`${name} must be set to an address (env or shared/addresses.json; no keys here)`);
  return v as Address;
}

async function prompt(question: string, hidden = false): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    // Mute echo: print the question once, then swallow everything readline would echo.
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    out._writeToOutput = (s: string) => {
      if (s.includes(question)) out.output.write(question);
    };
  }
  const answer = await new Promise<string>((res) => rl.question(question, res));
  rl.close();
  if (hidden) process.stdout.write('\n');
  return answer;
}

/** Decrypts ~/.foundry/keystores/<name> in memory. The key is never printed, logged or written. */
async function keystoreAccount(name: string): Promise<Account> {
  const path = join(homedir(), '.foundry', 'keystores', name);
  if (!existsSync(path)) throw new Error(`Foundry keystore "${name}" not found at ${path}`);
  const password = await prompt(`password for keystore "${name}": `, true);
  const decrypted = await decryptKeystoreJson(readFileSync(path, 'utf8'), password);
  return privateKeyToAccount(decrypted.privateKey as Hex);
}

// ============ context ============

/**
 * Guardian EOA 0x4E75…92CD carries an EIP-7702 delegation, and public nodes allow only ONE pending tx for a delegated
 * account ("in-flight transaction limit reached for delegated accounts"). Every tx the guardian wallet sends therefore:
 *  1. first waits for the previous guardian tx's receipt AND pending nonce == latest nonce, on the SAME rpc used to send;
 *  2. on that specific error, retries up to 6 times with a 10s backoff.
 * Wraps the transport, so it covers SDK-built sends (guard/role batches), writeContract and meta-tx submits alike.
 */
const GUARDIAN_SEND_METHODS = new Set(['eth_sendRawTransaction', 'eth_sendTransaction']);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const inFlightLimit = (e: unknown): boolean => {
  const o = e as { message?: string; details?: string; cause?: unknown; shortMessage?: string } | undefined;
  const text = `${o?.message ?? ''} ${o?.details ?? ''} ${o?.shortMessage ?? ''} ${String(o?.cause ?? '')}`.toLowerCase();
  return text.includes('in-flight transaction limit');
};

function guardianTransport(rpc: string, chain: Chain, guardian: Address) {
  const inner = http(rpc, { retryCount: 0 })({ chain, retryCount: 0 });
  const req = (method: string, params: unknown[] = []) =>
    (inner.request as (a: { method: string; params: unknown[] }) => Promise<unknown>)({ method, params });
  let lastHash: Hex | undefined;
  const count = async (tag: 'pending' | 'latest') => BigInt((await req('eth_getTransactionCount', [guardian, tag])) as string);

  async function settle(): Promise<void> {
    const deadline = Date.now() + 180_000;
    if (lastHash) {
      while ((await req('eth_getTransactionReceipt', [lastHash])) == null) {
        if (Date.now() > deadline) throw new Error(`previous guardian tx ${lastHash} has no receipt after 180s`);
        await sleep(2_000);
      }
    }
    for (;;) {
      const [pending, latest] = await Promise.all([count('pending'), count('latest')]);
      if (pending === latest) return;
      if (Date.now() > deadline) throw new Error(`guardian nonce pending ${pending} != latest ${latest} after 180s`);
      await sleep(2_000);
    }
  }

  return custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      if (!GUARDIAN_SEND_METHODS.has(method)) return req(method, (params as unknown[]) ?? []);
      await settle();
      for (let attempt = 1; ; attempt++) {
        try {
          const hash = (await req(method, (params as unknown[]) ?? [])) as Hex;
          lastHash = hash;
          return hash;
        } catch (e) {
          if (!inFlightLimit(e) || attempt > 6) throw e;
          log('waiting for the previous guardian tx to clear…');
          await sleep(10_000);
        }
      }
    },
  });
}

interface Roles {
  owner: Address;
  guardian: Address;
  recovery: Address;
  risk: Address;
  relayer: Address;
  signers: Record<TraderName, Address>;
  attacker: Address | null; // local demo only
}

interface Ctx {
  chain: Chain;
  client: PublicClient;
  roles: Roles;
  ownerWallet?: WalletClient; // signs meta-txs (and sends cloneBlox: the factory requires sender == initialOwner)
  guardianWallet?: WalletClient; // broadcaster: submits every config meta-tx
  relayerWallet?: WalletClient; // local demo only
  signerWallets: Partial<Record<TraderName, WalletClient>>; // local demo only
  blox: { factory: Address; implementation: Address; guardDefs: Address; rbacDefs: Address; sendGas: bigint };
}

async function makeCtx(): Promise<Ctx> {
  const rpc =
    network === 'local' ? process.env.LOCAL_RPC ?? 'http://127.0.0.1:8545' : process.env.SEPOLIA_RPC ?? '';
  if (!rpc) throw new Error('SEPOLIA_RPC is not set');
  const chain = defineChain({
    id: CHAIN_ID,
    name: network === 'local' ? 'sepolia-fork (anvil)' : 'sepolia',
    nativeCurrency: { decimals: 18, name: 'Ether', symbol: 'ETH' },
    rpcUrls: { default: { http: [rpc] } },
  });
  const client = createPublicClient({ chain, transport: http(rpc) }) as PublicClient;
  const got = await client.getChainId();
  if (got !== CHAIN_ID) throw new Error(`RPC chain id ${got}, expected ${CHAIN_ID}`);

  const net = resolveOfficialNetwork(officialAddresses as unknown as OfficialAddressesFile, CHAIN_ID);
  assertNetworkIsOfficial(net);
  const mint = getOfficialBasicMint(net);
  const blox = {
    factory: mint.factory,
    implementation: mint.implementation,
    guardDefs: getOfficialAddress(net, 'GuardControllerDefinitions'),
    rbacDefs: getOfficialAddress(net, 'RuntimeRBACDefinitions'),
    sendGas: basicFactorySendGasLimit(net),
  };
  // Cross-check the SDK catalog against our own config (which shared/addresses.json is exported from).
  const cfg = readJson<{ bloxchain: { basicFactory: Address; basicAccount: Address } }>(
    join(CONTRACTS, 'config/sepolia.json')
  );
  if (!same(cfg.bloxchain.basicFactory, blox.factory) || !same(cfg.bloxchain.basicAccount, blox.implementation)) {
    throw new Error('config/sepolia.json Bloxchain addresses differ from @bloxchain/contracts official addresses');
  }
  const wallet = (account: Account | Address) =>
    createWalletClient({ account, chain, transport: http(rpc) }) as WalletClient;
  // Guardian sends go through the one-pending-tx guard (see guardianTransport).
  const guardianWalletFor = (account: Account | Address) =>
    createWalletClient({
      account,
      chain,
      transport: guardianTransport(rpc, chain, typeof account === 'string' ? account : account.address),
    }) as WalletClient;

  if (network === 'local') {
    // Anvil's unlocked dev accounts, used by address only: Anvil signs, no key is handled here.
    const dev = (await client.request({ method: 'eth_accounts' } as never)) as Address[];
    if (dev.length < 9) throw new Error('local mode needs Anvil with at least 9 dev accounts');
    const [owner, guardian, recovery, alpha, gamma, delta, risk, relayer, attacker] = dev as [
      Address, Address, Address, Address, Address, Address, Address, Address, Address,
    ];
    return {
      chain,
      client,
      blox,
      roles: { owner, guardian, recovery, risk, relayer, signers: { alpha, gamma, delta }, attacker },
      ownerWallet: wallet(owner),
      guardianWallet: guardianWalletFor(guardian),
      relayerWallet: wallet(relayer),
      signerWallets: { alpha: wallet(alpha), gamma: wallet(gamma), delta: wallet(delta) },
    };
  }

  const shared = readJson<{ roles?: { owner?: Address } }>(join(CONTRACTS, '..', 'shared', 'addresses.json'));
  const roles: Roles = {
    owner: shared.roles?.owner ?? requireAddress('OWNER_ADDRESS'),
    guardian: requireAddress('GUARDIAN_ADDRESS'),
    recovery: requireAddress('RECOVERY_ADDRESS'),
    risk: requireAddress('RISK_ADDRESS'),
    relayer: requireAddress('RELAYER_ADDRESS'),
    signers: {
      alpha: requireAddress('ALPHA_SIGNER'),
      gamma: requireAddress('GAMMA_SIGNER'),
      delta: requireAddress('DELTA_SIGNER'),
    },
    attacker: null,
  };
  const ctx: Ctx = { chain, client, blox, roles, signerWallets: {} };
  if (!dryRun && step !== 'queued') {
    if (step !== 'execute') {
      const owner = await keystoreAccount('owner');
      if (!same(owner.address, roles.owner)) throw new Error(`keystore "owner" is ${owner.address}, expected ${roles.owner}`);
      ctx.ownerWallet = wallet(owner);
    }
    if (step === 'configure' || step === 'queue' || step === 'execute' || step === 'stolen-admin') {
      const guardian = await keystoreAccount('guardian');
      if (!same(guardian.address, roles.guardian)) {
        throw new Error(`keystore "guardian" is ${guardian.address}, expected GUARDIAN_ADDRESS ${roles.guardian}`);
      }
      ctx.guardianWallet = guardianWalletFor(guardian);
    }
  }
  return ctx;
}

/** Prints the gas price first, plus the worst-case cost of `gasLimits`, and on Sepolia asks for a "yes". */
async function gasGate(ctx: Ctx, label: string, gasLimits: bigint[]): Promise<void> {
  const [gasPrice, fees, block] = await Promise.all([
    ctx.client.getGasPrice(),
    ctx.client.estimateFeesPerGas().catch(() => null),
    ctx.client.getBlock(),
  ]);
  const maxFee = fees?.maxFeePerGas ?? gasPrice;
  const total = gasLimits.reduce((a, b) => a + b, 0n);
  section(`Gas (${label})`);
  log(`gas price           ${formatGwei(gasPrice)} gwei`);
  log(`max fee per gas     ${formatGwei(maxFee)} gwei (EIP-1559 estimate)`);
  log(`block gas limit     ${block.gasLimit}`);
  log(`tx count            ${gasLimits.length}, total gas limit ${total}`);
  log(`worst case cost     ${formatEther(total * maxFee)} ETH (gas limit x max fee; actual use is lower)`);
  if (network === 'sepolia' && !dryRun) {
    const ok = await prompt(`Send ${gasLimits.length} transaction(s) to Sepolia? Type "yes": `);
    if (ok.trim() !== 'yes') throw new Error('aborted by user');
  }
}

// ============ meta-tx plumbing (owner or agent signs; another key submits) ============

interface NewMetaTx {
  account: Address;
  signer: WalletClient;
  handlerSelector: Hex;
  target: Address;
  operationType: Hex;
  executionSelector: Hex;
  executionParams: Hex;
  innerGas: bigint;
  value?: bigint;
}

async function signMetaTx(ctx: Ctx, m: NewMetaTx, placeholderSig = false): Promise<MetaTransaction> {
  const signerAddress = m.signer.account!.address;
  const base = new GuardController(ctx.client, undefined, m.account, ctx.chain);
  const params = await base.createMetaTxParams(
    m.account,
    m.handlerSelector,
    TxAction.SIGN_META_REQUEST_AND_APPROVE,
    await metaTxDeadlineFor(ctx.client, META_TX_TTL_SEC),
    0n,
    signerAddress
  );
  const signer = new MetaTransactionSigner(ctx.client, m.signer, m.account, ctx.chain);
  const unsigned = await signer.createUnsignedMetaTransactionForNew(
    {
      requester: signerAddress,
      target: m.target,
      value: m.value ?? 0n,
      gasLimit: m.innerGas,
      operationType: m.operationType,
      executionSelector: m.executionSelector,
      executionParams: m.executionParams,
    },
    params
  );
  // placeholderSig: dry runs hold no key. The unsigned meta-tx gets a dummy signature and is only ever eth_called.
  if (placeholderSig) return { ...unsigned, signature: `0x${'11'.repeat(65)}` as Hex } as MetaTransaction;
  return signer.signMetaTransactionWithWallet(unsigned);
}

/** Owner signs a guard-config batch; guardian (broadcaster) submits it. Asserts the inner record COMPLETED. */
async function sendGuardBatch(ctx: Ctx, account: Address, actions: GuardConfigAction[]): Promise<Hex> {
  const metaTx = await signMetaTx(ctx, {
    account,
    signer: ctx.ownerWallet!,
    handlerSelector: GC_SEL.GUARD_CONFIG_BATCH_META_SELECTOR as Hex,
    target: account,
    operationType: GC_OP.CONTROLLER_CONFIG_BATCH as Hex,
    executionSelector: GC_SEL.GUARD_CONFIG_BATCH_EXECUTE_SELECTOR as Hex,
    executionParams: guardConfigBatchExecutionParams(ctx.client, ctx.blox.guardDefs, actions),
    innerGas: GUARD_BATCH_GAS,
  });
  const gc = new GuardController(ctx.client, ctx.guardianWallet, account, ctx.chain);
  const res = await gc.guardConfigBatchRequestAndApprove(metaTx, {
    from: ctx.roles.guardian,
    gas: GUARD_BATCH_GAS + BATCH_OVERHEAD,
  });
  await waitForTransactionAndAssertInner(ctx.client, res.hash);
  return res.hash;
}

/** Owner signs a role-config batch; guardian (broadcaster) submits it. Asserts the inner record COMPLETED. */
async function sendRoleBatch(ctx: Ctx, account: Address, actions: RoleConfigAction[]): Promise<Hex> {
  const metaTx = await signMetaTx(ctx, {
    account,
    signer: ctx.ownerWallet!,
    handlerSelector: RBAC_SEL.ROLE_CONFIG_BATCH_META_SELECTOR as Hex,
    target: account,
    operationType: RBAC_OP.ROLE_CONFIG_BATCH as Hex,
    executionSelector: RBAC_SEL.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR as Hex,
    executionParams: roleConfigBatchExecutionParams(ctx.client, ctx.blox.rbacDefs, actions),
    innerGas: ROLE_BATCH_GAS,
  });
  const rbac = new RuntimeRBAC(ctx.client, ctx.guardianWallet, account, ctx.chain);
  const res = await rbac.roleConfigBatchRequestAndApprove(metaTx, {
    from: ctx.roles.guardian,
    gas: ROLE_BATCH_GAS + BATCH_OVERHEAD,
  });
  await waitForTransactionAndAssertInner(ctx.client, res.hash);
  return res.hash;
}

/** `signer` signs requestAndApproveExecution(target.selector(params)); `submitter` sends it. */
async function sendExecution(
  ctx: Ctx,
  m: NewMetaTx,
  submitter: WalletClient,
  mode: 'strict' | 'skip' = 'strict'
): Promise<Hex> {
  const metaTx = await signMetaTx(ctx, m);
  const gc = new GuardController(ctx.client, submitter, m.account, ctx.chain);
  const res = await gc.requestAndApproveExecution(metaTx, {
    from: submitter.account!.address,
    gas: m.innerGas + CALL_OVERHEAD,
    simulationMode: mode,
  });
  await waitForTransactionAndAssertInner(ctx.client, res.hash);
  return res.hash;
}

// ============ step 1: accounts ============

interface AccountsFile {
  treasury: Address;
  alpha: Address;
  gamma: Address;
  delta: Address;
  guardian: Address;
  risk: Address;
  owner: Address;
  recovery: Address;
  relayer: Address;
  signers: Record<TraderName, Address>;
  bloxchain: { factory: Address; implementation: Address; timeLockPeriodSec: number; indexes: Record<AccountName, number> };
}

async function stepAccounts(ctx: Ctx): Promise<void> {
  const { roles, blox } = ctx;
  section('Bloxchain accounts');
  log(`factory         ${blox.factory}`);
  log(`implementation  ${blox.implementation}`);
  log(`owner           ${roles.owner}   (signs; sends cloneBlox: factory requires sender == initialOwner)`);
  log(`broadcaster     ${roles.guardian}   (guardian)`);
  log(`recovery        ${roles.recovery}`);
  log(`time-lock       ${TIMELOCK_SEC}s`);

  const factory = new BasicFactory(ctx.client, ctx.ownerWallet, blox.factory, ctx.chain, blox.sendGas);
  const pinned = await factory.implementation();
  if (!same(pinned, blox.implementation)) throw new Error(`factory implementation ${pinned} is not the official one`);

  const plan: { name: AccountName; index: bigint; address: Address; exists: boolean }[] = [];
  for (const [i, name] of ACCOUNT_NAMES.entries()) {
    const index = BigInt(i);
    const address = BasicFactory.computeCloneAddress(blox.factory, pinned, {
      deployer: roles.owner,
      initialOwner: roles.owner,
      index,
    });
    plan.push({ name, index, address, exists: await factory.isClone(address) });
  }
  for (const p of plan) log(`${p.name.padEnd(9)} index ${p.index}  ${p.address}  ${p.exists ? 'exists' : 'to clone'}`);

  const todo = plan.filter((p) => !p.exists);
  if (todo.length > 0) {
    await gasGate(ctx, 'cloneBlox', todo.map(() => blox.sendGas));
    if (dryRun) {
      log(`\ndry run: would send ${todo.length} cloneBloxDeterministic tx(s) with gas limit ${blox.sendGas} each`);
      return;
    }
    for (const p of todo) {
      const res = await factory.cloneBloxDeterministic(
        {
          initialOwner: roles.owner,
          broadcaster: roles.guardian,
          recovery: roles.recovery,
          timeLockPeriodSec: TIMELOCK_SEC,
          index: p.index,
        },
        { from: roles.owner, gas: blox.sendGas, simulationMode: 'warn-only' }
      );
      const receipt = await res.wait();
      if (receipt.status !== 'success') throw new Error(`cloneBlox for ${p.name} reverted: ${res.hash}`);
      const cloned = factory.cloneAddressFromReceipt(receipt);
      if (!cloned || !same(cloned, p.address)) throw new Error(`${p.name}: cloned ${cloned}, predicted ${p.address}`);
      log(`cloned ${p.name} ${cloned}  tx ${res.hash}  gasUsed ${receipt.gasUsed}`);
    }
  }

  // Read back the initialize lock on every account before recording it.
  for (const p of plan) {
    const gc = new GuardController(ctx.client, undefined, p.address, ctx.chain);
    const [owner, broadcasters, recovery, tl] = await Promise.all([
      gc.owner(),
      gc.getBroadcasters(),
      gc.getRecovery(),
      gc.getTimeLockPeriodSec(),
    ]);
    const ok =
      same(owner, roles.owner) &&
      broadcasters.length === 1 &&
      same(broadcasters[0]!, roles.guardian) &&
      same(recovery, roles.recovery) &&
      tl === TIMELOCK_SEC;
    if (!ok) throw new Error(`${p.name} ${p.address} is not initialized as expected`);
  }
  log('all 4 accounts: owner, broadcaster (guardian), recovery and time-lock read back as expected');

  const at = (n: AccountName) => plan.find((p) => p.name === n)!.address;
  const file: AccountsFile = {
    treasury: at('treasury'),
    alpha: at('alpha'),
    gamma: at('gamma'),
    delta: at('delta'),
    guardian: roles.guardian,
    risk: roles.risk,
    owner: roles.owner,
    recovery: roles.recovery,
    relayer: roles.relayer,
    signers: roles.signers,
    bloxchain: {
      factory: blox.factory,
      implementation: blox.implementation,
      timeLockPeriodSec: Number(TIMELOCK_SEC),
      indexes: { treasury: 0, alpha: 1, gamma: 2, delta: 3 },
    },
  };
  mkdirSync(DEPLOYMENTS, { recursive: true });
  const out = join(DEPLOYMENTS, `${CHAIN_ID}-accounts.json`);
  writeFileSync(out, JSON.stringify(file, null, 2) + '\n');
  log(`wrote ${out}`);
}

// ============ step 2: configure ============

interface Core {
  config: Address;
  fleetCap: Address;
  router: Address;
}

function loadDeployments(): { accounts: AccountsFile; core: Core; kUSDC: Address; kWETH: Address; caps: Record<'kUSDC' | 'kWETH', bigint> } {
  const p = (f: string) => join(DEPLOYMENTS, f);
  for (const f of [`${CHAIN_ID}-accounts.json`, `${CHAIN_ID}-core.json`, `${CHAIN_ID}-tokens-pool.json`]) {
    if (!existsSync(p(f))) throw new Error(`missing ${p(f)}: run the earlier steps first`);
  }
  const tp = readJson<{ kUSDC: Address; kWETH: Address }>(p(`${CHAIN_ID}-tokens-pool.json`));
  const cfg = readJson<{ kavach: { positionCapKUsdc: number; positionCapKWeth: number } }>(
    join(CONTRACTS, 'config/sepolia.json')
  );
  return {
    accounts: readJson<AccountsFile>(p(`${CHAIN_ID}-accounts.json`)),
    core: readJson<Core>(p(`${CHAIN_ID}-core.json`)),
    kUSDC: tp.kUSDC,
    kWETH: tp.kWETH,
    caps: {
      kUSDC: BigInt(cfg.kavach.positionCapKUsdc) * 10n ** 6n,
      kWETH: BigInt(cfg.kavach.positionCapKWeth) * 10n ** 18n,
    },
  };
}

interface Want {
  functions: { sig: string; selector: Hex; op: string; targets: Address[] }[];
  roles: { name: string; wallet: Address }[];
  grants: { role: Hex; roleLabel: string; selector: Hex; action: TxAction; handler: Hex }[];
}

/** The complete desired state of one account. Anything not listed here stays unregistered and ungranted. */
function desired(name: AccountName, d: ReturnType<typeof loadDeployments>, roles: Roles): Want {
  const OWNER = EngineBlox.OWNER_ROLE as Hex;
  const BROADCASTER = EngineBlox.BROADCASTER_ROLE as Hex;
  const SIGN = TxAction.SIGN_META_REQUEST_AND_APPROVE;
  const EXEC = TxAction.EXECUTE_META_REQUEST_AND_APPROVE;
  if (name === 'treasury') {
    return {
      functions: [
        { sig: QUEUE_SIG, selector: SEL.queue, op: OP_NAME.queue, targets: [d.core.config] },
        { sig: CANCEL_SIG, selector: SEL.cancel, op: OP_NAME.cancel, targets: [d.core.config] },
      ],
      roles: [],
      grants: [
        { role: OWNER, roleLabel: 'OWNER', selector: SEL.queue, action: SIGN, handler: SEL.queue },
        { role: BROADCASTER, roleLabel: 'BROADCASTER', selector: SEL.queue, action: EXEC, handler: SEL.queue },
        { role: OWNER, roleLabel: 'OWNER', selector: SEL.cancel, action: SIGN, handler: SEL.cancel },
        { role: BROADCASTER, roleLabel: 'BROADCASTER', selector: SEL.cancel, action: EXEC, handler: SEL.cancel },
      ],
    };
  }
  const trader = roleHash(ROLE.trader);
  const relayer = roleHash(ROLE.relayer);
  return {
    functions: [
      { sig: PROPOSE_SIG, selector: SEL.propose, op: OP_NAME.propose, targets: [d.core.router] },
      { sig: APPROVE_SIG, selector: SEL.approve, op: OP_NAME.approve, targets: [d.kUSDC, d.kWETH] },
    ],
    roles: [
      { name: ROLE.trader, wallet: roles.signers[name] },
      { name: ROLE.relayer, wallet: roles.relayer },
    ],
    grants: [
      // Agent key: may sign propose only (execution selector + the requestAndApproveExecution handler).
      { role: trader, roleLabel: ROLE.trader, selector: SEL.propose, action: SIGN, handler: SEL.propose },
      { role: trader, roleLabel: ROLE.trader, selector: SEL.handler, action: SIGN, handler: SEL.handler },
      // Relayer: may submit those signed propose meta-txs only.
      { role: relayer, roleLabel: ROLE.relayer, selector: SEL.propose, action: EXEC, handler: SEL.propose },
      { role: relayer, roleLabel: ROLE.relayer, selector: SEL.handler, action: EXEC, handler: SEL.handler },
      // Router allowance = position cap: owner signs, guardian submits.
      { role: OWNER, roleLabel: 'OWNER', selector: SEL.approve, action: SIGN, handler: SEL.approve },
      { role: BROADCASTER, roleLabel: 'BROADCASTER', selector: SEL.approve, action: EXEC, handler: SEL.approve },
    ],
  };
}

interface Grant {
  functionSelector: Hex;
  grantedActionsBitmap: number | bigint;
  handlerForSelectors: readonly Hex[];
}

async function stepConfigure(ctx: Ctx): Promise<void> {
  const d = loadDeployments();
  section('Configure');
  log(`KavachRouter ${d.core.router}   Config ${d.core.config}`);
  log(`kUSDC ${d.kUSDC} cap ${d.caps.kUSDC}   kWETH ${d.kWETH} cap ${d.caps.kWETH}`);
  const readAs = ctx.roles.guardian; // permissioned views need a role holder as the eth_call sender

  type Job = { name: AccountName; account: Address; guard: GuardConfigAction[]; role: RoleConfigAction[]; approvals: { token: Address; label: string; cap: bigint }[] };
  const jobs: Job[] = [];
  for (const name of ACCOUNT_NAMES) {
    const account = d.accounts[name];
    const want = desired(name, d, ctx.roles);
    const gc = new GuardController(ctx.client, undefined, account, ctx.chain, readAs);
    const job: Job = { name, account, guard: [], role: [], approvals: [] };
    log(`\n${name} ${account}`);

    // Lock 2: schemas + whitelists.
    const supported = (await gc.getSupportedFunctions(readAs)).map((s) => s.toLowerCase());
    for (const f of want.functions) {
      if (!supported.includes(f.selector.toLowerCase())) {
        job.guard.push({
          actionType: GuardConfigActionType.REGISTER_FUNCTION,
          data: encodeRegisterFunction(ctx.client, ctx.blox.guardDefs, f.sig, f.op, META_ACTIONS),
        });
        log(`  + register ${f.sig} (${f.op}) actions SIGN/EXECUTE_META_REQUEST_AND_APPROVE`);
      }
      const current = supported.includes(f.selector.toLowerCase())
        ? await gc.getFunctionWhitelistTargets(f.selector, readAs)
        : [];
      const extra = current.filter((t) => !f.targets.some((w) => same(w, t)));
      if (extra.length > 0) throw new Error(`${name}: unexpected whitelist targets for ${f.sig}: ${extra.join(', ')}`);
      for (const t of f.targets) {
        if (current.some((c) => same(c, t))) continue;
        job.guard.push({
          actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
          data: encodeAddTargetToWhitelist(ctx.client, ctx.blox.guardDefs, f.selector, t),
        });
        log(`  + whitelist ${t} for ${f.sig}`);
      }
    }

    // Lock 3: roles, wallets, grants.
    const roleSet = (await gc.getSupportedRoles(readAs)).map((r) => r.toLowerCase());
    for (const r of want.roles) {
      const h = roleHash(r.name);
      const exists = roleSet.includes(h.toLowerCase());
      if (!exists) {
        job.role.push({
          actionType: RoleConfigActionType.CREATE_ROLE,
          data: encodeCreateRole(ctx.client, ctx.blox.rbacDefs, r.name, 1n),
        });
        log(`  + create role ${r.name} (max 1 wallet)`);
      }
      const wallets = exists ? await gc.getAuthorizedWallets(h, readAs) : [];
      if (wallets.some((w) => !same(w, r.wallet))) {
        throw new Error(`${name}: role ${r.name} holds ${wallets.join(', ')}, expected ${r.wallet}`);
      } else if (wallets.length === 0) {
        job.role.push({
          actionType: RoleConfigActionType.ADD_WALLET,
          data: encodeAddWallet(ctx.client, ctx.blox.rbacDefs, h, r.wallet),
        });
        log(`  + add ${r.wallet} to ${r.name}`);
      }
    }
    const permsCache = new Map<string, Grant[]>();
    for (const g of want.grants) {
      const key = g.role.toLowerCase();
      if (!permsCache.has(key)) {
        const exists = roleSet.includes(key);
        permsCache.set(key, exists ? ((await gc.getActiveRolePermissions(g.role, readAs)) as Grant[]) : []);
      }
      const have = permsCache.get(key)!.find((p) => same(p.functionSelector, g.selector));
      const want = bitmap([g.action]);
      if (have) {
        const haveBits = Number(have.grantedActionsBitmap);
        // Built-in grants on the handler (OWNER/BROADCASTER) may hold more bits; require ours to be included.
        if ((haveBits & want) !== want) {
          throw new Error(`${name}: ${g.roleLabel} already has ${g.selector} with bitmap ${haveBits}, missing ${want}`);
        }
        continue;
      }
      job.role.push({
        actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
        data: encodeAddFunctionToRole(ctx.client, ctx.blox.rbacDefs, g.role, {
          functionSelector: g.selector,
          grantedActionsBitmap: want,
          handlerForSelectors: [g.handler],
        }),
      });
      log(`  + grant ${g.roleLabel} ${g.action === TxAction.SIGN_META_REQUEST_AND_APPROVE ? 'SIGN' : 'EXECUTE'}_META_REQUEST_AND_APPROVE on ${g.selector}`);
    }

    // Approvals: allowance to KavachRouter = position cap, per token.
    if (name !== 'treasury') {
      for (const [label, token] of [['kUSDC', d.kUSDC], ['kWETH', d.kWETH]] as const) {
        const cap = d.caps[label];
        const allowance = await ctx.client.readContract({ address: token, abi: ERC20, functionName: 'allowance', args: [account, d.core.router] });
        if (allowance === cap) continue;
        job.approvals.push({ token, label, cap });
        log(`  + approve router for ${label} ${cap} (now ${allowance})`);
      }
    }
    if (job.guard.length + job.role.length + job.approvals.length === 0) log('  nothing to do');
    jobs.push(job);
  }

  const gasLimits = jobs.flatMap((j) => [
    ...(j.guard.length ? [GUARD_BATCH_GAS + BATCH_OVERHEAD] : []),
    ...(j.role.length ? [ROLE_BATCH_GAS + BATCH_OVERHEAD] : []),
    ...j.approvals.map(() => INNER_GAS_APPROVE + CALL_OVERHEAD),
  ]);
  if (gasLimits.length === 0) {
    log('\nall accounts already configured');
  } else {
    await gasGate(ctx, 'configure: owner signs, guardian submits', gasLimits);
    if (dryRun) {
      log(`\ndry run: would send ${gasLimits.length} meta-tx(s) (owner-signed, guardian-submitted)`);
      return;
    }
    for (const j of jobs) {
      if (j.guard.length) log(`${j.name}: guard batch  ${await sendGuardBatch(ctx, j.account, j.guard)}`);
      if (j.role.length) log(`${j.name}: role batch   ${await sendRoleBatch(ctx, j.account, j.role)}`);
      for (const a of j.approvals) {
        const hash = await sendExecution(
          ctx,
          {
            account: j.account,
            signer: ctx.ownerWallet!,
            handlerSelector: SEL.handler,
            target: a.token,
            operationType: opType(OP_NAME.approve),
            executionSelector: SEL.approve,
            executionParams: encodeAbiParameters(parseAbiParameters('address, uint256'), [d.core.router, a.cap]),
            innerGas: INNER_GAS_APPROVE,
          },
          ctx.guardianWallet!
        );
        log(`${j.name}: approve ${a.label} ${hash}`);
      }
    }
  }
  await verify(ctx, d);
}

/** Read-back of the final state; throws on anything outside the desired set. */
async function verify(ctx: Ctx, d: ReturnType<typeof loadDeployments>): Promise<void> {
  section('Verify (read back)');
  const readAs = ctx.roles.guardian;
  const NATIVE = EngineBlox.NATIVE_TRANSFER_SELECTOR as Hex;
  const TRANSFER = EngineBlox.ERC20_TRANSFER_SELECTOR as Hex;
  for (const name of ACCOUNT_NAMES) {
    const account = d.accounts[name];
    const want = desired(name, d, ctx.roles);
    const gc = new GuardController(ctx.client, undefined, account, ctx.chain, readAs);
    const lines: string[] = [];
    for (const f of want.functions) {
      const t = await gc.getFunctionWhitelistTargets(f.selector, readAs);
      const exact = t.length === f.targets.length && f.targets.every((w) => t.some((x) => same(x, w)));
      if (!exact) throw new Error(`${name}: whitelist for ${f.sig} is [${t.join(', ')}]`);
      lines.push(`whitelist ${f.sig.split('(')[0]} -> [${t.join(', ')}]`);
    }
    // No role outside OWNER/BROADCASTER/RECOVERY may hold any permission beyond the desired grants,
    // and no role at all may hold NATIVE_TRANSFER or ERC20 transfer through our setup.
    for (const r of want.roles) {
      const perms = (await gc.getActiveRolePermissions(roleHash(r.name), readAs)) as Grant[];
      const allowed = want.grants.filter((g) => same(g.role, roleHash(r.name)));
      for (const p of perms) {
        const g = allowed.find((a) => same(a.selector, p.functionSelector));
        if (!g || Number(p.grantedActionsBitmap) !== bitmap([g.action])) {
          throw new Error(`${name}: role ${r.name} holds unexpected permission ${p.functionSelector} bitmap ${p.grantedActionsBitmap}`);
        }
      }
      const wallets = await gc.getAuthorizedWallets(roleHash(r.name), readAs);
      lines.push(`${r.name}: wallets [${wallets.join(', ')}], selectors [${perms.map((p) => p.functionSelector).join(', ')}]`);
    }
    for (const sel of [NATIVE, TRANSFER]) {
      const t = await gc.getFunctionWhitelistTargets(sel, readAs).catch(() => [] as Address[]);
      if (t.length > 0) throw new Error(`${name}: ${sel} has whitelisted targets ${t.join(', ')}`);
    }
    lines.push('native transfer + ERC20 transfer: no whitelisted target');
    if (name !== 'treasury') {
      for (const [label, token] of [['kUSDC', d.kUSDC], ['kWETH', d.kWETH]] as const) {
        const a = await ctx.client.readContract({ address: token, abi: ERC20, functionName: 'allowance', args: [account, d.core.router] });
        if (a !== d.caps[label]) throw new Error(`${name}: ${label} allowance ${a}, expected ${d.caps[label]}`);
        lines.push(`allowance ${label} -> router = ${a} (position cap)`);
      }
    }
    log(`${name} ${account}`);
    for (const l of lines) log(`  ${l}`);
  }
  log('\nverified: only KavachRouter.propose is reachable by agent roles; approvals = position caps');
}

// ============ step 3: demo (local fork only) ============

async function stepDemo(ctx: Ctx): Promise<void> {
  const d = loadDeployments();
  const attacker = ctx.roles.attacker!;
  const alpha = d.accounts.alpha;
  const relayer = ctx.relayerWallet!;
  const alphaSigner = ctx.signerWallets.alpha!;
  section('Demo on the local fork: relayer submits, alpha agent signs');

  // Fund alpha with test kUSDC by impersonating the real token owner on the fork (local only).
  const tokenOwner = await ctx.client.readContract({ address: d.kUSDC, abi: ERC20, functionName: 'owner' });
  await ctx.client.request({ method: 'anvil_impersonateAccount', params: [tokenOwner] } as never);
  await ctx.client.request({ method: 'anvil_setBalance', params: [tokenOwner, '0xDE0B6B3A7640000'] } as never);
  const imp = createWalletClient({ account: tokenOwner, chain: ctx.chain, transport: http(ctx.chain.rpcUrls.default.http[0]) });
  await ctx.client.waitForTransactionReceipt({
    hash: await imp.writeContract({ address: d.kUSDC, abi: ERC20, functionName: 'mint', args: [alpha, 1_000n * 10n ** 6n], chain: ctx.chain }),
  });
  log(`funded alpha with 1000 kUSDC (fork-only mint)`);

  const bal = (token: Address, who: Address) => ctx.client.readContract({ address: token, abi: ERC20, functionName: 'balanceOf', args: [who] });
  const trade = (amountIn: bigint) =>
    encodeAbiParameters(parseAbiParameters('(address,address,uint24,uint256,uint256)'), [[d.kUSDC, d.kWETH, 3000, amountIn, 0n]]);
  const proposeTx = (over: Partial<NewMetaTx> = {}): NewMetaTx => ({
    account: alpha,
    signer: alphaSigner,
    handlerSelector: SEL.handler,
    target: d.core.router,
    operationType: opType(OP_NAME.propose),
    executionSelector: SEL.propose,
    executionParams: trade(100n * 10n ** 6n),
    innerGas: INNER_GAS_PROPOSE,
    ...over,
  });

  // 1. Allowed: a small trade, tier 1, executes now.
  const w0 = await bal(d.kWETH, alpha);
  const hash = await sendExecution(ctx, proposeTx(), relayer);
  const receipt = await ctx.client.getTransactionReceipt({ hash });
  const executed = receipt.logs.some((l) => same(l.address, d.core.router) && l.topics[0] === keccak256(stringToHex('TradeExecuted(uint256,address,uint256,uint256)')));
  const w1 = await bal(d.kWETH, alpha);
  log(`ALLOWED   propose 100 kUSDC -> kWETH   tx ${hash}`);
  log(`          TradeExecuted: ${executed}, alpha kWETH +${formatEther(w1 - w0)}, gas ${receipt.gasUsed}`);
  if (!executed || w1 <= w0) throw new Error('allowed trade did not execute');

  // 2..6: each must be refused. Run with simulation 'strict' so the refusal is the contract's revert.
  const refuse = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
      throw new Error(`NOT REFUSED: ${label}`);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('NOT REFUSED')) throw e;
      const x = explainError(e);
      log(`REJECTED  ${label}\n          -> ${x.errorName}${x.selector ? ` (${x.selector})` : ''}${x.errorName === 'Unknown' ? `: ${x.message.split('\n')[0]}` : ''}`);
    }
  };
  const transferData = encodeAbiParameters(parseAbiParameters('address, uint256'), [attacker, 1n]);
  await refuse('agent signs kUSDC.transfer(attacker, 1)', () =>
    sendExecution(ctx, proposeTx({ target: d.kUSDC, operationType: opType('ERC20_TRANSFER'), executionSelector: EngineBlox.ERC20_TRANSFER_SELECTOR as Hex, executionParams: transferData }), relayer)
  );
  const swapCall = encodeFunctionData({
    abi: SWAP_ROUTER_ABI,
    functionName: 'exactInputSingle',
    args: [{ tokenIn: d.kUSDC, tokenOut: d.kWETH, fee: 3000, recipient: attacker, amountIn: 1n * 10n ** 6n, amountOutMinimum: 0n, sqrtPriceLimitX96: 0n }],
  });
  const swapRouter = readJson<{ uniswap: { swapRouter02: Address } }>(join(CONTRACTS, 'config/sepolia.json')).uniswap.swapRouter02;
  await refuse('agent signs SwapRouter02.exactInputSingle(recipient = attacker)', () =>
    sendExecution(ctx, proposeTx({ target: swapRouter, operationType: opType('SWAP'), executionSelector: swapCall.slice(0, 10) as Hex, executionParams: ('0x' + swapCall.slice(10)) as Hex }), relayer)
  );
  await refuse('agent signs propose() aimed at the attacker instead of KavachRouter', () =>
    sendExecution(ctx, proposeTx({ target: attacker }), relayer)
  );
  // Give alpha 1 ETH (fork only) so the native-value attempt has something to move. KavachRouter.propose is not
  // payable and no role holds a native-transfer grant: the inner call fails and no wei leaves the account.
  await ctx.client.request({ method: 'anvil_setBalance', params: [alpha, '0xDE0B6B3A7640000'] } as never);
  await refuse('agent signs propose() carrying 1 wei of native ETH', () => sendExecution(ctx, proposeTx({ value: 1n }), relayer));
  const eth = await ctx.client.getBalance({ address: alpha });
  log(`          alpha ETH after: ${formatEther(eth)} (unchanged: ${eth === 10n ** 18n})`);
  if (eth !== 10n ** 18n) throw new Error('native ETH left the alpha account');
  await refuse('agent signs kUSDC.approve(attacker, max) (owner-only grant)', () =>
    sendExecution(ctx, proposeTx({ target: d.kUSDC, operationType: opType(OP_NAME.approve), executionSelector: SEL.approve, executionParams: encodeAbiParameters(parseAbiParameters('address, uint256'), [attacker, 2n ** 256n - 1n]) }), relayer)
  );
  await refuse('gamma agent signs a propose for the alpha account', () =>
    sendExecution(ctx, proposeTx({ signer: ctx.signerWallets.gamma! }), relayer)
  );
  // The relayer (not the broadcaster) tries to submit an owner-signed role batch.
  await refuse('relayer submits an owner-signed role batch (rule change)', async () => {
    const metaTx = await signMetaTx(ctx, {
      account: alpha,
      signer: ctx.ownerWallet!,
      handlerSelector: RBAC_SEL.ROLE_CONFIG_BATCH_META_SELECTOR as Hex,
      target: alpha,
      operationType: RBAC_OP.ROLE_CONFIG_BATCH as Hex,
      executionSelector: RBAC_SEL.ROLE_CONFIG_BATCH_EXECUTE_SELECTOR as Hex,
      executionParams: roleConfigBatchExecutionParams(ctx.client, ctx.blox.rbacDefs, [
        { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(ctx.client, ctx.blox.rbacDefs, roleHash(ROLE.relayer), attacker) },
      ]),
      innerGas: ROLE_BATCH_GAS,
    });
    const rbac = new RuntimeRBAC(ctx.client, relayer, alpha, ctx.chain);
    const res = await rbac.roleConfigBatchRequestAndApprove(metaTx, { from: relayer.account!.address, gas: ROLE_BATCH_GAS });
    await waitForTransactionAndAssertInner(ctx.client, res.hash);
  });

  const leaked = (await bal(d.kUSDC, attacker)) + (await bal(d.kWETH, attacker));
  log(`\nattacker kUSDC + kWETH balance: ${leaked}`);
  if (leaked !== 0n) throw new Error('attacker balance is not 0');
}

// ============ queue / execute: Config's own time-lock ============

const CONFIG_ABI = parseAbi([
  'function queueChange(bytes32 key, bytes data) returns (uint256 id)',
  'function executeChange(uint256 id)',
  'function pendingChanges() view returns (uint256[])',
  'function changes(uint256) view returns (bytes32 key, bytes data, uint64 eta)',
  'function bound() view returns (uint256 b, bool criticalChangePending)',
  'function holdPeriod() view returns (uint256)',
  'function paused() view returns (bool)',
  'function cFleet() view returns (uint256)',
  'function sMaxBps() view returns (uint256)',
  'function t1() view returns (uint256)',
  'function t2() view returns (uint256)',
  'function twapWindow() view returns (uint32)',
  'event RuleChangeQueued(uint256 indexed id, bytes32 indexed key, bytes oldData, bytes newData, uint256 eta)',
]);

/** Keys this script can queue: scalar rules only. Address/role/pair/trader changes are deliberately not offered. */
const QUEUE_KEYS: Record<string, { params: string; read: (c: Ctx, cfg: Address) => Promise<string> }> = {
  HOLD_PERIOD: { params: 'uint256', read: (c, a) => rd(c, a, 'holdPeriod') },
  C_FLEET: { params: 'uint256', read: (c, a) => rd(c, a, 'cFleet') },
  S_MAX_BPS: { params: 'uint256', read: (c, a) => rd(c, a, 'sMaxBps') },
  TWAP_WINDOW: { params: 'uint32', read: (c, a) => rd(c, a, 'twapWindow') },
  // UNPAUSE takes no value: data is empty bytes (Config reverts InvalidValue on anything else).
  UNPAUSE: { params: '', read: async (c, a) => `paused=${await c.client.readContract({ address: a, abi: CONFIG_ABI, functionName: 'paused' })}` },
  THRESHOLDS: { params: 'uint256, uint256', read: async (c, a) => `${await rd(c, a, 't1')},${await rd(c, a, 't2')}` },
};
async function rd(c: Ctx, address: Address, fn: 'holdPeriod' | 'cFleet' | 'sMaxBps' | 'twapWindow' | 't1' | 't2'): Promise<string> {
  return String(await c.client.readContract({ address, abi: CONFIG_ABI, functionName: fn }));
}
const keyBytes32 = (k: string): Hex => `0x${Buffer.from(k, 'utf8').toString('hex').padEnd(64, '0')}` as Hex;
const istOf = (unix: number | bigint) =>
  new Date(Number(unix) * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';

/**
 * Id and eta of the change a tx queued. Primary: decode RuleChangeQueued from Config's own logs in the receipt
 * (Config emits it, not the treasury account). Fallback: pendingChanges() read AT the receipt's block (a plain
 * latest read can hit a node that has not seen the block yet), minus `before`.
 */
async function queuedFromTx(ctx: Ctx, cfg: Address, hash: Hex, before: readonly bigint[] = []) {
  const rc = await ctx.client.waitForTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: CONFIG_ABI, eventName: 'RuleChangeQueued', logs: rc.logs.filter((l) => same(l.address, cfg)) })[0];
  if (ev) return { id: ev.args.id, eta: ev.args.eta, key: ev.args.key, block: rc.blockNumber, via: 'RuleChangeQueued event' };
  const pending = await ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'pendingChanges', blockNumber: rc.blockNumber });
  const id = pending.find((x) => !before.includes(x));
  if (id === undefined) return undefined;
  const [key, , eta] = await ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'changes', args: [id], blockNumber: rc.blockNumber });
  return { id, eta: BigInt(eta), key, block: rc.blockNumber, via: 'pendingChanges() at receipt block' };
}

async function stepQueued(ctx: Ctx): Promise<void> {
  const tx = opt('--tx');
  if (!tx || !/^0x[0-9a-fA-F]{64}$/.test(tx)) throw new Error('--tx <hash> is required');
  const cfg = loadDeployments().core.config;
  const q = await queuedFromTx(ctx, cfg, tx as Hex);
  if (!q) throw new Error('no RuleChangeQueued event from Config in that tx');
  const pending = await ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'pendingChanges' });
  log(`change id ${q.id}   key ${Buffer.from(q.key.slice(2), 'hex').toString('utf8').replace(/\0+$/, '')}   (via ${q.via}, block ${q.block})`);
  log(`eta ${q.eta} = ${istOf(q.eta)}`);
  log(`still pending now: ${pending.includes(q.id)}`);
}

async function stepQueue(ctx: Ctx): Promise<void> {
  const d = loadDeployments();
  const cfg = d.core.config;
  const key = opt('--key');
  const value = opt('--value');
  if (!key || !(key in QUEUE_KEYS)) throw new Error(`--key must be one of ${Object.keys(QUEUE_KEYS).join(', ')}`);
  const def = QUEUE_KEYS[key]!;
  const noValue = def.params === '';
  if (noValue && value) throw new Error(`${key} takes no --value (data is empty bytes)`);
  if (!noValue && !value) throw new Error('--value is required (comma-separated for THRESHOLDS)');
  const parts = noValue ? [] : value!.split(',').map((v) => v.trim());
  let data: Hex = '0x';
  if (!noValue) {
    const abiParams = parseAbiParameters(def.params);
    if (parts.length !== abiParams.length) throw new Error(`${key} takes ${abiParams.length} value(s)`);
    const args = parts.map((v, i) => (abiParams[i]!.type === 'uint32' ? Number(v) : BigInt(v)));
    data = encodeAbiParameters(abiParams, args as never);
  }
  const keyHex = keyBytes32(key);

  section(`Queue ${key} on Config ${cfg}`);
  const [b0, pending, block] = await Promise.all([
    ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'bound' }),
    ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'pendingChanges' }),
    ctx.client.getBlock(),
  ]);
  const eta = block.timestamp + 86400n;
  log(`current ${key}        ${await def.read(ctx, cfg)}`);
  log(`proposed ${key}       ${noValue ? '(no value; empty data)' : value}`);
  log(`bound() now           ${b0[0]}  (critical change pending: ${b0[1]})`);
  log(`pending changes       [${pending.join(', ')}]`);
  log(`signer / submitter    owner ${ctx.roles.owner} signs, guardian ${ctx.roles.guardian} submits, as ${d.accounts.treasury}`);
  log(`executable at         ~${istOf(eta)} (queue time + 24h); expires 7 days later`);

  // Validate exactly as Config will: simulate queueChange as the treasury account (Config.owner()).
  const sim = await ctx.client.simulateContract({ address: cfg, abi: CONFIG_ABI, functionName: 'queueChange', args: [keyHex, data], account: d.accounts.treasury });
  log(`simulation            OK, would get id ${sim.result}`);
  if (key === 'C_FLEET' || key === 'S_MAX_BPS') {
    const cur = BigInt(await def.read(ctx, cfg));
    if (BigInt(parts[0]!) > cur && !flag('--allow-bound-change')) {
      throw new Error(`${key} increase would raise bound(); pass --allow-bound-change to queue it anyway (live demo only)`);
    }
  }
  // Inner gas = 2x the estimate as the treasury account (min 500k); the 300k used for approvals ran out of gas here.
  const est = await ctx.client.estimateContractGas({ address: cfg, abi: CONFIG_ABI, functionName: 'queueChange', args: [keyHex, data], account: d.accounts.treasury });
  const innerGas = est * 2n > INNER_GAS_QUEUE_MIN ? est * 2n : INNER_GAS_QUEUE_MIN;
  log(`inner gas             estimate ${est}, using ${innerGas}`);
  const gas = [innerGas + CALL_OVERHEAD];
  await gasGate(ctx, 'queue: owner signs, guardian submits', gas);
  if (dryRun) return log('\ndry run: nothing sent');

  const hash = await sendExecution(
    ctx,
    {
      account: d.accounts.treasury,
      signer: ctx.ownerWallet!,
      handlerSelector: SEL.handler,
      target: cfg,
      operationType: opType(OP_NAME.queue),
      executionSelector: SEL.queue,
      executionParams: encodeAbiParameters(parseAbiParameters('bytes32, bytes'), [keyHex, data]),
      innerGas,
    },
    ctx.guardianWallet!
  );
  log(`queued  tx ${hash}`);
  const q = await queuedFromTx(ctx, cfg, hash, pending);
  const b1 = await ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'bound', blockNumber: q?.block });
  log(q ? `change id ${q.id}   eta ${q.eta} = ${istOf(q.eta)}   (via ${q.via})` : 'WARNING: could not find the queued change id; run: setup.ts queued --tx ' + hash);
  log(`bound() now ${b1[0]} (was ${b0[0]})`);
  if (b1[0] !== b0[0] && !flag('--allow-bound-change')) log('WARNING: bound() moved. Cancel it: cast send <config> "cancelChange(uint256)" <id> --account guardian');
}

async function stepExecute(ctx: Ctx): Promise<void> {
  const d = loadDeployments();
  const cfg = d.core.config;
  const idStr = opt('--id');
  if (!idStr) throw new Error('--id is required');
  const id = BigInt(idStr);
  const [pending, block] = await Promise.all([
    ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'pendingChanges' }),
    ctx.client.getBlock(),
  ]);
  if (!pending.includes(id)) throw new Error(`change ${id} is not pending (pending: [${pending.join(', ')}])`);
  const [k, , eta] = await ctx.client.readContract({ address: cfg, abi: CONFIG_ABI, functionName: 'changes', args: [id] });
  section(`Execute change ${id} (${Buffer.from(k.slice(2), 'hex').toString('utf8').replace(/\0+$/, '')})`);
  log(`eta ${eta} = ${istOf(eta)}   chain time ${istOf(block.timestamp)}`);
  if (block.timestamp < eta) {
    log(`TOO EARLY: ${eta - block.timestamp}s left. Nothing to send.`);
    if (!dryRun) throw new Error('too early');
    return;
  }
  if (block.timestamp > eta + 7n * 86400n) throw new Error('change expired');
  await ctx.client.simulateContract({ address: cfg, abi: CONFIG_ABI, functionName: 'executeChange', args: [id], account: ctx.roles.guardian });
  log('simulation OK');
  await gasGate(ctx, 'execute: guardian sends (anyone may call)', [300_000n]);
  if (dryRun) return log('\ndry run: nothing sent');
  const hash = await ctx.guardianWallet!.writeContract({ address: cfg, abi: CONFIG_ABI, functionName: 'executeChange', args: [id], chain: ctx.chain, account: ctx.guardianWallet!.account! });
  const rc = await ctx.client.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw new Error(`executeChange reverted: ${hash}`);
  log(`executed tx ${hash}`);
}

// ============ stolen-admin demo: a stolen owner key alone cannot move rules; the proper two-person flow can, visibly ============

const DEMO_CONFIG_ABI = parseAbi([
  'function queueChange(bytes32 key, bytes data) returns (uint256 id)',
  'function cancelChange(uint256 id)',
  'function nextChangeId() view returns (uint256)',
  'function bound() view returns (uint256 b, bool criticalChangePending)',
  'function cFleet() view returns (uint256)',
  'function pendingChanges() view returns (uint256[])',
]);
const STOLEN_C_FLEET = 1_000_000n * 10n ** 6n; // 1,000,000 kUSDC
const kusdc = (v: bigint) => `${formatUnits(v, 6)} kUSDC`;
const CONFIG_ERRORS = parseAbi(['error NotOwner()', 'error NotGuardian()', 'error NotOwnerOrGuardian()', 'error NotAuthorized()']);
const revertName = (e: unknown): string => {
  const raw = (e as { data?: Hex; cause?: { data?: Hex } }).data ?? (e as { cause?: { data?: Hex } }).cause?.data;
  const hex = /0x[0-9a-fA-F]{8,}/.exec(String((e as Error).message ?? ''))?.[0] ?? raw;
  const known = hex ? CONFIG_ERRORS.find((er) => toFunctionSelector(`${er.name}()`) === hex.slice(0, 10).toLowerCase()) : undefined;
  if (known) return known.name;
  const x = explainError(e);
  return x.errorName === 'Unknown' ? `Unknown (${x.message.split('\n')[0]})` : x.errorName;
};

async function stepStolenAdmin(ctx: Ctx): Promise<void> {
  if (network !== 'sepolia') throw new Error('stolen-admin runs against Sepolia (use --dry-run for no sends)');
  const d = loadDeployments();
  const cfg = d.core.config;
  const treasury = d.accounts.treasury;
  const owner = ctx.roles.owner;
  const guardian = ctx.roles.guardian;
  const rpc = ctx.chain.rpcUrls.default.http[0]!;
  const keyHex = keyBytes32('C_FLEET');
  const data = encodeAbiParameters(parseAbiParameters('uint256'), [STOLEN_C_FLEET]);
  const queueCall = encodeFunctionData({ abi: DEMO_CONFIG_ABI, functionName: 'queueChange', args: [keyHex, data] });
  const gcAbi = (new GuardController(ctx.client, undefined, treasury, ctx.chain) as unknown as { abi: never }).abi;

  const [b0, cFleet0, nextId] = await Promise.all([
    ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'bound' }),
    ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'cFleet' }),
    ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'nextChangeId' }),
  ]);
  const expectedAfter = (b0[0] * STOLEN_C_FLEET + cFleet0 - 1n) / cFleet0; // bound() is linear in C_FLEET
  section('Stolen-admin demo: attacker queues C_FLEET = 1,000,000 kUSDC');
  log(`Config                ${cfg}`);
  log(`treasury account      ${treasury}  (Config.owner)`);
  log(`owner EOA (stolen)    ${owner}      guardian ${guardian}`);
  log(`C_FLEET now           ${kusdc(cFleet0)}   bound() now ${kusdc(b0[0])}   nextChangeId ${nextId}`);
  log(`expected bound() with the change pending: ${kusdc(expectedAfter)}  (= bound x ${STOLEN_C_FLEET / cFleet0}; bound() takes the larger pending C_FLEET)`);
  log(`expected after guardian cancelChange:     ${kusdc(b0[0])}`);

  const est = await ctx.client.estimateContractGas({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'queueChange', args: [keyHex, data], account: treasury });
  const innerGas = est * 2n > INNER_GAS_QUEUE_MIN ? est * 2n : INNER_GAS_QUEUE_MIN;
  const payload: NewMetaTx = {
    account: treasury,
    signer: ctx.ownerWallet ?? (createWalletClient({ account: owner, chain: ctx.chain, transport: http(rpc) }) as WalletClient),
    handlerSelector: SEL.handler,
    target: cfg,
    operationType: opType(OP_NAME.queue),
    executionSelector: SEL.queue,
    executionParams: encodeAbiParameters(parseAbiParameters('bytes32, bytes'), [keyHex, data]),
    innerGas,
  };
  const gas = innerGas + CALL_OVERHEAD;

  // ---------- Beat A: the thief holds ONLY the owner key and submits the meta-tx himself ----------
  section('Beat A: owner key alone (no guardian)');
  if (dryRun) log('dry run: no key is loaded; the meta-tx carries a PLACEHOLDER signature and is only eth_called.\n  The revert below comes from the submitter permission check (EngineBlox.requestAndApprove checks msg.sender BEFORE verifying the signature),\n  so it does not depend on the signature.');
  const metaTx = await signMetaTx(ctx, payload, dryRun);
  // A1: owner EOA calls Config.queueChange directly. Config.owner is the treasury ACCOUNT, not the EOA.
  let a1: string;
  try {
    await ctx.client.simulateContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'queueChange', args: [keyHex, data], account: owner });
    a1 = 'DID NOT REVERT';
  } catch (e) { a1 = revertName(e); }
  log(`A1 owner EOA -> Config.queueChange directly        eth_call: ${a1}`);
  // A2: owner EOA submits its own meta-tx on the treasury account. Owner may SIGN only; submitting needs BROADCASTER.
  let a2: string | undefined;
  let a2Err: unknown;
  try {
    await ctx.client.simulateContract({ address: treasury, abi: gcAbi, functionName: 'requestAndApproveExecution', args: [metaTx], account: owner, gas } as never);
  } catch (e) { a2 = revertName(e); a2Err = e; }
  log(`A2 owner EOA submits its own signed meta-tx        eth_call: ${a2 ?? 'DID NOT REVERT'}`);
  if (a2 === undefined) {
    throw new Error(`GUARDRAIL BYPASS: refusing to send. The owner key alone could queue C_FLEET=${STOLEN_C_FLEET} on ${treasury} (simulation passed).`);
  }
  if (dryRun) {
    log('A2 would be broadcast (explicit gas ' + gas + ') only because the simulation reverted, so the refusal is recorded on-chain.');
  } else {
    await gasGate(ctx, 'Beat A: owner submits its own meta-tx (expected to revert on-chain)', [gas]);
    const hash = await ctx.ownerWallet!.writeContract({ address: treasury, abi: gcAbi, functionName: 'requestAndApproveExecution', args: [metaTx], gas, chain: ctx.chain, account: ctx.ownerWallet!.account! } as never);
    const rc = await ctx.client.waitForTransactionReceipt({ hash });
    log(`A2 broadcast tx ${hash}  status ${rc.status} (expected "reverted")   reason ${revertName(a2Err)}`);
    if (rc.status === 'success') throw new Error('GUARDRAIL BYPASS: the owner-only submission SUCCEEDED on-chain');
  }
  log('RESULT A: owner key alone cannot queue the change. bound() unchanged.');
  await waitEnter('Beat A done (on-chain revert recorded).');

  // ---------- Beat B: the proper two-person flow ----------
  section('Beat B: owner signs, guardian submits (--allow-bound-change)');
  if (dryRun) {
    // eth_simulateV1: queue (as the treasury account), read bound, guardian cancel, read bound. Nothing is persisted.
    const calls = [
      { from: treasury, to: cfg, data: queueCall },
      { to: cfg, data: encodeFunctionData({ abi: DEMO_CONFIG_ABI, functionName: 'bound' }) },
      { from: guardian, to: cfg, data: encodeFunctionData({ abi: DEMO_CONFIG_ABI, functionName: 'cancelChange', args: [nextId] }) },
      { to: cfg, data: encodeFunctionData({ abi: DEMO_CONFIG_ABI, functionName: 'bound' }) },
    ];
    const out = (await ctx.client.request({ method: 'eth_simulateV1', params: [{ blockStateCalls: [{ calls }], validation: false }, 'latest'] } as never)) as { calls: { status: string; returnData: Hex; error?: { message: string } }[] }[];
    const r = out[0]!.calls;
    const bad = r.findIndex((c) => c.status !== '0x1');
    if (bad >= 0) throw new Error(`simulation call ${bad} failed: ${r[bad]!.error?.message ?? r[bad]!.returnData}`);
    const dec = (c: { returnData: Hex }) => decodeFunctionResult({ abi: DEMO_CONFIG_ABI, functionName: 'bound', data: c.returnData })[0];
    const [bq, bc] = [dec(r[1]!), dec(r[3]!)];
    log(`bound() before        ${kusdc(b0[0])}`);
    log(`queueChange simulated as treasury: id ${nextId}   (the Bloxchain wrapper, owner-signed + guardian-submitted, is the same path setup.ts queue used for change 1)`);
    log(`bound() with it pending ${kusdc(bq)}   ${bq === expectedAfter ? 'matches expected' : `MISMATCH vs expected ${kusdc(expectedAfter)}`}`);
    log(`guardian cancelChange(${nextId}) simulated: ok`);
    log(`bound() after cancel  ${kusdc(bc)}   ${bc === b0[0] ? 'back to the original' : 'MISMATCH'}`);
    log(`gas (live): queue meta-tx ${gas}, cancel ~100k, plus Beat A revert ${gas}`);
    log('\ndry run: nothing sent');
    return;
  }
  if (!flag('--allow-bound-change')) throw new Error('Beat B raises bound() on purpose: pass --allow-bound-change');
  await gasGate(ctx, 'Beat B: queue (owner signs, guardian submits) + guardian cancelChange', [gas, 300_000n]);
  const pending = await ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'pendingChanges' });
  const hash = await sendExecution(ctx, payload, ctx.guardianWallet!); // 'strict' = eth_call pre-flight THEN send: this send is intended
  const q = await queuedFromTx(ctx, cfg, hash, pending);
  if (!q) throw new Error(`could not find the queued change id; run setup.ts queued --tx ${hash}`);
  const b1 = await ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'bound', blockNumber: q.block });
  log(`queued tx ${hash}   change id ${q.id}   eta ${istOf(q.eta)}`);
  log(`bound() ${kusdc(b0[0])} -> ${kusdc(b1[0])} (critical change pending: ${b1[1]})`);
  const bNow = await ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'bound' });
  log(`bound() right now (live read): ${kusdc(bNow[0])}   critical change pending: ${bNow[1]}`);
  await waitEnter(`Queue landed; guardian cancelChange(${q.id}) is NEXT.`);
  await ctx.client.simulateContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'cancelChange', args: [q.id], account: guardian });
  const ch = await ctx.guardianWallet!.writeContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'cancelChange', args: [q.id], chain: ctx.chain, account: ctx.guardianWallet!.account! });
  const crc = await ctx.client.waitForTransactionReceipt({ hash: ch });
  if (crc.status !== 'success') throw new Error(`cancelChange reverted: ${ch}`);
  const b2 = await ctx.client.readContract({ address: cfg, abi: DEMO_CONFIG_ABI, functionName: 'bound', blockNumber: crc.blockNumber });
  log(`guardian cancelChange(${q.id}) tx ${ch}`);
  log(`bound() ${kusdc(b1[0])} -> ${kusdc(b2[0])}   ${b2[0] === b0[0] ? 'B unchanged' : 'WARNING: bound did not return'}`);
}

// ============ main ============

const ctx = await makeCtx();
section(`Kavach Bloxchain setup: ${step} on ${network}${dryRun ? ' (dry run: nothing is sent)' : ''}`);
log(`owner ${ctx.roles.owner}  guardian ${ctx.roles.guardian}  relayer ${ctx.roles.relayer}  risk ${ctx.roles.risk}`);
log(`deployments dir ${DEPLOYMENTS}`);
if (step === 'accounts') await stepAccounts(ctx);
else if (step === 'configure') await stepConfigure(ctx);
else if (step === 'queue') await stepQueue(ctx);
else if (step === 'queued') await stepQueued(ctx);
else if (step === 'execute') await stepExecute(ctx);
else if (step === 'stolen-admin') await stepStolenAdmin(ctx);
else await stepDemo(ctx);
