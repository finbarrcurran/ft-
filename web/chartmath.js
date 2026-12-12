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
