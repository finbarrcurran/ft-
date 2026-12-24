// stock-facts.js — "Company figures" on the stock detail page (ITC Wave 5, W5-03): figures as first filed with the SEC and
// ratios against the weekly price. Context only, not part of any score. Nothing is fetched until a chart is chosen.

import { makeChart } from '/chart.js';
import { renderTable } from '/price-engine.js';
import { BN, VIEWS, latestRows, lineOf } from '/stock-facts-math.js';

const TECH = ['MSFT', 'GOOGL', 'AMZN', 'META', 'ORCL', 'AAPL'];

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const cache = new Map();
async function get(path) {
  if (!cache.has(path)) {
    cache.set(path, fetch(path, { credentials: 'same-origin' }).then(async (r) => {
      if (r.ok) return r.json();
      throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    }));
    cache.get(path).catch(() => cache.delete(path));
  }
  return cache.get(path);
}
const company = (t) => get(`/api/stock-facts/${encodeURIComponent(t)}`);

/** renderStockFacts(host, ticker) draws the block for one stock. */
export function renderStockFacts(host, ticker) {
  const card = el('section', 'pe-card');
  const bar = el('div', 'pe-controls');
  const pick = el('select');
  pick.setAttribute('aria-label', 'Company figures');
  const none = el('option', null, `Choose a chart (${VIEWS.length})`);
  none.value = '';
  pick.append(none);
  for (const v of VIEWS) {
    const o = el('option', null, v.label);
    o.value = v.id;
    pick.append(o);
  }
  const who = el('select');
  who.setAttribute('aria-label', 'Company');
  who.append(el('option', null, ticker));
  const body = el('div');
  bar.append(pick, who);
  card.append(bar, el('div', 'macro-note', 'From company reports to the SEC and weekly prices. Context only: not part of the thesis score.'), body);
  host.append(card);
  let run = 0;
  let listed = false;

  async function companies() {
    if (listed) return;
    listed = true;
    const l = (await get('/api/stock-facts').catch(() => ({ tickers: [] }))).tickers.filter((x) => x.status !== 'not_available' && x.fetchedAt && x.ticker !== ticker);
    for (const x of l) who.append(el('option', null, x.ticker));
  }

  async function draw() {
    const mine = ++run;
    const v = VIEWS.find((x) => x.id === pick.value);
    body.textContent = '';
    if (!v) return;
    body.append(el('div', 'macro-note', 'loading…'));
    companies();
    try {
      const names = v.id === 'tech' ? TECH : [who.value];
      const all = await Promise.all(names.map(company));
      if (mine !== run) return;
      body.textContent = '';
      const c = all[0];
      if (v.id === 'tech') {
        const have = all.filter((x) => x.sheet);
        const slot = el('div', 'macro-panel');
        body.append(slot);
        makeChart(slot, { title: `${v.label} ($bn a year)`, range: 'max', series: have.map((x) => lineOf(x.sheet, { key: 'capex', label: x.ticker, by: BN }, v.unit)), note: `${v.note} Source: SEC.` });
        return;
      }
      if (!c.sheet) {
        body.append(el('div', 'macro-note', c.status === 'error' ? `${c.ticker}: the last fetch failed; nothing stored yet.` : `${c.ticker}: not available. Figures are only read for companies that file US annual and quarterly reports, not foreign filers or funds.`));
        return;
      }
      const from = `Source: SEC company reports (CIK ${Number(c.cik)}), latest for the period to ${c.sheet.lastReport}, filed ${c.sheet.lastFiled}. Prices: Yahoo.${c.stale ? ' Out of date: the weekly fetch has not worked for over two weeks.' : ''}`;
      if (v.id === 'latest') {
        body.append(renderTable({ title: `${c.name}: latest figures`, head: ['', 'Value', 'Period to', 'Filed'], rows: latestRows(c.sheet), note: `Dash: not reported, or it makes no sense (P/E on a loss). Sums cover the last four quarters. Shares: ${c.sheet.sharesSource}. ${from}` }));
        return;
      }
      const slot = el('div', 'macro-panel');
      body.append(slot);
      const count = v.shares ? ` Share count: ${c.sheet.sharesSource}; a company with several share classes can be under-counted.` : '';
      makeChart(slot, { title: `${c.name}: ${v.label} (${v.unit})`, range: 'max', empty: v.empty, series: v.lines.map((l) => lineOf(c.sheet, l, v.unit)).filter((s) => s.values.some((x) => x !== null)), lines: v.zero ? [{ y: 0 }] : v.line ? [{ y: v.line }] : [], note: `${v.note}${count} ${from}` });
    } catch (e) {
      if (mine === run) body.replaceChildren(el('div', 'macro-note', `Could not load: ${e.message}`));
    }
  }
  pick.addEventListener('change', draw);
  who.addEventListener('change', draw);
}
