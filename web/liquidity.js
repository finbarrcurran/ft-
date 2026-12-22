// liquidity.js — "Liquidity risk" card on Macro & Markets > Rates & Liquidity (ITC Wave 3, W3-02).

import { fetchHistory } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import { renderDash, whyBlank } from '/dash.js';
import { zoneStats, pctCell } from '/dash-math.js';
import { INPUTS, ZONES, zoneOf } from '/liquidity-math.js';

const TONE = { Loose: 'good', Neutral: 'mid', Tight: 'bad' };

export async function renderLiquidity(host, list) {
  const [score, spx, btc, ...pcts] = await Promise.all(['d_liq_score', 'yh_spx', 'cm_btc_price_usd', ...INPUTS.map((x) => `${x.id}_pctile`)].map(fetchHistory));
  const it = list.get('d_liq_score');
  const v = it && it.latest ? Math.round(it.latest.value) : null;
  const zone = v === null ? '' : zoneOf(v);
  const test = (name, price) => ({
    title: `Test: ${name} after each reading`,
    head: ['Zone', 'Weeks', 'Separate spells', '13 weeks: middle', '13 weeks: worst', '26 weeks: middle', '26 weeks: worst', 'Weeks tested'],
    rows: zoneStats(score, price, [91, 182], ZONES, zoneOf).map((r) => [r.zone, r.n, r.episodes, ...r.after.flatMap((a) => [pctCell(a.median), pctCell(a.worst)]), r.after[0].n]),
  });
  await renderDash(host, {
    title: 'Liquidity risk',
    tip: 'How tight money and credit conditions are against their own past.',
    results: [{ value: v === null ? null : String(v), zone, tone: TONE[zone] }],
    why: v === null ? whyBlank(INPUTS, list) : '',
    asOf: score.dates[score.dates.length - 1],
    tables: [{
      head: ['Input', 'Now', 'Tight when', 'Tightness (0 to 100)', 'As of', 'Newest data', 'Counts from'],
      rows: INPUTS.map((x, i) => {
        const raw = list.get(x.id);
        const p = list.get(`${x.id}_pctile`);
        const src = list.get(x.raw);
        return [x.label, raw && raw.latest ? fmtNum(raw.latest.value, raw.unit) : null, { text: x.tight, cls: '' }, p && p.latest ? Math.round(p.latest.value * 100) : null, p && p.latest ? p.latest.date : null, src && src.latest ? src.latest.date : null, pcts[i].dates[0] || null];
      }),
      note: 'Score: the plain average of the tightness column. An input counts once it has 156 weeks behind it. Zones: 0 to 30 Loose, 31 to 69 Neutral, 70 to 100 Tight.',
    }],
    charts: [{ title: 'Liquidity risk, 0 to 100 (high = tight)', series: [{ label: 'Score', dates: score.dates, values: score.values }], bands: [{ from: 0, to: 30, label: 'Loose', color: 'rgba(16,200,124,0.08)' }, { from: 70, to: 100, label: 'Tight', color: 'rgba(245,80,110,0.08)' }], note: `All five inputs count from ${pcts.map((p) => p.dates[0] || '9999').sort().pop()}; before that the score rests on fewer.` }],
    after: [test('S&P 500', spx), test('BTC', btc)],
    notes: ['Weeks overlap, so the number of separate spells matters more than the number of weeks.'],
  });
}
