// risk-v2.js — the read-only "BTC cycle score" card at the top of Crypto Indicators > Price & Risk (Risk v2 phase R2).
// Everything comes from /api/series and its history endpoint: nothing is scored here, and nothing feeds the composite.

import { makeChart, fetchHistory, seriesFor } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import {
  SCORE_ID, GROUPS, INPUTS, TIPS, FIXED_LINE, STATUS_LABEL, LAST_TOP, MISLED, MISLED_TESTED, MISLED_NOTE, ZONES,
  zoneOf, daysSince, lastHalving, noScoreReason,
} from '/risk-v2-math.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const pct100 = (it) => (it && it.latest ? String(Math.round(it.latest.value * 100)) : '–');

function table(headers, rows) {
  const wrap = el('div', 'macro-table-wrap');
  const t = el('table', 'macro-table');
  const thead = el('thead');
  const hr = el('tr');
  for (const h of headers) hr.append(el('th', null, h));
  thead.append(hr);
  const body = el('tbody');
  for (const cells of rows) {
    const tr = el('tr');
    tr.append(...cells);
    body.append(tr);
  }
  t.append(thead, body);
  wrap.append(t);
  return wrap;
}

function headline(list) {
  const box = el('div', 'rv2-head');
  const score = list.get(SCORE_ID);
  const why = noScoreReason(list);
  const big = el('div', 'rv2-score');
  big.title = TIPS.score;
  if (why) {
    big.append(el('span', 'rv2-num rv2-none', 'No score'));
  } else {
    const zone = zoneOf(score.latest.value);
    big.append(el('span', 'rv2-num', String(Math.round(score.latest.value))), el('span', `rv2-zone rv2-${zone.toLowerCase()}`, zone));
  }
  box.append(big);
  const facts = el('div', 'rv2-facts');
  const fact = (label, value, tip) => {
    const f = el('div', 'rv2-fact');
    if (tip) f.title = tip;
    f.append(el('span', 'rv2-fact-label', label), el('span', 'rv2-fact-value', value));
    facts.append(f);
  };
  if (!why) fact('As of', score.latest.date);
  for (const g of GROUPS) {
    const it = list.get(g.id);
    fact(g.label, it && it.latest ? `${Math.round(it.latest.value)} (${it.latest.date})` : 'no value');
  }
  const today = new Date().toISOString().slice(0, 10);
  const halving = lastHalving(today);
  fact('Days since halving', `${daysSince(halving, today)} (${halving})`, TIPS.halving);
  fact('Days since last top', `${daysSince(LAST_TOP, today)} (${LAST_TOP})`, TIPS.top);
  box.append(facts);
  if (why) box.append(el('div', 'rv2-why', why));
  return box;
}

function inputsTable(list) {
  return table(['Input', 'Group', 'Value', 'Percentile', 'Date', 'Status'], INPUTS.map((inp) => {
    const raw = list.get(inp.raw);
    const pct = list.get(inp.pct);
    const name = el('td', null, inp.label);
    name.title = inp.tip;
    const state = (raw && raw.freshness && raw.freshness.state) || 'missing';
    const st = el('td');
    st.append(el('span', `macro-chip macro-chip-${state}`, state));
    return [
      name,
      el('td', 'dim', inp.group),
      el('td', 'num', raw && raw.latest ? fmtNum(raw.latest.value, raw.unit) : '–'),
      el('td', 'num', pct100(pct)),
      el('td', 'dim', raw && raw.latest ? raw.latest.date : ''),
      st,
    ];
  }));
}

function explain() {
  const d = el('details', 'rv2-details');
  d.append(el('summary', null, 'What these mean'));
  const dl = el('dl');
  const items = [
    ['BTC cycle score', TIPS.score],
    ...INPUTS.map((i) => [i.label, i.tip]),
    ['Days since halving', TIPS.halving],
    ['Days since last top', TIPS.top],
  ];
  for (const [k, v] of items) dl.append(el('dt', null, k), el('dd', null, v));
  d.append(dl);
  return d;
}

function misled() {
  const box = el('div', 'rv2-misled');
  box.append(el('h4', null, 'Where it would have misled'));
  box.append(table(['First entry', 'Date', 'Price', 'What followed within a year'], MISLED.map((m) => [
    el('td', null, m.zone),
    el('td', 'dim', m.date),
    el('td', 'num', `$${m.price.toLocaleString('en-US')}`),
    el('td', null, m.after),
  ])));
  box.append(el('div', 'macro-note', `${MISLED_NOTE} ${MISLED_TESTED}`));
  return box;
}

const BAND_COLOR = { Low: 'rgba(74,158,255,0.12)', High: 'rgba(255,184,0,0.12)' };

/** renderRiskV2(host, list) draws the card into host. list is the Map of /api/series items the page already loaded. */
export async function renderRiskV2(host, list) {
  const card = el('section', 'rv2-card');
  const head = el('div', 'rv2-title');
  head.append(el('h3', null, 'BTC cycle score (Risk v2)'), el('span', 'chart-shadow', STATUS_LABEL));
  card.append(head, headline(list), el('div', 'rv2-fixed', FIXED_LINE), inputsTable(list));
  const zones = ZONES.map((z) => `${z.name} ${z.from}–${z.to}`).join(', ');
  card.append(el('div', 'macro-note', `Percentile: share of days so far at or below this value (0 to 100). Zones: ${zones}, on the rounded score. The score uses all five inputs on its own date; rows and groups dated later can differ from it.`));
  card.append(explain());
  const chart = el('div', 'rv2-chart');
  card.append(chart, misled());
  host.append(card);
  try {
    const h = await fetchHistory(SCORE_ID);
    makeChart(chart, {
      title: 'BTC cycle score, 0 to 100',
      series: [seriesFor(h)],
      bands: ZONES.filter((z) => BAND_COLOR[z.name]).map((z) => ({ from: z.from, to: z.to, label: z.name, color: BAND_COLOR[z.name] })),
      range: 'max',
      note: 'Early readings (2011 to 2013) rest on very little history.',
    });
  } catch (e) {
    chart.append(el('div', 'macro-error', `History chart: ${e.message}`));
  }
}
