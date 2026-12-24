import test from 'node:test';
import assert from 'node:assert/strict';
import './loader.mjs';

const { changeOverDays, fillDates, ratioOnDates } = await import('../web/sentiment-math.js');

const dates = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
const values = dates.map((_, i) => 100 + i);

test('30-day change on three dates', () => {
  const c = changeOverDays(dates, values, 30);
  assert.equal(c[29], null);
  for (const i of [30, 55, 89]) assert.ok(Math.abs(c[i] - (30 / (70 + i)) * 100) < 1e-9);
});

test('30-day change never uses a later value, and gives nothing across a hole', () => {
  const full = changeOverDays(dates, values, 30);
  assert.deepEqual(changeOverDays(dates.slice(0, 50), values.slice(0, 50), 30), full.slice(0, 50));
  const holed = changeOverDays([dates[0], dates[60]], [100, 150], 30);
  assert.deepEqual(holed, [null, null]);
});

test('a missing day stays a gap', () => {
  assert.deepEqual(fillDates({ dates: ['2026-01-01', '2026-01-03'], values: [5, 7] }), { dates: ['2026-01-01', '2026-01-02', '2026-01-03'], values: [5, null, 7] });
});

test('ratioOnDates uses shared dates only', () => {
  assert.deepEqual(ratioOnDates({ dates: ['a', 'b', 'c'], values: [10, 20, 30] }, { dates: ['b', 'c'], values: [5, 0] }), { dates: ['b'], values: [4] });
});
