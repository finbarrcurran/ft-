import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { TILES, sahm, yearChange, claimsChange, perHead, countStates } = await import('../web/macro-states-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/states.json', import.meta.url)));
const near = (got, want) => {
  assert.deepEqual(got.dates, want.map((r) => r[0]));
  got.values.forEach((v, i) => assert.ok(Math.abs(v - want[i][1]) < 1e-9, got.dates[i]));
};

test('state figures match a separate calculation', () => {
  E.ur.forEach((h, i) => {
    near(sahm(h), E.sahm[i]);
    near(yearChange(h), E.change[i]);
  });
  near(claimsChange(E.claims), E.claimsChange);
  near(perHead(E.claims, E.pop), E.perHead);
  const c = countStates(E.ur.map(yearChange), (v) => v > 1e-9, 1);
  assert.deepEqual(c.dates.map((d, i) => [d, c.values[i], c.of[i]]), E.count);
  assert.equal(countStates(E.ur, () => true, 6).dates.length, 0);
});

test('earlier figures never change when later data arrives', () => {
  const cut = (h, n) => ({ dates: h.dates.slice(0, n), values: h.values.slice(0, n) });
  for (const n of [30, 52, 70]) {
    const p = sahm(cut(E.ur[0], n));
    assert.deepEqual(p.values, sahm(E.ur[0]).values.slice(0, p.values.length));
  }
  const q = perHead(cut(E.claims, 120), E.pop);
  assert.deepEqual(q.values, perHead(E.claims, E.pop).values.slice(0, q.values.length));
});

test('the tile map has 51 places and no overlap', () => {
  assert.equal(Object.keys(TILES).length, 51);
  assert.equal(new Set(Object.values(TILES).map(String)).size, 51);
});
