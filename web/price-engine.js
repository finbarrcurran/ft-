// price-engine.js — one chart block for eight assets, used twice: Crypto Indicators > Price & Risk (opens on BTC) and
// Macro & Markets > TradFi (opens on the S&P 500). ITC Wave 1.
//
// Everything is worked out in the browser from stored closes; nothing is stored or scored here. A package adds charts by
// putting its views in its own file and adding one line to VIEWS.
//
// A view: { id, group, label, tip, main?, assets?, controls?, build(ctx) }. build may be async and returns
//   { charts: [makeChart cfg], tables: [{ title, head, rows, note }], note } or { empty: 'why there is nothing to show' }.
// ctx: { a: {id,name,dates,values,unit,crypto}, assets, load(id), history(seriesId), opt, today, weekly(), price() }.

import { makeChart, fetchHistory, PERSONAL_LABEL, SHADOW_LABEL } from '/chart.js';
import { weekly } from '/price-math.js';
import { TREND_VIEWS } from '/price-trend.js';
// momentum views
import { MOMENTUM_VIEWS } from '/price-momentum.js';
// regression views
import { REGRESSION_VIEWS } from '/price-regression.js';
// returns views
import { RETURNS_VIEWS } from '/price-returns.js';
// cycles views
import { CYCLE_VIEWS } from '/price-cycles.js';
// extras views
import { EXTRAS_VIEWS } from '/price-extras.js';
// simulator views
import { SIM_VIEWS } from '/price-sims.js';

export const ASSETS = [
  { id: 'btc', series: 'cm_btc_price_usd', name: 'BTC', crypto: true },
  { id: 'eth', series: 'cm_eth_price_usd', name: 'ETH', crypto: true },
  { id: 'spx', series: 'yh_spx', name: 'S&P 500' },
  { id: 'ndx', series: 'yh_ndx', name: 'Nasdaq-100' },
  { id: 'rut', series: 'yh_rut', name: 'Russell 2000' },
  { id: 'gold', series: 'yh_gold', name: 'Gold', note: 'Futures series: roll gaps make long-run returns approximate.' },
  { id: 'wti', series: 'yh_wti', name: 'WTI', note: 'Futures series: roll gaps make long-run returns approximate. 2020-04-20 (a negative close) is left out.' },
  { id: 'dxy', series: 'yh_dxy', name: 'DXY' },
];

export const VIEWS = [
  ...TREND_VIEWS,
  // momentum
  ...MOMENTUM_VIEWS,
  // regression
  ...REGRESSION_VIEWS,
  // returns
  ...RETURNS_VIEWS,
  // cycles
  ...CYCLE_VIEWS,
  // extras
  ...EXTRAS_VIEWS,
  // simulators
  ...SIM_VIEWS,
];

const GROUPS = ['Trend', 'Momentum', 'Risk', 'Returns', 'Cycles', 'Simulators'];
const DEFAULT = 'default';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// loadAsset returns closes only: a zero or negative close (WTI, 2020-04-20) is dropped, as it has no log and no return.
export async function loadAsset(id, list = ASSETS) {
  const as = list.find((x) => x.id === id);
  const h = await fetchHistory(as.series);
  const keep = h.values.map((v) => v > 0);
  const ok = keep.every(Boolean);
  return {
    ...as,
    unit: h.unit,
    dates: ok ? h.dates : h.dates.filter((_, i) => keep[i]),
    values: ok ? h.values : h.values.filter((_, i) => keep[i]),
  };
}

export function renderTable(t) {
  const box = el('div', 'pe-table');
  if (t.title) box.append(el('h4', null, t.title));
  const wrap = el('div', 'macro-table-wrap');
  const table = el('table', 'macro-table');
  const head = el('tr');
  for (const h of t.head) head.append(el('th', null, h));
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  for (const row of t.rows) {
    const tr = el('tr');
    row.forEach((c, i) => {
      const cell = c !== null && typeof c === 'object' ? c : { text: c };
      const td = el('td', cell.cls ?? (i ? 'num' : null), cell.text === null || cell.text === undefined ? '–' : String(cell.text));
      if (cell.bg) td.style.background = cell.bg;
      tr.append(td);
    });
    body.append(tr);
  }
  table.append(thead, body);
  wrap.append(table);
  const notes = [t.note, `${SHADOW_LABEL}.`, PERSONAL_LABEL].filter(Boolean).join(' ');
  box.append(wrap, el('div', 'macro-note', notes));
  return box;
}

function renderControls(view, opt, onChange) {
  const box = el('div', 'pe-controls');
  for (const c of view.controls || []) {
    const lab = el('label', 'pe-control');
    if (c.type === 'toggle') {
      const i = el('input');
      i.type = 'checkbox';
      i.checked = !!opt[c.key];
      i.addEventListener('change', () => { opt[c.key] = i.checked; onChange(); });
      lab.append(i, document.createTextNode(c.label));
    } else if (c.type === 'number' || c.type === 'date' || c.type === 'text') {
      const i = el('input');
      i.type = c.type;
      if (c.min !== undefined) i.min = c.min;
      i.value = opt[c.key];
      i.addEventListener('change', () => { opt[c.key] = c.type === 'number' ? Number(i.value) : i.value; onChange(); });
      lab.append(document.createTextNode(c.label), i);
    } else {
      const s = el('select');
      for (const ch of typeof c.choices === 'function' ? c.choices() : c.choices) {
        const [v, text] = Array.isArray(ch) ? ch : [ch, ch];
        const o = el('option', null, text);
        o.value = v;
        s.append(o);
      }
      s.value = opt[c.key];
      s.addEventListener('change', () => { opt[c.key] = s.value; onChange(); });
      lab.append(document.createTextNode(c.label), s);
    }
    box.append(lab);
  }
  return box;
}

