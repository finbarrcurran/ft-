// node --test web_test/   (pure helpers of web/chartmath.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { alignSeries, canLog, clipBands, fmtNum, rangeStart, recessionSpans, toTs } from '../web/chartmath.js';

test('toTs is UTC midnight', () => {
  assert.equal(toTs('1970-01-02'), 86400);
  assert.equal(toTs('2026-12-07'), Date.UTC(2026, 11, 7) / 1000);
});

test('recessionSpans: monthly 0/1 flag covers whole months, open span runs past the last point', () => {
  const dates = ['2019-12-01', '2020-01-01', '2020-02-01', '2020-03-01', '2020-04-01', '2020-05-01'];
  const spans = recessionSpans(dates, [0, 0, 1, 1, 0, 0]);
  assert.deepEqual(spans, [[toTs('2020-02-01'), toTs('2020-04-01')]]);
  const open = recessionSpans(['2026-09-01', '2026-10-01'], [0, 1]);
  assert.equal(open.length, 1);
  assert.equal(open[0][0], toTs('2026-10-01'));
  assert.equal(open[0][1], toTs('2026-10-01') + 31 * 86400);
  assert.deepEqual(recessionSpans([], []), []);
});

test('alignSeries: shared dates are a copy; different dates give a union with nulls', () => {
  const d = ['2026-01-01', '2026-01-02'];
  const same = alignSeries([{ dates: d, values: [1, 2] }, { dates: d.slice(), values: [3, 4] }]);
  assert.deepEqual(same.ys, [[1, 2], [3, 4]]);
  const mixed = alignSeries([
    { dates: ['2026-01-01', '2026-01-03'], values: [1, 3] },
    { dates: ['2026-01-02', '2026-01-03'], values: [20, 30] },
  ]);
  assert.deepEqual(mixed.x, ['2026-01-01', '2026-01-02', '2026-01-03'].map(toTs));
  assert.deepEqual(mixed.ys, [[1, null, 3], [null, 20, 30]]);
});

test('alignSeries handles 6,000 daily points quickly', () => {
  const n = 6000, dates = [], vals = [];
  const t0 = Date.UTC(2010, 0, 1);
  for (let i = 0; i < n; i++) { dates.push(new Date(t0 + i * 86400000).toISOString().slice(0, 10)); vals.push(100 + i); }
  const t = Date.now();
  const r = alignSeries([{ dates, values: vals }, { dates: dates.filter((_, i) => i % 2 === 0), values: vals.filter((_, i) => i % 2 === 0) }]);
  assert.equal(r.x.length, n);
  assert.equal(r.ys[1].filter((v) => v === null).length, n / 2);
  assert.ok(Date.now() - t < 500);
});

test('rangeStart counts back from the last point; max is null', () => {
  const last = toTs('2026-12-07');
  assert.equal(rangeStart('1y', last), toTs('2025-12-07'));
  assert.equal(rangeStart('10y', last), toTs('2016-12-07'));
  assert.equal(rangeStart('max', last), null);
});

test('canLog rejects zero and negative values but ignores nulls', () => {
  assert.equal(canLog([[1, null, 3]]), true);
  assert.equal(canLog([[1, 0]]), false);
  assert.equal(canLog([[-1, 2]]), false);
});

test('fmtNum', () => {
  assert.equal(fmtNum(null), '–');
  assert.equal(fmtNum(1.23456), '1.23');
  assert.equal(fmtNum(5774197, ''), '5.77M');
  assert.equal(fmtNum(6.2e11), '620.00B');
  assert.equal(fmtNum(4.35, '%'), '4.35%');
  assert.equal(fmtNum(0.0123), '0.0123');
});

test('clipBands drops unusable bands and orders the edges', () => {
  const out = clipBands([{ from: 5, to: 1 }, { from: NaN, to: 2 }, { from: 1, to: 2, label: 'x' }, null].filter(Boolean));
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].from, out[0].to], [1, 5]);
  assert.deepEqual(clipBands(undefined), []);
});

import { drawdownPct, movingAverage, roiPct, pctText } from '../web/chartmath.js';

test('drawdownPct is measured from the running high and never looks ahead', () => {
  assert.deepEqual(drawdownPct([100, 120, 90, 120, 60]).map((v) => Math.round(v * 100) / 100), [0, 0, -25, 0, -50]);
  const full = drawdownPct([100, 120, 90, 150, 60]);
  const part = drawdownPct([100, 120, 90]);
  assert.deepEqual(full.slice(0, 3), part);
});

test('movingAverage is trailing and null until n values exist', () => {
  assert.deepEqual(movingAverage([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
});

test('roiPct starts at the first point on or after the start', () => {
  const d = ['2026-01-01', '2026-02-01', '2026-03-01'];
  assert.deepEqual(roiPct(d, [100, 110, 121], toTs('2026-02-01')).map((v) => (v === null ? v : Math.round(v * 1e6) / 1e6)), [null, 0, 10]);
});

test('pctText never prints a signed zero', () => {
  assert.equal(pctText(-0.0038, true), '<0.1%');
  assert.equal(pctText(0.04), '<0.1%');
  assert.equal(pctText(0, true), '0.0%');
  assert.equal(pctText(0.06, true), '+0.1%');
  assert.equal(pctText(-1.87), '-1.9%');
});

import { logTicks } from '../web/chartmath.js';

test('logTicks gives round values inside the range', () => {
  assert.deepEqual(logTicks(0.05, 120000), [0.1, 1, 10, 100, 1000, 10000, 100000]);
  assert.deepEqual(logTicks(14000, 130000), [20000, 50000, 100000]);
  assert.deepEqual(logTicks(3100, 7900), [4000, 5000, 6000]);
});
