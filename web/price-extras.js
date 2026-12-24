// price-extras.js — price engine views: smaller extras (ITC Wave 1, W1-09).

import { crosses } from '/price-math.js';
import { piCycle, strength, daysSince, cheapest, benford } from '/price-extras-math.js';

const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };
const HEAT = ['#f55070', '#f0805a', '#ffb840', '#c8c860', '#8cc870', '#40c878', '#10c87c'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function pi(ctx) {
  const { a, opt } = ctx;
  const p = piCycle(a.values);
  const s = (label, values, color) => ({ label, dates: a.dates, values, unit: a.unit, color });
  const chart = (title, x, y, up, color) => {
    const cs = crosses(x.values, y.values).filter((c) => c.up === up);
    return { title, log: opt.log, range: 'max', series: [ctx.price(), x, y], markers: cs.map((c) => ({ date: a.dates[c.i], up: !up, color })), note: `Marked: ${cs.map((c) => a.dates[c.i]).join(', ') || 'none'}.` };
  };
  return { charts: [
    chart('BTC: Pi Cycle Top (marked where the 111-day average crosses above the other line)', s('111-day average', p.fast, '#ffb840'), s('2 x 350-day average', p.slow, '#f55070'), true, '#f55070'),
    chart('BTC: Pi Cycle Bottom (marked where the 150-day EMA crosses below the other line)', s('150-day EMA', p.ema150, '#ffb840'), s('0.745 x 471-day average', p.low, '#10c87c'), false, '#10c87c'),
  ] };
}

function maStrength(ctx) {
  const { a, opt } = ctx;
  const st = strength(a.dates, a.values);
  if (st.every((v) => v === null)) return { empty: 'Not enough history: 50 weeks needed.' };
  const from = st.findIndex((v) => v !== null);
  const cut = (xs) => xs.slice(from);
  return { charts: [
    { title: `${a.name}: price coloured by how many averages it is above`, log: opt.log, series: [{ label: `${a.name} (red 0, green 6)`, dates: cut(a.dates), values: cut(a.values), unit: a.unit, color: HEAT[6], pointColors: cut(st).map((v) => HEAT[v]) }] },
    { title: `${a.name}: averages below price (0 to 6)`, height: 150, series: [{ label: 'Count', dates: cut(a.dates), values: cut(st) }], note: 'Averages: 20, 50, 100 and 200 days; 20 and 50 weeks, each taken as it stood that day.' },
  ] };
}

function sinceMove(ctx) {
  const { a, opt } = ctx;
  const up = opt.dir === 'gain';
  const sizes = a.crypto ? [5, 10, 20] : [2, 3, 5];
  const rows = [];
  const series = sizes.map((n) => {
    const values = daysSince(a.dates, a.values, n, up ? 1 : -1);
    const hits = values.filter((v) => v === 0).length;
    const now = values[values.length - 1];
    rows.push([`${up ? '+' : '-'}${n}% or more`, now, hits ? a.dates[values.lastIndexOf(0)] : 'never', hits]);
    return { label: `${n}%`, dates: a.dates, values };
  });
  return {
    charts: [{ title: `${a.name}: calendar days since a one-day ${up ? 'gain' : 'fall'} of at least`, series }],
    tables: [{ head: ['One-day move', 'Days ago', 'Last date', 'Times so far'], rows }],
  };
}

function bestDay(ctx) {
  const { a, today } = ctx;
  const cut = `${Number(today.slice(0, 4)) - 3}${today.slice(4)}`;
  const spans = [['Last 3 years', cut, '#4a9eff'], ['All history', null, '#ffb840']];
  const week = spans.map(([, from]) => cheapest(a.dates, a.values, 'week', from, today));
  const month = spans.map(([, from]) => cheapest(a.dates, a.values, 'month', from, today));
  const use = WEEKDAYS.map((_, k) => k).filter((k) => week[1].slots[k].n > week[1].periods / 20); // no weekend column for markets
  const cell = (v) => (v === null ? null : { text: `${v > 0 ? '+' : ''}${v.toFixed(2)}%`, cls: 'num', bg: v < 0 ? `rgba(16,200,124,${Math.min(-v, 1) * 0.5})` : 'transparent' });
  const x = Array.from({ length: 31 }, (_, i) => i + 1);
  return {
    tables: [{ title: `${a.name}: close against that week's average, by weekday`, head: ['', ...use.map((k) => WEEKDAYS[k]), 'Weeks'], rows: spans.map(([name], i) => [name, ...use.map((k) => cell(week[i].slots[k].mean)), week[i].periods]), note: 'Below zero (green) was cheaper than that week on average. Whole weeks only.' }],
    charts: [{ title: `${a.name}: close against that month's average, by day of the month (%)`, xLabel: 'Day', lines: [{ y: 0 }], series: spans.map(([label, , color], i) => ({ label, x, values: month[i].slots.map((s) => s.mean), unit: '%', color, ...(i ? { pointColors: x.map(() => color) } : { bars: true }) })), note: `Whole months only: ${month[0].periods} in the last 3 years, ${month[1].periods} in all. In a rising market early days look cheap simply because price rose.` }],
  };
}

function firstDigits(ctx) {
  const { a } = ctx;
  const b = benford(a.values);
  const x = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  return { charts: [{ title: `${a.name}: first digit of each daily close (%)`, xLabel: 'Digit', series: [{ label: 'Closes', x, values: b.actual, bars: true, unit: '%' }, { label: "Benford's law", x, values: b.law, unit: '%', color: '#ffb840', pointColors: x.map(() => '#ffb840') }], note: `${a.values.length.toLocaleString('en-IE')} closes from ${a.dates[0]}.` }] };
}

const v = (id, group, label, build, tip, extra) => ({ id, group, label, build, tip, ...extra });
export const EXTRAS_VIEWS = [
  v('strength', 'Trend', 'Moving average strength', maStrength, "How many trend lines price is above. FT's own version.", { controls: [LOG] }),
  v('sincemove', 'Risk', 'Days since a big move', sinceMove, 'How long since a move that big.', { controls: [{ key: 'dir', label: 'Move', type: 'select', choices: [['gain', 'gain'], ['fall', 'fall']], def: 'fall' }] }),
  v('bestday', 'Returns', 'Best day to buy regularly', bestDay, 'Which day has been cheapest on average. The differences are usually tiny.'),
  v('benford', 'Returns', "Benford's law", firstDigits, 'A curiosity about number patterns. Not a signal.'),
  v('pi', 'Cycles', 'Pi Cycle top and bottom', pi, 'A published Bitcoin timing pattern with very few past examples.', { assets: ['btc'], controls: [LOG] }),
];
