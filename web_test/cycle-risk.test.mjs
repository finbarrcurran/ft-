import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { INPUTS, phaseOf, phases, recessionTest, phaseChanges } = await import('../web/cycle-risk-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/cycle-risk.json', import.meta.url)));
const seedFile = JSON.parse(readFileSync(new URL('../internal/cryptoindicators/definitions/series_seed.json', import.meta.url)));
const seed = new Map((Array.isArray(seedFile) ? seedFile : seedFile.series).map((s) => [s.id, s]));

test('phases and both tests match a separate calculation', () => {
  const ps = phases(E.score);
  assert.deepEqual(ps.map((p) => [p.date, p.phase]), E.phases);
  assert.deepEqual(phaseChanges(ps).map((d) => [d.decade, d.months, d.changes]), E.decades);
  const t = recessionTest(E.score, E.usrec);
  for (const k of ['recession', 'expansion']) {
    assert.equal(t[k].n, E[k][0]);
    assert.ok(Math.abs(t[k].share - E[k][1]) < 1e-9);
  }
  assert.deepEqual([phaseOf(0, 1), phaseOf(0, 0), phaseOf(-1, 1), phaseOf(-1, -1)], ['Expansion', 'Slowdown', 'Recovery', 'Contraction']);
});

test('the card lists the inputs the stored score uses', () => {
  const d = seed.get('d_cycle_score').derive;
  assert.deepEqual([d.inputs, d.min_inputs], [INPUTS.map((x) => `${x.id}_z`), 4]);
  for (const x of INPUTS) {
    assert.deepEqual(seed.get(x.id).derive.inputs, [x.raw]);
    const z = seed.get(`${x.id}_z`).derive;
    assert.deepEqual([z.min_obs, z.clip, !!z.invert], [120, 3, !!x.flipped]);
  }
});
