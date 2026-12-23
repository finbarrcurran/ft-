// price-momentum-math.js — formulas for price-momentum.js. No DOM. Causal: the value at i uses inputs 0..i only.

import { ema } from '/price-math.js';

export function macd(values, fast = 12, slow = 26, sig = 9) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const m = values.map((_, i) => (f[i] === null || s[i] === null ? null : f[i] - s[i]));
  const signal = ema(m, sig);
  return { macd: m, signal, hist: m.map((v, i) => (signal[i] === null ? null : v - signal[i])) };
}

// Bollinger Bands with the population standard deviation of the last n closes.
export function bollinger(values, n = 20, k = 2) {
  const mid = new Array(values.length).fill(null);
  const high = mid.slice();
  const low = mid.slice();
  for (let i = n - 1; i < values.length; i++) {
    let m = 0;
    for (let j = i - n + 1; j <= i; j++) m += values[j] / n;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (values[j] - m) ** 2 / n;
    const sd = Math.sqrt(v);
    mid[i] = m;
    high[i] = m + k * sd;
    low[i] = m - k * sd;
  }
  return { mid, high, low };
}

// logReturns: ln(v[i] / v[i-1]), null at the first value.
export function logReturns(values) {
  return values.map((v, i) => (i ? Math.log(v / values[i - 1]) : null));
}

// volatility: sample standard deviation of the last n daily log returns, scaled to a year, in percent.
export function volatility(values, n, perYear) {
  const r = logReturns(values);
  const out = new Array(values.length).fill(null);
  for (let i = n; i < values.length; i++) {
    let m = 0;
    for (let j = i - n + 1; j <= i; j++) m += r[j] / n;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (r[j] - m) ** 2 / (n - 1);
    out[i] = Math.sqrt(v * perYear) * 100;
  }
  return out;
}

// commonCloses keeps the dates both assets have; nothing is filled in for the other days.
export function commonCloses(a, b) {
  const m = new Map(b.dates.map((d, i) => [d, b.values[i]]));
  const out = { dates: [], a: [], b: [] };
  a.dates.forEach((d, i) => {
    if (!m.has(d)) return;
    out.dates.push(d);
    out.a.push(a.values[i]);
    out.b.push(m.get(d));
  });
  return out;
}

// correlation (Pearson) of two equally long columns; null with fewer than need complete pairs or no movement.
export function correlation(x, y, need) {
  let n = 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < x.length; i++) if (x[i] !== null && y[i] !== null) { n++; mx += x[i]; my += y[i]; }
  if (n < need || n < 2) return null;
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < x.length; i++) {
    if (x[i] === null || y[i] === null) continue;
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

export function rollingCorrelation(x, y, n) {
  return x.map((_, i) => (i < n ? null : correlation(x.slice(i - n + 1, i + 1), y.slice(i - n + 1, i + 1), n)));
}
