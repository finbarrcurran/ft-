// dash.js — the card shared by the risk dashboards (ITC Wave 3). Everything shown was worked out by the nightly job or
// comes from stored history: shadow, not validated, and never part of the composite.

import { makeChart, fetchHistory, PERSONAL_LABEL } from '/chart.js';
import { renderTable } from '/price-engine.js';

export const STATUS_LABEL = 'shadow, not validated';
export const REVISED_NOTE = 'History uses revised data and flatters the record.';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// whyBlank names the inputs that are holding a result back. inputs: [{ id, raw, label }]; list: /api/series items by id.
export function whyBlank(inputs, list) {
  const bad = [];
  for (const inp of inputs) {
    for (const id of [inp.raw, inp.id].filter(Boolean)) {
      const f = (list.get(id) || {}).freshness || {};
      if (f.state === 'ok') continue;
      bad.push(`${inp.label} (${f.state || 'missing'}${f.lastObs ? `, last value ${f.lastObs}` : ''})`);
      break;
    }
  }
  return bad.length ? `Held back because of: ${bad.join('; ')}.` : 'No result yet: it arrives with the next nightly run.';
}

/**
 * renderDash(host, card): card = { title, tip, results: [{ label, value, zone, tone: 'good'|'mid'|'bad' }], why, asOf, facts: [[label, text]],
 *   tables: [engine tables], charts: [makeChart cfg], after: [engine tables], notes: [text] }.
 * tables sit above the charts (the inputs), after below them (the test).
 */
export async function renderDash(host, card) {
  const box = el('section', 'rv2-card');
  const head = el('div', 'rv2-title');
  head.append(el('h3', null, card.title), el('span', 'chart-shadow', STATUS_LABEL));
  const top = el('div', 'rv2-head');
  for (const r of card.results) {
    const s = el('div', 'rv2-score');
    if (r.label) s.append(el('span', 'rv2-fact-label', r.label));
    s.append(el('span', `rv2-num${r.value === null ? ' rv2-none' : ''}`, r.value === null ? 'No result' : r.value));
    if (r.value !== null && r.zone) s.append(el('span', `rv2-zone dash-${r.tone}`, r.zone));
    top.append(s);
  }
  for (const [k, v] of [...(card.asOf ? [['As of', card.asOf]] : []), ...(card.facts || [])]) {
    const f = el('div', 'rv2-fact');
    f.append(el('span', 'rv2-fact-label', k), el('span', 'rv2-fact-value', v));
    top.append(f);
  }
  if (card.why) top.append(el('div', 'rv2-why', card.why));
  box.append(head, el('div', 'pe-tip', card.tip), top);
  for (const t of card.tables || []) box.append(renderTable(t));
  host.append(box);
  const rec = await fetchHistory('fred_usrec').catch(() => null);
  for (const c of card.charts || []) {
    const slot = el('div', 'rv2-chart');
    box.append(slot);
    makeChart(slot, { recessions: rec, range: 'max', ...c });
  }
  for (const t of card.after || []) box.append(renderTable(t));
  box.append(el('div', 'macro-note', [...(card.notes || []), REVISED_NOTE, PERSONAL_LABEL].join(' ')));
}

// guard draws a card and turns a failure into a plain message, so one card cannot take the page down.
export async function guard(host, title, build) {
  try {
    await build();
  } catch (e) {
    host.append(el('div', 'macro-error', `${title}: ${e.message}`));
  }
}
