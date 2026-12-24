// price-regression.js — price engine views for BTC and ETH: long growth line, bands and the FT corridor (ITC Wave 1,
// W1-04). Every line at a date uses only what was known by then.

import { logRegression, gapBands, corridor } from '/price-regression-math.js';

const ORIGIN = { btc: '2009-01-03', eth: '2015-07-30' };
const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };
const FAN = [[0.05, '5th', '#4a9eff'], [0.25, '25th', '#40d0e0'], [0.5, 'Middle', '#10c87c'], [0.75, '75th', '#ffb840'], [0.95, '95th', '#f55070']];

const line = (ctx, label, values, color, dash) => ({ label, dates: ctx.a.dates, values, unit: ctx.a.unit, color, dash });
const chart = (ctx, title, series, note) => ({ charts: [{ title: `${ctx.a.name}: ${title}`, log: ctx.opt.log, range: 'max', series: [ctx.price(), ...series], note }] });

function regression(ctx) {
  const r = logRegression(ctx.a.dates, ctx.a.values, ORIGIN[ctx.a.id]);
  return chart(ctx, 'log regression', [line(ctx, 'Growth line', r.line, '#ffb840')], `Refitted every day on data up to that day, counting from ${ORIGIN[ctx.a.id]}. Needs 365 days first.`);
}

function fairValue(ctx) {
  const r = logRegression(ctx.a.dates, ctx.a.values, ORIGIN[ctx.a.id]);
  return chart(ctx, 'fair value (hottest stretches left out)', [line(ctx, 'Growth line, all days', r.line, '#ffb840', [5, 4]), line(ctx, 'Fair value', r.cool, '#10c87c')], 'Fair value is fitted only on earlier days that closed at or below the growth line at the time.');
}

function fan(ctx) {
  const r = logRegression(ctx.a.dates, ctx.a.values, ORIGIN[ctx.a.id]);
  const qs = gapBands(r.line, r.gap, FAN.map((f) => f[0]));
  return chart(ctx, 'regression rainbow', qs.map((q, i) => line(ctx, FAN[i][1], q, FAN[i][2])), 'Bands: the 5th, 25th, 50th, 75th and 95th percentiles of past gaps from the growth line. Needs 730 days first.');
}

function corridorView(ctx) {
  const c = corridor(ctx.a.values);
  const r = chart(ctx, 'FT corridor', [line(ctx, '20-week average', c.mid, '#ffb840'), line(ctx, 'Lower band', c.low, '#10c87c'), line(ctx, 'Upper band', c.high, '#f55070')], 'Bands: the 5th and 95th percentiles so far of price against its 140-day average.');
  r.charts.push({ title: `${ctx.a.name}: position in the corridor (0 to 100)`, height: 160, range: 'max', series: [{ label: 'Position', dates: ctx.a.dates, values: c.position.map((v) => (v === null ? null : v * 100)) }], lines: [{ y: 5 }, { y: 95 }], note: 'Percentile of price against its 140-day average, among all days so far.' });
  return r;
}

const v = (id, label, build, tip) => ({ id, group: 'Trend', label, assets: ['btc', 'eth'], build, tip, controls: [LOG] });
export const REGRESSION_VIEWS = [
  v('logreg', 'Log regression', regression, 'A long growth line drawn only from what was known at the time. It moves as data arrives.'),
  v('fairvalue', 'Fair value (non-bubble)', fairValue, 'The same line with the hottest stretches left out.'),
  v('fan', 'Regression rainbow', fan, "Shows where today's gap sits against past gaps. Not a forecast."),
  v('corridor', 'FT corridor', corridorView, "A band around the 20-week average, sized from past swings. FT's own version, not Cowen's Corridor."),
];
