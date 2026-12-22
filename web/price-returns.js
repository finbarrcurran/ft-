// price-returns.js — price engine views in the Returns group (ITC Wave 1, W1-06). Close to close, no dividends.

import { expandingQuantiles } from '/price-math.js';
import { MONTHS, median, roiOver, periodReturns, byMonth, dailyMeans, yearPaths, medianPath, yearFalls } from '/price-returns-math.js';

const G = 'Returns';
const UP = '#10c87c';
const DOWN = '#f55070';
const pct = (v, p = 1) => (v === null ? null : `${v > 0 ? '+' : ''}${v.toFixed(p)}%`);
// shaded is a table cell coloured by size: full colour at the size given.
const shaded = (v, full, mark = '', p = 1) => {
  const a = Math.min(Math.abs(v) / full, 1) * 0.45;
  return { text: pct(v, p) + mark, cls: 'num', bg: v >= 0 ? `rgba(16,200,124,${a})` : `rgba(245,80,110,${a})` };
};

const ROI = [30, 90, 365, 1460];
const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };
const FLAT = [{ y: 1, label: 'no change' }];
const times = (xs) => xs.map((v) => (v === null ? null : 1 + v / 100)); // percent to a multiple: 2 = doubled
function runningRoi(ctx) {
  const { a } = ctx;
  const n = Number(ctx.opt.n);
  const values = times(roiOver(a.dates, a.values, n));
  if (values.every((v) => v === null)) return { empty: `Not enough history for a ${n}-day return.` };
  return { charts: [{ title: `${a.name}: price now / price ${n} calendar days earlier`, log: ctx.opt.log, range: 'max', lines: FLAT, series: [{ label: `${n}-day return`, dates: a.dates, values }], note: '2 means doubled, 0.5 means halved.' }] };
}

function roiBands(ctx) {
  const { a } = ctx;
  const roi = times(roiOver(a.dates, a.values, 365));
  const [lo, mid, hi] = expandingQuantiles(roi, [0.1, 0.5, 0.9], 365);
  if (mid.every((v) => v === null)) return { empty: 'Not enough history: the bands need 365 one-year returns first.' };
  const s = (label, values, color, dash) => ({ label, dates: a.dates, values, color, dash });
  return { charts: [{ title: `${a.name}: price now / price a year earlier, against its past`, log: ctx.opt.log, range: 'max', lines: FLAT, series: [s('1-year return', roi, '#4a9eff'), s('10th percentile', lo, UP), s('Middle', mid, '#ffb840', [5, 4]), s('90th percentile', hi, DOWN)], note: '2 means doubled. Percentiles of all one-year returns up to each date; they need 365 first.' }] };
}

function periodTable(rows, kind, names, a, limit) {
  const years = [...new Set(rows.map((r) => r.year))].reverse().slice(0, limit === 'all' ? undefined : Number(limit));
  const at = new Map(rows.map((r) => [`${r.year}/${r.part}`, r]));
  const full = kind === 'month' ? (a.crypto ? 40 : 10) : a.crypto ? 80 : 20;
  return {
    title: `${a.name}: ${kind === 'month' ? 'monthly' : 'quarterly'} returns`,
    head: ['Year', ...names],
    rows: years.map((y) => [y, ...names.map((_, p) => { const r = at.get(`${y}/${p}`); return r ? shaded(r.ret, full, r.partial ? '*' : '') : ''; })]),
    note: '* not finished yet.',
  };
}

function periods(ctx) {
  const { a, today, opt } = ctx;
  return { tables: [
    periodTable(periodReturns(a.dates, a.values, 'quarter', today), 'quarter', ['Q1', 'Q2', 'Q3', 'Q4'], a, opt.years),
    periodTable(periodReturns(a.dates, a.values, 'month', today), 'month', MONTHS, a, opt.years),
  ] };
}

