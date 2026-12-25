// macro.js — the pages under "Macro & Markets" and the new sub-tabs of "Crypto Indicators" (ITC Phase 1D).
// Every page is a table of the series it uses (latest value, change, expanding-window percentile, freshness) and a set
// of charts. Everything here is SHADOW data: it never feeds the composite, the locked weights or an alert, and every
// chart says so. Page contents live in macro-pages.js; this file is the engine.

import { makeChart, fetchHistory, seriesFor, SHADOW_LABEL } from '/chart.js';
import { applyTransform, fmtNum, pctText } from '/chartmath.js';
import { renderSubNav, savedSub, saveSub } from '/subnav.js';
import { MACRO_PAGES, CRYPTO_PAGES } from '/macro-pages.js';
import { renderMore } from '/macro-more.js';
import { renderIntl } from '/macro-intl.js';
import { renderMstrWatch } from '/mstr-watch.js';
import { renderRiskV2 } from '/risk-v2.js';
import { renderPriceEngine } from '/price-engine.js';
import { renderSentiment } from '/sentiment.js';
import { renderMarket } from '/market.js';
import { renderValuation } from '/valuation.js';
import { renderPolitics } from '/politics.js';
import { guard } from '/dash.js';
import { renderRecession } from '/recession.js';
import { renderLiquidity } from '/liquidity.js';
import { renderSpxRisk } from '/spx-risk.js';
import { renderBusinessCycle } from '/cycle-risk.js';

// The risk dashboards a page can ask for by name (dash: [...] in macro-pages.js), drawn at the top in that order.
const DASHBOARDS = {
  recession: ['Recession risk', renderRecession],
  liquidity: ['Liquidity risk', renderLiquidity],
  spx: ['S&P 500 risk', renderSpxRisk],
  cycle: ['Business cycle', renderBusinessCycle],
};

const BANNER = `${SHADOW_LABEL}. Free public data, shown for research. Personal use only, not investment advice.`;

let listCache = null; // /api/series, reloaded at most once a minute
let listAt = 0;

