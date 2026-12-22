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
