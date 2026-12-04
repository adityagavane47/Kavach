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

export class DeltaSigner {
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

  /** True when both keys are present (nothing is validated or revealed). */
  hasKeys(): boolean {
    return Boolean(process.env[PK_VAR.delta] && process.env[PK_VAR.relayer]);
  }

  private async signerNonce(): Promise<bigint> {
    const gc = new GuardController(publicClient, undefined, addresses.accounts.delta as Hex, chain);
    const s = DELTA_SIGNER;
    return gc.getSignerNonce(s, s); // readAs = the signer: the account only answers role holders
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

  /** Sign propose(trade) as delta. Does not send. */
  private async sign(trade: Trade) {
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

  /** Sign + strict eth_call simulation of the relayer submission. Sends nothing. */
  async simulate(trade: Trade): Promise<{ ok: true } | { ok: false; error: string }> {
    const { metaTx, gc, relayerAddr, gas } = await this.sign(trade);
    try {
      await gc.requestAndApproveExecution(metaTx, { from: relayerAddr, gas, simulationMode: 'strict' });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: scrub(String((e as { shortMessage?: string }).shortMessage ?? (e as Error).message)).slice(0, 300) };
    }
  }

  /** Sign as delta, relayer submits. Returns the tx hash once the receipt and the inner call have succeeded. */
  async propose(trade: Trade): Promise<Hex> {
    const before = await this.signerNonce();
    const { metaTx, gc, relayerAddr, gas } = await this.sign(trade);
    const res = await gc.requestAndApproveExecution(metaTx, { from: relayerAddr, gas, simulationMode: 'skip' });
    await publicClient.waitForTransactionReceipt({ hash: res.hash });
    await waitForTransactionAndAssertInner(publicClient, res.hash);
    await this.waitNonceAbove(before);
    return res.hash;
  }
}
