/**
 * Regression for the dry-run bug: propose_trade(dry_run=true) used to broadcast a real trade, because the SDK's
 * requestAndApproveExecution is a SEND (simulationMode only adds a pre-flight). These tests spy on the sender
 * (SignerIO.broadcast) and assert it is never reached unless the call is explicitly live.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hex } from 'viem';
import { proposeTrade, type ProposeCtx } from '../src/propose.js';
import { DeltaSigner, SendBlockedError, type SignerIO, type Signed } from '../src/signer.js';

const Q = '0x93D8b86374EbBC351ae6f0D0f2857d98BED63f58';
const W = '0xaa567816bDe65b9D14f3c8A8721721F4a29d280A';
const HASH = ('0x' + 'ab'.repeat(32)) as Hex;

interface Spy extends SignerIO { calls: { sign: number; ethCall: number; broadcast: number } }
function spyIO(opts: { keys?: boolean; ethCallFails?: boolean } = {}): Spy {
  const calls = { sign: 0, ethCall: 0, broadcast: 0 };
  return {
    calls,
    hasKeys: () => opts.keys ?? true,
    sign: async () => { calls.sign++; return {} as Signed; },
    ethCall: async () => { calls.ethCall++; if (opts.ethCallFails) throw new Error('would revert'); },
    broadcast: async () => { calls.broadcast++; return HASH; },
  };
}

function ctxFor(io: SignerIO): ProposeCtx {
  return {
    readTools: {
      helpers: {
        resolveToken: () => Q,
        symbolOf: (a: string) => (a === Q ? 'kUSDC' : 'kWETH'),
        decimalsOf: (a: string) => (a === Q ? 6 : 18),
        nameOf: () => undefined,
      },
      checkTrade: async () => ({ wouldReject: false, wouldRevert: false, tier: 1, minOut: '1000', twap: {}, checks: [] }),
    } as unknown as ProposeCtx['readTools'],
    signer: new DeltaSigner(io),
    deltaSeat: async () => ({ active: true }),
    readOutcome: async () => ({ status: 'executed', opId: '4' }),
    addresses: { tokens: { kUSDC: { address: Q }, kWETH: { address: W } }, pool: { fee: 3000 } },
    txUrl: (h) => `https://example.invalid/${h}`,
  };
}

const saved = process.env.KAVACH_MCP_DRY_RUN;
beforeEach(() => { delete process.env.KAVACH_MCP_DRY_RUN; });
afterEach(() => { if (saved === undefined) delete process.env.KAVACH_MCP_DRY_RUN; else process.env.KAVACH_MCP_DRY_RUN = saved; });

test('dry_run=true with keys: signs + eth_calls, never broadcasts', async () => {
  const io = spyIO();
  const r = await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50', dry_run: true }, ctxFor(io));
  assert.equal(io.calls.broadcast, 0);
  assert.equal(io.calls.ethCall, 1);
  assert.equal(r.sent, false);
  assert.equal(r.status, 'dry-run');
  assert.equal(r.tx, undefined);
});

test('dry_run=true without keys: nothing signed or sent', async () => {
  const io = spyIO({ keys: false });
  const r = await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50', dry_run: true }, ctxFor(io));
  assert.deepEqual(io.calls, { sign: 0, ethCall: 0, broadcast: 0 });
  assert.equal(r.sent, false);
});

test('a failing simulation is reported and still sends nothing', async () => {
  const io = spyIO({ ethCallFails: true });
  const r = await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50', dry_run: true }, ctxFor(io));
  assert.equal(io.calls.broadcast, 0);
  assert.equal(r.ok, false);
});

test('KAVACH_MCP_DRY_RUN=1 overrides dry_run=false and an omitted dry_run', async () => {
  process.env.KAVACH_MCP_DRY_RUN = '1';
  for (const input of [{ dry_run: false }, {}]) {
    const io = spyIO();
    const r = await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50', ...input }, ctxFor(io));
    assert.equal(io.calls.broadcast, 0, JSON.stringify(input));
    assert.equal(r.status, 'dry-run');
  }
});

test('env flag is read at call time, not cached at import', async () => {
  const io = spyIO();
  await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50' }, ctxFor(io)); // live: sends once
  assert.equal(io.calls.broadcast, 1);
  process.env.KAVACH_MCP_DRY_RUN = '1';
  await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50' }, ctxFor(io)); // now dry
  assert.equal(io.calls.broadcast, 1);
});

test('control: an explicitly live call (no dry_run, env unset) does broadcast exactly once', async () => {
  const io = spyIO();
  const r = await proposeTrade({ tokenIn: 'kUSDC', amountIn: '50', dry_run: false }, ctxFor(io));
  assert.equal(io.calls.broadcast, 1);
  assert.equal(r.sent, true);
  assert.equal(r.tx, HASH);
});

test('signer fails closed: propose() throws unless dryRun is exactly false', async () => {
  const trade = { tokenIn: Q as Hex, tokenOut: W as Hex, fee: 3000, amountIn: 1n, minOut: 1n };
  for (const mode of [{ dryRun: true }, {} as { dryRun: boolean }, { dryRun: undefined as unknown as boolean }, { dryRun: 'false' as unknown as boolean }]) {
    const io = spyIO();
    await assert.rejects(() => new DeltaSigner(io).propose(trade, mode), SendBlockedError);
    assert.deepEqual(io.calls, { sign: 0, ethCall: 0, broadcast: 0 });
  }
  process.env.KAVACH_MCP_DRY_RUN = '1';
  const io = spyIO();
  await assert.rejects(() => new DeltaSigner(io).propose(trade, { dryRun: false }), SendBlockedError);
  assert.equal(io.calls.broadcast, 0);
});

test('simulate() never reaches the sender', async () => {
  const io = spyIO();
  const trade = { tokenIn: Q as Hex, tokenOut: W as Hex, fee: 3000, amountIn: 1n, minOut: 1n };
  assert.deepEqual(await new DeltaSigner(io).simulate(trade), { ok: true });
  assert.equal(io.calls.broadcast, 0);
});

test('source guard: the SDK send method appears only inside SdkIO.broadcast', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'signer.ts'), 'utf8');
  const uses = [...src.matchAll(/\.requestAndApproveExecution\(/g)];
  assert.equal(uses.length, 1, 'requestAndApproveExecution is a SEND; only broadcast() may call it');
  const at = uses[0]!.index!;
  assert.ok(src.lastIndexOf('async broadcast(', at) > src.lastIndexOf('async ethCall(', at), 'the single call must sit inside broadcast()');
  for (const bad of ['.writeContract(', '.sendTransaction(', '.sendRawTransaction(']) {
    assert.ok(!src.includes(bad), `signer.ts must not call ${bad}`);
  }
});
