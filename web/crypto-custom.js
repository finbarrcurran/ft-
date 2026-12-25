// crypto-custom.js — "More charts" of Crypto Indicators that are more than lines over time. Same form as macro-custom.js.

import { makeChart, fetchHistory } from '/chart.js';
import { renderTable } from '/price-engine.js';
import { ribbons } from '/crypto-custom-math.js';

function slotIn(host) {
  const s = document.createElement('div');
  s.className = 'macro-panel';
  host.append(s);
  return s;
}

// hashRibbons: both means, the stretches with the short one below shaded, and the crosses back up marked.
async function hashRibbons(host, chart, ctx) {
  const h = await fetchHistory(chart.series[0]);
  if (ctx.gone()) return;
  const r = ribbons(h);
  makeChart(slotIn(host), {
    title: `${chart.title} (TH/s)`,
    series: [{ label: '30-day mean', dates: h.dates, values: r.fast, unit: h.unit }, { label: '60-day mean', dates: h.dates, values: r.slow, unit: h.unit }],
    recessions: { dates: h.dates, values: r.below },
    markers: r.spells.filter((s) => s.end).map((s) => ({ date: s.end, up: true, color: '#10c87c' })),
    range: chart.range,
    log: true,
    note: chart.note,
  });
  host.append(renderTable({
    head: ['Fell below', 'Back above', 'Days', 'Deepest gap'],
    rows: r.spells.slice().reverse().map((s) => [s.start, s.end || 'not yet', s.days, `${s.low.toFixed(1)}%`]),
    note: 'Newest first. Hash rate is estimated from how fast blocks arrive, so short dips can be luck rather than miners leaving.',
  }));
}

export const CRYPTO_CUSTOM = { hashRibbons };
