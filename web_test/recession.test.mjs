import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { EARLY, NOW, earlyZone, nowZone, passes, addMonths, recessionsOf, testRecessions, alarms } = await import('../web/recession-math.js');
const E = JSON.parse(readFileSync(new URL('./expected/recession.json', import.meta.url)));
const seedFile = JSON.parse(readFileSync(new URL('../internal/cryptoindicators/definitions/series_seed.json', import.meta.url)));
const seed = new Map((Array.isArray(seedFile) ? seedFile : seedFile.series).map((s) => [s.id, s]));

test('the card shows the same signals and rules as the stored counts', () => {
  for (const [id, group] of [['d_rec_early_count', EARLY], ['d_rec_now_count', NOW]]) {
    assert.deepEqual(seed.get(id).derive.inputs, group.map((x) => x.id));
    assert.deepEqual(seed.get(id).derive.rules, group.map((x) => x.rule));
    for (const x of group) assert.deepEqual(seed.get(x.id).derive.inputs, [x.raw]);
  }
});

test('zones and rules', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => earlyZone(n)[0]), ['Low', 'Low', 'Watch', 'Elevated', 'Elevated']);
  assert.deepEqual([0, 1, 2, 3, 4].map((n) => nowZone(n)[0]), ['No signs', 'Watch', 'Recession-like', 'Recession-like', 'Recession-like']);
  assert.deepEqual([passes(20, '>20'), passes(20.1, '>20'), passes(-10, '<=-10'), passes(0.5, '>=0.5'), passes(0, '<0')], [false, true, true, true, false]);
  assert.equal(addMonths('2026-08-31', 6), '2027-02-28');
});

test('recession and false-alarm tests match a separate calculation', () => {
  const recs = recessionsOf({ dates: E.months, values: E.usrec });
  const early = { dates: E.dates, values: E.early };
  const now = { dates: E.dates, values: E.now };
  const got = testRecessions(early, now, { early: E.firsts, now: E.firsts }, recs);
  const pair = (m) => (m ? [m.n, m.of] : null);
  assert.deepEqual(got.map((t) => [t.start, pair(t.early), pair(t.now)]), E.tests);
  assert.deepEqual(alarms(early, recs, E.today).map((a) => [a.start, a.end, a.peak, a.outcome]), E.alarms);
  assert.ok(E.alarms.length > 5);
});
