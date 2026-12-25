// risk-v2.js — the read-only "BTC cycle score" card at the top of Crypto Indicators > Price & Risk (Risk v2 phase R2).
// and the small score block on the MSTR watch, which uses the same zone, stale and same-date code.
// Everything comes from /api/series and its history endpoint: nothing is scored here, and nothing feeds the composite.

import { makeChart, fetchHistory, seriesFor } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import {
  SCORE_ID, GROUPS, INPUTS, TIPS, FIXED_LINE, BTC_ONLY_LINE, STATUS_LABEL, LAST_TOP, PART_IDS, MISLED, MISLED_TESTED, MISLED_NOTE, ZONES,
  zoneOf, daysSince, lastHalving, noScoreReason, asAt, VIEWS_TIP, STRETCH_ID, yearsBefore, zoneShare,
} from '/risk-v2-math.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const pct100 = (it) => (it && it.latest ? (it.latest.value * 100).toFixed(1) : '–');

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

// scoreDayList: the list with every group and input as at the score's own date. On-chain data lands a day after price,
// so the newest values on their own do not average to the score. With no score the list is returned as it is, so each
// row shows its own newest date and the late one can be seen. ids: the parts the caller shows; the others are blank.
// If a value does not load, error says so and the parts not on that date are blank.
async function scoreDayList(list, ids = PART_IDS) {
  const score = list.get(SCORE_ID);
  if (!score || !score.latest) return { list, error: '' };
  const { date } = score.latest;
  const values = new Map();
  try {
    await Promise.all(ids.map(async (id) => {
      const it = list.get(id);
      if (!it || (it.latest && it.latest.date === date)) return;
      const r = await fetch(`/api/series/${encodeURIComponent(id)}/history?from=${date}&to=${date}`, { credentials: 'same-origin' });
      if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
      const h = await r.json();
      if (h.dates[0] === date) values.set(id, h.values[0]);
    }));
  } catch (e) {
    return { list: asAt(list, date, new Map()), error: `Some values for the score's date did not load: ${e.message}` };
  }
  return { list: asAt(list, date, values), error: '' };
}

