// price-regression-math.js — formulas for price-regression.js. No DOM. Causal: the value at a date uses that date and
// earlier ones only.

import { toTs } from '/chartmath.js';
import { ratioOf, sma, expandingPercentile, expandingQuantiles } from '/price-math.js';

const DAY = 86400;

// runningFit is a least-squares line kept up to date one point at a time.
function runningFit() {
  let n = 0;
  let mx = 0;
  let my = 0;
  let sxx = 0;
  let sxy = 0;
  return {
    add(x, y) {
      n++;
      const dx = x - mx;
      mx += dx / n;
      my += (y - my) / n;
      sxx += dx * (x - mx);
      sxy += dx * (y - my);
    },
    at: (x, min) => (n < min || sxx === 0 ? null : my + (sxy / sxx) * (x - mx)),
  };
}

// logRegression: ln(price) on ln(days since origin), refitted at every date on data up to it. line is in price units, gap
// is ln(price) minus the line. cool is the same fit using only earlier days whose price was at or below the line then
// (days before the line exists all count).
export function logRegression(dates, values, origin, min = 365) {
  const o = toTs(origin);
  const all = runningFit();
  const cool = runningFit();
  const out = { line: [], gap: [], cool: [] };
  dates.forEach((d, i) => {
    const days = (toTs(d) - o) / DAY;
    if (!(days > 0) || !(values[i] > 0)) {
      out.line.push(null);
      out.gap.push(null);
      out.cool.push(null);
      return;
    }
    const x = Math.log(days);
    const y = Math.log(values[i]);
    all.add(x, y);
    const f = all.at(x, min);
    const c = f === null ? null : cool.at(x, min);
    out.line.push(f === null ? null : Math.exp(f));
    out.gap.push(f === null ? null : y - f);
    out.cool.push(c === null ? null : Math.exp(c));
    if (f === null || y <= f) cool.add(x, y);
  });
  return out;
}

// gapBands: the line moved by the expanding quantiles of its past gaps, after min gaps.
export function gapBands(line, gap, probs, min = 365) {
  return expandingQuantiles(gap, probs, min).map((q) => q.map((v, i) => (v === null ? null : line[i] * Math.exp(v))));
}

// corridor: the 140-day average times the expanding 5th and 95th percentile of price / that average. position is the
// expanding percentile (0 to 1) of the same ratio: the stored d_*_corridor_position series.
export function corridor(values, n = 140, min = 365) {
  const mid = sma(values, n);
  const ratio = ratioOf(values, mid);
  const [lo, hi] = expandingQuantiles(ratio, [0.05, 0.95], min);
  const times = (q) => q.map((v, i) => (v === null ? null : v * mid[i]));
  return { mid, ratio, low: times(lo), high: times(hi), position: expandingPercentile(ratio, min) };
}
