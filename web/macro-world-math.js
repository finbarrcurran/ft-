// macro-world-math.js — sorting and shading of the world table (ITC W6-03).

/** Columns: shade is the end shown in red, '' for no shading; year writes the period under each figure, for a column whose
 * countries are at different years. */
export const COLUMNS = [
  { key: 'gdp', label: 'GDP (USD)', unit: 'USD', shade: '' },
  { key: 'gdp_pc', label: 'GDP per head (USD)', unit: 'USD', shade: '' },
  { key: 'growth', label: 'Growth', unit: '%', shade: 'low' },
  { key: 'cpi', label: 'Inflation', unit: '%', shade: 'high' },
  { key: 'unemployment', label: 'Unemployment', unit: '%', shade: 'high', year: true },
  { key: 'policy', label: 'Policy rate', unit: '%', shade: 'high' },
  { key: 'debt', label: 'Government debt / GDP', unit: '%', shade: 'high' },
];

/** figureWhen(figure, period) says when a figure is for and whether it is an estimate. */
export const figureWhen = (f, period) => (f.modelled ? `${period}, modelled` : period);

/** sortRows sorts by a column, countries without a figure always last; 'name' sorts by name. */
export function sortRows(rows, key, desc) {
  const v = (r) => (key === 'name' ? r.name : r.figures[key] && r.figures[key].value);
  return [...rows].sort((a, b) => {
    const x = v(a);
    const y = v(b);
    if (x === undefined || y === undefined) return (x === undefined) - (y === undefined) || a.name.localeCompare(b.name);
    const c = key === 'name' ? a.name.localeCompare(b.name) : x - y;
    return desc ? -c : c;
  });
}

/** shades(rows, column) maps country code to 0..1, its place among the countries shown: 1 is the end to look at (the lowest
 * growth, the highest of the others). By rank, so one country with 200% inflation does not wash out the rest. */
export function shades(rows, col) {
  const out = new Map();
  if (!col.shade) return out;
  const have = sortRows(rows.filter((r) => r.figures[col.key]), col.key, col.shade === 'low');
  have.forEach((r, i) => out.set(r.code, have.length > 1 ? i / (have.length - 1) : 0.5));
  return out;
}