// headline: score, zone, date and groups. The full card adds the day counts, and with no score still shows the groups.
function headline(list, full = true) {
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
  for (const g of full || !why ? GROUPS : []) {
    const it = list.get(g.id);
    fact(g.label, it && it.latest ? `${it.latest.value.toFixed(1)} (${it.latest.date})` : 'no value');
  }
  if (full) {
    const today = new Date().toISOString().slice(0, 10);
    const halving = lastHalving(today);
    fact('Days since halving', `${daysSince(halving, today)} (${halving})`, TIPS.halving);
    fact('Days since last top', `${daysSince(LAST_TOP, today)} (${LAST_TOP})`, TIPS.top);
    const st = list.get(STRETCH_ID);
    if (st && st.latest) fact('Short-term stretch', `${Math.round(st.latest.value * 100)} of 100 (${st.latest.date})`, 'Share of days so far when price against its 140-day average was at or below today. Not part of the score.');
  }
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

const ZONE_COLOR = { Low: '#4a9eff', Mid: '#8e98aa', High: '#ffb840' };

// timeInZones: BTC price coloured by the score, and the share of days in each zone (W3-05).
async function timeInZones(host, score) {
  const price = await fetchHistory('cm_btc_price_usd');
  const from = price.dates.findIndex((d) => d >= score.dates[0]);
  const dates = price.dates.slice(from);
  const zone = new Map(score.dates.map((d, i) => [d, zoneOf(score.values[i])]));
  const slot = el('div', 'rv2-chart');
  host.append(slot);
  makeChart(slot, {
    title: 'BTC price coloured by score (blue Low, grey Mid, amber High)',
    log: true,
    series: [{ label: 'BTC price', dates, values: price.values.slice(from), color: ZONE_COLOR.High, pointColors: dates.map((d) => ZONE_COLOR[zone.get(d)] || null) }],
    range: 'max',
    note: VIEWS_TIP,
  });
  const last = score.dates[score.dates.length - 1];
  const row = (label, s) => [el('td', null, label), ...s.share.map((x) => el('td', 'num', x === null ? '–' : `${x.toFixed(0)}%`)), el('td', 'num', String(s.days))];
  host.append(el('h4', null, 'Share of days in each zone'), table(['', ...ZONES.map((z) => z.name), 'Days'], [row(`All history, from ${score.dates[0]}`, zoneShare(score)), row('Past 4 years', zoneShare(score, yearsBefore(last, 4)))]));
}

const BAND_COLOR = { Low: 'rgba(74,158,255,0.12)', High: 'rgba(255,184,0,0.12)' };

/**
 * renderScoreBlock(host, getList, openCard) draws the small read-only score block of the MSTR watch into host: score,
 * zone, date and groups. getList() resolves to the Map of /api/series items; openCard() shows the full card. It never
 * throws: if the list does not load it says "No score" and why, and the rest of the page is untouched.
 */
export async function renderScoreBlock(host, getList, openCard) {
  const head = el('div', 'rv2-title');
  const title = el('span', 'mstr-funding-title', 'BTC cycle score');
  title.title = TIPS.score;
  head.append(title, el('span', 'chart-shadow', STATUS_LABEL));
  const body = el('div', null, 'loading…');
  const what = el('details', 'mstr-explain');
  what.append(el('summary', null, 'What this means'), el('p', null, TIPS.score));
  const link = el('button', 'rv2-link', 'Full card on Price & Risk');
  link.type = 'button';
  link.addEventListener('click', openCard);
  host.append(head, body, el('div', 'mstr-small', FIXED_LINE), el('div', 'mstr-small', BTC_ONLY_LINE), what, link);
  try {
    const day = await scoreDayList(await getList(), GROUPS.map((g) => g.id));
    body.textContent = '';
    body.append(headline(day.list, false));
    if (day.error) body.append(el('div', 'macro-error', day.error));
  } catch (e) {
    body.textContent = '';
    body.append(el('div', 'rv2-num rv2-none', 'No score'), el('div', 'rv2-why', `The score did not load: ${e.message}`));
  }
}

/** renderRiskV2(host, list) draws the card into host. list is the Map of /api/series items the page already loaded. */
export async function renderRiskV2(host, list) {
  const card = el('section', 'rv2-card');
  const head = el('div', 'rv2-title');
  head.append(el('h3', null, 'BTC cycle score (Risk v2)'), el('span', 'chart-shadow', STATUS_LABEL));
  card.append(head);
  host.append(card); // before any await: if the user switches sub-tab meanwhile, the card goes with the old page
  const day = await scoreDayList(list);
  list = day.list;
  card.append(headline(list), el('div', 'rv2-fixed', FIXED_LINE), inputsTable(list));
  if (day.error) card.append(el('div', 'macro-error', day.error));
  const score = list.get(SCORE_ID);
  const basis = score && score.latest
    ? `Groups and inputs are as at the score's date, ${score.latest.date}. The two groups average to ${score.latest.value.toFixed(1)}, shown as ${Math.round(score.latest.value)}.`
    : 'With no score, each row shows its own newest value.';
  const zones = ZONES.map((z) => `${z.name} ${z.from}–${z.to}`).join(', ');
  card.append(el('div', 'macro-note', `Percentile: share of days so far at or below this value (0 to 100). Zones: ${zones}, on the rounded score. ${basis}`));
  card.append(explain());
  const chart = el('div', 'rv2-chart');
  const views = el('div', 'rv2-misled');
  card.append(chart, views, misled());
  try {
    const h = await fetchHistory(SCORE_ID);
    makeChart(chart, {
      title: 'BTC cycle score, 0 to 100',
      series: [seriesFor(h)],
      bands: ZONES.filter((z) => BAND_COLOR[z.name]).map((z) => ({ from: z.from, to: z.to, label: z.name, color: BAND_COLOR[z.name] })),
      range: 'max',
      note: 'Early readings (2011 to 2013) rest on very little history.',
    });
    await timeInZones(views, h);
  } catch (e) {
    chart.append(el('div', 'macro-error', `History chart: ${e.message}`));
  }
}
