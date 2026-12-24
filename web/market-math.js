// market-math.js — formulas for market.js. No DOM.

// combine applies f to two series on the dates both have.
export function combine(a, b, f) {
  const m = new Map(b.dates.map((d, i) => [d, b.values[i]]));
  const out = { dates: [], values: [] };
  a.dates.forEach((d, i) => {
    if (!m.has(d)) return;
    out.dates.push(d);
    out.values.push(f(a.values[i], m.get(d)));
  });
  return out;
}

// priceAtCap: the price a coin would have at a market cap, keeping today's supply (market cap / price).
export const priceAtCap = (cap, price, newCap) => newCap / (cap / price);
