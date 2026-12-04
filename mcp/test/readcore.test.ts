import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSqrtRatioAtTick, getQuoteAtTick, tierOf, minOutFloor, lossBound, parseDecimal, formatUnits, MAX_TICK } from '../src/readcore.js';

test('getSqrtRatioAtTick matches 1.0001^(tick/2) * 2^96 across the whole range', () => {
  for (let t = -MAX_TICK; t <= MAX_TICK; t += 997) {
    const got = Number(getSqrtRatioAtTick(t)) / 2 ** 96;
    const want = Math.pow(1.0001, t / 2);
    assert.ok(Math.abs(got - want) / want < 1e-9, `tick ${t}: ${got} vs ${want}`);
  }
  assert.equal(getSqrtRatioAtTick(0), 1n << 96n);
  assert.equal(getSqrtRatioAtTick(-MAX_TICK), 4295128739n); // TickMath.MIN_SQRT_RATIO
  assert.equal(getSqrtRatioAtTick(MAX_TICK), 1461446703485210103287273052203988822378723970342n); // MAX_SQRT_RATIO
});

test('tier boundaries: < t1 now, t1..t2 inclusive risk, > t2 guardian', () => {
  assert.equal(tierOf(99n, 100n, 1000n), 1);
  assert.equal(tierOf(100n, 100n, 1000n), 2);
  assert.equal(tierOf(1000n, 100n, 1000n), 2);
  assert.equal(tierOf(1001n, 100n, 1000n), 3);
});

test('minOut floor is ceil(twap * (1 - sMax))', () => {
  assert.equal(minOutFloor(10_000n, 100n), 9_900n);
  assert.equal(minOutFloor(10_001n, 100n), 9_901n); // 9900.99 rounds up
});

test('lossBound: the published default is 130 kUSDC', () => {
  assert.equal(lossBound(10_000n * 10n ** 6n, 86_400n, 86_400n, 100n, 3000n), 130n * 10n ** 6n);
});

test('quote direction and decimals', () => {
  const lo = '0x0000000000000000000000000000000000000001';
  const hi = '0x0000000000000000000000000000000000000002';
  // tick 0 = price 1: same raw amount both ways
  assert.equal(getQuoteAtTick(0, 1000n, lo, hi), 1000n);
  assert.equal(getQuoteAtTick(0, 1000n, hi, lo), 1000n);
  // price 1.0001^tick of token1 per token0: selling token0 (lo) yields more, selling token1 yields less
  assert.ok(getQuoteAtTick(23027, 10n ** 18n, lo, hi) > 9n * 10n ** 18n); // e^~2.3 ≈ 10x
  assert.ok(getQuoteAtTick(23027, 10n ** 18n, hi, lo) < 10n ** 17n + 10n ** 16n);
});

test('amount parsing is strict', () => {
  assert.equal(parseDecimal('1.5', 6), 1_500_000n);
  assert.throws(() => parseDecimal('1e3', 6));
  assert.throws(() => parseDecimal('-1', 6));
  assert.throws(() => parseDecimal('1.1234567', 6));
  assert.equal(formatUnits(1_500_000n, 6), '1.5');
});