async function getJSON(path) {
  const r = await fetch(path, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
}

async function seriesList() {
  if (!listCache || Date.now() - listAt > 60000) {
    listCache = getJSON('/api/series').then((d) => {
      const m = new Map();
      for (const s of d.series || []) m.set(s.id, s);
      return m;
    });
    listAt = Date.now();
    listCache.catch(() => { listCache = null; });
  }
  return listCache;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function changeText(it) {
  if (!it.change) return '–';
  const c = it.change;
  const sign = c.abs > 0 ? '+' : '';
  let t = `${sign}${fmtNum(c.abs, it.unit)}`;
  if (c.pct !== undefined && c.pct !== null) t += ` (${pctText(c.pct, true)})`;
  return t + (c.basis === '4w' ? ' 4w' : ' vs prev');
}

function freshChip(it) {
  const f = it.freshness || {};
  const c = el('span', `macro-chip macro-chip-${f.state || 'unknown'}`, f.state || '?');
  c.title = f.lastError ? f.lastError : f.lastObs ? `last observation ${f.lastObs}` : '';
  return c;
}

function renderTable(ids, list) {
  const wrap = el('div', 'macro-table-wrap');
  const t = el('table', 'macro-table');
  const head = el('tr');
  for (const h of ['Series', 'Latest', 'Date', 'Change', 'Percentile', 'Status']) head.append(el('th', null, h));
  const thead = el('thead');
  thead.append(head);
  t.append(thead);
  const body = el('tbody');
  for (const id of ids) {
    const it = list.get(id);
    const tr = el('tr');
    if (!it) {
      tr.append(el('td', null, id), el('td', 'dim', 'not defined'), el('td'), el('td'), el('td'), el('td'));
      body.append(tr);
      continue;
    }
    const name = el('td', null, it.name);
    if (it.note) name.title = it.note;
    const latest = it.latest ? fmtNum(it.latest.value, it.unit) + (it.provisional ? ' *' : '') : '–';
    const pct = it.percentile === undefined || it.percentile === null ? '–' : `${Math.round(it.percentile * 100)}%` + (it.percentileAsOf ? ` (to ${it.percentileAsOf.slice(0, 7)})` : '');
    tr.append(name, el('td', 'num', latest), el('td', 'dim', it.latest ? it.latest.date : ''), el('td', 'num', changeText(it)), el('td', 'num', pct));
    const st = el('td');
    st.append(freshChip(it));
    tr.append(st);
    body.append(tr);
  }
  t.append(body);
  wrap.append(t);
  return wrap;
}

function pageSeriesIds(page) {
  const out = [...(page.tableAlso || [])];
  for (const p of page.panels) for (const s of p.series) if (!out.includes(s.id)) out.push(s.id);
  return out;
}

async function renderPanel(host, panel, list, recessions) {
  const slot = el('div', 'macro-panel');
  host.append(slot);
  try {
    const hist = await Promise.all(panel.series.map((s) => fetchHistory(s.id)));
    const series = panel.series.map((s, i) => {
      const t = applyTransform(hist[i], s.transform);
      return seriesFor({ ...hist[i], ...t, name: s.label || hist[i].name }, { axis: s.axis, color: s.color, unit: t.unit, provisionalLast: hist[i].provisionalLast && !s.transform });
    });
    const notes = [];
    if (panel.note) notes.push(panel.note);
    for (const s of panel.series) {
      const it = list.get(s.id);
      if (it && it.note) {
        const hit = it.note.split(/(?<=\.)\s+/).filter((x) => /history from|provisional/i.test(x));
        if (hit.length) notes.push(`${it.name}: ${hit.join(' ')}`);
      }
    }
    makeChart(slot, {
      title: panel.title,
      series,
      log: !!panel.log,
      bands: panel.bands,
      recessions: panel.recessions === false ? null : recessions,
      note: notes.join(' · '),
      range: panel.range || '10y',
    });
  } catch (e) {
    slot.textContent = '';
    slot.append(el('div', 'macro-error', `${panel.title}: ${e.message}`));
  }
}

// renderPage draws one page into body. A newer call for the same body (the user switched sub-tab) wins.
export async function renderPage(body, page) {
  const token = String(Date.now() + Math.random());
  body.dataset.token = token;
  body.textContent = '';
  body.append(el('div', 'macro-banner', BANNER));
  const loading = el('div', 'empty', 'loading…');
  body.append(loading);
  let list;
  let recessions = null;
  try {
    list = await seriesList();
    recessions = await fetchHistory('fred_usrec').catch(() => null);
  } catch (e) {
    loading.textContent = `Could not load the series list: ${e.message}`;
    return;
  }
  if (body.dataset.token !== token) return;
  loading.remove();
  if (page.more) renderMore(body, { page: page.id, list, recessions, table: renderTable, open: page.more === true ? '' : page.more }); // "More charts": nothing loads until one is picked
  if (page.intl) {
    await guard(body, 'Latest figures', () => renderIntl(body));
    if (body.dataset.token !== token) return;
  }
  for (const name of page.dash || []) {
    const [title, render] = DASHBOARDS[name];
    await guard(body, title, () => render(body, list));
    if (body.dataset.token !== token) return;
  }
  if (page.riskV2) {
    await renderRiskV2(body, list);
    if (body.dataset.token !== token) return;
  }
  if (page.priceEngine) {
    const slot = el('div');
    body.append(slot);
    renderPriceEngine(slot, { asset: page.priceEngine }); // draws itself; the rest of the page does not wait for it
  }
  if (page.sentiment) {
    const slot = el('div');
    body.append(slot);
    renderSentiment(slot);
  }
  if (page.market) {
    const slot = el('div');
    body.append(slot);
    renderMarket(slot);
  }
  if (page.valuation) {
    const slot = el('div');
    body.append(slot);
    renderValuation(slot);
  }
  if (page.politics) {
    const slot = el('div');
    body.append(slot);
    renderPolitics(slot); // nothing loads until a chart is picked
  }
  if (pageSeriesIds(page).length) body.append(renderTable(pageSeriesIds(page), list));
  const prov = pageSeriesIds(page).some((id) => list.get(id) && list.get(id).provisional);
  if (prov) body.append(el('div', 'macro-note', '* provisional: the newest month is still being revised and is left out of the percentile.'));
  for (const panel of page.panels) {
    if (body.dataset.token !== token) return;
    await renderPanel(body, panel, list, recessions);
  }
}

function hostMarkup(content) {
  content.textContent = '';
  const root = el('div', 'sub-host');
  const nav = el('div');
  const body = el('div', 'sub-body');
  body.id = 'sub-body';
  root.append(nav, body);
  content.append(root);
  return { nav, body };
}

/**
 * renderMacroHost(content, { regime }) — the "Macro & Markets" tab. regime(body) draws the existing Macro Regime &
 * Sector Rotation page into body; it is the last sub-tab. Sub-tab choice is remembered.
 */
export async function renderMacroHost(content, { regime, want } = {}) {
  const items = [...MACRO_PAGES.map((p) => ({ id: p.id, label: p.label })), { id: 'regime', label: 'Macro Regime' }];
  const ids = items.map((i) => i.id);
  const { nav, body } = hostMarkup(content);
  let active = savedSub('macro', ids, ids[0]);
  if (want && ids.includes(want)) active = want;
  const select = async (id) => {
    active = id;
    saveSub('macro', id);
    mark(id);
    if (id === 'regime') {
      body.dataset.token = 'regime';
      body.textContent = '';
      await regime(body);
    } else {
      await renderPage(body, MACRO_PAGES.find((p) => p.id === id));
    }
  };
  const mark = renderSubNav(nav, items, active, select);
  await select(active);
}

/**
 * renderCryptoHost(content, { composite }) — the "Crypto Indicators" tab: Composite (the existing page, unchanged), then
 * Price & Risk and On-chain (shadow series), then MSTR watch (mstr-watch.js).
 */
export async function renderCryptoHost(content, { composite } = {}) {
  const items = [{ id: 'composite', label: 'Composite' }, ...CRYPTO_PAGES.map((p) => ({ id: p.id, label: p.label })), { id: 'mstr-watch', label: 'MSTR watch' }];
  const ids = items.map((i) => i.id);
  const { nav, body } = hostMarkup(content);
  let active = savedSub('crypto', ids, 'composite');
  const select = async (id) => {
    active = id;
    saveSub('crypto', id);
    mark(id);
    if (id === 'composite') {
      body.dataset.token = 'composite';
      body.textContent = '';
      await composite(body);
    } else if (id === 'mstr-watch') {
      await renderMstrWatch(body, { getList: seriesList, openCard: () => select('price-risk') });
    } else {
      await renderPage(body, CRYPTO_PAGES.find((p) => p.id === id));
    }
  };
  const mark = renderSubNav(nav, items, active, select);
  await select(active);
}
