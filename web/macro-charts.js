// macro-charts.js — the "More charts" lists of Macro & Markets (ITC Wave 2). Data only: a new chart is one entry here plus
// its series in internal/cryptoindicators/definitions/macro_seed.json (or series_seed.json for a stored one).
//
// { page, group, id, title, tip,
//   series: ['id' or { id, label?, axis?: 'right', transform?: 'yoy' | 'sum:N' | 'ma:N' | 'drawdown' }],
//   yoy: true        offers Level / Year on year; 'first' opens on year on year,
//   log, range ('5y' | '10y' | '20y' | 'max', default max), bands, lines, note, recessions: false,
//   custom: 'name'   drawn by a function in macro-more.js instead of the plain chart }

export const CHARTS = [
  { page: 'housing', group: 'Rates and loans', id: 'mortgage-rates', title: 'Mortgage Rates (%)', tip: 'Cost of home loans and signs of strain.', series: ['fred_mortgage30us', 'fred_mortgage15us'] },
];
