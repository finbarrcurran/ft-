// politics-math.js — sums for the politics block (politics.js). No DOM. Everything works on one value a month: a month is
// { m: 'YYYY-MM', v }. A month belongs to whoever held office on its first day, a calendar year to whoever held it on 1 July.

import { PRESIDENTS, CONGRESS, KNOWN_TO, inauguration } from '/politics-data.js';

export const FEW = 5; // fewer observations than this are greyed
const P = { D: 'Democrat', R: 'Republican' };

export const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}
export function sd(xs) {
  if (xs.length < 2) return null;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}
const up = (xs) => (xs.length ? (xs.filter((x) => x > 0).length / xs.length) * 100 : null);
export const summary = (xs) => ({ n: xs.length, mean: mean(xs), median: median(xs), up: up(xs), low: xs.length ? Math.min(...xs) : null, high: xs.length ? Math.max(...xs) : null });

const lastBy = (rows, date) => {
  let hit = null;
  for (const r of rows) if (r[0] <= date) hit = r;
  return hit;
};

// holders: who held what on a date; null outside the table.
export function holders(date) {
  const p = lastBy(PRESIDENTS, date);
  const c = lastBy(CONGRESS, date);
  return p && c && date <= KNOWN_TO ? { president: p[2], name: p[1], house: c[1], senate: c[2] } : null;
}

// SPLITS are the ways to group time. Each lists its groups in a fixed order, both parties laid out the same way.
export const SPLITS = {
  party: { label: "President's party", groups: ['Democrat', 'Republican'], of: (h) => P[h.president] },
  control: { label: 'White House and Congress together', groups: ['All Democrat', 'Divided', 'All Republican'], of: (h) => (h.president === h.house && h.house === h.senate ? `All ${P[h.president]}` : 'Divided') },
  congress: { label: 'House and Senate', groups: ['House D, Senate D', 'House D, Senate R', 'House R, Senate D', 'House R, Senate R'], of: (h) => `House ${h.house}, Senate ${h.senate}` },
};
export function groupAt(split, date) {
  const h = holders(date);
  return h && SPLITS[split].of(h);
}

