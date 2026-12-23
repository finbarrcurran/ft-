// price-extras-math.js — formulas for price-extras.js. No DOM. Unless said otherwise the value at a date uses that date
// and earlier ones only.

import { toTs } from '/chartmath.js';
import { sma, ema, weekEnd } from '/price-math.js';

const DAY = 86400;

// piCycle: the published settings. Top: 111-day average against twice the 350-day one. Bottom: 150-day EMA against 0.745
// times the 471-day average.
export function piCycle(values) {
  const times = (xs, k) => xs.map((v) => (v === null ? null : v * k));
  return { fast: sma(values, 111), slow: times(sma(values, 350), 2), ema150: ema(values, 150), low: times(sma(values, 471), 0.745) };
}

// runningWeekly: the n-week average as it stood each day: the last n-1 finished weeks' closes and that day's close.
export function runningWeekly(dates, values, n) {
  const done = []; // closes of finished weeks
  let sum = 0; // of the last n-1 of them
  let cur = null;
  return dates.map((d, i) => {
    const w = weekEnd(d);
    if (cur !== null && w !== cur) {
      done.push(values[i - 1]);
      sum += values[i - 1];
      if (done.length > n - 1) sum -= done[done.length - n];
    }
    cur = w;
    return done.length >= n - 1 ? (sum + values[i]) / n : null;
  });
}

// strength: how many of the 20, 50, 100 and 200-day and the 20 and 50-week averages price is above (0 to 6).
export function strength(dates, values) {
  const avgs = [...[20, 50, 100, 200].map((n) => sma(values, n)), ...[20, 50].map((n) => runningWeekly(dates, values, n))];
  return values.map((v, i) => (avgs.some((a) => a[i] === null) ? null : avgs.filter((a) => v > a[i]).length));
}

// daysSince: calendar days since the last one-bar move of at least pct percent up (dir 1) or down (dir -1); null before
// the first.
export function daysSince(dates, values, pct, dir) {
  let last = null;
  return dates.map((d, i) => {
    if (i && dir * (values[i] / values[i - 1] - 1) * 100 >= pct - 1e-9) last = toTs(d);
    return last === null ? null : (toTs(d) - last) / DAY;
  });
}

// cheapest: how far closes sit from their own week's (or month's) average, in percent, averaged by weekday (or day of the
// month). Whole periods only: the one from falls in, the first in the data and the one today falls in are left out. Looks
// back over whole periods, so it describes the past and is not a signal.
export function cheapest(dates, values, kind, from, today) {
  const period = kind === 'week' ? weekEnd : (d) => d.slice(0, 7);
  const slot = kind === 'week' ? (d) => (new Date(toTs(d) * 1000).getUTCDay() + 6) % 7 : (d) => Number(d.slice(8)) - 1;
  const groups = new Map();
  dates.forEach((d, i) => {
    const k = period(d);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  });
  const skip = new Set([dates.length ? period(dates[0]) : null, period(today)]);
  const sum = Array.from({ length: kind === 'week' ? 7 : 31 }, () => [0, 0]);
  let periods = 0;
  for (const [k, idx] of groups) {
    if (skip.has(k) || (from && dates[idx[0]] < from) || (from && period(from) === k)) continue;
    periods++;
    const m = idx.reduce((s, i) => s + values[i], 0) / idx.length;
    for (const i of idx) {
      const c = sum[slot(dates[i])];
      c[0] += (values[i] / m - 1) * 100;
      c[1]++;
    }
  }
  return { periods, slots: sum.map(([s, n]) => ({ mean: n ? s / n : null, n })) };
}

// benford: share of closes starting with each digit 1 to 9, and the share Benford's law gives, in percent.
export function benford(values) {
  const n = new Array(9).fill(0);
  for (const v of values) n[Number(v.toExponential(10)[0]) - 1]++;
  return { actual: n.map((x) => (100 * x) / values.length), law: n.map((_, i) => 100 * Math.log10(1 + 1 / (i + 1))) };
}
