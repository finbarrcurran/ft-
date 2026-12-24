import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { macd, bollinger, volatility, commonCloses, logReturns, rollingCorrelation, correlation } = await import('../web/price-momentum-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_momentum.json', import.meta.url)));
const near = (xs, want, what) => E.at.forEach((i, k) => assert.ok(Math.abs(xs[i] - want[k]) < 1e-6 * Math.max(1, Math.abs(want[k])), `${what}[${i}] ${xs[i]} vs ${want[k]}`));

test('formulas match values worked out separately on three dates', () => {
  near(macd(E.a).macd, E.macd, 'macd');
  near(macd(E.a).signal, E.signal, 'signal');
  near(bollinger(E.a).high, E.high, 'upper');
  near(bollinger(E.a).low, E.low, 'lower');
  near(volatility(E.a, 90, 365), E.vol90, 'volatility');
  near(rollingCorrelation(logReturns(E.a), logReturns(E.b), 90), E.corr90, 'correlation');
});

test('prefix: later data never changes an earlier value', () => {
  const fs = [(x) => macd(x).signal, (x) => bollinger(x).high, (x) => volatility(x, 30, 365), (x) => rollingCorrelation(logReturns(x), logReturns(E.b.slice(0, x.length)), 90)];
  for (const f of fs) {
    const full = f(E.a);
    for (const n of [20, 95, 310]) assert.deepEqual(f(E.a.slice(0, n)), full.slice(0, n));
  }
});

test('an asset correlated with itself is 1.00', () => {
  const r = logReturns(E.a);
  assert.equal(correlation(r, r, 90).toFixed(2), '1.00');
});

test('only shared dates are used: no weekend values are made up', () => {
  const c = commonCloses({ dates: ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'], values: [1, 2, 3, 4] }, { dates: ['2026-12-18', '2026-12-21'], values: [10, 11] });
  assert.deepEqual(c, { dates: ['2026-12-18', '2026-12-21'], a: [1, 4], b: [10, 11] });
  assert.equal(correlation(logReturns(c.a), logReturns(c.b), 90), null);
});
