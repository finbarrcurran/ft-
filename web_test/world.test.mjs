import test from 'node:test';
import assert from 'node:assert/strict';
import './loader.mjs';

const { COLUMNS, sortRows, shades } = await import('../web/macro-world-math.js');
const row = (code, cpi, growth) => ({ code, name: `Land ${code}`, figures: { ...(cpi === undefined ? {} : { cpi: { value: cpi } }), ...(growth === undefined ? {} : { growth: { value: growth } }) } });
const R = [row('B', 200, 1), row('A', 2, 3), row('D'), row('C', -1, -2)];
const codes = (r) => r.map((x) => x.code).join('');

test('countries without a figure stay last either way', () => {
  assert.equal(codes(sortRows(R, 'cpi', true)), 'BACD');
  assert.equal(codes(sortRows(R, 'cpi', false)), 'CABD');
  assert.equal(codes(sortRows(R, 'name', false)), 'ABCD');
  assert.equal(codes(R), 'BADC'); // the input is left alone
});

test('shading is by rank, and low growth is the red end', () => {
  const by = (k) => Object.fromEntries(shades(R, COLUMNS.find((c) => c.key === k)));
  assert.deepEqual(by('cpi'), { C: 0, A: 0.5, B: 1 });
  assert.deepEqual(by('growth'), { A: 0, B: 0.5, C: 1 });
  assert.deepEqual(by('gdp'), {});
});
