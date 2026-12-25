// macro-world.js — the world table of the International sub-tab (ITC W6-03): one line a country, sortable, each column shaded
// by rank. A table instead of a map: no map library, and small countries stay readable.

import { fmtNum } from '/chartmath.js';
import { periodText } from '/intl-charts.js';
import { COLUMNS, figureWhen, sortRows, shades } from '/macro-world-math.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const FREQ = { policy: 'monthly', debt: 'quarterly' };
const when = (key, period) => periodText(period, FREQ[key] || '', FREQ[key] ? '' : 'Yearly figures.');

export async function world(host, chart, ctx) {
  const r = await fetch('/api/world', { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const all = (await r.json()).countries || [];
  if (ctx.gone()) return;
  if (!all.length) {
    host.append(el('div', 'macro-note', 'No figures yet: they load on Saturdays.'));
    return;
  }
  const big = sortRows(all, 'gdp', true).slice(0, 50);
  let key = 'gdp';
  let desc = true;
  const bar = el('div', 'pe-controls');
  const pick = el('select');
  pick.setAttribute('aria-label', 'Countries');
  const regions = [...new Set(all.map((c) => c.region))].filter((x) => x !== 'Group').sort();
  for (const [v, t] of [['big', '50 largest economies'], ['all', `All ${all.length}`], ...regions.map((x) => [x, x])]) {
    const o = el('option', null, t);
    o.value = v;
    pick.append(o);
  }
  bar.append(pick);
  const wrap = el('div', 'macro-table-wrap world-wrap');
  host.append(bar, wrap, el('div', 'macro-note', 'Red: the high end of the countries shown (for growth, the low end). Growth, inflation and GDP are yearly, from the World Bank. Unemployment is yearly, from the ILO, with its year: from 2025 only figures from a country’s own data; “modelled” is an ILO estimate for an earlier year. Policy rate and debt are newer, from BIS, for about 40 economies. Euro-area members share one policy rate, shown for the euro area. Point at a figure for its period.'),
    el('div', 'macro-note', 'Shadow: not in the composite. Personal use only, not investment advice.'));

  const draw = () => {
    const rows = sortRows(pick.value === 'big' ? big : pick.value === 'all' ? all : all.filter((c) => c.region === pick.value), key, desc);
    const shade = new Map(COLUMNS.map((c) => [c.key, shades(rows, c)]));
    const t = el('table', 'macro-table world-table');
    const head = el('tr');
    for (const c of [{ key: 'name', label: 'Country' }, ...COLUMNS]) {
      const th = el('th', c.key === 'name' ? null : 'num');
      th.setAttribute('aria-sort', c.key !== key ? 'none' : desc ? 'descending' : 'ascending');
      const b = el('button', 'world-sort', c.label + (c.key === key ? (desc ? ' ▼' : ' ▲') : ''));
      b.type = 'button';
      b.addEventListener('click', () => {
        desc = c.key === key ? !desc : c.key !== 'name';
        key = c.key;
        draw();
      });
      th.append(b);
      head.append(th);
    }
    const thead = el('thead');
    thead.append(head);
    const body = el('tbody');
    for (const c of rows) {
      const tr = el('tr');
      tr.append(el('td', null, c.name));
      for (const col of COLUMNS) {
        const f = c.figures[col.key];
        const td = el('td', f ? 'num' : 'num dim', f ? fmtNum(f.value, col.unit) : '–');
        if (f) td.title = `${c.name}, ${col.label}: ${figureWhen(f, when(col.key, f.period))}`;
        if (f && col.year) td.append(el('span', 'intl-period', figureWhen(f, when(col.key, f.period))));
        const s = shade.get(col.key).get(c.code);
        if (s !== undefined) td.style.background = s >= 0.5 ? `rgba(245,80,110,${((s - 0.5) * 0.7).toFixed(2)})` : `rgba(16,200,124,${((0.5 - s) * 0.5).toFixed(2)})`;
        tr.append(td);
      }
      body.append(tr);
    }
    t.append(thead, body);
    wrap.replaceChildren(t);
  };
  pick.addEventListener('change', draw);
  draw();
}
