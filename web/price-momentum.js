// price-momentum.js — price engine views: MACD, Bollinger Bands, volatility, correlation, BTC against the dollar and
// ratios (ITC Wave 1, W1-02).

import { ASSETS } from '/price-engine.js';
import { macd, bollinger, volatility, commonCloses, logReturns, rollingCorrelation, correlation } from '/price-momentum-math.js';
import { sma, weekly } from '/price-math.js';

const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };
const BARS = { key: 'bars', label: 'Bars', type: 'select', def: 'daily', choices: ['daily', 'weekly'] };
const other = (def, label = 'Against') => ({ key: 'b', label, type: 'select', def, choices: () => ASSETS.map((a) => [a.id, a.name]) });
const blank = (v) => v.every((x) => x === null);

function macdView(ctx) {
  const { a, opt } = ctx;
  const wk = opt.bars === 'weekly';
  const d = wk ? ctx.weekly() : a;
  const m = macd(d.values);
  if (blank(m.signal)) return { empty: 'Not enough history: 34 bars needed.' };
  const p = { dates: d.dates, unit: a.unit, provisionalLast: wk && d.provisional };
  return { charts: [{ title: `${a.name}: MACD 12, 26, 9 (${opt.bars})`, range: wk ? '5y' : '1y', lines: [{ y: 0 }], series: [{ label: 'MACD minus signal', values: m.hist, color: '#6b7688', bars: true, ...p }, { label: 'MACD', values: m.macd, color: '#4a9eff', ...p }, { label: 'Signal', values: m.signal, color: '#ffb840', ...p }] }] };
}

function bollingerView(ctx) {
  const { a, opt } = ctx;
  const b = bollinger(a.values, 20, 2);
  if (blank(b.mid)) return { empty: 'Not enough history: 20 bars needed.' };
  const s = (label, values, color, dash) => ({ label, dates: a.dates, values, unit: a.unit, color, dash });
  const log = opt.log && b.low.every((v) => v === null || v > 0);
  return { charts: [{ title: `${a.name}: Bollinger Bands (20 bars, 2 standard deviations)`, range: '1y', log, note: opt.log && !log ? 'A lower band below zero cannot be drawn on a log scale; shown linear.' : '', series: [ctx.price(), s('Upper band', b.high, '#b48cff', [5, 4]), s('20-bar average', b.mid, '#ffb840'), s('Lower band', b.low, '#b48cff', [5, 4])] }] };
}

function volatilityView(ctx) {
  const { a } = ctx;
  const year = a.crypto ? 365 : 252;
  const series = [[30, '#4a9eff'], [90, '#ffb840'], [365, '#f55070']].map(([n, color]) => ({ label: `${n} bars`, dates: a.dates, values: volatility(a.values, n, year), unit: '%', color }));
  const short = series.filter((s) => blank(s.values)).map((s) => s.label);
  return { charts: [{ title: `${a.name}: volatility, a year's worth (%)`, series: series.filter((s) => !blank(s.values)), empty: 'Not enough history: 31 bars needed.', note: [`Standard deviation of daily log returns, scaled by the square root of ${year}.`, short.length ? `Not enough history: ${short.join(', ')}.` : ''].join(' ') }] };
}

async function pair(ctx, id) {
  return commonCloses(ctx.a, await ctx.load(id));
}

function corrSeries(c, windows) {
  const ra = logReturns(c.a);
  const rb = logReturns(c.b);
  return windows.map(([n, color]) => ({ label: `${n} observations`, dates: c.dates, values: rollingCorrelation(ra, rb, n), color }));
}

