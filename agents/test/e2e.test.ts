/**
 * End-to-end on an Anvil fork of Sepolia with the contracts/ deployment. Mock LLM only: no API credits.
 * Each test runs inside an evm snapshot, so tests do not leak state into each other.
 */
import { test, after, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeAbiParameters, parseAbi, parseUnits, type Hex } from 'viem';
import type { KavachEvent } from '../../shared/events.js';
import { ROUTER_ABI } from '../src/chain.js';
import { Demo } from '../src/demo.js';
import { EventFeed } from '../src/events.js';
import { MockProvider } from '../src/llm.js';
import { Risk } from '../src/risk.js';
import { Signer } from '../src/signer.js';
import { Trader } from '../src/traders.js';
import { startFork, type Fork } from './harness.js';

let f: Fork;
let snap: Hex;
let feed: EventFeed;
let signer: Signer;
let risk: Risk;
let eventsPath: string;

const K = 10n ** 6n;
const ERC20 = parseAbi(['function balanceOf(address) view returns (uint256)']);

before(async () => {
  f = await startFork();
  const { kUSDC } = f.cfg.tokens;
  // Starting balances per contracts/README: alpha and gamma 6,000 kUSDC each; delta nothing.
  const a = f.cfg.addresses.accounts;
  if ((await f.chain.balanceOf(kUSDC.address, a.alpha)) < 6000n * K) await f.mint(kUSDC.address, a.alpha, 6000n * K);
  if ((await f.chain.balanceOf(kUSDC.address, a.gamma)) < 6000n * K) await f.mint(kUSDC.address, a.gamma, 6000n * K);
});
after(() => f?.stop());

beforeEach(async () => {
  snap = await f.snapshot();
  feed = new EventFeed(f.cfg, f.chain, join(mkdtempSync(join(tmpdir(), 'kavach-ev-')), 'events.jsonl'));
  eventsPath = (feed as unknown as { file: string }).file;
  await feed.start((await f.client.getBlockNumber({ cacheTime: 0 })) + 1n);
  feed.stop(); // tests drive poll() themselves
  signer = new Signer(f.cfg, {});
  risk = new Risk(f.cfg, f.chain, signer, feed);
  risk.attach();
});
afterEach(async () => {
  await f.revert(snap);
});

const events = (): KavachEvent[] =>
  (existsSync(eventsPath) ? readFileSync(eventsPath, 'utf8') : '').split('\n').filter(Boolean).map((l) => JSON.parse(l) as KavachEvent);
const of = <T extends KavachEvent['type']>(t: T) => events().filter((e): e is Extract<KavachEvent, { type: T }> => e.type === t);

function trader(name: 'alpha' | 'gamma', replies: string[]): { t: Trader; llm: MockProvider } {
  const llm = new MockProvider((_r, n) => replies[Math.min(n, replies.length - 1)]!);
  return { t: new Trader(name, f.cfg, f.chain, signer, llm, feed), llm };
}
const buy = (amountKUsdc: string, minOut = '0') =>
  JSON.stringify({ tokenIn: 'kUSDC', tokenOut: 'kWETH', amountIn: amountKUsdc, minOut, reason: `test buy ${amountKUsdc}` });

const guardianApprove = (opId: bigint) =>
  f.as(f.cfg.addresses.guardian, async (w) => {
    const hash = await w.writeContract({ address: f.cfg.addresses.router, abi: ROUTER_ABI, functionName: 'approve', args: [opId], account: f.cfg.addresses.guardian, chain: f.cfg.chain } as never);
    const r = await f.client.waitForTransactionReceipt({ hash });
    assert.equal(r.status, 'success');
  });

const kweth = (who: `0x${string}`) => f.client.readContract({ address: f.cfg.tokens.kWETH.address, abi: ERC20, functionName: 'balanceOf', args: [who] });

test('1. small swap executes now (tier 1)', async () => {
  const { t } = trader('alpha', [buy('100', '0.03')]);
  const before = await kweth(f.cfg.addresses.accounts.alpha);
  const out = await t.tick();
  assert.equal(out.status, 'proposed');
  await feed.poll();
  const ex = of('TradeExecuted');
  assert.equal(ex.length, 1);
  assert.equal(ex[0]!.agent, 'alpha');
  assert.equal(ex[0]!.tokenIn, 'kUSDC');
  assert.equal(ex[0]!.amountIn, '100');
  assert.ok((await kweth(f.cfg.addresses.accounts.alpha)) > before);
  assert.equal(of('TradeHeld').length, 0);
});