export const addMonths = (m, n) => {
  const k = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, '0')}`;
};

// monthly keeps the last close of each finished month (a monthly series passes through), from January 1928.
export function monthly(dates, values, today) {
  const out = [];
  dates.forEach((d, i) => {
    const m = d.slice(0, 7);
    if (m < '1927-12' || m >= today.slice(0, 7)) return;
    if (out.length && out[out.length - 1].m === m) out[out.length - 1].v = values[i];
    else out.push({ m, v: values[i] });
  });
  return out;
}

const lookup = (ms) => new Map(ms.map((x) => [x.m, x.v]));

// returns: each month's change in % and its group.
export function returns(ms, split) {
  const at = lookup(ms);
  return ms.filter((x) => at.has(addMonths(x.m, -1))).map((x) => ({ m: x.m, r: (x.v / at.get(addMonths(x.m, -1)) - 1) * 100, g: groupAt(split, `${x.m}-01`) })).filter((x) => x.g);
}

// spells counts the separate unbroken stretches of each group.
export function spells(rows) {
  const n = {};
  rows.forEach((x, i) => { if (!i || rows[i - 1].g !== x.g) n[x.g] = (n[x.g] || 0) + 1; });
  return n;
}

// scorecard: one line per group. cash is a Map of month -> yearly rate in %; Sharpe uses only months with one. z compares
// the group's average month with all other months, in standard errors.
export function scorecard(ms, split, cash = new Map()) {
  const all = returns(ms, split);
  const sp = spells(all);
  const line = (g, mine, rest) => {
    const xs = mine.map((x) => x.r);
    const grow = xs.reduce((s, x) => s * (1 + x / 100), 1);
    const over = mine.filter((x) => cash.has(x.m)).map((x) => x.r - cash.get(x.m) / 12);
    const o = rest.map((x) => x.r);
    const vol = sd(xs);
    const s2 = sd(over);
    return {
      group: g, months: xs.length, share: (xs.length / all.length) * 100, spells: sp[g] || 0,
      yearly: xs.length ? (grow ** (12 / xs.length) - 1) * 100 : null, vol: vol === null ? null : vol * Math.sqrt(12),
      sharpe: s2 ? (mean(over) / s2) * Math.sqrt(12) : null, sharpeMonths: over.length,
      z: xs.length > 1 && o.length > 1 ? (mean(xs) - mean(o)) / Math.sqrt(vol ** 2 / xs.length + sd(o) ** 2 / o.length) : null,
    };
  };
  const groups = SPLITS[split].groups.map((g) => line(g, all.filter((x) => x.g === g), all.filter((x) => x.g !== g)));
  const total = { ...line('All months', all, []), spells: null, z: null };
  for (const x of groups) x.excess = x.yearly === null ? null : x.yearly - total.yearly;
  return [...groups, { ...total, excess: null }];
}

// sleeves: 100 invested only while each group held office, flat otherwise.
export function sleeves(ms, split) {
  const rows = returns(ms, split);
  return SPLITS[split].groups.map((g) => {
    let v = 100;
    return { group: g, months: rows.map((x) => x.m), values: rows.map((x) => (v *= x.g === g ? 1 + x.r / 100 : 1)) };
  });
}

// forward: change over the h months after each month's end, by who held office on the first day of the next month.
export function forward(ms, split, h, keep = () => true) {
  const at = lookup(ms);
  const rows = ms.filter((x) => at.has(addMonths(x.m, h)) && keep(x.m)).map((x) => ({ m: x.m, r: (at.get(addMonths(x.m, h)) / x.v - 1) * 100, g: groupAt(split, `${addMonths(x.m, 1)}-01`) })).filter((x) => x.g);
  const sp = spells(rows);
  return SPLITS[split].groups.map((g) => ({ group: g, spells: sp[g] || 0, ...summary(rows.filter((x) => x.g === g).map((x) => x.r)) }));
}

// years: full calendar years, December to December, with the year of the presidential term (1 = the inauguration year).
export function years(ms, split, cash = new Map()) {
  const at = lookup(ms);
  const out = [];
  for (let y = 1928; ms.length && y <= Number(ms[ms.length - 1].m.slice(0, 4)); y++) {
    if (!at.has(`${y}-12`) || !at.has(`${y - 1}-12`)) continue;
    const h = holders(`${y}-07-01`);
    if (!h) continue;
    const rs = Array.from({ length: 12 }, (_, k) => { const m = `${y}-${String(k + 1).padStart(2, '0')}`; return at.has(m) && at.has(addMonths(m, -1)) ? { m, r: (at.get(m) / at.get(addMonths(m, -1)) - 1) * 100 } : null; });
    if (rs.some((x) => !x)) continue;
    const xs = rs.map((x) => x.r);
    const over = rs.every((x) => cash.has(x.m)) ? rs.map((x) => x.r - cash.get(x.m) / 12) : null;
    out.push({ year: y, r: (at.get(`${y}-12`) / at.get(`${y - 1}-12`) - 1) * 100, vol: sd(xs) * Math.sqrt(12), sharpe: over ? (mean(over) / sd(over)) * Math.sqrt(12) : null, g: SPLITS[split].of(h), party: P[h.president], name: h.name, term: ((y - 1929 + 400) % 4) + 1 });
  }
  return out;
}

// terms: each four-year term as months 0 to 48 from the last month before inauguration (= 100).
export function terms(ms, cash = new Map()) {
  const at = lookup(ms);
  const out = [];
  for (let y = 1929; ms.length; y += 4) {
    const start = inauguration(y);
    const h = holders(start);
    if (!h || start.slice(0, 7) > ms[ms.length - 1].m) break;
    const base = addMonths(start.slice(0, 7), -1);
    if (!at.has(base)) continue;
    const before = holders(`${y}-01-01`);
    const path = [];
    for (let k = 0; k <= 48 && at.has(addMonths(base, k)); k++) path.push((at.get(addMonths(base, k)) / at.get(base)) * 100);
    const run_in = [];
    for (let k = -12; k <= 12; k++) run_in.push(at.has(addMonths(base, k)) ? (at.get(addMonths(base, k)) / at.get(base)) * 100 : null);
    const over = [];
    for (let k = 1; k < path.length; k++) { const m = addMonths(base, k); if (cash.has(m)) over.push((path[k] / path[k - 1] - 1) * 100 - cash.get(m) / 12); }
    out.push({ year: y, name: h.name, party: P[h.president], changed: before.president !== h.president, path, around: run_in, done: path.length === 49, sharpe: over.length >= 24 ? (mean(over) / sd(over)) * Math.sqrt(12) : null, control: SPLITS.control.of(h) });
  }
  return out;
}

// average of many paths, only where all of them have a value.
export const average = (paths, n) => Array.from({ length: n }, (_, k) => (paths.length && paths.every((p) => p[k] !== undefined && p[k] !== null) ? mean(paths.map((p) => p[k])) : null));

// changes lists the dates on which something changed hands, since 1928: president, house, senate or control.
export function changes(what) {
  const days = [...new Set([...PRESIDENTS, ...CONGRESS].map((x) => x[0]))].filter((d) => d >= '1928').sort();
  const val = (h) => (what === 'control' ? SPLITS.control.of(h) : P[h[what]]);
  const prev = (d) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
  return days.map((d) => ({ date: d, from: val(holders(prev(d))), to: val(holders(d)) })).filter((x) => x.from !== x.to);
}

// after: the change over the next h months, from the last full month before the date.
export function after(ms, date, h) {
  const at = lookup(ms);
  const b = addMonths(date.slice(0, 7), -1);
  return at.has(b) && at.has(addMonths(b, h)) ? (at.get(addMonths(b, h)) / at.get(b) - 1) * 100 : null;
}

// macro: average of a monthly series by group, and its average 12-month change.
export function macro(ms, split) {
  const at = lookup(ms);
  const rows = ms.map((x) => ({ ...x, g: groupAt(split, `${x.m}-01`), d: at.has(addMonths(x.m, -12)) ? x.v - at.get(addMonths(x.m, -12)) : null })).filter((x) => x.g);
  const sp = spells(rows);
  return SPLITS[split].groups.map((g) => {
    const mine = rows.filter((x) => x.g === g);
    return { group: g, n: mine.length, spells: sp[g] || 0, level: mean(mine.map((x) => x.v)), change: mean(mine.filter((x) => x.d !== null).map((x) => x.d)) };
  });
}

// recessions from the 0/1 monthly flag, with the market around them: start and end are the first and last months of
// recession. fall: lowest month from the start to the end against the highest of the 12 months before the end of the
// month before it. back: months from the end until that high was reached again.
export function recessions(flag, ms) {
  const at = lookup(ms);
  const out = [];
  flag.forEach((x, i) => {
    if (x.v !== 1 || x.m < '1928' || (i && flag[i - 1].v === 1)) return;
    let j = i;
    while (j + 1 < flag.length && flag[j + 1].v === 1) j++;
    const h = holders(`${x.m}-01`);
    const y = Number(x.m.slice(0, 4));
    const start = (y - 1929 + 400) % 4;
    const inTerm = `${x.m}-01` < inauguration(y - start) ? 4 : start + 1; // before inauguration day: still the old term
    const r = { start: x.m, end: flag[j].m, open: j === flag.length - 1, months: j - i + 1, party: P[h.president], name: h.name, term: inTerm, fall: null, back: null };
    const before = Array.from({ length: 12 }, (_, k) => at.get(addMonths(x.m, k - 12))).filter((v) => v !== undefined);
    const during = Array.from({ length: j - i + 1 }, (_, k) => at.get(addMonths(x.m, k))).filter((v) => v !== undefined);
    if (before.length === 12 && during.length === j - i + 1) {
      const high = Math.max(...before);
      r.fall = Math.min(0, (Math.min(...during) / high - 1) * 100);
      for (let k = 0; at.has(addMonths(r.end, k)); k++) if (at.get(addMonths(r.end, k)) >= high) { r.back = k; break; }
    }
    out.push(r);
  });
  return out;
}
