// valuation.js — the "S&P 500 valuation" block on Macro & Markets > TradFi (ITC Wave 1, W1-03). Everything is worked out
// in the browser from Shiller's stored monthly columns and FRED's 10-year real yield; nothing is stored or scored.

import { renderViews } from '/price-engine.js';
import { expandingPercentile } from '/price-math.js';
import { joinMonths, monthlyMean, dropMonth, real, totalReturn } from '/valuation-math.js';

const MIN_MONTHS = 120;

async function load(ctx, ...ids) {
  const hs = await Promise.all(ids.map((id) => ctx.history(id)));
  return hs.map((h) => ({ dates: h.dates, values: h.values, provisional: h.provisionalLast ? h.dates[h.dates.length - 1] : null }));
}

// show draws the lines and, under them, each line's percentile against its own past.
function show(title, lines, { unit, log, provisional, note } = {}) {
  const end = lines[0].c.dates[lines[0].c.dates.length - 1];
  const finals = lines.map((l) => (provisional ? dropMonth(l.c, provisional) : l.c));
  return {
    charts: [
      { title, log, provisionalNote: 'Hollow ring: the newest month is still being revised.', range: 'max', ranges: ['5y', '10y', '20y', 'max'], note: [note, `Last month shown: ${end.slice(0, 7)}.`].filter(Boolean).join(' '), series: lines.map((l) => ({ label: l.label, dates: l.c.dates, values: l.c.values, unit, provisionalLast: !!provisional && l.c.dates[l.c.dates.length - 1] === provisional })) },
      { title: 'Percentile against its own past (0 to 100)', height: 150, range: 'max', ranges: ['5y', '10y', '20y', 'max'], note: `Share of months so far at or below this one; needs ${MIN_MONTHS} months first.${provisional ? ' The provisional month is left out.' : ''}`, series: lines.map((l, i) => ({ label: l.label, dates: finals[i].dates, values: expandingPercentile(finals[i].values, MIN_MONTHS).map((p) => (p === null ? null : p * 100)) })) },
    ],
  };
}

const stored = (title, ids, labels, unit) => async (ctx) => {
  const cs = await load(ctx, ...ids);
  return show(title, cs.map((c, i) => ({ label: labels[i], c })), { unit, provisional: cs[0].provisional });
};

const ratio = (title, label, ids, f, unit) => async (ctx) => {
  const cs = await load(ctx, ...ids);
  const c = joinMonths(cs, f);
  return show(title, [{ label, c }], { unit, note: 'Stops where earnings or dividends stop: the newest months are published late.' });
};

async function erp(ctx) {
  const [e, p, y] = await load(ctx, 'shiller_earnings', 'shiller_price', 'fred_dfii10');
  const c = joinMonths([e, p, monthlyMean(y)], (ev, pv, r) => (ev / pv) * 100 - r);
  return show('Equity risk premium: earnings yield minus the 10-year real yield (pct pts)', [{ label: 'Equity risk premium', c }], { unit: 'pct pts', note: 'From 2003, when the real yield series starts. Excess CAPE yield is Shiller\'s own version, from 1881.' });
}

const inTodaysMoney = (title, label, id, tr) => async (ctx) => {
  const [a, cpi, d] = await load(ctx, id, 'shiller_cpi', 'shiller_dividend');
  const last = cpi.provisional ? dropMonth(cpi, cpi.provisional) : cpi; // the newest CPI is Shiller's estimate
  const base = last.values[last.values.length - 1];
  const c = real(tr ? totalReturn(a, d) : a, cpi, base);
  return show(title, [{ label, c }], { log: true, unit: 'index pts', provisional: a.provisional && c.dates[c.dates.length - 1] === a.provisional ? a.provisional : null, note: `In ${last.dates[last.dates.length - 1].slice(0, 7)} money.` });
};

const V = 'Valuation';
export const VALUATION_VIEWS = [
  { id: 'cape', group: V, main: true, label: 'CAPE and total-return CAPE', tip: 'Price against ten years of inflation-adjusted earnings. The total-return version also counts reinvested dividends.', build: stored('Shiller CAPE and total-return CAPE', ['shiller_cape', 'shiller_tr_cape'], ['CAPE', 'Total-return CAPE']) },
  { id: 'ecy', group: V, main: true, label: 'Excess CAPE yield', tip: "1/CAPE minus the real 10-year yield: Shiller's own equity risk premium.", build: stored('Excess CAPE yield (%)', ['shiller_ecy'], ['Excess CAPE yield'], '%') },
  { id: 'pe', group: V, label: 'Trailing PE', tip: "Price against the last year's earnings.", build: ratio('S&P 500 trailing PE', 'Trailing PE', ['shiller_price', 'shiller_earnings'], (p, e) => p / e) },
  { id: 'ey', group: V, label: 'Earnings yield', tip: 'Earnings per dollar of price. The inverse of the PE.', build: ratio('S&P 500 earnings yield (%)', 'Earnings yield', ['shiller_earnings', 'shiller_price'], (e, p) => (e / p) * 100, '%') },
  { id: 'dy', group: V, label: 'Dividend yield', tip: 'Dividends per dollar of price.', build: ratio('S&P 500 dividend yield (%)', 'Dividend yield', ['shiller_dividend', 'shiller_price'], (d, p) => (d / p) * 100, '%') },
  { id: 'erp', group: V, label: 'Equity risk premium', tip: 'Extra earnings yield over the real government bond yield. Low means shares offer little extra.', build: erp },
  { id: 'rprice', group: 'After inflation', label: 'Real price', tip: "Adjusted for inflation, in today's money.", build: inTodaysMoney('S&P Composite, real price (log scale)', 'Real price', 'shiller_price') },
  { id: 'rearn', group: 'After inflation', label: 'Real earnings', tip: "Adjusted for inflation, in today's money.", build: inTodaysMoney('S&P Composite, real earnings (log scale)', 'Real earnings', 'shiller_earnings') },
  { id: 'rdiv', group: 'After inflation', label: 'Real dividends', tip: "Adjusted for inflation, in today's money.", build: inTodaysMoney('S&P Composite, real dividends (log scale)', 'Real dividends', 'shiller_dividend') },
  { id: 'rtr', group: 'After inflation', label: 'Real total return', tip: 'Price with dividends reinvested, after inflation.', build: inTodaysMoney('S&P Composite, real total return (log scale)', 'Real total return', 'shiller_price', true) },
];

export function renderValuation(host) {
  return renderViews(host, { title: 'S&P 500 valuation', views: VALUATION_VIEWS, groups: [V, 'After inflation'], shade: true, overview: 'Overview: CAPE and excess CAPE yield' });
}
