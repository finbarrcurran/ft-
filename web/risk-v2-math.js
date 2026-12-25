// risk-v2-math.js — the fixed content and pure helpers of the Risk v2 card (risk-v2.js). No DOM, so they are unit-tested
// under node (web_test/risk-v2.test.mjs). Design: scope addendum 2 (2026-12-07 v3) and the 2026-12-22 handover.

export const SCORE_ID = 'd_btc_cycle_score';

export const GROUPS = [
  { id: 'd_btc_cycle_price_group', label: 'Price group' },
  { id: 'd_btc_cycle_onchain_group', label: 'On-chain group' },
];

// Each input: the raw series, its stored percentile series (0-1), and the tooltip from addendum 2 section 12.
export const INPUTS = [
  { raw: 'd_btc_price_vs_200w', pct: 'd_btc_price_vs_200w_pctile', group: 'Price', label: 'Price vs 200-week average', tip: "Compares today's price with the average of the last four years or so. Near or below it has been rare and usually cheap." },
  { raw: 'd_btc_drawdown', pct: 'd_btc_drawdown_pctile', group: 'Price', label: 'Fall from the high', tip: 'How far the price is below its best ever level. Big falls have come before good entry points, but can always get bigger.' },
  { raw: 'd_btc_log_trend_gap', pct: 'd_btc_log_trend_gap_pctile', group: 'Price', label: 'Long-term trend position', tip: 'Shows whether price is above or below its very long growth line. The line is redrawn as new data arrives.' },
  { raw: 'cm_btc_mvrv', pct: 'd_btc_mvrv_pctile', group: 'On-chain', label: 'MVRV', tip: "Compares today's price with roughly what holders paid. Below 1 means the average coin is held at a loss." },
  { raw: 'd_btc_puell', pct: 'd_btc_puell_pctile', group: 'On-chain', label: 'Puell multiple', tip: 'Compares what miners earn from new coins today with the past year. Low readings mean miners are under strain.' },
];

export const TIPS = {
  score: 'Shows how cheap or stretched Bitcoin looks against its own past, from 0 to 100. Low has meant good long-term value, not that the fall is over.',
  halving: 'Counts days since new Bitcoin supply was last cut in half. It is context only and does not move the score.',
  top: 'Counts days since the last major peak. A peak is only clear after the fact, so this date is set by hand.',
};

export const FIXED_LINE = 'Low means cheap against history, not that the fall is over.';
// Shown with the score on the MSTR watch.
export const BTC_ONLY_LINE = "The score is about Bitcoin only. It says nothing about MSTR's premium, dilution or preferred shares.";
export const STATUS_LABEL = 'shadow, not validated';

// Context dates, never scored. LAST_TOP is set by hand: change it here when Fin names a new top.
export const HALVINGS = ['2012-11-28', '2016-07-09', '2020-05-11', '2024-04-20'];
export const LAST_TOP = '2025-10-06';

// "Where it would have misled": addendum 2 section 5, with three rows moved to the rounded-score dates (Fin, 2026-12-22).
export const MISLED = [
  { zone: 'Low', date: '2014-09-01', price: 475, after: 'a further 63% fall' },
  { zone: 'Low', date: '2018-11-15', price: 5539, after: 'a further 42% fall' },
  { zone: 'Low', date: '2022-05-12', price: 29031, after: 'a further 46% fall' },
  { zone: 'Low', date: '2020-03-12', price: 4959, after: 'no further fall (it worked)' },
  { zone: 'Low', date: '2026-02-05', price: 63495, after: 'a further 33% fall so far' },
  { zone: 'High', date: '2016-06-13', price: 704, after: 'rose a further 322%' },
  { zone: 'High', date: '2016-12-23', price: 916, after: 'rose a further 2,045%' },
  { zone: 'High', date: '2020-11-12', price: 16290, after: 'rose a further 315%' },
  { zone: 'High', date: '2024-02-27', price: 57050, after: 'rose a further 86%' },
];
export const MISLED_TESTED = 'Tested 2026-12-07; three dates updated 2026-12-22 to match the rounded score.';
export const MISLED_NOTE = 'First entry of each spell; the score can cross a cut-off several times in a few weeks.';

export const ZONES = [
  { name: 'Low', from: 0, to: 25 },
  { name: 'Mid', from: 26, to: 69 },
  { name: 'High', from: 70, to: 100 },
];

// zoneOf reads the zone off the score rounded to a whole number.
export function zoneOf(score) {
  const r = Math.round(score);
  return r <= 25 ? 'Low' : r >= 70 ? 'High' : 'Mid';
}

// ITC Wave 3, W3-05: where the score has spent its time.
export const VIEWS_TIP = 'Where the score has spent its time. Past bands may not repeat.';
export const STRETCH_ID = 'd_btc_corridor_position'; // the W1-04 corridor: share of days so far with price / 140-day average at or below today's

// yearsBefore gives the same day n years earlier (28 February for 29 February when there is none).
export function yearsBefore(date, n) {
  const d = `${Number(date.slice(0, 4)) - n}${date.slice(4)}`;
  return new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d ? d : `${d.slice(0, 5)}02-28`;
}

// zoneShare: percent of days in Low, Mid and High, after the day `after` ('' = all days).
export function zoneShare(score, after = '') {
  const n = { Low: 0, Mid: 0, High: 0 };
  let days = 0;
  score.dates.forEach((d, i) => {
    if (d <= after) return;
    n[zoneOf(score.values[i])]++;
    days++;
  });
  return { days, share: ZONES.map((z) => (days ? (100 * n[z.name]) / days : null)) };
}

const DAY_MS = 86400000;
const utc = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));

// daysSince counts whole calendar days from one YYYY-MM-DD date to another.
export function daysSince(from, to) {
  return Math.round((utc(to) - utc(from)) / DAY_MS);
}

export function lastHalving(today) {
  return HALVINGS.filter((d) => d <= today).pop();
}

// PART_IDS: everything on the card that goes into the score.
export const PART_IDS = [...GROUPS.map((g) => g.id), ...INPUTS.flatMap((i) => [i.raw, i.pct])];

// asAt returns a copy of list with every part set to its value on date, so the card shows the numbers the score was
// made from. values: Map id -> number for the parts whose newest observation is not on that date. A part with no value
// is left without one: a newer value is never shown in its place.
export function asAt(list, date, values) {
  const out = new Map(list);
  for (const id of PART_IDS) {
    const it = list.get(id);
    if (!it || (it.latest && it.latest.date === date)) continue;
    const v = values.get(id);
    out.set(id, { ...it, latest: Number.isFinite(v) ? { date, value: v } : undefined });
  }
  return out;
}

// noScoreReason says in words why there is no score, or '' when there is one. list: Map of /api/series items by id.
export function noScoreReason(list) {
  const s = list.get(SCORE_ID);
  if (s && s.latest) return '';
  const bad = [];
  for (const inp of INPUTS) {
    for (const id of [inp.raw, inp.pct]) {
      const it = list.get(id);
      const state = it && it.freshness ? it.freshness.state : 'missing';
      if (state === 'ok') continue;
      const last = it && it.freshness && it.freshness.lastObs ? `, last value ${it.freshness.lastObs}` : '';
      bad.push(`${inp.label} (${state}${last})`);
      break;
    }
  }
  if (bad.length) return `Held back because of: ${bad.join('; ')}.`;
  return s && s.noValue ? `Held back: ${s.noValue.replace(/^no value: /, '')}.` : 'The score has no value yet.';
}