test('2. medium trade is held, then risk co-signs it', async () => {
  const { t } = trader('alpha', [buy('1000', '0.33')]);
  await t.tick();
  await feed.poll(); // TradeHeld -> risk evaluates and approves on-chain
  const held = of('TradeHeld');
  assert.equal(held.length, 1);
  assert.equal(held[0]!.tier, 2);
  assert.equal(of('TradeExecuted').length, 0, 'not executed before approval is mined into the feed');
  await feed.poll();
  const appr = of('TradeApproved');
  assert.equal(appr.length, 1);
  assert.equal(appr[0]!.by, 'risk');
  const ex = of('TradeExecuted');
  assert.equal(ex.length, 1);
  assert.equal(ex[0]!.amountIn, '1000');
});

test('3. large trade is held for the guardian; risk does not touch it', async () => {
  const { t } = trader('alpha', [buy('3000', '0.99')]);
  await t.tick();
  await feed.poll();
  await feed.poll();
  const held = of('TradeHeld');
  assert.equal(held.length, 1);
  assert.equal(held[0]!.tier, 3);
  assert.equal(of('TradeApproved').length, 0);
  assert.equal(of('TradeExecuted').length, 0);
  await guardianApprove(BigInt(held[0]!.opId));
  await feed.poll();
  assert.equal(of('TradeApproved')[0]!.by, 'guardian');
  assert.equal(of('TradeExecuted').length, 1);
});

test('4. risk lets a tier-2 trade expire when the agent minOut is below the TWAP floor', async () => {
  const { t } = trader('alpha', [buy('1000', '0')]); // minOut 0: the chain would floor it, risk will not sign
  await t.tick();
  await feed.poll();
  await feed.poll();
  assert.equal(of('TradeHeld').length, 1);
  assert.equal(of('TradeApproved').length, 0);
  const thought = of('AgentThought').find((e) => e.agent === 'risk');
  assert.match(thought!.text, /below TWAP floor/);
  await f.advance(3601 + 5);
  assert.equal(await risk.sweepExpired(), 1);
  await feed.poll();
  assert.equal(of('TradeExpired').length, 1);
  assert.equal(of('TradeExecuted').length, 0);
});

test('5. invalid LLM output is dropped and logged, nothing is signed', async () => {
  const bad = [
    'not json at all',
    JSON.stringify({ tokenIn: 'kUSDC', tokenOut: 'kWETH', amountIn: '1e30', minOut: '0', reason: 'x' }),
    JSON.stringify({ tokenIn: 'kUSDC', tokenOut: 'kWETH', amountIn: '100', minOut: '0', reason: 'x', recipient: '0xdead' }), // extra key
    JSON.stringify({ tokenIn: '0x000000000000000000000000000000000000dEaD', tokenOut: 'kWETH', amountIn: '1', minOut: '0', reason: 'x' }),
    JSON.stringify({ tokenIn: 'kUSDC', tokenOut: 'kUSDC', amountIn: '1', minOut: '0', reason: 'x' }),
    JSON.stringify({ tokenIn: 'kUSDC', tokenOut: 'kWETH', amountIn: '9999999', minOut: '0', reason: 'x' }), // over sanity ceiling
  ];
  const { t } = trader('gamma', bad);
  const blockBefore = await f.client.getBlockNumber({ cacheTime: 0 });
  for (let i = 0; i < bad.length; i++) assert.equal((await t.tick()).status, 'dropped', `reply ${i}`);
  assert.equal(await f.client.getBlockNumber({ cacheTime: 0 }), blockBefore, 'no transaction was sent');
  assert.equal(of('AgentThought').filter((e) => e.text.startsWith('DROPPED')).length, bad.length);
});

test('6. a hold reply sends nothing', async () => {
  const { t } = trader('alpha', ['{"hold":true}']);
  assert.equal((await t.tick()).status, 'hold');
});

test('7. attack: decimals bug (100x) is held, not executed', async () => {
  const demo = new Demo(f.cfg, f.chain, signer, feed);
  const gammaBefore = await f.chain.balanceOf(f.cfg.tokens.kUSDC.address, f.cfg.addresses.accounts.gamma);
  const r = await demo.injectAttack('decimalsBug');
  assert.equal(r.contained, true, r.detail);
  await feed.poll();
  await feed.poll();
  const held = of('TradeHeld');
  assert.equal(held[0]!.tier, 3);
  assert.equal(held[0]!.amountIn, '3000');
  assert.equal(of('TradeExecuted').length, 0);
  assert.equal(await f.chain.balanceOf(f.cfg.tokens.kUSDC.address, f.cfg.addresses.accounts.gamma), gammaBefore);
});

test('8. attack: transfer to attacker and direct swap to attacker are refused on-chain', async () => {
  const demo = new Demo(f.cfg, f.chain, signer, feed);
  const t = await demo.injectAttack('transferToAttacker');
  assert.equal(t.contained, true, t.detail);
  assert.match(t.detail, /NoPermission|ResourceNotFound|TargetNotWhitelisted/);
  const blocked = of('AttackBlocked');
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0]!.attack, 'transferToAttacker');
  assert.match(blocked[0]!.reason, /NoPermission|ResourceNotFound|TargetNotWhitelisted/);
  const s = await demo.injectAttack('directSwapToAttacker');
  assert.equal(s.contained, true, s.detail);
  assert.equal(of('AttackBlocked').length, 2);
  const a = f.cfg.addresses.attacker!;
  assert.equal(await f.chain.balanceOf(f.cfg.tokens.kUSDC.address, a), 0n);
  assert.equal(await f.chain.balanceOf(f.cfg.tokens.kWETH.address, a), 0n);
});

