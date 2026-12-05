import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Address } from 'viem';
import type { Chain } from '../src/chain.js';
import { loadConfig } from '../src/config.js';
import type { EventFeed } from '../src/events.js';
import { MockProvider } from '../src/llm.js';
import type { Signer } from '../src/signer.js';
import { serializeSignal, SignalReader, type Signal } from '../src/signal.js';
import { Trader } from '../src/traders.js';

const cfg = loadConfig({ KAVACH_NETWORK: 'sepolia', SEPOLIA_RPC: 'http://127.0.0.1:1' });
const { kUSDC, kWETH } = cfg.tokens;
const U = 10n ** 6n;
const NOW = 1_800_000_000;

interface W { headroom: bigint; paused: boolean; frozen: boolean }
function setup(world: Partial<W>, signalText: string | null, reply = '{"tokenIn":"kUSDC","tokenOut":"kWETH","amountIn":"100","minOut":"0.01","reason":"test"}') {
  const w: W = { headroom: 10_000n * U, paused: false, frozen: false, ...world };
  const sent: { amountIn: bigint; minOut: bigint }[] = [];
  const thoughts: string[] = [];
  const chain = {
    rules: async () => ({ t1: 500n * U, t2: 2_000n * U, sMaxBps: 100n, twapWindow: 1800, holdPeriod: 0n, cFleet: 0n, paused: w.paused }),
    isFrozen: async () => w.frozen,
    isTrader: async () => true,
    twapTick: async () => 0,
    spotTick: async () => 0,
    // price 1:1 in raw units keeps the arithmetic obvious: 1 raw tokenIn -> 1 raw tokenOut
    quoteAtTick: (_t: number, amountIn: bigint) => amountIn,
    notionalKUsdc: async (token: Address, amount: bigint) => (token === kUSDC.address ? amount : amount),
    balanceOf: async (token: Address) => (token === kUSDC.address ? 10n ** 30n : 0n),
    allowance: async () => 2n ** 255n,
    fleetHeadroom: async () => w.headroom,
    poolFor: async () => cfg.addresses.pool,
    positionCap: async () => 10n ** 30n,
  } as unknown as Chain;
  const signer = { propose: async (_n: string, t: { amountIn: bigint; minOut: bigint }) => (sent.push(t), '0xabc') } as unknown as Signer;
  const feed = { thought: (_a: string, t: string) => thoughts.push(t) } as unknown as EventFeed;
  const signals = new SignalReader({ readText: async () => signalText }, () => NOW, 30, 10n);
  const trader = new Trader('alpha', cfg, chain, signer, new MockProvider(() => reply), feed, { signals });
  // readState() hits real contracts; the decision path under test does not need it
  (trader as unknown as { readState: () => Promise<unknown> }).readState = async () => ({});
  return { trader, sent, thoughts };
}
const sig = (o: Partial<Signal>): string => serializeSignal({ bias: 'buy', volatility: 'low', maxSize: '1000', twapDevBps: 0, ts: NOW - 30, ...o });

test('preflight: FLEET_CAP would reject -> nothing sent, AgentThought "skipped: fleet budget exhausted"', async () => {
  const { trader, sent, thoughts } = setup({ headroom: 50n * U }, sig({}));
  const out = await trader.tick();
  assert.deepEqual(out, { status: 'skipped', why: 'fleet budget exhausted' });
  assert.equal(sent.length, 0);
  assert.ok(thoughts.includes('skipped: fleet budget exhausted'), thoughts.join(' | '));
});

test('preflight: POSITION_CAP would reject -> nothing sent', async () => {
  const { trader, sent, thoughts } = setup({}, sig({}));
  (trader as unknown as { chain: Chain }).chain.positionCap = async () => 1n;
  assert.equal((await trader.tick()).status, 'skipped');
  assert.equal(sent.length, 0);
  assert.ok(thoughts.some((t) => t === 'skipped: position cap reached'));
});

test('a passing trade is proposed unchanged when the signal allows it (and the thought says it was used)', async () => {
  const { trader, sent, thoughts } = setup({}, sig({ maxSize: '1000' }));
  assert.equal((await trader.tick()).status, 'proposed');
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0]!.amountIn, sent[0]!.minOut], [100n * U, 10n ** 16n]);
  assert.ok(thoughts.some((t) => /analyst signal ok: used/.test(t)));
});

test('signal maxSize sizes the trade DOWN (minOut scaled in proportion), never up', async () => {
  const { trader, sent, thoughts } = setup({}, sig({ maxSize: '40' }));
  await trader.tick();
  assert.equal(sent[0]!.amountIn, 40n * U);
  assert.equal(sent[0]!.minOut, (10n ** 16n * 40n) / 100n);
  assert.ok(thoughts.some((t) => /sized down/.test(t)));
});

test('stale signal -> ignored, neutral / minimum size (10 kUSDC), and the thought says ignored', async () => {
  const { trader, sent, thoughts } = setup({}, sig({ ts: NOW - 16 * 60, maxSize: '1000' }));
  await trader.tick();
  assert.equal(sent[0]!.amountIn, 10n * U);
  assert.ok(thoughts.some((t) => /analyst signal stale.*ignored/.test(t)));
});

test('malformed and missing signals -> minimum size', async () => {
  for (const text of ['{"bias":"buy"}', 'garbage', null]) {
    const { trader, sent, thoughts } = setup({}, text);
    await trader.tick();
    assert.equal(sent[0]!.amountIn, 10n * U, String(text));
    assert.ok(thoughts.some((t) => /ignored/.test(t)), String(text));
  }
});

test('valid high-volatility signal -> trade skipped, nothing sent', async () => {
  const { trader, sent, thoughts } = setup({}, sig({ volatility: 'high' }));
  assert.equal((await trader.tick()).status, 'skipped');
  assert.equal(sent.length, 0);
  assert.ok(thoughts.some((t) => /high volatility.*skip/.test(t)));
});
