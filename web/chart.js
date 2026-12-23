// chart.js — the one shared chart for the macro and indicator views (ITC Phase 1C).
//
// Built on uPlot (web/vendor, vendored, no CDN). One call draws a card with a title, the label "shadow: not in the
// composite" (always: these series never feed the composite), range buttons, a hover readout and the chart itself:
//   - several series, left or right axis, optional log scale (falls back to linear, with a note, if any value <= 0)
//   - horizontal bands (e.g. overbought / oversold zones) with a label
//   - recession shading from the NBER series fred_usrec
//   - a hollow marker on a provisional last point
//   - 4,000+ daily points are fine (uPlot draws columns directly; nothing is downsampled or re-fetched on hover)
// Pure helpers live in chartmath.js so they can be tested without a browser.

import uPlot from '/vendor/uplot.esm.js';
import { alignNumeric, alignSeries, canLog, clipBands, fmtNum, logTicks, rangeStart, recessionSpans, toTs } from '/chartmath.js';

export const SHADOW_LABEL = 'shadow: not in the composite';
export const PERSONAL_LABEL = 'Personal use only, not investment advice.';
const PALETTE = ['#4a9eff', '#ffb840', '#10c87c', '#f55070', '#b48cff', '#40d0e0'];

const cache = new Map(); // id -> Promise<history>; one fetch per series per page load

// fetchHistory loads /api/series/{id}/history (cookie auth). Failures are not cached.
export function fetchHistory(id) {
  if (!cache.has(id)) {
    const p = fetch(`/api/series/${encodeURIComponent(id)}/history`, { credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) throw new Error(`${id}: HTTP ${r.status}`);
        return r.json();
      })
      .catch((e) => {
        cache.delete(id);
        throw e;
      });
    cache.set(id, p);
  }
  return cache.get(id);
}

function themeColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v ? `rgb(${v.replace(/\s+/g, ' ')})` : fallback;
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * makeChart(container, cfg) -> { update(cfg), destroy() }
 * cfg: {
 *   title: string,
 *   series: [{ label, dates:[YYYY-MM-DD], values:[number], color?, axis?: 'left'|'right', unit?, provisionalLast?, width?,
 *              x?:[number] (with xLabel: a number axis instead of dates), dash?:[on,off], bars?:true,
 *              gaps?:true (a missing date breaks the line), pointColors?:[css] (one dot per value instead of a line) }],
 *   xLabel: string,                     // turns on the number axis, e.g. 'day'; series then give x, not dates
 *   lines: [{ y, label?, color? }],     // horizontal lines on the left axis
 *   markers: [{ date, label?, color?, up? }],  // triangles on the first series
 *   log: boolean,                       // ask for a log y axis (left axis)
 *   bands: [{ from, to, color?, label? }],   // horizontal bands on the left axis
 *   recessions: { dates, values } | null,    // fred_usrec history
 *   note: string,                       // small line under the chart (e.g. "history from Dec 2023")
 *   ranges: ['1y','5y','10y','max'], range: '10y' (initial),
 *   height: 260
 * }
 */
