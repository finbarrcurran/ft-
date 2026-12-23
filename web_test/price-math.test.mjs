import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { sma, ema, rsi, weekly, crosses, ratioOf, expandingPercentile, expandingQuantiles } = await import('../web/price-math.js');
const { drawdownPct, alignNumeric } = await import('../web/chartmath.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_trend.json', import.meta.url)));
const near = (got, want, what) => got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 1e-6 * Math.max(1, Math.abs(want[i])), `${what}[${i}] ${g} vs ${want[i]}`));
const pick = (xs, at) => at.map((i) => xs[i]);

test('formulas match values worked out separately on three dates', () => {
  const v = E.values;
  near(pick(sma(v, 200), E.at), E.sma200, 'sma');
  near(pick(ema(v, 21), E.at), E.ema21, 'ema');
  near(pick(rsi(v, 14), E.at), E.rsi14, 'rsi');
  near(pick(drawdownPct(v), E.at), E.drawdown, 'drawdown');
  near(pick(ratioOf(v, sma(v, 200)), E.at), E.mayer, 'mayer');
  near(pick(expandingPercentile(v, 100), E.at), E.pctile, 'percentile');
  const [q05, q95] = expandingQuantiles(v, [0.05, 0.95], 100);
  near(pick(q05, E.at), E.q05, 'q05');
  near(pick(q95, E.at), E.q95, 'q95');
  assert.deepEqual(crosses(sma(v, 50), sma(v, 200)).map((c) => E.dates[c.i]), E.crosses);
});

test('weekly closes and weekly formulas match', () => {
  const w = weekly(E.dates, E.values, '2030-01-01');
  assert.equal(w.values.length, E.weeks);
  assert.deepEqual(pick(w.dates, E.wat), E.wdates);
  near(pick(sma(w.values, 20), E.wat), E.w_sma20, 'w sma');
  near(pick(ema(w.values, 21), E.wat), E.w_ema21, 'w ema');
  near(pick(rsi(w.values, 14), E.wat), E.w_rsi14, 'w rsi');
});

test('prefix: adding later data never changes an earlier value', () => {
  for (const f of [(x) => sma(x, 50), (x) => ema(x, 21), (x) => rsi(x, 14), drawdownPct, (x) => expandingPercentile(x, 50), (x) => expandingQuantiles(x, [0.1], 50)[0]]) {
    const full = f(E.values);
    for (const n of [10, 60, 333, 700]) assert.deepEqual(f(E.values.slice(0, n)), full.slice(0, n));
  }
});

test('too little history gives nothing, never a partial window', () => {
  assert.ok(sma([1, 2, 3], 4).every((x) => x === null));
  assert.ok(ema([1, 2, 3], 4).every((x) => x === null));
  assert.ok(rsi([1, 2, 3], 14).every((x) => x === null));
});

test('the current week is provisional until it has ended', () => {
  const d = ['2026-12-18', '2026-12-21', '2026-12-22']; // Friday, Monday, Tuesday
  assert.deepEqual(weekly(d, [1, 2, 3], '2026-12-22'), { dates: ['2026-12-18', '2026-12-22'], values: [1, 3], provisional: true });
  assert.equal(weekly(d, [1, 2, 3], '2026-12-28').provisional, false);
});

test('alignNumeric merges number axes', () => {
  assert.deepEqual(alignNumeric([{ x: [0, 1], values: [1, 2] }, { x: [1, 2], values: [5, 6] }]), { x: [0, 1, 2], ys: [[1, 2, null], [null, 5, 6]] });
});