async function correlationView(ctx) {
  const { a, opt } = ctx;
  const n = Number(opt.n);
  const all = await Promise.all(ctx.assets.map((x) => ctx.load(x.id).catch(() => null)));
  const cell = (x, y) => {
    if (!x || !y) return null;
    const c = commonCloses(x, y);
    const r = correlation(logReturns(c.a).slice(-n), logReturns(c.b).slice(-n), n);
    return r === null ? null : { text: r.toFixed(2), bg: `rgba(${r > 0 ? '74,158,255' : '245,80,112'},${(Math.abs(r) * 0.45).toFixed(2)})`, cls: 'num' };
  };
  const b = ctx.assets.find((x) => x.id === opt.b);
  const c = await pair(ctx, opt.b);
  return {
    charts: [{ title: `${a.name} and ${b.name}: correlation of daily moves`, series: corrSeries(c, [[90, '#4a9eff'], [365, '#ffb840']]), lines: [{ y: 0 }], note: 'Uses only dates both have. 1 = always together, 0 = no link, -1 = opposite.' }],
    tables: [{ title: `Latest correlations, last ${n} shared observations`, head: ['', ...ctx.assets.map((x) => x.name)], rows: ctx.assets.map((x, i) => [x.name, ...all.map((y) => cell(all[i], y))]) }],
  };
}

async function btcDollar(ctx) {
  const [btc, dxy] = await Promise.all([ctx.load('btc'), ctx.load('dxy')]);
  const c = commonCloses(btc, dxy);
  return {
    charts: [
      { title: 'BTC (left) and DXY (right)', log: ctx.opt.log, series: [{ label: 'BTC', dates: btc.dates, values: btc.values, unit: btc.unit }, { label: 'DXY', dates: dxy.dates, values: dxy.values, axis: 'right', color: '#ffb840' }] },
      { title: 'BTC and DXY: 90-observation correlation of daily moves', height: 180, series: corrSeries(c, [[90, '#4a9eff']]), lines: [{ y: 0 }] },
    ],
  };
}

async function ratioView(ctx) {
  const { opt } = ctx;
  let { a } = ctx;
  if (opt.b === a.id && a.id === 'btc') a = await ctx.load('eth'); // opening on BTC shows ETH / BTC
  if (opt.b === a.id) return { empty: 'Pick a different asset to compare with.' };
  const b = await ctx.load(opt.b);
  const c = commonCloses(a, b);
  if (!c.dates.length) return { empty: 'These two have no dates in common.' };
  const r = c.a.map((v, i) => v / c.b[i]);
  const w = weekly(c.dates, r, ctx.today);
  return { charts: [{ title: `${a.name} / ${b.name}`, log: opt.log, note: 'Rising: the first asset is gaining on the second.', series: [{ label: `${a.name} / ${b.name}`, dates: c.dates, values: r }, { label: '20-week average', dates: w.dates, values: sma(w.values, 20), color: '#f55070', provisionalLast: w.provisional }] }] };
}

export const MOMENTUM_VIEWS = [
  { id: 'macd', group: 'Momentum', label: 'MACD', build: macdView, controls: [BARS], tip: 'Compares a fast and slow average to show momentum building or fading.' },
  { id: 'bollinger', group: 'Momentum', label: 'Bollinger Bands', build: bollingerView, controls: [LOG], tip: 'A range around recent price. Touching an edge means stretched, not about to reverse.' },
  { id: 'volatility', group: 'Risk', label: 'Volatility', build: volatilityView, tip: 'How big the daily swings have been.' },
  { id: 'correlation', group: 'Risk', label: 'Correlation', build: correlationView, controls: [other('spx'), { key: 'n', label: 'Table window', type: 'select', def: '90', choices: ['90', '365'] }], tip: 'Whether two assets have moved together. It changes over time.' },
  { id: 'btcdxy', group: 'Risk', label: 'BTC against the dollar', assets: ['btc', 'dxy'], build: btcDollar, controls: [LOG], tip: 'Bitcoin beside the dollar index. A strong dollar has often been a headwind.' },
  { id: 'ratio', group: 'Trend', label: 'Ratio of two assets', build: ratioView, controls: [other('btc', 'Divided by'), LOG], tip: 'Shows which of two assets is gaining on the other.' },
];
