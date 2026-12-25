// crypto-custom.js — "More charts" of Crypto Indicators that are more than lines over time. Same form as macro-custom.js.

import { makeChart, fetchHistory } from '/chart.js';
import { renderTable } from '/price-engine.js';
import { ribbons, indexed } from '/crypto-custom-math.js';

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

// supplyIndex: coins in circulation of several networks, each 100 on a date the reader can change.
async function supplyIndex(host, chart, ctx) {
  const hists = await Promise.all(chart.series.map((s) => fetchHistory(s.id)));
  if (ctx.gone()) return;
  const bar = document.createElement('div');
  bar.className = 'pe-controls';
  const lab = document.createElement('label');
  const pick = document.createElement('input');
  pick.type = 'date';
  pick.min = hists.map((h) => h.dates[0]).sort().pop();
  pick.max = hists.map((h) => h.dates[h.dates.length - 1]).sort()[0];
  pick.value = chart.from;
  lab.append('Start (= 100) ', pick);
  bar.append(lab);
  host.append(bar);
  const slot = slotIn(host);
  const cfg = () => {
    const x = indexed(hists, pick.value);
    return {
      title: `${chart.title}, ${x.base || pick.value} = 100`,
      series: x.series.map((s, i) => ({ ...s, label: chart.series[i].label, unit: 'index' })),
      lines: [{ y: 100 }],
      range: 'max',
      note: chart.note,
    };
  };
  const plot = makeChart(slot, cfg());
  pick.addEventListener('change', () => { if (pick.value && pick.validity.valid) plot.update(cfg()); });
}

export const CRYPTO_CUSTOM = { hashRibbons, supplyIndex };