export function makeChart(container, cfg) {
  let plot = null;
  let ro = null;
  let cur = null;
  let spans = [];
  let bands = [];
  let readoutSeries = [];
  let logNote = '';
  let idle = null;

  container.textContent = '';
  const card = el('div', 'chart-card');
  const head = el('div', 'chart-head');
  const title = el('div', 'chart-title');
  const badge = el('span', 'chart-shadow', SHADOW_LABEL);
  const ranges = el('div', 'chart-ranges');
  head.append(title, badge, ranges);
  const readout = el('div', 'chart-readout', ' ');
  const host = el('div', 'chart-host');
  const note = el('div', 'chart-note');
  card.append(head, readout, host, note, el('div', 'chart-personal', PERSONAL_LABEL));
  container.append(card);

  function build(c) {
    cur = c;
    title.textContent = c.title || '';
    const numeric = !!c.xLabel;
    const series = c.series.filter((s) => (numeric ? s.x && s.x.length : s.dates && s.dates.length));
    readoutSeries = series;
    note.textContent = c.note || '';
    if (!series.length) {
      host.textContent = '';
      host.append(el('div', 'chart-empty', c.empty || 'No data yet'));
      ranges.textContent = '';
      readout.textContent = ' ';
      if (plot) plot.destroy();
      plot = null;
      return;
    }
    const { x, ys } = numeric ? alignNumeric(series) : alignSeries(series);
    const wantLog = !!c.log;
    const useLog = wantLog && canLog(ys);
    logNote = wantLog && !useLog ? 'Log scale needs every value above zero; shown linear.' : '';
    if (logNote) note.textContent = [c.note, logNote].filter(Boolean).join(' · ');
    spans = !numeric && c.recessions && c.recessions.dates ? recessionSpans(c.recessions.dates, c.recessions.values) : [];
    bands = clipBands(c.bands);

    const text = themeColor('--color-text-muted', '#8e98aa');
    const grid = themeColor('--color-border', '#262e3c');
    const hasRight = series.some((s) => s.axis === 'right');
    const uSeries = [{}];
    series.forEach((s, i) => {
      uSeries.push({
        label: s.label,
        stroke: s.pointColors ? 'transparent' : s.color || PALETTE[i % PALETTE.length],
        width: s.width || 1.5,
        scale: s.axis === 'right' ? 'y2' : 'y',
        spanGaps: !s.gaps,
        ...(s.dash ? { dash: s.dash } : {}),
        ...(s.bars ? { paths: uPlot.paths.bars({ size: [0.7, 40] }), fill: s.color || PALETTE[i % PALETTE.length], spanGaps: false } : {}),
        points: { show: false },
      });
    });
    const axes = [
      { stroke: text, grid: { stroke: grid, width: 1 }, ticks: { stroke: grid }, ...(numeric ? { values: (u, vals) => vals.map((v) => (c.xFormat ? c.xFormat(v) : String(v))) } : {}) },
      {
        scale: 'y',
        stroke: text,
        grid: { stroke: grid, width: 1 },
        ticks: { stroke: grid },
        size: 64,
        ...(useLog ? { splits: (u, ax, lo, hi) => logTicks(lo, hi), filter: (u, splits) => splits } : {}),
        values: (u, vals) => vals.map((v) => fmtNum(v, series[0].unit)),
      },
    ];
    const pad = numeric && series.some((s) => s.bars) ? { range: (u, lo, hi) => [lo - 0.6, hi + 0.6] } : {}; // room for the outer bars
    const scales = { x: { time: !numeric, ...pad }, y: { distr: useLog ? 3 : 1, log: 10, auto: true, ...(useLog ? { range: (u, lo, hi) => [lo * 0.92, hi * 1.08] } : {}) } };
    if (hasRight) {
      const rs = series.find((s) => s.axis === 'right');
      axes.push({ scale: 'y2', side: 1, stroke: text, grid: { show: false }, ticks: { stroke: grid }, size: 64, values: (u, vals) => vals.map((v) => fmtNum(v, rs.unit)) });
      scales.y2 = { auto: true };
    }

    const opts = {
      width: Math.max(320, host.clientWidth || 640),
      height: c.height || 260,
      scales,
      axes,
      series: uSeries,
      legend: { show: false },
      cursor: { drag: { x: true, y: false, setScale: true }, points: { size: 6 } },
      hooks: {
        drawClear: [
          (u) => {
            const { ctx } = u;
            const { left, top, width, height } = u.bbox;
            ctx.save();
            ctx.beginPath();
            ctx.rect(left, top, width, height);
            ctx.clip();
            ctx.fillStyle = 'rgba(150,150,160,0.16)';
            for (const [a, b] of spans) {
              const x0 = u.valToPos(a, 'x', true);
              const x1 = u.valToPos(b, 'x', true);
              ctx.fillRect(x0, top, Math.max(1, x1 - x0), height);
            }
            ctx.font = `${Math.round(10 * devicePixelRatio)}px sans-serif`;
            for (const bd of bands) {
              const y0 = u.valToPos(bd.to, 'y', true);
              const y1 = u.valToPos(bd.from, 'y', true);
              ctx.fillStyle = bd.color || 'rgba(255,184,0,0.12)';
              ctx.fillRect(left, y0, width, y1 - y0);
              if (bd.label) {
                ctx.fillStyle = text;
                ctx.fillText(bd.label, left + 6, y0 + 12 * devicePixelRatio);
              }
            }
            ctx.restore();
          },
        ],
        draw: [
          (u) => {
            const { ctx } = u;
            const { left, top, width, height } = u.bbox;
            ctx.save();
            ctx.beginPath();
            ctx.rect(left, top, width, height);
            ctx.clip();
            for (const ln of c.lines || []) {
              const y = Math.round(u.valToPos(ln.y, 'y', true));
              if (!(y >= top && y <= top + height)) continue;
              ctx.strokeStyle = ln.color || text;
              ctx.lineWidth = devicePixelRatio;
              ctx.setLineDash([5 * devicePixelRatio, 4 * devicePixelRatio]);
              ctx.beginPath();
              ctx.moveTo(left, y);
              ctx.lineTo(left + width, y);
              ctx.stroke();
              if (ln.label) {
                ctx.font = `${Math.round(10 * devicePixelRatio)}px sans-serif`;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'alphabetic';
                ctx.fillStyle = ln.color || text;
                ctx.fillText(ln.label, left + 6, y - 4 * devicePixelRatio);
              }
            }
            ctx.setLineDash([]);
            series.forEach((s, i) => {
              if (!s.pointColors) return;
              const sc = s.axis === 'right' ? 'y2' : 'y';
              const r = (x.length < 200 ? 3 : 1.6) * devicePixelRatio;
              const col = new Map((numeric ? s.x : s.dates.map(toTs)).map((t, k) => [t, s.pointColors[k]]));
              for (let k = 0; k < x.length; k++) {
                if (ys[i][k] === null || !col.get(x[k])) continue;
                ctx.fillStyle = col.get(x[k]);
                ctx.fillRect(u.valToPos(x[k], 'x', true) - r, u.valToPos(ys[i][k], sc, true) - r, 2 * r, 2 * r);
              }
            });
            for (const m of c.markers || []) {
              const k = x.indexOf(toTs(m.date));
              if (k < 0 || ys[0][k] === null) continue;
              const px = u.valToPos(x[k], 'x', true);
              const py = u.valToPos(ys[0][k], 'y', true);
              const d = (m.up ? 1 : -1) * 6 * devicePixelRatio;
              ctx.fillStyle = m.color || text;
              ctx.beginPath();
              ctx.moveTo(px, py + d * 0.6);
              ctx.lineTo(px - 5 * devicePixelRatio, py + d * 2.2);
              ctx.lineTo(px + 5 * devicePixelRatio, py + d * 2.2);
              ctx.fill();
            }
            ctx.restore();
            // hollow ring on a provisional last point
            series.forEach((s, i) => {
              if (!s.provisionalLast) return;
              const col = ys[i];
              let k = col.length - 1;
              while (k >= 0 && col[k] === null) k--;
              if (k < 0) return;
              const px = u.valToPos(x[k], 'x', true);
              const py = u.valToPos(col[k], s.axis === 'right' ? 'y2' : 'y', true);
              ctx.save();
              ctx.beginPath();
              ctx.arc(px, py, 4 * devicePixelRatio, 0, 2 * Math.PI);
              ctx.fillStyle = 'rgba(10,13,18,0.9)';
              ctx.fill();
              ctx.lineWidth = 1.5 * devicePixelRatio;
              ctx.strokeStyle = s.color || PALETTE[i % PALETTE.length];
              ctx.stroke();
              ctx.restore();
            });
          },
        ],
        setCursor: [
          (u) => {
            const i = u.cursor.idx;
            if (i === null || i === undefined) {
              if (idle) idle();
              return;
            }
            const d = numeric ? `${c.xLabel} ${c.xFormat ? c.xFormat(u.data[0][i]) : u.data[0][i]}` : new Date(u.data[0][i] * 1000).toISOString().slice(0, 10);
            readout.textContent = '';
            readout.append(el('span', 'chart-readout-date', d));
            readoutSeries.forEach((s, k) => {
              const v = u.data[k + 1][i];
              const chip = el('span', 'chart-readout-item');
              const sw = el('i', 'chart-swatch');
              sw.style.background = s.color || PALETTE[k % PALETTE.length];
              chip.append(sw, document.createTextNode(`${s.label} ${fmtNum(v, s.unit)}`));
              readout.append(chip);
            });
          },
        ],
      },
    };

    // With no cursor on the chart the readout is its legend.
    idle = () => {
      readout.textContent = '';
      series.forEach((s, k) => {
        const chip = el('span', 'chart-readout-item');
        const sw = el('i', 'chart-swatch');
        sw.style.background = s.color || PALETTE[k % PALETTE.length];
        chip.append(sw, document.createTextNode(s.label));
        readout.append(chip);
      });
    };
    idle();
    if (plot) plot.destroy();
    host.textContent = '';
    plot = new uPlot(opts, [x, ...ys], host);
    // initial range
    if (numeric) {
      ranges.textContent = '';
    } else {
      applyRange(c.range || '10y', x);
      renderRanges(c, x);
    }
  }

  function applyRange(key, x) {
    if (!plot) return;
    const xs = x || plot.data[0];
    const last = xs[xs.length - 1];
    const start = rangeStart(key, last);
    const min = start === null ? xs[0] : Math.max(xs[0], start);
    plot.setScale('x', { min, max: last });
  }

  function renderRanges(c, x) {
    ranges.textContent = '';
    const keys = [...(c.ranges || ['1y', '5y', '10y', 'max'])];
    const init = c.range || '10y';
    if (!keys.includes(init)) keys.splice(keys.length - 1, 0, init); // keep 'max' last
    for (const key of keys) {
      const b = el('button', 'chart-range', key === 'max' ? 'All' : key.toUpperCase());
      b.type = 'button';
      b.addEventListener('click', () => {
        for (const o of ranges.children) o.classList.remove('active');
        b.classList.add('active');
        applyRange(key, x);
      });
      if (key === (c.range || '10y')) b.classList.add('active');
      ranges.append(b);
    }
  }

  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => {
      if (plot && host.clientWidth > 0) plot.setSize({ width: host.clientWidth, height: (cur && cur.height) || 260 });
    });
    ro.observe(host);
  }
  build(cfg);

  return {
    update(c) {
      build(c);
    },
    destroy() {
      if (ro) ro.disconnect();
      if (plot) plot.destroy();
      plot = null;
      container.textContent = '';
    },
    // for tests and the sub-tab host
    get plot() {
      return plot;
    },
  };
}

// seriesFor builds a chart series entry from a /api/series/{id}/history response.
export function seriesFor(h, extra = {}) {
  return { label: h.name || h.id, dates: h.dates, values: h.values, unit: h.unit, provisionalLast: !!h.provisionalLast, ...extra };
}

export { toTs };
