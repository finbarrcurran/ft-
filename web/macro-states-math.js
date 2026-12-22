// macro-states-math.js — helpers of the state charts (macro-states.js). No DOM. A history is { dates, values }, oldest first.

// Tile map positions: [column, row].
export const TILES = {
  AK: [0, 0], ME: [10, 0], VT: [9, 1], NH: [10, 1], WA: [0, 2], ID: [1, 2], MT: [2, 2], ND: [3, 2], MN: [4, 2], IL: [5, 2], WI: [6, 2], MI: [7, 2], NY: [8, 2], RI: [9, 2], MA: [10, 2],
  OR: [0, 3], NV: [1, 3], WY: [2, 3], SD: [3, 3], IA: [4, 3], IN: [5, 3], OH: [6, 3], PA: [7, 3], NJ: [8, 3], CT: [9, 3],
  CA: [0, 4], UT: [1, 4], CO: [2, 4], NE: [3, 4], MO: [4, 4], KY: [5, 4], WV: [6, 4], VA: [7, 4], MD: [8, 4], DE: [9, 4],
  AZ: [1, 5], NM: [2, 5], KS: [3, 5], AR: [4, 5], TN: [5, 5], NC: [6, 5], SC: [7, 5], DC: [8, 5],
  OK: [3, 6], LA: [4, 6], MS: [5, 6], AL: [6, 6], GA: [7, 6], HI: [0, 7], TX: [3, 7], FL: [8, 7],
};

const DAY = 86400000;
const mi = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;

// yearChange: difference from the same month a year earlier; months without one are left out.
export function yearChange(h) {
  const at = new Map(h.dates.map((d, i) => [mi(d), h.values[i]]));
  const out = { dates: [], values: [] };
  h.dates.forEach((d, i) => {
    const b = at.get(mi(d) - 12);
    if (b === undefined) return;
    out.dates.push(d);
    out.values.push(h.values[i] - b);
  });
  return out;
}

// sahm: the 3-month average less the lowest 3-month average of the 12 months before. An average needs its three months;
// the comparison needs at least 6 of the 12 earlier averages, so one missing month does not blank a year.
export function sahm(h) {
  const at = new Map(h.dates.map((d, i) => [mi(d), h.values[i]]));
  const avg = new Map();
  for (const m of at.keys()) if (at.has(m - 1) && at.has(m - 2)) avg.set(m, (at.get(m) + at.get(m - 1) + at.get(m - 2)) / 3);
  const out = { dates: [], values: [] };
  for (const d of h.dates) {
    const m = mi(d);
    if (!avg.has(m)) continue;
    const before = [];
    for (let k = 1; k <= 12; k++) if (avg.has(m - k)) before.push(avg.get(m - k));
    if (before.length < 6) continue;
    out.dates.push(d);
    out.values.push(avg.get(m) - Math.min(...before));
  }
  return out;
}

// average4 is the 4-week average of a weekly series; a week without the three before it is left out.
export function average4(h) {
  const out = { dates: [], values: [] };
  for (let i = 3; i < h.dates.length; i++) {
    if (Date.parse(h.dates[i]) - Date.parse(h.dates[i - 3]) !== 21 * DAY) continue;
    out.dates.push(h.dates[i]);
    out.values.push((h.values[i] + h.values[i - 1] + h.values[i - 2] + h.values[i - 3]) / 4);
  }
  return out;
}

// claimsChange: 4-week average against the one 52 weeks earlier, percent.
export function claimsChange(h) {
  const a = average4(h);
  const at = new Map(a.dates.map((d, i) => [Date.parse(d), a.values[i]]));
  const out = { dates: [], values: [] };
  a.dates.forEach((d, i) => {
    const b = at.get(Date.parse(d) - 364 * DAY);
    if (!b) return;
    out.dates.push(d);
    out.values.push((a.values[i] / b - 1) * 100);
  });
  return out;
}

// perHead: a 4-week average as a percent of the newest population figure from an earlier year (population in thousands).
export function perHead(claims, pop) {
  const a = average4(claims);
  const out = { dates: [], values: [] };
  let j = -1;
  a.dates.forEach((d, i) => {
    while (j + 1 < pop.dates.length && pop.dates[j + 1].slice(0, 4) < d.slice(0, 4)) j++;
    if (j < 0) return;
    out.dates.push(d);
    out.values.push(a.values[i] / (pop.values[j] * 1000) * 100);
  });
  return out;
}

// countStates: on each date, how many states pass, and how many had a value. Dates with fewer than min states are left out.
export function countStates(hists, pass, min = 40) {
  const by = new Map();
  for (const h of hists) {
    h.dates.forEach((d, i) => {
      const r = by.get(d) || { n: 0, of: 0 };
      r.of++;
      if (pass(h.values[i])) r.n++;
      by.set(d, r);
    });
  }
  const dates = [...by.keys()].filter((d) => by.get(d).of >= min).sort();
  return { dates, values: dates.map((d) => by.get(d).n), of: dates.map((d) => by.get(d).of) };
}
