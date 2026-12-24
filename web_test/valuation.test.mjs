import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { joinMonths, monthlyMean, dropMonth, real, totalReturn } = await import('../web/valuation-math.js');
const { expandingPercentile } = await import('../web/price-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/valuation.json', import.meta.url)));
const col = (v) => ({ dates: E.dates.slice(0, v.length), values: v });
const near = (c, want, what) => want.forEach(([d, v]) => {
  const g = c.values[c.dates.indexOf(d)];
  assert.ok(Math.abs(g - v) < 1e-9 * Math.max(1, Math.abs(v)), `${what} ${d}: ${g} vs ${v}`);
});

test('formulas match values worked out separately on three months', () => {
  near(joinMonths([col(E.p), col(E.e)], (p, e) => p / e), E.pe, 'pe');
  near(real(col(E.p), col(E.cpi), E.cpi[E.cpi.length - 1]), E.realPrice, 'real price');
  near(real(totalReturn(col(E.p), col(E.d)), col(E.cpi), E.cpi[E.cpi.length - 1]), E.realTR, 'real total return');
});

test('no ratio is drawn past its last input', () => {
  const c = joinMonths([col(E.p), col(E.e)], (p, e) => p / e);
  assert.equal(E.e.length, E.p.length - 3);
  assert.equal(c.dates[c.dates.length - 1], E.dates[E.e.length - 1]);
});

test('monthlyMean averages by calendar month', () => {
  assert.deepEqual(monthlyMean({ dates: ['2026-01-02', '2026-01-05', '2026-02-02'], values: [1, 3, 7] }), { dates: ['2026-01-01', '2026-02-01'], values: [2, 7] });
});

test('prefix: percentiles and total return do not move when months are added', () => {
  const full = totalReturn(col(E.p), col(E.d)).values;
  const pf = expandingPercentile(full, 120);
  for (const n of [130, 180, 220]) {
    const part = totalReturn(col(E.p.slice(0, n)), col(E.d.slice(0, n))).values;
    assert.deepEqual(part, full.slice(0, n));
    assert.deepEqual(expandingPercentile(part, 120), pf.slice(0, n));
  }
  // rebasing to newer CPI scales every month alike, so the percentile of a real price does not move either
  const a = expandingPercentile(real(col(E.p), col(E.cpi), 100).values, 120);
  const b = expandingPercentile(real(col(E.p), col(E.cpi), 250).values, 120);
  assert.deepEqual(a, b);
});

test('dropMonth removes only the named month', () => {
  assert.deepEqual(dropMonth({ dates: ['a', 'b'], values: [1, 2] }, 'b'), { dates: ['a'], values: [1] });
});
