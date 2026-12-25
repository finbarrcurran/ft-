import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { ribbons, indexed } = await import('../web/crypto-custom-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/crypto_custom.json', import.meta.url)));

test('hash ribbons match a separate calculation, and a later day never changes an earlier one', () => {
  const r = ribbons(E.hash);
  assert.ok(E.spells.length === 3);
  assert.deepEqual(r.spells.map((s) => [s.start, s.end, s.days]), E.spells.map((s) => s.slice(0, 3)));
  r.spells.forEach((s, i) => assert.ok(Math.abs(s.low - E.spells[i][3]) < 1e-9));
  const n = 400;
  const part = ribbons({ dates: E.hash.dates.slice(0, n), values: E.hash.values.slice(0, n) });
  assert.deepEqual(part.below, r.below.slice(0, n));
  assert.deepEqual(ribbons({ dates: [], values: [] }).spells, []);
});

test('supply index: 100 on the first shared date from the start, matching a separate calculation', () => {
  const h = (m) => ({ dates: Object.keys(m), values: Object.values(m) });
  const { a, b, start, base, out } = E.index;
  const x = indexed([h(a), h(b)], start);
  assert.equal(x.base, base);
  assert.notEqual(base, start); // the start is missing in one of them
  x.series.forEach((s, k) => {
    assert.deepEqual(s.dates, out[k].map((r) => r[0]));
    s.values.forEach((v, i) => assert.ok(Math.abs(v - out[k][i][1]) < 1e-9));
    assert.equal(s.values[0], 100);
  });
  assert.deepEqual(indexed([h(a), h(b)], '2099-01-01'), { base: null, series: [] });
});
