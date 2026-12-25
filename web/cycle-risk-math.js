// cycle-risk-math.js — fixed content and helpers of the business cycle card (cycle-risk.js). No DOM.

export const INPUTS = [
  { id: 'd_cycle_indpro', raw: 'fred_indpro', label: 'Industrial production, year on year' },
  { id: 'd_cycle_payrolls', raw: 'fred_payems', label: 'Payrolls, year on year' },
  { id: 'd_cycle_retail', raw: 'fred_rrsfs', label: 'Real retail sales, year on year' },
  { id: 'd_cycle_income', raw: 'fred_w875rx1', label: 'Real income without transfers, year on year' },
  { id: 'd_cycle_unrate', raw: 'fred_unrate', label: 'Unemployment rate, 12-month change', flipped: true },
  { id: 'd_cycle_claims', raw: 'fred_icsa', label: 'Jobless claims, year on year', flipped: true },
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

// phaseChanges counts changes of phase by decade, with the months covered.
export function phaseChanges(ps) {
  const by = new Map();
  ps.forEach((p, i) => {
    const k = `${p.date.slice(0, 3)}0s`;
    const r = by.get(k) || { decade: k, months: 0, changes: 0 };
    r.months++;
    if (i && p.phase !== ps[i - 1].phase) r.changes++;
    by.set(k, r);
  });
  return [...by.values()];
}
