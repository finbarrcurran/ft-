// market.js — "Tracked-coin market" on Crypto Indicators > Price & Risk (ITC Wave 1, W1-08). Totals come from the 01:20
// UTC job (internal/series/basket.go). They cover the coins with free data only, so every chart says how that differs.

import { renderViews } from '/price-engine.js';
import { combine, priceAtCap } from '/market-math.js';

const LESS = 'Tracked coins only; smaller than the usual total (about 74% of it on 21 Dec 2026): no stablecoins, SOL or TRX, and no BNB after April 2019.';
const STEPS = 'Coins join and leave as the data allows, which can make small steps.';
const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };
const note = (...xs) => [LESS, ...xs, 'Data: Coin Metrics.'].join(' ');

async function total(ctx) {
  const [t, gap] = await Promise.all([ctx.history('bk_total_usd'), ctx.history('d_bk_log_trend_gap')]);
  return { charts: [{ title: 'Tracked-coin market cap', log: ctx.opt.log, range: 'max', note: note('The growth line is refitted every day on data up to that day.', STEPS), series: [{ label: 'Tracked coins', dates: t.dates, values: t.values, unit: 'USD' }, { label: 'Growth line', ...combine(t, gap, (v, g) => v / Math.exp(g)), unit: 'USD', color: '#ffb840' }] }] };
}

async function valuation(ctx) {
  const gap = await ctx.history('d_bk_log_trend_gap');
  return { charts: [{ title: 'Tracked-coin market cap: distance from its growth line (%)', range: 'max', lines: [{ y: 0 }], note: note(), series: [{ label: 'Above or below the line', dates: gap.dates, values: gap.values.map((g) => (Math.exp(g) - 1) * 100), unit: '%' }] }] };
}

// usualDominance is FT's stored CoinGecko figure, read from the indicator list the Pal and Cowen cards use.
async function usualDominance() {
  const r = await fetch('/api/crypto-indicators', { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const x = (j.indicators || []).find((i) => i.id === 'cowen_btc_dominance');
  return x && typeof x.currentValue === 'number' ? x : null;
}

async function dominance(ctx) {
  const [s, usual] = await Promise.all([ctx.history('bk_btc_share'), usualDominance().catch(() => null)]);
  const last = s.values.length - 1;
  return {
    charts: [{ title: 'BTC share of the tracked coins (%)', range: 'max', note: note(STEPS), series: [{ label: 'BTC share', dates: s.dates, values: s.values, unit: '%' }] }],
    tables: [{ title: 'Two different measures', head: ['Measure', 'BTC share', 'What it covers'], rows: [
      ['Tracked coins', last < 0 ? null : `${s.values[last].toFixed(1)}%`, { text: `${s.dates[last] || ''}, FT's coin list`, cls: '' }],
      ['CoinGecko, as stored by FT', usual ? `${usual.currentValue.toFixed(1)}%` : 'not available', { text: 'latest, every coin including stablecoins', cls: '' }],
    ] }],
  };
}

async function altcoins(ctx) {
  const [t, b, e] = await Promise.all(['bk_total_usd', 'bk_btc_share', 'bk_eth_share'].map(ctx.history));
  const exBtc = combine(t, b, (v, p) => v * (1 - p / 100));
  const eth = combine(t, e, (v, p) => (v * p) / 100);
  return { charts: [{ title: 'Altcoin market cap', log: ctx.opt.log, note: note(STEPS), series: [{ label: 'Without BTC', ...exBtc, unit: 'USD' }, { label: 'Without BTC and ETH', ...combine(exBtc, eth, (v, x) => v - x), unit: 'USD', color: '#ffb840' }] }] };
}

async function altSeason(ctx) {
  const h = await ctx.history('bk_alt_index');
  return { charts: [{ title: 'Altcoin season index (0 to 100)', range: '3y', lines: [{ y: 25, label: '25' }, { y: 75, label: '75' }], note: `Share of the 50 largest tracked coins, BTC aside, with a better 90-day gain than BTC. Needs 30 coins. ${note()}`, series: [{ label: 'Coins beating BTC', dates: h.dates, values: h.values, unit: '%' }] }] };
}

async function hypothetical(ctx) {
  const c = ctx.opt.coin;
  const [px, cap] = await Promise.all([ctx.history(`cm_${c}_price_usd`), c === 'btc' ? ctx.history('cm_btc_mcap_usd') : Promise.all([ctx.history('bk_total_usd'), ctx.history('bk_eth_share')]).then(([t, s]) => combine(t, s, (v, p) => (v * p) / 100))]);
  const both = combine(cap, px, (m, p) => [m, p]);
  if (!both.dates.length) return { empty: 'No stored market cap yet.' };
  const [m, p] = both.values[both.values.length - 1];
  const want = ctx.opt.cap * 1e9;
  if (!(want > 0)) return { empty: 'Type a market cap above zero.' };
  const usd = (v) => `$${v.toLocaleString('en-IE', { maximumFractionDigits: 0 })}`;
  const next = priceAtCap(m, p, want);
  return { tables: [{ head: [c.toUpperCase(), 'Market cap', 'Price'], rows: [[`On ${both.dates[both.dates.length - 1]}`, `${usd(m / 1e9)}bn`, usd(p)], ['At the market cap typed', `${usd(want / 1e9)}bn`, usd(next)], ['Times today', `${(want / m).toFixed(2)}x`, `${(next / p).toFixed(2)}x`]], note: "Uses today's supply." }] };
}

const G = 'Tracked-coin market';
const v = (id, label, build, tip, extra) => ({ id, group: G, label, build, tip, ...extra });
export const MARKET_VIEWS = [
  v('bkdom', 'Bitcoin dominance', dominance, "Bitcoin's share. The tracked-coin figure runs well above the usual one (73% against 54% on 21 Dec 2026).", { main: true }),
  v('bktotal', 'Market cap and trendline', total, 'Combined value of the coins FT tracks, with its long growth line.', { controls: [LOG] }),
  v('bkval', 'Valuation vs trendline', valuation, 'How far above or below that line.'),
  v('bkalt', 'Altcoin market cap', altcoins, 'Value of everything except Bitcoin (and Ether).', { controls: [LOG] }),
  v('altseason', 'Altcoin season index', altSeason, "Whether most altcoins are beating Bitcoin. Uses FT's coin list, so it differs from quoted indexes."),
  v('hypo', 'Market cap calculator', hypothetical, 'Simple arithmetic, not a target.', { controls: [{ key: 'coin', label: 'Coin', type: 'select', choices: [['btc', 'BTC'], ['eth', 'ETH']], def: 'btc' }, { key: 'cap', label: 'Market cap, $bn', type: 'number', min: 1, def: 2000 }] }),
];

export function renderMarket(host) {
  return renderViews(host, { title: G, views: MARKET_VIEWS, groups: [G], overview: 'Overview: Bitcoin dominance' });
}
