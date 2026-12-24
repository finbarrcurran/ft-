// stock-facts.js — "Company figures" on the stock detail page (ITC Wave 5, W5-03): figures as first filed with the SEC and
// ratios against the weekly price. Context only, not part of any score. Nothing is fetched until a chart is chosen.

import { makeChart } from '/chart.js';
import { renderTable } from '/price-engine.js';

const TECH = ['MSFT', 'GOOGL', 'AMZN', 'META', 'ORCL', 'AAPL'];
const FILED = 'Each figure is placed on the day it was first filed; later restatements are not used.';
const FOUR = 'Sum of the last four quarters; blank if one is missing.';
const BN = 1e9;
const f = (key, label, by = 1) => ({ key, label, by });
const w = (key, label, by = 1) => ({ key, label, by, weekly: true });

export const VIEWS = [
  { id: 'latest', label: 'Latest figures (table)' },
  { id: 'pe', label: 'Price to earnings (P/E)', unit: 'times', lines: [w('pe', 'P/E')], note: `Price against earnings per share, diluted. ${FOUR} Blank while the company makes a loss.` },
  { id: 'pb', label: 'Price to book (P/B)', unit: 'times', lines: [w('pb', 'P/B')], note: 'Market value against shareholders’ equity in the latest report. Blank if equity is below zero.' },
  { id: 'ps', label: 'Price to sales (P/S)', unit: 'times', lines: [w('ps', 'P/S')], note: `Market value against revenue. ${FOUR}` },
  { id: 'ey', label: 'Earnings yield', unit: '%', lines: [w('earnings_yield', 'Earnings yield')], zero: true, note: `Earnings per share as a share of the price. ${FOUR}` },
  { id: 'mcap', label: 'Market value', unit: '$bn', lines: [w('market_cap', 'Market value', BN)], shares: true, note: 'Week’s last price times the latest share count.' },
  { id: 'eps', label: 'Earnings per share', unit: '$', lines: [f('eps', 'Last four quarters'), f('eps_q', 'Quarter')], zero: true, note: `Diluted, in today’s share count. The fourth quarter is the year less nine months. ${FILED}` },
  { id: 'dps', label: 'Dividends per share', unit: '$', lines: [f('dividends', 'Last four quarters'), f('dividends_q', 'Quarter')], empty: 'No dividend in its reports.', note: `In today’s share count. ${FILED}` },
  { id: 'rev', label: 'Revenue and net income', unit: '$bn', lines: [f('revenue', 'Revenue', BN), f('net_income', 'Net income', BN)], zero: true, note: `${FOUR} ${FILED}` },
  { id: 'capex', label: 'Capital spending', unit: '$bn', lines: [f('capex', 'Last four quarters', BN), f('capex_q', 'Quarter', BN)], note: `Cash paid for property and equipment. ${FILED}` },
  { id: 'balance', label: 'Assets, liabilities and debt', unit: '$bn', lines: [f('assets', 'Assets', BN), f('liabilities', 'Liabilities', BN), f('debt', 'Debt', BN)], note: `Debt: long-term, the part due within a year and short-term borrowing, where reported. Liabilities: assets less equity if no total is reported. ${FILED}` },
  { id: 'shares', label: 'Shares', unit: 'million', lines: [f('shares', 'Shares', 1e6)], shares: true, note: `In today’s share count. ${FILED}` },
  { id: 'current', label: 'Current and quick ratio', unit: 'times', lines: [f('current_ratio', 'Current ratio'), f('quick_ratio', 'Quick ratio')], line: 1, empty: 'Not reported (common for banks and insurers).', note: `Current: short-term assets against short-term liabilities. Quick: the same without inventory. ${FILED}` },
  { id: 'debtassets', label: 'Debt to assets', unit: '%', lines: [f('debt_to_assets', 'Debt to assets')], note: FILED },
  { id: 'returns', label: 'Return on equity and assets', unit: '%', lines: [f('roe', 'Return on equity'), f('roa', 'Return on assets')], zero: true, note: `Net income against equity and assets in the latest report. ${FOUR} ${FILED}` },
  { id: 'tech', label: 'Big tech capital spending', unit: '$bn', note: `Cash paid for property and equipment. ${FOUR} ${FILED}` },
];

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

/** lineOf turns one line of a view into a chart series. */
export function lineOf(sheet, l, unit) {
  if (l.weekly) return { label: l.label, dates: sheet.weekly.dates || [], values: (sheet.weekly.values[l.key] || []).map((v) => (v === null ? null : v / l.by)), unit, gaps: true };
  const p = sheet.filed[l.key]?.points || [];
  return { label: l.label, dates: p.map((x) => x.filed), values: p.map((x) => x.value / l.by), unit };
}

const fmt = (v, unit) => {
  const n = v.toLocaleString('en-IE', { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 });
  return unit === '%' ? `${n}%` : unit === 'times' ? `${n}x` : unit === '$' ? `$${n}` : unit === '$bn' ? `$${n}bn` : `${n} ${unit}`;
};

/** latestRows lists the newest value of every line, with the period it covers and the day it was filed (or the price date). */
export function latestRows(sheet) {
  const rows = [];
  for (const v of VIEWS) {
    for (const l of v.lines || []) {
      const name = v.lines.length > 1 && !['balance', 'rev', 'returns', 'current'].includes(v.id) ? `${v.label}: ${l.label.toLowerCase()}` : l.label;
      if (l.weekly) {
        const all = sheet.weekly.values[l.key] || [];
        const last = all.length - 1;
        const val = last < 0 ? null : all[last];
        rows.push([name, val === null ? null : fmt(val / l.by, v.unit), sheet.lastReport, last < 0 ? null : `price of ${sheet.weekly.dates[last]}`]);
      } else {
        const p = sheet.filed[l.key]?.points || [];
        const x = p[p.length - 1];
        // a line that stopped is not a latest figure
        const old = x && x.filed < sheet.lastFiled && l.key !== 'shares';
        rows.push([name, x && !old ? fmt(x.value / l.by, v.unit) : null, x && !old ? x.end : null, x && !old ? x.filed : null]);
      }
    }
  }
  return rows;
}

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
