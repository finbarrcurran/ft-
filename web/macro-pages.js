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
  {
    id: 'rates',
    label: 'Rates & Liquidity',
    panels: [
      { title: 'Treasury yields and the effective funds rate (%)', series: [{ id: 'fred_dgs3mo' }, { id: 'fred_dgs2' }, { id: 'fred_dgs10' }, { id: 'fred_dff' }] },
      { title: 'Yield curve: 10-year minus 2-year and minus 3-month (pct pts; below zero = inverted)', series: [{ id: 'fred_t10y2y' }, { id: 'fred_t10y3m' }], bands: [{ from: -10, to: 0, label: 'inverted', color: 'rgba(245,80,110,0.10)' }] },
      { title: '10-year real yield and breakeven inflation (%)', series: [{ id: 'fred_dfii10' }, { id: 'fred_t10yie' }] },
      { title: 'Fed assets and Treasury General Account (USD mn, left) and reverse repo (USD bn, right)', series: [{ id: 'fred_walcl' }, { id: 'fred_wtregen' }, { id: 'fred_rrpontsyd', axis: 'right' }], range: '10y' },
      { title: 'Net liquidity: Fed assets - TGA - reverse repo (USD mn)', series: [{ id: 'd_net_liquidity_usd_mn' }] },
      { title: 'M2 money supply (USD bn)', series: [{ id: 'fred_wm2ns' }], range: 'max' },
      { title: 'Credit spreads: high-yield and investment-grade (%, history from Dec 2023)', series: [{ id: 'fred_bamlh0a0hym2' }, { id: 'fred_bamlc0a0cm' }], range: 'max' },
      { title: 'Financial conditions (NFCI) and stress (STLFSI4); above zero = tighter / more stress', series: [{ id: 'fred_nfci' }, { id: 'fred_stlfsi4' }], bands: [{ from: 0, to: 10, label: 'above average', color: 'rgba(255,184,0,0.07)' }] },
      { title: 'VIX', series: [{ id: 'fred_vixcls' }], range: '5y' },
    ],
  },
  {
    id: 'inflation',
    label: 'Inflation',
    panels: [
      { title: 'CPI and core CPI, year over year (%)', series: [{ id: 'd_cpi_yoy_pct' }, { id: 'd_core_cpi_yoy_pct' }], range: '20y' },
      { title: 'PCE and core PCE, year over year (%)', series: [{ id: 'd_pce_yoy_pct' }, { id: 'd_core_pce_yoy_pct' }], range: '20y' },
      { title: 'PPI all commodities, year over year (%)', series: [{ id: 'd_ppi_yoy_pct' }], range: '20y' },
      { title: 'Price levels: CPI, core CPI, PCE and core PCE (index, log scale)', log: true, series: [{ id: 'fred_cpiaucsl' }, { id: 'fred_cpilfesl' }, { id: 'fred_pcepi' }, { id: 'fred_pcepilfe' }], range: '20y' },
      { title: 'PPI all commodities (index 1982=100, log scale)', log: true, series: [{ id: 'fred_ppiaco' }], range: 'max' },
      { title: 'Market inflation expectations: 10-year breakeven (%)', series: [{ id: 'fred_t10yie' }] },
    ],
  },
  {
    id: 'growth',
    label: 'Growth & Labor',
    panels: [
      { title: 'Unemployment rate (%)', series: [{ id: 'fred_unrate' }], range: '20y' },
      { title: 'Sahm rule (pct pts; 0.5 or more has marked the start of every recession since 1970) and smoothed recession probability (%, right)', series: [{ id: 'fred_sahmrealtime' }, { id: 'fred_recprousm156n', axis: 'right' }], bands: [{ from: 0.5, to: 20, label: '0.5', color: 'rgba(245,80,110,0.10)' }], range: '20y' },
      { title: 'Nonfarm payrolls: monthly change (thousands)', series: [{ id: 'd_payems_change' }], range: '20y' },
      { title: 'Initial jobless claims (weekly)', series: [{ id: 'fred_icsa' }], range: '20y' },
      { title: 'Real GDP, year over year (%)', series: [{ id: 'd_gdp_yoy_pct' }], range: '20y' },
      { title: 'Industrial production (index)', series: [{ id: 'fred_indpro' }], range: '20y' },
      { title: 'Consumer sentiment (University of Michigan)', series: [{ id: 'fred_umcsent' }], range: '20y' },
      { title: 'Retail sales, advance estimate (USD mn, log scale)', log: true, series: [{ id: 'fred_rsafs' }], range: 'max' },
    ],
  },
];

export const CRYPTO_PAGES = [];
