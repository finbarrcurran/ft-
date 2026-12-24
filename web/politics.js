// politics.js — "Politics and presidential terms" on Macro & Markets > TradFi (ITC Wave 5, W5-02). A picker with no
// overview: nothing is fetched until a chart is chosen. Both parties always get the same rows, columns and order.

import { ASSETS, renderViews } from '/price-engine.js';
import { SPLITS, FEW, monthly, returns, scorecard, sleeves, forward, years, terms, average, changes, after, macro, recessions, summary, groupAt, addMonths, holders, mean } from '/politics-math.js';

const TIP = 'Few examples, many other causes. Not evidence that a party moves markets.';
const WHO = 'A month belongs to whoever held office on its first day.';
const D = '#4a9eff';
const R = '#f55070';
const COLOR = { Democrat: D, Republican: R, 'All Democrat': D, Divided: '#ffb840', 'All Republican': R, 'House D, Senate D': D, 'House D, Senate R': '#40c8c0', 'House R, Senate D': '#ffb840', 'House R, Senate R': R };
const LONG = [{ id: 'spxm', series: 'shiller_price', name: 'S&P 500 since 1928', note: 'Monthly averages (Shiller), price only: swings and falls look smaller than on daily closes.' }, ...ASSETS.map((a) => (a.id === 'spx' ? { ...a, name: 'S&P 500 closes' } : a))];

const SPLIT = { key: 'split', label: 'Group by', type: 'select', def: 'party', choices: Object.entries(SPLITS).map(([k, v]) => [k, v.label]) };
const pct = (v, d = 1) => (v === null || v === undefined ? null : `${v > 0 ? '+' : ''}${v.toFixed(d)}%`);
const num = (v, d = 2) => (v === null || v === undefined ? null : v.toFixed(d));
// row greys every figure when it rests on fewer than FEW observations
const row = (first, n, cells) => [first, ...cells.map((text) => ({ text, cls: n < FEW ? 'num dim' : 'num' }))];
const GREY = `Grey: fewer than ${FEW} separate periods or examples.`;
const monthsOf = (ctx) => monthly(ctx.a.dates, ctx.a.values, ctx.today);
const cashOf = async (ctx) => new Map((await series(ctx, 'fred_fedfunds')).map((x) => [x.m, x.v]));
async function series(ctx, id) {
  const h = await ctx.history(id);
  return monthly(h.dates, h.values, '9999-12');
}
const dateOf = (m) => `${m}-01`;

function coloured(ctx) {
  const ms = monthsOf(ctx);
  const s = ctx.opt.split;
  const rows = ms.map((x) => ({ ...x, g: groupAt(s, dateOf(x.m)) })).filter((x) => x.g);
  let high = 0;
  const falls = rows.map((x) => { high = Math.max(high, x.v); return (x.v / high - 1) * 100; });
  const by = (vals, unit) => SPLITS[s].groups.map((g) => ({ label: g, dates: rows.map((x) => dateOf(x.m)), values: vals.map((v, i) => (rows[i].g === g ? v : null)), color: COLOR[g], unit, gaps: true }));
  const note = `One value a month, coloured by who held office on its first day.`;
  return { charts: [
    { title: `${ctx.a.name}: price by political control`, log: true, range: 'max', series: by(rows.map((x) => x.v), ctx.a.unit), note },
    { title: `${ctx.a.name}: fall from the high by political control (%)`, range: 'max', series: by(falls, '%'), note: 'High: the highest month so far.' },
  ] };
}

function sleeve(ctx) {
  const s = sleeves(monthsOf(ctx), ctx.opt.split);
  return { charts: [{ title: `${ctx.a.name}: 100 invested only while each group held office`, log: true, range: 'max', series: s.map((x) => ({ label: x.group, dates: x.months.map(dateOf), values: x.values, color: COLOR[x.group] })), note: `Flat the rest of the time. The totals depend on how long each group held office. ${WHO}` }] };
}

async function card(ctx) {
  const rows = scorecard(monthsOf(ctx), ctx.opt.split, await cashOf(ctx));
  return { tables: [{ title: `${ctx.a.name}: scorecard`, head: ['', 'Months', 'Share of time', 'Separate periods', 'Per year', 'Against all months', 'Volatility', 'Sharpe', 'z-score'],
    rows: rows.map((x) => row(x.group, x.spells ?? 99, [x.months, pct(x.share, 0).replace('+', ''), x.spells, pct(x.yearly), pct(x.excess), pct(x.vol).replace('+', ''), num(x.sharpe), num(x.z)])),
    note: `${WHO} Volatility: of monthly returns, for a year. Sharpe: return above the Fed funds rate for each unit of volatility, from July 1954. z-score: how far the average month is from all other months, in standard errors; between -2 and +2 is ordinary chance. ${GREY}` }] };
}

