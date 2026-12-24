// sentiment-math.js — formulas for sentiment.js. No DOM. Causal: each value uses its own date and earlier ones.

import { toTs } from '/chartmath.js';

const DAY = 86400;

// changeOverDays: percent change from the newest value dated at least n days earlier; null if that one is more than 7
// days older than asked (a hole in the data, not a 30-day change).
export function changeOverDays(dates, values, n) {
  let j = -1;
  return dates.map((d, i) => {
    const want = toTs(d) - n * DAY;
    while (j + 1 < i && toTs(dates[j + 1]) <= want) j++;
    if (j < 0 || want - toTs(dates[j]) > 7 * DAY || !values[j]) return null;
    return (values[i] / values[j] - 1) * 100;
  });
}

// fillDates lists every calendar day from first to last with null where there is no value, so a missing day is a gap.
export function fillDates(h) {
  const out = { dates: [], values: [] };
  if (!h.dates.length) return out;
  const m = new Map(h.dates.map((d, i) => [d, h.values[i]]));
  for (let t = toTs(h.dates[0]); t <= toTs(h.dates[h.dates.length - 1]); t += DAY) {
    const d = new Date(t * 1000).toISOString().slice(0, 10);
    out.dates.push(d);
    out.values.push(m.has(d) ? m.get(d) : null);
  }
  return out;
}

// ratioOnDates divides a by b on the dates both have.
export function ratioOnDates(a, b) {
  const m = new Map(b.dates.map((d, i) => [d, b.values[i]]));
  const out = { dates: [], values: [] };
  a.dates.forEach((d, i) => {
    if (!m.get(d)) return;
    out.dates.push(d);
    out.values.push(a.values[i] / m.get(d));
  });
  return out;
}
