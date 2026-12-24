// recession.js — "Recession risk" card on Macro & Markets > Growth & Labor (ITC Wave 3, W3-01). Two counts, never merged.

import { fetchHistory } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import { renderDash, whyBlank } from '/dash.js';
import { current } from '/dash-math.js';
import { EARLY, NOW, earlyZone, nowZone, passes, recessionsOf, testRecessions, alarms } from '/recession-math.js';

const hist = (id) => fetchHistory(id);

export async function renderRecession(host, list) {
  const today = new Date().toISOString().slice(0, 10);
  const [early, now, usrec, ...inputs] = await Promise.all([hist('d_rec_early_count'), hist('d_rec_now_count'), hist('fred_usrec'), ...[...EARLY, ...NOW].map((x) => hist(x.id))]);
  const firsts = { early: inputs.slice(0, 4).map((h) => h.dates[0] || '9999'), now: inputs.slice(4).map((h) => h.dates[0] || '9999') };
  const recs = recessionsOf(usrec);
  const result = (id, label, zoneOf) => {
    const it = list.get(id);
    const v = current(it);
    if (!v) return { label, value: null };
    const [zone, tone] = zoneOf(v.value);
    return { label, value: `${v.value} of 4`, zone, tone };
  };
  const results = [result('d_rec_early_count', 'Early warning', earlyZone), result('d_rec_now_count', 'Now', nowZone)];
  const why = [[results[0], EARLY], [results[1], NOW]].filter(([r]) => r.value === null).map(([r, xs]) => `${r.label}: ${whyBlank(xs, list)}`).join(' ');
  const row = (group) => (x) => {
    const it = list.get(x.id);
    const raw = list.get(x.raw);
    const v = current(it);
    return [x.label, { text: group, cls: '' }, v ? fmtNum(v.value, it.unit) : null, { text: x.when, cls: '' }, { text: v ? (passes(v.value, x.rule) ? 'on' : 'off') : 'no data', cls: v && passes(v.value, x.rule) ? 'dash-bad' : '' }, v ? v.date : null, raw && raw.latest ? raw.latest.date : null];
  };
  const of = (m) => (m ? `${m.n} of ${m.of}` : 'no data');
  const tests = testRecessions(early, now, firsts, recs);
  const eps = alarms(early, recs, today);
  await renderDash(host, {
    title: 'Recession risk',
    tip: 'Counts classic warning signs. It can warn early, warn falsely, or miss.',
    results, why,
    asOf: (current(list.get('d_rec_early_count')) || { date: early.dates[early.dates.length - 1] }).date,
    tables: [{ head: ['Signal', 'Group', 'Now', 'On when', 'State', 'As of', 'Newest data'], rows: [...EARLY.map(row('Early warning')), ...NOW.map(row('Now'))], note: 'Readings now use the newest figures published; the yield curve counts finished months. The charts and tests below use each figure only once it would have been known: monthly ones one month after their month ends, the bank survey a quarter after its date, weekly ones a week later.' }],
    charts: [
      { title: 'Early-warning signals on (0 to 4)', height: 170, series: [{ label: 'Early warning', dates: early.dates, values: early.values, color: '#ffb840' }], lines: [{ y: 2 }] },
      { title: 'Signals of a recession now (0 to 4)', height: 170, series: [{ label: 'Now', dates: now.dates, values: now.values, color: '#f55070' }], lines: [{ y: 2 }] },
    ],
    after: [
      { title: 'Test: every recession with data', head: ['Recession from', 'Highest early count, 12 months before', 'Highest now count, first 6 months'], rows: tests.map((t) => [t.start, of(t.early), of(t.now)]), note: "'2 of 3' means three signals had data by then." },
      { title: 'Test: early warnings (2 or more) with no recession within 18 months', head: ['From', 'To', 'Highest count', 'Result'], rows: eps.filter((e) => !/^\d/.test(e.outcome)).map((e) => [e.start, e.end, e.peak, e.outcome === 'open' ? 'too early to say' : 'false alarm']), note: `${eps.filter((e) => /^\d/.test(e.outcome)).length} of ${eps.length} episodes came before or during a recession. Runs less than 26 weeks apart count as one.` },
    ],
    notes: ['Thresholds are a judgement, set before the test and not tuned.'],
  });
}
