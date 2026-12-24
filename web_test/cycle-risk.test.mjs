import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { INPUTS, phaseOf, phases, confirmed, withLive, recessionTest, phaseChanges } = await import('../web/cycle-risk-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/cycle-risk.json', import.meta.url)));
const seedFile = JSON.parse(readFileSync(new URL('../internal/cryptoindicators/definitions/series_seed.json', import.meta.url)));
const seed = new Map((Array.isArray(seedFile) ? seedFile : seedFile.series).map((s) => [s.id, s]));

test('phases and both tests match a separate calculation', () => {
  const ps = confirmed(phases(E.score));
  assert.deepEqual(ps.map((p) => [p.date, p.phase, p.label]), E.phases);
  assert.deepEqual(phaseChanges(ps).map((d) => [d.decade, d.months, d.changes, d.labels]), E.decades);
  const t = recessionTest(E.score, E.usrec);
  for (const k of ['recession', 'expansion']) {
    assert.equal(t[k].n, E[k][0]);
    assert.ok(Math.abs(t[k].share - E[k][1]) < 1e-9);
  }
  assert.deepEqual([phaseOf(0, 1), phaseOf(0, 0), phaseOf(-1, 1), phaseOf(-1, -1)], ['Expansion', 'Slowdown', 'Recovery', 'Contraction']);
});

test('the label waits for three months in a row of the same phase', () => {
  const seq = (names, dates) => confirmed(names.map((phase, i) => ({ date: dates ? dates[i] : `2020-${String(i + 1).padStart(2, '0')}-28`, phase })));
  const show = (xs) => xs.map((p) => `${p.label}${p.run}`);
  assert.deepEqual(show(seq(['A', 'B', 'B', 'A', 'B', 'B', 'B', 'C'])), ['A1', 'A1', 'A2', 'A1', 'A1', 'A2', 'B3', 'B1']);
  assert.deepEqual(show(seq(['A', 'B', 'C', 'B', 'C', 'C'])), ['A1', 'A1', 'A1', 'A1', 'A1', 'A2']); // three months of change, never the same phase
  assert.deepEqual(show(seq(['A', 'B', 'B', 'B'], ['2020-01-31', '2020-02-29', '2020-03-31', '2020-05-31'])), ['A1', 'A1', 'A2', 'A1']); // a month missing
  assert.deepEqual(confirmed([]), []);
});

test("this month's reading joins the month end its figures belong to", () => {
  const s = { dates: ['2026-10-31', '2026-11-30'], values: [1, 2] };
  const live = { date: '2026-12-24', value: 9 };
  assert.deepEqual(withLive(s, live, '2026-11-01'), { dates: ['2026-10-31', '2026-11-30', '2026-12-31'], values: [1, 2, 9] });
  assert.deepEqual(withLive(s, live, '2026-10-01'), { dates: ['2026-10-31', '2026-11-30'], values: [1, 9] }); // nothing new yet
  assert.deepEqual(withLive(s, live, '2026-12-01').dates[2], '2027-01-31');
  assert.equal(withLive(s, null, '2026-11-01'), s);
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
