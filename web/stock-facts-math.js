// stock-facts-math.js — the chart list and the figures behind stock-facts.js. No page, no fetching: tested in node.

const FILED = 'Each figure is placed on the day it was first filed; later restatements are not used.';
const FOUR = 'Sum of the last four quarters; blank if one is missing.';
export const BN = 1e9;
const f = (key, label, by = 1) => ({ key, label, by });
const w = (key, label, by = 1) => ({ key, label, by, weekly: true });

export const VIEWS = [
  { id: 'latest', label: 'Latest figures (table)' },
  { id: 'pe', label: 'Price to earnings (P/E)', unit: 'times', lines: [w('pe', 'P/E')], note: `Price against earnings per share, diluted. ${FOUR} Blank while the company makes a loss.` },
  { id: 'pb', label: 'Price to book (P/B)', unit: 'times', lines: [w('pb', 'P/B')], note: 'Market value against shareholders’ equity in the latest report. Blank if equity is below zero.' },
  { id: 'ps', label: 'Price to sales (P/S)', unit: 'times', lines: [w('ps', 'P/S')], note: `Market value against revenue. ${FOUR}` },
  { id: 'ey', label: 'Earnings yield', unit: '%', lines: [w('earnings_yield', 'Earnings yield')], zero: true, note: `Earnings per share as a share of the price. ${FOUR}` },
  { id: 'mcap', label: 'Market value', unit: '$bn', lines: [w('market_cap', 'Market value', BN)], shares: true, note: 'Week’s last price times the latest share count.' },
  { id: 'eps', label: 'Earnings per share', unit: '$', lines: [f('eps', 'Last four quarters'), f('eps_q', 'Quarter')], zero: true, note: `Diluted, in today’s share count. The fourth quarter is the year less nine months. ${FILED}` },
  { id: 'dps', label: 'Dividends per share', unit: '$', lines: [f('dividends', 'Last four quarters'), f('dividends_q', 'Quarter')], empty: 'No dividend in its reports.', note: `In today’s share count. ${FILED}` },
  { id: 'rev', label: 'Revenue and net income', unit: '$bn', lines: [f('revenue', 'Revenue', BN), f('net_income', 'Net income', BN)], zero: true, note: `${FOUR} ${FILED}` },
  { id: 'capex', label: 'Capital spending', unit: '$bn', lines: [f('capex', 'Last four quarters', BN), f('capex_q', 'Quarter', BN)], note: `Cash paid for property and equipment. ${FILED}` },
  { id: 'balance', label: 'Assets, liabilities and debt', unit: '$bn', lines: [f('assets', 'Assets', BN), f('liabilities', 'Liabilities', BN), f('debt', 'Debt', BN)], note: `Debt: long-term, the part due within a year and short-term borrowing, where reported. Liabilities: assets less equity if no total is reported. ${FILED}` },
  { id: 'shares', label: 'Shares', unit: 'million', lines: [f('shares', 'Shares', 1e6)], shares: true, note: `In today’s share count. ${FILED}` },
  { id: 'current', label: 'Current and quick ratio', unit: 'times', lines: [f('current_ratio', 'Current ratio'), f('quick_ratio', 'Quick ratio')], line: 1, empty: 'Not reported (common for banks and insurers).', note: `Current: short-term assets against short-term liabilities. Quick: the same without inventory. ${FILED}` },
  { id: 'debtassets', label: 'Debt to assets', unit: '%', lines: [f('debt_to_assets', 'Debt to assets')], note: FILED },
  { id: 'returns', label: 'Return on equity and assets', unit: '%', lines: [f('roe', 'Return on equity'), f('roa', 'Return on assets')], zero: true, note: `Net income against equity and assets in the latest report. ${FOUR} ${FILED}` },
  { id: 'tech', label: 'Big tech capital spending', unit: '$bn', note: `Cash paid for property and equipment. ${FOUR} ${FILED}` },
];

/** lineOf turns one line of a view into a chart series. */
export function lineOf(sheet, l, unit) {
  if (l.weekly) return { label: l.label, dates: sheet.weekly.dates || [], values: (sheet.weekly.values[l.key] || []).map((v) => (v === null ? null : v / l.by)), unit, gaps: true };
  const p = sheet.filed[l.key]?.points || [];
  return { label: l.label, dates: p.map((x) => x.filed), values: p.map((x) => x.value / l.by), unit };
}

const fmt = (v, unit) => {
  const n = v.toLocaleString('en-IE', { maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 });
  return unit === '%' ? `${n}%` : unit === 'times' ? `${n}x` : unit === '$' ? `$${n}` : unit === '$bn' ? `$${n}bn` : `${n} ${unit}`;
};

/** latestRows lists the newest value of every line, with the period it covers and the day it was filed (or the price date). */
export function latestRows(sheet) {
  const rows = [];
  for (const v of VIEWS) {
    for (const l of v.lines || []) {
      const name = v.lines.length > 1 && !['balance', 'rev', 'returns', 'current'].includes(v.id) ? `${v.label}: ${l.label.toLowerCase()}` : l.label;
      if (l.weekly) {
        const all = sheet.weekly.values[l.key] || [];
        const last = all.length - 1;
        const val = last < 0 ? null : all[last];
        rows.push([name, val === null ? null : fmt(val / l.by, v.unit), sheet.lastReport, last < 0 ? null : `price of ${sheet.weekly.dates[last]}`]);
      } else {
        const p = sheet.filed[l.key]?.points || [];
        const x = p[p.length - 1];
        // a line that stopped is not a latest figure
        const old = x && x.filed < sheet.lastFiled && l.key !== 'shares';
        rows.push([name, x && !old ? fmt(x.value / l.by, v.unit) : null, x && !old ? x.end : null, x && !old ? x.filed : null]);
      }
    }
  }
  return rows;
}