/** renderPriceEngine(host, { asset }) draws the price block into host, opening on asset. */
export function renderPriceEngine(host, { asset = 'btc' } = {}) {
  return renderViews(host, { title: 'Price charts', views: VIEWS, groups: GROUPS, assets: ASSETS, asset, shade: true, overview: 'Overview: price, fall from the high, RSI' });
}

/**
 * renderViews(host, opts) is the block itself, usable without an asset picker (leave assets out: ctx.a is then empty).
 * shade: recession shading on every dated chart (never on a crypto asset). Views marked main are the overview; the rest load only when picked.
 */
export async function renderViews(host, { title, views, groups, overview, assets = [], asset = null, shade = false }) {
  const root = el('section', 'pe-root');
  root.append(el('h3', 'pe-title', title));
  const bar = el('div', 'pe-bar');
  const picks = el('div', 'pe-assets');
  const sel = el('select', 'pe-view');
  sel.setAttribute('aria-label', `${title}: chart`);
  if (assets.length) bar.append(picks);
  bar.append(sel);
  const body = el('div', 'pe-body');
  root.append(bar, body);
  host.append(root);

  const state = { asset, view: DEFAULT, opts: {} };
  const live = []; // charts on screen, destroyed before they are replaced
  let run = 0;

  const usable = () => views.filter((v) => !v.assets || v.assets.includes(state.asset));
  function fillViews() {
    sel.textContent = '';
    const o = el('option', null, overview);
    o.value = DEFAULT;
    sel.append(o);
    for (const g of groups) {
      const vs = usable().filter((v) => v.group === g);
      if (!vs.length) continue;
      const og = el('optgroup');
      og.label = g;
      for (const v of vs) {
        const op = el('option', null, v.label);
        op.value = v.id;
        og.append(op);
      }
      sel.append(og);
    }
    if (state.view !== DEFAULT && !usable().some((v) => v.id === state.view)) state.view = DEFAULT;
    sel.value = state.view;
  }

  async function drawView(slot, view, a) {
    const opt = (state.opts[view.id] ||= Object.fromEntries((view.controls || []).map((c) => [c.key, c.def])));
    const today = new Date().toISOString().slice(0, 10);
    let wk = null;
    const out = el('div');
    slot.append(el('div', 'pe-tip', view.tip), renderControls(view, opt, () => redraw()), out);
    let turn = 0;
    const mineCharts = [];
    live.push(mineCharts);
    async function redraw() {
      const mine = ++turn;
      const ctx = {
        a, opt, today, assets, load: loadAsset, history: fetchHistory,
        weekly: () => (wk ||= weekly(a.dates, a.values, today)),
        price: (extra = {}) => ({ label: a.name, dates: a.dates, values: a.values, unit: a.unit, ...extra }),
      };
      let r;
      try {
        r = await view.build(ctx);
      } catch (e) {
        r = { error: `${view.label}: ${e.message}` };
      }
      const rec = shade && !a.crypto ? await fetchHistory('fred_usrec').catch(() => null) : null;
      if (mine !== turn || !out.isConnected) return;
      while (mineCharts.length) mineCharts.pop().destroy();
      out.textContent = '';
      if (r.error) out.append(el('div', 'macro-error', r.error));
      if (r.empty) out.append(el('div', 'chart-empty', r.empty));
      for (const cfg of r.charts || []) {
        const c = el('div');
        out.append(c);
        const span = !a.id ? '' : a.crypto ? 'Daily windows count calendar days.' : 'Daily windows count trading days.';
        const prov = (cfg.series || []).some((s) => s.provisionalLast) ? cfg.provisionalNote || 'Hollow ring: the current week is not finished.' : '';
        mineCharts.push(makeChart(c, { ranges: ['1y', '3y', '5y', 'max'], range: '5y', recessions: rec, ...cfg, note: [cfg.note, a.note, prov, span].filter(Boolean).join(' ') }));
      }
      for (const t of r.tables || []) out.append(renderTable(t));
      if (r.note) out.append(el('div', 'macro-note', r.note));
    }
    await redraw();
  }

  async function draw() {
    const mine = ++run;
    for (const b of picks.children) b.classList.toggle('active', b.dataset.id === state.asset);
    fillViews();
    for (const cs of live.splice(0)) for (const c of cs) c.destroy();
    body.textContent = '';
    const list = state.view === DEFAULT ? usable().filter((v) => v.main) : usable().filter((v) => v.id === state.view);
    if (!list.length) return; // a block without an overview fetches nothing until a chart is picked
    body.append(el('div', 'empty', 'loading…'));
    let a = {};
    try {
      if (state.asset) a = await loadAsset(state.asset, assets);
    } catch (e) {
      if (mine !== run) return;
      body.textContent = '';
      body.append(el('div', 'macro-error', `No stored prices for this asset yet (${e.message}).`));
      return;
    }
    if (mine !== run) return;
    body.textContent = '';
    if (state.asset && !a.dates.length) {
      body.append(el('div', 'chart-empty', 'No stored prices yet: they arrive with the next nightly run.'));
      return;
    }
    for (const v of list) {
      const slot = el('div', 'pe-slot');
      body.append(slot);
      await drawView(slot, v, a);
      if (mine !== run) return;
    }
  }

  for (const as of assets) {
    const b = el('button', 'pe-asset', as.name);
    b.type = 'button';
    b.dataset.id = as.id;
    b.addEventListener('click', () => { state.asset = as.id; draw(); });
    picks.append(b);
  }
  sel.addEventListener('change', () => { state.view = sel.value; draw(); });
  await draw();
}
