// macro-states.js — the state charts of "More charts" on Growth & Labor (ITC Wave 2, W2-09): a tile map (one square per
// state, no map library), a line for one state, and counts of states over time.

import { makeChart, fetchHistory } from '/chart.js';
import { TILES, yearChange, sahm, claimsChange, perHead, countStates } from '/macro-states-math.js';

const STATES = Object.keys(TILES).sort();

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

async function loadAll(kind) {
  const res = await Promise.allSettled(STATES.map((s) => fetchHistory(`st_${s.toLowerCase()}_${kind}`)));
  const ok = new Map();
  res.forEach((r, i) => { if (r.status === 'fulfilled' && r.value.dates.length) ok.set(STATES[i], r.value); });
  if (!ok.size) throw new Error('no state data yet: it is fetched on Saturdays');
  return ok;
}

const mapOf = (hists, fn) => new Map([...hists].map(([s, h]) => [s, fn(h, s)]).filter(([, h]) => h.dates.length));
const last = (h) => ({ date: h.dates[h.dates.length - 1], value: h.values[h.values.length - 1] });

// tiles draws the map. shade(value) gives 0 to 1. Clicking or pressing a tile picks the state.
function tiles(data, text, shade, onPick) {
  const newest = [...data.values()].map((h) => last(h).date).sort().pop();
  const grid = el('div', 'st-grid');
  for (const s of STATES) {
    const h = data.get(s);
    const v = h ? last(h) : null;
    const b = el('button', 'st-tile');
    b.type = 'button';
    b.style.gridColumn = TILES[s][0] + 1;
    b.style.gridRow = TILES[s][1] + 1;
    b.append(el('span', 'st-code', s), el('span', null, v ? text(v.value) : '–'));
    if (v) b.style.background = `rgba(245,80,110,${(0.08 + 0.72 * Math.max(0, Math.min(1, shade(v.value)))).toFixed(2)})`;
    b.title = v ? `${s}: ${text(v.value)} on ${v.date}${v.date < newest ? ' (older than the others)' : ''}` : `${s}: no data`;
    b.addEventListener('click', () => onPick(s));
    grid.append(b);
  }
  return grid;
}

// mapAndLine: the tile map, and under it the history of the picked state.
function mapAndLine(host, ctx, { title, data, text, shade, lines, note }) {
  const slot = el('div', 'macro-panel');
  const draw = (s) => {
    const h = data.get(s);
    slot.textContent = '';
    if (h) makeChart(slot, { title: `${title}: ${s}`, series: [{ label: s, dates: h.dates, values: h.values }], lines, recessions: ctx.recessions, range: 'max', note });
    else slot.append(el('div', 'macro-note', `${s}: no data.`));
  };
  host.append(el('div', 'macro-note', `Newest value per state, as of ${[...data.values()].map((h) => last(h).date).sort().pop()}. Pick a state for its history.`), tiles(data, text, shade, draw), slot);
  draw('CA');
}

function counted(host, ctx, title, c, note) {
  const slot = el('div', 'macro-panel');
  const n = c.values.length - 1;
  host.append(slot);
  makeChart(slot, { title, series: [{ label: 'States', dates: c.dates, values: c.values }], recessions: ctx.recessions, range: 'max', note: `Newest: ${c.values[n]} of ${c.of[n]} on ${c.dates[n]}. DC counts as a state. Dates with fewer than 40 states are left out. ${note}` });
}

const one = (v) => v.toFixed(1);
const plus = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;

const VIEWS = {
  async unemployment(host, ctx) {
    const data = await loadAll('ur');
    if (!ctx.gone()) mapAndLine(host, ctx, { title: 'Unemployment rate (%)', data, text: one, shade: (v) => (v - 2) / 6 });
  },
  async sahm(host, ctx) {
    const data = mapOf(await loadAll('ur'), sahm);
    if (ctx.gone()) return;
    counted(host, ctx, 'States with the Sahm rule at 0.5 or more', countStates([...data.values()], (v) => v >= 0.5 - 1e-9), 'State figures are noisier than the national one, so some states trigger without a recession.');
    mapAndLine(host, ctx, { title: 'Sahm rule (pct pts)', data, text: (v) => v.toFixed(2), shade: (v) => v, lines: [{ y: 0.5 }] });
  },
  async rising(host, ctx) {
    const data = mapOf(await loadAll('ur'), yearChange);
    if (ctx.gone()) return;
    counted(host, ctx, 'States with unemployment above 12 months ago', countStates([...data.values()], (v) => v > 1e-9), '');
    mapAndLine(host, ctx, { title: 'Unemployment, 12-month change (pct pts)', data, text: plus, shade: (v) => v / 2, lines: [{ y: 0 }] });
  },
  async claimsUp(host, ctx) {
    const data = mapOf(await loadAll('iclaims'), claimsChange);
    if (ctx.gone()) return;
    counted(host, ctx, 'States with initial claims above a year earlier', countStates([...data.values()], (v) => v > 0), '4-week average against 52 weeks earlier. State claims are not seasonally adjusted.');
    mapAndLine(host, ctx, { title: 'Initial claims, year on year (%)', data, text: (v) => `${v > 0 ? '+' : ''}${v.toFixed(0)}%`, shade: (v) => v / 50, lines: [{ y: 0 }] });
  },
  async claimsShare(host, ctx) {
    const [cont, init, pop] = await Promise.all(['cclaims', 'iclaims', 'pop'].map(loadAll));
    if (ctx.gone()) return;
    const bar = el('div', 'pe-controls');
    const kind = el('select');
    kind.setAttribute('aria-label', 'Claims');
    for (const [v, t] of [['cont', 'Continued claims'], ['init', 'Initial claims']]) {
      const o = el('option', null, t);
      o.value = v;
      kind.append(o);
    }
    const lab = el('label', null, 'At or above ');
    const n = el('input');
    Object.assign(n, { type: 'number', min: '0', max: '20', step: '0.1', value: '0.5' });
    lab.append(n, document.createTextNode(' % of population'));
    bar.append(kind, lab);
    const out = el('div');
    host.append(bar, out);
    const draw = () => {
      const lim = Number(n.value);
      out.textContent = '';
      if (n.value === '' || !(lim >= 0)) return void out.append(el('div', 'macro-note', 'Type a percentage of 0 or more.'));
      const data = mapOf(new Map([...(kind.value === 'cont' ? cont : init)].filter(([s]) => pop.has(s))), (h, s) => perHead(h, pop.get(s)));
      const name = kind.value === 'cont' ? 'continued' : 'initial';
      counted(out, ctx, `States with ${name} claims at ${lim}% of population or more`, countStates([...data.values()], (v) => v >= lim), '4-week average over the population of the year before.');
      mapAndLine(out, ctx, { title: `${name[0].toUpperCase()}${name.slice(1)} claims (% of population)`, data, text: (v) => `${v.toFixed(2)}%`, shade: (v) => (lim ? v / (2 * lim) : 0), lines: [{ y: lim }] });
    };
    kind.addEventListener('change', draw);
    n.addEventListener('change', draw);
    draw();
  },
};

export const states = (host, chart, ctx) => VIEWS[chart.view](host, ctx);
