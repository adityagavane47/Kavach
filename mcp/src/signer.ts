/**
 * The ONLY file in mcp/ that touches private keys. Mirrors agents/src/signer.ts for ONE seat: delta.
 *
 * - delta (KAVACH_TRADER role) may only SIGN a requestAndApproveExecution meta-tx for KavachRouter.propose(Trade).
 *   The relayer submits it. Same operationType / selector / gas as the agents' signer.
 * - Keys come from process.env (DELTA_PK, RELAYER_PK), are checked against shared/addresses.json, and are never
 *   logged, returned or placed in an error message (errors pass through scrub()).
 * - No transfer, no approve, no raw call: the only thing this class can sign is propose(Trade).
 */
import {
  createWalletClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbiParameters,
  stringToHex,
  toFunctionSelector,
  type Hex,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  GuardController,
  MetaTransactionSigner,
  TxAction,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  metaTxDeadlineFor,
  waitForTransactionAndAssertInner,
  type MetaTransaction,
} from '@bloxchain/sdk';
import { RPC_URL, addresses, chain, publicClient } from './chain.js';

const META_TX_TTL_SEC = 3600;
/** Inner gas for propose via requestAndApproveExecution (same as agents/src/signer.ts). */
const INNER_GAS_PROPOSE = 3_000_000n;
const CALL_OVERHEAD = 3_000_000n;
const PROPOSE_OPERATION_TYPE: Hex = keccak256(stringToHex('KAVACH_PROPOSE'));
const PROPOSE_SELECTOR = toFunctionSelector('propose((address,address,uint24,uint256,uint256))');
const HANDLER_SELECTOR = GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR as Hex;

/** A signed meta-tx plus what is needed to submit it. Signing sends nothing. */
export interface Signed {
  metaTx: MetaTransaction;
  gc: InstanceType<typeof GuardController>;
  relayerAddr: Hex;
  gas: bigint;
}

/** Raised when a send is attempted while dry-run is in force (or not explicitly disabled). */
export class SendBlockedError extends Error {}

/** True when the operator forced dry-run for the whole process. Read at call time, never cached. */
export const envDryRun = (): boolean => process.env.KAVACH_MCP_DRY_RUN === '1';

/**
 * Everything that touches the chain on the write path. Production uses SdkIO; tests inject a spy.
 * `broadcast` is the ONLY function in mcp/ allowed to submit a transaction.
 */
export interface SignerIO {
  hasKeys(): boolean;
  sign(trade: Trade): Promise<Signed>;
  /** Pure eth_call of the relayer submission. MUST NOT send. */
  ethCall(s: Signed): Promise<void>;
  /** Submits the signed meta-tx and waits for it. The only sender. */
  broadcast(s: Signed): Promise<Hex>;
}

export interface Trade {
  tokenIn: Hex;
  tokenOut: Hex;
  fee: number;
  amountIn: bigint;
  minOut: bigint;
}

type Role = 'delta' | 'relayer';
const PK_VAR: Record<Role, string> = { delta: 'DELTA_PK', relayer: 'RELAYER_PK' };
const DELTA_SIGNER = (addresses.accounts.signers as { delta: Hex }).delta;
const EXPECTED: Record<Role, string> = { delta: DELTA_SIGNER, relayer: addresses.accounts.relayer };

/** Remove any configured key from text before it can reach a tool result. */
export function scrub(text: string): string {
  let out = text;
  for (const v of Object.values(PK_VAR)) {
    const raw = process.env[v];
    if (!raw) continue;
    const bare = raw.replace(/^0x/, '');
    out = out.split(bare).join('[redacted]');
  }
  return out;
}

class SdkIO implements SignerIO {
  private readonly wallets = new Map<Role, WalletClient>();

  private wallet(role: Role): WalletClient {
    const hit = this.wallets.get(role);
    if (hit) return hit;
    const raw = process.env[PK_VAR[role]];
    if (!raw) throw new Error(`${PK_VAR[role]} is not set`);
    const pk = (raw.startsWith('0x') ? raw : `0x${raw}`) as Hex;
    if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error(`${PK_VAR[role]} is not a 32-byte hex key`);
    const account = privateKeyToAccount(pk);
    if (account.address.toLowerCase() !== EXPECTED[role].toLowerCase()) {
      throw new Error(`${PK_VAR[role]} does not match the ${role} address in shared/addresses.json (${EXPECTED[role]})`);
    }
    const w = createWalletClient({ account, chain, transport: http(RPC_URL) }) as WalletClient;
    this.wallets.set(role, w);
    return w;
  }

  hasKeys(): boolean {
    return Boolean(process.env[PK_VAR.delta] && process.env[PK_VAR.relayer]);
  }

