// price-sims-math.js — the sums behind price-sims.js (ITC Wave 5, W5-01). No DOM, so node can test them. Closes only; no
// fees, tax, dividends or interest on cash.

import { toTs } from '/chartmath.js';

const DAY = 86400;
const iso = (ts) => new Date(ts * 1000).toISOString().slice(0, 10);

// schedule lists the planned days from start to end: every 7 days, or the same day each month (the month's last day when
// it is shorter). 'once' is the start alone.
export function schedule(from, to, every) {
  if (every === 'once') return from <= to ? [from] : [];
  const out = [];
  const [y, m, d] = from.split('-').map(Number);
  for (let k = 0; ; k++) {
    const day = every === 'week' ? iso(toTs(from) + k * 7 * DAY)
      : iso(Date.UTC(y, m - 1 + k, Math.min(d, new Date(Date.UTC(y, m + k, 0)).getUTCDate())) / 1000);
    if (day > to) return out;
    out.push(day);
  }
}

// buys places each planned day on the first close on or after it (none after `to`): a list of row numbers.
function buys(dates, from, to, every) {
  const out = [];
  let i = 0;
  for (const d of schedule(from, to, every)) {
    while (i < dates.length && dates[i] < d) i++;
    if (i < dates.length && dates[i] <= to) out.push(i);
  }
  return out;
}

// worst is the largest fall of value / money paid in from its own high, in %. New money does not hide a fall.
function worst(value, cost) {
  let high = 0;
  let low = 0;
  value.forEach((v, i) => {
    const r = v / cost[i];
    high = Math.max(high, r);
    low = Math.min(low, (r / high - 1) * 100);
  });
  return low;
}

// dca buys `amount` each time and compares it with paying the same total on the first day. null when there is no buy.
export function dca(dates, values, { from, to, every, amount }) {
  const at = buys(dates, from, to, every);
  if (!at.length || !(amount > 0)) return null;
  const total = amount * at.length;
  const lumpUnits = total / values[at[0]];
  const out = { dates: [], cost: [], value: [], lump: [], buys: at.length, total };
  let units = 0;
  let k = 0;
  for (let i = at[0]; i < dates.length && dates[i] <= to; i++) {
    for (; k < at.length && at[k] === i; k++) units += amount / values[i];
    out.dates.push(dates[i]);
    out.cost.push(k * amount);
    out.value.push(units * values[i]);
    out.lump.push(lumpUnits * values[i]);
  }
  out.units = units;
  out.lumpUnits = lumpUnits;
  out.average = total / units;
  out.worst = worst(out.value, out.cost);
  out.lumpWorst = worst(out.lump, out.lump.map(() => total));
  return out;
}

// levels reads "1.5, 2 3" as numbers above zero, each once, smallest first.
export function levels(text) {
  return [...new Set(String(text).split(/[\s,;]+/).map(Number).filter((x) => x > 0 && Number.isFinite(x)))].sort((a, b) => a - b);
}

// exit buys (once, or regularly until buyTo), then sells pct% of what is left the first time a close after the last buy is
// at or above each level: a price, or a multiple of the average cost. The money from sales sits in cash.
export function exit(dates, values, { from, buyTo, every, amount, to, at, multiple, pct }) {
  const b = buys(dates, from, every === 'once' ? to : buyTo < to ? buyTo : to, every);
  if (!b.length || !(amount > 0) || !(pct > 0 && pct <= 100)) return null;
  const paid = amount * b.length;
  const bought = b.reduce((s, i) => s + amount / values[i], 0);
  const average = paid / bought;
  const targets = at.map((level) => ({ level, price: multiple ? level * average : level, date: null }));
  const out = { dates: [], plan: [], hold: [], paid, average, bought, targets, cash: 0 };
  let units = 0;
  let k = 0;
  const last = b[b.length - 1];
  for (let i = b[0]; i < dates.length && dates[i] <= to; i++) {
    for (; k < b.length && b[k] === i; k++) units += amount / values[i];
    if (i > last) {
      for (const t of targets) {
        if (t.date || values[i] < t.price) continue;
        const sold = (units * pct) / 100;
        units -= sold;
        out.cash += sold * values[i];
        Object.assign(t, { date: dates[i], close: values[i], sold, got: sold * values[i] });
      }
    }
    out.dates.push(dates[i]);
    out.plan.push(units * values[i] + out.cash);
  }
  // holding: the same buys, no sales
  let held = 0;
  k = 0;
  out.dates.forEach((_, j) => {
    for (; k < b.length && b[k] === b[0] + j; k++) held += amount / values[b[k]];
    out.hold.push(held * values[b[0] + j]);
  });
  out.left = units;
  return out;
}

// versus compares two assets over the closes they share: both set to 100, total return, and per year when it covers a year.
export function versus(c, from, to) {
  const i0 = c.dates.findIndex((d) => d >= from);
  let i1 = c.dates.length - 1;
  while (i1 >= 0 && c.dates[i1] > to) i1--;
  if (i0 < 0 || i1 <= i0) return null;
  const years = (toTs(c.dates[i1]) - toTs(c.dates[i0])) / DAY / 365.25;
  const one = (xs) => {
    const grow = xs[i1] / xs[i0];
    return { path: xs.slice(i0, i1 + 1).map((x) => (x / xs[i0]) * 100), total: (grow - 1) * 100, yearly: years >= 1 ? (grow ** (1 / years) - 1) * 100 : null };
  };
  return { dates: c.dates.slice(i0, i1 + 1), years, a: one(c.a), b: one(c.b) };
}
