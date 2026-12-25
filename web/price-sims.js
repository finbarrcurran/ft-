// price-sims.js — price engine views: what a plan would have done (ITC Wave 5, W5-01). Nothing here suggests a level or
// looks for the best setting.

import { commonCloses } from '/price-momentum-math.js';
import { dca, exit, levels, versus } from '/price-sims-math.js';

const NOTE = 'No fees, tax or dividends. Past results, not a forecast.';
const today = new Date().toISOString().slice(0, 10);
const back = (years) => `${Number(today.slice(0, 4)) - years}-01-01`;
const money = (v) => v.toLocaleString('en-IE', { maximumFractionDigits: v < 100 ? 2 : 0 });
const units = (v) => v.toLocaleString('en-IE', { maximumSignificantDigits: 5 });
const pct = (v) => (v === null ? null : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
const date = (key, label, def) => ({ key, label, type: 'date', def });
const AMOUNT = { key: 'amount', label: 'Amount each time (USD)', type: 'number', min: 1, def: 100 };
const FROM = date('from', 'From', back(4));
const TO = date('to', 'To', today);
const late = (a, from) => (a.dates[0] > from ? `Prices here start on ${a.dates[0]}.` : '');

function regular(ctx) {
  const { a, opt } = ctx;
  const r = dca(a.dates, a.values, opt);
  if (!r) return { empty: 'Nothing was bought: check the dates and the amount.' };
  const end = r.value.length - 1;
  const row = (name, n, value, worst) => [name, units(n), money(r.total / n), money(r.total), money(value), pct((value / r.total - 1) * 100), pct(worst)];
  return {
    charts: [{ title: `${a.name}: ${opt.every === 'week' ? 'weekly' : 'monthly'} buys against paying it all on day one (USD)`, range: 'max', series: [
      { label: 'Regular buys', dates: r.dates, values: r.value, unit: 'USD' },
      { label: 'All on day one', dates: r.dates, values: r.lump, unit: 'USD' },
      { label: 'Paid in so far', dates: r.dates, values: r.cost, unit: 'USD', color: '#8a94a6' }], note: `${late(a, opt.from)} ${NOTE}`.trim() }],
    tables: [{ head: ['', 'Units', 'Average price', 'Paid in', `Value on ${r.dates[end]}`, 'Result', 'Largest fall'], rows: [row(`${r.buys} regular buys`, r.units, r.value[end], r.worst), row('All on day one', r.lumpUnits, r.lump[end], r.lumpWorst)],
      note: 'Largest fall: of value for each dollar paid in, from its high. Buying on day one puts all the money at risk for longer.' }],
  };
}

function selling(ctx) {
  const { a, opt } = ctx;
  const at = levels(opt.levels);
  if (!at.length) return { empty: 'Type one or more levels to sell at, separated by spaces.' };
  const multiple = opt.kind === 'multiple';
  const r = exit(a.dates, a.values, { ...opt, at, multiple });
  if (!r) return { empty: 'Nothing was bought: check the dates, the amount and the share to sell.' };
  const end = r.plan.length - 1;
  return {
    charts: [{ title: `${a.name}: selling in steps against holding (USD)`, range: 'max', series: [
      { label: 'Selling in steps (with cash)', dates: r.dates, values: r.plan, unit: 'USD' }, { label: 'Holding', dates: r.dates, values: r.hold, unit: 'USD' }],
    markers: [...new Set(r.targets.filter((t) => t.date).map((t) => t.date))].sort().map((d) => ({ date: d, up: false, color: '#ffb840' })), note: `${late(a, opt.from)} Triangle: a sale. ${NOTE}`.trim() }],
    tables: [
      { head: ['', `Value on ${r.dates[end]}`, 'Result', 'Of which cash', 'Units left'], rows: [['Selling in steps', money(r.plan[end]), pct((r.plan[end] / r.paid - 1) * 100), money(r.cash), units(r.left)], ['Holding', money(r.hold[end]), pct((r.hold[end] / r.paid - 1) * 100), money(0), units(r.bought)]], note: `Paid in: ${money(r.paid)} at an average of ${money(r.average)}. Cash earns nothing here.` },
      { title: 'Sales', head: ['Level', 'Price needed', 'First reached', 'Close', 'Units sold', 'Money received'], rows: r.targets.map((t) => [multiple ? `${t.level}x cost` : money(t.level), money(t.price), t.date || 'not reached', t.date ? money(t.close) : null, t.date ? units(t.sold) : null, t.date ? money(t.got) : null]), note: 'Watched from the close after the last buy. A level already passed by then is sold at that first close.' },
    ],
  };
}

async function beat(ctx) {
  const { a, opt } = ctx;
  if (opt.other === a.id) return { empty: `Choose a benchmark other than ${a.name}.` };
  const b = await ctx.load(opt.other);
  const r = versus(commonCloses(a, b), opt.from, opt.to);
  if (!r) return { empty: 'No shared prices between these dates.' };
  const gap = r.a.total - r.b.total;
  const row = (name, x) => [name, pct(x.total), pct(x.yearly)];
  return {
    charts: [{ title: `${a.name} against ${b.name}, both 100 on ${r.dates[0]}`, range: 'max', log: opt.log, series: [{ label: a.name, dates: r.dates, values: r.a.path }, { label: b.name, dates: r.dates, values: r.b.path }], note: `Only days both have a price. ${b.note || ''} ${NOTE}`.replace('  ', ' ') }],
    tables: [{ title: gap === 0 ? 'They matched' : `${a.name} ${gap > 0 ? 'beat' : 'did not beat'} ${b.name}`, head: ['', 'Total', 'Per year'], rows: [row(a.name, r.a), row(b.name, r.b)], note: `${r.dates[0]} to ${r.dates[r.dates.length - 1]}. Per year is left blank under one year.` }],
  };
}

const OTHERS = [['spx', 'S&P 500'], ['ndx', 'Nasdaq-100'], ['rut', 'Russell 2000'], ['btc', 'BTC'], ['eth', 'ETH'], ['gold', 'Gold'], ['wti', 'WTI'], ['dxy', 'DXY']];
export const SIM_VIEWS = [
  { id: 'simdca', group: 'Simulators', label: 'Regular buying (DCA)', build: regular, tip: 'What buying a fixed amount on a schedule would have done.', controls: [AMOUNT, { key: 'every', label: 'Every', type: 'select', def: 'month', choices: ['week', 'month'] }, FROM, TO] },
  { id: 'simexit', group: 'Simulators', label: 'Selling in steps', build: selling, tip: 'What selling part of a holding at your own levels would have done.', controls: [
    { ...AMOUNT, label: 'Buy (USD)', def: 1000 }, { key: 'every', label: 'Bought', type: 'select', def: 'once', choices: [['once', 'once'], ['week', 'every week'], ['month', 'every month']] }, FROM, date('buyTo', 'Stop buying (if regular)', back(3)), TO,
    { key: 'pct', label: 'Sell % of what is left', type: 'number', min: 1, def: 25 }, { key: 'kind', label: 'Levels are', type: 'select', def: 'multiple', choices: [['multiple', 'multiples of average cost'], ['price', 'prices']] }, { key: 'levels', label: 'Sell at', type: 'text', def: '' }] },
  { id: 'simbeat', group: 'Simulators', label: 'Did it beat the benchmark?', build: beat, tip: 'Two assets over the same dates.', controls: [{ key: 'other', label: 'Against', type: 'select', def: 'spx', choices: OTHERS }, FROM, TO, { key: 'log', label: 'Log scale', type: 'toggle', def: false }] },
];
