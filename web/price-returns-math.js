// price-returns-math.js — formulas for price-returns.js. No DOM. Returns are in percent.

import { toTs } from '/chartmath.js';

const DAY = 86400;
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// roiOver: close / the close on or before n calendar days earlier. Null when that close is more than 7 days older than asked.
export function roiOver(dates, values, n) {
  let j = -1;
  return dates.map((d, i) => {
    const want = toTs(d) - n * DAY;
    while (j + 1 < i && toTs(dates[j + 1]) <= want) j++;
    if (j < 0 || want - toTs(dates[j]) > 7 * DAY) return null;
    return (values[i] / values[j] - 1) * 100;
  });
}

const YEAR = (d) => Number(d.slice(0, 4));
const PART = {
  month: (d) => Number(d.slice(5, 7)) - 1,
  quarter: (d) => Math.floor((Number(d.slice(5, 7)) - 1) / 3),
  year: () => 0,
};

// periodReturns: last close of each month, quarter or year against the last close of the one before. The first period in
// the data has nothing to compare with and is left out. partial: the period today falls in, so it is not finished.
export function periodReturns(dates, values, kind, today) {
  const key = (d) => `${YEAR(d)}/${PART[kind](d)}`;
  const ends = [];
  dates.forEach((d, i) => {
    const k = key(d);
    if (ends.length && ends[ends.length - 1].k === k) ends[ends.length - 1].v = values[i];
    else ends.push({ k, year: YEAR(d), part: PART[kind](d), v: values[i] });
  });
  return ends.slice(1).map((e, i) => ({ year: e.year, part: e.part, ret: (e.v / ends[i].v - 1) * 100, partial: e.k === key(today) }));
}

// byMonth: mean, median and count of finished monthly returns for each calendar month.
export function byMonth(months) {
  return MONTHS.map((name, m) => {
    const xs = months.filter((r) => r.part === m && !r.partial).map((r) => r.ret);
    return { name, mean: mean(xs), median: median(xs), n: xs.length };
  });
}

// dailyMeans: average one-bar return by weekday (Monday first) and by calendar month, using the bar's own date.
export function dailyMeans(dates, values) {
  const week = Array.from({ length: 7 }, () => []);
  const month = Array.from({ length: 12 }, () => []);
  for (let i = 1; i < dates.length; i++) {
    const r = (values[i] / values[i - 1] - 1) * 100;
    week[(new Date(toTs(dates[i]) * 1000).getUTCDay() + 6) % 7].push(r);
    month[PART.month(dates[i])].push(r);
  }
  const sum = (names, g) => names.map((name, k) => ({ name, mean: mean(g[k]), n: g[k].length })).filter((x) => x.n);
  return { weekday: sum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], week), month: sum(MONTHS, month) };
}

const dayOfYear = (d) => (toTs(d) - toTs(`${d.slice(0, 4)}-01-01`)) / DAY + 1;

// yearPaths: each year's return since the previous year's last close, by day of the year (day 0 = 0%).
export function yearPaths(dates, values) {
  const out = new Map();
  let base = null;
  dates.forEach((d, i) => {
    const y = YEAR(d);
    if (i && YEAR(dates[i - 1]) !== y) base = YEAR(dates[i - 1]) === y - 1 ? values[i - 1] : null;
    if (base === null) return;
    if (!out.has(y)) out.set(y, { x: [0], values: [0] });
    out.get(y).x.push(dayOfYear(d));
    out.get(y).values.push((values[i] / base - 1) * 100);
  });
  return out;
}

// medianPath: for each day of the year, the median across the paths, each at its latest value on or before that day.
export function medianPath(paths) {
  const at = paths.map(() => 0);
  const out = { x: [], values: [] };
  for (let day = 0; paths.length && day <= 365; day++) {
    paths.forEach((p, k) => { while (at[k] + 1 < p.x.length && p.x[at[k] + 1] <= day) at[k]++; });
    out.x.push(day);
    out.values.push(median(paths.map((p, k) => p.values[at[k]])));
  }
  return out;
}

// yearFalls: the deepest fall from a high to a later close, both inside the year, in percent (0 or below).
export function yearFalls(dates, values) {
  const out = new Map();
  let high = 0;
  dates.forEach((d, i) => {
    const y = YEAR(d);
    if (!out.has(y)) {
      out.set(y, 0);
      high = 0;
    }
    high = Math.max(high, values[i]);
    out.set(y, Math.min(out.get(y), (values[i] / high - 1) * 100));
  });
  return out;
}
