import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Address } from 'viem';
import { evaluatePreflight, type PreflightInputs } from '../src/preflight.js';

const USDC = '0x93D8b86374EbBC351ae6f0D0f2857d98BED63f58' as Address;
const WETH = '0xaa567816bDe65b9D14f3c8A8721721F4a29d280A' as Address;
const U = 10n ** 6n;
const base: PreflightInputs = {
  paused: false, isTrader: true, frozen: false, tokenIn: USDC, tokenOut: WETH, amountIn: 100n * U, pairAllowed: true,
  twapOut: 5n * 10n ** 16n, kUsdc: USDC, headroom: 10_000n * U, positionCapOut: 10n ** 21n, balanceOut: 0n,
  balanceIn: 1_000n * U, allowanceIn: 2n ** 255n,
};
const run = (o: Partial<PreflightInputs>) => evaluatePreflight({ ...base, ...o });

test('a healthy trade passes and reports its kUSDC notional', () => {
  const r = run({});
  assert.equal(r.ok, true);
  assert.equal(r.notionalKUsdc, 100n * U);
});

test('FLEET_CAP is environmental (headroom exhausted)', () => {
  const r = run({ headroom: 99n * U });
  assert.deepEqual([r.ok, r.reason, r.environmental], [false, 'FLEET_CAP', true]);
  assert.equal(run({ headroom: 100n * U }).ok, true); // exactly the headroom is allowed (notional <= headroom)
  assert.equal(run({ headroom: 0n }).reason, 'FLEET_CAP');
});

test('FLEET_CAP uses the TWAP value when tokenIn is kWETH', () => {
  const r = run({ tokenIn: WETH, tokenOut: USDC, amountIn: 10n ** 18n, twapOut: 2_000n * U, headroom: 1_999n * U, positionCapOut: 10n ** 12n, balanceIn: 10n ** 18n });
  assert.equal(r.reason, 'FLEET_CAP');
  assert.equal(r.notionalKUsdc, 2_000n * U);
});

test('POSITION_CAP is environmental (post-trade balance would exceed the cap)', () => {
  const r = run({ positionCapOut: 10n ** 17n, balanceOut: 6n * 10n ** 16n });
  assert.deepEqual([r.ok, r.reason, r.environmental], [false, 'POSITION_CAP', true]);
});

test('first failing check wins, in the router order', () => {
  assert.equal(run({ paused: true, frozen: true, headroom: 0n }).reason, 'PAUSED');
  assert.equal(run({ isTrader: false, frozen: true }).reason, 'NOT_TRADER');
  assert.equal(run({ frozen: true, headroom: 0n }).reason, 'FROZEN');
  assert.equal(run({ amountIn: 0n, pairAllowed: false }).reason, 'ZERO_AMOUNT');
  assert.equal(run({ pairAllowed: false, headroom: 0n }).reason, 'PAIR_NOT_ALLOWED');
  assert.equal(run({ tokenOut: USDC }).reason, 'SAME_TOKEN');
  assert.equal(run({ twapOut: undefined }).reason, 'TWAP_UNAVAILABLE');
});

test('non-environmental failures are flagged as such; advisory balance/allowance also block', () => {
  for (const o of [{ paused: true }, { frozen: true }, { pairAllowed: false }, { balanceIn: 1n }, { allowanceIn: 1n }]) {
    const r = run(o);
    assert.equal(r.ok, false);
    assert.equal(r.environmental, false);
  }
  assert.equal(run({ balanceIn: 1n }).reason, 'INSUFFICIENT_BALANCE');
  assert.equal(run({ allowanceIn: 1n }).reason, 'NO_ALLOWANCE');
});