function forwards(ctx) {
  const ms = monthsOf(ctx);
  return { tables: [3, 6, 12, 24].map((h) => ({ title: `${ctx.a.name}: over the next ${h} months`, head: ['', 'Average', 'Middle', 'Share that rose', 'Starting months', 'Separate periods'],
    rows: forward(ms, ctx.opt.split, h).map((x) => row(x.group, x.spells, [pct(x.mean), pct(x.median), x.up === null ? null : `${x.up.toFixed(0)}%`, x.n, x.spells])), note: h === 24 ? `Starting months overlap, so they are not separate examples. Office can change hands before the ${h} months are up. ${GREY}` : '' })) };
}

async function annual(ctx) {
  const ys = years(monthsOf(ctx), ctx.opt.split, await cashOf(ctx));
  if (!ys.length) return { empty: 'No full calendar year yet.' };
  const groups = SPLITS[ctx.opt.split].groups;
  const dot = (x, y) => [...ys].sort((a, b) => x(a) - x(b)).reduce((s, v) => { s.x.push(x(v)); s.values.push(y(v)); s.pointColors.push(COLOR[v.g]); return s; }, { label: groups.map((g) => `${g}: ${{ [D]: 'blue', [R]: 'red', '#ffb840': 'amber', '#40c8c0': 'teal' }[COLOR[g]]}`).join(', '), x: [], values: [], pointColors: [], unit: '%', color: '#8a94a6' });
  return {
    tables: [{ title: `${ctx.a.name}: calendar years`, head: ['', 'Years', 'Average', 'Middle', 'Worst', 'Best', 'Share that rose', 'Average Sharpe'], rows: groups.map((g) => { const mine = ys.filter((y) => y.g === g); const s = summary(mine.map((y) => y.r)); const sh = mine.filter((y) => y.sharpe !== null).map((y) => y.sharpe); return row(g, s.n, [s.n, pct(s.mean), pct(s.median), pct(s.low), pct(s.high), s.up === null ? null : `${s.up.toFixed(0)}%`, sh.length ? `${num(mean(sh))} (${sh.length})` : null]); }), note: `A year belongs to whoever held office on 1 July. Sharpe: years since 1955, how many in brackets. ${GREY}` }],
    charts: [
      { title: `${ctx.a.name}: calendar-year return (%)`, xLabel: 'Year', lines: [{ y: 0 }], series: [dot((y) => y.year, (y) => y.r)] },
      { title: `${ctx.a.name}: return (up) against volatility (across), one dot a year (%)`, xLabel: 'Volatility %', xFormat: (v) => Number(v).toFixed(0), lines: [{ y: 0 }], series: [dot((y) => y.vol, (y) => y.r)] },
    ],
  };
}

function spread(ctx) {
  const rows = returns(monthsOf(ctx), ctx.opt.split);
  const x = Array.from({ length: 13 }, (_, i) => -12 + i * 2);
  const bin = (r) => Math.max(0, Math.min(12, Math.round((r + 12) / 2)));
  const groups = SPLITS[ctx.opt.split].groups;
  return {
    charts: [{ title: `${ctx.a.name}: how often each monthly return came up (% of months)`, xLabel: 'Monthly return %', series: groups.map((g) => { const mine = rows.filter((r) => r.g === g); const c = x.map(() => 0); mine.forEach((r) => { c[bin(r.r)] += 100 / mine.length; }); return { label: g, x, values: c, unit: '%', color: COLOR[g] }; }), note: 'Steps of 2 points; the end points hold everything beyond them.' }],
    tables: [{ head: ['', 'Months', 'Average', 'Middle', 'Worst', 'Best', 'Share that rose'], rows: groups.map((g) => { const s = summary(rows.filter((r) => r.g === g).map((r) => r.r)); return row(g, s.n, [s.n, pct(s.mean, 2), pct(s.median, 2), pct(s.low), pct(s.high), s.up === null ? null : `${s.up.toFixed(0)}%`]); }), note: `${WHO} ${GREY}` }],
  };
}

