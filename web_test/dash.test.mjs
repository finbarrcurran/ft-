import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { zoneStats, closeOn, median } = await import('../web/dash-math.js');
const { INPUTS, ZONES, zoneOf } = await import('../web/liquidity-math.js');
const { toTs } = await import('../web/chartmath.js');
const E = JSON.parse(readFileSync(new URL('./expected/dash.json', import.meta.url)));
const seedFile = JSON.parse(readFileSync(new URL('../internal/cryptoindicators/definitions/series_seed.json', import.meta.url)));
const seed = new Map((Array.isArray(seedFile) ? seedFile : seedFile.series).map((s) => [s.id, s]));

test('zone table matches a separate calculation', () => {
  const got = zoneStats(E.score, E.price, [91, 182], ZONES, zoneOf);
  assert.equal(got.length, 4);
  got.forEach((r, i) => {
    const [zone, n, episodes, ...after] = E.rows[i];
    assert.deepEqual([r.zone, r.n, r.episodes], [zone, n, episodes]);
    after.forEach(([m, med, worst], k) => {
      assert.equal(r.after[k].n, m);
      assert.ok(Math.abs(r.after[k].median - med) < 1e-9 && Math.abs(r.after[k].worst - worst) < 1e-9);
    });
  });
});

test('no price is read after the last close or across a hole', () => {
  const at = closeOn({ dates: ['2020-01-01', '2020-01-20'], values: [5, 6] });
  assert.deepEqual(['2019-12-31', '2020-01-08', '2020-01-09', '2020-01-20', '2020-01-21'].map((d) => at(toTs(d))), [null, 5, null, 6, null]);
  assert.equal(median([]), null);
});

test('liquidity zones, and the card lists the inputs the stored score uses', () => {
  assert.deepEqual([0, 30, 30.4, 30.6, 69.4, 69.6, 100].map(zoneOf), ['Loose', 'Loose', 'Loose', 'Neutral', 'Neutral', 'Tight', 'Tight']);
  assert.deepEqual(seed.get('d_liq_score').derive.inputs, INPUTS.map((x) => `${x.id}_pctile`));
  for (const x of INPUTS) {
    assert.deepEqual(seed.get(x.id).derive.inputs, [x.raw]);
    assert.equal(seed.get(`${x.id}_pctile`).derive.min_obs, 156);
    assert.equal(!!seed.get(`${x.id}_pctile`).derive.invert, ['falling', 'low'].includes(x.tight));
  }
});
