import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { logRegression, gapBands, corridor } = await import('../web/price-regression-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_regression.json', import.meta.url)));
const near = (xs, want, what) => E.at.forEach((i, k) => assert.ok(Math.abs(xs[i] - want[k]) < 1e-7 * Math.abs(want[k]), `${what}[${i}] ${xs[i]} vs ${want[k]}`));

test('fits, bands and corridor match a refit from scratch on three dates', () => {
  const r = logRegression(E.dates, E.values, E.origin);
  near(r.line, E.line, 'line');
  near(r.cool, E.cool, 'fair value');
  const [b05, b75] = gapBands(r.line, r.gap, [0.05, 0.75]);
  near(b05, E.band05, 'band 5');
  near(b75, E.band75, 'band 75');
  const c = corridor(E.values);
  near(c.ratio, E.ratio140, 'ratio');
  near(c.low, E.low, 'lower');
  near(c.high, E.high, 'upper');
  near(c.position, E.position, 'position');
});

test('first values: 365 days for the line, 365 more for the bands, 140 + 364 for the corridor', () => {
  const r = logRegression(E.dates, E.values, E.origin);
  const first = (xs) => xs.findIndex((x) => x !== null);
  assert.equal(first(r.line), 364);
  assert.equal(first(gapBands(r.line, r.gap, [0.5])[0]), 728);
  assert.equal(first(corridor(E.values).position), 139 + 364);
});

test('prefix: later data never changes an earlier value', () => {
  const all = (n) => {
    const r = logRegression(E.dates.slice(0, n), E.values.slice(0, n), E.origin);
    const c = corridor(E.values.slice(0, n));
    return [r.line, r.cool, ...gapBands(r.line, r.gap, [0.05, 0.95]), c.low, c.high, c.position];
  };
  const full = all(1000);
  for (const n of [370, 740, 950]) all(n).forEach((xs, k) => assert.deepEqual(xs, full[k].slice(0, n)));
});
