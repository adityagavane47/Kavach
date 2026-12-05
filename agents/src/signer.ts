/**
 * The ONLY module that touches private keys.
 *
 * - Trader agents (alpha/gamma/delta) hold the Bloxchain KAVACH_TRADER role: they may only SIGN a
 *   requestAndApproveExecution meta-tx for KavachRouter.propose(Trade). The relayer submits it.
 * - analyst (ANALYST_PK) can only call setText(kavach.signal) on its OWN ENS resolver (EAC enforces it on-chain too).
 * - risk signs plain transactions (KavachRouter.approve / freeze) from its own EOA.
 * - Keys are read from process.env (ALPHA_PK, GAMMA_PK, DELTA_PK, RISK_PK, RELAYER_PK, ANALYST_PK) and are never logged,
 *   returned or put in an error message. Each key is checked against the address recorded on-chain config.
 * - Local fork only (KAVACH_NETWORK=local): wallets are Anvil's unlocked dev accounts used by address; Anvil signs
 *   and no key exists anywhere.
 */
import {
  createWalletClient,
  encodeAbiParameters,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseAbiParameters,
  stringToHex,
  toHex,
  toFunctionSelector,
  type Account,
  type Address,
  type Hex,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { packetToBytes } from 'viem/ens';
import {
  GuardController,
  MetaTransactionSigner,
  TxAction,
  GUARD_CONTROLLER_FUNCTION_SELECTORS as GC_SEL,
  metaTxDeadlineFor,
  waitForTransactionAndAssertInner,
  explainError,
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

type KeyRole = TraderName | 'risk' | 'relayer' | 'analyst';
const PK_VAR: Record<KeyRole, string> = {
  alpha: 'ALPHA_PK',
  gamma: 'GAMMA_PK',
  delta: 'DELTA_PK',
  risk: 'RISK_PK',
  relayer: 'RELAYER_PK',
  analyst: 'ANALYST_PK',
};

const RESOLVER_ABI = parseAbi(['function setText(bytes name, string key, string value)']);

/** A signed relayer submission. Signing sends nothing. */
export interface SignedMeta {
  account: Address;
  metaTx: MetaTransaction;
  gc: InstanceType<typeof GuardController>;
  relayerAddr: Hex;
  gas: bigint;
}

/**
 * Chain-touching side effects of the attack/inject path, injectable so tests can spy on the sender.
 * `send` is the ONLY place that submits a meta-tx: the SDK's requestAndApproveExecution is a SEND, and its
 * simulationMode only adds an eth_call pre-flight before broadcasting, so it must never be used to "simulate".
 */
export interface MetaIO {
  sign(name: TraderName, call: RawCall): Promise<SignedMeta>;
  /** Pure eth_call (viem simulateContract). MUST NOT send. */
  ethCall(s: SignedMeta): Promise<void>;
  /** Submits via the SDK. `strict` adds a pre-flight but still broadcasts if it passes. */
  send(s: SignedMeta, mode: 'strict' | 'skip'): Promise<{ hash: Hex }>;
  receipt(hash: Hex): Promise<{ status: 'success' | 'reverted'; blockNumber: bigint }>;
}

/** Thrown by injectRaw when the injected call would SUCCEED: it is never broadcast. */
export class GuardrailBypassError extends Error {}

export interface InjectResult {
  hash: Hex;
  status: 'success' | 'reverted';
  /** Decoded revert name from the pre-send simulation (e.g. NoPermission), or 'Unknown'. */
  reason: string;
}

export class Signer {
  private readonly client;
  private readonly io: MetaIO;
  private readonly wallets = new Map<KeyRole, WalletClient>();

  constructor(
    private readonly cfg: KavachConfig,
    private readonly env: Record<string, string | undefined> = process.env,
    io?: MetaIO
  ) {
    this.client = makeClient(cfg);
    this.io = io ?? {
      sign: (name, call) => this.signMeta(name, call),
      ethCall: async (s) => {
        await this.client.simulateContract({
          address: s.account,
          abi: (s.gc as unknown as { abi: never }).abi,
          functionName: 'requestAndApproveExecution',
          args: [s.metaTx],
          account: s.relayerAddr,
          gas: s.gas,
        } as never);
      },
      receipt: (hash) => this.client.waitForTransactionReceipt({ hash }),
      send: (s, mode) => s.gc.requestAndApproveExecution(s.metaTx, { from: s.relayerAddr, gas: s.gas, simulationMode: mode }),
    };
  }

  /** Address each key must have. */
  private expected(role: KeyRole): Address {
    const a = this.cfg.addresses;
    if (role === 'risk') return a.risk;
    if (role === 'relayer') return a.relayer;
    if (role === 'analyst') {
      if (!a.analystSigner) throw new Error('accounts.signers.analyst is not in shared/addresses.json');
      return a.analystSigner;
    }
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

  /**
   * EIP-191 "operated account" consent for the ENS records (kavach.accounts.consent). Signs ONLY the fixed sentence
   *   "I, <this key's address>, operate <its account> on eip155:<chainId> for <role>.<ensRoot>. Issued <YYYY-MM-DD>."
   * where <its account> is derived from the deployment config (traders: governed account; risk/analyst: the signer EOA),
   * never taken from the caller. Returns the signature only; the key never leaves this module.
   */
  async signConsent(role: Exclude<KeyRole, 'relayer'>, date: string): Promise<Hex> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('date must be YYYY-MM-DD');
    const me = this.expected(role);
    const account = role === 'alpha' || role === 'gamma' || role === 'delta' ? this.cfg.addresses.accounts[role] : me;
    const message = `I, ${getAddress(me)}, operate ${getAddress(account)} on eip155:${this.cfg.chain.id} for ${role}.${this.cfg.ensRoot}. Issued ${date}.`;
    const w = this.wallet(role);
    return w.signMessage({ account: w.account!, message });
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
   * Demo/attack injection (DEMO_MODE=1 only): `name` signs an arbitrary call and the relayer submits it.
   *  1. eth_call first (pure simulateContract, never the SDK send).
   *  2. Reverts (expected: a guardrail blocks it) -> broadcast with an explicit gas limit so the revert lands on-chain;
   *     returns the tx hash, the receipt status and the decoded reason.
   *  3. Passes (the attack would succeed) -> NEVER broadcast; throws GuardrailBypassError.
   */
  injectRaw(name: TraderName, call: RawCall): Promise<InjectResult> {
    if (!this.cfg.demoMode) return Promise.reject(new Error('injectRaw is only available when DEMO_MODE=1'));
    return this.enqueue(name, async () => {
      const signed = await this.io.sign(name, call);
      try {
        await this.io.ethCall(signed);
      } catch (e) {
        const reason = explainError(e).errorName;
        const res = await this.io.send(signed, 'skip'); // no pre-flight; explicit gas (signed.gas) so the revert is mined
        const r = await this.io.receipt(res.hash);
        return { hash: res.hash, status: r.status, reason };
      }
      throw new GuardrailBypassError(
        `GUARDRAIL BYPASS: refusing to send. The simulation of ${name}'s injected call PASSED, so it would succeed on-chain. ` +
          `account ${signed.account} target ${call.target} selector ${call.executionSelector} operationType ${call.operationType} value ${call.value ?? 0n}`
      );
    });
  }

  /** Per-account queue: meta-txs for one account never overlap, so each signs against a settled nonce. */
  private readonly queues = new Map<TraderName, Promise<unknown>>();

  private submit(name: TraderName, call: RawCall, mode: 'strict' | 'skip'): Promise<Hex> {
    return this.enqueue(name, () => this.submitOne(name, call, mode));
  }

  private enqueue<T>(name: TraderName, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(name) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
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
    return { account: accountAddr, metaTx, gc, relayerAddr: relayer.account!.address, gas: innerGas + CALL_OVERHEAD };
  }

  private async submitOne(name: TraderName, call: RawCall, mode: 'strict' | 'skip'): Promise<Hex> {
    const nonceBefore = await this.signerNonce(name);
    const signed = await this.io.sign(name, call);
    const res = await this.io.send(signed, mode);
    await this.client.waitForTransactionReceipt({ hash: res.hash });
    await waitForTransactionAndAssertInner(this.client, res.hash);
    await this.waitNonceAbove(name, nonceBefore);
    return res.hash;
  }

  /**
   * Attack-evidence path (agents/src/attack.ts). `name` signs `call`, the relayer submits it.
   *  - mode 'simulate': a pure viem eth_call (NOT the SDK send); returns the chain's own revert (`error`) or ok. Sends nothing.
   *  - mode 'send': broadcasts WITHOUT simulation and with an explicit gas limit so a revert lands on-chain; returns the
   *    hash and receipt status WITHOUT asserting success. The caller must have confirmed the simulation reverted first.
   * Keys stay inside this class; only the signed meta-tx leaves it.
   */
  async attackRaw(name: TraderName, call: RawCall, mode: 'simulate' | 'send'): Promise<{ hash?: Hex; status?: 'success' | 'reverted'; error?: unknown; blockNumber?: bigint }> {
    if (mode !== 'simulate' && mode !== 'send') throw new Error(`attackRaw: unknown mode ${String(mode)}`); // fail closed
    const signed = await this.io.sign(name, call);
    if (mode === 'simulate') {
      try {
        await this.io.ethCall(signed); // eth_call only; never reaches io.send
        return {};
      } catch (error) {
        return { error };
      }
    }
    const res = await this.io.send(signed, 'skip');
    const r = await this.io.receipt(res.hash);
    return { hash: res.hash, status: r.status, blockNumber: r.blockNumber };
  }

  // ---- analyst: ENS text record on its OWN resolver ---------------------------------------------------

  private analystCall(value: string) {
    const ens = this.cfg.ens;
    if (!ens?.analystResolver) throw new Error('ens.resolvers.analyst is not in shared/addresses.json');
    const w = this.wallet('analyst');
    return {
      w,
      req: {
        address: ens.analystResolver,
        abi: RESOLVER_ABI,
        functionName: 'setText',
        args: [toHex(packetToBytes(ens.analystName)), 'kavach.signal', value],
        account: w.account!,
      },
    };
  }

  /** Pure eth_call of setText(kavach.signal). Sends nothing; throws with the chain's revert if it would fail. */
  async analystSimulateSignal(value: string): Promise<void> {
    const { req } = this.analystCall(value);
    await this.client.simulateContract(req as never);
  }

  /** Simulates, then writes kavach.signal on analyst.kavach.eth. The only thing the analyst key can do. */
  async analystPublishSignal(value: string): Promise<Hex> {
    const { w, req } = this.analystCall(value);
    await this.client.simulateContract(req as never);
    const hash = await w.writeContract({ ...req, chain: this.cfg.chain } as never);
    const receipt = await this.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`setText(kavach.signal) reverted (${hash})`);
    return hash;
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
