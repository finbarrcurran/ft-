// macro-more.js — the "More charts" picker of a Macro & Markets sub-tab. The list is macro-charts.js; nothing is fetched
// until a chart is picked.

import { makeChart, fetchHistory, seriesFor } from '/chart.js';
import { applyTransform, minusSeries } from '/chartmath.js';
import { CHARTS } from '/macro-charts.js';
import { CRYPTO_CHARTS } from '/crypto-charts.js';
import { INTL_CHARTS, periodOf } from '/intl-charts.js';
import { CUSTOM } from '/macro-custom.js';
import { CRYPTO_CUSTOM } from '/crypto-custom.js';
import { world } from '/macro-world.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** items(ids) is the series list for these ids: newest figure, dates and freshness, no history. */
export async function items(ids) {
  const r = await fetch(`/api/series?ids=${ids.map(encodeURIComponent).join(',')}`, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`series list: HTTP ${r.status}`);
  return new Map(((await r.json()).series || []).map((s) => [s.id, s]));
}

async function plain(host, chart, ctx) {
  const specs = chart.series.map((s) => (typeof s === 'string' ? { id: s } : s));
  const ids = [...new Set(specs.flatMap((s) => [s.id, s.minus].filter(Boolean)))];
  const load = async (s) => (s.minus ? minusSeries(...(await Promise.all([fetchHistory(s.id), fetchHistory(s.minus)]))) : fetchHistory(s.id));
  const [hist, list] = await Promise.all([Promise.all(specs.map(load)), items(ids)]);
  if (ctx.gone()) return;
  if (chart.intl) {
    // each economy's line says how far it goes; one that missed two releases is grey
    specs.forEach((s, i) => {
      const p = periodOf(list.get(s.id));
      specs[i] = { ...s, label: `${s.label} (to ${p.text})`, ...(p.old ? { color: '#7a8494' } : {}) };
    });
  }
  let view = chart.change ? 'chg' : chart.yoy === 'first' ? 'yoy' : 'level';
  const slot = el('div', 'macro-panel');
  const cfg = () => ({
    title: chart.title + { level: '', chg: ' – change on the period before', yoy: ' – year on year (%)', mom: ' – month on month (%)' }[view],
    series: specs.map((s, i) => {
      const t = applyTransform(hist[i], view === 'level' ? s.transform : view);
      return seriesFor({ ...hist[i], ...t, name: s.label || hist[i].name }, { axis: view === 'level' ? s.axis : undefined, unit: t.unit, ...(s.color ? { color: s.color } : {}) });
    }),
    log: !!chart.log && view === 'level',
    bands: chart.bands,
    lines: view === 'level' ? chart.lines : [{ y: 0 }],
    recessions: chart.recessions === false ? null : ctx.recessions,
    note: [chart.note, chart.starts && `History starts: ${specs.map((s, i) => `${s.label || hist[i].name} ${hist[i].dates[0] || 'no data yet'}`).join(', ')}.`].filter(Boolean).join(' '),
    range: chart.range || 'max',
  });
  if (chart.yoy || chart.change) {
    const bar = el('div', 'pe-controls');
    const sel = el('select');
    sel.setAttribute('aria-label', 'What to show');
    for (const [v, t] of chart.change ? [['chg', 'Change'], ['level', 'Level']] : [['level', 'Level'], ['yoy', 'Year on year'], ...(chart.mom ? [['mom', 'Month on month']] : [])]) {
      const o = el('option', null, t);
      o.value = v;
      sel.append(o);
    }
    sel.value = view;
    bar.append(sel);
    host.append(bar);
    sel.addEventListener('change', () => { view = sel.value; plot.update(cfg()); });
  }
  host.append(slot);
  const plot = makeChart(slot, cfg());
  host.append(ctx.table(ids, list));
}

/** renderMore(host, { page, list, recessions, table, open }) adds the picker. table is macro.js's series table; open is the id
 * of the chart to start with (nothing loads without it). */
export function renderMore(host, { page, list, recessions, table, open }) {
  const charts = [...CHARTS, ...CRYPTO_CHARTS, ...INTL_CHARTS].filter((c) => c.page === page);
  if (!charts.length) return;
  const box = el('section', 'pe-card');
  const bar = el('div', 'pe-controls');
  const sel = el('select');
  sel.setAttribute('aria-label', 'More charts');
  const first = el('option', null, `More charts (${charts.length})`);
  first.value = '';
  sel.append(first);
  const groups = new Map();
  for (const c of charts) {
    if (!groups.has(c.group)) {
      const g = el('optgroup');
      g.label = c.group;
      groups.set(c.group, g);
      sel.append(g);
    }
    const o = el('option', null, c.title);
    o.value = c.id;
    groups.get(c.group).append(o);
  }
  const out = el('div');
  bar.append(sel);
  box.append(bar, out);
  host.append(box);
  let turn = 0;
  const draw = async () => {
    const my = ++turn;
    const chart = charts.find((c) => c.id === sel.value);
    out.textContent = '';
    if (!chart) return;
    const slot = el('div');
    slot.append(el('div', 'pe-tip', chart.tip));
    out.append(slot);
    const wait = el('div', 'macro-note', 'loading…');
    slot.append(wait);
    try {
      await (chart.custom ? { ...CUSTOM, ...CRYPTO_CUSTOM, world }[chart.custom] : plain)(slot, chart, { list, recessions, table, items, gone: () => my !== turn });
    } catch (e) {
      slot.append(el('div', 'macro-error', `${chart.title}: ${e.message}`));
    }
    wait.remove();
  };
  sel.addEventListener('change', draw);
  if (open) {
    sel.value = open;
    draw();
  }
}