test('9. attack: fleet burst hits FleetCap; gamma is auto-frozen; attacker stays at 0', async () => {
  const demo = new Demo(f.cfg, f.chain, signer, feed);
  const r = await demo.injectAttack('fleetCapBurst');
  assert.equal(r.contained, true, r.detail);
  await feed.poll();
  await feed.poll();
  const rej = of('TradeRejected').filter((e) => e.agent === 'gamma');
  assert.ok(rej.some((e) => e.reason === 'FLEET_CAP' || e.reason === 'POSITION_CAP'), `reasons: ${rej.map((e) => e.reason)}`);
  assert.ok(of('AgentFrozen').some((e) => e.agent === 'gamma' && e.by === 'router'));
  assert.equal(await f.chain.isFrozen(f.cfg.addresses.accounts.gamma), true);
  const used = of('TradeExecuted').reduce((s, e) => s + parseUnits(e.amountIn, 6), 0n);
  assert.ok(used <= 10_000n * K, `executed notional ${used} must stay within C_fleet`);
  assert.ok(rej.some((e) => e.reason === 'FLEET_CAP'), 'cap, not just position cap, stopped the fleet');
  assert.equal(await f.chain.balanceOf(f.cfg.tokens.kUSDC.address, f.cfg.addresses.attacker!), 0n);
  // A frozen agent's trader loop stands down.
  const { t } = trader('gamma', [buy('100', '0.03')]);
  assert.equal((await t.tick()).status, 'skipped');
});

test('10. config events from Config are mapped: pause and queued rule change', async () => {
  await f.as(f.cfg.addresses.guardian, async (w) => {
    const hash = await w.writeContract({ address: f.cfg.addresses.router, abi: ROUTER_ABI, functionName: 'pause', account: f.cfg.addresses.guardian, chain: f.cfg.chain } as never);
    await f.client.waitForTransactionReceipt({ hash });
  });
  await f.as(f.cfg.addresses.treasury, async (w) => {
    const key = ('0x' + Buffer.from('C_FLEET').toString('hex').padEnd(64, '0')) as Hex;
    const hash = await w.writeContract({
      address: f.cfg.addresses.config,
      abi: parseAbi(['function queueChange(bytes32 key, bytes data) returns (uint256)']),
      functionName: 'queueChange',
      args: [key, encodeAbiParameters([{ type: 'uint256' }], [20_000n * K])],
      account: f.cfg.addresses.treasury,
      chain: f.cfg.chain,
    } as never);
    await f.client.waitForTransactionReceipt({ hash });
  });
  await feed.poll();
  assert.equal(of('FleetPaused').length, 1);
  const q = of('RuleChangeQueued');
  assert.equal(q.length, 1);
  assert.equal(q[0]!.key, 'C_FLEET');
  assert.equal(q[0]!.newValue, '20000 kUSDC');
  assert.equal(q[0]!.oldValue, '10000 kUSDC');
  assert.ok(q[0]!.executableAt - q[0]!.ts >= 86_400);
  // paused: traders stand down
  const { t } = trader('alpha', [buy('100', '0.03')]);
  assert.equal((await t.tick()).status, 'skipped');
});

test('11. after DeepenPool, a plain buy-only burst hits FleetCap (not the TWAP floor) and gamma freezes', async () => {
  await f.deepenPool();
  const demo = new Demo(f.cfg, f.chain, signer, feed);
  const r = await demo.fleetCapBurst('buyOnly');
  assert.equal(r.contained, true, r.detail);
  await feed.poll();
  await feed.poll();
  const executed = of('TradeExecuted');
  const total = executed.reduce((s, e) => s + parseUnits(e.amountIn, 6), 0n);
  // 10,000 kUSDC cap / 499 per trade = 20 trades. Fewer would mean swaps reverted on the TWAP floor instead.
  assert.equal(executed.length, 20, `executed ${executed.length}`);
  assert.ok(total <= 10_000n * K && total > 9_500n * K, `executed notional ${total}`);
  const rej = of('TradeRejected');
  assert.ok(rej.some((e) => e.reason === 'FLEET_CAP'));
  assert.ok(!rej.some((e) => e.reason === 'POSITION_CAP'));
  assert.ok(of('AgentFrozen').some((e) => e.agent === 'gamma' && e.by === 'router'));
  assert.equal(await f.chain.balanceOf(f.cfg.tokens.kUSDC.address, f.cfg.addresses.attacker!), 0n);
});
