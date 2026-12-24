// chartmath.js — pure helpers for the shared chart (chart.js). No DOM, so they are unit-tested under node
// (web_test/chartmath.test.mjs). Dates are 'YYYY-MM-DD' strings; timestamps are unix seconds (UTC), what uPlot wants.

export function toTs(d) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7), day = +d.slice(8, 10);
  return Date.UTC(y, m - 1, day) / 1000;
}

const DAY = 86400;

// recessionSpans turns an NBER-style 0/1 series (value >= 0.5 means "in recession") into [startTs, endTs] spans.
// A span ends where the first non-recession observation begins (monthly data are dated the 1st, so the last
// recession month is covered to the end of that month); at the end of the series it runs 31 days past the last point.
export function recessionSpans(dates, values) {
  const out = [];
  let start = null;
  for (let i = 0; i < dates.length; i++) {
    const on = values[i] >= 0.5;
    if (on && start === null) start = toTs(dates[i]);
    if (!on && start !== null) {
      out.push([start, toTs(dates[i])]);
      start = null;
    }
  }
  if (start !== null && dates.length) out.push([start, toTs(dates[dates.length - 1]) + 31 * DAY]);
  return out;
}

// alignSeries merges several {dates, values} series onto one sorted x axis (uPlot's aligned-data layout); a series
// with no value on a date gets null there. Returns {x, ys}. When every series shares one date array this is a copy.
export function alignSeries(list) {
  if (!list.length) return { x: [], ys: [] };
  const first = list[0].dates;
  if (list.every((s) => s.dates === first || (s.dates.length === first.length && s.dates[0] === first[0] && s.dates[s.dates.length - 1] === first[first.length - 1] && s.dates.every((d, i) => d === first[i])))) {
    return { x: first.map(toTs), ys: list.map((s) => s.values.slice()) };
  }
  const set = new Set();
  for (const s of list) for (const d of s.dates) set.add(d);
  const all = Array.from(set).sort();
  const idx = new Map(all.map((d, i) => [d, i]));
  const ys = list.map((s) => {
    const col = new Array(all.length).fill(null);
    for (let i = 0; i < s.dates.length; i++) col[idx.get(s.dates[i])] = s.values[i];
    return col;
  });
  return { x: all.map(toTs), ys };
}

// alignNumeric is alignSeries for a number axis (days since an event, day of the year): each series gives x and values.
export function alignNumeric(list) {
  const all = Array.from(new Set(list.flatMap((s) => s.x))).sort((a, b) => a - b);
  const idx = new Map(all.map((v, i) => [v, i]));
  const ys = list.map((s) => {
    const col = new Array(all.length).fill(null);
    s.x.forEach((v, i) => { col[idx.get(v)] = s.values[i] === undefined ? null : s.values[i]; });
    return col;
  });
  return { x: all, ys };
}

// rangeStart is the timestamp a range button starts at, counted back from the last point; null means "all".
export function rangeStart(key, lastTs) {
  const years = { '1y': 1, '3y': 3, '5y': 5, '10y': 10, '20y': 20 }[key];
  if (!years) return null;
  const d = new Date(lastTs * 1000);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.getTime() / 1000;
}

// canLog: a log axis needs every value above zero.
export function canLog(columns) {
  for (const col of columns) for (const v of col) if (v !== null && v !== undefined && !(v > 0)) return false;
  return true;
}

// fmtNum: compact, unit-aware number for the hover readout and axes.
export function fmtNum(v, unit) {
  if (v === null || v === undefined || Number.isNaN(v)) return '–';
  const a = Math.abs(v);
  let s;
  if (a >= 1e12) s = (v / 1e12).toFixed(2) + 'T';
  else if (a >= 1e9) s = (v / 1e9).toFixed(2) + 'B';
  else if (a >= 1e6) s = (v / 1e6).toFixed(2) + 'M';
  else if (a >= 1e4) s = Math.round(v).toLocaleString('en-US');
  else if (a >= 100) s = v.toFixed(1);
  else if (a >= 1) s = v.toFixed(2);
  else s = v.toPrecision(3);
  if (unit === '%' || unit === 'pct pts') return s + (unit === '%' ? '%' : ' pp');
  return s;
}

// pctText formats a percent change to one decimal. A real move too small for that reads "<0.1%", never "-0.0%".
// plus adds a "+" to rises.
export function pctText(p, plus = false) {
  if (p === 0) return '0.0%';
  if (Math.abs(p) < 0.05) return '<0.1%';
  return `${plus && p > 0 ? '+' : ''}${p.toFixed(1)}%`;
}

// clipBands drops bands that are not usable (missing or NaN edges) and orders each one low to high.
export function clipBands(bands) {
  return (bands || [])
    .filter((b) => Number.isFinite(b.from) && Number.isFinite(b.to))
    .map((b) => (b.from <= b.to ? b : { ...b, from: b.to, to: b.from }));
}

// drawdownPct: percent below the running high, 0 at a new high, negative otherwise. Uses only values up to each point.
export function drawdownPct(values) {
  let hi = -Infinity;
  return values.map((v) => {
    if (v === null || v === undefined) return null;
    if (v > hi) hi = v;
    return hi > 0 ? (v / hi - 1) * 100 : null;
  });
}

