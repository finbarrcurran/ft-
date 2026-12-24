import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { pathFrom, at, nearbyExtreme, markets, inversions, lowAfter } = await import('../web/price-cycles-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_cycles.json', import.meta.url)));
const near = (got, want) => assert.ok(Math.abs(got - want) < 1e-9, `${got} vs ${want}`);

test('a path starts at 1.0 on the first close and matches on three later days', () => {
  const p = pathFrom(E.dates, E.values, E.start);
  assert.equal(p.start, E.path_start);
  assert.deepEqual([p.x[0], p.values[0]], [0, 1]);
  for (const [n, want] of E.after) near(at(p, n), want);
  const cut = pathFrom(E.dates, E.values, E.start, { maxDays: 365 });
  assert.deepEqual(cut.values, p.values.slice(0, cut.values.length)); // later prices never change earlier points
  assert.equal(at(cut, 730), null);
  assert.equal(pathFrom(E.dates, E.values, '2010-01-01'), null); // before the data
  assert.equal(pathFrom(E.dates, E.values, '2040-01-01'), null);
});

test('bear and bull markets', () => {
  const m = markets(E.dates, E.values);
  assert.ok(m.length >= 5);
  assert.deepEqual(m.map((x) => [x.kind, x.start, x.end]), E.markets.map((x) => x.slice(0, 3)));
  m.forEach((x, i) => near(x.change, E.markets[i][3]));
  assert.deepEqual(m.map((x) => !!x.open), m.map((_, i) => i === m.length - 1));
});

test('finished markets do not change when later data arrives', () => {
  const full = markets(E.dates, E.values);
  for (const n of [900, 1700, 2300]) {
    const part = markets(E.dates.slice(0, n), E.values.slice(0, n)).slice(0, -1);
    assert.deepEqual(part, full.slice(0, part.length));
  }
});

test('inversions: 10 in a row, and not within 365 days of the last', () => {
  assert.deepEqual(inversions(E.dates, E.curve), E.inversions);
  assert.equal(E.inversions.length, 3);
});

test('low after a start, and the nearest high and low', () => {
  const l = lowAfter(E.dates, E.values, E.start);
  assert.equal(l.days, E.low[0]);
  near(l.ratio, E.low[1]);
  assert.equal(l.full, true);
  assert.equal(nearbyExtreme(E.dates, E.values, E.start, 1), E.near_high);
  assert.equal(nearbyExtreme(E.dates, E.values, E.start, -1), E.near_low);
  assert.equal(nearbyExtreme(E.dates, E.values, '2014-03-01', 1), null); // window not covered
});
