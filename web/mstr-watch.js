// mstr-watch.js — the "MSTR watch" sub-tab under Crypto Indicators (MSTR watch Phase 4B).
// Read-only view of GET /api/mstr-watch: eight funding-health metrics from Strategy's filings and the funding
// health label, with the BTC cycle score (Risk v2, from /api/series) beside it. The two are never combined.
// No timing prompts, and nothing here feeds the composite. All text is set with textContent.

import { makeChart } from '/chart.js';
import { renderScoreBlock } from '/risk-v2.js';

const STATUS_LABEL = { green: 'Green', amber: 'Amber', red: 'Red', not_found: 'Not found' };
const GROUPS = [
  { id: 'gate', title: 'Solvency gate', blurb: 'Cash cover, asset cover, bitcoin sales, dividends and the reserve. A red here is the serious kind.' },
  { id: 'stress', title: 'Market stress and valuation', blurb: 'How the market is pricing Strategy. Read these separately from the gate: the same colour means something different.' },
];
const LABEL_CLASS = { healthy: 'green', 'on watch': 'amber', stressed: 'red' };
const LABEL_TEXT = { healthy: 'Healthy', 'on watch': 'On watch', stressed: 'Stressed' };
const ZONE_COLOR = { amber: 'rgba(255,178,64,0.12)', red: 'rgba(245,80,110,0.12)' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

// sourceList: links only for https URLs; anything else is plain text.
function sourceList(sources) {
  const wrap = el('div', 'mstr-sources');
  const seen = new Set();
  for (const s of sources || []) {
    const key = `${s.label}|${s.url || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (s.url && s.url.startsWith('https://')) {
      const a = el('a', null, s.label);
      a.href = s.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      wrap.append(a);
    } else {
      wrap.append(el('span', null, s.label));
    }
  }
  return wrap;
}

function explain(description, extra, sources) {
  const d = el('details', 'mstr-explain');
  d.append(el('summary', null, 'What this means'));
  d.append(el('p', null, description));
  for (const line of extra.filter(Boolean)) d.append(el('p', 'mstr-small', line));
  d.append(sourceList(sources));
  return d;
}

function pill(status) {
  return el('span', `mstr-pill mstr-${status}`, STATUS_LABEL[status] || status);
}

function tile(m) {
  const t = el('div', `mstr-tile mstr-edge-${m.status}`);
  t.title = m.description;
  const head = el('div', 'mstr-tile-head');
  head.append(el('span', 'mstr-tile-name', `#${m.id} ${m.name}`), pill(m.status));
  t.append(head);
  t.append(el('div', 'mstr-value num', m.display));
  t.append(el('div', 'mstr-small', m.rule));
  const missing = (m.not_found || []).length ? `Not found: ${m.not_found.join('; ')}` : '';
  if (missing) t.append(el('div', 'mstr-small mstr-missing', missing));
  t.append(explain(m.description, [m.inputs ? `Worked from: ${m.inputs}` : ''], m.sources));
  return t;
}

const labelText = (f) => LABEL_TEXT[f.label] || 'Not known';
const labelClass = (f) => `mstr-${LABEL_CLASS[f.label] || 'not_found'}`;
const ids = (list) => (list || []).map((i) => `#${i}`).join(', ');

function labelDetail(f) {
  const parts = [];
  if ((f.drivers || []).length) parts.push(`driven by ${ids(f.drivers)}`);
  if ((f.missing || []).length) parts.push(`${f.checked} of 5 checked, no figure for ${ids(f.missing)}`);
  return parts.join('; ');
}

function fundingLine(f) {
  const box = el('div', 'mstr-funding');
  box.title = f.description;
  const line = el('div', 'mstr-asof');
  line.append(
    el('span', 'mstr-funding-title', 'Funding health'),
    el('span', `mstr-pill ${labelClass(f)}`, labelText(f)),
    el('span', null, `week ending ${f.as_of}`),
    el('span', null, labelDetail(f)),
  );
  box.append(line, explain(f.description, [], []));
  return box;
}

// stretches: consecutive weeks with the same label and the same drivers.
function stretches(history) {
  const out = [];
  for (const f of history) {
    const key = `${f.label}|${ids(f.drivers)}|${ids(f.missing)}`;
    const last = out[out.length - 1];
    if (last && last.key === key) {
      last.to = f.as_of;
      last.weeks += 1;
    } else {
      out.push({ key, f, from: f.as_of, to: f.as_of, weeks: 1 });
    }
  }
  return out;
}

function fundingHistory(history) {
  const box = el('div', 'mstr-funding-history');
  const strip = el('div', 'mstr-strip');
  for (const f of history) {
    const cell = el('span', `mstr-cell ${labelClass(f)}`);
    cell.title = [`${f.as_of}: ${labelText(f)}`, labelDetail(f)].filter(Boolean).join(', ');
    strip.append(cell);
  }
  box.append(strip);
  const d = el('details', 'mstr-explain');
  d.append(el('summary', null, 'Week by week'));
  for (const s of stretches(history).reverse()) {
    const when = s.weeks === 1 ? s.from : `${s.from} to ${s.to} (${s.weeks} weeks)`;
    d.append(el('p', 'mstr-small', [`${when}: ${labelText(s.f)}`, labelDetail(s.f)].filter(Boolean).join(', ')));
  }
  box.append(d);
  return box;
}

function header(v, score) {
  const r = v.result;
  const box = el('div', 'mstr-head');
  const line = el('div', 'mstr-asof');
  const updated = v.generated_at ? `${v.generated_at.slice(0, 16).replace('T', ' ')} UTC` : 'unknown';
  line.append(
    el('span', null, `Week ending ${r.as_of}`),
    el('span', null, `Latest 8-K filed ${r.latest_filing}`),
    el('span', null, `Last updated ${updated}`),
    el('span', `mstr-pill ${v.stale ? 'mstr-red' : 'mstr-green'}`, v.stale ? 'Stale' : 'Current'),
  );
  box.append(line);
  // Two columns: everything about Strategy on the left, the bitcoin score on the right, so the roll-up cannot be read
  // as covering the score.
  const pair = el('div', 'mstr-pair');
  const own = el('div', 'mstr-own');
  if (v.funding) own.append(fundingLine(v.funding));
  if (v.stale) own.append(el('div', 'mstr-warn', `Stale: ${(v.stale_reasons || []).join('; ')}`));
  for (const w of r.warnings || []) own.append(el('div', 'mstr-warn', w));
  own.append(el('div', 'mstr-rollup', `Roll-up: ${r.rollup}`));
  own.append(el('div', 'mstr-small', 'Roll-up rule: any red in the solvency gate = review now; two or more ambers = review this week.'));
  own.append(el('div', 'mstr-action', 'Action on a red:'));
  const btc = el('div', 'mstr-btc');
  pair.append(own, btc);
  box.append(pair);
  renderScoreBlock(btc, score.getList, score.openCard); // not awaited: funding health never waits for the score
  return box;
}

function infoBlock(items) {
  const box = el('div', 'mstr-info');
  for (const i of items) {
    const row = el('div', 'mstr-info-row');
    row.title = i.description;
    row.append(el('div', 'mstr-info-name', i.name), el('div', 'mstr-info-value num', i.display));
    row.append(explain(i.description, [], i.sources));
    box.append(row);
  }
  return box;
}

function eventBlock(events) {
  const box = el('div', 'mstr-events');
  for (const e of [...events].reverse()) {
    const row = el('div', 'mstr-event');
    row.append(el('span', 'mstr-event-date', e.date), el('span', null, e.text), sourceList([e.source]));
    box.append(row);
  }
  return box;
}

function chartFor(host, m, series) {
  const slot = el('div', 'mstr-chart');
  slot.title = m.description;
  host.append(slot);
  const points = (series && series.points) || [];
  const notes = [m.rule];
  if (m.id === 6) notes.push('0 = none, 1 = rate raised, 2 = skipped, deferred or cut');
  if (series && series.note) notes.push(`History ${series.note}.`);
  else if (series && series.from) notes.push(`History from ${series.from}.`);
  makeChart(slot, {
    title: `#${m.id} ${m.name}`,
    series: [{ label: m.name, dates: points.map((p) => p.date), values: points.map((p) => p.value), unit: m.unit === 'pct' ? '%' : '' }],
    bands: ((series && series.zones) || []).map((z) => ({ from: z.from, to: z.to, color: ZONE_COLOR[z.status] })),
    recessions: null,
    note: notes.join(' · '),
    ranges: ['1y', 'max'],
    range: 'max',
    height: 180,
  });
}

function section(title, blurb) {
  const s = el('section', 'mstr-section');
  s.append(el('h3', null, title));
  if (blurb) s.append(el('p', 'mstr-small', blurb));
  return s;
}

// renderMstrWatch draws the page into body. score = { getList, openCard } for the BTC cycle score block. A newer call for the same body (the user switched sub-tab) wins.
export async function renderMstrWatch(body, score) {
  const token = String(Date.now() + Math.random());
  body.dataset.token = token;
  body.textContent = '';
  body.append(el('div', 'macro-banner', 'MSTR watch: Strategy funding health from its 8-K and 10-Q filings. Read-only, not in the composite. Personal use only, not investment advice.'));
  const loading = el('div', 'empty', 'loading…');
  body.append(loading);
  let v;
  try {
    const r = await fetch('/api/mstr-watch', { credentials: 'same-origin' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    v = await r.json();
  } catch (e) {
    loading.textContent = `Could not load MSTR watch: ${e.message}`;
    return;
  }
  if (body.dataset.token !== token) return;
  loading.remove();
  if (!v.available) {
    body.append(el('div', 'mstr-warn', `No data yet: ${(v.stale_reasons || []).join('; ')}`));
    return;
  }
  const r = v.result;
  body.append(header(v, score));
  if ((v.funding_history || []).length) {
    const fh = section('Funding health by week', `Since ${v.history_since}. One cell per week, oldest first. Point at a cell to see the week. Early weeks had figures for only some of the five checks.`);
    fh.append(fundingHistory(v.funding_history));
    body.append(fh);
  }
  for (const g of GROUPS) {
    const s = section(g.title, g.blurb);
    const grid = el('div', 'mstr-grid');
    for (const m of r.metrics.filter((x) => x.group === g.id)) grid.append(tile(m));
    s.append(grid);
    body.append(s);
  }
  const info = section('Information only', 'No colour: context for the eight metrics above.');
  info.append(infoBlock(r.info || []));
  body.append(info);
  if ((r.events || []).length) {
    const ev = section('Reserve and USD Cash events', 'Money the board moved between the two cash pots. A move like this is not money leaving the company.');
    ev.append(eventBlock(r.events));
    body.append(ev);
  }
  const hist = section('Weekly history', `Since ${v.history_since}. Shaded areas are the amber and red levels, where they fall inside the chart.`);
  body.append(hist);
  const charts = el('div', 'mstr-charts');
  hist.append(charts);
  for (const g of GROUPS) {
    for (const m of r.metrics.filter((x) => x.group === g.id)) {
      chartFor(charts, m, (v.history || []).find((h) => h.id === m.id));
    }
  }
  if ((r.notes || []).length) {
    const n = el('details', 'mstr-explain mstr-notes');
    n.append(el('summary', null, 'Calculation notes'));
    for (const note of r.notes) n.append(el('p', 'mstr-small', note));
    body.append(n);
  }
}
