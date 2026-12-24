// valuation-math.js — S&P 500 valuation formulas on Shiller's monthly data (ITC Wave 1, W1-03). No DOM.
// Monthly columns are { dates, values }; a ratio exists only for months where every input does.

// joinMonths applies f to the values of each month present in every column.
export function joinMonths(cols, f) {
  const maps = cols.slice(1).map((c) => new Map(c.dates.map((d, i) => [d, c.values[i]])));
  const out = { dates: [], values: [] };
  cols[0].dates.forEach((d, i) => {
    if (maps.some((m) => !m.has(d))) return;
    out.dates.push(d);
    out.values.push(f(cols[0].values[i], ...maps.map((m) => m.get(d))));
  });
  return out;
}

// monthlyMean averages a daily series by calendar month, dated the 1st like Shiller's months.
export function monthlyMean(h) {
  const out = { dates: [], values: [] };
  let n = 0;
  h.dates.forEach((d, i) => {
    const m = `${d.slice(0, 7)}-01`;
    const k = out.dates.length - 1;
    if (k >= 0 && out.dates[k] === m) {
      n++;
      out.values[k] += (h.values[i] - out.values[k]) / n;
    } else {
      out.dates.push(m);
      out.values.push(h.values[i]);
      n = 1;
    }
  });
  return out;
}

// dropMonth removes one month (the provisional one).
export function dropMonth(c, month) {
  const k = c.dates.indexOf(month);
  return k < 0 ? c : { dates: c.dates.filter((_, i) => i !== k), values: c.values.filter((_, i) => i !== k) };
}

// real puts a column into the money of the base month's CPI.
export function real(c, cpi, base) {
  return joinMonths([c, cpi], (v, p) => (v * base) / p);
}

// totalReturn reinvests a twelfth of the annualised dividend each month: TR(t) = TR(t-1) x (P(t) + D(t)/12) / P(t-1).
export function totalReturn(price, dividend) {
  const pd = joinMonths([price, dividend], (p, d) => [p, d]);
  const out = { dates: pd.dates, values: [] };
  pd.values.forEach(([p, d], i) => out.values.push(i ? (out.values[i - 1] * (p + d / 12)) / pd.values[i - 1][0] : p));
  return out;
}
