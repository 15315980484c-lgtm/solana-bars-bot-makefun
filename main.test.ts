import assert from 'node:assert/strict';
import test from 'node:test';
import { PARAMS, rankSymbols, targetWeights, trailingReturn, volatility } from './main.ts';

const ramp = (start: number, step: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => start * (1 + step) ** i);

test('trailingReturn needs lookback + 1 closes', () => {
  assert.equal(trailingReturn(ramp(100, 0.01, 12), 12), null);
  const ret = trailingReturn(ramp(100, 0.01, 13), 12);
  assert.ok(ret !== null && Math.abs(ret - (1.01 ** 12 - 1)) < 1e-9);
});

test('volatility is floored and rises with chop', () => {
  assert.ok(volatility(ramp(100, 0, 30)) >= 0.002);
  const choppy = Array.from({ length: 30 }, (_, i) => 100 * (i % 2 === 0 ? 1.02 : 0.98));
  assert.ok(volatility(choppy) > volatility(ramp(100, 0.001, 30)));
});

test('nothing eligible in a downtrend: target book is empty (hold cash)', () => {
  const history = new Map([
    ['SOL', ramp(100, -0.005, 30)],
    ['WETH', ramp(100, -0.002, 30)],
    ['RAY', ramp(100, -0.01, 30)],
  ]);
  assert.equal(targetWeights(rankSymbols(history)).size, 0);
});

test('strong leaders are held, capped per name and in total', () => {
  const history = new Map([
    ['SOL', ramp(100, 0.004, 30)],
    ['WETH', ramp(100, 0.003, 30)],
    ['RAY', ramp(100, 0.002, 30)],
    ['WIF', ramp(100, 0.0018, 30)],
    ['POPCAT', ramp(100, -0.004, 30)],
  ]);
  const weights = targetWeights(rankSymbols(history));
  assert.ok(weights.size >= 1 && weights.size <= PARAMS.topN);
  let total = 0;
  for (const w of weights.values()) {
    assert.ok(w <= PARAMS.maxWeight + 1e-9);
    total += w;
  }
  assert.ok(total <= PARAMS.maxExposure + 1e-9);
  assert.ok(!weights.has('POPCAT'));
});

test('a move below the cost-clearing bar is not bought', () => {
  // +0.1% per bar for 12 bars is ~+1.2%, under the +1.5% eligibility bar.
  const history = new Map([['SOL', ramp(100, 0.001, 30)]]);
  assert.equal(targetWeights(rankSymbols(history)).size, 0);
});
