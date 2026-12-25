// macro-custom.js — "More charts" that are more than lines over time. Each is (host, chart, ctx); ctx has recessions,
// items(ids), table(ids, list) and gone(), true once another chart was picked.

import { makeChart, fetchHistory } from '/chart.js';
import { renderTable } from '/price-engine.js';
import { states } from '/macro-states.js';
import { shiftDate, valueOn, curveOn, inversionEpisodes, pathOf, nextRecession, daysBetween, recessionStats } from '/macro-custom-math.js';

const COLORS = ['#ffb840', '#10c87c', '#b48cff', '#40d0e0', '#f55070', '#d8a0a0', '#9fb870', '#8894c8', '#c89060', '#70b0a0'];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function select(label, choices, value, onChange) {
  const wrap = el('label', null, `${label} `);
  const s = el('select');
  for (const [v, t] of choices) {
    const o = el('option', null, t);
    o.value = v;
    s.append(o);
  }
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  wrap.append(s);
  return wrap;
}

const num = (v) => (v === null ? null : v.toFixed(2));

// curve: yields by maturity on the newest date, a month and a year earlier, and a date the reader picks.
async function curve(host, chart, ctx) {
  const hists = await Promise.all(chart.series.map(fetchHistory));
  if (ctx.gone()) return;
  const newest = hists.map((h) => h.dates[h.dates.length - 1]).sort().pop();
  const first = hists.map((h) => h.dates[0]).sort()[0];
  const bar = el('div', 'pe-controls');
  const lab = el('label', null, 'Compare with ');
  const pick = el('input');
  pick.type = 'date';
  pick.min = first;
  pick.max = newest;
  lab.append(pick);
  bar.append(lab);
  const out = el('div');
  host.append(bar, out);
  const draw = () => {
    const when = [[newest, 'Newest'], [shiftDate(newest, 1), '1 month earlier'], [shiftDate(newest, 12), '1 year earlier']];
    if (pick.value && pick.validity.valid) when.push([pick.value, 'Picked']);
    const lines = when.map(([d, l], i) => ({ label: `${l} (${d})`, ...curveOn(hists, d), color: ['#4a9eff', '#8e98aa', '#b48cff', '#ffb840'][i], width: i ? 1.4 : 2.4 })).filter((s) => s.x.length);
    out.textContent = '';
    const slot = el('div', 'macro-panel');
    out.append(slot);
    makeChart(slot, { title: `${chart.title} (%)`, xLabel: 'Maturity', xFormat: (v) => (Number.isInteger(v) ? chart.labels[v] || '' : ''), series: lines, recessions: null, note: 'Maturities are evenly spaced, not to scale. A date without data uses the last value of the 7 days before it.' });
    out.append(renderTable({ head: ['Date', ...chart.labels], rows: when.map(([d, l]) => [`${l} (${d})`, ...hists.map((h) => num(valueOn(h, d)))]) }));
  };
  pick.addEventListener('change', draw);
  draw();
}

// inversion: the spread itself, by days since each inversion began (or ended).
async function inversion(host, chart, ctx) {
  const [m3, y2, usrec] = await Promise.all([...chart.series.map(fetchHistory), fetchHistory('fred_usrec')]);
  if (ctx.gone()) return;
  const opt = { which: '3m', span: '730' };
  const out = el('div');
  const bar = el('div', 'pe-controls');
  bar.append(select('Spread', [['3m', '10-year minus 3-month'], ['2y', '10-year minus 2-year']], opt.which, (v) => { opt.which = v; draw(); }), select('Days shown', [['365', '365'], ['730', '730'], ['1460', '1460']], opt.span, (v) => { opt.span = v; draw(); }));
  host.append(bar, out);
  function draw() {
    const h = opt.which === '3m' ? m3 : y2;
    const eps = inversionEpisodes(h).filter((e) => e[chart.from]);
    out.textContent = '';
    const slot = el('div', 'macro-panel');
    out.append(slot);
    makeChart(slot, {
      title: `${chart.title}: the spread (pct pts)`, xLabel: 'Day', recessions: null, lines: [{ y: 0 }],
      series: eps.map((e, i) => ({ label: e[chart.from], ...pathOf(h, e[chart.from], Number(opt.span)), ...(i === eps.length - 1 ? { color: '#4a9eff', width: 2.4 } : { color: COLORS[i % COLORS.length], width: 1.2 }) })),
      note: `Data from ${h.dates[0]}. It starts with 10 negative readings in a row (a new run within 365 days of a start is the same episode) and ends with the first 10 in a row at or above zero.`,
    });
    out.append(renderTable({
      head: ['Inverted', 'Ended', 'Days', 'Lowest spread', 'Next recession began', 'Days from start to recession'],
      rows: inversionEpisodes(h).map((e) => {
        const until = e.end || h.dates[h.dates.length - 1];
        const rec = nextRecession(usrec, e.start);
        const low = h.values.filter((_, i) => h.dates[i] >= e.start && h.dates[i] <= until).reduce((a, b) => Math.min(a, b));
        return [e.start, e.end || 'not yet', daysBetween(e.start, until), num(low), rec || 'none yet', rec ? daysBetween(e.start, rec) : null];
      }),
    }));
  }
  draw();
}

// recessionStats: one row per NBER recession, newest first.
async function pastRecessions(host, chart, ctx) {
  const [usrec, unrate, spx] = await Promise.all(chart.series.map(fetchHistory));
  if (ctx.gone()) return;
  const pc = (v) => (v === null ? null : `${v.toFixed(1)}%`);
  host.append(renderTable({
    head: ['First month', 'Last month', 'Months', 'Rise in unemployment (pct pts)', 'Largest fall in the S&P'],
    rows: recessionStats(usrec, unrate, spx).reverse().map((r) => [r.start.slice(0, 7), r.end ? r.end.slice(0, 7) : 'not over', r.months, r.rise === null ? null : `+${r.rise.toFixed(1)}`, pc(r.fall)]),
    note: 'Unemployment: lowest rate in the year up to the first month, to the highest rate from then until a year after the last month; data from 1948. S&P: largest fall from a high to a later low between a year before the first month and the last month, on monthly averages, without dividends; daily falls are deeper.',
  }));
}

export const CUSTOM = { curve, inversion, recessionStats: pastRecessions, states };
