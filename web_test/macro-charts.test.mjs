import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './loader.mjs';

const { CHARTS: macroCharts, offered } = await import('../web/macro-charts.js');
const { CRYPTO_CHARTS } = await import('../web/crypto-charts.js');
const { INTL_CHARTS } = await import('../web/intl-charts.js');
const CHARTS = [...macroCharts, ...CRYPTO_CHARTS, ...INTL_CHARTS];
const { MACRO_PAGES, CRYPTO_PAGES } = await import('../web/macro-pages.js');
const { TILES } = await import('../web/macro-states-math.js');
const STATES = Object.keys(TILES);
const { applyTransform } = await import('../web/chartmath.js');
const E = JSON.parse(readFileSync(new URL('./expected/transforms.json', import.meta.url)));
const seed = (f) => { const j = JSON.parse(readFileSync(new URL(`../internal/cryptoindicators/definitions/${f}`, import.meta.url))); return j.series || j; };
const macro = seed('macro_seed.json');
const crypto = seed('crypto_seed.json');
const all = new Set([...seed('series_seed.json'), ...macro, ...crypto].map((s) => s.id));

test('every chart is complete and names only defined series', () => {
  const ids = new Set();
  for (const c of CHARTS) {
    assert.ok([...MACRO_PAGES, ...CRYPTO_PAGES].find((p) => p.id === c.page && p.more), `${c.id}: page ${c.page}`);
    for (const k of ['group', 'id', 'title', 'tip']) assert.ok(c[k], `${c.id}: ${k}`);
    assert.ok(!ids.has(c.id), `duplicate chart ${c.id}`);
    ids.add(c.id);
    assert.ok(c.custom || (c.series || []).length, c.id);
    for (const s of c.series || []) for (const i of [s.id || s, s.minus].filter(Boolean)) assert.ok(all.has(i), `${c.id}: ${i} is not defined`);
  }
});

test('every display series is used by a chart or by another series, and has a later schedule', () => {
  const used = new Set(CHARTS.flatMap((c) => (c.series || []).flatMap((s) => [s.id || s, s.minus])));
  for (const st of STATES) for (const k of ['ur', 'iclaims', 'cclaims', 'pop']) used.add(`st_${st.toLowerCase()}_${k}`);
  for (const s of [...macro, ...crypto]) for (const i of (s.derive || {}).inputs || []) used.add(i);
  for (const s of [...macro, ...crypto]) {
    assert.ok(used.has(s.id), `${s.id} is fetched but never shown`);
    assert.ok((crypto.includes(s) ? ['crypto'] : ['national', 'states', 'weekly']).includes(s.schedule), s.id);
    assert.ok(s.unit, `${s.id}: unit`);
  }
});

const near = (got, want) => {
  assert.deepEqual(got.dates, want.map((r) => r[0]));
  got.values.forEach((v, i) => assert.ok(Math.abs(v - want[i][1]) < 1e-9, got.dates[i]));
};
test('year on year and trailing sums match a separate calculation, and never use later data', () => {
  near(applyTransform(E.daily, 'yoy'), E.yoyDaily);
  near(applyTransform(E.month, 'yoy'), E.yoyMonth);
  near(applyTransform(E.month, 'sum:12'), E.sum);
  const n = 800;
  const part = applyTransform({ dates: E.daily.dates.slice(0, n), values: E.daily.values.slice(0, n) }, 'yoy');
  assert.deepEqual(part.values, applyTransform(E.daily, 'yoy').values.slice(0, part.values.length));
});

test('hidden charts are not offered; every other chart is', () => {
  const shown = new Set([...MACRO_PAGES, ...CRYPTO_PAGES].flatMap((p) => offered(CHARTS, p.id).map((c) => c.id)));
  assert.deepEqual(CHARTS.filter((c) => !shown.has(c.id)).map((c) => c.id), ['eia-crude-stocks', 'eia-crude-imports', 'eia-refinery', 'eia-gasoline-stocks', 'eia-gasoline-output', 'eia-distillate-stocks', 'eia-distillate-output', 'rigs', 'rigs-regions']);
});

test('a page that opens on a chart names one of its own', () => {
  for (const p of [...MACRO_PAGES, ...CRYPTO_PAGES]) if (typeof p.more === 'string') assert.ok(CHARTS.some((c) => c.page === p.id && c.id === p.more), p.id);
});

test('month on month uses the month before only', () => {
  const h = { dates: ['2026-01-01', '2026-02-01', '2026-04-01', '2026-05-01'], values: [100, 110, 120, 90] };
  const m = applyTransform(h, 'mom');
  assert.deepEqual(m.dates, ['2026-02-01', '2026-05-01']);
  assert.ok(Math.abs(m.values[0] - 10) < 1e-9 && Math.abs(m.values[1] + 25) < 1e-9);
});

test('base100 sets the first value to 100', () => {
  assert.deepEqual(applyTransform({ dates: ['1', '2'], values: [4, 5] }, 'base100').values, [100, 125]);
});

test('the change on the period before, with none after a gap', () => {
  assert.deepEqual(applyTransform({ dates: ['2026-01-01', '2026-02-01', '2026-04-15', '2026-05-15'], values: [10, 7, 9, 9.5], unit: 'x' }, 'chg'), { dates: ['2026-02-01', '2026-05-15'], values: [-3, 0.5], unit: 'x' });
});
