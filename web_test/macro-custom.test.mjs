import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { shiftDate, valueOn, curveOn, inversionEpisodes, pathOf, nextRecession } = await import('../web/macro-custom-math.js');
const { minusSeries } = await import('../web/chartmath.js');
const E = JSON.parse(readFileSync(new URL('./expected/macro_custom.json', import.meta.url)));
const H = { dates: E.dates, values: E.values };

test('inversion episodes and paths match a separate calculation; starts never change later', () => {
  const eps = inversionEpisodes(H);
  assert.deepEqual(eps.map((e) => [e.start, e.end]), E.episodes);
  assert.ok(eps.length >= 4);
  const p = pathOf(H, eps[1].start, 200);
  assert.deepEqual(p.x.map((x, i) => [x, p.values[i]]), E.path);
  const part = inversionEpisodes({ dates: E.dates.slice(0, 2000), values: E.values.slice(0, 2000) }).map((e) => e.start);
  assert.deepEqual(part, eps.map((e) => e.start).slice(0, part.length));
});

test('values and curves on a date', () => {
  for (const [d, v] of E.on) assert.equal(valueOn(H, d), v, d);
  assert.deepEqual(curveOn([H, { dates: ['2010-01-01'], values: [9] }, H], '2005-07-04'), { x: [0, 2], values: [E.on[2][1], E.on[2][1]] });
  assert.deepEqual([shiftDate('2026-03-31', 1), shiftDate('2026-12-21', 12), shiftDate('2024-02-29', 12)], ['2026-02-28', '2025-12-21', '2023-02-28']);
  assert.equal(nextRecession({ dates: ['2019-12-01', '2020-01-01', '2020-02-01', '2020-03-01'], values: [0, 0, 1, 1] }, '2020-02-17'), '2020-02-01');
  assert.equal(nextRecession({ dates: ['2020-02-01', '2020-03-01'], values: [1, 0] }, '2020-02-17'), null);
  const m = minusSeries({ dates: ['1', '2', '3'], values: [5, 6, 7], unit: '%' }, { dates: ['1', '3'], values: [1, 2] });
  assert.deepEqual([m.dates, m.values, m.unit], [['1', '3'], [4, 5], 'pct pts']);
});
