// spx-risk.js — "S&P 500 risk" card on Macro & Markets > TradFi (ITC Wave 3, W3-03).

import { fetchHistory } from '/chart.js';
import { fmtNum } from '/chartmath.js';
import { renderDash, whyBlank } from '/dash.js';
import { zoneStats, pctCell, current } from '/dash-math.js';
import { SCORE, INPUTS, ZONES, COLORS, zoneOf, zoneShare, turns } from '/spx-risk-math.js';

const TONE = { Low: 'good', Mid: 'mid', High: 'bad' };
const whole = (v) => (v === null ? null : Math.round(v));

export async function renderSpxRisk(host, list) {
  const [score, spx] = await Promise.all([SCORE, 'yh_spx'].map(fetchHistory));
  const latest = (id) => current(list.get(id));
  const now = latest(SCORE);
  const v = now ? Math.round(now.value) : null;
  const zone = v === null ? '' : zoneOf(v);
  const group = (id) => (latest(id) ? String(Math.round(latest(id).value)) : 'no value');
  const byDate = new Map(score.dates.map((d, i) => [d, zoneOf(score.values[i])]));
  const from = spx.dates.findIndex((d) => d >= score.dates[0]);
  const dates = spx.dates.slice(from);
  const tenYears = `${Number(score.dates[score.dates.length - 1].slice(0, 4)) - 10}${score.dates[score.dates.length - 1].slice(4)}`;
  const share = (label, s) => [label, ...s.share.map((x) => (x === null ? null : `${x.toFixed(0)}%`)), s.n];
  const ts = turns(score);
  await renderDash(host, {
    title: 'S&P 500 risk',
    tip: 'How stretched US shares look against their own past. Expensive can stay expensive for years.',
    results: [{ value: v === null ? null : String(v), zone, tone: TONE[zone] }],
    why: v === null ? whyBlank(INPUTS.map((x) => ({ id: x.pct, raw: x.raw, label: x.label })), list) : '',
    asOf: now ? now.date : score.dates[score.dates.length - 1],
    tables: [{
      head: ['Input', 'Group', 'Newest value', 'Dated', 'Stretch in the score (0 to 100)', 'As of'],
      rows: INPUTS.map((x) => {
        const [r, p] = [latest(x.raw), latest(x.pct)];
        return [x.label, { text: x.group, cls: '' }, r ? fmtNum(r.value, (list.get(x.raw) || {}).unit) : null, r ? r.date : null, p ? Math.round(p.value * 100) : null, p ? p.date : null];
      }),
      note: `Price group ${group('d_spx_price_group')}, valuation group ${group('d_spx_valuation_group')}; the score is their average. The score uses the newest finished valuation month: the current one is still being revised, so it stays out. The charts and tests below count a valuation month from one month after it ends. Zones: 0 to 25 Low, 26 to 69 Mid, 70 to 100 High.`,
    }],
    charts: [
      { title: 'S&P 500 coloured by score (blue Low, grey Mid, amber High)', log: true, series: [{ label: 'S&P 500', dates, values: spx.values.slice(from), color: COLORS.High, pointColors: dates.map((d) => COLORS[byDate.get(d)] || null) }] },
      { title: 'S&P 500 risk, 0 to 100 (high = stretched)', series: [{ label: 'Score', dates: score.dates, values: score.values }], bands: [{ from: 0, to: 25, label: 'Low', color: 'rgba(74,158,255,0.12)' }, { from: 70, to: 100, label: 'High', color: 'rgba(255,184,0,0.12)' }] },
    ],
    after: [
      { title: 'Share of days in each zone', head: ['', ...ZONES, 'Days'], rows: [share(`Since ${score.dates[0]}`, zoneShare(score)), share('Past 10 years', zoneShare(score, tenYears))] },
      { title: 'Test: major highs and the lows that followed', head: ['High', 'Score', 'Low', 'Score', 'Did the high score above its low?'], rows: ts.map((t) => [t.high, whole(t.atHigh), t.low, whole(t.atLow), t.above === null ? 'no data' : t.above ? 'yes' : 'no']) },
      { title: 'Test: S&P 500 after each reading', head: ['Zone', 'Days', 'Separate spells', '1 year: middle', '1 year: worst', '3 years: middle', '3 years: worst'], rows: zoneStats(score, spx, [365, 1095], ZONES, zoneOf).map((r) => [r.zone, r.n, r.episodes, ...r.after.flatMap((a) => [pctCell(a.median), pctCell(a.worst)])]), note: 'Price only, no dividends. Days overlap heavily.' },
    ],
  });
}
