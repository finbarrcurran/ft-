// macro-custom-math.js — helpers of the "More charts" that are not plain lines (macro-custom.js). No DOM.

const DAY = 86400000;
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

// shiftDate moves a date back by whole months, keeping the day when it exists.
export function shiftDate(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, last))).toISOString().slice(0, 10);
}

// valueOn: the newest value on or before a date, at most 7 days older; null otherwise.
export function valueOn(h, date) {
  let lo = 0;
  let hi = h.dates.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (h.dates[mid] <= date) lo = mid + 1;
    else hi = mid;
  }
  return lo && days(h.dates[lo - 1], date) <= 7 ? h.values[lo - 1] : null;
}

// curveOn gives { x, values } for the maturities (in order) that have a value on that date.
export function curveOn(hists, date) {
  const out = { x: [], values: [] };
  hists.forEach((h, i) => {
    const v = valueOn(h, date);
    if (v === null) return;
    out.x.push(i);
    out.values.push(v);
  });
  return out;
}

// inversionEpisodes uses the rule of the price engine's inversion view: a start is the first day of at least `min`
// negative readings in a row; a new run within `gap` days of the last start kept belongs to that episode. end is the first
// day of the next `min` readings in a row at or above zero (null while there is none).
export function inversionEpisodes(h, min = 10, gap = 365) {
  const out = [];
  let neg = 0;
  let pos = 0;
  h.values.forEach((v, i) => {
    neg = v < 0 ? neg + 1 : 0;
    pos = v < 0 ? 0 : pos + 1;
    const last = out[out.length - 1];
    if (pos === min && last && !last.end) last.end = h.dates[i - min + 1];
    if (neg !== min) return;
    const s = h.dates[i - min + 1];
    if (!last || days(last.start, s) > gap) out.push({ start: s, end: null });
  });
  return out;
}

// pathOf: values from a start date on, against days since then.
export function pathOf(h, start, maxDays) {
  const out = { x: [], values: [] };
  for (let i = h.dates.indexOf(start); i >= 0 && i < h.dates.length; i++) {
    const n = days(start, h.dates[i]);
    if (n > maxDays) break;
    out.x.push(n);
    out.values.push(h.values[i]);
  }
  return out;
}

// nextRecession: the first month of the first recession starting on or after a date, or null.
export function nextRecession(usrec, date) {
  const month = `${date.slice(0, 7)}-01`;
  for (let i = 1; i < usrec.dates.length; i++) if (usrec.values[i] && !usrec.values[i - 1] && usrec.dates[i] >= month) return usrec.dates[i];
  return null;
}

export const daysBetween = days;

// recessionStats: for each run of 1s in the monthly NBER series: first and last month, length, the rise in unemployment
// (lowest rate in the 12 months up to and including the first month, to the highest from the first month until 12 months
// after the last) and the largest fall of the price from a high to a later low, from 12 months before the first month to the last.
export function recessionStats(usrec, unrate, price) {
  const runs = [];
  usrec.values.forEach((v, i) => {
    if (!v) return;
    const open = i && usrec.values[i - 1] ? runs[runs.length - 1] : null;
    if (open) { open.end = usrec.dates[i]; open.months++; } else runs.push({ start: usrec.dates[i], end: usrec.dates[i], months: 1 });
  });
  const newest = usrec.dates[usrec.dates.length - 1];
  const between = (h, a, b) => h.values.filter((_, i) => h.dates[i] >= a && h.dates[i] <= b);
  return runs.map((r) => {
    const from = shiftDate(r.start, 12);
    const before = unrate.dates[0] <= from ? between(unrate, from, r.start) : [];
    const rise = before.length ? Math.max(...between(unrate, r.start, shiftDate(r.end, -12))) - Math.min(...before) : null;
    let fall = null;
    if (price.dates[0] <= from) {
      let high = 0;
      fall = 0;
      for (const v of between(price, from, r.end)) {
        high = Math.max(high, v);
        fall = Math.min(fall, (v / high - 1) * 100);
      }
    }
    return { ...r, end: r.end === newest ? null : r.end, rise, fall };
  });
}
