// cycle-risk.js — "Business cycle" card on Macro & Markets > Growth & Labor (ITC Wave 3, W3-04).

import { fetchHistory } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import { renderDash, whyBlank } from '/dash.js';
import { current } from '/dash-math.js';
import { INPUTS, CONFIRM, phases, confirmed, withLive, recessionTest, phaseChanges } from '/cycle-risk-math.js';

const TONE = { Expansion: 'good', Slowdown: 'mid', Contraction: 'bad', Recovery: 'mid' };
const signed = (v) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;

export async function renderBusinessCycle(host, list) {
  const [score, usrec] = await Promise.all(['d_cycle_score', 'fred_usrec'].map(fetchHistory));
  const item = list.get('d_cycle_score') || {};
  const now = current(item);
  // the newest monthly figure in the reading says which month end it belongs to
  const newest = INPUTS.filter((x) => !x.weekly).map((x) => ((list.get(x.raw) || {}).latest || {}).date || '').sort().pop();
  const ps = confirmed(phases(score)); // month ends only: the tests use nothing else
  const last = now ? confirmed(phases(withLive(score, item.live, newest))).pop() : null;
  const t = recessionTest(score, usrec);
  const ch = phaseChanges(ps);
  const pct = (g) => (g.share === null ? null : `${g.share.toFixed(0)}%`);
  await renderDash(host, {
    title: 'Business cycle',
    tip: "Whether the economy is speeding up or slowing. FT's own estimate; data arrives late.",
    results: [{ value: now ? signed(now.value) : null, zone: last ? last.label : '', tone: last ? TONE[last.label] : 'mid' }],
    why: now ? '' : whyBlank(INPUTS.map((x) => ({ id: `${x.id}_z`, raw: x.raw, label: x.label })), list),
    asOf: now ? now.date : score.dates[score.dates.length - 1],
    facts: last ? [["This month's phase", last.phase === last.label ? `${last.phase}, same as the label` : `${last.phase}, ${last.run} of ${CONFIRM} months`]] : [],
    tables: [{
      head: ['Input', 'Now', 'Score (−3 to +3)', 'State', 'As of', 'Newest data'],
      rows: INPUTS.map((x) => {
        const [it, r] = [list.get(x.id), list.get(x.raw)];
        const [a, z] = [current(it), current(list.get(`${x.id}_z`))];
        const v = z ? z.value : null;
        return [`${x.label}${x.flipped ? ' (a rise counts against)' : ''}`, a ? fmtNum(a.value, it.unit) : null, v === null ? null : signed(v), { text: v === null ? 'no data' : v >= 0 ? 'above average' : 'below average', cls: '' }, z ? z.date : null, r && r.latest ? r.latest.date : null];
      }),
      note: `${last ? `Six months earlier the score was ${signed(last.value - last.change)}. ` : ''}0 is the average pace of each input's own past. 0 or above and rising: Expansion; 0 or above and falling: Slowdown; below 0 and falling: Contraction; below 0 and rising: Recovery. The label moves only after a new phase has shown ${CONFIRM} months in a row; this month counts and can still change. Readings now use the newest figures published.`,
    }],
    charts: [{ title: 'Business cycle score', series: [{ label: 'Score', dates: score.dates, values: score.values }], lines: [{ y: 0 }], note: 'One value per month end, using only what was published by then: mostly the month before.' }],
    after: [
      { title: 'Test: does it agree with recessions?', head: ['Months', 'Tested', 'Share'], rows: [['Recession months scoring below 0', t.recession.n, pct(t.recession)], ['Other months scoring 0 or above', t.expansion.n, pct(t.expansion)]] },
      { title: 'Test: how often the phase changes', head: ['Decade', 'Months', 'Monthly phase', `Label (${CONFIRM} months in a row)`], rows: ch.map((c) => [c.decade, c.months, c.changes, c.labels]), note: 'Many changes in a decade mean a jumpy signal. The label is steadier but moves at least two months later.' },
    ],
  });
}
