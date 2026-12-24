import test from 'node:test';
import assert from 'node:assert/strict';
import './loader.mjs';

const { combine, priceAtCap } = await import('../web/market-math.js');

test('combine uses the dates both series have', () => {
  const a = { dates: ['1', '2', '3'], values: [10, 20, 30] };
  assert.deepEqual(combine(a, { dates: ['2', '3', '4'], values: [50, 10, 1] }, (v, p) => v * (1 - p / 100)), { dates: ['2', '3'], values: [10, 27] });
});

test('price at a market cap keeps supply fixed', () => {
  assert.equal(priceAtCap(900e9, 45000, 1800e9), 90000); // twice the value, twice the price
  assert.equal(priceAtCap(180e9, 1500, 90e9), 750);
  assert.equal(priceAtCap(100, 10, 100), 10);
});
