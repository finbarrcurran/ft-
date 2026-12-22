// liquidity-math.js — fixed content of the liquidity card (liquidity.js). No DOM.

export const INPUTS = [
  { id: 'd_liq_netliq', raw: 'd_net_liquidity_usd_mn', label: 'Net liquidity, 13-week change', tight: 'falling' },
  { id: 'd_liq_m2', raw: 'fred_wm2ns', label: 'M2, year on year', tight: 'low' },
  { id: 'd_liq_nfci', raw: 'fred_nfci', label: 'Financial conditions (NFCI)', tight: 'high' },
  { id: 'd_liq_dollar', raw: 'fred_dtwexbgs', label: 'Broad dollar, 13-week change', tight: 'rising' },
  { id: 'd_liq_realyield', raw: 'fred_dfii10', label: '10-year real yield, 13-week change', tight: 'rising' },
];
export const ZONES = ['Loose', 'Neutral', 'Tight'];

// zoneOf reads the zone off the score rounded to a whole number.
export function zoneOf(score) {
  const r = Math.round(score);
  return r <= 30 ? 'Loose' : r >= 70 ? 'Tight' : 'Neutral';
}
