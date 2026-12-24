// dash-math.js — test tables shared by the scored risk dashboards. No DOM.

import { toTs } from '/chartmath.js';

const DAY = 86400;

// current: the reading to show for a series: the live one (newest figures) when there is one, else the last stored one.
export const current = (it) => (it && (it.live || it.latest)) || null;

// closeOn returns a function giving the last close on or before a date (at most 7 days older), or null; null also for a
// date after the last close.
export function closeOn(h) {
  const ts = h.dates.map(toTs);
  return (t) => {
    if (!ts.length || t > ts[ts.length - 1]) return null;
    let lo = 0;
    let hi = ts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo && t - ts[lo - 1] <= 7 * DAY ? h.values[lo - 1] : null;
  };
}

export function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// zoneStats: for each zone and for all dates: how many readings, how many separate runs of consecutive readings, and the
// median and worst percent change in price over the days that follow (readings whose window is not over are left out). Readings without a price are ignored.
export function zoneStats(score, price, days, zones, zoneOf) {
  const at = closeOn(price);
  const mk = (name) => ({ zone: name, n: 0, episodes: 0, moves: days.map(() => []) });
  const all = mk('All');
  const by = new Map(zones.map((z) => [z, mk(z)]));
  let prev = null;
  score.dates.forEach((d, i) => {
    const z = zoneOf(score.values[i]);
    const t = toTs(d);
    const p0 = at(t);
    if (p0 === null) return; // no price then: the reading is not counted at all
    const rows = [by.get(z), all];
    for (const r of rows) r.n++;
    if (z !== prev) by.get(z).episodes++;
    prev = z;
    days.forEach((n, k) => {
      const p1 = at(t + n * DAY);
      if (p1 !== null) for (const r of rows) r.moves[k].push((p1 / p0 - 1) * 100);
    });
  });
  return [...by.values(), all].map((r) => ({ zone: r.zone, n: r.n, episodes: r.zone === 'All' ? null : r.episodes, after: r.moves.map((m) => ({ n: m.length, median: median(m), worst: m.length ? m.reduce((a, b) => Math.min(a, b)) : null })) }));
}

export const pctCell = (v) => (v === null ? null : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);
