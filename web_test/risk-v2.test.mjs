import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zoneOf, daysSince, lastHalving, noScoreReason, asAt, PART_IDS, INPUTS, GROUPS, SCORE_ID, MISLED } from '../web/risk-v2-math.js';

test('zones are read off the rounded score', () => {
  assert.deepEqual([0, 25, 25.49, 25.5, 26, 69.49, 69.66, 70, 100].map(zoneOf), ['Low', 'Low', 'Low', 'Mid', 'Mid', 'Mid', 'High', 'High', 'High']);
});

test('day counts match addendum 2 (2026-12-05: 959 or 960 since halving, 425 or 426 since the top)', () => {
  assert.equal(daysSince('2025-10-06', '2025-10-07'), 1);
  assert.ok([959, 960].includes(daysSince(lastHalving('2026-12-05'), '2026-12-05')));
  assert.ok([425, 426].includes(daysSince('2025-10-06', '2026-12-05')));
  assert.equal(lastHalving('2020-05-10'), '2016-07-09');
});

function list(over = {}) {
  const m = new Map();
  for (const id of [SCORE_ID, ...GROUPS.map((g) => g.id), ...INPUTS.flatMap((i) => [i.raw, i.pct])]) {
    m.set(id, { id, latest: { date: '2026-12-20', value: 0.1 }, freshness: { state: 'ok', lastObs: '2026-12-20' }, ...(over[id] || {}) });
  }
  return m;
}

test('a score gives no reason; a stale input is named', () => {
  assert.equal(noScoreReason(list()), '');
  const why = noScoreReason(list({
    [SCORE_ID]: { latest: undefined, noValue: 'an input is stale' },
    cm_btc_mvrv: { freshness: { state: 'stale', lastObs: '2026-12-14' } },
    d_btc_mvrv_pctile: { freshness: { state: 'stale', lastObs: '2026-12-14' } },
  }));
  assert.equal(why, 'Held back because of: MVRV (stale, last value 2026-12-14).');
  assert.equal(noScoreReason(list({ [SCORE_ID]: { latest: undefined, noValue: 'no value: an input is stale' } })), 'Held back: an input is stale.');
  assert.match(noScoreReason(new Map()), /MVRV \(missing\)/);
});

test('every series on the card is defined in the seed', () => {
  const seed = readFileSync(new URL('../internal/cryptoindicators/definitions/series_seed.json', import.meta.url), 'utf8');
  for (const id of list().keys()) assert.ok(seed.includes(`"${id}"`), id);
});

test('the misled table has Fin\'s three rounded-score rows', () => {
  assert.equal(MISLED.length, 9);
  const row = (d) => MISLED.find((m) => m.date === d);
  assert.deepEqual(row('2016-12-23'), { zone: 'High', date: '2016-12-23', price: 916, after: 'rose a further 2,045%' });
  assert.deepEqual(row('2022-05-12'), { zone: 'Low', date: '2022-05-12', price: 29031, after: 'a further 46% fall' });
  assert.deepEqual(row('2024-02-27'), { zone: 'High', date: '2024-02-27', price: 57050, after: 'rose a further 86%' });
});

test('groups and inputs are shown as at the score date and average to the score', () => {
  // Stored values for 2026-12-21; the price parts also had a newer 2026-12-22 value.
  const day = {
    d_btc_cycle_price_group: 9.36047034878823, d_btc_cycle_onchain_group: 7.44703066312317,
    d_btc_price_vs_200w_pctile: 0.00108648413733159, d_btc_drawdown_pctile: 0.24729211798033703, d_btc_log_trend_gap_pctile: 0.032435508345978805,
    d_btc_mvrv_pctile: 0.0918180303282786, d_btc_puell_pctile: 0.0571225829341849,
  };
  const over = { [SCORE_ID]: { latest: { date: '2026-12-21', value: 8.4037505059557 } } };
  const values = new Map();
  for (const id of PART_IDS) {
    const onchain = /onchain|mvrv|puell/.test(id);
    over[id] = { latest: onchain ? { date: '2026-12-21', value: day[id] ?? 0.9 } : { date: '2026-12-22', value: 99 } };
    if (!onchain) values.set(id, day[id] ?? 0.7);
  }
  const before = list(over);
  const got = asAt(before, '2026-12-21', values);
  const v = (id) => got.get(id).latest.value;
  for (const id of PART_IDS) assert.equal(got.get(id).latest.date, '2026-12-21', id);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} vs ${b}`);
  const mean = (g) => { const xs = INPUTS.filter((i) => i.group === g).map((i) => v(i.pct) * 100); return xs.reduce((a, b) => a + b, 0) / xs.length; };
  near(mean('Price'), v('d_btc_cycle_price_group'));
  near(mean('On-chain'), v('d_btc_cycle_onchain_group'));
  near((v('d_btc_cycle_price_group') + v('d_btc_cycle_onchain_group')) / 2, v(SCORE_ID));
  assert.equal(before.get('d_btc_cycle_price_group').latest.date, '2026-12-22'); // the page's shared list is not changed
  assert.equal(asAt(before, '2026-12-21', new Map()).get('d_btc_drawdown').latest, undefined); // never a newer value instead
});

test('share of days in each zone matches a plain count', async () => {
  const { zoneShare, yearsBefore } = await import('../web/risk-v2-math.js');
  const dates = [];
  for (let t = Date.UTC(2018, 0, 1); t <= Date.UTC(2026, 5, 30); t += 86400000) dates.push(new Date(t).toISOString().slice(0, 10));
  const values = dates.map((_, i) => 50 + 50 * Math.sin(i / 97));
  const plain = (from) => {
    const xs = values.filter((_, i) => i >= from).map((v) => Math.round(v));
    return { days: xs.length, share: [xs.filter((v) => v <= 25), xs.filter((v) => v > 25 && v < 70), xs.filter((v) => v >= 70)].map((a) => (100 * a.length) / xs.length) };
  };
  assert.deepEqual(zoneShare({ dates, values }), plain(0));
  assert.deepEqual(zoneShare({ dates, values }, yearsBefore('2026-06-30', 4)), plain(dates.indexOf('2022-07-01')));
  assert.deepEqual(zoneShare({ dates: [], values: [] }), { days: 0, share: [null, null, null] });
  assert.deepEqual([yearsBefore('2024-02-29', 1), yearsBefore('2024-02-29', 4)], ['2023-02-28', '2020-02-29']);
});
