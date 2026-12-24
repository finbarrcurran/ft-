// recession-math.js — fixed content and helpers of the recession card (recession.js). No DOM. The rules must match the
// stored counts (series_seed.json): web_test/recession.test.mjs checks that.

export const EARLY = [
  { id: 'd_rec_curve', raw: 'fred_t10y3m', label: 'Yield curve', rule: '>=3', when: '10y-3m below zero in 3 or more of the last 18 months' },
  { id: 'd_rec_lending', raw: 'fred_drtscilm', label: 'Lending standards', rule: '>20', when: 'net share of banks tightening above 20%' },
  { id: 'd_rec_nfci', raw: 'fred_nfci', label: 'Financial conditions', rule: '>0', when: 'NFCI above 0' },
  { id: 'd_rec_permits', raw: 'fred_permit', label: 'Building permits', rule: '<=-10', when: 'down 10% or more on a year earlier' },
];
export const NOW = [
  { id: 'd_rec_sahm', raw: 'fred_sahmrealtime', label: 'Sahm rule', rule: '>=0.5', when: '0.50 or higher' },
  { id: 'd_rec_indpro', raw: 'fred_indpro', label: 'Industrial production', rule: '<0', when: 'below a year earlier' },
  { id: 'd_rec_payrolls', raw: 'fred_payems', label: 'Payrolls', rule: '<0', when: '3-month average change below zero' },
  { id: 'd_rec_claims', raw: 'fred_icsa', label: 'Jobless claims', rule: '>=15', when: '4-week average 15% or more above a year earlier' },
];

export const earlyZone = (n) => (n <= 1 ? ['Low', 'good'] : n === 2 ? ['Watch', 'mid'] : ['Elevated', 'bad']);
export const nowZone = (n) => (n === 0 ? ['No signs', 'good'] : n === 1 ? ['Watch', 'mid'] : ['Recession-like', 'bad']);

// passes applies a rule such as ">=3" to a value.
export function passes(v, rule) {
  const [, op, lim] = /^([<>]=?)(-?[\d.]+)$/.exec(rule);
  const x = Number(lim);
  return op === '>=' ? v >= x : op === '>' ? v > x : op === '<=' ? v <= x : v < x;
}

// addMonths moves a first-of-month or any date by whole months, keeping the day when it exists.
export function addMonths(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

// recessionsOf reads start (first recession month) and end (first month after it, or null) from the 0/1 NBER series.
export function recessionsOf(h) {
  const out = [];
  h.values.forEach((v, i) => {
    if (v && !(i && h.values[i - 1])) out.push({ start: h.dates[i], end: null });
    if (!v && i && h.values[i - 1]) out[out.length - 1].end = h.dates[i];
  });
  return out;
}

// maxBetween: the highest value dated from (inclusive) to to (exclusive), with how many inputs had data then; null when
// there is none. firsts: the first date of each input.
export function maxBetween(h, from, to, firsts) {
  let best = null;
  h.dates.forEach((d, i) => {
    if (d >= from && d < to && (!best || h.values[i] > best.n)) best = { n: h.values[i], date: d };
  });
  return best && { ...best, of: firsts.filter((f) => f <= best.date).length };
}

// testRecessions: for each recession, the highest early count in the 12 months before it and the highest now count in its
// first 6 months. Recessions with neither are left out.
export function testRecessions(early, now, firsts, recs) {
  return recs.map((r) => ({
    start: r.start,
    early: maxBetween(early, addMonths(r.start, -12), r.start, firsts.early),
    now: maxBetween(now, r.start, addMonths(r.start, 6), firsts.now),
  })).filter((r) => r.early || r.now);
}

// alarms: every episode of early count 2 or more. Runs less than 26 weeks apart are one episode. outcome: the start of a
// recession that began within 18 months (or was under way), 'none', or 'open' while the 18 months are not over.
export function alarms(early, recs, today) {
  const eps = [];
  early.dates.forEach((d, i) => {
    if (early.values[i] < 2) return;
    const last = eps[eps.length - 1];
    if (last && Date.parse(d) - Date.parse(last.end) < 26 * 7 * 86400000) {
      last.end = d;
      last.peak = Math.max(last.peak, early.values[i]);
    } else eps.push({ start: d, end: d, peak: early.values[i] });
  });
  return eps.map((e) => {
    const until = addMonths(e.start, 18);
    const hit = recs.find((r) => (r.start >= e.start && r.start <= until) || (r.start < e.start && (r.end === null || r.end > e.start)));
    return { ...e, outcome: hit ? hit.start : until > today ? 'open' : 'none' };
  });
}
