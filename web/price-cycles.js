// price-cycles.js — price engine views in the Cycles group (ITC Wave 1, W1-07): price after similar starting points, each
// path set to 1.0 on day 0.

import { BOTTOMS, PEAKS, HALVINGS, pathFrom, at, nearbyExtreme, markets, inversions, lowAfter } from '/price-cycles-math.js';

const COLORS = ['#ffb840', '#10c87c', '#b48cff', '#40d0e0', '#f55070', '#d8a0a0', '#9fb870', '#8894c8', '#c89060', '#70b0a0'];
const TIP = 'How price behaved after similar starting points. Very few examples; not a forecast.';
const HIND = 'Start dates are named in hindsight: nobody knew them on the day.';
const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };
const SPAN = { key: 'n', label: 'Days shown', type: 'select', choices: ['365', '730', '1460'], def: '1460' };
const pct = (r) => (r === null ? null : `${r >= 1 ? '+' : ''}${((r - 1) * 100).toFixed(1)}%`);

// overlay draws the paths (the latest one in blue, on top) and a small table of the same paths.
function overlay(ctx, title, paths, note) {
  if (!paths.length) return { empty: 'No start date is covered by the stored prices.' };
  const series = paths.map((p, i) => ({ label: p.label || p.start, x: p.x, values: p.values, ...(i === paths.length - 1 ? { color: '#4a9eff', width: 2.4 } : { color: COLORS[i % COLORS.length], width: 1.2 }) }));
  return {
    charts: [{ title: `${title} (day 0 = 1.0)`, xLabel: 'Day', height: 300, log: ctx.opt.log, lines: [{ y: 1 }], series, note }],
    tables: [{
      head: ['Start', 'Price then', 'After 90 days', 'After 1 year', 'After 2 years', 'Lowest shown', 'Highest shown'],
      rows: paths.map((p) => [p.label || p.start, p.base.toLocaleString('en-IE', { maximumFractionDigits: 0 }), ...[90, 365, 730].map((n) => pct(at(p, n))), pct(Math.min(...p.values)), pct(Math.max(...p.values))]),
    }],
  };
}

// starts gives the dates to use: BTC's own, or for ETH its own high or low near each BTC date.
const starts = (a, list, dir) => (a.id === 'btc' ? list : list.map((d) => nearbyExtreme(a.dates, a.values, d, dir)).filter(Boolean));
const paths = (a, list, opts) => list.map((d) => pathFrom(a.dates, a.values, d, opts)).filter(Boolean);
const near = (a, what) => (a.id === 'btc' ? '' : ` ETH ${what}: its own within 180 days of each Bitcoin one.`);

const afterBottom = (ctx) => overlay(ctx, `${ctx.a.name} after each cycle bottom`, paths(ctx.a, starts(ctx.a, BOTTOMS, -1), { maxDays: Number(ctx.opt.n) }), HIND + near(ctx.a, 'bottoms'));
function afterPeak(ctx) {
  let ps = paths(ctx.a, starts(ctx.a, PEAKS, 1), { maxDays: Number(ctx.opt.n) });
  if (ctx.opt.which === 'latest') ps = ps.slice(-1);
  return overlay(ctx, `${ctx.a.name} after ${ctx.opt.which === 'latest' ? 'the latest' : 'each'} cycle peak`, ps, HIND + near(ctx.a, 'peaks'));
}
const afterHalving = (ctx) => overlay(ctx, `${ctx.a.name} after each Bitcoin halving`, paths(ctx.a, HALVINGS, { maxDays: Number(ctx.opt.n) }), 'Halving dates are known in advance; only four have happened.');

async function inception(ctx) {
  const { a } = ctx;
  const list = a.crypto ? await Promise.all(['eth', 'btc'].map(ctx.load)) : [a];
  const ps = list.filter((x) => x.dates.length).map((x) => ({ ...pathFrom(x.dates, x.values, x.dates[0]), label: `${x.name} from ${x.dates[0]}` }));
  return overlay(ctx, `${a.crypto ? 'BTC and ETH' : a.name} since the first stored close`, ps, 'First stored close, not necessarily the first trade.');
}

function spMarkets(kind) {
  return (ctx) => {
    const { a } = ctx;
    const ms = markets(a.dates, a.values).slice(1).filter((m) => m.kind === kind); // the opening stretch began before the data
    const ps = ms.map((m) => ({ ...pathFrom(a.dates, a.values, m.start, { end: m.end }), label: m.start + (m.open ? ' (now)' : '') }));
    const r = overlay(ctx, `S&P 500 during ${kind} markets`, ps, `${kind === 'bear' ? 'Bear: a fall of 20% or more from a closing high, to the lowest close before a 20% rise.' : 'Bull: from a bear-market low to the next high that a 20% fall followed.'} ${HIND}`);
    if (r.tables) r.tables = [{ head: ['Start', 'End', 'Days', 'Change'], rows: ms.map((m, i) => [m.start, m.open ? 'still open' : m.end, ps[i].x[ps[i].x.length - 1], pct(1 + m.change)]), note: `Stored prices start ${a.dates[0]}, part-way through the 1968 to 1970 bear market, so that one is cut short.` }];
    return r;
  };
}

async function inversion(ctx) {
  const { a } = ctx;
  const c = await ctx.history('fred_t10y3m');
  const list = inversions(c.dates, c.values).filter((d) => pathFrom(a.dates, a.values, d));
  const r = overlay(ctx, 'S&P 500 after the yield curve inverts', paths(a, list, { maxDays: Number(ctx.opt.n) }), `Start: first day of 10 or more negative 10-year minus 3-month readings in a row; a new run within 365 days of the last start is ignored. Data from ${c.dates[0]}. ${HIND}`);
  if (r.tables) {
    r.tables.push({ title: 'Fall to the low', head: ['Start', 'Days to the lowest close', 'S&P 500 at that low'], rows: list.map((d) => { const l = lowAfter(a.dates, a.values, d); return [d, l.days + (l.full ? '' : '*'), pct(l.ratio)]; }), note: 'Lowest close in the 730 days after each start. * the 730 days are not over.' });
  }
  return r;
}

const COIN = ['btc', 'eth'];
const v = (id, label, build, assets, controls, tip = TIP) => ({ id, group: 'Cycles', label, build, assets, controls, tip });
export const CYCLE_VIEWS = [
  v('cbottom', 'After cycle bottom', afterBottom, COIN, [LOG, SPAN]),
  v('cpeak', 'After cycle peak', afterPeak, COIN, [LOG, SPAN, { key: 'which', label: 'Peaks', type: 'select', choices: [['all', 'all'], ['latest', 'latest only']], def: 'all' }]),
  v('halving', 'After halving', afterHalving, COIN, [LOG, SPAN]),
  v('inception', 'Since the start', inception, undefined, [LOG], 'Growth since the first stored price. Early prices make later gains look huge.'),
  v('spbear', 'S&P bear markets', spMarkets('bear'), ['spx'], [LOG]),
  v('spbull', 'S&P bull markets', spMarkets('bull'), ['spx'], [LOG]),
  v('inversion', 'After yield curve inversion', inversion, ['spx'], [LOG, SPAN]),
];
