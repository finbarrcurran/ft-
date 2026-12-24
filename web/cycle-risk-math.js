// cycle-risk-math.js — fixed content and helpers of the business cycle card (cycle-risk.js). No DOM.

export const INPUTS = [
  { id: 'd_cycle_indpro', raw: 'fred_indpro', label: 'Industrial production, year on year' },
  { id: 'd_cycle_payrolls', raw: 'fred_payems', label: 'Payrolls, year on year' },
  { id: 'd_cycle_retail', raw: 'fred_rrsfs', label: 'Real retail sales, year on year' },
  { id: 'd_cycle_income', raw: 'fred_w875rx1', label: 'Real income without transfers, year on year' },
  { id: 'd_cycle_unrate', raw: 'fred_unrate', label: 'Unemployment rate, 12-month change', flipped: true },
  { id: 'd_cycle_claims', raw: 'fred_icsa', label: 'Jobless claims, year on year', flipped: true, weekly: true },
];
export const PHASES = ['Expansion', 'Slowdown', 'Contraction', 'Recovery'];

const month = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

export const phaseOf = (level, change) => (level >= 0 ? (change > 0 ? 'Expansion' : 'Slowdown') : change > 0 ? 'Recovery' : 'Contraction');

// phases gives { date, value, change, phase } for every month whose value 6 months earlier is known.
export function phases(score) {
  const at = new Map(score.dates.map((d, i) => [month(d), score.values[i]]));
  const out = [];
  score.dates.forEach((date, i) => {
    const before = at.get(month(date) - 6);
    if (before === undefined) return;
    const change = score.values[i] - before;
    out.push({ date, value: score.values[i], change, phase: phaseOf(score.values[i], change) });
  });
  return out;
}

export const CONFIRM = 3; // months in a row a new phase must show before the label moves (set in advance, not tuned)

// confirmed adds the label and run to each month of phases(): the label moves to a new phase only when that same phase has
// shown CONFIRM months in a row. run: how many months in a row the month's own phase has shown. A missing month restarts
// the count. The first month's phase is the first label.
export function confirmed(ps) {
  let label = ps.length ? ps[0].phase : '';
  let run = 0;
  return ps.map((p, i) => {
    const prev = ps[i - 1];
    run = prev && prev.phase === p.phase && month(p.date) === month(prev.date) + 1 ? run + 1 : 1;
    if (p.phase !== label && run >= CONFIRM) label = p.phase;
    return { ...p, label, run };
  });
}

// withLive adds this month's reading to the month-end history. live: { date, value }; newest: the date of the newest
// monthly figure in it. That figure belongs to the month end after its own month, so early in a month, before new figures
// arrive, the reading takes the place of the last stored month end instead of adding a month.
export function withLive(score, live, newest) {
  if (!live || !newest || !score.dates.length) return score;
  const last = month(score.dates[score.dates.length - 1]);
  const m = Math.max(last, month(newest) + 1);
  const end = new Date(Date.UTC(Math.floor(m / 12), (m % 12) + 1, 0)).toISOString().slice(0, 10);
  const keep = m === last ? score.dates.length - 1 : score.dates.length;
  return { dates: [...score.dates.slice(0, keep), end], values: [...score.values.slice(0, keep), live.value] };
}

// recessionTest: the share of recession months scoring below 0 and of other months at 0 or above, in percent.
export function recessionTest(score, usrec) {
  const rec = new Map(usrec.dates.map((d, i) => [month(d), usrec.values[i]]));
  const r = { recession: { n: 0, hits: 0 }, expansion: { n: 0, hits: 0 } };
  score.dates.forEach((d, i) => {
    const x = rec.get(month(d));
    if (x === undefined) return;
    const g = x ? r.recession : r.expansion;
    g.n++;
    if (x ? score.values[i] < 0 : score.values[i] >= 0) g.hits++;
  });
  for (const g of Object.values(r)) g.share = g.n ? (100 * g.hits) / g.n : null;
  return r;
}

// phaseChanges counts by decade the months covered, the changes of the monthly phase and the changes of the label.
export function phaseChanges(ps) {
  const by = new Map();
  ps.forEach((p, i) => {
    const k = `${p.date.slice(0, 3)}0s`;
    const r = by.get(k) || { decade: k, months: 0, changes: 0, labels: 0 };
    r.months++;
    if (i && p.phase !== ps[i - 1].phase) r.changes++;
    if (i && p.label !== ps[i - 1].label) r.labels++;
    by.set(k, r);
  });
  return [...by.values()];
}
