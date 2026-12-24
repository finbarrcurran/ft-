// price-cycles-math.js — formulas for price-cycles.js. No DOM. These charts look back from known events, so the START
// dates are chosen in hindsight by design; the paths after them are plain price ratios.

import { toTs } from '/chartmath.js';

const DAY = 86400;
const days = (a, b) => (toTs(b) - toTs(a)) / DAY;

// Hand-kept BTC cycle dates (daily closes, Coin Metrics) and the halving dates.
export const BOTTOMS = ['2015-01-14', '2018-12-15', '2022-11-09'];
export const PEAKS = ['2013-12-04', '2017-12-16', '2021-11-08', '2025-10-06'];
export const HALVINGS = ['2012-11-28', '2016-07-09', '2020-05-11', '2024-04-20'];

// pathFrom: price / price at the start, by calendar days since. It starts at the first close on or after start; null if
// that is more than 7 days later. end (a date) and maxDays stop it early.
export function pathFrom(dates, values, start, { maxDays = Infinity, end = null } = {}) {
  const i0 = dates.findIndex((d) => d >= start);
  if (i0 < 0 || days(start, dates[i0]) > 7) return null;
  const out = { start: dates[i0], base: values[i0], x: [], values: [] };
  for (let i = i0; i < dates.length; i++) {
    const n = days(dates[i0], dates[i]);
    if (n > maxDays || (end && dates[i] > end)) break;
    out.x.push(n);
    out.values.push(values[i] / values[i0]);
  }
  return out;
}

// at: a path's value n days in (its latest close up to then), null if the path is shorter.
export function at(path, n) {
  if (path.x[path.x.length - 1] < n) return null;
  let k = 0;
  while (k + 1 < path.x.length && path.x[k + 1] <= n) k++;
  return path.values[k];
}

// nearbyExtreme: the date of the highest (dir 1) or lowest (dir -1) close within w days either side of date; null unless
// the data covers that whole window.
export function nearbyExtreme(dates, values, date, dir, w = 180) {
  if (!dates.length || days(dates[0], date) < w || days(date, dates[dates.length - 1]) < w) return null;
  let best = -1;
  dates.forEach((d, i) => {
    if (Math.abs(days(date, d)) <= w && (best < 0 || dir * values[i] > dir * values[best])) best = i;
  });
  return best < 0 ? null : dates[best];
}

// markets splits closes into bear and bull markets. Bear: a fall of 20% or more from a closing high, to the lowest close
// before a 20% rise. Bull: from that low to the next such high. The first stretch counts as a bull from the first close;
// the last one is open.
export function markets(dates, values) {
  const out = [];
  let bear = false;
  let from = 0;
  let ext = 0; // the high of a bull or the low of a bear so far
  for (let i = 1; i < values.length; i++) {
    if (bear ? values[i] < values[ext] : values[i] > values[ext]) ext = i;
    else if (bear ? values[i] >= values[ext] * 1.2 : values[i] <= values[ext] * 0.8) {
      out.push({ kind: bear ? 'bear' : 'bull', start: dates[from], end: dates[ext], change: values[ext] / values[from] - 1 });
      from = ext;
      ext = i;
      bear = !bear;
    }
  }
  if (values.length) out.push({ kind: bear ? 'bear' : 'bull', start: dates[from], end: dates[dates.length - 1], change: values[values.length - 1] / values[from] - 1, open: true });
  return out;
}

// inversions: the first day of each run of at least min negative observations, leaving out runs that start within gap
// days of the last start kept.
export function inversions(dates, values, min = 10, gap = 365) {
  const out = [];
  let run = 0;
  values.forEach((v, i) => {
    run = v < 0 ? run + 1 : 0;
    if (run !== min) return;
    const s = dates[i - min + 1];
    if (!out.length || days(out[out.length - 1], s) > gap) out.push(s);
  });
  return out;
}

// lowAfter: the lowest close in the n days after a start. full is false when the data ends before the n days do.
export function lowAfter(dates, values, start, n = 730) {
  const p = pathFrom(dates, values, start, { maxDays: n });
  if (!p) return null;
  let k = 0;
  p.values.forEach((v, i) => { if (v < p.values[k]) k = i; });
  return { start: p.start, days: p.x[k], ratio: p.values[k], full: days(p.start, dates[dates.length - 1]) >= n };
}