  private async signerNonce(): Promise<bigint> {
    const gc = new GuardController(publicClient, undefined, addresses.accounts.delta as Hex, chain);
    return gc.getSignerNonce(DELTA_SIGNER, DELTA_SIGNER); // readAs = the signer: the account only answers role holders
  }

  private async waitNonceAbove(before: bigint, timeoutMs = 60_000): Promise<void> {
    const start = Date.now();
    let delay = 250;
    for (;;) {
      if ((await this.signerNonce()) > before) return;
      if (Date.now() - start > timeoutMs) throw new Error(`delta signer nonce did not advance past ${before} within ${timeoutMs}ms`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 4_000);
    }
  }

  async sign(trade: Trade): Promise<Signed> {
    const account = addresses.accounts.delta as Hex;
    const agent = this.wallet('delta');
    const relayer = this.wallet('relayer');
    const executionParams = encodeAbiParameters(parseAbiParameters('(address,address,uint24,uint256,uint256)'), [
      [trade.tokenIn, trade.tokenOut, trade.fee, trade.amountIn, trade.minOut],
    ]);
    const base = new GuardController(publicClient, undefined, account, chain);
    const params = await base.createMetaTxParams(
      account,
      HANDLER_SELECTOR,
      TxAction.SIGN_META_REQUEST_AND_APPROVE,
      await metaTxDeadlineFor(publicClient, META_TX_TTL_SEC),
      0n,
      agent.account!.address
    );
    const mts = new MetaTransactionSigner(publicClient, agent, account, chain);
    const unsigned = await mts.createUnsignedMetaTransactionForNew(
      {
        requester: agent.account!.address,
        target: addresses.kavach.router as Hex,
        value: 0n, // no native-ETH transfer permission exists for any agent role
        gasLimit: INNER_GAS_PROPOSE,
        operationType: PROPOSE_OPERATION_TYPE,
        executionSelector: PROPOSE_SELECTOR,
        executionParams,
      },
      params
    );
    const metaTx: MetaTransaction = await mts.signMetaTransactionWithWallet(unsigned);
    const gc = new GuardController(publicClient, relayer, account, chain);
    return { metaTx, gc, relayerAddr: relayer.account!.address, gas: INNER_GAS_PROPOSE + CALL_OVERHEAD };
  }

  /**
   * A real eth_call (viem simulateContract) of the submission. It deliberately does NOT go through the SDK's
   * requestAndApproveExecution: that method is a SEND whose `simulationMode` is only a pre-flight, so 'strict'
   * still broadcasts when the simulation passes.
   */
  async ethCall(s: Signed): Promise<void> {
    await publicClient.simulateContract({
      address: addresses.accounts.delta as Hex,
      abi: (s.gc as unknown as { abi: never }).abi,
      functionName: 'requestAndApproveExecution',
      args: [s.metaTx],
      account: s.relayerAddr,
      gas: s.gas,
    } as never);
  }

  async broadcast(s: Signed): Promise<Hex> {
    const before = await this.signerNonce();
    const res = await s.gc.requestAndApproveExecution(s.metaTx, { from: s.relayerAddr, gas: s.gas, simulationMode: 'skip' });
    await publicClient.waitForTransactionReceipt({ hash: res.hash });
    await waitForTransactionAndAssertInner(publicClient, res.hash);
    await this.waitNonceAbove(before);
    return res.hash;
  }
}

export class DeltaSigner {
  constructor(private readonly io: SignerIO = new SdkIO()) {}

  hasKeys(): boolean {
    return this.io.hasKeys();
  }

  /** Sign and eth_call the relayer submission. Cannot send: it never reaches io.broadcast. */
  async simulate(trade: Trade): Promise<{ ok: true } | { ok: false; error: string }> {
    const signed = await this.io.sign(trade);
    try {
      await this.io.ethCall(signed);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: scrub(String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message)).slice(0, 300) };
    }
  }

  /**
   * Sign as delta, relayer submits. FAILS CLOSED: only an explicit `dryRun: false` with KAVACH_MCP_DRY_RUN unset
   * reaches the sender. `true`, `undefined`, or anything else throws before anything is signed or sent.
   */
  async propose(trade: Trade, mode: { dryRun: boolean }): Promise<Hex> {
    if (mode.dryRun !== false || envDryRun()) throw new SendBlockedError('send blocked: dry-run is in force');
    const signed = await this.io.sign(trade);
    if (mode.dryRun !== false || envDryRun()) throw new SendBlockedError('send blocked: dry-run is in force'); // re-check right before sending
    return this.io.broadcast(signed);
  }
}
