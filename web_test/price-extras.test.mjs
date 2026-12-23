import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { piCycle, runningWeekly, strength, daysSince, cheapest, benford } = await import('../web/price-extras-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_extras.json', import.meta.url)));
const close = (got, want, what) => assert.ok(Math.abs(got - want) < 1e-9 * Math.max(1, Math.abs(want)), `${what}: ${got} vs ${want}`);
const near = (xs, want, what) => E.at.forEach((i, k) => close(xs[i], want[k], `${what}[${i}]`));

test('Pi Cycle lines, running weekly average, strength and days since a move on three dates', () => {
  const p = piCycle(E.values);
  for (const k of ['fast', 'slow', 'ema150', 'low']) near(p[k], E[k], k);
  near(runningWeekly(E.dates, E.values, 50), E.week50, '50 weeks');
  near(strength(E.dates, E.values), E.strength, 'strength');
  near(daysSince(E.dates, E.values, 3, -1), E.fall3, 'fall');
  near(daysSince(E.dates, E.values, 4, 1), E.gain4, 'gain');
});

test('cheapest day by weekday and day of the month, whole periods only', () => {
  for (const [kind, from, want] of [['week', null, E.week_all], ['week', E.from, E.week_from], ['month', E.from, E.month_from]]) {
    const c = cheapest(E.dates, E.values, kind, from, E.today);
    assert.equal(c.periods, want.periods);
    c.slots.forEach((s, k) => {
      const w = want.slots[k];
      assert.equal(s.n, w ? w[1] : 0);
      if (w) close(s.mean, w[0], `${kind} ${k}`);
    });
  }
});

test('first digits', () => {
  const b = benford(E.values);
  b.actual.forEach((x, i) => close(x, E.digits[i], `digit ${i + 1}`));
  close(b.law.reduce((s, x) => s + x, 0), 100, 'law adds up');
  assert.deepEqual(benford([0.0042, 900, 1]).actual.map((x) => Math.round(x)), [33, 0, 0, 33, 0, 0, 0, 0, 33]);
});

test('prefix: later data never changes an earlier value', () => {
  const run = (n) => {
    const [d, v] = [E.dates.slice(0, n), E.values.slice(0, n)];
    return [...Object.values(piCycle(v)), runningWeekly(d, v, 20), strength(d, v), daysSince(d, v, 3, -1)];
  };
  const full = run(E.dates.length);
  for (const n of [130, 480, 777]) run(n).forEach((xs, k) => assert.deepEqual(xs, full[k].slice(0, n)));
});
