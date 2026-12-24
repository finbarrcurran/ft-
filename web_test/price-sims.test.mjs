import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { schedule, dca, exit, levels, versus } = await import('../web/price-sims-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_sims.json', import.meta.url)));
const close = (got, want, what) => assert.ok(Math.abs(got - want) < 1e-9 * Math.max(1, Math.abs(want)), `${what}: ${got} vs ${want}`);
const last = (xs) => xs[xs.length - 1];
const span = { from: '2022-01-29', to: '2024-07-14' };

test('regular buying matches a separate calculation, monthly and weekly', () => {
  for (const [every, amount] of [['month', 100], ['week', 25]]) {
    const r = dca(E.dates, E.values, { ...span, every, amount });
    const w = E[every];
    assert.equal(r.buys, w.buys);
    assert.equal(r.dates[0], w.first);
    close(r.units, w.units, 'units');
    close(last(r.value), w.value, 'value');
    close(r.value[Math.floor(r.value.length / 2)], w.mid, 'value half way');
    close(last(r.lump), w.lump, 'lump');
    close(r.worst, w.worst, 'fall');
    close(r.lumpWorst, w.lumpWorst, 'lump fall');
    close(last(r.cost), r.total, 'paid');
  }
  assert.deepEqual(schedule('2024-01-31', '2024-04-30', 'month'), ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30']);
  assert.equal(dca(E.dates, E.values, { from: '2030-01-01', to: '2031-01-01', every: 'week', amount: 1 }), null);
  assert.equal(dca(E.dates, E.values, { ...span, every: 'week', amount: 0 }), null);
});

test('selling in steps matches a separate calculation', () => {
  for (const [w, o] of [[E.once, { every: 'once', amount: 1000, at: E.prices, multiple: false, pct: 40 }], [E.steps, { every: 'month', buyTo: '2022-09-01', amount: 100, at: [1.02, 1.1, 9], multiple: true, pct: 25 }]]) {
    const r = exit(E.dates, E.values, { ...span, ...o });
    for (const k of ['average', 'cash', 'left']) close(r[k], w[k], k);
    close(last(r.plan), w.plan, 'plan');
    close(last(r.hold), w.hold, 'hold');
    assert.deepEqual(r.targets.map((t) => t.date), w.hits);
  }
  assert.ok(E.once.hits[0] && !E.once.hits[2]); // the test data has a level reached and one never reached
  assert.deepEqual(levels(' 3, 1.5;x 2 2 -1'), [1.5, 2, 3]);
});

test('asset against benchmark', () => {
  const c = { dates: E.dates, a: E.values, b: E.values.map((v) => v * 2) };
  const r = versus(c, span.from, span.to);
  close(r.a.total, E.total, 'total');
  close(r.a.yearly, E.yearly, 'yearly');
  close(r.b.total, E.total, 'scale does not matter');
  assert.equal(versus(c, '2022-02-01', '2022-06-01').a.yearly, null);
  assert.equal(versus(c, '2030-01-01', '2031-01-01'), null);
});

test('prefix: a shorter end date gives the same path up to it', () => {
  const o = { ...span, every: 'month', amount: 100 };
  const long = dca(E.dates, E.values, o);
  const short = dca(E.dates, E.values, { ...o, to: '2023-06-30' });
  assert.deepEqual(short.value, long.value.slice(0, short.value.length));
});
