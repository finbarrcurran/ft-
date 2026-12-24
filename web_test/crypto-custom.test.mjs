import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { ribbons } = await import('../web/crypto-custom-math.js');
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
