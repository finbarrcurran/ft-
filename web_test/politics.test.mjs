import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { scorecard, forward, years, terms, changes, after, recessions, holders, monthly, sleeves, macro, SPLITS } = await import('../web/politics-math.js');
const { PRESIDENTS, CONGRESS, electionDay, inauguration } = await import('../web/politics-data.js');
const E = JSON.parse(readFileSync(new URL('./expected/politics.json', import.meta.url)));
const ms = E.ms.map(([m, v]) => ({ m, v }));
const cash = new Map(E.cash);
const same = (got, want) => { for (const k of Object.keys(want)) typeof want[k] === 'number' ? assert.ok(Math.abs(got[k] - want[k]) < 1e-7 * Math.max(1, Math.abs(want[k])), `${k}: ${got[k]} vs ${want[k]}`) : assert.equal(got[k], want[k], k); };

test('scorecards and forward returns match a separate calculation with its own list of who held office', () => {
  for (const s of ['party', 'control']) E[s].forEach((w, i) => same(scorecard(ms, s, cash)[i], w));
  E.fwd.forEach((w, i) => same(forward(ms, 'control', 12)[i], w));
  const c = scorecard(ms, 'congress', cash);
  assert.equal(c.slice(0, 4).reduce((a, x) => a + x.months, 0), c[4].months); // every month is in one group
});

test('years, terms, changes and recessions', () => {
  const ys = years(ms, 'party', cash);
  E.years.filter((w) => w.year <= 2025).forEach((w) => same(ys.find((y) => y.year === w.year), w));
  const ts = terms(ms, cash);
  for (const w of E.terms) { const t = ts.find((x) => x.year === w.year); same({ year: t.year, first: t.path[12], full: t.path[48], before: t.around[0] }, w); }
  assert.deepEqual(changes('house').map((c) => c.date.slice(0, 4)), ['1931', '1947', '1949', '1953', '1955', '1995', '2007', '2011', '2019', '2023', '2027']);
  assert.ok(Math.abs(after(ms, '1995-01-03', 12) - E.after) < 1e-9);
  recessions(E.flag.map(([m, v]) => ({ m, v })), ms).forEach((r, i) => same(r, E.recs[i]));
});

test('the table of who held office', () => {
  for (const t of [PRESIDENTS, CONGRESS]) t.forEach((x, i) => assert.ok(!i || t[i - 1][0] < x[0]));
  CONGRESS.forEach((x, i) => assert.ok(!i || CONGRESS[i - 1][1] !== x[1] || CONGRESS[i - 1][2] !== x[2])); // a line only when something changed
  assert.deepEqual(holders('2001-01-19'), { president: 'D', name: 'Clinton', house: 'R', senate: 'D' });
  assert.deepEqual(holders('2027-01-03'), { president: 'R', name: 'Trump', house: 'D', senate: 'D' });
  assert.equal(holders('2029-01-03'), null); // past the last known day: no guess
  for (const p of PRESIDENTS.filter((x) => !x[3])) assert.equal(inauguration(Number(p[0].slice(0, 4))), p[0]);
  assert.deepEqual([1932, 2000, 2024, 2026].map(electionDay), ['1932-11-08', '2000-11-07', '2024-11-05', '2026-11-03']);
});

test('prefix: later months never change earlier figures, and the unfinished month is left out', () => {
  const n = 700;
  sleeves(ms, 'party').forEach((x, i) => assert.deepEqual(sleeves(ms.slice(0, n), 'party')[i].values, x.values.slice(0, n - 1)));
  assert.deepEqual(monthly(['2026-10-30', '2026-11-27', '2026-11-30', '2026-12-01'], [1, 2, 3, 4], '2026-12-24'), [{ m: '2026-10', v: 1 }, { m: '2026-11', v: 3 }]);
  assert.equal(macro(ms, 'control').length, SPLITS.control.groups.length);
});
