// price-trend.js — price engine views: trend, drawdown and RSI (ITC Wave 1, W1-01).

import { drawdownPct } from '/chartmath.js';
import { sma, ema, rsi, weekly, crosses, ratioOf } from '/price-math.js';

const COLORS = { 20: '#40d0e0', 50: '#ffb840', 100: '#b48cff', 200: '#f55070' };

function movingAverages(ctx) {
  const { a } = ctx;
  const series = [ctx.price()];
  const short = [];
  for (const n of [20, 50, 100, 200]) {
    if (!ctx.opt[`d${n}`]) continue;
    const v = sma(a.values, n);
    if (v.some((x) => x !== null)) series.push({ label: `${n}-day average`, dates: a.dates, values: v, unit: a.unit, color: COLORS[n] });
    else short.push(`${n}-day`);
  }
  const w = ctx.weekly();
  for (const n of [20, 50, 100, 200]) {
    if (!ctx.opt[`w${n}`]) continue;
    const v = sma(w.values, n);
    if (v.some((x) => x !== null)) series.push({ label: `${n}-week average`, dates: w.dates, values: v, unit: a.unit, color: COLORS[n], dash: [6, 4], provisionalLast: w.provisional });
    else short.push(`${n}-week`);
  }
  return { charts: [{ title: `${a.name}: price and moving averages`, series, log: ctx.opt.log, note: short.length ? `Not enough history: ${short.join(', ')}.` : '' }] };
}

function supportBand(ctx) {
  const { a } = ctx;
  const w = ctx.weekly();
  const s20 = sma(w.values, 20);
  const e21 = ema(w.values, 21);
  if (e21.every((x) => x === null)) return { empty: 'Not enough history: 21 weeks needed.' };
  return {
    charts: [{
      title: `${a.name}: bull market support band (weekly closes)`,
      log: ctx.opt.log,
      series: [
        { label: `${a.name}, weekly close`, dates: w.dates, values: w.values, unit: a.unit, provisionalLast: w.provisional },
        { label: '20-week average', dates: w.dates, values: s20, unit: a.unit, color: '#10c87c', provisionalLast: w.provisional },
        { label: '21-week EMA', dates: w.dates, values: e21, unit: a.unit, color: '#f55070', provisionalLast: w.provisional },
      ],
    }],
  };
}

function goldenDeath(ctx) {
  const { a } = ctx;
  const s50 = sma(a.values, 50);
  const s200 = sma(a.values, 200);
  if (s200.every((x) => x === null)) return { empty: 'Not enough history: 200 days needed.' };
  const cs = crosses(s50, s200);
  return {
    charts: [{
      title: `${a.name}: golden (green) and death (red) crosses`,
      log: ctx.opt.log,
      series: [ctx.price(), { label: '50-day average', dates: a.dates, values: s50, unit: a.unit, color: COLORS[50] }, { label: '200-day average', dates: a.dates, values: s200, unit: a.unit, color: COLORS[200] }],
      markers: cs.map((c) => ({ date: a.dates[c.i], up: c.up, color: c.up ? '#10c87c' : '#f55070' })),
      note: cs.length ? `Last cross: ${cs[cs.length - 1].up ? 'golden' : 'death'}, ${a.dates[cs[cs.length - 1].i]}. ${cs.length} since ${a.dates[199]}.` : 'No crosses yet.',
    }],
  };
}

function mayer(ctx) {
  const { a } = ctx;
  const v = ratioOf(a.values, sma(a.values, 200));
  if (v.every((x) => x === null)) return { empty: 'Not enough history: 200 days needed.' };
  return { charts: [{ title: `${a.name}: Mayer multiple (price / 200-day average)`, series: [{ label: 'Mayer multiple', dates: a.dates, values: v }], lines: [{ y: 1, label: '1.0' }, { y: 2.4, label: '2.4' }] }] };
}

function drawdown(ctx) {
  const { a } = ctx;
  return { charts: [{ title: `${a.name}: fall from the highest close (%)`, series: [{ label: 'Drawdown', dates: a.dates, values: drawdownPct(a.values), unit: '%', color: '#f55070' }], note: `High = highest close since stored history starts (${a.dates[0]}).` }] };
}

function rsiView(ctx) {
  const { a } = ctx;
  const wk = ctx.opt.bars === 'weekly';
  const d = wk ? ctx.weekly() : a;
  const v = rsi(d.values, 14);
  if (v.every((x) => x === null)) return { empty: 'Not enough history: 15 bars needed.' };
  return { charts: [{ title: `${a.name}: RSI 14, ${wk ? 'weekly' : 'daily'}`, series: [{ label: 'RSI', dates: d.dates, values: v, provisionalLast: wk && d.provisional }], lines: [{ y: 30, label: '30' }, { y: 70, label: '70' }] }] };
}

const on = (key, label, def) => ({ key, label, type: 'toggle', def });
export const LOG = on('log', 'Log scale', true);
export const BARS = { key: 'bars', label: 'Bars', type: 'select', def: 'daily', choices: ['daily', 'weekly'] };

export const TREND_VIEWS = [
  { id: 'ma', group: 'Trend', label: 'Moving averages', main: true, build: movingAverages, tip: 'Smooths price to show its direction. Above a long average is healthier than below it.', controls: [LOG, on('d20', '20D', false), on('d50', '50D', true), on('d100', '100D', false), on('d200', '200D', true), on('w20', '20W', false), on('w50', '50W', false), on('w100', '100W', false), on('w200', '200W', false)] },
  { id: 'bmsb', group: 'Trend', label: 'Bull market support band', build: supportBand, tip: 'A band many watch as support in rising markets. A weekly close below it is a warning, not proof.', controls: [LOG] },
  { id: 'crosses', group: 'Trend', label: 'Golden and death crosses', build: goldenDeath, tip: 'Marks when the medium-term average crosses the long one. It lags, sometimes badly.', controls: [LOG] },
  { id: 'mayer', group: 'Trend', label: 'Mayer multiple', build: mayer, tip: 'How far price is above or below its 200-day average.' },
  { id: 'drawdown', group: 'Risk', label: 'Fall from the high', main: true, build: drawdown, tip: 'How far below its best level. Large falls can always get larger.' },
  { id: 'rsi', group: 'Momentum', label: 'RSI', main: true, build: rsiView, tip: 'How fast price has risen or fallen lately. Extremes can persist.', controls: [BARS] },
];