function cycle(ctx) {
  const ys = years(monthsOf(ctx), 'party');
  const NAMES = ['1: inauguration', '2: mid-term election', '3: year before the vote', '4: presidential election'];
  const line = (name, xs) => { const s = summary(xs.map((y) => y.r)); return row(name, s.n, [s.n, pct(s.mean), pct(s.median), s.up === null ? null : `${s.up.toFixed(0)}%`, pct(s.low), pct(s.high)]); };
  return { tables: ['All', 'Democrat', 'Republican'].map((p) => ({ title: `${ctx.a.name}: by year of the term, ${p === 'All' ? 'all presidents' : `${p} president`}`, head: ['Year of the term', 'Years', 'Average', 'Middle', 'Share that rose', 'Worst', 'Best'], rows: NAMES.map((n, i) => line(n, ys.filter((y) => y.term === i + 1 && (p === 'All' || y.party === p)))), note: p === 'Republican' ? `Calendar years. ${GREY}` : '' })) };
}

async function paths(ctx) {
  const ts = terms(monthsOf(ctx), await cashOf(ctx));
  const done = ts.filter((t) => t.done);
  const x = Array.from({ length: 49 }, (_, i) => i);
  const avg = (p) => { const mine = done.filter((t) => t.party === p); return { label: `${p} average (${mine.length} terms)`, x, values: average(mine.map((t) => t.path), 49), color: COLOR[p] }; };
  const now = ts[ts.length - 1];
  const live = now && !now.done ? [{ label: `${now.name} since ${now.year}`, x: now.path.map((_, i) => i), values: now.path, color: '#ffb840' }] : [];
  return {
    charts: [{ title: `${ctx.a.name}: path of a presidential term (month before inauguration = 100)`, xLabel: 'Month', lines: [{ y: 100 }], series: [avg('Democrat'), avg('Republican'), ...live], note: 'Averages of finished four-year terms.' }],
    tables: [{ title: 'Every term', head: ['Term', 'President', 'Party', 'Party changed', 'First 12 months', 'Whole term', 'Sharpe', 'White House and Congress at the start'], rows: ts.slice().reverse().map((t) => [String(t.year), t.name, { text: t.party, cls: '' }, { text: t.changed ? 'yes' : 'no', cls: '' }, pct(t.path.length > 12 ? t.path[12] - 100 : null), t.done ? pct(t.path[48] - 100) : `${pct(t.path[t.path.length - 1] - 100)} so far`, num(t.sharpe), { text: t.control, cls: '' }]), note: 'The president on inauguration day; the term counts on if a vice-president took over. Sharpe needs 24 months with a Fed funds rate (from July 1954).' },
      { title: 'Finished terms: Sharpe', head: ['', 'Terms', 'Average', 'Middle'], rows: ['Democrat', 'Republican'].map((p) => { const s = summary(done.filter((t) => t.party === p && t.sharpe !== null).map((t) => t.sharpe)); return row(p, s.n, [s.n, num(s.mean), num(s.median)]); }), note: GREY }],
  };
}

function inaugurations(ctx) {
  const ts = terms(monthsOf(ctx)).filter((t) => t.around.every((v) => v !== null));
  const x = Array.from({ length: 25 }, (_, i) => i - 12);
  const set = (label, mine, color) => ({ label: `${label} (${mine.length})`, x, values: average(mine.map((t) => t.around), 25), color });
  const kinds = [['New party', ts.filter((t) => t.changed)], ['Same party', ts.filter((t) => !t.changed)], ['To a Democrat', ts.filter((t) => t.changed && t.party === 'Democrat')], ['To a Republican', ts.filter((t) => t.changed && t.party === 'Republican')]];
  return {
    charts: [{ title: `${ctx.a.name}: a year either side of inauguration (month before it = 100)`, xLabel: 'Month', lines: [{ y: 100 }], series: [set('New party', kinds[0][1], '#ffb840'), set('Same party', kinds[1][1], '#8a94a6')], note: 'Averages. How many are in brackets.' }],
    tables: [{ title: 'Return in the first 12 months', head: ['', 'Inaugurations', 'Average', 'Middle', 'Worst', 'Best', 'Share that rose'], rows: kinds.map(([n, mine]) => { const s = summary(mine.map((t) => t.around[24] - 100)); return row(n, s.n, [s.n, pct(s.mean), pct(s.median), pct(s.low), pct(s.high), s.up === null ? null : `${s.up.toFixed(0)}%`]); }), note: GREY }],
  };
}