// movingAverage: trailing mean of the last n observations (null until n are available). Computed here, not stored.
export function movingAverage(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

// roiPct: percent return since the first observation on or after startTs (null before it). Computed here, not stored.
export function roiPct(dates, values, startTs) {
  let base = null;
  return values.map((v, i) => {
    if (toTs(dates[i]) < startTs) return null;
    if (base === null) base = v;
    return base ? (v / base - 1) * 100 : null;
  });
}

// logTicks gives the ticks of a log axis: powers of ten over a wide range, 1-2-5 over a middling one, 1 to 9 over a narrow one.
export function logTicks(lo, hi) {
  const decades = Math.log10(hi / lo);
  const steps = decades > 3 ? [1] : decades > 0.9 ? [1, 2, 5] : decades > 0.3 ? [1, 1.5, 2, 3, 4, 5, 6, 8] : [1, 1.2, 1.4, 1.6, 1.8, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5];
  const out = [];
  for (let k = Math.floor(Math.log10(lo)); k <= Math.ceil(Math.log10(hi)); k++) {
    for (const m of steps) {
      const v = Number((m * 10 ** k).toPrecision(6));
      if (v >= lo && v <= hi) out.push(v);
    }
  }
  return out;
}

// minusSeries is a minus b on the dates both have.
export function minusSeries(a, b) {
  const at = new Map(b.dates.map((d, i) => [d, b.values[i]]));
  const out = { ...a, dates: [], values: [], unit: 'pct pts' };
  a.dates.forEach((d, i) => {
    if (!at.has(d)) return;
    out.dates.push(d);
    out.values.push(a.values[i] - at.get(d));
  });
  return out;
}

// trailingSum adds up the last n observations.
export function trailingSum(h, n) {
  const out = { dates: [], values: [] };
  let s = 0;
  h.values.forEach((v, i) => {
    s += v - (i >= n ? h.values[i - n] : 0);
    if (i < n - 1) return;
    out.dates.push(h.dates[i]);
    out.values.push(s);
  });
  return out;
}

// momPct is the percent change on the month before (monthly series). A month whose previous month is missing is left out.
export function momPct(h) {
  const out = { dates: [], values: [] };
  for (let i = 1; i < h.dates.length; i++) {
    if (toTs(h.dates[i]) - toTs(h.dates[i - 1]) > 31 * 86400 || h.values[i - 1] <= 0) continue;
    out.dates.push(h.dates[i]);
    out.values.push((h.values[i] / h.values[i - 1] - 1) * 100);
  }
  return out;
}

// change is the difference on the observation before. After a gap (over 40 days) there is no change to show.
export function change(h) {
  const out = { dates: [], values: [] };
  for (let i = 1; i < h.dates.length; i++) {
    if (toTs(h.dates[i]) - toTs(h.dates[i - 1]) > 40 * 86400) continue;
    out.dates.push(h.dates[i]);
    out.values.push(h.values[i] - h.values[i - 1]);
  }
  return out;
}

// yoyPct compares each value with the newest one dated at least a year earlier, at most 10 days further back. Dates with
// none, or with a base of zero or below, are left out.
export function yoyPct(h) {
  const out = { dates: [], values: [] };
  const ts = h.dates.map(toTs);
  let j = -1;
  h.dates.forEach((d, i) => {
    const t = new Date(ts[i] * 1000);
    const want = Date.UTC(t.getUTCFullYear() - 1, t.getUTCMonth(), t.getUTCDate()) / 1000;
    while (ts[j + 1] <= want) j++;
    if (j < 0 || want - ts[j] > 10 * 86400 || h.values[j] <= 0) return;
    out.dates.push(d);
    out.values.push((h.values[i] / h.values[j] - 1) * 100);
  });
  return out;
}

// applyTransform computes a derived view of a history in the browser (nothing is stored): drawdown from the running
// high, a trailing average or sum of n observations, or the percent change on a year earlier.
export function applyTransform(h, spec) {
  if (!spec) return { dates: h.dates, values: h.values, unit: h.unit };
  if (spec === 'drawdown') return { dates: h.dates, values: drawdownPct(h.values), unit: '%' };
  const m = /^ma:(\d+)$/.exec(spec);
  if (m) return { dates: h.dates, values: movingAverage(h.values, +m[1]), unit: h.unit };
  const sm = /^sum:(\d+)$/.exec(spec);
  if (sm) return { ...trailingSum(h, +sm[1]), unit: h.unit };
  if (spec === 'odds') return { dates: h.dates, values: h.values.map((v) => (v < 100 ? v / (100 - v) : null)), unit: 'ratio' }; // a share in % as a ratio to the rest
  if (spec === 'base100') return { dates: h.dates, values: h.values.map((v) => (v / h.values[0]) * 100), unit: 'index' };
  if (spec === 'chg') return { ...change(h), unit: h.unit };
  if (spec === 'mom') return { ...momPct(h), unit: '%' };
  if (spec === 'yoy') return { ...yoyPct(h), unit: '%' };
  throw new Error(`unknown transform ${spec}`);
}
