// sentiment.js — "Sentiment and stablecoins" on Crypto Indicators > Price & Risk (ITC Wave 1, W1-05). Shadow data with its
// own fetchers: the composite's Fear & Greed and stablecoin inputs are separate and unchanged.

import { renderViews } from '/price-engine.js';
import { movingAverage } from '/chartmath.js';
import { changeOverDays, fillDates, ratioOnDates } from '/sentiment-math.js';

const LOG = { key: 'log', label: 'Log scale', type: 'toggle', def: true };

async function fearGreed(ctx) {
  const [f, p] = await Promise.all([ctx.history('am_fear_greed'), ctx.history('cm_btc_price_usd')]);
  const daily = fillDates(f);
  const from = p.dates.findIndex((d) => d >= f.dates[0]);
  return {
    charts: [{
      title: 'Crypto Fear & Greed (left) and BTC price (right)',
      note: `From ${f.dates[0]}. The average uses the last 90 values; a missing day is left as a gap. Data: alternative.me.`,
      bands: [{ from: 0, to: 25, label: 'extreme fear', color: 'rgba(245,80,110,0.08)' }, { from: 75, to: 100, label: 'extreme greed', color: 'rgba(16,200,124,0.08)' }],
      series: [
        { label: 'Fear & Greed', ...daily, gaps: true, color: '#6b7688', width: 1 },
        { label: '90-day average', dates: f.dates, values: movingAverage(f.values, 90), color: '#ffb840', width: 2 },
        { label: 'BTC', dates: p.dates.slice(from), values: p.values.slice(from), unit: 'USD', axis: 'right', color: '#4a9eff' },
      ],
    }],
  };
}

async function supply(ctx) {
  const [all, usdt] = await Promise.all([ctx.history('dl_stablecoins_usd'), ctx.history('dl_usdt_usd')]);
  const note = 'Dollar-pegged coins. Data: DefiLlama.';
  return {
    charts: [
      { title: 'Stablecoin supply (USD)', log: ctx.opt.log, note, series: [{ label: 'All stablecoins', ...fillDates(all), gaps: true, unit: 'USD' }, { label: 'USDT', ...fillDates(usdt), gaps: true, unit: 'USD' }] },
      { title: 'Stablecoin supply: change over 30 days (%)', height: 170, range: '3y', lines: [{ y: 0 }], series: [{ label: 'All stablecoins', dates: all.dates, values: changeOverDays(all.dates, all.values, 30), unit: '%' }] },
    ],
  };
}

async function supplyRatio(ctx) {
  const [cap, all] = await Promise.all([ctx.history('cm_btc_mcap_usd'), ctx.history('dl_stablecoins_usd')]);
  return { charts: [{ title: 'Stablecoin supply ratio: BTC market cap / all stablecoins (log scale)', log: ctx.opt.log, series: [{ label: 'Supply ratio', ...ratioOnDates(cap, all) }], note: 'Data: Coin Metrics, DefiLlama.' }] };
}

const G = 'Sentiment and stablecoins';
export const SENTIMENT_VIEWS = [
  { id: 'fng', group: G, main: true, label: 'Fear & Greed', build: fearGreed, tip: 'A crypto mood gauge. Extremes can mean the crowd has gone too far.' },
  { id: 'stables', group: G, label: 'Stablecoin supply', build: supply, controls: [LOG], tip: 'Digital dollars in crypto. Growth suggests more money ready to buy.' },
  { id: 'ssr', group: G, label: 'Stablecoin supply ratio', build: supplyRatio, controls: [LOG], tip: 'Low means stablecoins are large relative to Bitcoin.' },
];

export function renderSentiment(host) {
  return renderViews(host, { title: G, views: SENTIMENT_VIEWS, groups: [G], overview: 'Overview: Fear & Greed' });
}