function handovers(ctx) {
  const ms = monthsOf(ctx);
  const cs = changes(ctx.opt.what);
  const H = [3, 6, 12, 24];
  const got = cs.map((c) => ({ ...c, r: H.map((h) => after(ms, c.date, h)) }));
  const kinds = [...new Set(cs.map((c) => c.to))].sort();
  const line = (name, mine) => { const per = H.map((_, i) => summary(mine.map((c) => c.r[i]).filter((v) => v !== null))); return [name, ...per.map((s) => ({ text: s.n ? `${pct(s.mean)} (${s.n})` : null, cls: s.n < FEW ? 'num dim' : 'num' }))]; };
  return { tables: [
    { title: `${ctx.a.name}: average return after control changed`, head: ['Changed to', ...H.map((h) => `Next ${h} months`)], rows: [...kinds.map((k) => line(k, got.filter((c) => c.to === k))), line('Any change', got)], note: `Number of changes in brackets. ${GREY}` },
    { title: 'Every change', head: ['Date', 'From', 'To', ...H.map((h) => `Next ${h} months`)], rows: got.slice().reverse().map((c) => [c.date, { text: c.from, cls: '' }, { text: c.to, cls: '' }, ...c.r.map((v) => pct(v))]), note: 'Measured from the last full month before the change. Dated by the day in office, not election day.' },
  ] };
}

function chambers(ctx) {
  const ms = monthsOf(ctx);
  const rs = returns(ms, 'congress').map((x) => ({ ...x, h: holders(dateOf(x.m)) }));
  const cell = (mine) => {
    const p = mine.length ? (mine.reduce((s, x) => s * (1 + x.r / 100), 1) ** (12 / mine.length) - 1) * 100 : null;
    const n = mine.filter((x, i) => !i || mine[i - 1].m !== addMonths(x.m, -1)).length;
    return { text: p === null ? 'never' : `${pct(p)} (${mine.length} m, ${n})`, cls: n < FEW ? 'num dim' : 'num', bg: p === null || n < FEW ? 'transparent' : p > 0 ? `rgba(16,200,124,${Math.min(p / 25, 0.5)})` : `rgba(245,80,112,${Math.min(-p / 25, 0.5)})` };
  };
  return { tables: [{ title: `${ctx.a.name}: return per year by who held each chamber`, head: ['', 'Any president', 'Democratic president', 'Republican president'], rows: ['D', 'R'].flatMap((h) => ['D', 'R'].map((s) => { const mine = rs.filter((x) => x.h.house === h && x.h.senate === s); return [`House ${h}, Senate ${s}`, cell(mine), cell(mine.filter((x) => x.h.president === 'D')), cell(mine.filter((x) => x.h.president === 'R'))]; })), note: `In brackets: months, and separate periods. ${WHO} ${GREY}` }] };
}

const MACRO = [['Unemployment rate (%)', 'fred_unrate'], ['Federal funds rate (%)', 'fred_fedfunds'], ['10-year Treasury yield (%)', 'shiller_gs10'], ['CPI inflation (% a year)', 'd_cpi_yoy_pct'], ['Real GDP growth (% a year, quarterly)', 'd_gdp_yoy_pct']];
async function backdrop(ctx) {
  const all = await Promise.all(MACRO.map(([, id]) => series(ctx, id)));
  return { tables: MACRO.map(([name], i) => ({ title: name, head: ['', 'Average', 'Average change in 12 months (points)', i === 4 ? 'Quarters' : 'Months', 'Separate periods'], rows: macro(all[i], ctx.opt.split).map((x) => row(x.group, x.spells, [num(x.level), num(x.change), x.n, x.spells])), note: `From ${all[i][0].m}. ${i === MACRO.length - 1 ? `${WHO} Policy works with long delays, and presidents inherit the economy they start with. ${GREY}` : ''}`.trim() })) };
}

const CONDITIONS = { joblessUp: ['Unemployment higher than a year earlier', 'fred_unrate', (v, y) => v > y], joblessDown: ['Unemployment same or lower than a year earlier', 'fred_unrate', (v, y) => v <= y], inflationHigh: ['CPI inflation above 3%', 'd_cpi_yoy_pct', (v) => v > 3], inflationLow: ['CPI inflation 3% or less', 'd_cpi_yoy_pct', (v) => v <= 3], ratesUp: ['Fed funds rate higher than a year earlier', 'fred_fedfunds', (v, y) => v > y], ratesDown: ['Fed funds rate same or lower than a year earlier', 'fred_fedfunds', (v, y) => v <= y] };
async function conditioned(ctx) {
  const [label, id, test] = CONDITIONS[ctx.opt.when];
  const at = new Map((await series(ctx, id)).map((x) => [x.m, x.v]));
  // the figure for the month before: the one published by then
  const keep = (m) => { const v = at.get(addMonths(m, -1)); const y = at.get(addMonths(m, -13)); return v !== undefined && y !== undefined && test(v, y); };
  return { tables: [6, 12].map((h) => ({ title: `${ctx.a.name}: next ${h} months, starting with ${label[0] === 'C' ? label : label[0].toLowerCase() + label.slice(1)}`, head: ['', 'Average', 'Middle', 'Share that rose', 'Starting months', 'Separate periods'], rows: forward(monthsOf(ctx), ctx.opt.split, h, keep).map((x) => row(x.group, x.spells, [pct(x.mean), pct(x.median), x.up === null ? null : `${x.up.toFixed(0)}%`, x.n, x.spells])), note: h === 12 ? `Uses the month before's figure, as revised since. ${GREY}` : '' })) };
}

