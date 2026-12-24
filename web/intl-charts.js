// intl-charts.js — the International sub-tab (ITC Wave 6). Data only: an economy is one entry in ECONOMIES, an indicator is
// one entry in INTL with a series id for each economy that has a free current figure. Used by the "More charts" picker and
// by the table of latest figures (macro-intl.js).

export const ECONOMIES = { us: 'United States', ez: 'Euro area', uk: 'United Kingdom', jp: 'Japan', cn: 'China' };

export const INTL = [
  { id: 'intl-gdp', group: 'Output', title: 'GDP (US dollars, current prices)', tip: 'The size of each economy.', unit: 'USD', series: { us: 'intl_gdp_us', ez: 'intl_gdp_ez', uk: 'intl_gdp_uk', jp: 'intl_gdp_jp', cn: 'intl_gdp_cn' }, note: 'Yearly, at each year’s exchange rate.', range: 'max' },
  { id: 'intl-gdp-growth', group: 'Output', title: 'GDP growth: real, year on year (%)', tip: 'How fast each economy is growing after inflation.', unit: '%', series: { us: 'intl_gdpg_us', ez: 'intl_gdpg_ez', uk: 'intl_gdpg_uk', jp: 'intl_gdpg_jp', cn: 'intl_gdpg_cn' }, lines: [{ y: 0 }] },
  { id: 'intl-gdp-full-year', group: 'Output', title: 'Full-year GDP growth (%)', tip: 'Growth over whole calendar years.', unit: '%', series: { us: 'intl_gdpy_us', ez: 'intl_gdpy_ez', uk: 'intl_gdpy_uk', jp: 'intl_gdpy_jp', cn: 'intl_gdpy_cn' }, lines: [{ y: 0 }] },
  { id: 'intl-cpi', group: 'Prices', title: 'Inflation: consumer prices, year on year (%)', tip: 'How fast consumer prices are rising.', unit: '%', series: { us: 'intl_cpi_us', ez: 'intl_cpi_ez', uk: 'intl_cpi_uk', jp: 'intl_cpi_jp', cn: 'intl_cpi_cn' }, note: 'EU-harmonised index for the euro area, national CPI elsewhere.' },
  { id: 'intl-core-cpi', group: 'Prices', title: 'Core inflation: without food and energy, year on year (%)', tip: 'The slower-moving part of inflation.', unit: '%', series: { us: 'd_core_cpi_yoy_pct', ez: 'intl_core_ez', uk: 'intl_core_uk', jp: 'intl_core_jp' }, note: 'EU-harmonised index for the euro area, national CPI elsewhere. The euro area’s core index also leaves out alcohol and tobacco. No free current figure for China.' },
  { id: 'intl-food-cpi', group: 'Prices', title: 'Food inflation, year on year (%)', tip: 'What households feel at the till.', unit: '%', series: { us: 'intl_food_us', ez: 'intl_food_ez', uk: 'intl_food_uk', jp: 'intl_food_jp', cn: 'intl_food_cn' }, note: 'EU-harmonised index for the euro area, national CPI elsewhere. The US index includes food eaten out; the others are food bought for home, with soft drinks.' },
  { id: 'intl-housing-cpi', group: 'Prices', title: 'Housing and utilities inflation, year on year (%)', tip: 'Rent, water, power and heating.', unit: '%', series: { us: 'intl_hous_us', ez: 'intl_hous_ez', uk: 'intl_hous_uk', jp: 'intl_hous_jp' }, note: 'EU-harmonised index for the euro area, national CPI elsewhere. The US index counts what owners would pay to rent their own home; the euro area leaves owners’ costs out. No free current figure for China.' },
  { id: 'intl-policy-rate', group: 'Rates and money', title: 'Central bank policy rate, end of month (%)', tip: 'The rate each central bank steers.', unit: '%', series: { us: 'intl_policy_us', ez: 'intl_policy_ez', uk: 'intl_policy_uk', jp: 'intl_policy_jp', cn: 'intl_policy_cn' }, note: 'US: middle of the target range. China: the one-year loan prime rate, as BIS picks it.' },
  { id: 'intl-yield-10y', group: 'Rates and money', title: '10-year government bond yield, monthly average (%)', tip: 'What each government pays to borrow for ten years.', unit: '%', series: { us: 'intl_y10_us', ez: 'intl_y10_ez', uk: 'intl_y10_uk', jp: 'intl_y10_jp', cn: 'intl_y10_cn' } },
  { id: 'intl-m2', group: 'Rates and money', title: 'M2 or nearest broad money, year on year (%)', tip: 'How fast the money supply is growing.', unit: '%', series: { us: 'intl_m2_us', ez: 'intl_m2_ez', uk: 'intl_m2_uk', jp: 'intl_m2_jp', cn: 'intl_m2_cn' }, note: 'Each central bank draws the line differently: M2 in the US and China, M3 in the euro area and Japan, M4 in the UK. Shown as growth because the currencies differ.', lines: [{ y: 0 }] },
  { id: 'intl-cb-assets-gdp', group: 'Rates and money', title: 'Central bank balance sheet (% of GDP)', tip: 'How much each central bank holds for the size of its economy.', unit: '%', series: { us: 'intl_cbgdp_us', ez: 'intl_cbgdp_ez', uk: 'intl_cbgdp_uk', jp: 'intl_cbgdp_jp', cn: 'intl_cbgdp_cn' } },
  { id: 'intl-cb-assets-usd', group: 'Rates and money', title: 'Central bank balance sheet (USD bn)', tip: 'Total assets in one currency.', unit: 'USD bn', series: { us: 'intl_cbusd_us', ez: 'intl_cbusd_ez', uk: 'intl_cbusd_uk', jp: 'intl_cbusd_jp', cn: 'intl_cbusd_cn' }, note: 'Moves with exchange rates as well as with what the bank buys.' },
  { id: 'intl-unemployment', group: 'Jobs', title: 'Unemployment rate (%)', tip: 'People looking for work, as a share of the workforce.', unit: '%', series: { us: 'intl_une_us', ez: 'intl_une_ez', uk: 'intl_une_uk', jp: 'intl_une_jp', cn: 'intl_une_cn' }, note: 'China: yearly ILO estimate, because its monthly rate has no free service.' },
  { id: 'intl-youth-unemployment', group: 'Jobs', title: 'Youth unemployment rate, ages 15 to 24 (%)', tip: 'Often moves first and furthest.', unit: '%', series: { us: 'intl_youth_us', ez: 'intl_youth_ez', uk: 'intl_youth_uk', jp: 'intl_youth_jp', cn: 'intl_youth_cn' }, note: 'China: yearly ILO estimate.' },
  { id: 'intl-long-term-unemployment', group: 'Jobs', title: 'Long-term unemployment: out of work a year or more (% of the unemployed)', tip: 'How stuck unemployment is.', unit: '%', series: { us: 'intl_ltu_us', ez: 'intl_ltu_ez', uk: 'intl_ltu_uk', jp: 'intl_ltu_jp' }, note: 'Yearly. No free current figure for China.' },
];

// end of INTL
export const INTL_CHARTS = INTL.map(({ series, ...c }) => ({
  page: 'international',
  intl: true,
  recessions: false, // the shading is of US recessions
  range: '20y',
  ...c,
  series: Object.keys(ECONOMIES).filter((k) => series[k]).map((k) => ({ id: series[k], label: ECONOMIES[k] })),
}));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** periodText('2026-07-01', 'quarterly') is "Q3 2026"; yearly series are stored as quarterly with a note. */
export function periodText(date, frequency, note = '') {
  const [y, m, d] = date.split('-').map(Number);
  if (/^yearly figures/i.test(note)) return String(y);
  if (frequency === 'quarterly') return `Q${Math.floor((m - 1) / 3) + 1} ${y}`;
  if (frequency === 'monthly') return `${MONTHS[m - 1]} ${y}`;
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** What to say about one series of the list: its period, and whether it is too old to compare. */
export function periodOf(it) {
  if (!it || !it.latest) return { text: 'no figure yet', old: true };
  return { text: periodText(it.latest.date, it.frequency, it.note), old: (it.freshness || {}).state === 'stale' };
}