function seasonal(ctx) {
  const { a, today } = ctx;
  const rows = byMonth(periodReturns(a.dates, a.values, 'month', today));
  const x = MONTHS.map((_, i) => i + 1);
  const name = (v) => MONTHS[v - 1] || '';
  return {
    charts: [{ title: `${a.name}: average return by calendar month (%)`, xLabel: 'Month:', xFormat: name, lines: [{ y: 0 }], series: [{ label: 'Mean', x, values: rows.map((r) => r.mean), bars: true, unit: '%' }, { label: 'Median', x, values: rows.map((r) => r.median), unit: '%', color: '#ffb840', pointColors: x.map(() => '#ffb840') }] }],
    tables: [{ head: ['', ...MONTHS], rows: [['Mean', ...rows.map((r) => pct(r.mean))], ['Median', ...rows.map((r) => pct(r.median))], ['Months counted', ...rows.map((r) => r.n)]], note: 'Finished months only.' }],
  };
}

function daily(ctx) {
  const { a } = ctx;
  const d = dailyMeans(a.dates, a.values);
  const table = (title, xs) => ({ title: `${a.name}: ${title}`, head: ['', ...xs.map((x) => x.name)], rows: [['Average move', ...xs.map((x) => shaded(x.mean, 0.5, '', 2))], ['Days counted', ...xs.map((x) => x.n)]] });
  return { tables: [table('average daily return by weekday', d.weekday), table('average daily return by calendar month', d.month)], note: `From ${a.dates[0]}. Each move is from the close before to that day's close.` };
}

function ytd(ctx) {
  const { a, today, opt } = ctx;
  const paths = yearPaths(a.dates, a.values);
  const now = Number(today.slice(0, 4));
  const past = [...paths.keys()].filter((y) => y < now);
  if (past.length < 3) return { empty: 'Not enough history: this needs three earlier years.' };
  const greys = past.slice(-Number(opt.n));
  const series = greys.map((y, i) => ({ label: String(y), ...paths.get(y), unit: '%', width: 1, color: `hsl(215 14% ${38 + (i * 26) / greys.length}%)` }));
  series.push({ label: `Middle of ${past.length} earlier years`, ...medianPath(past.map((y) => paths.get(y))), unit: '%', color: '#ffb840', width: 2, dash: [6, 4] });
  if (paths.has(now)) series.push({ label: String(now), ...paths.get(now), unit: '%', color: '#4a9eff', width: 2.5 });
  return { charts: [{ title: `${a.name}: return since the previous year-end (%)`, xLabel: 'Day of year', lines: [{ y: 0 }], series, note: `The middle line uses every full year from ${past[0]}.` }] };
}

function years(ctx) {
  const { a, today } = ctx;
  const falls = yearFalls(a.dates, a.values);
  const rs = periodReturns(a.dates, a.values, 'year', today);
  const x = rs.map((r) => r.year);
  const part = rs.some((r) => r.partial);
  return { charts: [{ title: `${a.name}: calendar-year return and deepest fall inside the year (%)`, xLabel: 'Year', lines: [{ y: 0 }], series: [
    { label: 'Year return', x, values: rs.map((r) => r.ret), bars: true, unit: '%' },
    { label: 'Deepest fall inside the year', x, values: x.map((y) => falls.get(y)), unit: '%', color: DOWN, pointColors: x.map(() => DOWN) },
  ], note: `Middle year: ${pct(median(rs.filter((r) => !r.partial).map((r) => r.ret)))}.${part ? ' The current year is not finished.' : ''}` }] };
}

const v = (id, label, build, tip, controls) => ({ id, group: G, label, build, tip, controls });
export const RETURNS_VIEWS = [
  v('roi', 'Running ROI', runningRoi, 'What you would have made holding for that long, ending each day.', [{ key: 'n', label: 'Days', type: 'select', choices: ROI.map((n) => [String(n), String(n)]), def: '365' }, LOG]),
  v('roibands', 'ROI bands', roiBands, 'Whether the past year was strong or weak against history.', [LOG]),
  v('periods', 'Monthly and quarterly returns', periods, 'Return for each month or quarter.', [{ key: 'years', label: 'Years', type: 'select', choices: [['15', 'latest 15'], ['all', 'all']], def: '15' }]),
  v('seasonal', 'Average return by month', seasonal, 'Seasonal pattern. Small samples; weak evidence.'),
  v('dailyavg', 'Average daily returns', daily, 'Average move by day. Differences are usually noise.'),
  v('ytd', 'Year to date', ytd, 'This year against earlier years.', [{ key: 'n', label: 'Earlier years drawn', type: 'select', choices: ['3', '5', '10'], def: '5' }]),
  v('years', 'Calendar years', years, 'How a year ended, and how rough it got on the way.'),
];
