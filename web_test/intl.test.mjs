import test from 'node:test';
import assert from 'node:assert/strict';
import './loader.mjs';

const { INTL, INTL_CHARTS, ECONOMIES, periodText, periodOf } = await import('../web/intl-charts.js');

test('a figure is named by the period it is for', () => {
  assert.equal(periodText('2026-07-01', 'quarterly'), 'Q3 2026');
  assert.equal(periodText('2026-12-01', 'monthly'), 'Dec 2026');
  assert.equal(periodText('2025-01-01', 'quarterly', 'Yearly figures. ILO estimate.'), '2025');
  assert.equal(periodText('2026-12-18', 'weekly'), '18 Dec 2026');
  assert.deepEqual(periodOf({ latest: { date: '2026-04-01' }, frequency: 'quarterly', freshness: { state: 'stale' } }), { text: 'Q2 2026', old: true });
  assert.deepEqual(periodOf(undefined), { text: 'no figure yet', old: true });
});

test('each chart has up to one line for each economy, and gaps are named', () => {
  for (const c of INTL) {
    const n = Object.keys(c.series);
    assert.ok(n.length && n.every((k) => ECONOMIES[k]), c.id);
    assert.equal(INTL_CHARTS.find((x) => x.id === c.id).series.length, n.length);
    for (const k of Object.keys(ECONOMIES)) if (!c.series[k]) assert.match(c.note, new RegExp(ECONOMIES[k]), c.id);
  }
});
