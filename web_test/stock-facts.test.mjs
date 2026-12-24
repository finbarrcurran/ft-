import test from 'node:test';
import assert from 'node:assert/strict';
import './loader.mjs';

const { VIEWS, lineOf, latestRows } = await import('../web/stock-facts-math.js');
const sheet = {
  lastReport: '2026-09-30', lastFiled: '2026-10-28',
  filed: { assets: { points: [{ end: '2026-06-30', filed: '2026-07-29', value: 5e11 }, { end: '2026-09-30', filed: '2026-10-28', value: 7.794e11 }] }, capex: { points: [{ end: '2022-09-30', filed: '2022-10-28', value: 1e9 }] } },
  weekly: { dates: ['2026-12-18', '2026-12-24'], values: { pe: [24, null], market_cap: [3e12, 3.465e12] } },
};

test('a figure is drawn on its filing day; a blank stays a blank', () => {
  assert.deepEqual(lineOf(sheet, { key: 'assets', label: 'Assets', by: 1e9 }, '$bn'), { label: 'Assets', dates: ['2026-07-29', '2026-10-28'], values: [500, 779.4], unit: '$bn' });
  assert.deepEqual(lineOf(sheet, { key: 'pe', label: 'P/E', by: 1, weekly: true }, 'times').values, [24, null]);
  assert.deepEqual(lineOf(sheet, { key: 'dividends', label: 'x', by: 1 }, '$').values, []);
});

test('the table shows period and filing day, and never an old figure as the latest', () => {
  const rows = Object.fromEntries(latestRows(sheet).map((r) => [r[0], r.slice(1)]));
  assert.deepEqual(rows.Assets, ['$779.4bn', '2026-09-30', '2026-10-28']);
  assert.deepEqual(rows['P/E'], [null, '2026-09-30', 'price of 2026-12-24']);
  assert.deepEqual(rows['Capital spending: last four quarters'], [null, null, null]);
  assert.equal(new Set(VIEWS.map((v) => v.id)).size, VIEWS.length);
});
