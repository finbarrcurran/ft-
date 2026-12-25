import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { INPUTS, zoneOf, zoneShare, turns } = await import('../web/spx-risk-math.js');
const seedFile = JSON.parse(readFileSync(new URL('../internal/cryptoindicators/definitions/series_seed.json', import.meta.url)));
const seed = new Map((Array.isArray(seedFile) ? seedFile : seedFile.series).map((s) => [s.id, s]));

test('the card lists the inputs the stored score uses', () => {
  const by = (g) => INPUTS.filter((x) => x.group === g).map((x) => x.pct);
  assert.deepEqual(seed.get('d_spx_risk_score').derive, { op: 'linear_combination', inputs: ['d_spx_price_group', 'd_spx_valuation_group'], coeffs: [0.5, 0.5], blank_when_stale: true });
  assert.deepEqual(seed.get('d_spx_price_group').derive.inputs, by('Price'));
  assert.deepEqual(seed.get('d_spx_valuation_group').derive.inputs, by('Valuation'));
  for (const x of INPUTS.filter((i) => i.group === 'Price')) assert.equal(seed.get(x.pct).derive.min_obs, 2520);
  assert.deepEqual(['d_spx_cape_known', 'd_spx_ecy_known'].map((id) => seed.get(id).derive.max_age), [100, 100]);
});

test('zones, shares and turning points', () => {
  assert.deepEqual([25.4, 25.6, 69.4, 69.6].map(zoneOf), ['Low', 'Mid', 'Mid', 'High']);
  const s = { dates: ['1', '2', '3', '4'], values: [10, 50, 80, 90] };
  assert.deepEqual(zoneShare(s), { n: 4, share: [25, 25, 50] });
  assert.deepEqual(zoneShare(s, '3'), { n: 2, share: [0, 0, 100] });
  assert.deepEqual(turns(s, [['4', '1'], ['2', '3'], ['4', '9']]).map((t) => t.above), [true, false, null]);
});
