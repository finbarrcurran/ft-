// macro-pages.js — what each Macro & Markets / Crypto Indicators sub-tab shows. A panel is a chart: its series ids
// (from series_seed.json), optional axis ('right'), transform ('drawdown' | 'ma:N', computed in the browser), log scale,
// bands and a note. Recession shading from fred_usrec is on unless a panel sets recessions:false.

export const MACRO_PAGES = [
  {
    id: 'tradfi',
    label: 'TradFi',
    panels: [
      { title: 'US equity indices (log scale)', log: true, series: [{ id: 'yh_spx' }, { id: 'yh_ndx' }, { id: 'yh_rut' }] },
      { title: 'S&P 500 with 200-day average', series: [{ id: 'yh_spx' }, { id: 'yh_spx', transform: 'ma:200', label: 'S&P 500, 200-day average' }] },
      { title: 'S&P 500 drawdown from its running high (%)', series: [{ id: 'yh_spx', transform: 'drawdown', label: 'S&P 500 drawdown %' }], range: 'max' },
      { title: 'Gold (left) and WTI crude (right)', series: [{ id: 'yh_gold' }, { id: 'yh_wti', axis: 'right' }] },
      { title: 'Dollar: DXY futures index (left) and broad trade-weighted index (right)', series: [{ id: 'yh_dxy' }, { id: 'fred_dtwexbgs', axis: 'right' }] },
      { title: 'Shiller CAPE and total-return CAPE', series: [{ id: 'shiller_cape' }, { id: 'shiller_tr_cape' }], range: 'max' },
      { title: 'Excess CAPE yield (Shiller equity risk premium, %)', series: [{ id: 'shiller_ecy' }], range: 'max' },
      { title: 'S&P Composite since 1871 (Shiller monthly, log scale)', log: true, series: [{ id: 'shiller_price' }], range: 'max' },
    ],
  },
];

export const CRYPTO_PAGES = [];
