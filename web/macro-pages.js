// macro-pages.js — what each Macro & Markets / Crypto Indicators sub-tab shows. A panel is a chart: its series ids
// (from series_seed.json), optional axis ('right'), transform ('drawdown' | 'ma:N', computed in the browser), log scale,
// bands and a note. Recession shading from fred_usrec is on unless a panel sets recessions:false.

export const MACRO_PAGES = [
  {
    id: 'tradfi',
    label: 'TradFi',
    dash: ['spx'],
    priceEngine: 'spx',
    valuation: true, // the S&P 500 valuation block (valuation.js)
    politics: true, // politics.js
    tableAlso: ['shiller_cape', 'shiller_tr_cape', 'shiller_ecy'],
    panels: [
      { title: 'US equity indices (log scale)', log: true, series: [{ id: 'yh_spx' }, { id: 'yh_ndx' }, { id: 'yh_rut' }] },
      { title: 'Gold (left) and WTI crude (right)', series: [{ id: 'yh_gold' }, { id: 'yh_wti', axis: 'right' }] },
      { title: 'Dollar: DXY futures index (left) and broad trade-weighted index (right)', series: [{ id: 'yh_dxy' }, { id: 'fred_dtwexbgs', axis: 'right' }] },
      { title: 'S&P Composite since 1871 (Shiller monthly, log scale)', log: true, series: [{ id: 'shiller_price' }], range: 'max' },
    ],
  },
  {
    id: 'rates',
    label: 'Rates & Liquidity',
    more: true,
    dash: ['liquidity'],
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
    more: true,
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
    more: true,
    dash: ['recession', 'cycle'], // risk dashboards at the top (dash.js)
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
  { id: 'housing', label: 'Housing', more: true, panels: [] },
  { id: 'international', label: 'International', more: true, intl: true, panels: [] },
];

// Crypto sub-tabs (all BTC, Coin Metrics Community). No recession shading: it is a macro overlay.
export const CRYPTO_PAGES = [
  {
    id: 'price-risk',
    label: 'Price & Risk',
    riskV2: true, // the BTC cycle score card sits above the table (risk-v2.js)
    priceEngine: 'btc', // price charts for eight assets (price-engine.js), opening on BTC
    sentiment: true, // Fear & Greed and stablecoins (sentiment.js)
    market: true, // tracked-coin market cap and altcoins (market.js)
    tableAlso: ['cm_btc_price_usd', 'cm_eth_price_usd', 'am_fear_greed', 'dl_stablecoins_usd', 'dl_usdt_usd', 'bk_total_usd', 'bk_btc_share', 'bk_alt_index', 'bk_coins'],
    panels: [
      { title: 'MVRV (left) and MVRV Z-score (right)', recessions: false, range: '10y', series: [{ id: 'cm_btc_mvrv' }, { id: 'd_btc_mvrv_z', axis: 'right' }], note: 'MVRV Z-score = (market cap - realized cap) / expanding-window standard deviation of market cap, using only data up to each date; the published version uses the whole history.' },
      { title: 'NUPL: net unrealized profit/loss (below zero = holders in aggregate at a loss)', recessions: false, range: 'max', series: [{ id: 'd_btc_nupl' }], bands: [{ from: -5, to: 0, label: 'below zero', color: 'rgba(245,80,110,0.10)' }] },
      { title: 'Puell multiple: daily issuance value over its 365-day average (log scale)', log: true, recessions: false, range: 'max', series: [{ id: 'd_btc_puell' }] },
      { title: 'Market cap and realized cap (USD, log scale)', log: true, recessions: false, range: 'max', series: [{ id: 'cm_btc_mcap_usd' }, { id: 'd_btc_realized_cap_usd' }] },
    ],
  },
  {
    id: 'onchain',
    label: 'On-chain',
    more: true,
    panels: [
      { title: 'Active addresses per day', recessions: false, range: '5y', series: [{ id: 'cm_btc_adractive' }] },
      { title: 'Transactions per day', recessions: false, range: '5y', series: [{ id: 'cm_btc_txcount' }] },
      { title: 'Fees paid per day (USD)', recessions: false, range: '5y', series: [{ id: 'd_btc_fees_usd' }] },
      { title: 'Hash rate (log scale)', log: true, recessions: false, range: 'max', series: [{ id: 'cm_btc_hashrate' }] },
      { title: 'Exchange net flow (USD per day; positive = coins moving onto exchanges)', recessions: false, range: '5y', series: [{ id: 'd_btc_exch_netflow_usd' }] },
      { title: 'Supply held on exchanges (USD)', recessions: false, range: '10y', series: [{ id: 'cm_btc_exch_supply_usd' }] },
      { title: 'Issuance value per day and its 365-day average (USD)', recessions: false, range: '10y', series: [{ id: 'cm_btc_issuance_usd' }, { id: 'd_btc_issuance_365dma' }] },
      { title: 'BTC in circulation', recessions: false, range: 'max', series: [{ id: 'cm_btc_supply' }] },
    ],
  },
  // more: a chart id opens the picker on that chart
  { id: 'derivatives', label: 'Derivatives', more: 'btc-funding', panels: [] },
  { id: 'breadth', label: 'Breadth', more: 'above-ma', panels: [] },
];
