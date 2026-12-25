// spx-risk-math.js — fixed content and helpers of the S&P 500 risk card (spx-risk.js). No DOM.

export const SCORE = 'd_spx_risk_score';
// raw: the figure shown; pct: its stored tightness (0 to 1, high = stretched).
export const INPUTS = [
  { group: 'Price', label: 'Price / 1,000-close average', raw: 'd_spx_vs_1000d', pct: 'd_spx_vs_1000d_pctile' },
  { group: 'Price', label: 'Fall from the high', raw: 'd_spx_drawdown', pct: 'd_spx_drawdown_pctile' },
  { group: 'Price', label: 'Gap from the growth line', raw: 'd_spx_trend_gap', pct: 'd_spx_trend_gap_pctile' },
  { group: 'Valuation', label: 'CAPE', raw: 'shiller_cape', pct: 'd_spx_cape_known' },
  { group: 'Valuation', label: 'Excess CAPE yield (low = stretched)', raw: 'shiller_ecy', pct: 'd_spx_ecy_known' },
];
export const ZONES = ['Low', 'Mid', 'High'];
export const COLORS = { Low: '#4a9eff', Mid: '#8e98aa', High: '#ffb840' };
// Major highs and the low that followed each.
export const TURNS = [['2000-03-24', '2002-10-09'], ['2007-10-09', '2009-03-09'], ['2022-01-03', '2022-10-12']];

// zoneOf reads the zone off the score rounded to a whole number.
export function zoneOf(score) {
  const r = Math.round(score);
  return r <= 25 ? 'Low' : r >= 70 ? 'High' : 'Mid';
}

// zoneShare: percent of readings in each zone, on or after from.
export function zoneShare(score, from = '') {
  const n = { Low: 0, Mid: 0, High: 0 };
  let all = 0;
  score.dates.forEach((d, i) => {
    if (d < from) return;
    n[zoneOf(score.values[i])]++;
    all++;
  });
  return { n: all, share: ZONES.map((z) => (all ? (100 * n[z]) / all : null)) };
}

// turns: the score on each high and the low after it. above: did the high score higher than the low?
export function turns(score, pairs = TURNS) {
  const at = new Map(score.dates.map((d, i) => [d, score.values[i]]));
  return pairs.map(([high, low]) => {
    const [a, b] = [at.get(high), at.get(low)].map((v) => (v === undefined ? null : v));
    return { high, low, atHigh: a, atLow: b, above: a === null || b === null ? null : a > b };
  });
}
