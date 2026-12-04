/**
 * The ONLY module that touches private keys.
 *
 * - Trader agents (alpha/gamma/delta) hold the Bloxchain KAVACH_TRADER role: they may only SIGN a
 *   requestAndApproveExecution meta-tx for KavachRouter.propose(Trade). The relayer submits it.
 * - risk signs plain transactions (KavachRouter.approve / freeze) from its own EOA.
 * - Keys are read from process.env (ALPHA_PK, GAMMA_PK, DELTA_PK, RISK_PK, RELAYER_PK) and are never logged,
 *   returned or put in an error message. Each key is checked against the address recorded on-chain config.
 * - Local fork only (KAVACH_NETWORK=local): wallets are Anvil's unlocked dev accounts used by address; Anvil signs
 *   and no key exists anywhere.
 */
import {
  createWalletClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbiParameters,
  stringToHex,
  toFunctionSelector,
  type Account,
  type Address,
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
import { ROUTER_ABI, makeClient } from './chain.js';
import type { KavachConfig, TraderName } from './config.js';

const META_TX_TTL_SEC = 3600;
/** Inner gas for propose via requestAndApproveExecution (contracts/README: measured ~1M, sign with 3M). */
export const INNER_GAS_PROPOSE = 3_000_000n;
/** Outer gas = inner + account bookkeeping (README: ~1.4M measured). */
const CALL_OVERHEAD = 3_000_000n;
export const PROPOSE_OPERATION_TYPE: Hex = keccak256(stringToHex('KAVACH_PROPOSE'));
const PROPOSE_SELECTOR = toFunctionSelector('propose((address,address,uint24,uint256,uint256))');
const HANDLER_SELECTOR = GC_SEL.REQUEST_AND_APPROVE_EXECUTION_SELECTOR as Hex;

export interface Trade {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  amountIn: bigint;
  minOut: bigint;
}

/** A signed call that is NOT a propose. Demo-mode attack injection only: the chain must refuse it. */
export interface RawCall {
  target: Address;
  operationType: Hex;
  executionSelector: Hex;
  executionParams: Hex;
  value?: bigint;
  innerGas?: bigint;
}

type KeyRole = TraderName | 'risk' | 'relayer';
const PK_VAR: Record<KeyRole, string> = {
  alpha: 'ALPHA_PK',
  gamma: 'GAMMA_PK',
  delta: 'DELTA_PK',
  risk: 'RISK_PK',
  relayer: 'RELAYER_PK',
};

export class Signer {
  private readonly client;
  private readonly wallets = new Map<KeyRole, WalletClient>();

  constructor(
    private readonly cfg: KavachConfig,
    private readonly env: Record<string, string | undefined> = process.env
  ) {
    this.client = makeClient(cfg);
  }

  /** Address each key must have. */
  private expected(role: KeyRole): Address {
    const a = this.cfg.addresses;
    if (role === 'risk') return a.risk;
    if (role === 'relayer') return a.relayer;
    return a.signers[role];
  }

  private wallet(role: KeyRole): WalletClient {
    const cached = this.wallets.get(role);
    if (cached) return cached;
    const expected = this.expected(role);
    let account: Account | Address;
    if (this.cfg.network === 'local') {
      account = expected; // Anvil unlocked dev account: signs over JSON-RPC, no key handled
    } else {
      const raw = this.env[PK_VAR[role]];
      if (!raw) throw new Error(`${PK_VAR[role]} is not set`);
      const pk = (raw.startsWith('0x') ? raw : `0x${raw}`) as Hex;
      if (!/^0x[0-9a-fA-F]{64}$/.test(pk)) throw new Error(`${PK_VAR[role]} is not a 32-byte hex key`);
      const acct = privateKeyToAccount(pk);
      if (acct.address.toLowerCase() !== expected.toLowerCase()) {
        throw new Error(`${PK_VAR[role]} does not match the ${role} address in the deployment (${expected})`);
      }
      account = acct;
    }
    const w = createWalletClient({ account, chain: this.cfg.chain, transport: http(this.cfg.rpcUrl) }) as WalletClient;
    this.wallets.set(role, w);
    return w;
  }

  /** Fails fast at startup if a needed key is missing or mismatched (never prints it). */
  check(roles: KeyRole[]): void {
    for (const r of roles) this.wallet(r);
  }

  /** Sign propose(trade) as `name` (agent key) and submit it through the relayer. Returns the tx hash. */
  async propose(name: TraderName, trade: Trade, innerGas: bigint = INNER_GAS_PROPOSE): Promise<Hex> {
    const executionParams = encodeAbiParameters(parseAbiParameters('(address,address,uint24,uint256,uint256)'), [
      [trade.tokenIn, trade.tokenOut, trade.fee, trade.amountIn, trade.minOut],
    ]);
    return this.submit(
      name,
      {
        target: this.cfg.addresses.router,
        operationType: PROPOSE_OPERATION_TYPE,
        executionSelector: PROPOSE_SELECTOR,
        executionParams,
        innerGas,
      },
      'skip'
    );
  }

  /**
   * Demo/attack injection: have `name` sign an arbitrary call and the relayer submit it, with strict simulation so
   * the refusal surfaces as the chain's own revert. Only usable when DEMO_MODE=1.
   */
  async injectRaw(name: TraderName, call: RawCall): Promise<Hex> {
    if (!this.cfg.demoMode) throw new Error('injectRaw is only available when DEMO_MODE=1');
    return this.submit(name, call, 'strict');
  }

  /** Per-account queue: meta-txs for one account never overlap, so each signs against a settled nonce. */
  private readonly queues = new Map<TraderName, Promise<unknown>>();

  private submit(name: TraderName, call: RawCall, mode: 'strict' | 'skip'): Promise<Hex> {
    const prev = this.queues.get(name) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.submitOne(name, call, mode));
    this.queues.set(name, run);
    return run;
  }

  /** The agent signer's meta-tx nonce on its governed account (what the next signature must use). */
  async signerNonce(name: TraderName): Promise<bigint> {
    const accountAddr = this.cfg.addresses.accounts[name];
    const gc = new GuardController(this.client, undefined, accountAddr, this.cfg.chain);
    const signer = this.cfg.addresses.signers[name];
    return gc.getSignerNonce(signer, signer); // readAs = the signer: the account only answers role holders
  }

  /** Poll getSignerNonce (exponential backoff, capped) until it is > `before`: RPC reads can lag the receipt. */
  private async waitNonceAbove(name: TraderName, before: bigint, timeoutMs = 60_000): Promise<void> {
    const start = Date.now();
    let delay = 250;
    for (;;) {
      if ((await this.signerNonce(name)) > before) return;
      if (Date.now() - start > timeoutMs) throw new Error(`${name} signer nonce did not advance past ${before} within ${timeoutMs}ms`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 4_000);
    }
  }

  /** Build + sign the meta-tx for `call` as agent `name` (does not send). Shared by submitOne and the attack evidence path. */
  private async signMeta(name: TraderName, call: RawCall) {
    const accountAddr = this.cfg.addresses.accounts[name];
    const agent = this.wallet(name);
    const relayer = this.wallet('relayer');
    const innerGas = call.innerGas ?? INNER_GAS_PROPOSE;

    const base = new GuardController(this.client, undefined, accountAddr, this.cfg.chain);
    const params = await base.createMetaTxParams(
      accountAddr,
      HANDLER_SELECTOR,
      TxAction.SIGN_META_REQUEST_AND_APPROVE,
      await metaTxDeadlineFor(this.client, META_TX_TTL_SEC),
      0n,
      agent.account!.address
    );
    const mts = new MetaTransactionSigner(this.client, agent, accountAddr, this.cfg.chain);
    const unsigned = await mts.createUnsignedMetaTransactionForNew(
      {
        requester: agent.account!.address,
        target: call.target,
        value: call.value ?? 0n,
        gasLimit: innerGas,
        operationType: call.operationType,
        executionSelector: call.executionSelector,
        executionParams: call.executionParams,
      },
      params
    );
    const metaTx: MetaTransaction = await mts.signMetaTransactionWithWallet(unsigned);
    const gc = new GuardController(this.client, relayer, accountAddr, this.cfg.chain);
    return { metaTx, gc, relayerAddr: relayer.account!.address, gas: innerGas + CALL_OVERHEAD };
  }

  private async submitOne(name: TraderName, call: RawCall, mode: 'strict' | 'skip'): Promise<Hex> {
    const nonceBefore = await this.signerNonce(name);
    const { metaTx, gc, relayerAddr, gas } = await this.signMeta(name, call);
    const res = await gc.requestAndApproveExecution(metaTx, { from: relayerAddr, gas, simulationMode: mode });
    await this.client.waitForTransactionReceipt({ hash: res.hash });
    await waitForTransactionAndAssertInner(this.client, res.hash);
    await this.waitNonceAbove(name, nonceBefore);
    return res.hash;
  }

  /**
   * Attack-evidence path (agents/src/attack.ts). `name` signs `call`, the relayer submits it.
   *  - mode 'simulate': strict eth_call only; returns the chain's own revert (`error`) or ok. Sends nothing.
   *  - mode 'send': broadcasts WITHOUT simulation and with an explicit gas limit so a revert lands on-chain; returns the
   *    hash and receipt status WITHOUT asserting success. The caller must have confirmed the simulation reverted first.
   * Keys stay inside this class; only the signed meta-tx leaves it.
   */
  async attackRaw(name: TraderName, call: RawCall, mode: 'simulate' | 'send'): Promise<{ hash?: Hex; status?: 'success' | 'reverted'; error?: unknown; blockNumber?: bigint }> {
    const { metaTx, gc, relayerAddr, gas } = await this.signMeta(name, call);
    if (mode === 'simulate') {
      try {
        await gc.requestAndApproveExecution(metaTx, { from: relayerAddr, gas, simulationMode: 'strict' });
        return {};
      } catch (error) {
        return { error };
      }
    }
    const res = await gc.requestAndApproveExecution(metaTx, { from: relayerAddr, gas, simulationMode: 'skip' });
    const r = await this.client.waitForTransactionReceipt({ hash: res.hash });
    return { hash: res.hash, status: r.status, blockNumber: r.blockNumber };
  }

  // ---- risk: plain EOA transactions on KavachRouter -------------------------------------------------

  /** risk co-signs a held tier-2 trade. */
  riskApprove(opId: bigint): Promise<Hex> {
    return this.riskCall('approve', [opId]);
  }

  /** risk freezes a trader account (router forwards to Config). */
  riskFreeze(account: Address): Promise<Hex> {
    return this.riskCall('freeze', [account]);
  }

  /** Mark a held trade past its deadline as Expired (permissionless; risk pays the gas as housekeeping). */
  riskExpire(opId: bigint): Promise<Hex> {
    return this.riskCall('expire', [opId]);
  }

  private async riskCall(functionName: 'approve' | 'freeze' | 'expire', args: unknown[]): Promise<Hex> {
    const w = this.wallet('risk');
    const hash = await w.writeContract({
      address: this.cfg.addresses.router,
      abi: ROUTER_ABI,
      functionName,
      args,
      account: w.account!,
      chain: this.cfg.chain,
    } as never);
    const receipt = await this.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`router.${functionName} reverted (${hash})`);
    return hash;
  }
}
