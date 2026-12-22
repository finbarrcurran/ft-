// price-math.js — the shared formulas of the price engine (price-engine.js). No DOM: tested under node against values
// worked out separately (web_test/price-math.test.mjs). Arrays run oldest first. Every function is causal: the value at i
// uses inputs 0..i only, and is null until enough inputs exist (never a partial window).

import { movingAverage, toTs } from '/chartmath.js';

export const sma = movingAverage;

// ema: alpha = 2/(n+1), seeded with the simple average of the first n values. Leading nulls are skipped.
export function ema(values, n) {
  const out = new Array(values.length).fill(null);
  let first = 0;
  while (first < values.length && values[first] === null) first++;
  if (values.length - first < n) return out;
  let e = 0;
  for (let i = first; i < first + n; i++) e += values[i] / n;
  out[first + n - 1] = e;
  const a = 2 / (n + 1);
  for (let i = first + n; i < values.length; i++) {
    e = a * values[i] + (1 - a) * e;
    out[i] = e;
  }
  return out;
}

// rsi with Wilder smoothing: the first average is the simple mean of the first n moves.
export function rsi(values, n = 14) {
  const out = new Array(values.length).fill(null);
  let up = 0;
  let down = 0;
  for (let i = 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const u = Math.max(d, 0);
    const w = Math.max(-d, 0);
    if (i <= n) {
      up += u / n;
      down += w / n;
    } else {
      up = (up * (n - 1) + u) / n;
      down = (down * (n - 1) + w) / n;
    }
    if (i >= n) out[i] = up + down === 0 ? 50 : (100 * up) / (up + down);
  }
  return out;
}

const DAY = 86400;

// weekEnd is the Sunday (unix seconds) that ends a date's ISO week.
export function weekEnd(date) {
  const t = toTs(date);
  const dow = (new Date(t * 1000).getUTCDay() + 6) % 7; // Monday = 0
  return t + (6 - dow) * DAY;
}

// weekly keeps the last close of each ISO week, dated by that close. provisional: the newest week has not ended by today.
export function weekly(dates, values, today) {
  const out = { dates: [], values: [], provisional: false };
  let cur = null;
  for (let i = 0; i < dates.length; i++) {
    const w = weekEnd(dates[i]);
    if (w === cur) {
      out.dates[out.dates.length - 1] = dates[i];
      out.values[out.values.length - 1] = values[i];
    } else {
      out.dates.push(dates[i]);
      out.values.push(values[i]);
      cur = w;
    }
  }
  if (cur !== null && today) out.provisional = cur >= toTs(today);
  return out;
}

// crosses finds where a moves from at-or-below b to above it (up) or from at-or-above to below it (down).
export function crosses(a, b) {
  const out = [];
  let side = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === null || b[i] === null) continue;
    const s = Math.sign(a[i] - b[i]);
    if (s !== 0 && side !== 0 && s !== side) out.push({ i, up: s > 0 });
    if (s !== 0) side = s;
  }
  return out;
}

// ratioOf divides two columns, null where either is missing.
export function ratioOf(a, b) {
  return a.map((v, i) => (v === null || b[i] === null || b[i] === undefined || b[i] === 0 ? null : v / b[i]));
}

// insertSorted puts v into an ascending array and returns how many of its values are <= v.
function insertSorted(sorted, v) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  sorted.splice(lo, 0, v);
  return lo + 1;
}

// expandingPercentile: share (0 to 1) of the values so far, this one included, that are at or below it. Same rule as the
// stored percentiles. Null until min values exist; nulls in the input stay null and are not counted.
export function expandingPercentile(values, min) {
  const sorted = [];
  return values.map((v) => {
    if (v === null || v === undefined) return null;
    const le = insertSorted(sorted, v);
    return sorted.length < min ? null : le / sorted.length;
  });
}

// expandingQuantiles: for each probability, the quantile (straight line between neighbours) of the values so far.
export function expandingQuantiles(values, probs, min) {
  const sorted = [];
  const out = probs.map(() => new Array(values.length).fill(null));
  values.forEach((v, i) => {
    if (v === null || v === undefined) return;
    insertSorted(sorted, v);
    if (sorted.length < min) return;
    probs.forEach((p, k) => {
      const pos = p * (sorted.length - 1);
      const j = Math.floor(pos);
      out[k][i] = j + 1 < sorted.length ? sorted[j] + (pos - j) * (sorted[j + 1] - sorted[j]) : sorted[j];
    });
  });
  return out;
}
