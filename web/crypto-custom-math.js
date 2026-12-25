// crypto-custom-math.js — the calculations behind crypto-custom.js. No DOM, so node can test them.

import { movingAverage, toTs } from '/chartmath.js';

// ribbons: the 30 and 60 day means of the hash rate, and each stretch with the short one below the long one. end is the
// first day it is back at or above (null while it lasts); low is the deepest gap in %.
export function ribbons(h) {
  const [fast, slow] = [30, 60].map((n) => movingAverage(h.values, n));
  const below = h.dates.map((_, i) => (slow[i] !== null && fast[i] < slow[i] ? 1 : 0));
  const spells = [];
  let cur = null;
  h.dates.forEach((d, i) => {
    if (below[i]) {
      if (!cur) spells.push((cur = { start: d, end: null, low: 0 }));
      cur.low = Math.min(cur.low, (fast[i] / slow[i] - 1) * 100);
    } else if (cur) {
      cur.end = d;
      cur = null;
    }
  });
  const last = h.dates[h.dates.length - 1];
  for (const s of spells) s.days = (toTs(s.end || last) - toTs(s.start)) / 86400;
  return { fast, slow, below, spells };
}