async function slumps(ctx) {
  const rs = recessions(await series(ctx, 'fred_usrec'), monthsOf(ctx));
  const count = (f) => rs.filter(f).length;
  return { tables: [
    { title: 'Recessions by the year of the term they started in', head: ['', 'Year 1', 'Year 2', 'Year 3', 'Year 4', 'All'], rows: ['Democrat', 'Republican', 'Both'].map((p) => [p, ...[1, 2, 3, 4].map((t) => count((r) => (p === 'Both' || r.party === p) && r.term === t)), count((r) => p === 'Both' || r.party === p)]), note: 'Counts, since 1928. Party: the president when it started. Most causes lie outside the White House.' },
    { title: `Every recession and ${ctx.a.name}`, head: ['Started', 'Ended', 'Months', 'President', 'Party', 'Year of term', 'Largest fall', 'Months to recover'], rows: rs.slice().reverse().map((r) => [r.start, { text: r.open ? 'not yet' : r.end, cls: '' }, r.months, { text: r.name, cls: '' }, { text: r.party, cls: '' }, r.term, pct(r.fall), r.fall === null ? null : r.back === null ? 'not yet' : r.back]), note: 'Dates: NBER, known only months later. Largest fall: lowest month in the recession against the highest of the 12 months before it. Recovery: from the last month of recession until that high was reached again; 0 means it already had been. Blank: no prices that far back.' },
  ] };
}

const v = (id, group, label, build, ...controls) => ({ id, group, label, build, tip: TIP, controls });
const GROUPS = ['Who held office', 'Presidential terms', 'Congress', 'Economy'];
export const POLITICS_VIEWS = [
  v('polprice', GROUPS[0], 'Price and falls by political control', coloured, SPLIT),
  v('polsleeve', GROUPS[0], 'Invested only while each group held office', sleeve, SPLIT),
  v('polcard', GROUPS[0], 'Scorecard: return, volatility, Sharpe, z-score, time in office', card, SPLIT),
  v('polfwd', GROUPS[0], 'Forward returns', forwards, SPLIT),
  v('polyear', GROUPS[0], 'Calendar years: return, Sharpe, volatility', annual, SPLIT),
  v('poldist', GROUPS[0], 'Spread of monthly returns', spread, SPLIT),
  v('polcycle', GROUPS[1], 'Returns by year of the term', cycle),
  v('polterm', GROUPS[1], 'Path and Sharpe of each term', paths),
  v('polinaug', GROUPS[1], 'Around inauguration, and when the party changes', inaugurations),
  v('polcong', GROUPS[2], 'House and Senate table', chambers),
  v('polchange', GROUPS[2], 'After control changes hands', handovers, { key: 'what', label: 'What changed', type: 'select', def: 'control', choices: [['control', 'White House and Congress together'], ['president', "President's party"], ['house', 'House'], ['senate', 'Senate']] }),
  v('polmacro', GROUPS[3], 'Jobs, rates, growth and inflation', backdrop, SPLIT),
  v('polcond', GROUPS[3], 'Forward returns by starting conditions', conditioned, { key: 'when', label: 'Starting with', type: 'select', def: 'joblessUp', choices: Object.entries(CONDITIONS).map(([k, x]) => [k, x[0]]) }, SPLIT),
  v('polrec', GROUPS[3], 'Recessions: when, how long, fall and recovery', slumps),
];

export function renderPolitics(host) {
  return renderViews(host, { title: 'Politics and presidential terms', views: POLITICS_VIEWS, groups: GROUPS, overview: `Choose a chart (${POLITICS_VIEWS.length})`, assets: LONG, asset: 'spxm', shade: true });
}
