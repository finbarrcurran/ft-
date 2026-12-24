import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { roiOver, periodReturns, byMonth, dailyMeans, yearPaths, medianPath, yearFalls } = await import('../web/price-returns-math.js');
const { expandingQuantiles } = await import('../web/price-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/price_returns.json', import.meta.url)));
const near = (got, want, what) => assert.ok(Math.abs(got - want) < 1e-9 * Math.max(1, Math.abs(want)), `${what}: ${got} vs ${want}`);

test('running return on three dates', () => {
  for (const [n, want] of [[365, E.roi365], [30, E.roi30]]) {
    const r = roiOver(E.dates, E.values, n);
    E.at.forEach((i, k) => near(r[i], want[k], `${n}d at ${E.dates[i]}`));
  }
  assert.ok(roiOver(E.dates, E.values, 1460).slice(0, 900).every((v) => v === null));
  assert.deepEqual(roiOver(['2020-01-01', '2020-06-01'], [1, 2], 30), [null, null]); // a hole is not a 30-day return
});

test('month, quarter and year returns; only the current period is partial', () => {
  for (const [kind, want] of [['month', E.months], ['quarter', E.quarters]]) {
    const rs = periodReturns(E.dates, E.values, kind, E.today);
    for (const [y, p, v] of want) near(rs.find((r) => r.year === y && r.part === p).ret, v, `${kind} ${y}/${p}`);
    assert.deepEqual(rs.filter((r) => r.partial).map((r) => r.year), [2026]);
  }
  const ys = periodReturns(E.dates, E.values, 'year', E.today);
  const falls = yearFalls(E.dates, E.values);
  for (const [y, ret, fall] of E.years) {
    near(ys.find((r) => r.year === y).ret, ret, `year ${y}`);
    near(falls.get(y), fall, `fall ${y}`);
  }
});

test('calendar-month averages leave out the unfinished month', () => {
  const m = byMonth(periodReturns(E.dates, E.values, 'month', E.today))[2];
  near(m.mean, E.march[0], 'mean');
  near(m.median, E.march[1], 'median');
  assert.equal(m.n, E.march[2]);
});

test('average daily returns; markets show no weekend', () => {
  const d = dailyMeans(E.dates, E.values);
  assert.deepEqual(d.weekday.map((x) => x.name), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  d.weekday.forEach((x, k) => { near(x.mean, E.weekday[k][0], x.name); assert.equal(x.n, E.weekday[k][1]); });
  [0, 6, 11].forEach((m, k) => { near(d.month[m].mean, E.daily_in_month[k][0], d.month[m].name); assert.equal(d.month[m].n, E.daily_in_month[k][1]); });
});

test('year paths start at 0 and the middle path is a plain median', () => {
  const p = yearPaths(E.dates, E.values);
  assert.deepEqual([...p.keys()], [2021, 2022, 2023, 2024, 2025, 2026]);
  assert.equal(p.get(2021).values[0], 0);
  const m = medianPath([2021, 2022, 2023, 2024, 2025].map((y) => p.get(y)));
  for (const [day, want] of E.median_path) near(m.values[day], want, `day ${day}`);
});

test('prefix: later data never changes a running return or its bands', () => {
  const run = (n) => { const r = roiOver(E.dates.slice(0, n), E.values.slice(0, n), 365); return [r, ...expandingQuantiles(r, [0.1, 0.5, 0.9], 365)]; };
  const full = run(E.dates.length);
  for (const n of [300, 700, 1100]) run(n).forEach((xs, k) => assert.deepEqual(xs, full[k].slice(0, n)));
});
