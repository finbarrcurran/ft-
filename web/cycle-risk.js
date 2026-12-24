// cycle-risk.js — "Business cycle" card on Macro & Markets > Growth & Labor (ITC Wave 3, W3-04).

import { fetchHistory } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import { renderDash, whyBlank } from '/dash.js';
import { INPUTS, phases, recessionTest, phaseChanges } from '/cycle-risk-math.js';

const TONE = { Expansion: 'good', Slowdown: 'mid', Contraction: 'bad', Recovery: 'mid' };
const signed = (v) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(2)}`;

export async function renderBusinessCycle(host, list) {
  const [score, usrec] = await Promise.all(['d_cycle_score', 'fred_usrec'].map(fetchHistory));
  const now = (list.get('d_cycle_score') || {}).latest || null;
  const ps = phases(score);
  const last = now ? ps.find((p) => p.date === now.date) : null;
  const t = recessionTest(score, usrec);
  const ch = phaseChanges(ps);
  const pct = (g) => (g.share === null ? null : `${g.share.toFixed(0)}%`);
  await renderDash(host, {
    title: 'Business cycle',
    tip: "Whether the economy is speeding up or slowing. FT's own estimate; data arrives late.",
    results: [{ value: now ? signed(now.value) : null, zone: last ? last.phase : '', tone: last ? TONE[last.phase] : 'mid' }],
    why: now ? '' : whyBlank(INPUTS.map((x) => ({ id: `${x.id}_z`, raw: x.raw, label: x.label })), list),
    asOf: score.dates[score.dates.length - 1],
    tables: [{
      head: ['Input', 'Now', 'Score (−3 to +3)', 'State', 'As of', 'Newest data'],
      rows: INPUTS.map((x) => {
        const [a, z, r] = [list.get(x.id), list.get(`${x.id}_z`), list.get(x.raw)];
        const v = z && z.latest ? z.latest.value : null;
        return [`${x.label}${x.flipped ? ' (a rise counts against)' : ''}`, a && a.latest ? fmtNum(a.latest.value, a.unit) : null, v === null ? null : signed(v), { text: v === null ? 'no data' : v >= 0 ? 'above average' : 'below average', cls: '' }, z && z.latest ? z.latest.date : null, r && r.latest ? r.latest.date : null];
      }),
      note: `${last ? `Six months earlier the score was ${signed(last.value - last.change)}. ` : ''}0 is the average pace of each input's own past. 0 or above and rising: Expansion; 0 or above and falling: Slowdown; below 0 and falling: Contraction; below 0 and rising: Recovery.`,
    }],
    charts: [{ title: 'Business cycle score', series: [{ label: 'Score', dates: score.dates, values: score.values }], lines: [{ y: 0 }], note: 'One value per month end, using only what was published by then: mostly the month before.' }],
    after: [
      { title: 'Test: does it agree with recessions?', head: ['Months', 'Tested', 'Share'], rows: [['Recession months scoring below 0', t.recession.n, pct(t.recession)], ['Other months scoring 0 or above', t.expansion.n, pct(t.expansion)]] },
      { title: 'Test: how often the phase changes', head: ['Decade', 'Months', 'Changes'], rows: ch.map((c) => [c.decade, c.months, c.changes]), note: 'Many changes in a decade mean the label is jumpy.' },
    ],
  });
}
