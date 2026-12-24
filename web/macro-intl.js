// macro-intl.js — the table on top of the International sub-tab: the newest figure of every indicator for each economy, with
// its period. Figures that missed two normal releases are grey. One request for the newest figures, no history.

import { fmtNum } from '/chartmath.js';
import { ECONOMIES, INTL, periodOf } from '/intl-charts.js';
import { items } from '/macro-more.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export async function renderIntl(host) {
  const list = await items(INTL.flatMap((c) => Object.values(c.series)));
  const wrap = el('div', 'macro-table-wrap');
  const t = el('table', 'macro-table intl-table');
  const head = el('tr');
  head.append(el('th', null, 'Latest figure'), ...Object.values(ECONOMIES).map((n) => el('th', 'num', n)));
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  let group = '';
  for (const c of INTL) {
    if (c.group !== group) {
      group = c.group;
      const tr = el('tr', 'intl-group');
      const td = el('td', null, group);
      td.colSpan = 1 + Object.keys(ECONOMIES).length;
      tr.append(td);
      body.append(tr);
    }
    const tr = el('tr');
    const name = el('td', null, c.title);
    name.title = [c.tip, c.note].filter(Boolean).join(' ');
    tr.append(name);
    for (const k of Object.keys(ECONOMIES)) {
      const it = c.series[k] && list.get(c.series[k]);
      if (!c.series[k]) {
        tr.append(el('td', 'num dim', '–'));
        continue;
      }
      const p = periodOf(it);
      const td = el('td', p.old ? 'num intl-old' : 'num', it && it.latest ? fmtNum(it.latest.value, c.unit) : '–');
      td.append(el('span', 'intl-period', p.text));
      if (it) td.title = [it.name, it.note, it.attribution].filter(Boolean).join('. ');
      tr.append(td);
    }
    body.append(tr);
  }
  t.append(thead, body);
  wrap.append(t);
  host.append(wrap, el('div', 'macro-note', 'Each figure shows the period it is for. Grey: two or more normal releases have been missed. A dash: no free comparable figure. Pick an indicator above to see its history.'));
}
