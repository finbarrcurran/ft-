// macro-charts.js — the "More charts" lists of Macro & Markets (ITC Wave 2). Data only: a new chart is one entry here plus
// its series in internal/cryptoindicators/definitions/macro_seed.json (or series_seed.json for a stored one).
//
// { page, group, id, title, tip,
//   series: ['id' or { id, minus?: 'id' (difference on shared dates), label?, axis?: 'right', transform?: 'yoy' | 'sum:N' | 'ma:N' | 'drawdown' }],
//   yoy: true        offers Level / Year on year; 'first' opens on year on year,
//   log, range ('5y' | '10y' | '20y' | 'max', default max), bands, lines, note, recessions: false,
//   custom: 'name'   drawn by a function in macro-custom.js instead of the plain chart }

export const CHARTS = [
  { page: 'housing', group: 'Rates and loans', id: 'mortgage-rates', title: 'Mortgage Rates (%)', tip: 'Cost of home loans and signs of strain.', series: ['fred_mortgage30us', 'fred_mortgage15us'] },
  { page: 'rates', group: 'Rates and credit', id: 'fed-funds', title: 'Federal Funds Target Range and Effective Rate (%)', tip: 'The interest rate the US central bank steers.', series: ['fred_dfedtarl', 'fred_dfedtaru', 'fred_dff'], note: 'A target range exists since December 2008; before that there was a single target.' },
  { page: 'rates', group: 'Rates and credit', id: 'treasury-cmt', title: 'Constant Maturity Treasury yields (%)', tip: 'What the government pays to borrow for different lengths of time.', series: ['fred_dgs1mo', 'fred_dgs3mo', 'fred_dgs6mo', 'fred_dgs1', 'fred_dgs2', 'fred_dgs3', 'fred_dgs5', 'fred_dgs7', 'fred_dgs10', 'fred_dgs20', 'fred_dgs30'], range: '10y' },
  { page: 'rates', group: 'Rates and credit', id: 'yield-curve', title: 'Treasury Yield Curve', tip: 'What the government pays to borrow for different lengths of time.', series: ['fred_dgs1mo', 'fred_dgs3mo', 'fred_dgs6mo', 'fred_dgs1', 'fred_dgs2', 'fred_dgs3', 'fred_dgs5', 'fred_dgs7', 'fred_dgs10', 'fred_dgs20', 'fred_dgs30'], custom: 'curve', labels: ['1m', '3m', '6m', '1y', '2y', '3y', '5y', '7y', '10y', '20y', '30y'] },
  { page: 'rates', group: 'Rates and credit', id: 'yield-spreads', title: 'Treasury Yield Spreads (pct pts)', tip: 'Long rate minus short rate. Below zero has often come before recessions.', series: ['fred_t10y2y', 'fred_t10y3m'], lines: [{ y: 0 }] },
  { page: 'rates', group: 'Rates and credit', id: 'after-inversion', title: 'Days After Inversion', tip: 'What followed earlier inversions. Few examples.', series: ['fred_t10y3m', 'fred_t10y2y'], custom: 'inversion', from: 'start' },
  { page: 'rates', group: 'Rates and credit', id: 'after-uninversion', title: 'Days After Uninversion', tip: 'What followed earlier inversions. Few examples.', series: ['fred_t10y3m', 'fred_t10y2y'], custom: 'inversion', from: 'end' },
  { page: 'rates', group: 'Rates and credit', id: 'real-rates', title: 'Real Interest Rates (%)', tip: 'Rates after expected inflation.', series: ['fred_dfii5', 'fred_dfii7', 'fred_dfii10', 'fred_dfii20', 'fred_dfii30'], lines: [{ y: 0 }] },
  { page: 'rates', group: 'Rates and credit', id: 'real-spreads', title: 'Real Interest Spreads (pct pts)', tip: 'Rates after expected inflation.', series: [{ id: 'fred_dfii10', minus: 'fred_dfii5', label: '10-year minus 5-year' }, { id: 'fred_dfii30', minus: 'fred_dfii5', label: '30-year minus 5-year' }, { id: 'fred_dfii30', minus: 'fred_dfii10', label: '30-year minus 10-year' }], lines: [{ y: 0 }] },
  { page: 'rates', group: 'Rates and credit', id: 'real-curve', title: 'Real Interest Curve', tip: 'Rates after expected inflation.', series: ['fred_dfii5', 'fred_dfii7', 'fred_dfii10', 'fred_dfii20', 'fred_dfii30'], custom: 'curve', labels: ['5y', '7y', '10y', '20y', '30y'] },
  { page: 'rates', group: 'Rates and credit', id: 'breakevens', title: 'Inflation Breakevens (%)', tip: 'The inflation the bond market is pricing in.', series: ['fred_t5yie', 'fred_t10yie', 'fred_t5yifr'] },
  { page: 'rates', group: 'Rates and credit', id: 'credit-spreads', title: 'Credit Spreads (%)', tip: 'Extra interest companies pay over government.', series: ['fred_bamlh0a0hym2', 'fred_bamlc0a0cm'], note: 'History starts in December 2023: FRED gives only the past three years of these.' },
];
