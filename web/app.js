// FT — frontend, phase-8.
//
// On load: call /api/auth/state, branch to setup / login / dashboard.
// Dashboard renders a tab nav (Stocks / Crypto) with real tables.

import { renderMacroHost, renderCryptoHost } from '/macro.js';
import { pctText } from '/chartmath.js';
import { renderStockFacts } from '/stock-facts.js';

const $ = (sel, root = document) => root.querySelector(sel);

// ---------- API client ----------------------------------------------------

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    // non-JSON response
  }
  if (!res.ok) {
    const msg = (data && data.error) || `request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---------- formatters ----------------------------------------------------

const fmtUSD = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const fmtEUR = new Intl.NumberFormat('en-IE', {
  style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const fmtNum0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const fmtNum1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtNum2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtNum4 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 4 });
const fmtNum6 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 });

function dash(v, fmt = fmtNum2) {
  if (v == null || Number.isNaN(v)) return '<span class="dim">—</span>';
  return fmt.format(v);
}
function dashSigned(v, fmt, prefix = '', suffix = '') {
  if (v == null || Number.isNaN(v)) return '<span class="dim">—</span>';
  const cls = v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  return `<span class="${cls}">${prefix}${fmt.format(v)}${suffix}</span>`;
}

// Spec 12 D5g — P&L cell with currency toggle. usdValue is the
// canonical P&L in USD; fxEURUSD is "1 EUR = N USD" from
// /api/summary (Frankfurter snapshot). Format: "203.72 USD" /
// "187.43 EUR" — number + currency code suffix, no symbol prefix
// (matches the spec).
function pnlCurrencyCell(usdValue, currency, fxEURUSD) {
  if (usdValue == null || Number.isNaN(usdValue)) return '<span class="dim">—</span>';
  let v = usdValue;
  let suffix = 'USD';
  if (currency === 'EUR' && fxEURUSD > 0) {
    v = usdValue / fxEURUSD;
    suffix = 'EUR';
  }
  const cls = v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  return `<span class="${cls}">${fmtNum2.format(v)} ${suffix}</span>`;
}
function pct(v, decimals = 1) {
  if (v == null || Number.isNaN(v)) return '<span class="dim">—</span>';
  const f = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals, maximumFractionDigits: decimals,
  });
  const cls = v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  return `<span class="${cls}">${v > 0 ? '+' : ''}${f.format(v)}%</span>`;
}

// distToSlCell — v1.19A. Pct of current price from the (effective) stop
// loss. Amber chip when within 5% of trigger; red chip when within 2%
// or already breached. Negative dist = current price has crossed below
// the stop (alarm state).
function distToSlCell(v) {
  if (v == null || Number.isNaN(v)) return '<span class="dim">—</span>';
  const f = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const formatted = `${v > 0 ? '+' : ''}${f.format(v)}%`;
  // Color/state thresholds: alarm <= 0 (breached or at SL); red 0–2%;
  // amber 2–5%; otherwise plain green.
  let chip = 'gain';
  let title = `Distance to stop-loss: ${formatted}`;
  if (v <= 0) {
    chip = 'sl-alarm';
    title = `Stop-loss BREACHED — current is at or below the SL price (${formatted}). Re-evaluate immediately.`;
  } else if (v < 2) {
    chip = 'sl-red';
    title = `Within 2% of stop-loss (${formatted}) — high risk of trigger.`;
  } else if (v < 5) {
    chip = 'sl-amber';
    title = `Within 5% of stop-loss (${formatted}) — monitor.`;
  }
  return `<span class="dist-sl-chip ${chip}" title="${escapeHTML(title)}">${formatted}</span>`;
}

// distToTpCell — SC-08. Pct of current price up to the take-profit target.
// Positive = still below target (room to run). Green when comfortably below;
// brightens to "near target" within 2%, and flags "reached" at/above the TP.
function distToTpCell(v) {
  if (v == null || Number.isNaN(v)) return '<span class="dim">—</span>';
  const f = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const formatted = `${v > 0 ? '+' : ''}${f.format(v)}%`;
  let chip = 'gain';
  let title = `Distance to take-profit: ${formatted}`;
  if (v <= 0) {
    chip = 'tp-hit';
    title = `Take-profit REACHED — current is at or above the TP price (${formatted}). Consider trimming.`;
  } else if (v < 2) {
    chip = 'tp-near';
    title = `Within 2% of take-profit (${formatted}) — approaching target.`;
  }
  return `<span class="dist-tp-chip ${chip}" title="${escapeHTML(title)}">${formatted}</span>`;
}

// SC-08 — per-row stop-method toggle. Two compact buttons (Tech / Vol) that
// PUT /api/holdings/stocks/{id}/sl-method. A manual stop_loss override always
// wins over the method, so when `source === 'manual'` we show a lock hint.
const SL_METHOD_HELP = {
  technical: 'Technical — stop below structural support, buffered by volatility; for shorter-term entries.',
  vol_envelope: 'Vol-envelope — stop a full annual-volatility band below entry; catastrophe-only, for long-term conviction.',
};
function slMethodToggle(r, m) {
  const method = (r.slMethod === 'technical' || r.slMethod === 'vol_envelope') ? r.slMethod : 'vol_envelope';
  const manual = m && m.effectiveSlSource === 'manual';
  const lock = manual ? '<span class="slm-lock" title="Manual stop-loss set — overrides the method until cleared">🔒</span>' : '';
  return `<span class="sl-method-toggle" data-row-id="${r.id}">
      <button class="slm-btn ${method === 'technical' ? 'active' : ''}" data-method="technical" title="${escapeHTML(SL_METHOD_HELP.technical)}">T</button>
      <button class="slm-btn ${method === 'vol_envelope' ? 'active' : ''}" data-method="vol_envelope" title="${escapeHTML(SL_METHOD_HELP.vol_envelope)}">V</button>
      ${lock}
    </span>`;
}

// SC-35 Phase 3 — per-row position-class lever (Hold | Trade). Hold = conviction
// (vol-envelope catastrophe stop, no fixed TP); Trade = tactical (technical
// support−ATR stop, staged exits at resistance). Flipping it re-defaults the
// stop method server-side; the click handler only prompts when the flip would
// discard a MANUAL stop method (otherwise it's silent — no nag on auto flips).
const POSITION_CLASS_HELP = {
  hold: 'Hold — conviction position. Vol-envelope catastrophe stop, resistances are informational, RSI never triggers a sell while the trend is intact.',
  trade: 'Trade — tactical position. Technical stop (support − 0.5×weekly ATR), staged exits at R1/R2, R-multiple gated.',
};
function positionClassToggle(r) {
  const cls = r.positionClass === 'trade' ? 'trade' : 'hold';
  return `<span class="pos-class-toggle" data-row-id="${r.id}" data-class="${cls}" data-method="${escapeHTML(r.slMethod || 'vol_envelope')}">
      <button class="pc-btn ${cls === 'hold' ? 'active' : ''}" data-class="hold" title="${escapeHTML(POSITION_CLASS_HELP.hold)}">Hold</button>
      <button class="pc-btn ${cls === 'trade' ? 'active' : ''}" data-class="trade" title="${escapeHTML(POSITION_CLASS_HELP.trade)}">Trade</button>
    </span>`;
}

// SC-35 Phase 2.1 — "needs levels" marker. When sl_method='technical' is chosen
// but support_1 / weekly ATR are missing, NO stop computes — surface the gap
// rather than silently dropping to vol-envelope.
function needsLevelsMark(m) {
  if (!m || !m.needsLevels) return '';
  return ' <span class="needs-levels" title="Technical stop selected but support_1 / weekly ATR are missing — no stop is in force. Add a manual stop or wait for the nightly levels pass.">⚠ needs levels</span>';
}

function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

// ===== SC-09 — reusable contextual hover-explainers ======================
//
// A single glossary map (term key → {term, definition, calculation?}) drives a
// shared floating explainer. Drop an `explainerMark(key)` ⓘ next to any header
// label or inside a cell; a document-level delegated handler shows the popover
// on hover/focus. Adding a glossary entry requires NO component change (AC #3),
// and any consumer (SC-06 regime toggles being the first) reuses it for free.
const FT_GLOSSARY = {
  'dist-to-sl': {
    term: 'Dist to SL',
    definition: 'How far the current price sits above your stop. Reflects the active SL method.',
    calculation: '(price − SL) / price.',
  },
  'dist-to-tp': {
    term: 'Dist to TP',
    definition: 'How far the current price sits below your target.',
    calculation: '(TP − price) / price.',
  },
  '12m-vol': {
    term: '12m Vol',
    definition: 'Annualised volatility over the last 12 months. Higher = wider expected swings; feeds the Vol-envelope stop.',
  },
  'proposed-sl': {
    term: 'Proposed SL',
    definition: 'Suggested stop-loss level. A manual stop always overrides the method.',
    calculation: 'Vol-envelope: entry × (1 − 12m vol − safety %). Technical: support − (vol-tier × weekly ATR).',
  },
  'score': {
    term: 'Score',
    definition: 'Locked thesis score. Blank = no thesis yet.',
    calculation: 'Crypto: /12 (BTC) or /18 (alts). Stocks: /16.',
  },
  'vol-tier': {
    term: 'Vol tier',
    definition: 'Volatility bucket that sets the technical-stop ATR multiple.',
    calculation: 'ATR ÷ price bucketed low / medium / high / extreme.',
  },
  // SC-06 — Jordi regime toggles. Copy reflects the live two-tier proximity
  // rule shipped in SC-08 (75% amber, tightening to 85% in Shifting/Defensive).
  'regime-stable': {
    term: 'Stable',
    definition: 'Normal operation. Entry-zone (new-buy) alerts fire. Proximity alerts at 75% of the way to your stop/target.',
  },
  'regime-shifting': {
    term: 'Shifting',
    definition: 'Caution. Proximity alerts tighten to 85% of the way to stop/target. Entry-zone alerts still fire.',
  },
  'regime-defensive': {
    term: 'Defensive',
    definition: 'Risk-off. New-entry (watchlist) alerts are silenced — the dashboard won’t nudge you into new positions. Proximity alerts tighten to 85%. Effective regime = the more defensive of Jordi and Cowen.',
  },

  // SC-20 — Crypto Indicators explainer layer. Each entry = what · how · signal,
  // verbatim from FT_SC20_Indicator_Explainers_2026-06-01.md. Keyed by indicator
  // id (so explainerMark(i.id) Just Works) plus composite/bucket/chart keys.
  'ci-composite': {
    term: 'Composite Score',
    definition: `A single −100 to +100 readout blending all 12 indicators into one "lean in / stand back" number for BTC.`,
    calculation: `Each indicator scores −1 to +1; grouped into four buckets; buckets blended by fixed weight — Universal 35% · Cowen 25% · Pal 20% · Sentiment 20% — then scaled to −100…+100. If a bucket has no live data, its weight is shared out across the others.`,
    signal: `≥ +60 Strong Accumulate · ≥ +20 Accumulate · −20 to +20 Neutral · ≤ −60 Caution → Distribute/Wait. Positive = conditions favour accumulating; negative = patience/trimming. A weather report, not a trade order.`,
  },
  'ci-trend': {
    term: '90-day composite trend',
    definition: `The composite plotted over the last 90 days — direction matters more than any single day's value.`,
    calculation: `Daily snapshots of the composite stitched into a line.`,
    signal: `Rising = conditions improving (tailwind building); falling = deteriorating. A composite crossing up through +20 or down through −20 is the moment to pay attention — the crossing, not the level.`,
  },
  'ci-bucket-cowen': {
    term: 'Cowen bucket (25%)',
    definition: `BTC's own cycle position (long-term MAs, log regression, risk indicator, dominance, ETH/BTC). Answers: where are we in the BTC cycle?`,
    calculation: `Weighted 25% of the composite.`,
    signal: `A bucket far from the others is the story — hover each indicator to see which way it's pulling.`,
  },
  'ci-bucket-pal': {
    term: 'Pal bucket (20%)',
    definition: `Macro liquidity (DXY, US 2Y yield, ISM). Answers: is the macro tide coming in or going out?`,
    calculation: `Weighted 20% of the composite.`,
    signal: `A bucket far from the others is the story — hover each indicator to see which way it's pulling.`,
  },
  'ci-bucket-universal': {
    term: 'Universal bucket (35%)',
    definition: `Hard demand/liquidity flows (ETF flows, stablecoin supply). Answers: is real money actually moving in? Weighted highest because post-2024 ETF flows are the single biggest driver.`,
    calculation: `Weighted 35% — the heaviest bucket.`,
    signal: `e.g. Universal strongly positive while Sentiment is fearful = real money buying while the crowd is scared (classically constructive).`,
  },
  'ci-bucket-sentiment': {
    term: 'Sentiment bucket (20%)',
    definition: `Crowd emotion (Fear & Greed), used contrarian.`,
    calculation: `Weighted 20% of the composite.`,
    signal: `A bucket far from the others is the story — hover each indicator to see which way it's pulling.`,
  },
  'ci-btc-chart': {
    term: 'Cowen cycle-position chart',
    definition: `BTC price on a log scale with Cowen's valuation bands shaded behind it — a "how stretched is BTC right now" picture.`,
    calculation: `Log-scaled price + a 50-bar moving average; band shading marks historically cheap (lower) vs expensive (upper) zones across the cycle.`,
    signal: `Price riding the lower band = historically a generational-discount/accumulation zone. Price pressing the upper band = late-cycle, time to think about scaling out. The dashed MA is the cycle's centre of gravity; watch for price leaving the mid-band toward an edge — that's the actionable transition.`,
  },
  'cowen_price_vs_200wma': {
    term: 'Price vs 200-week MA',
    definition: `BTC's price relative to its 200-week moving average — its long-term centre of gravity.`,
    calculation: `Current price ÷ the 200-week MA. A ratio of 1.0 = sitting exactly on the long-term average.`,
    signal: `< 1.0 = below the long-term average = generational discount / accumulation zone (bullish). > 2.0 = late-cycle caution. Between = uptrend intact. The 200WMA has historically marked cycle bottoms.`,
  },
  'cowen_log_band': {
    term: 'Log regression band position',
    definition: `Where BTC sits inside its ~12-year growth curve (cheap vs expensive historically).`,
    calculation: `BTC's price located within a log-regression channel fit to its full history, expressed as a position in the band (lower third / middle / upper third).`,
    signal: `Lower third = historically cheap = bullish. Upper third = historically expensive = bearish. This is about historical valuation, not next week's move.`,
  },
  'cowen_risk_indicator': {
    term: 'Cowen Risk Indicator',
    definition: `Cowen's composite 0–1 risk score — a single "how much risk is in the market" dial.`,
    calculation: `Computed locally as a proxy from the other Cowen inputs; a manual entry (e.g. from Cowen's Sunday video) overrides the proxy when fresh, falling back to the proxy when the manual reading goes stale.`,
    signal: `< 0.25 = low risk = lean in. > 0.75 = high risk = scale out. Middle = neutral. Think of it as a throttle, not a switch.`,
  },
  'cowen_btc_dominance': {
    term: 'BTC Dominance',
    definition: `BTC's share of total crypto market cap — risk appetite within crypto.`,
    calculation: `BTC market cap ÷ total crypto market cap, as a %.`,
    signal: `Rising dominance = capital concentrating in BTC = defensive within crypto. Falling = money rotating into alts = risk-on within crypto. Scored with level + 4-week trend (≥55% & rising leans one way; <45% & falling the other).`,
  },
  'cowen_eth_btc': {
    term: 'ETH/BTC ratio',
    definition: `Ethereum priced in Bitcoin — the classic risk-on/risk-off gauge inside crypto.`,
    calculation: `ETH price ÷ BTC price (a ratio, not a %), tracked on its 4-week trend.`,
    signal: `Falling / basing = BTC-favoured (good backdrop for BTC-only buys). Rising = late-cycle alt rotation (money moving out the risk curve). A strongly rising ratio scores negative for BTC-accumulation purposes.`,
  },
  'pal_cfnai': {
    term: 'Business cycle (CFNAI)',
    definition: `A broad US activity index — is the economy running hot or cold.`,
    calculation: `The Chicago Fed National Activity Index (a composite of ~85 economic series); 0 ≈ trend growth.`,
    signal: `Above 0 and rising = expansion (risk-supportive); deeply negative = contraction/recession risk. Direction over the 4-week read matters as much as the level.`,
  },
  'pal_dxy': {
    term: 'DXY (Dollar Index)',
    definition: `US dollar strength vs a basket of currencies — the global liquidity tide.`,
    calculation: `Index level + 4-week trend.`,
    signal: `Falling DXY, ideally < 100 = bullish for risk assets (liquidity loosening). Rising > 105 = bearish (strong dollar drains risk globally). A strong, rising dollar is one of the most reliable headwinds for crypto.`,
  },
  'pal_us2y': {
    term: 'US 2-Year Yield',
    definition: `The market's read on the Fed's policy path over the next ~2 years.`,
    calculation: `The 2Y Treasury yield % + 4-week trend.`,
    signal: `Falling 2Y (esp. < 3%) = rate-cut expectations = risk-on supportive. Rising fast (> 5%) = hike fear / hot inflation = bearish. The 2Y moves ahead of the Fed, so it's a leading tell.`,
  },
  'pal_ism': {
    term: 'ISM Manufacturing PMI',
    definition: `The business-cycle pulse — Pal's most underrated single indicator.`,
    calculation: `The ISM Manufacturing PMI level + trend. 50 is the line between expansion and contraction.`,
    signal: `> 50 and rising = expansion = bullish. < 50 and falling = contraction / recession risk = bearish. Below 47 falling is a strong negative. (Sourced via a regional-Fed nowcast + manual override.)`,
  },
  'universal_etf_flow_7d': {
    term: 'Spot BTC ETF Net Flow (7d rolling)',
    definition: `Institutional demand pulse — the single biggest variable since the Jan-2024 ETF launches.`,
    calculation: `Net flows (in/out) of the US spot BTC ETFs, summed on a rolling 7-day basis, in USD millions.`,
    signal: `7-day net > +$1B = strongly bullish (institutions buying). Sustained outflows = bearish. This is "real money," so the Universal bucket weights it heavily.`,
  },
  'universal_stablecoin_supply': {
    term: 'Stablecoin Total Supply (4-wk ROC)',
    definition: `Dry powder waiting inside crypto — capital parked ready to deploy.`,
    calculation: `Total stablecoin supply, rate-of-change over 4 weeks.`,
    signal: `Rising = mint cycle = liquidity arriving (fuel for higher prices). Contracting = redemptions = liquidity leaving. Expanding stablecoin supply often precedes risk-on moves.`,
  },
  'sentiment_fear_greed': {
    term: 'Crypto Fear & Greed',
    definition: `Crowd emotion — used as a contrarian indicator.`,
    calculation: `The composite Fear & Greed index (volatility, momentum, social, dominance, etc.), 0–100.`,
    signal: `< 25 (Extreme Fear) = contrarian BUY signal. > 75 (Extreme Greed) = contrarian CAUTION. When the crowd is most certain, it's usually most wrong — so this one inverts.`,
  },
};

// explainerMark — a small ⓘ trigger for a glossary key. Returns '' for unknown
// keys so callers can drop it in unconditionally (e.g. value-derived keys).
function explainerMark(key, extraClass = '') {
  if (!FT_GLOSSARY[key]) return '';
  return `<span class="ft-explain${extraClass ? ' ' + extraClass : ''}" data-explain="${key}" tabindex="0" role="button" aria-label="What is this?">ⓘ</span>`;
}

let _explainEl = null;
let _explainHideTimer = null;
function ensureExplainEl() {
  if (_explainEl) return _explainEl;
  _explainEl = document.createElement('div');
  _explainEl.className = 'ft-explainer-pop';
  _explainEl.setAttribute('aria-hidden', 'true');
  _explainEl.addEventListener('mouseenter', () => {
    if (_explainHideTimer) { clearTimeout(_explainHideTimer); _explainHideTimer = null; }
  });
  _explainEl.addEventListener('mouseleave', hideExplainerSoon);
  document.body.appendChild(_explainEl);
  return _explainEl;
}
function showExplainer(target) {
  const g = FT_GLOSSARY[target.dataset.explain];
  if (!g) return;
  const el = ensureExplainEl();
  el.innerHTML = `
    <div class="fe-term">${escapeHTML(g.term)}</div>
    <div class="fe-def">${escapeHTML(g.definition)}</div>
    ${g.calculation ? `<div class="fe-calc"><span class="fe-calc-label">How</span> ${escapeHTML(g.calculation)}</div>` : ''}
    ${g.signal ? `<div class="fe-signal"><span class="fe-signal-label">Signal</span> ${escapeHTML(g.signal)}</div>` : ''}
  `;
  el.classList.add('show');
  el.setAttribute('aria-hidden', 'false');
  const r = target.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  let top = r.bottom + 8 + window.scrollY;
  if (r.bottom + 8 + er.height > window.innerHeight) {
    top = r.top - er.height - 8 + window.scrollY; // flip above when no room below
  }
  let left = r.left + window.scrollX;
  const maxLeft = window.scrollX + window.innerWidth - er.width - 8;
  if (left > maxLeft) left = Math.max(window.scrollX + 8, maxLeft);
  if (left < window.scrollX + 8) left = window.scrollX + 8;
  el.style.top = `${top}px`;
  el.style.left = `${left}px`;
}
function hideExplainerSoon() {
  if (_explainHideTimer) clearTimeout(_explainHideTimer);
  _explainHideTimer = setTimeout(() => {
    if (_explainEl) {
      _explainEl.classList.remove('show');
      _explainEl.setAttribute('aria-hidden', 'true');
    }
  }, 120);
}
// Wired once at boot. Event delegation on document means any [data-explain]
// added by any future render Just Works — no per-render re-wiring (AC #3).
function wireGlobalExplainers() {
  const enter = (e) => {
    const t = e.target.closest && e.target.closest('[data-explain]');
    if (!t) return;
    if (_explainHideTimer) { clearTimeout(_explainHideTimer); _explainHideTimer = null; }
    showExplainer(t);
  };
  const leave = (e) => {
    const t = e.target.closest && e.target.closest('[data-explain]');
    if (t) hideExplainerSoon();
  };
  document.addEventListener('mouseover', enter);
  document.addEventListener('mouseout', leave);
  document.addEventListener('focusin', enter);
  document.addEventListener('focusout', leave);
}

// suggestedDelta compares the manual SL/TP price against the suggested % rule
// to surface an ↑ / ↓ icon (Spec 3 D11). Returns {icon, title} for the cell.
//
//   kind 'sl': manual *tighter* (closer to entry) than suggested → ↑ (more conservative)
//   kind 'tp': manual *lower target* than suggested → ↓ (less ambitious)
function suggestedDelta(entryPrice, manualPrice, suggestedPct, kind) {
  if (entryPrice == null || manualPrice == null || suggestedPct == null) {
    return { icon: '', title: '' };
  }
  const manualPct = ((manualPrice - entryPrice) / entryPrice) * 100;
  const diff = manualPct - suggestedPct; // signed
  if (Math.abs(diff) < 0.5) return { icon: '', title: 'Manual ≈ suggested' };
  if (kind === 'sl') {
    // SL is negative; "tighter" means manualPct > suggestedPct (smaller drawdown allowed).
    const tighter = manualPct > suggestedPct;
    const ic = tighter ? '↑' : '↓';
    return {
      icon: ` <span class="suggested-arrow ${tighter ? 'up' : 'down'}">${ic}</span>`,
      title: `Suggested ${suggestedPct.toFixed(1)}% vs your ${manualPct.toFixed(1)}%`,
    };
  }
  // TP is positive; "more ambitious" means manualPct > suggestedPct.
  const higher = manualPct > suggestedPct;
  const ic = higher ? '↑' : '↓';
  return {
    icon: ` <span class="suggested-arrow ${higher ? 'up' : 'down'}">${ic}</span>`,
    title: `Suggested ${suggestedPct.toFixed(1)}% vs your ${manualPct.toFixed(1)}%`,
  };
}

// proposedLevelCell — Spec 12 D5b. Renders SL/TP as "price | ±%" two-row cell.
//   manualPrice: user-entered stop/take levels (preferred when present)
//   suggestedPct: backend-computed % offset from cost basis
//   avgOpenPrice: entry, used when only the suggested pct is available
//   currentPrice: for the right-hand offset percentage (% from current price)
//   kind: 'sl' renders ↓ red, 'tp' renders ↑ green
function proposedLevelCell(manualPrice, suggestedPct, avgOpenPrice, currentPrice, kind) {
  // Resolve absolute price level.
  let price = manualPrice;
  if (price == null && suggestedPct != null && avgOpenPrice != null) {
    // Suggested pct is signed relative to cost basis (negative for SL).
    price = avgOpenPrice * (1 + suggestedPct / 100);
  }
  if (price == null) return '<span class="dim">—</span>';
  // % offset from current price (or fall back to avgOpenPrice).
  const ref = currentPrice != null ? currentPrice : avgOpenPrice;
  let pctStr = '';
  let toneClass = kind === 'sl' ? 'loss' : 'gain';
  let arrow = kind === 'sl' ? '↓' : '↑';
  if (ref != null && ref > 0) {
    const offsetPct = ((price - ref) / ref) * 100;
    pctStr = `${arrow} ${Math.abs(offsetPct).toFixed(1)}%`;
  } else {
    pctStr = '—';
    toneClass = 'dim';
  }
  return `
    <span class="proposed-level">
      <span class="pl-price">$${fmtNum2.format(price)}</span>
      <span class="pl-pct ${toneClass}">${pctStr}</span>
    </span>
  `;
}

// earningsCell + exDivCell — Spec 3 D10.
// Date strings are 'YYYY-MM-DD' from Yahoo calendarEvents.
function daysUntilISO(iso) {
  if (!iso) return null;
  const parts = iso.split('-');
  if (parts.length !== 3) return null;
  const target = Date.UTC(+parts[0], +parts[1] - 1, +parts[2]);
  const today = new Date();
  const todayUTC = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((target - todayUTC) / (1000 * 60 * 60 * 24));
}
// SC-56 — report-date state and provenance. cal = {status, date, isEstimate, source, fetchedAt,
// lastReportedDate, note} from /api/holdings/stocks, /api/watchlist or the /api/theses row fields.
function calendarTip(cal) {
  if (!cal || !cal.status) return '';
  const parts = [cal.status.replace(/_/g, ' ').toLowerCase()];
  if (cal.date) parts.push((cal.isEstimate ? 'estimated ' : 'confirmed ') + cal.date);
  if (cal.lastReportedDate) parts.push('last reported ' + cal.lastReportedDate);
  if (cal.source) parts.push('source ' + cal.source.replace('yahoo_', 'Yahoo ').replace(/_/g, ' '));
  if (cal.fetchedAt) parts.push('fetched ' + new Date(cal.fetchedAt * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
  if (cal.note) parts.push(cal.note);
  return parts.join(' · ');
}

// The text shown for a ticker's report date, the same on every surface. Never shows a past date as "next".
function calendarLabel(cal, nextIso) {
  const next = (cal && cal.date) || nextIso || null;
  const st = cal && cal.status;
  if (st === 'NOT_APPLICABLE') return { cls: 'dim', text: 'n/a' };
  if (st === 'FETCH_ERROR') return { cls: 'loss', text: next ? next + ' ⚠' : '⚠ fetch error' };
  if (st === 'REPORTED' && !next) return { cls: 'dim', text: cal.lastReportedDate ? 'reported ' + cal.lastReportedDate : 'reported' };
  if (st === 'NOT_ANNOUNCED' && !next) return { cls: 'dim', text: 'not announced' };
  if (next) return { cls: cal && cal.isEstimate ? 'dim' : '', text: next + (cal && cal.isEstimate ? ' est' : '') };
  return { cls: 'dim', text: '—' };
}

function earningsCell(iso, cal) {
  const tip = calendarTip(cal);
  const st = cal && cal.status;
  const d = daysUntilISO(iso);
  if (st === 'NOT_APPLICABLE') return `<span class="dim" title="${escapeHTML(tip)}">n/a</span>`;
  if (st === 'FETCH_ERROR' && d == null) return `<span class="loss" title="${escapeHTML(tip)}">⚠</span>`;
  if (d == null) {
    if (st === 'REPORTED') return `<span class="dim" title="${escapeHTML(tip)}">reported</span>`;
    if (st === 'NOT_ANNOUNCED') return `<span class="dim" title="${escapeHTML(tip)}">not announced</span>`;
    return '<span class="dim">—</span>';
  }
  // A date in the past is "reported", never an upcoming one.
  if (d < 0) return `<span class="dim" title="${escapeHTML(tip || iso)}">reported</span>`;
  let cls = 'dim';
  if (d <= 7) cls = 'earn-soon';
  else if (d <= 30) cls = 'earn-mid';
  const est = cal && cal.isEstimate ? '~' : '';
  return `<span class="${cls}" title="${escapeHTML(tip || iso)}">${est}in ${d}d</span>`;
}
// scoreCell — Spec 4 D7. Renders the latest-score badge for a holdings row.
//   never scored → "—"
//   pass + fresh  → "12/16 ✓" green
//   below thresh  → "9/16" amber
//   >90d stale    → "12/16 ⚠ 120d" dashed border
//
// Backlog polish 2026-05-17: when `clickable` is true we wrap the cell as a
// `[data-rescore-kind][data-rescore-id]` button so clicking on the score in
// the Stocks/Crypto tables opens the 8-question modal for that holding.
function scoreCell(score, clickable, kind, id) {
  const hint = clickable ? ' · click to rescore' : '';
  if (!score) {
    if (clickable) {
      return `<span class="score-badge unscored" data-rescore-kind="${escapeHTML(kind)}" data-rescore-id="${id}" title="Click to score${hint}">— score</span>`;
    }
    return '<span class="dim">—</span>';
  }
  const isThesis = score.source === 'thesis';
  const stale = score.staleDays > 90;
  const cls = ['score-badge'];
  cls.push(score.passes ? 'pass' : 'fail');
  if (stale) cls.push('stale');
  if (clickable) cls.push('clickable');
  if (isThesis) cls.push('thesis-source');
  // SC-10 — crypto thesis scores carry a band ("accumulate" → "Accumulate");
  // render it inline ("13/18 — Accumulate") and let the band stand in for the
  // pass tick so crypto rows aren't doubly-decorated.
  const bandMark = score.band ? ` — ${score.band.charAt(0).toUpperCase()}${score.band.slice(1)}` : '';
  const tickMark = (score.passes && !score.band) ? ' ✓' : '';
  const staleMark = stale ? ` ⚠ ${score.staleDays}d` : '';
  // v1.19B — 🔒 prefix when the score came from a locked thesis
  // (theses_index). Tooltip switches to thesis context. Click-through
  // to GitHub when a URL is present.
  const lockIcon = isThesis ? '🔒 ' : '';
  let tooltip;
  if (isThesis) {
    const subType = score.subType ? ` · ${score.subType}` : '';
    tooltip = `Locked thesis (${score.adapter}${subType}) on ${score.lockedDate || score.scoredAt?.slice(0,10) || 'unknown date'}${score.githubUrl ? ' · click to view on GitHub' : ''}${hint}`;
  } else {
    tooltip = `Scored ${score.scoredAt?.slice(0,10) || '—'} · framework: ${escapeHTML(score.frameworkId)}${hint}`;
  }
  const attrs = clickable
    ? `data-rescore-kind="${escapeHTML(kind)}" data-rescore-id="${id}"`
    : '';
  if (isThesis && score.githubUrl) {
    // Wrap in an anchor so the locked-thesis row links straight to the
    // canonical MD file. Stop click bubbling so the rescore handler
    // doesn't fire underneath.
    return `<a href="${escapeHTML(score.githubUrl)}" target="_blank" rel="noopener" class="${cls.join(' ')}" ${attrs} title="${tooltip}" onclick="event.stopPropagation()">${lockIcon}${score.totalScore}/${score.maxScore}${bandMark}${tickMark}${staleMark}</a>`;
  }
  return `<span class="${cls.join(' ')}" ${attrs} title="${tooltip}">${lockIcon}${score.totalScore}/${score.maxScore}${bandMark}${tickMark}${staleMark}</span>`;
}

// marketCell — Spec 5 D3. Per-row market column from {open, onBreak, nextChange, nextChangeKind, name, tzName}.
// Crypto rows pass `null` and get an em-dash since crypto trades 24/7.
function marketCell(m) {
  if (!m) return '<span class="dim">—</span>';
  const dot = m.open ? '🟢' : m.onBreak ? '🟡' : '🔴';
  const status = m.open ? 'Open' : m.onBreak ? 'Break' : 'Closed';
  const verb = m.nextChangeKind === 'close' ? 'closes' :
               m.nextChangeKind === 'break_start' ? 'breaks' :
               m.nextChangeKind === 'break_end' ? 'resumes' : 'opens';
  const when = formatLocalTimeShort(m.nextChange);
  const cls = m.open ? 'market-open' : m.onBreak ? 'market-break' : 'market-closed';
  return `<span class="${cls}" title="${escapeHTML(m.name)} (${escapeHTML(m.tzName || '')})">${dot} ${status} · ${escapeHTML(verb)} ${escapeHTML(when)}</span>`;
}

function exDivCell(iso) {
  const d = daysUntilISO(iso);
  if (d == null) return '<span class="dim">—</span>';
  if (d < 0) return `<span class="dim" title="${escapeHTML(iso)}">past</span>`;
  return `<span title="${escapeHTML(iso)}">${d <= 30 ? `in ${d}d` : iso}</span>`;
}

// ---------- screens -------------------------------------------------------

function setScreen(html) {
  $('#app').innerHTML = html;
}

function renderSetup() {
  setScreen(`
    <div class="auth-screen">
      <div class="auth-card">
        <h1>FT</h1>
        <div class="sub">First-time setup. Create your account.</div>
        <div class="error" id="err"></div>
        <form id="form-setup">
          <div class="field">
            <label for="email">email</label>
            <input id="email" name="email" type="email" autocomplete="email" required />
          </div>
          <div class="field">
            <label for="display">display name (optional)</label>
            <input id="display" name="display" type="text" autocomplete="name" />
          </div>
          <div class="field">
            <label for="password">password (8+ chars)</label>
            <input id="password" name="password" type="password" autocomplete="new-password" required minlength="8" />
          </div>
          <button type="submit" class="btn" id="submit">create account</button>
        </form>
        <div class="foot-note">
          This page only appears once. Subsequent visits show the login form.
        </div>
      </div>
    </div>
  `);
  $('#form-setup').addEventListener('submit', onSetup);
}

function renderLogin() {
  setScreen(`
    <div class="auth-screen">
      <div class="auth-card">
        <h1>FT</h1>
        <div class="sub">Sign in.</div>
        <div class="error" id="err"></div>
        <form id="form-login">
          <div class="field">
            <label for="email">email</label>
            <input id="email" name="email" type="email" autocomplete="email" required />
          </div>
          <div class="field">
            <label for="password">password</label>
            <input id="password" name="password" type="password" autocomplete="current-password" required />
          </div>
          <button type="submit" class="btn" id="submit">sign in</button>
        </form>
      </div>
    </div>
  `);
  $('#form-login').addEventListener('submit', onLogin);
}

// ---------- dashboard -----------------------------------------------------

const state = {
  user: null,
  tab: 'summary',       // 'summary' | 'stocks' | 'crypto' | 'heatmap' | 'news' | 'crypto-news'
  cryptoView: 'list',   // D25 Phase 2: 'list' | 'drafts' | 'create' | 'edit:SYM:VER'
  nexusView: 'technical',   // SC-36 W5 D25 view-swap: 'technical' | 'exhaustion' | 'fundamentals'
  nexusFilter: 'all',       // 'all' | 'nexus' | 'holdings' | 'watchlist'
  nexusThemeFilter: '',     // SC-36.2 — theme-card click filter ('' = all themes); ANDs with the pills
  nexusAsOf: '',            // exhaustion date picker; '' = latest
  nexusDip: false,          // SC-39 Dip pill toggle (off by default)
  nexusData: null,          // cache: { universe, owned:Set, watch:Set }
  nexusSort: { technical: { k: 'trendScore', dir: -1 }, exhaustion: { k: 'exhScore', dir: -1 }, fundamentals: { k: 'fwdPeg', dir: 1 }, entry: { k: '__server', dir: 1 } },
  stocks: null,         // array of stock rows
  crypto: null,         // array of crypto rows
  summary: null,        // cached summary response
  heatmapSector: '',    // '' = all sectors
  demo: false,          // SC-22 — demo/privacy mode active (server-read)
  loading: false,
  error: null,
};

// SC-22 — sync the persistent on-screen "values masked" indicator + a body
// class (lets CSS flag the whole app while demo mode is active). Called
// whenever /api/summary reports the demo flag, and right after toggling.
function updateDemoIndicator(on) {
  state.demo = !!on;
  const el = document.getElementById('demo-indicator');
  if (el) el.hidden = !on;
  document.body.classList.toggle('demo-active', !!on);
}

const SECTORS = [
  'Technology', 'Financials', 'Healthcare', 'Consumer Discretionary',
  'Consumer Staples', 'Communication Services', 'Industrials', 'Energy',
  'Utilities', 'Materials', 'Real Estate',
];

function renderDashboard(user) {
  state.user = user;
  setScreen(`
    <div class="shell">
      <div class="topbar">
        <div class="brand">FT</div>
        <div class="market-pill" id="market-pill" title="Markets — click for all 7" tabindex="0">—</div>
        <div class="markets-dropdown" id="markets-dropdown" aria-hidden="true"></div>
        <div class="regime-pills" id="regime-pills" title="Regime — Jordi / Cowen / Effective"></div>
        <div class="right">
          <span class="demo-indicator" id="demo-indicator" title="Demo / Privacy mode is ON — all financial values are masked" hidden>🔒 Demo Mode — values masked</span>
          <span class="dim" id="refresh-status">—</span>
          <button class="btn-ghost" id="refresh">refresh</button>
          <button class="btn-ghost" id="import">import…</button>
          <button class="btn-ghost" id="export">save master</button>
          <button class="btn-ghost" id="cmd-k-btn" title="Command palette (Cmd/Ctrl+K)">⌘K</button>
          <span>${escapeHTML(user.displayName || user.email)}</span>
          <button class="btn-ghost" id="logout">sign out</button>
        </div>
      </div>
      <div class="tabbar">
        <button class="tab ${state.tab === 'summary' ? 'active' : ''}" data-tab="summary">Summary</button>
        <button class="tab ${state.tab === 'stocks' ? 'active' : ''}" data-tab="stocks">Stocks &amp; ETFs</button>
        <button class="tab ${state.tab === 'crypto' ? 'active' : ''}" data-tab="crypto">Crypto</button>
        <button class="tab ${state.tab === 'crypto-indicators' ? 'active' : ''}" data-tab="crypto-indicators">Crypto Indicators</button>
        <button class="tab ${state.tab === 'crypto-theses' ? 'active' : ''}" data-tab="crypto-theses">Crypto Theses</button>
        <button class="tab ${state.tab === 'signals' ? 'active' : ''}" data-tab="signals">Signals${state.signalsAlarmCount > 0 ? ` <span class="tab-badge loss">🔴 ${state.signalsAlarmCount}</span>` : ''}</button>
        <button class="tab ${state.tab === 'performance' ? 'active' : ''}" data-tab="performance">Performance</button>
        <button class="tab ${state.tab === 'screener' ? 'active' : ''}" data-tab="screener">Screener</button>
        <button class="tab ${state.tab === 'macro-markets' ? 'active' : ''}" data-tab="macro-markets">Macro &amp; Markets</button>
        <button class="tab tab-nexus ${state.tab === 'nexus' ? 'active' : ''}" data-tab="nexus">AI Nexus</button>
        <button class="tab ${state.tab === 'video-digest' ? 'active' : ''}" data-tab="video-digest">Video Digest</button>
        <button class="tab ${state.tab === 'scorecards' ? 'active' : ''}" data-tab="scorecards">Scorecards</button>
        <button class="tab ${state.tab === 'theses' ? 'active' : ''}" data-tab="theses">Stock Theses${state.thesesRevisionCount > 0 ? ` <span class="tab-badge warn">⚠ ${state.thesesRevisionCount}</span>` : ''}</button>
        <button class="tab ${state.tab === 'watchlist' ? 'active' : ''}" data-tab="watchlist">Watchlist</button>
        <button class="tab ${state.tab === 'heatmap' ? 'active' : ''}" data-tab="heatmap">Heatmap</button>
        <button class="tab ${state.tab === 'news' ? 'active' : ''}" data-tab="news">News</button>
        <button class="tab ${state.tab === 'crypto-news' ? 'active' : ''}" data-tab="crypto-news">Crypto News</button>
        <button class="tab ${state.tab === 'registry' ? 'active' : ''}" data-tab="registry">Registry</button>
        <button class="tab ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">Settings</button>
      </div>
      <div class="content" id="content"></div>
    </div>
  `);
  $('#logout').addEventListener('click', onLogout);
  $('#refresh').addEventListener('click', onRefresh);
  $('#import').addEventListener('click', openImportModal);
  $('#export').addEventListener('click', onExport);
  $('#cmd-k-btn').addEventListener('click', () => openCommandPalette());
  for (const el of document.querySelectorAll('.tab')) {
    el.addEventListener('click', () => switchTab(el.dataset.tab));
  }
  loadActiveTab();
  loadRefreshStatus();
  startRefreshPolling(); // FT-144: a tab left open keeps the header and the version check current
  bindCommentaryChips(); // FT-149: chips on Watchlist / AI Nexus rows open the commentary drawer
  startMarketPill();
  startRegimePills();
  maybeShowRegimeProposal(); // SC-52 P1
}

// ---------- market status pill (top bar) — Spec 5 D4 -------------------

// marketState carries the multi-exchange snapshot: {asOf, summary, exchanges[]}.
// summary picks the headline market (earliest closing if any open, else
// earliest opening). Refreshed every 5 min; 1s ticker re-renders countdown.
let marketState = null;
let marketTicker = null;

async function startMarketPill() {
  // Spec 12 D3 — load focused-exchange pref. Drives which row of the
  // /api/marketstatus/all payload is used for the collapsed pill text.
  try {
    const r = await api('/api/preferences/focused_exchange');
    if (r && typeof r.value === 'string') state.focusedExchange = r.value;
  } catch (_) { /* default to server's primary */ }

  await refreshMarketStatus();
  setInterval(refreshMarketStatus, 5 * 60 * 1000);
  if (marketTicker) clearInterval(marketTicker);
  marketTicker = setInterval(updateMarketPillText, 1000);
  // Click pill → toggle dropdown
  const pill = $('#market-pill');
  if (pill) {
    pill.addEventListener('click', toggleMarketsDropdown);
    pill.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggleMarketsDropdown(); }
      if (ev.key === 'Escape') closeMarketsDropdown();
    });
  }
  // Click outside → close
  document.addEventListener('click', (ev) => {
    const dd = $('#markets-dropdown');
    const p  = $('#market-pill');
    if (dd && !dd.contains(ev.target) && p && !p.contains(ev.target)) closeMarketsDropdown();
  });
}

// Spec 12 D3 — resolve which exchange row to show in the collapsed pill.
// Returns the focused exchange when set + present in payload; otherwise
// falls back to the server-computed summary (earliest closing if any open,
// else earliest opening).
function focusedMarketRow() {
  if (!marketState) return null;
  const want = state.focusedExchange;
  if (want && Array.isArray(marketState.exchanges)) {
    // Server's payload uses `exchange` for the code (Spec 5 status.go).
    const row = marketState.exchanges.find(e => e.exchange === want);
    if (row) return row;
  }
  return null;
}

async function refreshMarketStatus() {
  try {
    marketState = await api('/api/marketstatus/all');
    updateMarketPillText();
    // If the dropdown's open, re-render its body too so values stay live.
    const dd = $('#markets-dropdown');
    if (dd && dd.classList.contains('open')) renderMarketsDropdown();
  } catch (_) { /* leave pill at last known state */ }
}

function updateMarketPillText() {
  const el = $('#market-pill');
  if (!el || !marketState) return;

  // Spec 12 D3 — prefer user's focused exchange when set + available.
  const focused = focusedMarketRow();
  if (focused) {
    const dot  = focused.open ? '🟢' : focused.onBreak ? '🟡' : '🔴';
    const verb = focused.nextChangeKind === 'close' ? 'closes' :
                 focused.nextChangeKind === 'break_start' ? 'breaks' :
                 focused.nextChangeKind === 'break_end' ? 'resumes' : 'opens';
    const remaining = formatCountdown(focused.nextChange);
    const label = focused.open ? focused.name : `${focused.name} closed`;
    el.innerHTML = `${dot} <span class="mp-label">${escapeHTML(label)}</span> · ${escapeHTML(verb)} in <span class="num mp-eta">${escapeHTML(remaining)}</span>`;
    el.classList.toggle('market-pill--open', !!focused.open);
    return;
  }

  // Fallback to server's primary.
  if (!marketState.summary) return;
  const s = marketState.summary;
  if (!s.primaryExchange) {
    el.innerHTML = '<span class="dim">—</span>';
    return;
  }
  const dot   = s.primaryOpen ? '🟢' : '🔴';
  const label = s.primaryOpen ? s.primaryLabel : `${s.primaryLabel} closed`;
  const verb  = s.primaryNextChangeKind === 'close' ? 'closes' :
                s.primaryNextChangeKind === 'break_start' ? 'breaks' :
                s.primaryNextChangeKind === 'break_end' ? 'resumes' : 'opens';
  const remaining = formatCountdown(s.primaryNextChange);
  el.innerHTML = `${dot} <span class="mp-label">${escapeHTML(label)}</span> · ${escapeHTML(verb)} in <span class="num mp-eta">${escapeHTML(remaining)}</span>`;
  el.classList.toggle('market-pill--open', !!s.primaryOpen);
}

function toggleMarketsDropdown() {
  const dd = $('#markets-dropdown');
  if (!dd) return;
  if (dd.classList.contains('open')) closeMarketsDropdown();
  else openMarketsDropdown();
}
function openMarketsDropdown() {
  const dd = $('#markets-dropdown');
  if (!dd) return;
  renderMarketsDropdown();
  dd.classList.add('open');
  dd.setAttribute('aria-hidden', 'false');
}
function closeMarketsDropdown() {
  const dd = $('#markets-dropdown');
  if (!dd) return;
  dd.classList.remove('open');
  dd.setAttribute('aria-hidden', 'true');
}

function renderMarketsDropdown() {
  const dd = $('#markets-dropdown');
  if (!dd || !marketState || !Array.isArray(marketState.exchanges)) return;
  const focused = state.focusedExchange;
  const rows = marketState.exchanges.map((e) => {
    const dot = e.open ? '🟢' : e.onBreak ? '🟡' : '🔴';
    const label = e.open ? 'Open' : e.onBreak ? 'Break' : 'Closed';
    const verb  = e.nextChangeKind === 'close' ? 'closes' :
                  e.nextChangeKind === 'break_start' ? 'breaks' :
                  e.nextChangeKind === 'break_end' ? 'resumes' : 'opens';
    const when = formatLocalTimeShort(e.nextChange);
    const dur  = formatCountdown(e.nextChange);
    const isFocused = e.exchange === focused;
    return `
      <div class="md-row md-row-clickable${e.open ? ' open' : e.onBreak ? ' break' : ''}${isFocused ? ' focused' : ''}" data-exchange="${escapeHTML(e.exchange)}" role="button" tabindex="0" title="Set as focused market for the pill">
        <span class="md-dot">${dot}</span>
        <span class="md-name">${escapeHTML(e.name)}${isFocused ? ' <span class="dim">★</span>' : ''}</span>
        <span class="md-status">${escapeHTML(label)}</span>
        <span class="md-when dim">${escapeHTML(verb)} ${escapeHTML(when)} <span class="num">(${escapeHTML(dur)})</span></span>
      </div>
    `;
  }).join('');
  dd.innerHTML = `<div class="md-head">Markets <span class="dim" style="font-weight:normal; font-size:0.75rem">— click a row to set as pill focus</span></div>${rows}`;

  // Spec 12 D3 — wire row clicks.
  dd.querySelectorAll('[data-exchange]').forEach(row => {
    const set = async () => {
      const code = row.dataset.exchange;
      state.focusedExchange = code;
      try {
        await api('/api/preferences/focused_exchange', {
          method: 'PUT',
          body: JSON.stringify({ value: code }),
        });
      } catch (e) {
        console.warn('focused_exchange persist failed', e.message);
      }
      closeMarketsDropdown();
      updateMarketPillText();
    };
    row.addEventListener('click', set);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); set(); }
    });
  });
}

// Render the next-change moment as the user's local time. ISO → "Mon 14:30".
function formatLocalTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const todayKey  = new Date().toDateString();
  const targetKey = d.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  if (targetKey === todayKey) return time;
  const tmp = new Date(); tmp.setDate(tmp.getDate() + 1);
  if (targetKey === tmp.toDateString()) return `Tue ${time}`.replace('Tue', d.toLocaleDateString([], { weekday: 'short' }));
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

function formatCountdown(iso) {
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

// ---------- regime pills (Spec 9b D3 + D5) ------------------------------
//
// Three pills in the top bar after the market dropdown: Jordi / Cowen /
// Effective. Each clickable.
//   * Jordi  → 4-button quick-set modal
//   * Cowen  → choice modal: Quick set / Full Sunday capture
//   * Effective → read-only explainer + link to history
// Pills also flag stale (>14d): renders "⚠ STABLE (Jordi · 17d)".

let regimeState = null;

// ---------- SC-52 P1 — login regime proposal (Jordi only) --------------------
// The newest video digest proposes a Jordi regime; Fin approves, sets another state or dismisses.
// Never applied automatically. Everything shown was generated at ingest (no LLM call here).
const RP_COLORS = { stable: '#10c87c', shifting: '#ffb800', defensive: '#ff5c5c', unclassified: '#8c98aa' };

function rpChip(state, big) {
  const c = RP_COLORS[state] || RP_COLORS.unclassified;
  return `<span class="rp-chip" style="border-color:${c};color:${c};${big ? 'font-size:1.15rem;padding:0.2rem 0.7rem' : ''}">${escapeHTML(String(state || '—').toUpperCase())}</span>`;
}

function rpConsequence(c) {
  if (!c) return '';
  const on = (b) => (b ? 'ON' : 'OFF');
  const parts = [`effective regime ${escapeHTML(c.EffectiveNow)} → <strong>${escapeHTML(c.EffectiveIf)}</strong>`,
    `alert margin ${c.MarginPctNow.toFixed(1)}% → <strong>${c.MarginPctIf.toFixed(1)}%</strong>`,
    `entry-zone alerts ${on(c.EntryAlertsNow)} → <strong>${on(c.EntryAlertsIf)}</strong>`];
  let aff = '';
  if (c.EntryAlertsNow !== c.EntryAlertsIf) {
    aff = c.AffectedTickers && c.AffectedTickers.length
      ? ` · switches entry alerts ${c.EntryAlertsIf ? 'on' : 'off'} for: <strong>${c.AffectedTickers.map(escapeHTML).join(', ')}</strong>`
      : ' · no watchlist entry is in the entry zone right now, so no alert changes today';
  }
  return parts.join(' · ') + aff;
}

async function maybeShowRegimeProposal() {
  let p;
  try { p = await api('/api/regime/proposal'); } catch (_) { return; }
  if (!p || !p.show) return;
  const key = p.proposal ? String(p.proposal.digestId) : 'none';
  try { if (sessionStorage.getItem('ft.regimeCardLater') === key) return; } catch (_) {}
  renderRegimeProposalCard(p);
}

function renderRegimeProposalCard(p) {
  const old = $('#regime-proposal-root');
  if (old) old.remove();
  const pr = p.proposal || null;
  const cur = p.current || {};
  const hasState = pr && pr.state && pr.state !== 'unclassified';
  const conf = hasState ? String(pr.confidence || 'unstated') : '';
  const confColor = { high: '#10c87c', medium: '#ffb800', low: '#ff5c5c' }[conf] || '#8c98aa';
  const when = pr && pr.quoteTs != null ? ` at ${Math.floor(pr.quoteTs / 60)}:${String(pr.quoteTs % 60).padStart(2, '0')}` : '';
  const macro = p.macro && p.macro.suggestedJordi ? p.macro : null;
  const disagree = hasState && macro && macro.suggestedJordi !== 'unclassified' && macro.suggestedJordi !== pr.state;
  const curLine = `${rpChip(cur.state)} <span class="dim">${cur.setAt ? `set ${escapeHTML(String(cur.setAt).slice(0, 10))} (${cur.ageDays} days ago${cur.source ? ', ' + escapeHTML(cur.source) : ''})` : 'never set'}</span>${cur.stale ? ' <span class="rp-stale">STALE (older than 14 days)</span>' : ''}`;
  const headline = !pr ? 'Jordi regime needs a look'
    : hasState ? 'Proposed Jordi regime from the latest video' : 'Jordi regime is stale';
  const narrative = pr && pr.narrative ? `<p class="rp-narr">${escapeHTML(pr.narrative)}</p>` : '';
  const proposalBlock = hasState ? `
    <div class="rp-proposal">
      ${rpChip(pr.state, true)}
      <span class="rp-conf" style="border-color:${confColor};color:${confColor}" title="How sure the extraction was. Low means the evidence was mixed.">CONFIDENCE ${escapeHTML(conf.toUpperCase())}</span>${pr.runs > 1 ? `<span class="rp-conf" style="border-color:${pr.agree < pr.runs ? '#ffb800' : '#10c87c'};color:${pr.agree < pr.runs ? '#ffb800' : '#10c87c'}" title="The newest video is extracted ${pr.runs} times and the majority state is kept. A split lowers the confidence.">${pr.agree} OF ${pr.runs} RUNS</span>` : ''}
      <span class="dim">from <a href="${escapeHTML(pr.link)}" target="_blank" rel="noopener">${escapeHTML(pr.title)}</a> · ${escapeHTML(pr.publishedAt)}</span>
    </div>
    ${pr.quote ? `<blockquote class="rp-quote">“${escapeHTML(pr.quote)}”<div class="dim">${pr.quoteMatch === 'nearest' ? 'Closest passage in the transcript — it is context, not proof of the state.' : pr.quoteMatch === 'cited' ? 'Passage the extraction pointed to (text taken from the transcript) — context, not proof of the state.' : 'Passage from the transcript.'}${when ? ' ' + escapeHTML(when.trim()) : ''}</div></blockquote>` : ''}
    <div class="rp-conseq"><strong>If approved:</strong> ${rpConsequence(p.consequence)}</div>` : `
    <p class="dim">The latest video gave no usable proposal${pr ? ' (' + escapeHTML(pr.title) + ', ' + escapeHTML(pr.publishedAt) + ')' : ''}. Set the regime yourself, or dismiss until the next video.</p>`;
  const macroBlock = macro ? `<div class="rp-macro"><strong>FT macro regime (Spec 9p)</strong> suggests ${rpChip(macro.suggestedJordi)} <span class="dim">(${escapeHTML(macro.quadrant || '')} ${escapeHTML(macro.shorthand || '')})</span>${disagree ? ' <span class="rp-disagree">The two suggestions disagree. FT does not pick one.</span>' : ''}</div>` : '';
  const ctx = pr && (pr.stance || pr.tilt) ? `<div class="rp-ctx dim"><strong>Context only (not a trade trigger):</strong> stance <em>${escapeHTML(pr.stance || 'unstated')}</em>${pr.stanceQuote ? ` — “${escapeHTML(pr.stanceQuote)}”` : ''}; tilt <em>${escapeHTML(pr.tilt || 'unstated')}</em>${pr.tiltQuote ? ` — “${escapeHTML(pr.tiltQuote)}”` : ''}</div>` : '';
  const cats = pr && Array.isArray(pr.catalysts) && pr.catalysts.length ? `<div class="rp-ctx dim"><strong>Named catalysts:</strong> ${pr.catalysts.map((c) => escapeHTML(c.event) + (c.date ? ' (' + escapeHTML(c.date) + ')' : '')).join(' · ')}</div>` : '';
  const setBtns = ['stable', 'shifting', 'defensive'].map((st) => {
    const cc = (p.consequences || {})[st];
    return `<button class="btn-secondary rp-set" data-state="${st}" title="${escapeHTML(cc ? rpConsequence(cc).replace(/<[^>]+>/g, '') : '')}">${st}</button>`;
  }).join('');
  const root = document.createElement('div');
  root.id = 'regime-proposal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="rp-overlay">
      <div class="modal rp-card" role="dialog" aria-modal="true" aria-label="Regime proposal">
        <div class="modal-header"><div><div class="title">${escapeHTML(headline)}</div>
          <div class="desc">Nothing changes unless you press a button.</div></div>
          <button class="modal-close" id="rp-later" aria-label="Decide later" title="Decide later (back on next load)">×</button></div>
        <div class="modal-body">
          <div class="rp-current"><strong>Current:</strong> ${curLine}</div>
          ${proposalBlock}${narrative}${macroBlock}${ctx}${cats}
          <div class="rp-set-row"><strong>Set a different state:</strong> ${setBtns}<span class="dim" id="rp-set-note"></span></div>
          <div id="rp-error" class="error" style="display:none"></div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="rp-dismiss" title="Hide until the next video is digested">Dismiss until next video</button>
          ${hasState ? `<button class="btn-primary" id="rp-approve">Approve ${escapeHTML(pr.state)}</button>` : ''}
        </div>
      </div>
    </div>`;
  document.body.appendChild(root);
  const close = () => root.remove();
  const digestId = pr ? pr.digestId : null;
  const fail = (e) => { const el = $('#rp-error'); el.style.display = 'block'; el.textContent = e.message || String(e); };
  const done = async () => { close(); await refreshRegime(); };
  $('#rp-later').addEventListener('click', () => { try { sessionStorage.setItem('ft.regimeCardLater', pr ? String(pr.digestId) : 'none'); } catch (_) {} close(); });
  $('#rp-dismiss').addEventListener('click', async () => {
    if (digestId == null) { close(); return; }
    try { await api('/api/regime/proposal/dismiss', { method: 'POST', body: JSON.stringify({ digestId }) }); await done(); } catch (e) { fail(e); }
  });
  const ap = $('#rp-approve');
  if (ap) ap.addEventListener('click', async () => {
    try { await api('/api/regime/proposal/approve', { method: 'POST', body: JSON.stringify({ digestId }) }); await done(); } catch (e) { fail(e); }
  });
  for (const b of root.querySelectorAll('.rp-set')) {
    b.addEventListener('mouseenter', () => { const cc = (p.consequences || {})[b.dataset.state]; $('#rp-set-note').textContent = cc ? ' ' + rpConsequence(cc).replace(/<[^>]+>/g, '') : ''; });
    b.addEventListener('click', async () => {
      if (digestId == null) { fail(new Error('There is no video digest to attach this to.')); return; }
      try { await api('/api/regime/proposal/set', { method: 'POST', body: JSON.stringify({ digestId, state: b.dataset.state }) }); await done(); } catch (e) { fail(e); }
    });
  }
}

async function startRegimePills() {
  await refreshRegime();
  // Re-poll every 5 min so a Cowen form submission from another tab updates this one.
  setInterval(refreshRegime, 5 * 60 * 1000);
}

async function refreshRegime() {
  try {
    regimeState = await api('/api/regime');
    renderRegimePills();
  } catch (_) { /* silent — pills stay at last known state */ }
}

function renderRegimePills() {
  const el = $('#regime-pills');
  if (!el || !regimeState) return;
  const pills = [
    { side: 'jordi',     label: 'Jordi',     data: regimeState.jordi },
    { side: 'cowen',     label: 'Cowen',     data: regimeState.cowen },
    { side: 'effective', label: 'Effective', data: { regime: regimeState.effective, stale: false } },
  ];
  el.innerHTML = pills.map(p => regimePillHTML(p)).join('');
  for (const node of el.querySelectorAll('.regime-pill')) {
    node.addEventListener('click', () => onRegimePillClick(node.dataset.side));
    node.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onRegimePillClick(node.dataset.side); }
    });
  }
}

function regimePillHTML({ side, label, data }) {
  const r = data.regime || 'unclassified';
  const tone = r === 'stable' ? 'good' : r === 'shifting' ? 'amber' : r === 'defensive' ? 'bad' : 'dim';
  const stale = data.stale ? ` ⚠ ${daysSinceLabel(data.set_at)}` : '';
  const upper = (r === 'unclassified' ? 'UNSET' : r.toUpperCase());
  return `<div class="regime-pill regime-${tone}" data-side="${side}" tabindex="0" role="button" aria-label="${escapeHTML(label + ' regime: ' + r)}">
    <span class="rp-label">${escapeHTML(label)}</span>
    <span class="rp-value">${upper}${stale}</span>
  </div>`;
}

function daysSinceLabel(iso) {
  if (!iso) return '';
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / (1000 * 60 * 60 * 24));
  return `${d}d`;
}

function onRegimePillClick(side) {
  if (side === 'effective') return openEffectiveExplainer();
  if (side === 'jordi') return openManualRegimeModal('jordi');
  if (side === 'cowen') return openCowenChoiceModal();
}

// ----- Jordi quick-toggle modal (D5) -----
// onSaved (optional, SC-25): extra callback fired after a successful save +
// regime re-read, so any tab hosting this shared control (e.g. the Macro/Sector
// Rotation tab) can re-render its own regime-dependent UI. The Summary pills
// don't pass it because refreshRegime() already re-renders #regime-pills.
function openManualRegimeModal(side, onSaved) {
  const cur = (regimeState && regimeState[side] && regimeState[side].regime) || 'unclassified';
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  const title = side === 'jordi' ? 'Set Jordi regime' : 'Quick set Cowen regime';
  const subtitle = side === 'jordi'
    ? 'Jordi regime is your judgment call on turbulence, dispersion, narrative.'
    : 'Use the full Sunday capture form for a data-backed classification — this manual override is for emergencies.';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${escapeHTML(title)}</div>
            <div class="desc">${escapeHTML(subtitle)}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="regime-choice">
            ${['stable','shifting','defensive','unclassified'].map(v => `
              <label class="regime-choice-btn regime-${v === 'stable' ? 'good' : v === 'shifting' ? 'amber' : v === 'defensive' ? 'bad' : 'dim'} ${v === cur ? 'selected' : ''}">
                <input type="radio" name="regime" value="${v}" ${v === cur ? 'checked' : ''} />
                <span>${v.toUpperCase()}</span>
                ${side === 'jordi' ? explainerMark('regime-' + v) : ''}
              </label>
            `).join('')}
          </div>
          <div class="form-row">
            <label for="rm-note">Note (optional)</label>
            <input id="rm-note" name="note" type="text" placeholder="why this regime?" />
          </div>
          <div class="error" id="rm-err"></div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="rm-cancel">Cancel</button>
          <button class="btn-primary" id="rm-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#rm-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  // Visually highlight the selected radio's parent button.
  document.querySelectorAll('.regime-choice-btn input').forEach(inp => {
    inp.addEventListener('change', () => {
      document.querySelectorAll('.regime-choice-btn').forEach(b => b.classList.remove('selected'));
      inp.parentElement.classList.add('selected');
    });
  });
  $('#rm-save').addEventListener('click', async () => {
    const sel = document.querySelector('input[name="regime"]:checked');
    if (!sel) { $('#rm-err').textContent = 'pick one'; return; }
    const note = $('#rm-note').value.trim();
    const path = side === 'jordi' ? '/api/regime/jordi' : '/api/regime/cowen/manual';
    try {
      await api(path, { method: 'POST', body: JSON.stringify({ regime: sel.value, note }) });
      closeImportModal();
      await refreshRegime();
      // SC-25 — let the hosting tab re-render its regime-dependent UI.
      if (typeof onSaved === 'function') { try { await onSaved(); } catch (_) { /* non-fatal */ } }
    } catch (e) {
      $('#rm-err').textContent = e.message;
    }
  });
}

// ----- Cowen choice modal -----
function openCowenChoiceModal() {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Set Cowen regime</div>
            <div class="desc">Pick how to set it.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="cowen-choice">
            <button class="btn-secondary" id="cowen-quick">Quick set (4 buttons)</button>
            <button class="btn-primary" id="cowen-full">Full Sunday capture →</button>
          </div>
          <p class="dim" style="margin-top:0.8rem;font-size:0.8rem">
            Quick set is for emergencies. The full Sunday capture form (8 fields + macro flags)
            auto-classifies the regime and keeps a row in regime history for retrospective.
          </p>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#cowen-quick').addEventListener('click', () => { closeImportModal(); openManualRegimeModal('cowen'); });
  $('#cowen-full').addEventListener('click', () => { closeImportModal(); openCowenCaptureForm(); });
}

// ----- Effective regime explainer -----
function openEffectiveExplainer() {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  const eff = (regimeState && regimeState.effective) || 'unclassified';
  const mult = regimeState ? regimeState.alert_margin_multiplier : 1.0;
  const j = regimeState ? regimeState.jordi.regime : '—';
  const c = regimeState ? regimeState.cowen.regime : '—';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Effective regime</div>
            <div class="desc">Read-only — derived from Jordi + Cowen.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <p>Jordi: <strong>${escapeHTML(j.toUpperCase())}</strong></p>
          <p>Cowen: <strong>${escapeHTML(c.toUpperCase())}</strong></p>
          <p>Effective: <strong>${escapeHTML(eff.toUpperCase())}</strong></p>
          <p class="dim" style="margin-top:0.8rem;font-size:0.85rem">
            Effective is the more defensive of the two. UNCLASSIFIED is treated as SHIFTING
            for alert gating, but if only one side is unclassified, the classified one wins.
            Proximity-alert margin multiplier: <strong>${mult.toFixed(2)}</strong>×.
            Watchlist entry-zone alerts: <strong>${regimeState && regimeState.watchlist_alerts_active ? 'active' : 'suppressed'}</strong>.
          </p>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="eff-history">View history</button>
          <button class="btn-primary" id="eff-close">Close</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#eff-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#eff-history').addEventListener('click', () => { closeImportModal(); switchTab('settings'); });
}

// ---------- Cowen weekly capture form (Spec 9b D4) ----------------------
//
// 8 numeric/radio fields + 3 macro checkboxes + optional note. Posts to
// /api/regime/cowen/auto and shows the classification + reason.
// "Show me last week's values" pre-fills from regimeState.cowen.last_inputs.

function openCowenCaptureForm() {
  closeImportModal();
  const last = regimeState && regimeState.cowen ? regimeState.cowen.last_inputs : null;
  const lastJSON = last && typeof last === 'object' ? last : null;
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal score-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Cowen weekly capture</div>
            <div class="desc">8 fields + 3 macro flags. Auto-classifies the Cowen regime.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="cw-prefill-row">
            <button class="btn-secondary" id="cw-prefill-live" type="button">⤓ Pre-fill from live indicators</button>
            ${lastJSON ? `<button class="btn-ghost" id="cw-prefill" type="button">↻ Pre-fill from last submission</button>` : ''}
          </div>
          <div id="cw-suggest" class="cw-suggest" hidden></div>
          <form id="cw-form">
            <div class="form-row"><label>1. BTC vs 200wk MA (%)</label>
              <input name="btc_vs_200wk_ma_pct" type="number" step="0.1" required placeholder="e.g. +28.4"/></div>
            <div class="form-row"><label>2. BTC vs 200d MA (%)</label>
              <input name="btc_vs_200d_ma_pct"  type="number" step="0.1" required placeholder="e.g. +12.3"/></div>
            <div class="form-row"><label>3. Log regression band third</label>
              <div class="radio-row">
                ${['lower','middle','upper'].map(v => `<label><input type="radio" name="log_band_third" value="${v}" required/> ${v}</label>`).join('')}
              </div></div>
            <div class="form-row"><label>4. Risk indicator (0.00–1.00)</label>
              <input name="risk_indicator" type="number" step="0.01" min="0" max="1" required placeholder="e.g. 0.62"/></div>
            <div class="form-row"><label>5. BTC dominance (%)</label>
              <input name="btc_dominance_pct" type="number" step="0.1" required placeholder="e.g. 54.2"/></div>
            <div class="form-row"><label>   ↳ 4-week trend</label>
              <div class="radio-row">
                ${['rising','flat','falling'].map(v => `<label><input type="radio" name="btc_dominance_4wk" value="${v}" required/> ${v}</label>`).join('')}
              </div></div>
            <div class="form-row"><label>6. ETH/BTC</label>
              <input name="eth_btc" type="number" step="0.0001" required placeholder="e.g. 0.0540"/></div>
            <div class="form-row"><label>   ↳ 4-week trend</label>
              <div class="radio-row">
                ${['rising','flat','falling'].map(v => `<label><input type="radio" name="eth_btc_4wk" value="${v}" required/> ${v}</label>`).join('')}
              </div></div>
            <div class="form-row"><label>7. MVRV Z-Score band</label>
              <div class="radio-row">
                ${[['undervalued','undervalued'],['neutral','neutral'],['overvalued','overvalued'],['extreme_overvalued','extreme over']].map(([v,l]) => `<label><input type="radio" name="mvrv_z_band" value="${v}" required/> ${l}</label>`).join('')}
              </div></div>
            <div class="form-row"><label>8. Cycle phase</label>
              <div class="radio-row">
                ${[[1,'1 Accum.'],[2,'2 Early Bull'],[3,'3 Late Bull'],[4,'4 Euphoria']].map(([v,l]) => `<label><input type="radio" name="cycle_phase" value="${v}" required/> ${l}</label>`).join('')}
              </div></div>
            <div class="form-row"><label>9. Macro context (check all that apply)</label>
              <div class="check-col">
                <label><input type="checkbox" name="cpi_trending_down"/> CPI trending down</label>
                <label><input type="checkbox" name="fed_not_hostile"/> Fed not hostile</label>
                <label><input type="checkbox" name="recession_risk_low"/> Recession risk low</label>
              </div></div>
            <div class="form-row"><label>10. Note (optional)</label>
              <textarea name="note" rows="2" placeholder="anything else"></textarea></div>
            <div class="error" id="cw-err"></div>
          </form>
          <div class="cw-preview-bar">
            Regime preview: <strong id="cw-regime-preview">—</strong>
            <span class="dim">— updates as you edit; the saved value is computed server-side on save</span>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="cw-cancel">Cancel</button>
          <button class="btn-primary" id="cw-save">Classify + save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#cw-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  if (lastJSON && $('#cw-prefill')) {
    $('#cw-prefill').addEventListener('click', () => { cowenPrefill(lastJSON); updateCowenRegimePreview(); });
  }
  $('#cw-prefill-live').addEventListener('click', () => cowenPrefillFromLive(lastJSON));
  // Live regime preview: recompute whenever any input changes. Suggest-only,
  // never persisted — the authoritative classification runs server-side on save.
  $('#cw-form').addEventListener('input', updateCowenRegimePreview);
  $('#cw-form').addEventListener('change', updateCowenRegimePreview);
  $('#cw-save').addEventListener('click', () => submitCowenCapture());
}

function cowenPrefill(d) {
  const form = $('#cw-form');
  const setVal = (name, val) => { const el = form.querySelector(`[name=${name}]`); if (el != null && val != null) el.value = val; };
  const setRadio = (name, val) => { const el = form.querySelector(`[name=${name}][value="${val}"]`); if (el) el.checked = true; };
  const setCheck = (name, val) => { const el = form.querySelector(`[name=${name}]`); if (el) el.checked = !!val; };
  setVal('btc_vs_200wk_ma_pct', d.btc_vs_200wk_ma_pct);
  setVal('btc_vs_200d_ma_pct',  d.btc_vs_200d_ma_pct);
  setRadio('log_band_third',    d.log_band_third);
  setVal('risk_indicator',      d.risk_indicator);
  setVal('btc_dominance_pct',   d.btc_dominance_pct);
  setRadio('btc_dominance_4wk', d.btc_dominance_4wk);
  setVal('eth_btc',             d.eth_btc);
  setRadio('eth_btc_4wk',       d.eth_btc_4wk);
  setRadio('mvrv_z_band',       d.mvrv_z_band);
  setRadio('cycle_phase',       d.cycle_phase);
  setCheck('cpi_trending_down', d.cpi_trending_down);
  setCheck('fed_not_hostile',   d.fed_not_hostile);
  setCheck('recession_risk_low', d.recession_risk_low);
}

// ---------- SC-05: Cowen capture autofill from live 9e indicators --------
//
// "Pre-fill from live indicators" pulls the latest Spec 9e crypto_indicators
// readings into the weekly-capture form. Suggest-only: nothing is persisted
// until the user hits "Classify + save". Indicators older than the fallback
// window leave their field BLANK rather than seed a stale default (AC4).
// MVRV-Z has no free data source, so it always stays blank for manual entry.
//
// Field mapping (form field ← 9e indicator):
//   btc_vs_200wk_ma_pct ← cowen_price_vs_200wma (stored as a ratio → %)
//   btc_vs_200d_ma_pct  ← computed from BTC daily history (200d SMA)
//   log_band_third      ← cowen_log_band (5-band score → 3 thirds)
//   risk_indicator      ← cowen_risk_indicator (0–1 passthrough)
//   btc_dominance_pct   ← cowen_btc_dominance (+ trend4w → rising/flat/falling)
//   eth_btc             ← cowen_eth_btc        (+ trend4w → rising/flat/falling)
const COWEN_LIVE_STALE_DAYS = 10;

const cwRound = (v, dp) => (v == null || Number.isNaN(v)) ? null : Math.round(v * 10 ** dp) / 10 ** dp;
// Signed % change → trend word, matching the server's ±0.5% flat band.
function cwTrendWord(t) {
  if (t == null || Number.isNaN(t)) return null;
  if (t > 0.5) return 'rising';
  if (t < -0.5) return 'falling';
  return 'flat';
}
// Suggested cycle phase from the risk indicator. Editable — the final
// cycle-phase call stays the user's (handover §96).
function cwSuggestCyclePhase(risk) {
  if (risk == null) return null;
  if (risk > 0.75) return 4;
  if (risk >= 0.5) return 3;
  if (risk >= 0.25) return 2;
  return 1;
}
// JS mirror of regime.ClassifyCowen for the live preview only. The saved
// regime is always computed server-side on /api/regime/cowen/auto.
function cwClassifyPreview(risk, cyclePhase, macroOK, prior) {
  if (risk == null || cyclePhase == null) return 'unclassified';
  const r = risk, cp = cyclePhase;
  if (cp === 4 || r > 0.75 || (!macroOK && r > 0.5)) return 'defensive';
  if ((cp === 3 && r >= 0.5 && r <= 0.75) || (cp === 2 && prior === 3)) return 'shifting';
  if ((cp === 1 || cp === 2) && r < 0.5) return 'stable';
  return 'unclassified';
}

function updateCowenRegimePreview() {
  const el = $('#cw-regime-preview');
  if (!el) return;
  const form = $('#cw-form');
  const riskRaw = form.querySelector('[name=risk_indicator]').value.trim();
  const risk = riskRaw === '' ? null : parseFloat(riskRaw);
  const cpEl = form.querySelector('[name=cycle_phase]:checked');
  const cp = cpEl ? parseInt(cpEl.value, 10) : null;
  const macroOK = form.querySelector('[name=cpi_trending_down]').checked &&
    form.querySelector('[name=fed_not_hostile]').checked &&
    form.querySelector('[name=recession_risk_low]').checked;
  const last = regimeState && regimeState.cowen ? regimeState.cowen.last_inputs : null;
  const prior = last && last.cycle_phase ? parseInt(last.cycle_phase, 10) : 0;
  const reg = cwClassifyPreview(risk, cp, macroOK, prior);
  el.textContent = reg.toUpperCase();
  el.className = 'cw-regime-val cw-' + reg;
}

async function cowenPrefillFromLive(lastJSON) {
  const noteEl = $('#cw-suggest');
  const setNote = (html, cls) => {
    if (!noteEl) return;
    noteEl.hidden = false;
    noteEl.className = 'cw-suggest ' + (cls || '');
    noteEl.innerHTML = html;
  };
  setNote('Loading live indicators…', 'loading');

  let payload;
  try {
    payload = await api('/api/crypto-indicators');
  } catch (e) {
    setNote('Could not load live indicators: ' + escapeHTML(e.message) + '. Fill the form manually.', 'err');
    return;
  }
  if (!payload || payload.available === false || !Array.isArray(payload.indicators)) {
    setNote('Live indicators are not available yet — fill the form manually.', 'err');
    return;
  }

  const byId = {};
  for (const it of payload.indicators) byId[it.id] = it;
  const nowSec = Date.now() / 1000;
  const fresh = (it) => it && it.updatedAt != null &&
    (nowSec - it.updatedAt) <= COWEN_LIVE_STALE_DAYS * 86400;

  const form = $('#cw-form');
  const setVal = (name, val) => { const el = form.querySelector(`[name=${name}]`); if (el) el.value = (val == null ? '' : val); };
  const setRadio = (name, val) => {
    form.querySelectorAll(`[name=${name}]`).forEach((el) => { el.checked = false; });
    if (val == null) return;
    const el = form.querySelector(`[name=${name}][value="${val}"]`);
    if (el) el.checked = true;
  };

  const filled = [];
  const skipped = [];

  // 1. BTC vs 200wk MA % — indicator stores a ratio (price ÷ 200wMA).
  const wma = byId['cowen_price_vs_200wma'];
  if (fresh(wma) && wma.currentValue != null) {
    setVal('btc_vs_200wk_ma_pct', cwRound((wma.currentValue - 1) * 100, 1));
    filled.push('BTC vs 200wk MA');
  } else { setVal('btc_vs_200wk_ma_pct', ''); skipped.push('BTC vs 200wk MA'); }

  // 2. BTC vs 200d MA % — no indicator; compute from BTC daily history.
  let pct200d = null;
  try {
    const btc = await api('/api/crypto-indicators/btc-history?days=205');
    const h = btc && Array.isArray(btc.history) ? btc.history : [];
    if (h.length >= 200) {
      const last200 = h.slice(-200);
      const sma = last200.reduce((a, p) => a + p.closeUsd, 0) / last200.length;
      const latest = h[h.length - 1].closeUsd;
      if (sma > 0) pct200d = cwRound((latest / sma - 1) * 100, 1);
    }
  } catch (_) { /* leave blank */ }
  if (pct200d != null) { setVal('btc_vs_200d_ma_pct', pct200d); filled.push('BTC vs 200d MA'); }
  else { setVal('btc_vs_200d_ma_pct', ''); skipped.push('BTC vs 200d MA'); }

  // 3. Log-regression band third — indicator uses a 5-band score; map to the
  //    form's 3 thirds (lower / middle / upper).
  const lb = byId['cowen_log_band'];
  let bandThird = null;
  if (fresh(lb) && lb.currentScore != null) {
    bandThird = lb.currentScore >= 0.5 ? 'lower' : lb.currentScore <= -0.5 ? 'upper' : 'middle';
  }
  if (bandThird) { setRadio('log_band_third', bandThird); filled.push('Log band'); }
  else { setRadio('log_band_third', null); skipped.push('Log band'); }

  // 4. Risk indicator (0–1) — straight passthrough.
  const risk = byId['cowen_risk_indicator'];
  let riskVal = null;
  if (fresh(risk) && risk.currentValue != null) {
    riskVal = cwRound(risk.currentValue, 2);
    setVal('risk_indicator', riskVal);
    filled.push('Risk indicator');
  } else { setVal('risk_indicator', ''); skipped.push('Risk indicator'); }

  // 5. BTC dominance % + 4-week trend.
  const dom = byId['cowen_btc_dominance'];
  if (fresh(dom) && dom.currentValue != null) {
    setVal('btc_dominance_pct', cwRound(dom.currentValue, 1));
    setRadio('btc_dominance_4wk', cwTrendWord(dom.trend4w));
    filled.push('BTC dominance');
  } else { setVal('btc_dominance_pct', ''); setRadio('btc_dominance_4wk', null); skipped.push('BTC dominance'); }

  // 6. ETH/BTC ratio + 4-week trend.
  const eth = byId['cowen_eth_btc'];
  if (fresh(eth) && eth.currentValue != null) {
    setVal('eth_btc', cwRound(eth.currentValue, 4));
    setRadio('eth_btc_4wk', cwTrendWord(eth.trend4w));
    filled.push('ETH/BTC');
  } else { setVal('eth_btc', ''); setRadio('eth_btc_4wk', null); skipped.push('ETH/BTC'); }

  // 7. MVRV-Z — no free data source; always manual (AC3). Cleared, not seeded.
  setRadio('mvrv_z_band', null);

  // 8. Suggested cycle phase from the risk indicator (editable, AC2).
  const suggestedPhase = cwSuggestCyclePhase(riskVal);
  if (suggestedPhase) setRadio('cycle_phase', suggestedPhase);

  updateCowenRegimePreview();
  const previewReg = ($('#cw-regime-preview') && $('#cw-regime-preview').textContent) || '—';

  setNote(`
    <div class="cw-suggest-head">Pre-filled from live 9e indicators</div>
    <div class="cw-suggest-row"><span class="dim">Filled:</span> ${filled.length ? escapeHTML(filled.join(', ')) : '—'}</div>
    ${skipped.length ? `<div class="cw-suggest-row"><span class="dim">Left blank (stale &gt;${COWEN_LIVE_STALE_DAYS}d / unavailable):</span> ${escapeHTML(skipped.join(', '))}</div>` : ''}
    <div class="cw-suggest-row"><span class="dim">MVRV-Z:</span> manual entry — no free source</div>
    ${suggestedPhase ? `<div class="cw-suggest-row"><span class="dim">Suggested cycle phase:</span> <strong>${suggestedPhase}</strong> · <span class="dim">regime preview:</span> <strong>${escapeHTML(previewReg)}</strong></div>` : ''}
    <div class="cw-suggest-foot">All values are suggestions — review, confirm cycle phase + macro flags, then Classify + save.</div>
  `, 'ok');
}

async function submitCowenCapture() {
  const form = $('#cw-form');
  const err = $('#cw-err');
  err.textContent = '';
  const num = (k) => { const v = form.querySelector(`[name=${k}]`).value.trim(); return v === '' ? null : parseFloat(v); };
  const radio = (k) => { const el = form.querySelector(`[name=${k}]:checked`); return el ? el.value : null; };
  const check = (k) => form.querySelector(`[name=${k}]`).checked;

  const body = {
    btc_vs_200wk_ma_pct: num('btc_vs_200wk_ma_pct'),
    btc_vs_200d_ma_pct:  num('btc_vs_200d_ma_pct'),
    log_band_third:      radio('log_band_third'),
    risk_indicator:      num('risk_indicator'),
    btc_dominance_pct:   num('btc_dominance_pct'),
    btc_dominance_4wk:   radio('btc_dominance_4wk'),
    eth_btc:             num('eth_btc'),
    eth_btc_4wk:         radio('eth_btc_4wk'),
    mvrv_z_band:         radio('mvrv_z_band'),
    cycle_phase:         radio('cycle_phase') ? parseInt(radio('cycle_phase'), 10) : null,
    cpi_trending_down:   check('cpi_trending_down'),
    fed_not_hostile:     check('fed_not_hostile'),
    recession_risk_low:  check('recession_risk_low'),
    note:                form.querySelector('[name=note]').value.trim(),
  };

  // Bail early on missing required radios.
  for (const k of ['log_band_third','btc_dominance_4wk','eth_btc_4wk','mvrv_z_band']) {
    if (!body[k]) { err.textContent = 'Missing radio: ' + k; return; }
  }
  if (body.cycle_phase == null) { err.textContent = 'Missing cycle phase'; return; }
  if (body.risk_indicator == null || body.risk_indicator < 0 || body.risk_indicator > 1) {
    err.textContent = 'risk_indicator must be 0.00 – 1.00'; return;
  }

  try {
    const res = await api('/api/regime/cowen/auto', { method: 'POST', body: JSON.stringify(body) });
    closeImportModal();
    await refreshRegime();
    // Quick toast-ish modal showing the classification + reason
    const toast = document.createElement('div');
    toast.className = 'regime-toast';
    toast.innerHTML = `
      <span>✓ Cowen regime: <strong>${escapeHTML(res.regime.toUpperCase())}</strong></span>
      <span class="dim"> — ${escapeHTML(res.reason || '')}</span>
    `;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 6000);
  } catch (e) {
    err.textContent = e.message;
  }
}

// ---------- export -------------------------------------------------------

function onExport() {
  if (state.demo) return; // demo mode: the server refuses exports (403), the button is hidden
  // Simple: navigate to the endpoint; the browser handles the download.
  window.location.href = '/api/export.xlsx';
}

// ---------- import modal -------------------------------------------------

const importState = {
  step: 'pick',           // 'pick' | 'loading' | 'preview' | 'applying' | 'applied' | 'error'
  preview: null,
  applyStocks: true,
  applyCrypto: true,
  error: null,
};

function openImportModal() {
  importState.step = 'pick';
  importState.preview = null;
  importState.applyStocks = true;
  importState.applyCrypto = true;
  importState.error = null;
  renderImportModal();
}

function closeImportModal() {
  const el = $('#modal-root');
  if (el) el.remove();
}

function renderImportModal() {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Import master file</div>
            <div class="desc" id="modal-desc"></div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body" id="modal-body"></div>
        <div class="modal-foot" id="modal-foot"></div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => {
    if (ev.target.id === 'modal-overlay') closeImportModal();
  });
  renderImportBody();
}

function renderImportBody() {
  const body = $('#modal-body');
  const foot = $('#modal-foot');
  const desc = $('#modal-desc');
  if (!body || !foot || !desc) return;

  switch (importState.step) {
    case 'pick': {
      desc.textContent = 'Drop an .xlsx or .csv and review the diff before applying.';
      body.innerHTML = `
        <div class="dropzone" id="dropzone">
          <input type="file" class="file-input" id="file-input" accept=".xlsx,.xls,.csv" />
          <div>Drop a file here, or <button type="button" class="browse" id="browse">browse</button></div>
          <div class="hint">
            <strong>.xlsx</strong> · master format (stocks_etfs + crypto + meta) or legacy 5-col<br>
            <strong>.csv</strong> · matches the per-tab Download CSV export (one kind at a time)
          </div>
        </div>
        ${importState.error ? `<div class="error" style="margin-top:1rem">${escapeHTML(importState.error)}</div>` : ''}
      `;
      foot.innerHTML = '';
      const dz = $('#dropzone');
      const fi = $('#file-input');
      $('#browse').addEventListener('click', () => fi.click());
      fi.addEventListener('change', (ev) => {
        if (ev.target.files[0]) handleImportFile(ev.target.files[0]);
      });
      dz.addEventListener('dragover', (ev) => { ev.preventDefault(); dz.classList.add('drag'); });
      dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
      dz.addEventListener('drop', (ev) => {
        ev.preventDefault();
        dz.classList.remove('drag');
        if (ev.dataTransfer.files[0]) handleImportFile(ev.dataTransfer.files[0]);
      });
      break;
    }
    case 'loading': {
      desc.textContent = 'Reading file…';
      body.innerHTML = `<div class="empty">parsing…</div>`;
      foot.innerHTML = '';
      break;
    }
    case 'preview': {
      const p = importState.preview;
      desc.innerHTML = `<span class="tabular">${escapeHTML(p.fileName)}</span>`;

      const sections = [
        renderDiffSection({
          title: 'Stocks & ETFs',
          tag: p.isMasterFormatStocks ? 'stocks_etfs' : 'legacy',
          rowCount: p.stockCount,
          counts: p.stockDiff.counts,
          rows: p.stockDiff.rows,
          included: importState.applyStocks,
          inputId: 'apply-stocks',
        }),
        renderDiffSection({
          title: 'Crypto',
          tag: p.hasCrypto ? 'crypto' : '—',
          rowCount: p.cryptoCount,
          counts: p.cryptoDiff.counts,
          rows: p.cryptoDiff.rows,
          included: importState.applyCrypto,
          inputId: 'apply-crypto',
        }),
      ];

      const warns = (p.warnings || []).slice(0, 5);
      const warnPanel = warns.length === 0 ? '' : `
        <div class="warn-panel">
          <div class="head">${p.warnings.length} warning${p.warnings.length === 1 ? '' : 's'}</div>
          <ul>${warns.map(w => `<li>· ${escapeHTML(w)}</li>`).join('')}
          ${p.warnings.length > 5 ? `<li class="dim">· …and ${p.warnings.length - 5} more</li>` : ''}</ul>
        </div>
      `;

      // Spec 12 D7 — enrichment banner. Lists tickers + which fields were
      // auto-filled from Yahoo during preview. Highlights only — the user
      // can edit individual cells in a follow-up, or just hit Apply to
      // accept everything (which is the daily-use flow).
      const enr = p.enriched || [];
      const enrichPanel = enr.length === 0 ? '' : `
        <div class="warn-panel" style="border-color:rgb(var(--color-accent)/0.35); background:rgb(var(--color-accent)/0.08)">
          <div class="head" style="color:rgb(var(--color-accent))">
            ✨ Auto-filled from Yahoo (${enr.length} row${enr.length === 1 ? '' : 's'})
          </div>
          <ul>
            ${enr.slice(0, 10).map(e => `<li class="tabular">· <strong>${escapeHTML(e.ticker)}</strong> <span class="dim">${escapeHTML((e.fields || []).join(', '))}</span></li>`).join('')}
            ${enr.length > 10 ? `<li class="dim">· …and ${enr.length - 10} more</li>` : ''}
          </ul>
        </div>
      `;

      const meta = (p.schemaVersion != null || p.fxSnapshotEurUsd != null) ? `
        <div class="dim" style="font-size:0.7rem; letter-spacing:0.12em; text-transform:uppercase; margin-top:0.8rem">
          ${p.schemaVersion != null ? `schema v${p.schemaVersion}` : ''}
          ${p.fxSnapshotEurUsd != null ? ` · fx eur→usd ${Number(p.fxSnapshotEurUsd).toFixed(4)}` : ''}
        </div>
      ` : '';

      // v1.7.6 — preview of stocks that will be demoted to the watchlist
      // (held now, missing from import). Non-destructive: ticker + name +
      // sector + thesis_link carry through. Already-on-watchlist tickers
      // are silently skipped.
      const demote = p.willDemoteToWatchlist || [];
      const demotePanel = demote.length === 0 ? '' : `
        <div class="warn-panel" style="border-color:rgb(var(--color-accent)/0.35); background:rgb(var(--color-accent)/0.06)">
          <div class="head" style="color:rgb(var(--color-accent))">
            ↘ Will move to Watchlist (${demote.length})
          </div>
          <div class="dim" style="margin:0.2rem 0 0.4rem 0; font-size:0.78rem">
            These stocks are currently held but missing from the import — they'll be added to the watchlist (with name / sector / thesis_link carried over) instead of deleted.
          </div>
          <ul>
            ${demote.slice(0, 20).map(t => `<li class="tabular">· <strong>${escapeHTML(t)}</strong></li>`).join('')}
            ${demote.length > 20 ? `<li class="dim">· …and ${demote.length - 20} more</li>` : ''}
          </ul>
        </div>
      `;

      body.innerHTML = sections.join('') + demotePanel + enrichPanel + warnPanel + meta;

      const sCb = $('#apply-stocks');
      const cCb = $('#apply-crypto');
      if (sCb) sCb.addEventListener('change', (e) => { importState.applyStocks = e.target.checked; });
      if (cCb) cCb.addEventListener('change', (e) => { importState.applyCrypto = e.target.checked; });

      foot.innerHTML = `
        <button class="btn-secondary" id="modal-cancel">Cancel</button>
        <button class="btn-primary" id="modal-apply">Apply import</button>
      `;
      $('#modal-cancel').addEventListener('click', () => {
        importState.step = 'pick';
        renderImportBody();
      });
      $('#modal-apply').addEventListener('click', applyImport);
      break;
    }
    case 'applying': {
      desc.textContent = 'Applying…';
      body.innerHTML = `<div class="empty">writing to database…</div>`;
      foot.innerHTML = '';
      break;
    }
    case 'applied': {
      desc.textContent = 'Import complete.';
      const r = importState.applyResult || { stocksApplied: 0, cryptoApplied: 0, stocksDemoted: [] };
      const demoted = r.stocksDemoted || [];
      body.innerHTML = `
        <div class="applied-panel">
          <div class="head">Import applied</div>
          <p style="margin:0; font-size:0.85rem">
            ${r.stocksApplied} stock${r.stocksApplied === 1 ? '' : 's'} ·
            ${r.cryptoApplied} crypto holding${r.cryptoApplied === 1 ? '' : 's'} written.
            ${demoted.length > 0 ? `<br>${demoted.length} stock${demoted.length === 1 ? '' : 's'} moved to watchlist: <span class="tabular">${demoted.map(t => escapeHTML(t)).join(', ')}</span>` : ''}
          </p>
        </div>
      `;
      foot.innerHTML = `<button class="btn-primary" id="modal-done">Done</button>`;
      $('#modal-done').addEventListener('click', () => {
        closeImportModal();
        // v1.8.1 — invalidate Summary cache too so totals reflect the
        // post-import state when the user navigates back. Previously
        // only state.stocks/state.crypto were cleared, which left the
        // Summary tab showing stale pre-import numbers.
        state.stocks = null;
        state.crypto = null;
        state.summary = null;
        state.watchlist = null; // demoted-stock entries appear here
        loadActiveTab();
      });
      break;
    }
    case 'error': {
      desc.textContent = 'Import failed.';
      body.innerHTML = `<div class="error">${escapeHTML(importState.error || 'unknown error')}</div>`;
      foot.innerHTML = `<button class="btn-secondary" id="modal-retry">Back</button>`;
      $('#modal-retry').addEventListener('click', () => {
        importState.step = 'pick';
        importState.error = null;
        renderImportBody();
      });
      break;
    }
  }
}

function renderDiffSection({ title, tag, rowCount, counts, rows, included, inputId }) {
  const empty = rowCount === 0;

  // v1.7.7 — when the import file contains no rows for this kind, the
  // section is entirely "informational, no action will be taken." Don't
  // show a checkbox, don't show diff counts, don't show a row list —
  // just an unambiguous "your existing X will not be modified" message
  // so the user knows stocks and crypto are independent.
  if (empty) {
    return `
      <section class="diff-section absent">
        <div class="diff-head">
          <span class="section-title">${escapeHTML(title)}</span>
          <span class="sheet-tag dim">not in this file</span>
        </div>
        <div class="absent-msg">
          ✓ Your existing ${escapeHTML(title.toLowerCase())} <strong>will not be modified</strong> — this file contains no ${escapeHTML(title.toLowerCase())} data.
        </div>
      </section>
    `;
  }

  const visibleRows = (rows || []).filter(r => r.kind !== 'unchanged').slice(0, 12);
  const omitted = (counts.new + counts.updated + counts.removed) - visibleRows.length;
  const rowsHTML = visibleRows.length === 0
    ? `<div class="dim">No changes — every row is identical to the current state.</div>`
    : `<ul class="diff-rows">
        ${visibleRows.map(r => `
          <li>
            <span class="kind-badge ${r.kind}">${r.kind === 'unchanged' ? '—' : r.kind === 'updated' ? 'UPD' : r.kind === 'new' ? 'NEW' : 'RMV'}</span>
            <span class="label">${escapeHTML(r.label)}</span>
            ${r.sub ? `<span class="sub">· ${escapeHTML(r.sub)}</span>` : ''}
            ${r.changedFields && r.changedFields.length > 0
              ? `<span class="fields">(${r.changedFields.slice(0, 4).map(escapeHTML).join(', ')}${r.changedFields.length > 4 ? ` +${r.changedFields.length - 4}` : ''})</span>`
              : ''}
          </li>
        `).join('')}
        ${omitted > 0 ? `<li class="dim">· …and ${omitted} more</li>` : ''}
      </ul>`;

  return `
    <section class="diff-section">
      <div class="diff-head">
        <label>
          <input type="checkbox" id="${inputId}" ${included ? 'checked' : ''} />
          ${escapeHTML(title)}
          <span class="sheet-tag">sheet: ${escapeHTML(tag)}</span>
        </label>
        <span class="row-count">${rowCount} row${rowCount === 1 ? '' : 's'}</span>
      </div>
      <div class="count-chips">
        <span class="count-chip gain"><span>New</span><span class="n">${counts.new}</span></span>
        <span class="count-chip warn"><span>Updated</span><span class="n">${counts.updated}</span></span>
        <span class="count-chip muted"><span>Unchanged</span><span class="n">${counts.unchanged}</span></span>
        <span class="count-chip loss"><span>Removed</span><span class="n">${counts.removed}</span></span>
      </div>
      ${rowsHTML}
    </section>
  `;
}

async function handleImportFile(file) {
  importState.step = 'loading';
  importState.error = null;
  renderImportBody();
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/import/preview', {
      method: 'POST',
      credentials: 'same-origin',
      body: fd,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `status ${res.status}`);
    importState.preview = data;
    importState.applyStocks = data.stockCount > 0;
    importState.applyCrypto = data.cryptoCount > 0;
    importState.step = 'preview';
  } catch (err) {
    importState.error = err.message;
    importState.step = 'error';
  }
  renderImportBody();
}

async function applyImport() {
  importState.step = 'applying';
  renderImportBody();
  try {
    const result = await api('/api/import/apply', {
      method: 'POST',
      body: JSON.stringify({
        applyStocks: importState.applyStocks,
        applyCrypto: importState.applyCrypto,
      }),
    });
    importState.applyResult = result;
    importState.step = 'applied';
  } catch (err) {
    importState.error = err.message;
    importState.step = 'error';
  }
  renderImportBody();
}

// FT-144 — the header's "refreshed <ago>" is the time of the last successful PRICE refresh (stocks, crypto, FX: the
// server's last_refreshed_at, every 15 minutes), not the page load. It used to be read once, so a tab left open
// went stale; it is now re-read every minute. A tab running older JS than the server is told to reload.
function currentAssetVersion() {
  const sc = Array.from(document.scripts).find((x) => /app\.js\?v=/.test(x.src));
  const m = sc && sc.src.match(/app\.js\?v=([0-9a-f]+)/);
  return m ? m[1] : null;
}

async function checkNewVersion() {
  try {
    const res = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
    const m = (await res.text()).match(/app\.js\?v=([0-9a-f]+)/);
    const cur = currentAssetVersion();
    if (!m || !cur || m[1] === cur || $('#new-version')) return;
    const a = document.createElement('a');
    a.id = 'new-version';
    a.href = '#';
    a.textContent = ' · new version, reload';
    a.title = 'FT was updated since this tab loaded; reload to get the new screens';
    a.style.cssText = 'color:var(--accent, #6aa9ff); font-size:0.78rem; margin-left:0.4rem';
    a.addEventListener('click', (ev) => { ev.preventDefault(); location.reload(); });
    const host = $('#refresh-status');
    if (host && host.parentNode) host.parentNode.insertBefore(a, host.nextSibling);
  } catch (_) { /* offline or logged out: nothing to say */ }
}

let refreshPollTicks = 0;
function startRefreshPolling() {
  setInterval(() => {
    refreshPollTicks++;
    const el = $('#refresh-status');
    if (el && !/^refreshing/.test(el.textContent || '')) loadRefreshStatus();
    if (refreshPollTicks % 5 === 0) checkNewVersion();
  }, 60 * 1000);
  setTimeout(checkNewVersion, 15 * 1000);
}

async function loadRefreshStatus() {
  try {
    const s = await api('/api/refresh-status');
    const el = $('#refresh-status');
    if (!el) return;
    if (s.lastRefreshedAt) {
      el.textContent = `refreshed ${timeAgo(s.lastRefreshedAt)}`;
      el.title = 'last price refresh: ' + s.lastRefreshedAt;
    } else {
      el.textContent = 'never refreshed';
      el.title = '';
    }
  } catch (_) {
    // silent
  }
}

function timeAgo(iso) {
  const t = new Date(iso).getTime();
  const seconds = Math.floor((Date.now() - t) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

async function onRefresh() {
  const btn = $('#refresh');
  const stat = $('#refresh-status');
  btn.disabled = true;
  if (stat) stat.textContent = 'refreshing…';
  try {
    const result = await api('/api/refresh', { method: 'POST' });
    // Invalidate cached data so the next tab load refetches.
    state.stocks = null;
    state.crypto = null;
    if (stat) {
      const ok = `${result.stocksUpdated}/${result.stocksAttempted} stocks, ${result.cryptoUpdated}/${result.cryptoAttempted} crypto`;
      stat.textContent = `${ok} · ${result.tookMs}ms`;
    }
    loadActiveTab();
  } catch (err) {
    if (stat) stat.textContent = `error: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

function switchTab(tab) {
  // "Macro Regime & Sector Rotation" is now the last sub-tab of Macro & Markets; the old id still lands there.
  state.macroWant = null;
  if (tab === 'sector-rotation') { tab = 'macro-markets'; state.macroWant = 'regime'; }
  state.tab = tab;
  // Spec 10 — clicking any top-level tab leaves the per-holding detail
  // page if one was open.
  state.holdingDetail = null;
  for (const el of document.querySelectorAll('.tab')) {
    el.classList.toggle('active', el.dataset.tab === tab);
  }
  loadActiveTab();
}

// Spec 10 — open the per-holding detail page.
function openHoldingDetail(kind, id) {
  state.holdingDetail = { kind, id };
  loadActiveTab();
}

async function loadActiveTab() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading…</div>';
  try {
    // Spec 10 — per-holding detail page takes over the content area when
    // state.holdingDetail is set. Tab bar stays visible; clicking another
    // tab clears holdingDetail.
    if (state.holdingDetail) {
      await renderHoldingDetail(state.holdingDetail);
      return;
    }
    if (state.tab === 'summary') {
      await renderSummary();
      if (!state.demo) injectNexusSummaryCard();
    } else if (state.tab === 'stocks') {
      if (state.stocks == null) {
        const res = await api('/api/holdings/stocks');
        state.stocks = res.holdings || [];
      }
      renderStocks();
    } else if (state.tab === 'crypto') {
      if (state.crypto == null) {
        const res = await api('/api/holdings/crypto');
        state.crypto = res.holdings || [];
      }
      renderCrypto();
    } else if (state.tab === 'crypto-indicators') {
      // Composite (the existing page, unchanged) plus the shadow Price & Risk and On-chain sub-tabs.
      await renderCryptoHost(content, { composite: (body) => renderCryptoIndicators(body) });
    } else if (state.tab === 'crypto-theses') {
      await renderCryptoTheses();
    } else if (state.tab === 'signals') {
      await renderSignals();
    } else if (state.tab === 'performance') {
      await renderPerformance();
    } else if (state.tab === 'screener') {
      await renderScreener();
    } else if (state.tab === 'macro-markets') {
      await renderMacroHost(content, { regime: (body) => renderSectorRotation(body), want: state.macroWant });
      state.macroWant = null;
    } else if (state.tab === 'nexus') {
      await renderNexus();
    } else if (state.tab === 'scorecards') {
      await renderScorecards();
    } else if (state.tab === 'theses') {
      await renderTheses();
    } else if (state.tab === 'watchlist') {
      await renderWatchlist();
    } else if (state.tab === 'heatmap') {
      await renderHeatmap();
    } else if (state.tab === 'news') {
      await renderNews('market');
    } else if (state.tab === 'crypto-news') {
      await renderNews('crypto');
    } else if (state.tab === 'video-digest') {
      await renderVideoDigest();
    } else if (state.tab === 'registry') {
      await renderRegistry();
    } else if (state.tab === 'settings') {
      await renderSettings();
    }
  } catch (err) {
    content.innerHTML = `<div class="empty">
      <div class="loss">error: ${escapeHTML(err.message)}</div>
    </div>`;
  }
}

// ---------- summary -----------------------------------------------------

// ---------- SC-28 Registry / Document-Control --------------------------
// Read-only index over the four live source tables (/api/registry). One pull
// per tab open; all grouping, sort, filter and search happen here in the
// browser (D28.12). Re-fetched on every open so a source edit shows on the
// next load with no sync step. Never mutates any source.

let _registryData = null;
const _regGroupMeta = [
  { key: 'theses', label: 'Theses' },
  { key: 'scorecards_adapters', label: 'Scorecards & Adapters' },
  { key: 'framework', label: 'Framework & Governance' },
];
const _regFilter = { assetClass: 'all', status: 'all', hideSuperseded: false, search: '' };
const _regSort = {};

function regBadge(status) {
  const map = {
    locked:         { cls: 'reg-badge reg-locked',     icon: '\u{1F512}', label: 'Locked' },
    draft:          { cls: 'reg-badge reg-draft',      icon: '⚠',    label: 'Draft' },
    'needs-review': { cls: 'reg-badge reg-review',     icon: '\u{1F504}', label: 'Needs-review' },
    superseded:     { cls: 'reg-badge reg-superseded', icon: '↩',    label: 'Superseded' },
  };
  const m = map[status] || { cls: 'reg-badge', icon: '', label: status || '—' };
  return `<span class="${m.cls}">${m.icon} ${escapeHTML(m.label)}</span>`;
}

function regFmt(v) { return (v === null || v === undefined || v === '') ? '<span class="dim">—</span>' : escapeHTML(String(v)); }

// ---------------------------------------------------------------------------
// SC-43 P1 — Video Digest tab (text-only; frame gallery is P2).
// Digests of Jordi Visser + Benjamin Cowen weekly videos, extracted from the
// transcript via the internal/llm governor. Context only — never a scoring input
// (D6). suggested_regime / regime_read are not in the API response and are not
// rendered (P3, D7). Demo mode: universe-only, enforced server-side.

let _vdSource = 'all';

function vdClock(t) {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(sec).padStart(2, '0')}`;
}

function vdTsLink(d, t) {
  if (t == null) return '';
  const href = `https://www.youtube.com/watch?v=${encodeURIComponent(d.videoId)}&t=${t}s`;
  return `<a class="vd-ts" href="${href}" target="_blank" rel="noopener" title="Open at ${vdClock(t)}">${vdClock(t)}</a>`;
}

const VD_STANCE = { bullish: 'gain', bearish: 'loss', watching: 'vd-watching', neutral: 'dim' };

const VD_SNAPSHOT_LABELS = [
  ['riskIndicatorBand', 'Risk indicator'],
  ['btcVs200dma', 'BTC vs 200DMA'],
  ['mvrvZBand', 'MVRV-Z'],
  ['cyclePhase', 'Cycle phase'],
  ['macroCpiPrint', 'CPI'],
  ['macroFedPosture', 'Fed posture'],
  ['macroRecessionFlag', 'Recession'],
];

function vdSnapshot(sn) {
  if (!sn) return '';
  // Only non-null fields — the P2 frame-OCR fields are legitimately empty until then.
  const rows = VD_SNAPSHOT_LABELS
    .filter(([k]) => sn[k] !== null && sn[k] !== undefined)
    .map(([k, label]) => {
      let v = sn[k];
      if (typeof v === 'boolean') v = v ? 'likely / under way' : 'not expected';
      return `<div class="vd-snap-row"><span class="dim">${label}</span><span>${escapeHTML(String(v))}</span></div>`;
    });
  if (!rows.length) return '';
  const conf = sn.confidence ? ` <span class="dim">· confidence: ${escapeHTML(sn.confidence)}</span>` : '';
  return `<div class="vd-section"><div class="vd-h">Weekly snapshot${conf}</div><div class="vd-snap">${rows.join('')}</div></div>`;
}

// SC-53 — the v5 items of a digest (every claim, prediction, level and indicator he states), each with
// the grounding gate's flag. Flags are information for Fin, not filters: only "invented" and "name
// mapping" items are kept out of any signal. Chart-only numbers are "from chart, unverified".
const VD_CLASS_LABEL = {
  grounded: '',
  wrong_place: 'cited at the wrong place',
  far: 'in the transcript, but far from the cited place',
  invented: 'not in the transcript — kept out of signals',
  name_mapping: 'name does not match the ticker — kept out of signals',
};
const VD_BLOCK_LABEL = {
  causal_claims: 'Causal claims', analogues: 'Analogues', seasonality: 'Seasonality', key_levels: 'Key levels',
  indicators_cited: 'Indicators cited', tickers_named: 'Tickers named', predictions: 'Predictions', self_corrections: 'Self-corrections',
};

function vdItemsToggle(d) {
  const it = d.items;
  if (!it || !it.items) return '';
  const c = it.counts || {};
  const bad = (c.wrong_place || 0) + (c.far || 0) + (c.invented || 0) + (c.name_mapping || 0);
  return `<details class="vd-items" data-vd-items="${d.id}">
    <summary>Items (v5): ${it.items} <span class="dim">· ${c.grounded || 0} grounded${bad ? ` · ${bad} flagged` : ''}</span></summary>
    <div class="vd-items-body dim">loading…</div></details>`;
}

function vdItemText(it) {
  const f = it.fields || {};
  const j = (...xs) => xs.filter((x) => x != null && x !== '').join(' · ');
  switch (it.block) {
    case 'causal_claims': return `${f.cause || ''} → ${f.effect || ''}` + (j(f.direction, f.horizon, f.confidence_wording) ? ` (${j(f.direction, f.horizon, f.confidence_wording)})` : '');
    case 'analogues': return `${f.then || ''} → ${f.now || ''}: ${f.point || ''}`;
    case 'seasonality': return j(f.pattern, f.asset);
    case 'key_levels': return `${f.asset || ''} ${f.level || ''} (${f.role || ''})` + (f.invalidation ? ` · invalidated by ${f.invalidation}` : '');
    case 'indicators_cited': return `${f.name || ''}: ${f.reading || '—'}`;
    case 'tickers_named': return `${f.name || ''}${it.resolution && it.resolution.status === 'resolved' ? ` (${it.resolution.ticker})` : (f.ticker ? ` (${f.ticker}?)` : '')} · ${f.stance || ''}`;
    case 'predictions': return `${f.claim || ''}` + (j(f.direction, f.horizon, f.condition ? 'if ' + f.condition : '') ? ` (${j(f.direction, f.horizon, f.condition ? 'if ' + f.condition : '')})` : '');
    default: return f.what || '';
  }
}

function vdItemRow(d, it) {
  const flags = [];
  if (VD_CLASS_LABEL[it.class]) flags.push(`<span class="vd-flag vd-flag-${it.class}">${VD_CLASS_LABEL[it.class]}</span>`);
  if ((it.issues || []).length) flags.push(`<span class="dim vd-flag-detail">${it.issues.map((x) => escapeHTML(x.type + ': ' + x.detail + (x.scope ? ' (' + x.scope + ')' : ''))).join('; ')}</span>`);
  if ((it.chartUnverified || []).length) flags.push(`<span class="vd-flag vd-flag-chart">from chart, unverified: ${escapeHTML(it.chartUnverified.join(', '))}</span>`);
  const res = it.resolution;
  if (res && res.status === 'unresolved') flags.push(`<span class="vd-flag vd-flag-unres">ticker unresolved${res.modelTicker ? ' (model said ' + escapeHTML(res.modelTicker) + ', unverified)' : ''}</span>`);
  if (res && res.status === 'proxy') flags.push(`<span class="vd-flag vd-flag-chart">proxy: ${escapeHTML(res.ticker)} (display only)</span>`);
  if (res && res.status === 'not_listed') flags.push(`<span class="vd-flag vd-flag-chart">not a listed company</span>`);
  if (res && res.conflict) flags.push(`<span class="vd-flag vd-flag-wrong_place">lookup says ${escapeHTML(res.ticker)}, model said ${escapeHTML(res.modelTicker)}</span>`);
  if (it.direction && it.direction.verdict === 'contradicts') flags.push(`<span class="vd-flag vd-flag-dir">direction flag: the speaker's net view — ${escapeHTML(it.direction.speakerView || '')}</span>`);
  const at = it.refStart != null ? vdTsLink(d, it.refStart) : '';
  return `<li class="vd-item vd-item-${it.class}"><span class="vd-item-text">${escapeHTML(vdItemText(it))}</span> ${at}
    ${flags.length ? `<div class="vd-item-flags">${flags.join(' ')}</div>` : ''}
    ${it.passage ? `<details class="vd-passage"><summary class="dim">cited passage</summary><div class="dim">${escapeHTML(it.passage)}</div></details>` : ''}</li>`;
}

function vdItemsHTML(d, v) {
  if (!v || !v.run) return '<span class="dim">No v5 items for this digest.</span>';
  const byBlock = {};
  for (const it of v.items) (byBlock[it.block] = byBlock[it.block] || []).push(it);
  const c = v.run.counts || {};
  const head = `<div class="dim vd-items-head">${v.run.items} items · ${Object.keys(c).map((k) => `${c[k]} ${k.replace('_', ' ')}`).join(' · ')} · ${v.run.model} · $${(v.run.costUsd + v.run.directionCostUsd).toFixed(4)}${v.run.chunks > 1 ? ' · read in ' + v.run.chunks + ' chunks' : ''}</div>`;
  const blocks = Object.keys(VD_BLOCK_LABEL).filter((b) => byBlock[b]).map((b) =>
    `<div class="vd-section"><div class="vd-h">${VD_BLOCK_LABEL[b]} <span class="dim">· ${byBlock[b].length}</span></div>
       <ul class="vd-list vd-item-list">${byBlock[b].map((it) => vdItemRow(d, it)).join('')}</ul></div>`).join('');
  return head + blocks;
}

// SC-54 — what the vision model read off the chart frames. Values are "from chart, unverified" and
// never feed a signal; a skipped pass says why ("frames skipped").
function vdFramesToggle(d) {
  if (!d.frameCount) return '';
  return `<details class="vd-items" data-vd-frames="${d.id}">
    <summary>Chart reads <span class="dim">· ${d.frameCount} frames · from chart, unverified</span></summary>
    <div class="vd-items-body dim">loading…</div></details>`;
}

function vdFramesHTML(v) {
  const run = v.run;
  let head = '<div class="dim vd-items-head">Not read yet.</div>';
  if (run) {
    const when = new Date(run.runAt * 1000).toLocaleDateString();
    head = `<div class="dim vd-items-head">${run.status}${run.reason ? ' — ' + escapeHTML(run.reason) : ''} · ${run.frames} frames · ${run.reads} reads · ${run.model} · $${run.costUsd.toFixed(4)} · ${when}</div>`;
  }
  if (!v.reads.length) return head;
  const rows = v.reads.map((r) => `<tr>
    <td>${r.frameId ? `<a href="/api/video-frame/${r.frameId}" target="_blank" rel="noopener"><img class="vd-thumb" loading="lazy" src="/api/video-frame/${r.frameId}" alt="frame at ${r.tsSec}s"></a>` : ''}</td>
    <td class="num">${vdClock(r.tsSec)}</td><td>${escapeHTML(r.series)}</td>
    <td>${escapeHTML(r.values)} <span class="vd-flag vd-flag-chart">from chart, unverified</span></td>
    <td class="dim">${escapeHTML(r.confidence)} · ${escapeHTML(r.model)}</td></tr>`).join('');
  return head + `<table class="vd-table"><thead><tr><th></th><th>Time</th><th>Chart</th><th>Read</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
}

function vdWireFrames(root) {
  root.querySelectorAll('details[data-vd-frames]').forEach((el) => {
    el.addEventListener('toggle', async () => {
      if (!el.open || el.dataset.loaded) return;
      el.dataset.loaded = '1';
      const body = el.querySelector('.vd-items-body');
      try {
        const v = await api(`/api/video-digest/${el.dataset.vdFrames}/frames`);
        body.classList.remove('dim');
        body.innerHTML = vdFramesHTML(v);
      } catch (err) {
        body.textContent = 'Could not load chart reads: ' + err.message;
        delete el.dataset.loaded;
      }
    });
  });
}

function vdWireItems(root, ds) {
  vdWireFrames(root);
  root.querySelectorAll('details.vd-items').forEach((el) => {
    el.addEventListener('toggle', async () => {
      if (!el.open || el.dataset.loaded) return;
      el.dataset.loaded = '1';
      const id = Number(el.dataset.vdItems);
      const d = ds.find((x) => x.id === id);
      const body = el.querySelector('.vd-items-body');
      try {
        const v = await api(`/api/video-digest/${id}/items`);
        body.classList.remove('dim');
        body.innerHTML = vdItemsHTML(d, v);
      } catch (err) {
        body.textContent = 'Could not load items: ' + err.message;
        delete el.dataset.loaded;
      }
    });
  });
}

function vdCard(d) {
  const mins = d.durationSec ? `${Math.round(d.durationSec / 60)} min` : '';
  const flag = d.source === 'cowen' && d.isFlagship ? '<span class="vd-badge">flagship</span>' : '';
  const themes = (d.themes || []).map((t) => `<span class="vd-theme">${escapeHTML(t)}</span>`).join('');
  const changes = (d.themeChanges || []).length
    ? `<div class="vd-section"><div class="vd-h">Changes vs prior week${d.priorTitle ? ` <span class="dim">· vs “${escapeHTML(d.priorTitle)}”</span>` : ''}</div>
         <ul class="vd-list">${d.themeChanges.map((c) => `<li>${escapeHTML(c)}</li>`).join('')}</ul></div>`
    : '';
  const mentions = (d.mentions || []).length
    ? `<div class="vd-section"><div class="vd-h">Mentions</div><div class="vd-table-wrap"><table class="vd-table">
         <thead><tr><th>Name</th><th>Type</th><th>Stance</th><th>Context</th><th>At</th></tr></thead><tbody>
         ${d.mentions.map((m) => `<tr>
             <td class="vd-name">${escapeHTML(m.name)}</td>
             <td class="dim">${escapeHTML(m.type || '—')}</td>
             <td class="${VD_STANCE[m.stance] || 'dim'}">${escapeHTML(m.stance || '—')}</td>
             <td>${escapeHTML(m.context || '')}</td>
             <td>${vdTsLink(d, m.tsSec)}</td></tr>`).join('')}
         </tbody></table></div></div>`
    : '';
  const quotes = (d.quotes || []).length
    ? `<div class="vd-section"><div class="vd-h">Notable quotes</div>
         ${d.quotes.map((q) => `<blockquote class="vd-quote">“${escapeHTML(q.text)}” ${vdTsLink(d, q.tsSec)}</blockquote>`).join('')}</div>`
    : '';
  return `<article class="vd-card">
    <div class="vd-card-head">
      <span class="vd-src vd-src-${d.source}">${escapeHTML(d.sourceName)}</span>
      <a class="vd-title" href="https://www.youtube.com/watch?v=${encodeURIComponent(d.videoId)}" target="_blank" rel="noopener">${escapeHTML(d.title)}</a>
      ${flag}
      <span class="dim vd-meta">${escapeHTML(d.publishedAt)}${mins ? ' · ' + mins : ''}${d.frameCount ? ` · ${d.frameCount} frames` : ''}</span>
    </div>
    ${d.executiveSummary ? `<p class="vd-summary">${escapeHTML(d.executiveSummary)}</p>` : '<p class="dim">No summary extracted.</p>'}
    ${themes ? `<div class="vd-themes">${themes}</div>` : ''}
    ${changes}
    ${d.source === 'cowen' ? vdSnapshot(d.snapshot) : ''}
    ${mentions}
    ${quotes}
    ${vdItemsToggle(d)}
    ${vdFramesToggle(d)}
  </article>`;
}

async function renderVideoDigest() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading…</div>';
  const r = await api('/api/video-digest?source=' + encodeURIComponent(_vdSource));
  const ds = r.digests || [];
  const chips = [['all', 'Both'], ['jordi', 'Jordi Visser'], ['cowen', 'Benjamin Cowen']]
    .map(([k, label]) => `<button class="vd-chip ${_vdSource === k ? 'active' : ''}" data-vdsrc="${k}">${label}</button>`).join('');
  content.innerHTML = `
    <div class="vd-tab">
      <div class="vd-header">
        <h2 class="vd-heading">Video Digest <span class="dim">· Jordi Visser + Benjamin Cowen</span></h2>
        <p class="dim vd-note">One LLM digest per weekly video, extracted from the transcript only. Context — never a scoring input. Personal use; not investment advice.</p>
      </div>
      <div class="vd-toolbar">
        <div class="vd-chips">${chips}</div>
        ${state.demo ? '' : `<button class="vd-ingest" id="vd-ingest" ${r.sweepRunning ? 'disabled' : ''}>${r.sweepRunning ? 'Ingest running…' : 'Ingest new packages'}</button>`}
      </div>
      ${ds.length ? ds.map(vdCard).join('') : '<div class="empty">No digests yet. New packages are ingested daily at 09:15 UTC.</div>'}
    </div>`;
  content.querySelectorAll('[data-vdsrc]').forEach((b) => b.addEventListener('click', () => {
    _vdSource = b.dataset.vdsrc;
    renderVideoDigest();
  }));
  vdWireItems(content, ds);
  const btn = $('#vd-ingest');
  if (btn) btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Starting…';
    try {
      const res = await api('/api/video-digest/ingest', { method: 'POST', body: '{}' });
      btn.textContent = res.started ? 'Ingest running — refresh in a few minutes' : (res.reason || 'Already running');
    } catch (err) {
      btn.textContent = 'Failed: ' + err.message;
    }
  });
}

async function renderRegistry() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading…</div>';
  const r = await api('/api/registry');
  _registryData = r.artifacts || [];
  content.innerHTML = `
    <div class="registry-tab">
      <div class="reg-header">
        <h2 class="reg-title">Registry <span class="dim reg-sub">· Document Control</span></h2>
        <p class="reg-note">Read-only index of every controlled artifact, read live from source at load — never a copy. Edit at source; it reflects here on the next load.</p>
      </div>
      <div id="reg-strip" class="reg-strip"></div>
      <div class="reg-toolbar">
        <label class="reg-ctl">Asset class
          <select id="reg-asset">
            <option value="all">All</option><option value="stock">Stock</option>
            <option value="crypto">Crypto</option><option value="cross-asset">Cross-asset</option>
          </select>
        </label>
        <label class="reg-ctl">Status
          <select id="reg-status">
            <option value="all">All</option><option value="locked">Locked</option>
            <option value="needs-review">Needs-review</option><option value="draft">Draft</option>
            <option value="superseded">Superseded</option>
          </select>
        </label>
        <label class="reg-ctl reg-check"><input type="checkbox" id="reg-hide-sup"> Hide superseded</label>
        <input type="search" id="reg-search" class="reg-search" placeholder="Search artifact…">
      </div>
      <div id="reg-groups"></div>
    </div>`;
  $('#reg-asset').addEventListener('change', e => { _regFilter.assetClass = e.target.value; regRender(); });
  $('#reg-status').addEventListener('change', e => { _regFilter.status = e.target.value; regRender(); });
  $('#reg-hide-sup').addEventListener('change', e => { _regFilter.hideSuperseded = e.target.checked; regRender(); });
  $('#reg-search').addEventListener('input', e => { _regFilter.search = e.target.value.trim().toLowerCase(); regRender(); });
  $('#reg-groups').addEventListener('click', e => {
    const th = e.target.closest('[data-sortkey]');
    if (!th) return;
    const grp = th.closest('[data-group]').getAttribute('data-group');
    const key = th.getAttribute('data-sortkey');
    const cur = _regSort[grp] || { key: 'lastUpdated', dir: 'desc' };
    _regSort[grp] = { key, dir: (cur.key === key && cur.dir === 'desc') ? 'asc' : 'desc' };
    regRender();
  });
  regRender();
}

function regFilteredRows() {
  const f = _regFilter;
  return _registryData.filter(a => {
    if (f.hideSuperseded && a.status === 'superseded') return false;
    if (f.assetClass !== 'all' && a.assetClass !== f.assetClass) return false;
    if (f.status !== 'all' && a.status !== f.status) return false;
    if (f.search) {
      const hay = (a.artifact + ' ' + (a.name || '')).toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    return true;
  });
}

function regSortRows(rows, grp) {
  const s = _regSort[grp] || { key: 'lastUpdated', dir: 'desc' };
  const dir = s.dir === 'asc' ? 1 : -1;
  const val = (a) => {
    switch (s.key) {
      case 'artifact': return (a.artifact || '').toLowerCase();
      case 'assetClass': return a.assetClass || '';
      case 'version': return a.version || '';
      case 'status': return a.status || '';
      case 'score': return a.score == null ? -1 : a.score;
      default: return a.lastUpdated || '';
    }
  };
  return rows.slice().sort((a, b) => {
    const va = val(a), vb = val(b);
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return (a.artifact || '').localeCompare(b.artifact || '');
  });
}

function regRender() {
  const all = _registryData || [];
  const byStatus = {};
  for (const a of all) byStatus[a.status] = (byStatus[a.status] || 0) + 1;
  const stripParts = [`<strong>${all.length}</strong> artifacts`];
  for (const st of ['locked', 'needs-review', 'draft', 'superseded']) {
    if (byStatus[st]) stripParts.push(`${regBadge(st)} ${byStatus[st]}`);
  }
  const strip = $('#reg-strip');
  if (strip) strip.innerHTML = stripParts.join('<span class="reg-dot">·</span>');

  const rows = regFilteredRows();
  let html = '';
  for (const g of _regGroupMeta) {
    const grows = regSortRows(rows.filter(a => a.group === g.key), g.key);
    const total = all.filter(a => a.group === g.key).length;
    html += regGroupTable(g, grows, total);
  }
  const groupsEl = $('#reg-groups');
  if (groupsEl) groupsEl.innerHTML = html || '<div class="empty dim">No artifacts match the current filters.</div>';
}

function regGroupTable(g, rows, total) {
  const s = _regSort[g.key] || { key: 'lastUpdated', dir: 'desc' };
  const arrow = (k) => s.key === k ? (s.dir === 'asc' ? ' ▲' : ' ▼') : '';
  const th = (k, label) => `<th data-sortkey="${k}" class="reg-th reg-th-sort">${label}${arrow(k)}</th>`;
  let extraHead = '';
  if (g.key === 'theses') extraHead = th('score', 'Score') + '<th class="reg-th">Band</th><th class="reg-th">Next review</th><th class="reg-th">GitHub</th>';
  else if (g.key === 'scorecards_adapters') extraHead = '<th class="reg-th">Scorecard type</th>';
  const head = `<tr>${th('artifact', 'Artifact')}${th('assetClass', 'Asset class')}${th('version', 'Version')}${th('status', 'Status')}${th('lastUpdated', 'Last updated')}<th class="reg-th">Source</th>${extraHead}</tr>`;
  const colspan = g.key === 'theses' ? 10 : (g.key === 'scorecards_adapters' ? 7 : 6);
  const body = rows.map(a => {
    const rowCls = a.status === 'superseded' ? ' class="reg-row-superseded"' : '';
    let extra = '';
    if (g.key === 'theses') {
      const score = a.score == null ? '<span class="dim">—</span>' : `${a.score}/${a.maxScore}`;
      const gh = a.githubUrl ? `<a href="${escapeHTML(a.githubUrl)}" target="_blank" rel="noopener">link ↗</a>` : '<span class="dim">—</span>';
      extra = `<td>${score}</td><td>${a.band ? escapeHTML(a.band) : '<span class="dim">—</span>'}</td><td>${regFmt(a.nextReview)}</td><td>${gh}</td>`;
    } else if (g.key === 'scorecards_adapters') {
      extra = `<td>${regFmt(a.scorecardType)}</td>`;
    }
    return `<tr${rowCls}><td class="reg-artifact">${escapeHTML(a.artifact)}${a.name ? ` <span class="dim">${escapeHTML(a.name)}</span>` : ''}</td><td>${escapeHTML(a.assetClass)}</td><td>${regFmt(a.version)}</td><td>${regBadge(a.status)}</td><td>${regFmt(a.lastUpdated)}</td><td><code class="reg-src">${escapeHTML(a.source)}</code></td>${extra}</tr>`;
  }).join('');
  const count = rows.length === total ? `${total}` : `${rows.length} / ${total}`;
  return `<section class="reg-group" data-group="${g.key}"><h3 class="reg-group-h">${escapeHTML(g.label)} <span class="dim reg-count">${count}</span></h3><div class="reg-table-wrap"><table class="reg-table"><thead>${head}</thead><tbody>${body || `<tr><td colspan="${colspan}" class="dim" style="text-align:center">— none —</td></tr>`}</tbody></table></div></section>`;
}

async function renderSummary() {
  const content = $('#content');
  let s;
  try {
    s = await api('/api/summary');
    state.summary = s;
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">summary failed: ${escapeHTML(err.message)}</div></div>`;
    return;
  }

  const k = s.kpis;

  // USD/EUR toggle (Spec 2 D4). Cookie-backed; reload re-renders with FX.
  const currency = s.currency || 'USD';
  const toggle = `
    <div class="currency-toggle" role="tablist" aria-label="Display currency">
      <button class="ct-btn ${currency === 'USD' ? 'active' : ''}" data-ccy="USD" role="tab">USD</button>
      <button class="ct-btn ${currency === 'EUR' ? 'active' : ''}" data-ccy="EUR" role="tab">EUR</button>
    </div>
  `;

  // SC-22 — Demo / Privacy mode toggle. Server-side: flipping it re-fetches
  // every figure as synthetic, so real numbers never reach the browser.
  const demoOn = !!s.demo;
  const demoToggle = `
    <button class="demo-toggle ${demoOn ? 'active' : ''}" id="demo-toggle"
      role="switch" aria-checked="${demoOn}"
      title="Show FT to others without exposing real position sizes, values or P&amp;L. All numbers become synthetic for a ~£30k demo book.">
      ${demoOn ? '🔒 Demo Mode — values masked' : '🔓 Demo Mode'}
    </button>`;
  const controlsRow = `<div class="summary-controls">${toggle}${demoToggle}</div>`;

  // KPI cards — render even when valued=false (em-dashes), to keep layout stable.
  // flashId + flashVal attach a data-flash hook the flashOnRender helper reads
  // to apply .flash-up / .flash-down (Spec 2 D7) when the underlying number
  // changes between renders.
  function kpiCard(label, value, sub, tone, flashId, flashVal) {
    const flashAttrs = flashId
      ? ` data-flash-id="${flashId}" data-flash-value="${Number.isFinite(flashVal) ? flashVal : ''}"`
      : '';
    return `
      <div class="kpi-card">
        <div class="kpi-label">${label}</div>
        <div class="kpi-value num ${tone || ''}"${flashAttrs}>${value}</div>
        ${sub ? `<div class="kpi-sub num">${sub}</div>` : '<div class="kpi-sub">&nbsp;</div>'}
      </div>
    `;
  }

  const valueStr  = k.valued ? formatMoney(k.totalValue) : '—';
  const investedStr = formatMoney(k.totalInvested);
  const pnlTone = k.totalPnl > 0 ? 'gain' : k.totalPnl < 0 ? 'loss' : '';
  const pnlStr  = k.valued && Number.isFinite(k.totalPnl) ? `${k.totalPnl >= 0 ? '+' : '-'}${formatMoney(Math.abs(k.totalPnl))}` : '—';
  const pnlPctStr = k.totalPnlPct != null ? `${k.totalPnlPct >= 0 ? '+' : ''}${k.totalPnlPct.toFixed(2)}%` : '—';
  const todayTone = k.todayChange > 0 ? 'gain' : k.todayChange < 0 ? 'loss' : '';
  const todayStr = k.valued ? `${k.todayChange >= 0 ? '+' : '-'}${formatMoney(Math.abs(k.todayChange))}` : '—';
  const todayPctStr = k.todayChangePct != null ? `${k.todayChangePct >= 0 ? '+' : ''}${k.todayChangePct.toFixed(2)}%` : '';

  // Spec 12 D2 — cash KPI is now editable. Click anywhere on the card to
  // open the inline edit modal. Displayed value comes from /api/summary
  // (already currency-adjusted server-side).
  const cashValue = k.cash != null ? Number(k.cash) : 0;
  const cashStr = cashValue > 0 ? formatMoney(cashValue) : '—';
  // FT-142 — the cash is eToro cash (Trading available + eToro Money) while it is fresh; the manual entry is the fallback.
  const cashFromEtoro = k.cashSource === 'etoro';
  let cashSub = cashValue > 0
    ? '<span class="dim">click to edit</span>'
    : '<span class="dim">click to set</span>';
  let cashTitle = 'Click to edit cash balance';
  if (cashFromEtoro) {
    const asOf = k.cashAsOf ? new Date(k.cashAsOf).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const parts = (k.cashComponents || []).map((c) => (c.name === 'money_cash' ? 'eToro Money' : 'Trading') + ' ' + formatMoney(c.usd) + (c.stale ? ' (stale, not counted)' : ''));
    cashSub = `<span class="dim">eToro cash${asOf ? ' · ' + escapeHTML(asOf) : ''}${k.cashComponents && k.cashComponents.length === 1 ? ' · Trading only' : ''}</span>`;
    cashTitle = parts.join(' + ') + ' — the manual balance is only a fallback. Click to edit it.';
  } else if (k.cashSource === 'manual' && cashValue > 0) {
    cashSub = '<span class="dim">manual · click to edit</span>';
  }
  const cashCard = `
    <div class="kpi-card kpi-cash-clickable" id="kpi-cash" role="button" tabindex="0" title="${escapeHTML(cashTitle)}">
      <div class="kpi-label">Cash</div>
      <div class="kpi-value num">${cashStr}</div>
      <div class="kpi-sub">${cashSub}</div>
    </div>
  `;

  const kpiRow = `
    <div class="kpi-row">
      ${kpiCard('Total Value',     valueStr,                          `invested ${investedStr}`,         '',         'kpi-total-value', k.totalValue)}
      ${kpiCard('Total P&amp;L',   pnlStr,                            pnlPctStr,                          pnlTone,    'kpi-total-pnl',   k.totalPnl)}
      ${kpiCard('Today\'s Change', todayStr,                          todayPctStr,                        todayTone,  'kpi-today',       k.todayChange)}
      ${cashCard}
    </div>
  `;

  // Three donuts side by side
  function donutCard(title, svg, legend) {
    const legendHTML = (legend || []).map(row => `
      <li>
        <span class="legend-dot" style="background:${row.color}"></span>
        <span class="legend-label">${escapeHTML(row.label)}</span>
        <span class="legend-value num">${escapeHTML(row.valueStr)}</span>
        ${row.pct != null ? `<span class="legend-pct num dim">${row.pct.toFixed(1)}%</span>` : ''}
      </li>
    `).join('');
    return `
      <div class="donut-card">
        <div class="donut-title">${title}</div>
        <div class="donut-svg">${svg}</div>
        <ul class="donut-legend">${legendHTML}</ul>
      </div>
    `;
  }

  const donutRow = `
    <div class="donut-row">
      ${donutCard('Asset class',     s.donuts.assetClass,     s.legends.assetClass)}
      ${donutCard('Crypto core / alt', s.donuts.cryptoCoreAlt, s.legends.cryptoCoreAlt)}
      ${donutCard('Stocks by sector', s.donuts.stocksBySector, s.legends.stocksBySector)}
    </div>
  `;

  // Spec 9b D7+D8: bottleneck (stocks) + phase (crypto) donuts. Each only
  // renders if at least 50% of the relevant holdings have a tag set.
  const tagDonuts = renderTagDonuts(s);

  const footer = `
    <p class="dim" style="font-size:0.78rem; margin-top:1.5rem">
      ${s.counts.stocks} stock${s.counts.stocks === 1 ? '' : 's'} ·
      ${s.counts.crypto} crypto holding${s.counts.crypto === 1 ? '' : 's'} ·
      FX EUR→USD ${Number(s.fxEURUSD).toFixed(4)} ·
      as of ${new Date(s.asOf).toLocaleString()}
    </p>
  `;

  // Spec 4 D8: stale-score nudge — counts holdings with no score or score
  // older than 90 days. Fetched lazily; if the user hasn't visited Stocks/
  // Crypto yet, we pull fresh lists in the background.
  const staleBanner = `<div id="stale-score-banner"></div>`;
  // SC-02 — the Spec 11 D6 thesis_notes "no notes in 90+ days" nudge is
  // retired (Fin doesn't use Add-Note). The panel is hidden; the code path
  // (updateStaleThesisBanner / /api/notes/stale) is intentionally kept.

  // SC-26 — the eToro performance history panel moved to the Performance tab
  // (its new home as the primary surface). Removed from Summary to leave exactly
  // one Performance surface (AC9 / S-26e). renderEtoroPerformance now mounts on
  // the Performance tab instead.
  content.innerHTML = staleBanner + controlsRow + kpiRow + donutRow + tagDonuts + footer;

  // SC-22 — keep the persistent indicator in sync with the server flag.
  updateDemoIndicator(demoOn);

  // Wire currency toggle clicks
  for (const btn of document.querySelectorAll('.ct-btn')) {
    btn.addEventListener('click', () => {
      const ccy = btn.dataset.ccy;
      document.cookie = `display_currency=${ccy}; path=/; SameSite=Lax; max-age=2592000`;
      renderSummary();
    });
  }

  // SC-22 — wire the Demo mode toggle. Persists server-side (preference, not a
  // URL param) so the masking is applied on every subsequent data request.
  const demoBtn = document.getElementById('demo-toggle');
  if (demoBtn) {
    demoBtn.addEventListener('click', async () => {
      const next = demoOn ? 'off' : 'on';
      demoBtn.disabled = true;
      try {
        await api('/api/preferences/demo_mode', {
          method: 'PUT',
          body: JSON.stringify({ value: next }),
        });
      } catch (err) {
        demoBtn.disabled = false;
        alert('Could not toggle demo mode: ' + err.message);
        return;
      }
      // Invalidate every cache that holds (now-stale) figures so the next
      // render pulls masked/real data fresh from the server.
      state.summary = null;
      state.stocks = null;
      state.crypto = null;
      updateDemoIndicator(next === 'on');
      loadActiveTab(); // SC-36.3 hardening: re-render current tab (was: always Summary)
    });
  }

  // Flash any KPI value that moved since the last render (Spec 2 D7).
  flashOnRender();

  // SC-02 — thesis coverage + freshness nudge (defer to keep render snappy).
  updateStaleScoreBanner();

  // SC-26 — eToro performance history now lives on the Performance tab (its home).
  // No longer rendered here (see renderPerformance).

  // Spec 12 D2 — cash KPI editable. Click + Enter/Space (a11y) both fire.
  const cashEl = document.querySelector('#kpi-cash');
  if (cashEl) {
    const open = () => openCashBalanceModal(s);
    cashEl.addEventListener('click', open);
    cashEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        open();
      }
    });
  }
}

// Spec 12 D2 — minimal modal for cash balance edit. Reads current values
// from /api/summary payload (cashUsd / cashEur) to pre-fill, writes back
// via /api/preferences. On save, invalidates summary state + re-renders.
function openCashBalanceModal(summaryPayload) {
  closeImportModal();
  const k = (summaryPayload && summaryPayload.kpis) || {};
  const ccy = (summaryPayload && summaryPayload.currency) || 'USD';
  // FT-145: the dialog edits the MANUAL fallback; cashUsd/cashEur may carry eToro cash.
  const curUsd = Number(k.cashManualUsd != null ? k.cashManualUsd : (k.cashUsd || 0));
  const curEur = Number(k.cashManualEur != null ? k.cashManualEur : (k.cashEur || 0));
  let cashNote = '';
  if (k.cashSource === 'etoro') {
    cashNote = '<p class="cash-note" style="font-size:0.8rem; margin:0 0 0.6rem"><strong>eToro cash is live.</strong> The Summary shows your eToro cash (Trading available + eToro Money), read from eToro. This manual balance is only a fallback: it is used if the eToro value is more than 48 hours old. Saving it does not change what the Summary shows now.</p>';
  } else if (k.cashSource === 'manual') {
    cashNote = '<p class="cash-note" style="font-size:0.8rem; margin:0 0 0.6rem">eToro cash is not available right now, so this manual balance is what the Summary shows. It switches to your eToro cash automatically when that is available.</p>';
  }
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Set manual cash balance (fallback)</div>
            <div class="desc">Single-row, single-user. Stored separately per currency.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          ${cashNote}
          <form id="cash-form">
            <div class="form-row">
              <label for="cash-ccy">Currency</label>
              <select id="cash-ccy">
                <option value="USD" ${ccy === 'USD' ? 'selected' : ''}>USD</option>
                <option value="EUR" ${ccy === 'EUR' ? 'selected' : ''}>EUR</option>
              </select>
            </div>
            <div class="form-row">
              <label for="cash-amount">Amount</label>
              <input id="cash-amount" type="number" step="0.01" min="0" value="${ccy === 'EUR' ? curEur : curUsd}" />
            </div>
            <p class="dim" style="font-size:0.78rem">Manual fallback: $${curUsd.toFixed(2)} USD · €${curEur.toFixed(2)} EUR. Cash shows as a slice on the Asset Class donut whenever non-zero.</p>
            <div class="error" id="cash-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="cash-cancel">Cancel</button>
          <button class="btn-primary" id="cash-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#cash-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#cash-save').addEventListener('click', async () => {
    const errEl = $('#cash-err'); errEl.textContent = '';
    const v = parseFloat($('#cash-amount').value);
    if (!Number.isFinite(v) || v < 0) { errEl.textContent = 'amount must be ≥ 0'; return; }
    const c = $('#cash-ccy').value;
    const key = c === 'EUR' ? 'cash_balance_eur' : 'cash_balance_usd';
    try {
      await api(`/api/preferences/${key}`, {
        method: 'PUT',
        body: JSON.stringify({ value: String(v) }),
      });
      closeImportModal();
      state.summary = null;
      renderSummary();
    } catch (e) {
      errEl.textContent = e.message;
    }
  });
}

// =============================================================================
// SC-17 — eToro statement performance history (panel under Summary).
// =============================================================================

// View state for the disc/copy strategy toggle. Persisted to localStorage.
// One scope control for the whole tab (year tables AND trade statistics). Saved under a new
// key so a previously saved "all" is dropped once; first load defaults to Discretionary.
let etoroStrategyView = (() => {
  try {
    const v = localStorage.getItem('ft.etoroScope.v2');
    return v === 'copy' || v === 'all' || v === 'discretionary' ? v : 'discretionary';
  } catch (_) { return 'discretionary'; }
})();

// SC-51 Part A — trade statistics view state (scope, year, small-position filter).
const etoroTrade = { year: null, minAmount: 0 }; // scope comes from etoroStrategyView

const TS_DEFS = {
  n: 'Number of closed positions in the selected scope and period (break-even trades included).',
  winRate: 'Winners ÷ all trades. A break-even trade (profit exactly 0) counts in the total, not as a winner.',
  avgWinner: 'Gross profit of winning trades ÷ number of winners.',
  avgLoser: 'Gross loss of losing trades ÷ number of losers (negative).',
  payoff: 'Payoff ratio = average winner ÷ |average loser|.',
  pf: 'Profit factor = gross wins ÷ |gross losses|.',
  exp: 'Expectancy = total P&L ÷ number of trades: what an average trade has returned.',
  hold: 'Median calendar days between open and close (same day = 0). Only positions with a known open date count.',
  best: 'Largest single winning trade.',
  worst: 'Largest single losing trade.',
  top5: 'Share of total P&L made by the five largest winners (can exceed 100% when losses offset). Hidden when total P&L is not positive.',
};

function tsNum(v, f) { return v == null ? '—' : f(v); }
function tsPct(v) { return `${(v * 100).toFixed(1)}%`; }
function tsX(v) { return v.toFixed(2); }

function tsStatsGrid(s) {
  const m = (k, label, val, cls) =>
    `<div class="ts-metric" title="${escapeHTML(TS_DEFS[k])}"><div class="ts-label">${label}</div><div class="ts-val num ${cls || ''}">${val}</div></div>`;
  const tone = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');
  const holdNote = s.medianHoldDays != null && s.holdKnown < s.n ? ` <span class="dim">(${s.holdKnown} of ${s.n})</span>` : '';
  return `<div class="ts-grid ${s.smallSample ? 'ts-small' : ''}">
    ${m('n', 'Trades', String(s.n))}
    ${m('winRate', 'Win rate', tsNum(s.winRate, tsPct))}
    ${m('avgWinner', 'Avg winner', tsNum(s.avgWinner, (v) => etoroMoney(v, 'USD')), 'gain')}
    ${m('avgLoser', 'Avg loser', tsNum(s.avgLoser, (v) => etoroMoney(v, 'USD')), 'loss')}
    ${m('payoff', 'Payoff ratio', tsNum(s.payoffRatio, tsX))}
    ${m('pf', 'Profit factor', tsNum(s.profitFactor, tsX))}
    ${m('exp', 'Expectancy / trade', tsNum(s.expectancy, (v) => etoroMoney(v, 'USD')), tone(s.expectancy))}
    ${m('hold', 'Median hold', tsNum(s.medianHoldDays, (v) => `${Number.isInteger(v) ? v : v.toFixed(1)} d`) + holdNote)}
    ${m('best', 'Largest winner', tsNum(s.largestWinner, (v) => etoroMoney(v, 'USD')), 'gain')}
    ${m('worst', 'Largest loser', tsNum(s.largestLoser, (v) => etoroMoney(v, 'USD')), 'loss')}
    ${m('top5', 'Top-5 winners’ share', tsNum(s.top5WinnersShare, tsPct))}
  </div>`;
}

function tsBreakdownTable(title, rows, keyLabel) {
  if (!rows || !rows.length) return '';
  const body = rows.map((r) => {
    const s = r.stats;
    return `<tr class="${s.smallSample ? 'ts-small' : ''}">
      <td>${escapeHTML(String(r.key))}</td>
      <td class="num">${s.n}${s.smallSample ? ' <span class="dim" title="small sample">*</span>' : ''}</td>
      <td class="num">${tsNum(s.winRate, tsPct)}</td>
      <td class="num ${s.totalUsd > 0 ? 'gain' : s.totalUsd < 0 ? 'loss' : ''}">${etoroMoney(s.totalUsd, 'USD')}</td>
      <td class="num">${tsNum(s.expectancy, (v) => etoroMoney(v, 'USD'))}</td>
      <td class="num">${tsNum(s.profitFactor, tsX)}</td>
    </tr>`;
  }).join('');
  return `<div class="ts-break"><div class="ts-break-title dim">${title}</div>
    <table class="ts-table"><thead><tr><th>${keyLabel}</th><th class="num">Trades</th><th class="num">Win rate</th><th class="num">P&amp;L</th><th class="num">Expectancy</th><th class="num">Profit factor</th></tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderEtoroTradeStatsHTML(res) {
  if (res.demo) return '';
  const s = res.stats;
  const yearOpts = ['all', ...(res.years || []).slice().reverse().map(String)];
  const sel = (v, cur) => (String(v) === String(cur) ? 'selected' : '');
  const scopeName = { discretionary: 'Discretionary', copy: 'Copy / CFD', all: 'All' }[res.scope] || res.scope;
  const minOpts = [0, 10, 50, 100];
  const filterNote = res.minAmountUsd > 0
    ? `<div class="ts-note dim">Excluding positions under ${etoroMoney(res.minAmountUsd, 'USD')} invested: ${res.excludedN} trade${res.excludedN === 1 ? '' : 's'} (${etoroMoney(res.excludedUsd, 'USD')}) left out, so the total no longer matches the year table.</div>` : '';
  const unknownNote = res.amountUnknown > 0
    ? `<div class="ts-note dim">${res.amountUnknown} position${res.amountUnknown === 1 ? ' has' : 's have'} no stored invested amount (older import); re-upload a statement that covers them to fill it in.</div>` : '';
  let body;
  if (s.n === 0) {
    body = `<div class="ts-empty dim">No trades in this scope and period.</div>`;
  } else {
    const small = s.smallSample ? `<div class="ts-small-note">small sample (n=${s.n}) — statistics shown greyed</div>` : '';
    body = `${small}${tsStatsGrid(s)}
      <div class="ts-total num">Total closed-trade P&amp;L <strong class="${s.totalUsd > 0 ? 'gain' : s.totalUsd < 0 ? 'loss' : ''}">${etoroMoney(s.totalUsd, 'USD')}</strong>
        <span class="dim" title="Matches the closed-trade P&amp;L of the same scope and period in the year table (USD).">· ${s.wins} won · ${s.losses} lost · ${s.breakEven} break-even</span></div>
      ${tsBreakdownTable('By asset class', (res.byAsset || []).map((a) => ({ key: a.assetType, stats: a.stats })), 'Asset')}
      ${res.year === 'all' ? tsBreakdownTable('By year', (res.byYear || []).map((y) => ({ key: y.year, stats: y.stats })), 'Year') : ''}`;
  }
  return `<div class="ts-panel">
    <div class="ts-head">
      <h4 class="cvs-title">Trade statistics <span class="dim">· USD · closed positions only</span></h4>
      <p class="dim cvs-sub">From the stored closed positions. Dividends, interest, refunds and other income are not trades and are not included. Hover a figure for its definition.</p>
      <div class="ts-controls">
        <span class="ts-scope-label" title="Set by the scope control at the top of the Performance history">Scope: <strong>${scopeName}</strong></span>
        <label class="dim">Period <select class="ts-year">${yearOpts.map((y) => `<option value="${y}" ${sel(y, res.year)}>${y === 'all' ? 'All years' : y}</option>`).join('')}</select></label>
        <label class="dim" title="Leave out very small positions. Off by default.">Exclude under <select class="ts-min">${minOpts.map((v) => `<option value="${v}" ${sel(v, res.minAmountUsd)}>${v === 0 ? 'off' : '$' + v}</option>`).join('')}</select></label>
      </div>
    </div>
    ${body}${filterNote}${unknownNote}
  </div>`;
}

async function loadEtoroTradeStats(years) {
  const host = $('#etoro-trade-stats');
  if (!host) return;
  if (etoroTrade.year == null) {
    const ytd = (years || []).find((y) => y.isYtd);
    etoroTrade.year = ytd ? String(ytd.year) : 'all';
  }
  try {
    const qs = `scope=${encodeURIComponent(etoroStrategyView)}&year=${encodeURIComponent(etoroTrade.year)}&minAmount=${etoroTrade.minAmount}`;
    const res = await api(`/api/etoro/trade-stats?${qs}`);
    host.innerHTML = renderEtoroTradeStatsHTML(res);
    const ys = host.querySelector('.ts-year');
    if (ys) ys.addEventListener('change', () => { etoroTrade.year = ys.value; loadEtoroTradeStats(years); });
    const ms = host.querySelector('.ts-min');
    if (ms) ms.addEventListener('change', () => { etoroTrade.minAmount = Number(ms.value) || 0; loadEtoroTradeStats(years); });
  } catch (e) {
    host.innerHTML = `<div class="ts-empty dim">Trade statistics unavailable: ${escapeHTML(String(e.message || e))}</div>`;
  }
}

// SC-51 Part B — coverage of the imported statements ({has,start,end,nextStart,ageDays,stale}).
let etoroCoverage = null;
let etoroFlows = null; // SC-52 P4 — dated capital flows from the statements ({has,first,last,inUsd,outUsd,netUsd,feesUsd,byYear})

function etoroCoverageLabel() {
  const c = etoroCoverage;
  if (!c || !c.has) return '';
  const chip = c.stale
    ? ` <span class="cov-chip" title="The last imported statement ended ${c.ageDays} days ago (nudge after ${35} days). Upload a statement starting ${escapeHTML(c.nextStart)}.">⚠ ${c.ageDays} days old — upload a statement starting ${escapeHTML(c.nextStart)}</span>`
    : '';
  return `<div class="cov-label dim" title="Latest End Date of any imported statement (not the newest close date). Coverage starts ${escapeHTML(c.start)}.">Statement data through <strong>${escapeHTML(c.end)}</strong>${chip}</div>`;
}

// SC-52 P4 — deposits and withdrawals recorded from the statements' Account Activity.
function etoroFlowsLabel() {
  const f = etoroFlows;
  if (!f || !f.has) return '';
  const years = (f.byYear || []).map((y) => `${y.year}: in ${etoroMoney(y.inUsd, 'USD')}, out ${etoroMoney(y.outUsd, 'USD')}`).join(' · ');
  const after = etoroCoverage && etoroCoverage.has && f.last && f.last < etoroCoverage.end
    ? ` <span class="dim">(no flow since ${escapeHTML(f.last)}; statements run to ${escapeHTML(etoroCoverage.end)})</span>` : '';
  return `<div class="cov-label dim" title="Deposits, withdrawals and transfers to/from eToro Money, from the statements' Account Activity sheet (USD as eToro reports it). ${escapeHTML(years)}">Capital flows (statements): in <strong>${etoroMoney(f.inUsd, 'USD')}</strong> · out <strong>${etoroMoney(f.outUsd, 'USD')}</strong> · net <strong>${etoroMoney(f.netUsd, 'USD')}</strong>${after}</div>`;
}

const etoroImportState = { step: 'idle', preview: null, error: null };

// SC-22 D22.7 — the performance history renders collapsed on every page load
// and is NOT remembered between sessions, so it can never be unexpectedly open
// when the screen is shown to someone. This flag is in-memory only (resets to
// false on reload); it persists across strategy re-renders so toggling the
// disc/copy filter while expanded doesn't snap it shut.
// SC-26 — the eToro realised-history is now the Performance tab's primary
// content (its real performance record), so it loads expanded. In demo mode
// the server returns no years (hidden), so an expanded shell still reveals
// nothing real (D22.7 preserved server-side). The user can still collapse it.
let etoroPerfExpanded = true;

// money formats a signed amount in the active display currency.
function etoroMoney(v, ccy) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const sym = ccy === 'EUR' ? '€' : '$';
  const sign = n < 0 ? '-' : '';
  return `${sign}${sym}${Math.abs(n).toFixed(2)}`;
}

// Pick *_usd / *_eur off an object given the active currency.
function ccyPick(obj, base, ccy) {
  return Number(obj[`${base}${ccy === 'EUR' ? 'Eur' : 'Usd'}`] || 0);
}

// SC-22 D22.7 — wrap the performance history in a collapsed-by-default section
// under a clickable heading. Used by both the empty and populated render paths.
function perfCollapsibleShell(ccyLabel, bodyHTML) {
  const expanded = etoroPerfExpanded;
  return `
    <div class="etoro-collapse ${expanded ? '' : 'collapsed'}" id="etoro-collapse">
      <button class="etoro-collapse-head" id="etoro-collapse-toggle" aria-expanded="${expanded}">
        <span class="etoro-caret">${expanded ? '▾' : '▸'}</span>
        <span class="etoro-collapse-title">Performance history</span>
        <span class="dim etoro-collapse-hint">${escapeHTML(ccyLabel)} · ${expanded ? 'click to collapse' : 'click to expand'}</span>
      </button>
      <div class="etoro-collapse-body"${expanded ? '' : ' hidden'}>${bodyHTML}</div>
    </div>`;
}

function wirePerfCollapse(el, currency) {
  const head = el.querySelector('#etoro-collapse-toggle');
  if (!head) return;
  head.addEventListener('click', () => {
    etoroPerfExpanded = !etoroPerfExpanded; // in-memory only — not remembered
    renderEtoroPerformance(currency);
  });
}

// SC-30 — "Copy vs Systematic" realised-comparison panel.
//
// A fabrication-free retrospective: it partitions REALISED eToro outcomes by
// strategy_bucket — Systematic = `discretionary` (your own framework-driven
// picks), Copy = `copy_cfd` (copy book + CFDs) — and never infers a framework
// score for a historical trade (S-30a). It reads the same live
// /api/etoro/performance payload SC-26 already fetched, so demo masking (the
// server returns no years) and the live-read mandate both come for free.
//
// Framing is copy-vs-systematic, NOT a pre/post date split (D30.3): the
// pre-era was copy-dominated, so a date split would misattribute copy losses
// to "pre-methodology you." Tier-1 only (realised P&L per bucket + cumulative
// over time + verdict); Tier-2 (win rate / avg winner-loser / per-bucket trade
// count) is OMITTED because SC-17 persists only aggregated annual rows, not
// row-level closed positions — we never estimate a half-answer (D30.4/S-30c).
function renderCopyVsSystematicPanel(years, ccy) {
  if (!years || years.length === 0) return '';

  // Per-year bucket realised P&L (summed across asset types).
  const perYear = years.map((y) => {
    const assets = y.assets || [];
    const disc = assets.reduce((s, a) => s + ccyPick(a, 'realisedDisc', ccy), 0);
    const copy = assets.reduce((s, a) => s + ccyPick(a, 'realisedCopy', ccy), 0);
    return { year: y.year, isYtd: !!y.isYtd, disc, copy };
  }).sort((a, b) => a.year - b.year);

  const totalDisc = perYear.reduce((s, r) => s + r.disc, 0);
  const totalCopy = perYear.reduce((s, r) => s + r.copy, 0);

  // Active span — the year range present in performance_history.
  const yrLabels = perYear.map((r) => `${r.year}${r.isYtd ? ' YTD' : ''}`);
  const span = yrLabels.length === 1 ? yrLabels[0] : `${yrLabels[0]} – ${yrLabels[yrLabels.length - 1]}`;

  const toneCls = (v) => (v > 0 ? 'gain' : v < 0 ? 'loss' : '');

  // Cumulative series (two lines) so the divergence over time is visible.
  let cumDisc = 0, cumCopy = 0;
  const cum = perYear.map((r) => {
    cumDisc += r.disc; cumCopy += r.copy;
    return { year: r.year, isYtd: r.isYtd, disc: cumDisc, copy: cumCopy };
  });

  // Optional "went systematic" annotation (D30.5/AC7): a year supplied via
  // localStorage. Absent by default — its absence must not break the view.
  let adoptionYear = null;
  try {
    const v = parseInt(localStorage.getItem('ft.systematicAdoptionYear') || '', 10);
    if (Number.isFinite(v)) adoptionYear = v;
  } catch (_) {}

  // Chart geometry — include a 0 baseline so sign is readable.
  const allVals = cum.flatMap((c) => [c.disc, c.copy]).concat([0]);
  const minV = Math.min(...allVals);
  const maxV = Math.max(...allVals);
  const rng = Math.max(1, maxV - minV);
  const W = 760, H = 170, P = 24;
  const xFor = (i) => cum.length === 1 ? W / 2 : P + (i / (cum.length - 1)) * (W - 2 * P);
  const yFor = (v) => H - P - ((v - minV) / rng) * (H - 2 * P);
  const lineFor = (key) => cum.map((c, i) => `${xFor(i).toFixed(1)},${yFor(c[key]).toFixed(1)}`).join(' ');
  const zeroY = yFor(0).toFixed(1);

  const dotFor = (key, cls) => cum.map((c, i) =>
    `<circle cx="${xFor(i).toFixed(1)}" cy="${yFor(c[key]).toFixed(1)}" r="2.6" class="cvs-dot ${cls}"/>`).join('');

  const xLabels = cum.map((c, i) =>
    `<text x="${xFor(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="cvs-xlabel">${c.year}${c.isYtd ? '*' : ''}</text>`).join('');

  // Adoption marker (only if supplied + within span).
  let adoptionMarker = '';
  const adoptIdx = adoptionYear == null ? -1 : cum.findIndex((c) => c.year === adoptionYear);
  if (adoptIdx >= 0) {
    const ax = xFor(adoptIdx).toFixed(1);
    adoptionMarker = `<line x1="${ax}" y1="${P - 8}" x2="${ax}" y2="${H - P}" class="cvs-adopt"/>
      <text x="${ax}" y="${P - 10}" text-anchor="middle" class="cvs-adopt-label">went systematic</text>`;
  }

  const chart = cum.length >= 1 ? `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="cvs-chart" role="img"
         aria-label="Cumulative realised P&L — systematic vs copy">
      <line x1="${P}" y1="${zeroY}" x2="${W - P}" y2="${zeroY}" class="cvs-zero"/>
      ${adoptionMarker}
      ${cum.length >= 2 ? `<polyline fill="none" points="${lineFor('disc')}" class="cvs-line cvs-sys"/>
      <polyline fill="none" points="${lineFor('copy')}" class="cvs-line cvs-copy"/>` : ''}
      ${dotFor('disc', 'cvs-sys')}
      ${dotFor('copy', 'cvs-copy')}
      ${xLabels}
    </svg>
    <div class="cvs-legend">
      <span class="cvs-key cvs-sys">● Systematic (own picks)</span>
      <span class="cvs-key cvs-copy">● Copy / CFD</span>
      ${cum.some((c) => c.isYtd) ? '<span class="dim cvs-key">* current year is partial (YTD)</span>' : ''}
    </div>` : '';

  // One-line, data-derived verdict (no hard-coded numbers).
  const verdict = `Over ${escapeHTML(span)}, systematic <strong class="num ${toneCls(totalDisc)}">${etoroMoney(totalDisc, ccy)}</strong> net realised vs copy <strong class="num ${toneCls(totalCopy)}">${etoroMoney(totalCopy, ccy)}</strong> net realised.`;

  return `
    <div class="cvs-panel">
      <div class="cvs-head">
        <h4 class="cvs-title">Copy vs Systematic <span class="dim">· realised split</span></h4>
        <p class="dim cvs-sub">Did going systematic help? Realised P&amp;L partitioned by strategy — your own framework-driven picks vs the copy/CFD book. Same live history as the table above, never blended.</p>
      </div>
      <div class="cvs-cards">
        <div class="cvs-card cvs-card-sys">
          <div class="cvs-card-label">SYSTEMATIC <span class="dim">· own picks (discretionary)</span></div>
          <div class="cvs-card-val num ${toneCls(totalDisc)}">${etoroMoney(totalDisc, ccy)}</div>
          <div class="cvs-card-sub dim">net realised · ${escapeHTML(span)}</div>
        </div>
        <div class="cvs-card cvs-card-copy">
          <div class="cvs-card-label">COPY <span class="dim">· copy book + CFDs (baseline)</span></div>
          <div class="cvs-card-val num ${toneCls(totalCopy)}">${etoroMoney(totalCopy, ccy)}</div>
          <div class="cvs-card-sub dim">net realised · ${escapeHTML(span)}</div>
        </div>
      </div>
      ${chart}
      <div class="cvs-verdict">${verdict}</div>
    </div>`;
}

async function renderEtoroPerformance(currency) {
  const el = $('#etoro-perf-panel');
  if (!el) return;
  const ccy = currency === 'EUR' ? 'EUR' : 'USD';

  let data;
  try {
    data = await api('/api/etoro/performance');
  } catch (err) {
    el.innerHTML = `<div class="etoro-perf-head"><h3>Performance history</h3></div>
      <div class="dim" style="font-size:0.82rem">could not load: ${escapeHTML(err.message)}</div>`;
    return;
  }

  const years = (data && data.years) || [];
  etoroCoverage = (data && data.coverage) || null;
  etoroFlows = (data && data.capitalFlows) || null;
  const uploadBtn = `<button class="btn-secondary etoro-upload-btn" id="etoro-upload-btn">Upload statement</button>`;
  const reconcileBtn = `<button class="btn-secondary etoro-recon-btn" id="etoro-reconcile-btn" title="Reconstruct current open positions from a statement and reconcile against your live holdings">Reconcile holdings</button>`;

  if (years.length === 0) {
    // In demo mode the server returns no years (history hidden); show a neutral
    // note rather than the import prompt so a demo never hints at real history.
    const emptyBody = (data && data.demo)
      ? `<div class="etoro-perf-empty dim">Hidden in demo mode.</div>`
      : `<div class="etoro-perf-head"><div></div>${uploadBtn}</div>
         <div class="etoro-perf-empty dim">
           No eToro statements imported yet. Upload an account statement (.xlsx) to
           track realised P&amp;L, dividends and fees by year — split discretionary vs copy.
         </div>`;
    el.innerHTML = perfCollapsibleShell('eToro', emptyBody);
    wirePerfCollapse(el, currency);
    wireEtoroUpload();
    return;
  }

  // Strategy toggle (All / Discretionary / Copy).
  const stratBtn = (key, label) =>
    `<button class="etoro-strat-btn ${etoroStrategyView === key ? 'active' : ''}" data-strat="${key}">${label}</button>`;
  const stratToggle = `
    <div class="etoro-strat-toggle" role="tablist" aria-label="Strategy">
      ${stratBtn('discretionary', 'Discretionary')}
      ${stratBtn('copy', 'Copy / CFD')}
      ${stratBtn('all', 'All')}
    </div>`;

  // realisedFor returns the asset realised P&L for the active strategy view.
  const realisedFor = (a) => {
    if (etoroStrategyView === 'discretionary') return ccyPick(a, 'realisedDisc', ccy);
    if (etoroStrategyView === 'copy') return ccyPick(a, 'realisedCopy', ccy);
    return ccyPick(a, 'realisedPnl', ccy);
  };

  // YTD card = the latest is_ytd year (if any).
  // SC-26 D26.4: discretionary (the user's own stock-picking) is the HERO metric;
  // copy/CFD is shown alongside but NEVER blended into the headline. The two
  // realised lines + total reconcile to the Account Summary closed-P/L (D26.7).
  const ytd = years.find((y) => y.isYtd);
  let ytdCard = '';
  if (ytd) {
    const assets = ytd.assets || [];
    const discY = assets.reduce((s, a) => s + ccyPick(a, 'realisedDisc', ccy), 0);
    const copyY = assets.reduce((s, a) => s + ccyPick(a, 'realisedCopy', ccy), 0);
    const realisedTotal = ccyPick(ytd, 'realisedPnl', ccy);
    // Reconciliation: discretionary + copy/CFD must equal the closed-P/L total.
    const reconDelta = realisedTotal - (discY + copyY);
    const reconNote = Math.abs(reconDelta) > 1
      ? `<span class="etoro-recon-flag" title="discretionary + copy/CFD vs closed-P/L total">recon Δ ${etoroMoney(reconDelta, ccy)}</span>`
      : `<span class="etoro-recon-ok" title="discretionary + copy/CFD reconciles to closed-P/L total">✓ reconciles</span>`;
    ytdCard = `
      <div class="etoro-ytd-card">
        <div class="etoro-ytd-label">YTD ${ytd.year} · realised <span class="dim">(${escapeHTML(ytd.rangeStart)} → ${escapeHTML(ytd.rangeEnd)})</span></div>
        <div class="etoro-ytd-net num ${discY > 0 ? 'gain' : discY < 0 ? 'loss' : ''}">${etoroMoney(discY, ccy)}</div>
        <div class="etoro-ytd-split">
          <span class="etoro-ytd-splitline">your own picks (discretionary) <strong class="num ${discY > 0 ? 'gain' : discY < 0 ? 'loss' : ''}">${etoroMoney(discY, ccy)}</strong></span>
          <span class="etoro-ytd-splitline">copy / CFD <strong class="num ${copyY > 0 ? 'gain' : copyY < 0 ? 'loss' : ''}">${etoroMoney(copyY, ccy)}</strong></span>
          <span class="etoro-ytd-splitline">closed realised total <strong class="num ${realisedTotal > 0 ? 'gain' : realisedTotal < 0 ? 'loss' : ''}">${etoroMoney(realisedTotal, ccy)}</strong> ${reconNote}</span>
        </div>
        <div class="etoro-ytd-sub num dim">
          dividends ${etoroMoney(ccyPick(ytd, 'dividends', ccy), ccy)} ·
          <span ${ytd.year === 2026 ? 'title="may include up to $14.76 already counted in 2025 (overlapping statements)" class="ts-tip"' : ''}>fees ${etoroMoney(ccyPick(ytd, 'fees', ccy), ccy)}${ytd.year === 2026 ? ' ⓘ' : ''}</span> ·
          income &amp; other ${etoroMoney(ccyPick(ytd, 'interest', ccy) + ccyPick(ytd, 'refunds', ccy) + ccyPick(ytd, 'otherIncome', ccy), ccy)}
          <span class="dim" title="interest + refunds + airdrops/staking/corporate actions/stocks lending/index adjustments: whole-period lines, not per-trade results">(ⓘ)</span> ·
          net ${etoroMoney(ccyPick(ytd, 'net', ccy), ccy)}
        </div>
      </div>`;
  }

  // Annual tables — one per year, asset rows + a year total.
  const yearBlocks = years.map((y) => {
    const scoped = etoroStrategyView !== 'all';
    const tradesFor = (a) => (etoroStrategyView === 'discretionary' ? (a.tradeCountDisc || 0)
      : etoroStrategyView === 'copy' ? (a.tradeCountCopy || 0) : (a.tradeCount || 0));
    // Scoped views: only realised P&L and trade counts split by strategy. Dividends, fees,
    // interest and refunds are account-level and shown once, never with a Net.
    const rows = (y.assets || []).map((a) => {
      const realised = realisedFor(a);
      const div = ccyPick(a, 'dividends', ccy);
      const fees = ccyPick(a, 'fees', ccy);
      const net = realised + div + fees;
      return scoped ? `
        <tr>
          <td>${escapeHTML(a.assetType)}</td>
          <td class="num ${realised > 0 ? 'gain' : realised < 0 ? 'loss' : ''}">${etoroMoney(realised, ccy)}</td>
          <td class="num dim">${tradesFor(a)}</td>
        </tr>` : `
        <tr>
          <td>${escapeHTML(a.assetType)}</td>
          <td class="num ${realised > 0 ? 'gain' : realised < 0 ? 'loss' : ''}">${etoroMoney(realised, ccy)}</td>
          <td class="num">${etoroMoney(div, ccy)}</td>
          <td class="num">${etoroMoney(fees, ccy)}</td>
          <td class="num ${net > 0 ? 'gain' : net < 0 ? 'loss' : ''}">${etoroMoney(net, ccy)}</td>
          <td class="num dim">${a.tradeCount || 0}</td>
        </tr>`;
    }).join('');

    const tRealised = (y.assets || []).reduce((s, a) => s + realisedFor(a), 0);
    const tTrades = (y.assets || []).reduce((s, a) => s + tradesFor(a), 0);
    const tDiv = ccyPick(y, 'dividends', ccy);
    const tFees = ccyPick(y, 'fees', ccy);
    // Net exists only in the All view, where it is eToro's own Financial Summary net.
    const tNet = ccyPick(y, 'net', ccy);

    const recon = ccyPick(y, 'reconDelta', ccy);
    const reconNote = Math.abs(recon) > 1
      ? `<span class="etoro-recon-flag" title="Financial Summary vs closed-positions delta">recon Δ ${etoroMoney(recon, ccy)}</span>`
      : '';
    const incomeParts = `interest ${etoroMoney(ccyPick(y, 'interest', ccy), ccy)} · refunds ${etoroMoney(ccyPick(y, 'refunds', ccy), ccy)} · other ${etoroMoney(ccyPick(y, 'otherIncome', ccy), ccy)}${Math.abs(ccyPick(y, 'unclassified', ccy)) > 0.004 ? ` · <span class="loss">⚠ unclassified ${etoroMoney(ccyPick(y, 'unclassified', ccy), ccy)}</span>` : ''}`;
    const hasIncome = ccyPick(y, 'interest', ccy) || ccyPick(y, 'refunds', ccy) || ccyPick(y, 'otherIncome', ccy) || ccyPick(y, 'unclassified', ccy);

    const head = scoped
      ? '<th>Asset</th><th class="num">Realised</th><th class="num">Trades</th>'
      : '<th>Asset</th><th class="num">Realised</th><th class="num">Dividends</th><th class="num">Fees</th><th class="num">Net</th><th class="num">Trades</th>';
    const totalRow = scoped ? `
            <tr class="etoro-total-row">
              <td>Total realised</td>
              <td class="num ${tRealised > 0 ? 'gain' : tRealised < 0 ? 'loss' : ''}">${etoroMoney(tRealised, ccy)}</td>
              <td class="num dim">${tTrades}</td>
            </tr>
            <tr class="etoro-income-row etoro-account-row">
              <td title="Dividends, fees, interest and refunds belong to the whole account and cannot be split between copy and discretionary. Switch to All for the net.">Account-level <span class="dim">(not split by strategy)</span></td>
              <td colspan="2" class="num dim">dividends ${etoroMoney(tDiv, ccy)} · fees ${etoroMoney(tFees, ccy)} · ${incomeParts}</td>
            </tr>` : `
            <tr class="etoro-total-row">
              <td>Total</td>
              <td class="num ${tRealised > 0 ? 'gain' : tRealised < 0 ? 'loss' : ''}">${etoroMoney(tRealised, ccy)}</td>
              <td class="num">${etoroMoney(tDiv, ccy)}</td>
              <td class="num">${etoroMoney(tFees, ccy)}</td>
              <td class="num ${tNet > 0 ? 'gain' : tNet < 0 ? 'loss' : ''}">${etoroMoney(tNet, ccy)}</td>
              <td></td>
            </tr>
            ${hasIncome ? `
            <tr class="etoro-income-row">
              <td title="Whole-period lines from the Financial Summary: counted in total return, never in per-trade statistics">Income &amp; other</td>
              <td colspan="4" class="num dim">${incomeParts}</td>
              <td></td>
            </tr>` : ''}`;

    return `
      <div class="etoro-year-block">
        <div class="etoro-year-title">
          ${y.year}${y.isYtd ? ' <span class="etoro-ytd-pill">YTD</span>' : ''}
          <span class="dim" style="font-weight:400">${escapeHTML(y.sourceFile || '')}</span>
          ${y.coverageNote ? `<span class="etoro-recon-flag" title="${escapeHTML(y.coverageNote)}">partial year</span>` : ''}
          ${reconNote}
        </div>
        <table class="etoro-table">
          <thead><tr>${head}</tr></thead>
          <tbody>
            ${rows || `<tr><td colspan="${scoped ? 3 : 6}" class="dim">no closed positions</td></tr>`}
            ${totalRow}
          </tbody>
        </table>
      </div>`;
  }).join('');

  // SC-30 — Copy vs Systematic retrospective (the comparative/narrative view,
  // not a second copy of the annual table — S-30b). Lives in the realised-
  // history (top) section, above the per-year tables.
  const copyVsSystematic = renderCopyVsSystematicPanel(years, ccy);

  const perfBody = `
    <div class="etoro-perf-head">
      <div class="etoro-perf-controls">${stratToggle}${reconcileBtn}${uploadBtn}</div>
    </div>
    ${etoroCoverageLabel()}
    ${etoroFlowsLabel()}
    ${ytdCard}
    ${copyVsSystematic}
    <div id="etoro-trade-stats"></div>
    ${yearBlocks}`;
  el.innerHTML = perfCollapsibleShell(`eToro · ${ccy}`, perfBody);
  wirePerfCollapse(el, currency);

  loadEtoroTradeStats(years);

  // Wire strategy toggle.
  for (const btn of el.querySelectorAll('.etoro-strat-btn')) {
    btn.addEventListener('click', () => {
      etoroStrategyView = btn.dataset.strat;
      try { localStorage.setItem('ft.etoroScope.v2', etoroStrategyView); } catch (_) {}
      renderEtoroPerformance(currency);
    });
  }
  wireEtoroUpload();
}

function wireEtoroUpload() {
  const btn = $('#etoro-upload-btn');
  if (btn) btn.addEventListener('click', openEtoroImportModal);
  const rbtn = $('#etoro-reconcile-btn');
  if (rbtn) rbtn.addEventListener('click', openEtoroReconcileModal);
}

// Lightweight import modal: pick file → preview → apply.
function openEtoroImportModal() {
  closeImportModal();
  etoroImportState.step = 'idle';
  etoroImportState.preview = null;
  etoroImportState.error = null;

  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Import eToro statement</div>
            <div class="desc">Upload an account statement (.xlsx). Computes annual + YTD performance; never touches your holdings.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body" id="etoro-modal-body"></div>
        <div class="modal-foot" id="etoro-modal-foot"></div>
      </div>
    </div>`;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  renderEtoroModalBody();
}

function renderEtoroModalBody() {
  const body = $('#etoro-modal-body');
  const foot = $('#etoro-modal-foot');
  if (!body || !foot) return;
  const st = etoroImportState;

  if (st.step === 'idle' || st.step === 'error') {
    body.innerHTML = `
      <div class="etoro-dropzone" id="etoro-dropzone">
        <input type="file" id="etoro-file" accept=".xlsx" hidden />
        <p>Drop an eToro <strong>.xlsx</strong> statement here, or <button class="link-btn" id="etoro-pick">choose a file</button>.</p>
      </div>
      ${etoroCoverage && etoroCoverage.has ? `<p class="dim" style="font-size:0.82rem">Statement data through ${escapeHTML(etoroCoverage.end)}. <strong>Next statement should start ${escapeHTML(etoroCoverage.nextStart)}.</strong></p>` : ''}
      ${st.error ? `<div class="error">${escapeHTML(st.error)}</div>` : ''}`;
    foot.innerHTML = `<button class="btn-secondary" id="etoro-cancel">Cancel</button>`;
    const input = $('#etoro-file');
    $('#etoro-pick').addEventListener('click', () => input.click());
    input.addEventListener('change', () => { if (input.files[0]) handleEtoroFile(input.files[0]); });
    const dz = $('#etoro-dropzone');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault(); dz.classList.remove('drag');
      if (e.dataTransfer.files[0]) handleEtoroFile(e.dataTransfer.files[0]);
    });
    $('#etoro-cancel').addEventListener('click', closeImportModal);
    return;
  }

  if (st.step === 'loading' || st.step === 'applying') {
    body.innerHTML = `<div class="dim">${st.step === 'loading' ? 'Parsing statement…' : 'Applying…'}</div>`;
    foot.innerHTML = '';
    return;
  }

  if (st.step === 'applied') {
    const ar = st.applyResult || {};
    const outc = (ar.outcomes || []).map((o) => `<li><strong>${o.year}</strong> — ${escapeHTML(o.action.replace('_', ' '))}: <span class="dim">${escapeHTML(o.note || '')}</span></li>`).join('');
    const aw = (ar.warnings || []).map((w) => `<li>${escapeHTML(w)}</li>`).join('');
    body.innerHTML = `
      <div class="gain">Imported ${ar.yearsApplied} year${ar.yearsApplied === 1 ? '' : 's'} from ${escapeHTML(ar.fileName)}.</div>
      <p class="dim" style="font-size:0.82rem">${ar.positionsNew || 0} new closed positions, ${ar.positionsKnown || 0} already known (not counted twice); ${ar.dividendsNew || 0} new dividends, ${ar.dividendsKnown || 0} already known.</p>
      ${outc ? `<ul class="etoro-warns">${outc}</ul>` : ''}
      ${aw ? `<ul class="etoro-warns">${aw}</ul>` : ''}`;
    foot.innerHTML = `<button class="btn-primary" id="etoro-done">Done</button>`;
    $('#etoro-done').addEventListener('click', () => {
      closeImportModal();
      state.summary = null;
      renderSummary();
    });
    return;
  }

  // step === 'preview'
  const ccy = (state.summary && state.summary.currency) === 'EUR' ? 'EUR' : 'USD';
  const p = st.preview;
  const warns = (p.warnings || []).map((w) => `<li>${escapeHTML(w)}</li>`).join('');
  const yearSummaries = (p.years || []).map((y) => {
    const net = ccyPick(y, 'net', ccy);
    return `
      <div class="etoro-preview-year">
        <strong>${y.year}${y.isYtd ? ' (YTD)' : ''}</strong>
        — net <span class="num ${net > 0 ? 'gain' : net < 0 ? 'loss' : ''}">${etoroMoney(net, ccy)}</span>,
        realised ${etoroMoney(ccyPick(y, 'realisedPnl', ccy), ccy)},
        dividends ${etoroMoney(ccyPick(y, 'dividends', ccy), ccy)},
        fees ${etoroMoney(ccyPick(y, 'fees', ccy), ccy)}
        <span class="dim">· ${(y.assets || []).length} asset types</span>
      </div>`;
  }).join('');
  // SC-50: reconciliation in BOTH currencies, and every non-trade line classified or flagged.
  const pr = p.period || {};
  // SC-51 Part B: where this statement starts relative to the imported coverage.
  const sc = p.startCheck || { kind: 'first' };
  const isGap = sc.kind === 'gap';
  const startCheckHTML = isGap
    ? `<div class="etoro-recon-box bad" style="margin:0.5rem 0; font-size:0.85rem"><strong>Gap in coverage.</strong> ${escapeHTML(sc.message)}
         <br><label><input type="checkbox" id="etoro-gap-confirm"> I understand — import anyway</label></div>`
    : sc.kind === 'overlap'
      ? `<div class="etoro-recon-box bad" style="margin:0.5rem 0; font-size:0.85rem"><strong>Overlap.</strong> ${escapeHTML(sc.message)}</div>`
      : sc.kind === 'clean'
        ? `<div class="etoro-recon-box ok" style="margin:0.5rem 0; font-size:0.85rem">✓ Starts ${escapeHTML(sc.expectedStart)}, right after the imported coverage.</div>`
        : '';
  const fmtD = (v, c) => (c === 'EUR' ? '€' : '$') + Number(v || 0).toFixed(2);
  const reconLine = pr.rangeStart ? `
    <div class="etoro-recon-box ${(Math.abs(pr.reconPnlDeltaUsd || 0) > 1 || Math.abs(pr.reconPnlDeltaEur || 0) > 1 || Math.abs(pr.reconNetDeltaUsd || 0) > 0.005 || Math.abs(pr.reconNetDeltaEur || 0) > 0.005) ? 'bad' : 'ok'}" style="margin:0.5rem 0; font-size:0.85rem">
      <strong>Reconciliation</strong> (${escapeHTML(pr.rangeStart)} → ${escapeHTML(pr.rangeEnd)}):
      closed-trade P&amp;L Δ ${fmtD(pr.reconPnlDeltaUsd, 'USD')} / ${fmtD(pr.reconPnlDeltaEur, 'EUR')} ·
      net vs classified lines Δ ${fmtD(pr.reconNetDeltaUsd, 'USD')} / ${fmtD(pr.reconNetDeltaEur, 'EUR')}
      ${Math.abs(pr.unclassifiedUsd || 0) > 0.004 ? ` · <span class="loss">Unclassified ${fmtD(pr.unclassifiedUsd, 'USD')} / ${fmtD(pr.unclassifiedEur, 'EUR')}</span>` : ''}
      <br><span class="dim">Income &amp; other (interest ${fmtD(pr.interestUsd, 'USD')}, refunds ${fmtD(pr.refundsUsd, 'USD')}, other ${fmtD(pr.otherIncomeUsd, 'USD')}) is whole-period and shown separately from closed-trade P&amp;L.</span>
    </div>` : '';
  body.innerHTML = `
    <p class="dim" style="font-size:0.82rem">${escapeHTML(p.fileName)} — ${p.positions || 0} closed positions, ${p.dividends || 0} dividend rows. Positions are matched by their eToro Position ID, so re-importing or overlapping statements never double-counts.</p>
    ${yearSummaries}
    ${startCheckHTML}
    ${reconLine}
    ${warns ? `<ul class="etoro-warns">${warns}</ul>` : ''}`;
  foot.innerHTML = `
    <button class="btn-secondary" id="etoro-back">Back</button>
    <button class="btn-primary" id="etoro-apply" ${isGap ? 'disabled' : ''}>Apply</button>`;
  const gapBox = $('#etoro-gap-confirm');
  if (gapBox) gapBox.addEventListener('change', () => { $('#etoro-apply').disabled = !gapBox.checked; });
  $('#etoro-back').addEventListener('click', () => { etoroImportState.step = 'idle'; renderEtoroModalBody(); });
  $('#etoro-apply').addEventListener('click', applyEtoroImport);
}

async function handleEtoroFile(file) {
  etoroImportState.step = 'loading';
  etoroImportState.error = null;
  renderEtoroModalBody();
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/etoro/import/preview', {
      method: 'POST', credentials: 'same-origin', body: fd,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `status ${res.status}`);
    etoroImportState.preview = data;
    etoroImportState.step = 'preview';
  } catch (err) {
    etoroImportState.error = err.message;
    etoroImportState.step = 'error';
  }
  renderEtoroModalBody();
}

async function applyEtoroImport() {
  const confirmGap = !!($('#etoro-gap-confirm') && $('#etoro-gap-confirm').checked);
  etoroImportState.step = 'applying';
  renderEtoroModalBody();
  try {
    etoroImportState.applyResult = await api('/api/etoro/import/apply', { method: 'POST', body: JSON.stringify({ confirmGap }) });
    etoroImportState.step = 'applied';
  } catch (err) {
    etoroImportState.error = err.message;
    etoroImportState.step = 'error';
  }
  renderEtoroModalBody();
}

// SC-17 Phase 2 — holdings reconciliation modal (propose-and-approve, D17.3).
// Reconstructs current open positions from a statement, diffs them against live
// FT holdings, and writes ONLY the rows Fin explicitly approves. High-confidence
// (ISIN) rows are pre-checked; ticker-only and closures default unchecked (R3).
const etoroReconState = { step: 'idle', preview: null, error: null, applyResult: null };

function openEtoroReconcileModal() {
  closeImportModal();
  etoroReconState.step = 'idle';
  etoroReconState.preview = null;
  etoroReconState.error = null;
  etoroReconState.applyResult = null;

  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal modal-wide" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Reconcile holdings</div>
            <div class="desc">Reconstruct current open positions from a statement and reconcile against your live holdings. Nothing is written until you approve each row.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body" id="recon-modal-body"></div>
        <div class="modal-foot" id="recon-modal-foot"></div>
      </div>
    </div>`;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  renderEtoroReconBody();
}

function reconUnits(n) {
  if (n === undefined || n === null) return '0';
  return (+n).toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function reconRowHTML(rw, ccy) {
  const checkable = rw.action !== 'insync';
  const checked = rw.confidence === 'high';
  const badge = checkable
    ? (rw.confidence === 'high'
        ? '<span class="recon-badge high" title="Matched on ISIN — durable key">ISIN</span>'
        : '<span class="recon-badge confirm" title="Ticker-only match — confirm before applying">confirm</span>')
    : '';
  const cfd = rw.wrapper === 'cfd' ? '<span class="recon-cfd" title="CFD wrapper — routed by underlying">CFD</span>' : '';
  let detail = '';
  if (rw.action === 'add') {
    detail = `${reconUnits(rw.etoroUnits)} units · ${etoroMoney(rw.etoroInvestedUsd, ccy)} invested${rw.etoroLots > 1 ? ` · ${rw.etoroLots} lots` : ''}`;
  } else if (rw.action === 'drift') {
    detail = `eToro ${reconUnits(rw.etoroUnits)} vs FT ${reconUnits(rw.ftUnits)} units${rw.driftPct ? ` · Δ ${(+rw.driftPct).toFixed(1)}%` : ''}`;
  } else if (rw.action === 'close') {
    detail = `FT ${reconUnits(rw.ftUnits)} units · ${etoroMoney(rw.ftInvestedUsd, ccy)} invested`;
  } else {
    detail = `in sync · ${reconUnits(rw.etoroUnits)} units`;
  }
  const cb = checkable
    ? `<input type="checkbox" class="recon-cb" data-ref="${escapeHTML(rw.ref)}" ${checked ? 'checked' : ''} />`
    : '<span class="recon-cb-spacer"></span>';
  return `<label class="recon-row ${checkable ? '' : 'insync'}">
    ${cb}
    <span class="recon-tk">${escapeHTML(rw.ticker || '')}</span>
    <span class="recon-nm">${escapeHTML(rw.name || '')} ${cfd}</span>
    <span class="recon-dt dim">${detail}</span>
    ${badge}
  </label>`;
}

function reconSectionHTML(title, hint, rows, ccy) {
  if (!rows.length) return '';
  return `
    <div class="recon-section">
      <div class="recon-section-head">${title} <span class="dim">${rows.length}</span>
        <span class="recon-section-hint dim">${hint}</span></div>
      ${rows.map((rw) => reconRowHTML(rw, ccy)).join('')}
    </div>`;
}

function renderEtoroReconBody() {
  const body = $('#recon-modal-body');
  const foot = $('#recon-modal-foot');
  if (!body || !foot) return;
  const st = etoroReconState;

  if (st.step === 'idle' || st.step === 'error') {
    body.innerHTML = `
      <div class="etoro-dropzone" id="recon-dropzone">
        <input type="file" id="recon-file" accept=".xlsx" hidden />
        <p>Drop an eToro <strong>.xlsx</strong> statement here, or <button class="link-btn" id="recon-pick">choose a file</button>.</p>
      </div>
      <p class="dim recon-range-hint">The statement must cover your whole open portfolio: set the <strong>start date to your account's opening date</strong> and the <strong>end date to today</strong>. A shorter range misses positions opened outside it.</p>
      ${st.error ? `<div class="error">${escapeHTML(st.error)}</div>` : ''}`;
    foot.innerHTML = `<button class="btn-secondary" id="recon-cancel">Cancel</button>`;
    const input = $('#recon-file');
    $('#recon-pick').addEventListener('click', () => input.click());
    input.addEventListener('change', () => { if (input.files[0]) handleEtoroReconFile(input.files[0]); });
    const dz = $('#recon-dropzone');
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault(); dz.classList.remove('drag');
      if (e.dataTransfer.files[0]) handleEtoroReconFile(e.dataTransfer.files[0]);
    });
    $('#recon-cancel').addEventListener('click', closeImportModal);
    return;
  }

  if (st.step === 'loading' || st.step === 'applying') {
    body.innerHTML = `<div class="dim">${st.step === 'loading' ? 'Reconstructing open positions…' : 'Applying approved rows…'}</div>`;
    foot.innerHTML = '';
    return;
  }

  if (st.step === 'applied') {
    const r = st.applyResult || {};
    const prot = (r.protected || []).length
      ? `<div class="recon-protected">Skipped ${r.protected.length} thesis-linked holding${r.protected.length === 1 ? '' : 's'} (${(r.protected).map(escapeHTML).join(', ')}) — close these manually.</div>`
      : '';
    const errs = (r.errors || []).length
      ? `<ul class="etoro-warns">${r.errors.map((e) => `<li>${escapeHTML(e)}</li>`).join('')}</ul>`
      : '';
    body.innerHTML = `
      <div class="gain">Applied — added ${r.added || 0}, updated ${r.updated || 0}, closed ${r.closed || 0}.</div>
      ${prot}${errs}`;
    foot.innerHTML = `<button class="btn-primary" id="recon-done">Done</button>`;
    $('#recon-done').addEventListener('click', () => {
      closeImportModal();
      // Refresh whichever tab the modal was opened from (Performance or Stocks).
      state.summary = null;
      state.stocks = null;
      state.crypto = null;
      loadActiveTab();
    });
    return;
  }

  // step === 'preview'
  const ccy = (state.summary && state.summary.currency) === 'EUR' ? 'EUR' : 'USD';
  const p = st.preview;
  const rows = p.rows || [];
  const adds = rows.filter((r) => r.action === 'add');
  const drifts = rows.filter((r) => r.action === 'drift');
  const closes = rows.filter((r) => r.action === 'close');
  const insyncs = rows.filter((r) => r.action === 'insync');
  const warns = (p.warnings || []).map((w) => `<li>${escapeHTML(w)}</li>`).join('');
  const cov = p.coverage || {};
  const covBanner = cov.complete === false
    ? `<div class="recon-incomplete"><strong>Incomplete statement.</strong> ${escapeHTML(cov.reason || '')}. Closures and drift updates are withheld; only new positions can be added. Download a statement from your account's opening date to today.</div>`
    : '';

  body.innerHTML = `
    ${covBanner}
    <p class="dim" style="font-size:0.82rem">${escapeHTML(p.fileName)}${cov.startDate ? ` (${escapeHTML(cov.startDate)} → ${escapeHTML(cov.endDate || '?')})` : ''} — ${rows.length} instruments reconstructed. ISIN-matched rows are pre-checked; confirm the rest. Closures are never auto-checked.</p>
    ${reconSectionHTML('Add to FT', 'new open positions not in FT', adds, ccy)}
    ${reconSectionHTML('Update (drift)', 'quantity/cost basis differs from eToro', drifts, ccy)}
    ${reconSectionHTML('Possible closures', 'in FT but not open in eToro — tick to soft-delete', closes, ccy)}
    ${reconSectionHTML('In sync', 'already matches — no action', insyncs, ccy)}
    ${warns ? `<ul class="etoro-warns">${warns}</ul>` : ''}`;
  foot.innerHTML = `
    <button class="btn-secondary" id="recon-back">Back</button>
    <button class="btn-primary" id="recon-apply">Apply approved</button>`;
  $('#recon-back').addEventListener('click', () => { etoroReconState.step = 'idle'; renderEtoroReconBody(); });
  $('#recon-apply').addEventListener('click', applyEtoroReconcile);
}

async function handleEtoroReconFile(file) {
  etoroReconState.step = 'loading';
  etoroReconState.error = null;
  renderEtoroReconBody();
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('/api/etoro/reconcile/preview', {
      method: 'POST', credentials: 'same-origin', body: fd,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `status ${res.status}`);
    etoroReconState.preview = data;
    etoroReconState.step = 'preview';
  } catch (err) {
    etoroReconState.error = err.message;
    etoroReconState.step = 'error';
  }
  renderEtoroReconBody();
}

async function applyEtoroReconcile() {
  const decisions = [];
  document.querySelectorAll('.recon-cb').forEach((cb) => {
    decisions.push({ ref: cb.dataset.ref, approved: cb.checked });
  });
  if (!decisions.some((d) => d.approved)) {
    etoroReconState.error = 'Nothing approved — tick at least one row, or Cancel.';
    etoroReconState.step = 'error';
    renderEtoroReconBody();
    return;
  }
  etoroReconState.step = 'applying';
  renderEtoroReconBody();
  try {
    etoroReconState.applyResult = await api('/api/etoro/reconcile/apply', {
      method: 'POST', body: JSON.stringify({ decisions }),
    });
    etoroReconState.step = 'applied';
  } catch (err) {
    etoroReconState.error = err.message;
    etoroReconState.step = 'error';
  }
  renderEtoroReconBody();
}

// Spec 11 D6 — surface holdings with no thesis notes in 90+ days.
async function updateStaleThesisBanner() {
  const el = $('#stale-thesis-banner');
  if (!el) return;
  let stale;
  try {
    const r = await api('/api/notes/stale');
    stale = r.stale || [];
  } catch (_) {
    return; // silent
  }
  if (stale.length === 0) {
    el.innerHTML = '';
    return;
  }
  // Top 5 worst (or never-noted) — clickable into detail page.
  const sorted = stale.slice().sort((a, b) => {
    // Never-noted (DaysSince=-1) bubble up first; then biggest gap.
    if (a.daysSince === -1 && b.daysSince !== -1) return -1;
    if (b.daysSince === -1 && a.daysSince !== -1) return 1;
    return b.daysSince - a.daysSince;
  }).slice(0, 5);
  const rows = sorted.map(s => {
    const when = s.daysSince === -1 ? 'no notes yet' : `last note ${escapeHTML(s.lastObservation)} (${s.daysSince}d ago)`;
    return `<li><a href="#" data-stale-kind="${escapeHTML(s.holdingKind)}" data-stale-id="${s.holdingId}">${escapeHTML(s.ticker)}</a> <span class="dim">— ${when}</span></li>`;
  }).join('');
  el.innerHTML = `
    <div class="stale-banner">
      ⚠ <strong>${stale.length}</strong> holding${stale.length === 1 ? '' : 's'} ha${stale.length === 1 ? 's' : 've'} no thesis updates in 90+ days.
      <ul class="stale-list">${rows}</ul>
    </div>
  `;
  // Wire ticker clicks → open holding detail.
  el.querySelectorAll('[data-stale-kind]').forEach(a => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      openHoldingDetail(a.dataset.staleKind, parseInt(a.dataset.staleId, 10));
    });
  });
}

// Spec 9b D7+D8 — Bottleneck (stocks) + Phase (crypto) donuts on Summary.
// Conditional render: only show when ≥50% of holdings have a tagged score.
// Below that threshold, render a placeholder nudging Fin to score more.
function renderTagDonuts(s) {
  const cov = s.tagCoverage || {};
  const cn  = s.counts || {};
  const sections = [];

  function placeholder(title, total, tagged, label) {
    const pct = total > 0 ? Math.round((tagged / total) * 100) : 0;
    return `
      <div class="donut-card placeholder">
        <div class="donut-title">${escapeHTML(title)}</div>
        <div class="donut-placeholder">
          <p>Available once ≥ 50% of ${escapeHTML(label)} have a framework tag.</p>
          <p class="dim">Currently <strong>${tagged}/${total}</strong> (${pct}%).</p>
        </div>
      </div>
    `;
  }

  function donut(title, svg, legend) {
    const legendHTML = (legend || []).map(row => {
      // SC-01 — bottleneck legend rows carry the tickers on each slice; show
      // them on hover so the slice → holdings mapping is discoverable.
      const tickerTitle = (row.tickers && row.tickers.length)
        ? ` title="${escapeHTML(row.tickers.join(', '))}"` : '';
      return `
      <li>
        <span class="legend-dot" style="background:${row.color}"></span>
        <span class="legend-label"${tickerTitle}>${escapeHTML(row.label)}</span>
        <span class="legend-value num">${escapeHTML(row.valueStr)}</span>
        ${row.pct != null ? `<span class="legend-pct num dim">${row.pct.toFixed(1)}%</span>` : ''}
      </li>`;
    }).join('');
    return `
      <div class="donut-card">
        <div class="donut-title">${escapeHTML(title)}</div>
        <div class="donut-svg">${svg}</div>
        <ul class="donut-legend">${legendHTML}</ul>
      </div>
    `;
  }

  // SC-01 (L2) — render whenever ≥1 stock is on the AI bottleneck chain
  // (was a flat ≥50% coverage gate). Header reads "N of M stocks on the AI
  // bottleneck chain"; below 1, fall back to the score-tagging placeholder.
  const bnTagged = cn.stocksTagged || 0;
  const bnReady = bnTagged >= 1;
  const bnTitle = `${bnTagged} of ${cn.stocks || 0} stocks on the AI bottleneck chain`;
  sections.push(bnReady
    ? donut(bnTitle, s.donuts.bottleneck, s.legends.bottleneck)
    : placeholder('Bottleneck (stocks)', cn.stocks || 0, bnTagged, 'stocks'));

  const phReady = (cov.phase || 0) >= 0.5;
  sections.push(phReady
    ? donut('Cycle phase (crypto)', s.donuts.phase, s.legends.phase)
    : placeholder('Cycle phase (crypto)', cn.crypto || 0, cn.cryptoTagged || 0, 'crypto'));

  return `<div class="donut-row" style="margin-top:1rem">${sections.join('')}</div>`;
}

async function updateStaleScoreBanner() {
  const el = $('#stale-score-banner');
  if (!el) return;
  let stocks = state.stocks;
  let crypto = state.crypto;
  try {
    if (stocks == null) {
      const r = await api('/api/holdings/stocks');
      stocks = state.stocks = r.holdings || [];
    }
    if (crypto == null) {
      const r = await api('/api/holdings/crypto');
      crypto = state.crypto = r.holdings || [];
    }
  } catch (_) {
    return; // silent — banner is a nudge, not critical
  }
  // SC-02 — two honest signals against the real thesis tables (theses_index /
  // crypto_theses), surfaced through the per-holding score overlay
  // (source === 'thesis'). Replaces the old "needs framework scoring" nudge,
  // which read the never-populated framework_scores and so flagged every row.
  //   • Coverage  — holding has no locked thesis at all.
  //   • Freshness — thesis is >90d old OR earnings posted since the lock
  //                 (earnings_urgency === 'revision_needed', stocks only).
  const hasThesis = (h) => !!(h.score && h.score.source === 'thesis');
  const noThesis = [];    // { kind, id, ticker, name }
  const staleThesis = []; // { kind, id, ticker, name, reason, days }
  const classify = (h, kind, ticker) => {
    if (!hasThesis(h)) {
      noThesis.push({ kind, id: h.id, ticker, name: h.name });
      return;
    }
    const days = h.score.staleDays || 0;
    const revision = h.score.earningsUrgency === 'revision_needed';
    if (days > 90 || revision) {
      staleThesis.push({ kind, id: h.id, ticker, name: h.name,
        reason: revision ? 'earnings since update' : `${days}d old`, days });
    }
  };
  for (const h of (stocks || [])) classify(h, 'stock', h.ticker || h.name);
  for (const h of (crypto || [])) classify(h, 'crypto', h.symbol);

  if (noThesis.length === 0 && staleThesis.length === 0) {
    el.innerHTML = '';
    return;
  }
  staleThesis.sort((a, b) => (b.days || 0) - (a.days || 0));

  const linkItem = (f, suffix) =>
    `<li><a href="#" data-stale-score-kind="${escapeHTML(f.kind)}" data-stale-score-id="${f.id}">${escapeHTML(f.ticker)}</a> <span class="dim">— ${escapeHTML(f.name)}</span>${suffix || ''}</li>`;

  const blocks = [];
  if (noThesis.length) {
    const items = noThesis.slice(0, 10).map(f => linkItem(f)).join('');
    blocks.push(`
      <details class="stale-banner stale-banner-collapsible">
        <summary>
          📋 <strong>${noThesis.length}</strong> holding${noThesis.length === 1 ? '' : 's'} without a thesis.
          <span class="dim">Click to expand.</span>
        </summary>
        <ul class="stale-list">${items}</ul>
        ${noThesis.length > 10 ? `<p class="dim">+ ${noThesis.length - 10} more…</p>` : ''}
      </details>`);
  }
  if (staleThesis.length) {
    const items = staleThesis.slice(0, 10).map(f =>
      linkItem(f, ` · <span class="amber-text">${escapeHTML(f.reason)}</span>`)).join('');
    blocks.push(`
      <details class="stale-banner stale-banner-collapsible">
        <summary>
          ⚠ <strong>${staleThesis.length}</strong> thesis refresh${staleThesis.length === 1 ? '' : 'es'} due — >90d or earnings since update.
          <span class="dim">Click to expand.</span>
        </summary>
        <ul class="stale-list">${items}</ul>
        ${staleThesis.length > 10 ? `<p class="dim">+ ${staleThesis.length - 10} more…</p>` : ''}
      </details>`);
  }
  el.innerHTML = blocks.join('');
  // Wire ticker links → open holding detail page directly.
  el.querySelectorAll('[data-stale-score-kind]').forEach(a => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      openHoldingDetail(a.dataset.staleScoreKind, parseInt(a.dataset.staleScoreId, 10));
    });
  });
}

// flashOnRender walks every [data-flash-id] element on the page, compares
// its data-flash-value attribute to the previously-rendered value, and adds
// a .flash-up / .flash-down class if it moved. The class self-removes on
// animationend so consecutive ticks keep flashing.
const prevFlashValues = {};
function flashOnRender() {
  for (const el of document.querySelectorAll('[data-flash-id]')) {
    const id = el.dataset.flashId;
    const raw = el.dataset.flashValue;
    if (raw === '' || raw == null) continue;
    const newV = parseFloat(raw);
    if (!Number.isFinite(newV)) continue;
    const prevV = prevFlashValues[id];
    if (prevV != null && Math.abs(newV - prevV) > 0.001) {
      const dir = newV > prevV ? 'up' : 'down';
      el.classList.remove('flash-up', 'flash-down');
      // Force reflow so the same class re-applied tick-after-tick re-fires
      // the animation. Reading offsetWidth is the canonical trick.
      void el.offsetWidth;
      el.classList.add(`flash-${dir}`);
      el.addEventListener('animationend', () => {
        el.classList.remove('flash-up', 'flash-down');
      }, { once: true });
    }
    prevFlashValues[id] = newV;
  }
}

// formatMoney mirrors the server's fmtMoney for client-side fallbacks.
function formatMoney(usd) {
  const abs = Math.abs(usd);
  if (abs >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000)    return `$${Math.round(usd).toLocaleString('en-US')}`;
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// ---------- heatmap ------------------------------------------------------

const HEATMAP_MODES = ['market_cap', 'my_holdings', 'pnl', 'sectors'];
// full = the change that gets the strongest colour (the same numbers as Periods in internal/heatmap/sectors.go)
const HEATMAP_PERIODS = [{ v: '1d', l: '1 day', full: 3 }, { v: '1w', l: '1 week', full: 6 }, { v: '1m', l: '1 month', full: 12 }, { v: 'ytd', l: 'Year to date', full: 30 }];

async function renderHeatmap() {
  const content = $('#content');
  const w = Math.max(640, Math.floor(window.innerWidth - 64));
  const h = Math.floor(w * 0.55);

  // Spec 6 D2 — load mode preference (lazy; persists on change).
  if (state.heatmapMode == null) {
    try {
      const r = await api('/api/preferences/heatmap_mode');
      const v = r.value;
      state.heatmapMode = HEATMAP_MODES.includes(v) ? v : 'market_cap';
    } catch (_) { state.heatmapMode = 'market_cap'; }
  }
  const mode = state.heatmapMode;

  const period = mode === 'sectors' ? HEATMAP_PERIODS.find((p) => p.v === state.heatmapPeriod) || HEATMAP_PERIODS[0] : null;
  const legendStops = [-3, -2, -1, 0, 1, 2, 3];
  const stopScale = period ? period.full / 3 : 1;

  const sectorOptions = ['', ...SECTORS]
    .map((s) => `<option value="${escapeHTML(s)}" ${s === state.heatmapSector ? 'selected' : ''}>${s === '' ? 'All sectors' : escapeHTML(s)}</option>`)
    .join('');

  const modeOptions = [
    { v: 'market_cap', l: 'Market cap (S&P 500)' },
    { v: 'my_holdings', l: 'My holdings (position value)' },
    // Backlog polish 2026-05-17 — third mode: size by |P&L|.
    { v: 'pnl',         l: 'My holdings (P&L size)' },
    { v: 'sectors',     l: 'Sectors: my stocks, watchlist, sector ETFs' },
  ].map(o => `<option value="${o.v}" ${o.v === mode ? 'selected' : ''}>${o.l}</option>`).join('');

  const caption =
      period                 ? `Held and watched stocks beside the sector ETFs · ${period.l.toLowerCase()} · tiles do not show size`
    : mode === 'pnl'         ? 'Your portfolio · sized by |P&L| · biggest winners/losers loudest'
    : mode === 'my_holdings' ? 'Your portfolio · sized by position value · colored by daily change'
    :                          'S&P 500 · sized by market cap · colored by daily change';

  const legendHTML = `
    <div class="heatmap-legend">
      <span>View</span>
      <select id="heatmap-mode" class="hm-select">${modeOptions}</select>
      <span style="margin-left:0.6rem">Sector</span>
      <select id="heatmap-sector" class="hm-select">${sectorOptions}</select>
      ${period ? `<select id="heatmap-period" class="hm-select" aria-label="Period">${HEATMAP_PERIODS.map((p) => `<option value="${p.v}" ${p === period ? 'selected' : ''}>${p.l}</option>`).join('')}</select>` : ''}
      <span style="margin-left:1rem">${period ? period.l : 'Daily'} %</span>
      <span class="stops">
        ${legendStops.map(s => `
          <span class="stop">
            <span class="swatch" style="background:${tileColor(s)}"></span>
            <span class="lbl">${s > 0 ? '+' : ''}${s * stopScale}</span>
          </span>
        `).join('')}
      </span>
      <span style="margin-left:auto" class="dim">held = amber stripe · hover for details</span>
    </div>
    <div class="heatmap-caption">${escapeHTML(caption)}</div>
  `;

  content.innerHTML = legendHTML + `<div class="heatmap-wrap" id="heatmap-svg">loading…</div>
    <div class="heatmap-note">
      ${ period                 ? '<span id="heatmap-asof"></span> There is no free source for the members of a whole index, so this covers your stocks, your watchlist and the sector ETFs. Every stock tile is the same size, ETFs twice that. Changes are in each stock’s own currency, without dividends.'
       : mode === 'pnl'         ? "Tile area = |P&L| dollars. A position up $5k draws the same as one down $5k. Color still encodes today's daily change."
       : mode === 'my_holdings' ? 'Only your active stock holdings are shown. Empty sectors hidden.'
       :                          'Live prices populated on each refresh; tiles update silently when the background scheduler runs.'}
    </div>`;

  $('#heatmap-mode').addEventListener('change', async (ev) => {
    const v = ev.target.value;
    const safe = HEATMAP_MODES.includes(v) ? v : 'market_cap';
    state.heatmapMode = safe;
    try {
      await api('/api/preferences/heatmap_mode', {
        method: 'PUT',
        body: JSON.stringify({ value: safe }),
      });
    } catch (e) {
      console.warn('heatmap_mode persist failed', e.message);
    }
    renderHeatmap();
  });

  $('#heatmap-period')?.addEventListener('change', (ev) => {
    state.heatmapPeriod = ev.target.value;
    renderHeatmap();
  });

  $('#heatmap-sector').addEventListener('change', (ev) => {
    state.heatmapSector = ev.target.value;
    renderHeatmap();
  });

  try {
    const params = new URLSearchParams({ w: String(w), h: String(h), mode });
    if (period) params.set('p', period.v);
    if (state.heatmapSector) params.set('sector', state.heatmapSector);
    const res = await fetch(`/api/heatmap.svg?${params}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const svg = await res.text();
    $('#heatmap-svg').innerHTML = svg;
    if (period && $('#heatmap-asof')) {
      const asOf = res.headers.get('X-Heatmap-As-Of');
      const missing = res.headers.get('X-Heatmap-Missing');
      $('#heatmap-asof').textContent = `${asOf ? `Closes to ${asOf}.` : 'No closes yet: they load overnight.'}${missing ? ` No figure for ${missing}.` : ''}`;
    }
  } catch (err) {
    $('#heatmap-svg').innerHTML = `<div class="empty"><div class="loss">heatmap failed: ${escapeHTML(err.message)}</div></div>`;
  }
}

// ---------- news --------------------------------------------------------

async function renderNews(scope) {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading news…</div>';

  // Spec 9b D10 — filter mode persisted in user_preferences.news_filter_mode.
  if (state.newsFilterMode == null) {
    try {
      const r = await api('/api/preferences/news_filter_mode');
      state.newsFilterMode = r.value === 'mine' ? 'mine' : 'all';
    } catch (_) { state.newsFilterMode = 'all'; }
  }
  const filterQS = state.newsFilterMode === 'mine' ? '?filter=mine' : '';

  try {
    const [feed, macroData] = await Promise.all([
      api((scope === 'market' ? '/api/news/market' : '/api/news/crypto') + filterQS),
      // Macro cards only on the market tab (D11 spec scope).
      scope === 'market' ? api('/api/macro').catch(() => ({ upcoming: [], recent: [] })) : Promise.resolve(null),
    ]);
    renderFeed(feed, scope, macroData);
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">news failed: ${escapeHTML(err.message)}</div></div>`;
  }
}

function renderFeed(feed, scope, macroData) {
  const content = $('#content');
  const articles = feed.articles || [];

  // Spec 9b D10 — toggle at the top.
  const filterMode = state.newsFilterMode || 'all';
  const filterToggle = `
    <div class="news-filter-toggle" role="tablist" aria-label="News filter">
      <button class="nf-btn ${filterMode === 'all' ? 'active' : ''}" data-filter="all" role="tab">All news</button>
      <button class="nf-btn ${filterMode === 'mine' ? 'active' : ''}" data-filter="mine" role="tab">My holdings + watchlist</button>
    </div>
  `;

  // Spec 9b D11 — macro cards (market tab only).
  let macroHTML = '';
  if (scope === 'market' && macroData) {
    macroHTML = renderMacroCards(macroData);
  }

  let banner = '';
  if (feed.source === 'unconfigured') {
    const key = scope === 'market' ? 'NEWSAPI_API_KEY' : 'CRYPTOPANIC_API_KEY';
    banner = `<div class="warn-panel" style="margin-bottom:1rem">
      <div class="head">no api key configured</div>
      <div>Add <code style="font-family:var(--font-mono)">${key}</code> to <code style="font-family:var(--font-mono)">/etc/ft/env</code> on jarvis and restart ft.service. Free tier at
      ${scope === 'market' ? 'newsapi.org' : 'cryptopanic.com'}, ~100 requests/day, plenty for hourly cache.</div>
    </div>`;
  }

  // Spec 12 D10a — F&G placement.
  //   News tab → CNN Stocks F&G via /api/feargreed/stocks
  //   Crypto News tab → Alternative.me Crypto F&G via /api/feargreed
  // Both reuse the same chip element (#fg-chip) but the loader picks the
  // right endpoint via scope.
  const fgChip = `<div id="fg-chip" class="fg-chip">fear &amp; greed: loading…</div>`;

  if (articles.length === 0) {
    content.innerHTML = filterToggle + macroHTML + banner + fgChip +
      `<div class="empty">${filterMode === 'mine' ? 'No matching articles for your holdings + watchlist.' : 'No articles to show.'}</div>`;
    wireNewsToggle(scope);
    return;
  } else {
    const list = articles.map((a, idx) => {
      const sentClass = a.sentiment === 'positive' ? 'gain' : a.sentiment === 'negative' ? 'loss' : 'dim';
      const time = a.publishedAt ? new Date(a.publishedAt).toLocaleString() : '';
      return `
        <article class="news-item" data-news-idx="${idx}">
          <div class="news-meta">
            <span class="news-source">${escapeHTML(a.source || 'unknown')}</span>
            <span class="news-time">${escapeHTML(time)}</span>
            ${a.sentiment ? `<span class="news-sent ${sentClass}">${a.sentiment}</span>` : ''}
            <button class="btn-ghost news-note-btn" data-news-note="${idx}" title="Add thesis note from this article">📝 Note this</button>
          </div>
          <a class="news-title" href="${escapeHTML(a.url)}" target="_blank" rel="noopener noreferrer">${escapeHTML(a.title)}</a>
          ${a.summary ? `<p class="news-summary">${escapeHTML(a.summary)}</p>` : ''}
        </article>
      `;
    }).join('');
    content.innerHTML = filterToggle + macroHTML + banner + fgChip + `<div class="news-list">${list}</div>`;
    // Spec 11 D5 — wire Note-this buttons.
    document.querySelectorAll('[data-news-note]').forEach(btn => {
      btn.addEventListener('click', () => {
        const a = articles[parseInt(btn.dataset.newsNote, 10)];
        if (!a) return;
        openNoteFromNewsItem(a, scope);
      });
    });
  }

  wireNewsToggle(scope);
  // Spec 12 D10a — both tabs get an F&G chip; endpoint depends on scope.
  loadFearGreed(scope);
}

// Spec 11 D5 — open Add Note modal from a news article. The user picks a
// target holding (or watchlist) via the second-stage chooser. If we can
// auto-match a ticker from the article text, default-select it.
async function openNoteFromNewsItem(article, scope) {
  // Build candidate list from current holdings + watchlist.
  let stocks = state.stocks, crypto = state.crypto, watchlist = state.watchlist;
  try {
    if (stocks == null) { const r = await api('/api/holdings/stocks'); stocks = state.stocks = r.holdings || []; }
    if (crypto == null) { const r = await api('/api/holdings/crypto'); crypto = state.crypto = r.holdings || []; }
    if (watchlist == null) { const r = await api('/api/watchlist'); watchlist = state.watchlist = r.watchlist || []; }
  } catch (_) { /* tolerate partial */ }
  // Candidate items: { label, targetKind, targetId, ticker, holdingKind }
  const candidates = [];
  for (const h of (stocks || [])) {
    if (h.ticker || h.name) candidates.push({ label: `${h.ticker || h.name} — ${h.name}`, targetKind: 'holding', targetId: h.id, ticker: (h.ticker || h.name), holdingKind: 'stock' });
  }
  for (const h of (crypto || [])) {
    candidates.push({ label: `${h.symbol} — ${h.name} (crypto)`, targetKind: 'holding', targetId: h.id, ticker: h.symbol, holdingKind: 'crypto' });
  }
  for (const w of (watchlist || [])) {
    candidates.push({ label: `${w.ticker} — ${w.companyName || w.kind} (watchlist)`, targetKind: 'watchlist', targetId: w.id, ticker: w.ticker, holdingKind: w.kind });
  }
  // Try to auto-match ticker by scanning title+summary.
  const hay = ((article.title || '') + ' ' + (article.summary || '')).toUpperCase();
  let preselect = null;
  for (const c of candidates) {
    const needle = c.ticker.toUpperCase();
    if (needle && hay.includes(needle)) { preselect = c; break; }
  }
  // If exactly one auto-match, jump straight to the modal.
  if (preselect) {
    openAddNoteModal({
      targetKind: preselect.targetKind,
      targetId: preselect.targetId,
      ticker: preselect.ticker,
      holdingKind: preselect.holdingKind,
      prefill: { observationText: article.title || '', sourceUrl: article.url || '', sourceKind: 'news' },
      onSaved: () => { /* no detail-page refresh; news tab unchanged */ },
    });
    return;
  }
  // Otherwise, open a small target-picker modal.
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  const opts = candidates.map((c, i) => `<option value="${i}">${escapeHTML(c.label)}</option>`).join('');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Add note — pick target</div>
            <div class="desc">${escapeHTML((article.title || '').slice(0, 120))}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="form-row">
            <label for="np-pick">Holding / watchlist entry</label>
            <select id="np-pick">${opts}</select>
          </div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="np-cancel">Cancel</button>
          <button class="btn-primary" id="np-next">Next →</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#np-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#np-next').addEventListener('click', () => {
    const c = candidates[parseInt($('#np-pick').value, 10)];
    if (!c) return;
    openAddNoteModal({
      targetKind: c.targetKind,
      targetId: c.targetId,
      ticker: c.ticker,
      holdingKind: c.holdingKind,
      prefill: { observationText: article.title || '', sourceUrl: article.url || '', sourceKind: 'news' },
    });
  });
}

function wireNewsToggle(scope) {
  for (const btn of document.querySelectorAll('.nf-btn')) {
    btn.addEventListener('click', async () => {
      const v = btn.dataset.filter === 'mine' ? 'mine' : 'all';
      state.newsFilterMode = v;
      try {
        await api('/api/preferences/news_filter_mode', {
          method: 'PUT',
          body: JSON.stringify({ value: v }),
        });
      } catch (e) {
        console.warn('news_filter_mode persist failed', e.message);
      }
      renderNews(scope);
    });
  }
}

// Spec 9b D11 — Macro Economics cards.
function renderMacroCards(d) {
  const upcoming = d.upcoming || [];
  const recent = d.recent || [];
  if (upcoming.length === 0 && recent.length === 0) return '';

  const kindEmoji = (k) => ({
    cpi:  '📈',
    fomc: '🏛️',
    nfp:  '👷',
    pce:  '💵',
    gdp:  '📊',
  })[k] || '📅';

  const daysToCard = (ev) => {
    const t = new Date(ev.date + 'T12:00:00Z').getTime();
    const days = Math.round((t - Date.now()) / (1000 * 60 * 60 * 24));
    let label;
    if (days === 0) label = 'today';
    else if (days === 1) label = 'tomorrow';
    else if (days > 0) label = `in ${days}d`;
    else label = `${-days}d ago`;
    const tone = days <= 1 ? 'macro-soon' : days <= 7 ? 'macro-near' : 'macro-far';
    return `
      <a class="macro-card ${tone}" href="${escapeHTML(ev.url)}" target="_blank" rel="noopener noreferrer">
        <span class="macro-emoji">${kindEmoji(ev.kind)}</span>
        <span class="macro-body">
          <span class="macro-label">${escapeHTML(ev.label)}</span>
          <span class="macro-when">${escapeHTML(label)} · ${escapeHTML(ev.date)}</span>
        </span>
      </a>
    `;
  };

  const upcomingHTML = upcoming.length ? `
    <div class="macro-section">
      <div class="macro-section-head">Upcoming · next 14 days</div>
      <div class="macro-cards">${upcoming.map(daysToCard).join('')}</div>
    </div>
  ` : '';

  const recentHTML = recent.length ? `
    <div class="macro-section">
      <div class="macro-section-head">Recent · last 7 days</div>
      <div class="macro-cards">${recent.map(ev => `
        <a class="macro-card macro-past" href="${escapeHTML(ev.url)}" target="_blank" rel="noopener noreferrer">
          <span class="macro-emoji">${kindEmoji(ev.kind)}</span>
          <span class="macro-body">
            <span class="macro-label">${escapeHTML(ev.label)}</span>
            <span class="macro-when dim">Released ${escapeHTML(ev.date)}</span>
          </span>
        </a>
      `).join('')}</div>
    </div>
  ` : '';

  return `<div class="macro-block">${upcomingHTML}${recentHTML}</div>`;
}

async function loadFearGreed(scope) {
  const el = $('#fg-chip');
  if (!el) return;
  // Spec 12 D10a — pick endpoint by scope. crypto: alternative.me;
  // market: CNN. Both return the same {value, classification} shape.
  const endpoint = scope === 'market' ? '/api/feargreed/stocks' : '/api/feargreed';
  const label = scope === 'market' ? 'stocks fear &amp; greed' : 'crypto fear &amp; greed';
  try {
    const fg = await api(endpoint);
    if (fg.value == null) {
      el.textContent = (scope === 'market' ? 'stocks ' : 'crypto ') + 'fear & greed: unavailable';
      el.classList.add('dim');
      return;
    }
    const v = fg.value;
    const tone = v >= 75 ? 'gain' : v >= 55 ? 'gain dim' : v >= 45 ? 'dim' : v >= 25 ? 'loss dim' : 'loss';
    el.innerHTML = `${label}: <span class="${tone}" style="font-weight:600">${v}</span> · ${escapeHTML(fg.classification || '')}`;
  } catch (_) {
    el.textContent = (scope === 'market' ? 'stocks ' : 'crypto ') + 'fear & greed: error';
  }
}

// Match heatmap.TileColor in Go: lerp neutral → gain/loss across ±3%, clamped.
function tileColor(changePct) {
  const neutral = [38, 46, 60];
  const gain = [16, 200, 124];
  const loss = [245, 80, 110];
  const clamped = Math.max(-3, Math.min(3, changePct));
  const t = Math.abs(clamped) / 3;
  const target = clamped >= 0 ? gain : loss;
  const lerp = (a, b) => Math.round(a + (b - a) * t);
  return `rgb(${lerp(neutral[0], target[0])},${lerp(neutral[1], target[1])},${lerp(neutral[2], target[2])})`;
}

// ---------- stocks table --------------------------------------------------

// SC-42 — eToro broker levels, shown alongside FT's own stop/TP in the Stocks
// tab. FT's manual stop and alert logic are unchanged; this is a read-only
// second line. Cached ~60 s; empty in demo mode (server-side).
let _etoroLevels = { at: 0, byTicker: null };

async function getEtoroLevels() {
  if (state.demo) return null;
  if (_etoroLevels.byTicker && Date.now() - _etoroLevels.at < 60000) return _etoroLevels.byTicker;
  try {
    const r = await api('/api/etoro/sync');
    const m = {};
    for (const e of r.effective || []) {
      // Prefer the long leg if a ticker is held both ways.
      if (!m[e.ticker] || e.direction === 'long') m[e.ticker] = e;
    }
    _etoroLevels = { at: Date.now(), byTicker: r.configured ? m : null };
  } catch (_) {
    _etoroLevels = { at: Date.now(), byTicker: null };
  }
  return _etoroLevels.byTicker;
}

// One small line under FT's SL/TP cell. Levels are in the instrument's own
// currency, so no currency symbol.
function etoroLevelLine(levels, ticker, kind) {
  if (!levels || !ticker) return '';
  const e = levels[String(ticker).toUpperCase()];
  if (!e) return '';
  if (kind === 'sl') {
    if (e.hasNoSl) return '<div class="etoro-level warn" title="No stop-loss is set on any eToro lot for this holding">⚠ no eToro SL</div>';
    const partial = e.lotsWithoutSl > 0 ? ` <span title="${e.lotsWithoutSl} of ${e.lotCount} lots have no stop">(${e.lotCount - e.lotsWithoutSl}/${e.lotCount} lots)</span>` : '';
    return `<div class="etoro-level" title="Highest stop-loss across your eToro lots">eToro ${fmtNum2.format(e.slEffective)}${partial}</div>`;
  }
  if (e.hasNoTp) return '<div class="etoro-level dim" title="No take-profit set at eToro">no eToro TP</div>';
  return `<div class="etoro-level" title="Lowest take-profit across your eToro lots">eToro ${fmtNum2.format(e.tpEffective)}</div>`;
}

// SC-44 — eToro holdings reconcile approval queue. Value changes on matched
// holdings sync silently server-side; adds/removals wait here for approval.
// Rendered at the top of the Stocks tab (stock and crypto proposals both).
async function renderEtoroProposals() {
  const host = $('#etoro-proposals');
  if (!host || state.demo) return;
  let ps = [];
  try {
    const r = await api('/api/etoro/reconcile/proposals');
    ps = r.proposals || [];
  } catch (_) { return; }
  if (!ps.length) { host.innerHTML = ''; return; }
  const row = (p) => {
    const kind = p.kind === 'crypto' ? '<span class="recon-cfd" title="Routes to the Crypto tab (eToro wallet)">crypto</span>' : '';
    let detail;
    if (p.action === 'add') {
      detail = `eToro ${reconUnits(p.etoroUnits)} units · ${fmtUSD.format(p.etoroInvestedUsd || 0)} invested${p.etoroLots > 1 ? ` · ${p.etoroLots} lots` : ''}`;
    } else {
      detail = `no longer at eToro · FT shows ${fmtUSD.format(p.ftInvestedUsd || 0)} invested`;
    }
    const warn = p.action === 'remove' && p.hasThesisLink
      ? '<span class="recon-badge confirm" title="This holding has a thesis. Removing soft-deletes it; the thesis and history are kept.">thesis</span>'
      : '';
    const verb = p.action === 'add' ? 'Add' : 'Remove';
    return `<div class="recon-row etoro-prop-row" data-id="${p.id}">
      <span class="etoro-prop-act ${p.action}">${p.action === 'add' ? '+' : '−'}</span>
      <span class="recon-tk">${escapeHTML(p.ticker)}</span>
      <span class="recon-nm">${escapeHTML(p.name || '')} ${kind} ${warn}</span>
      <span class="recon-dt dim">${detail}</span>
      <span class="etoro-prop-btns">
        <button class="btn-ghost etoro-prop-approve" data-id="${p.id}">${verb}</button>
        <button class="btn-ghost etoro-prop-dismiss" data-id="${p.id}" title="Hide this proposal while the difference persists">Dismiss</button>
      </span>
    </div>`;
  };
  const adds = ps.filter((p) => p.action === 'add');
  const removes = ps.filter((p) => p.action === 'remove');
  const section = (title, hint, rows) => rows.length ? `
    <div class="recon-section">
      <div class="recon-section-head">${title} <span class="dim">${rows.length}</span>
        <span class="recon-section-hint dim">${hint}</span></div>
      ${rows.map(row).join('')}
    </div>` : '';
  host.innerHTML = `
    <div class="etoro-proposals">
      <div class="etoro-proposals-head">eToro changes need your approval
        <span class="dim">— values on matched holdings already sync automatically</span></div>
      ${section('Held at eToro, missing in FT', 'approve to add', adds)}
      ${section('In FT, no longer held at eToro', 'approve to soft-delete (thesis and history kept)', removes)}
      <div class="etoro-prop-msg dim" id="etoro-prop-msg"></div>
    </div>`;
  const decide = async (btn, action) => {
    const msg = $('#etoro-prop-msg');
    host.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const r = await api(`/api/etoro/reconcile/proposals/${btn.dataset.id}/${action}`, { method: 'POST' });
      if (msg) msg.textContent = r.result || 'done';
      if (action === 'approve') {
        state.stocks = null;
        state.crypto = null;
        await loadActiveTab();
        return;
      }
      await renderEtoroProposals();
    } catch (e) {
      if (msg) msg.textContent = e.message;
      await renderEtoroProposals();
    }
  };
  host.querySelectorAll('.etoro-prop-approve').forEach((b) => b.addEventListener('click', () => decide(b, 'approve')));
  host.querySelectorAll('.etoro-prop-dismiss').forEach((b) => b.addEventListener('click', () => decide(b, 'dismiss')));
}

async function renderStocks() {
  const rows = state.stocks;
  const etoroLevels = await getEtoroLevels(); // SC-42
  // Spec 9f D6 — fetch sector tag map (5-min cache).
  const sectorTagMap = await getSectorTagMap();
  // Spec 12 D5g — P&L currency toggle. Load preference once; fall back to USD.
  if (state.pnlCurrency == null) {
    try {
      const r = await api('/api/preferences/pnl_currency');
      state.pnlCurrency = r.value === 'EUR' ? 'EUR' : 'USD';
    } catch (_) { state.pnlCurrency = 'USD'; }
  }
  // FX EUR→USD snapshot for the conversion. Re-uses summary's cached
  // value when present; otherwise fetch a fresh summary in the
  // background and re-render on completion.
  let fxEURUSD = (state.summary && state.summary.fxEURUSD) || 0;
  if (!fxEURUSD) {
    try {
      const s = await api('/api/summary');
      state.summary = s;
      fxEURUSD = s.fxEURUSD || 1.08;
    } catch (_) { fxEURUSD = 1.08; }
  }
  if (rows.length === 0) {
    $('#content').innerHTML = `<div id="etoro-proposals"></div>
      <div class="empty">
        <div>No stock holdings yet.</div>
        <div class="hint">Run <code>sudo -u ft /opt/ft/bin/ft seed</code> on the server to load demo data, or wait for xlsx import (Phase B).</div>
      </div>
    `;
    return;
  }

  // Summary chips
  let totalInvested = 0;
  let totalValue = 0;
  let totalPnl = 0;
  let countPnlable = 0;
  const alertCount = { red: 0, amber: 0, green: 0, neutral: 0 };
  for (const r of rows) {
    totalInvested += r.investedUsd || 0;
    if (r.metrics.currentValueUsd != null) {
      totalValue += r.metrics.currentValueUsd;
      countPnlable++;
    }
    if (r.metrics.pnlUsd != null) totalPnl += r.metrics.pnlUsd;
    if (r.alert && alertCount[r.alert.status] != null) alertCount[r.alert.status]++;
  }
  const totalPnlPct = totalInvested > 0 ? (totalPnl / totalInvested) * 100 : null;

  const chips = `
    <div class="summary-row">
      <div class="chip">
        <div class="label">Holdings</div>
        <div class="value">${rows.length}</div>
      </div>
      <div class="chip">
        <div class="label">Invested</div>
        <div class="value">${fmtUSD.format(totalInvested)}</div>
      </div>
      <div class="chip">
        <div class="label">Value</div>
        <div class="value">${countPnlable > 0 ? fmtUSD.format(totalValue) : '—'}</div>
      </div>
      <div class="chip">
        <div class="label">P&amp;L $</div>
        <div class="value ${totalPnl > 0 ? 'gain' : totalPnl < 0 ? 'loss' : ''}">${countPnlable > 0 ? fmtUSD.format(totalPnl) : '—'}</div>
      </div>
      <div class="chip">
        <div class="label">P&amp;L %</div>
        <div class="value ${totalPnlPct > 0 ? 'gain' : totalPnlPct < 0 ? 'loss' : ''}">${totalPnlPct != null ? `${totalPnlPct > 0 ? '+' : ''}${fmtNum2.format(totalPnlPct)}%` : '—'}</div>
      </div>
      <div class="chip">
        <div class="label">Alerts</div>
        <div class="value"><span class="alert-red">${alertCount.red}</span> <span class="alert-amber">${alertCount.amber}</span> <span class="alert-green">${alertCount.green}</span></div>
      </div>
    </div>
  `;

  // Table — Spec 12 D5 canonical column order. SL/TP now render as
  // price | %, "Stop Loss" → "Proposed SL", and 12m vol slots in between
  // distance-to-SL and earnings.
  const body = rows.map((r) => {
    const m = r.metrics;
    const a = r.alert || { status: 'neutral', triggers: [] };
    const badge = `
      <span class="alert-badge ${a.status}" title="${escapeHTML(a.triggers.join(' · ') || 'no triggers')}">
        <span class="dot"></span>${a.status}
      </span>
    `;
    const noteCell = r.note
      ? `<td class="note-cell"><span class="note-bubble" data-note="${escapeHTML(r.note)}" tabindex="0" aria-label="Show note" title="Hover for full note">💬</span></td>`
      : `<td></td>`;
    // Spec 12 D5b — combined price|% cell. Falls back to "—" when one
    // side is missing.
    // SC-08 — Proposed SL prefers the resolved effective stop (manual override
    // wins, else the sl_method computation) over the raw manual field.
    const proposedSL = proposedLevelCell(m.effectiveSlPrice ?? r.stopLoss, r.suggestedSlPct, r.avgOpenPrice, r.currentPrice, 'sl');
    const proposedTP = proposedLevelCell(r.takeProfit, r.suggestedTpPct, r.avgOpenPrice, r.currentPrice, 'tp');
    const sparkSvg = r.sparklineSvg || '<span class="sparkline-empty">—</span>';
    const tickerCell = `<span class="ticker-hover" data-row-id="${r.id}" data-row-kind="stock" tabindex="0">${escapeHTML(r.ticker || '—')}</span>`;
    const vol12mCell = r.volatility12mPct != null
      ? `<td class="num" title="Annualized 12m realized volatility">${fmtNum1.format(r.volatility12mPct)}%</td>`
      : `<td class="num dim">—</td>`;
    return `
      <tr data-row-id="${r.id}" data-row-kind="stock">
        <td>${badge}</td>
        <td class="holding-name-cell" data-holding-detail="stock:${r.id}" title="Open detail page">
          <div>${escapeHTML(r.name)}</div>
          <div class="ticker">${tickerCell}${r.category ? ' · <span class="dim">' + escapeHTML(r.category) + '</span>' : ''}</div>
          <div class="row-class-line">${positionClassToggle(r)}</div>
          ${sectorFlowPill(r.sectorUniverseId, sectorTagMap)}
        </td>
        <td class="num">${fmtUSD.format(r.investedUsd)}</td>
        <td class="num">${dash(r.avgOpenPrice, fmtNum2)}</td>
        <td class="num" data-flash-id="stock-${r.id}-price" data-flash-value="${r.currentPrice ?? ''}">${dash(r.currentPrice, fmtNum2)}</td>
        <td class="num" data-flash-id="stock-${r.id}-pnl" data-flash-value="${m.pnlUsd ?? ''}">${pnlCurrencyCell(m.pnlUsd, state.pnlCurrency, fxEURUSD)}</td>
        <td class="num">${pct(m.pnlPct, 2)}</td>
        <td class="num">${dash(r.rsi14, fmtNum2)}</td>
        <td class="num">${proposedSL}${needsLevelsMark(m)}${etoroLevelLine(etoroLevels, r.ticker, 'sl')}<div class="sl-method-row">${slMethodToggle(r, m)}</div></td>
        <td class="num">${proposedTP}${etoroLevelLine(etoroLevels, r.ticker, 'tp')}</td>
        <td class="num">${distToSlCell(m.distanceToSlPct)}</td>
        <td class="num">${distToTpCell(m.distanceToTpPct)}</td>
        ${vol12mCell}
        <td>${earningsCell(r.earningsDate, r.calendar)}</td>
        <td>${exDivCell(r.exDividendDate)}</td>
        <td class="sparkline-cell">${sparkSvg}</td>
        <td>${scoreCell(r.score, true, 'stock', r.id)}</td>
        <td class="market-cell">${marketCell(r.market)}</td>
        ${noteCell}
        <td><button class="row-edit" data-row-id="${r.id}" data-row-kind="stock" title="Edit">✎</button></td>
      </tr>
    `;
  }).join('');

  const toolbar = `
    <div class="table-toolbar">
      <button class="btn-ghost" id="add-stock">+ Add stock</button>
      ${state.demo ? '' : '<button class="btn-ghost" id="stocks-etoro-recon" title="Manual fallback: upload an eToro .xlsx statement (account opening date → today) and reconcile it against your holdings">⬆ Reconcile with eToro statement</button>'}
      <a class="btn-ghost" href="/api/export.csv?tab=stocks" download title="Download current rows as CSV">⬇ Download CSV</a>
    </div>
  `;

  // Spec 12 D5d — header tooltips on technical / risk metric headers.
  $('#content').innerHTML = '<div id="etoro-proposals"></div>' + chips + toolbar + `
    <div class="tablewrap">
      <table class="holdings">
        <thead>
          <tr>
            <th>Alert</th>
            <th>Name / Ticker</th>
            <th class="num">Invested $</th>
            <th class="num">Avg Open</th>
            <th class="num">Current</th>
            <th class="num" title="Profit/loss in absolute terms. Click $/€ to toggle display currency.">
              P&amp;L
              <span class="pnl-ccy-toggle">
                <button class="pcy-btn ${state.pnlCurrency === 'USD' ? 'active' : ''}" data-pcy="USD">$</button>
                <button class="pcy-btn ${state.pnlCurrency === 'EUR' ? 'active' : ''}" data-pcy="EUR">€</button>
              </span>
            </th>
            <th class="num" title="Profit/loss as a percentage of invested capital">P&amp;L %</th>
            <th class="num" title="Relative Strength Index over 14 periods. >70 = overbought, <30 = oversold.">RSI(14)</th>
            <th class="num" title="Effective stop-loss (price | % from current). Manual override wins; otherwise computed from the per-row method — T: Technical (support − vol×ATR), V: Vol-envelope (entry − annual-vol band). Set on eToro manually.">Proposed SL ${explainerMark('proposed-sl')}</th>
            <th class="num" title="Recommended take-profit level (price | % from current). Set on eToro manually.">Proposed TP</th>
            <th class="num">Dist to SL ${explainerMark('dist-to-sl')}</th>
            <th class="num">Dist to TP ${explainerMark('dist-to-tp')}</th>
            <th class="num">12m Vol ${explainerMark('12m-vol')}</th>
            <th title="Next earnings">Earn</th>
            <th title="Next ex-dividend">Ex-Div</th>
            <th title="30-day price sparkline (daily closes).">30-day</th>
            <th title="Latest Jordi framework score. Click to rescore.">Score ${explainerMark('score')}</th>
            <th title="Exchange hours for this ticker">Market</th>
            <th>Note</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  `;

  $('#add-stock').addEventListener('click', () => openHoldingModal({ kind: 'stock', mode: 'add' }));
  $('#stocks-etoro-recon')?.addEventListener('click', openEtoroReconcileModal);
  wireRowActions('stock');
  wireTickerHover('stock');
  renderEtoroProposals(); // SC-44
  // SC-08 — per-row stop-method toggle (Tech / Vol). PUTs the chosen method,
  // then reloads so the server re-resolves the effective stop + metrics.
  for (const btn of document.querySelectorAll('.sl-method-toggle .slm-btn')) {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (btn.classList.contains('active')) return;
      const wrap = btn.closest('.sl-method-toggle');
      const id = wrap && wrap.dataset.rowId;
      const method = btn.dataset.method;
      if (!id || !method) return;
      btn.disabled = true;
      try {
        await api(`/api/holdings/stocks/${id}/sl-method`, {
          method: 'PUT',
          body: JSON.stringify({ slMethod: method }),
        });
        state.stocks = null;
        state.summary = null;
        loadActiveTab();
      } catch (e) {
        btn.disabled = false;
        alert('Could not change stop method: ' + e.message);
      }
    });
  }
  // SC-35 Phase 3 — per-row Hold|Trade toggle. PUTs the new class; the server
  // re-defaults sl_method (hold→vol_envelope, trade→technical) and writes an
  // audit row either way. We only prompt when the flip would DISCARD A MANUAL
  // stop method: a method counts as manual when it deviates from its CURRENT
  // class's default (a deliberate override), and only then if the new class's
  // default would actually replace it. A normal default→default transition is
  // silent — no nag (e.g. an auto Hold→Trade). On proceed the class default
  // wins (keepSlMethod:false); cancel is a no-op.
  const classDefaultSL = (cls) => (cls === 'trade' ? 'technical' : 'vol_envelope');
  for (const btn of document.querySelectorAll('.pos-class-toggle .pc-btn')) {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (btn.classList.contains('active')) return;
      const wrap = btn.closest('.pos-class-toggle');
      const id = wrap && wrap.dataset.rowId;
      const wantClass = btn.dataset.class;
      if (!id || !wantClass) return;
      const curClass = wrap.dataset.class === 'trade' ? 'trade' : 'hold';
      if (wantClass === curClass) return;
      const curMethod = (wrap.dataset.method === 'technical' || wrap.dataset.method === 'vol_envelope') ? wrap.dataset.method : 'vol_envelope';
      const wantDefault = classDefaultSL(wantClass);
      // Manual = the stored method differs from the CURRENT class's default.
      const isManual = curMethod !== classDefaultSL(curClass);
      const wouldDiscardManual = isManual && wantDefault !== curMethod;
      if (wouldDiscardManual) {
        const label = wantClass === 'trade' ? 'Trade' : 'Hold';
        const methodLabel = wantDefault === 'vol_envelope' ? 'vol-envelope' : 'technical';
        if (!confirm(
          `Switching to ${label} resets this stop to ${methodLabel} and replaces your manual setting — proceed?`
        )) return; // cancel = no change
      }
      btn.disabled = true;
      try {
        await api(`/api/holdings/stocks/${id}/position-class`, {
          method: 'PUT',
          body: JSON.stringify({ positionClass: wantClass, keepSlMethod: false }),
        });
        state.stocks = null;
        state.summary = null;
        loadActiveTab();
      } catch (e) {
        btn.disabled = false;
        alert('Could not change position class: ' + e.message);
      }
    });
  }
  // Spec 12 D5g — P&L currency toggle.
  for (const btn of document.querySelectorAll('.pcy-btn[data-pcy]')) {
    btn.addEventListener('click', async () => {
      const v = btn.dataset.pcy === 'EUR' ? 'EUR' : 'USD';
      if (v === state.pnlCurrency) return;
      state.pnlCurrency = v;
      try {
        await api('/api/preferences/pnl_currency', {
          method: 'PUT',
          body: JSON.stringify({ value: v }),
        });
      } catch (e) { console.warn('pnl_currency persist failed', e.message); }
      renderStocks();
    });
  }
  flashOnRender();
}

// ---------- crypto table --------------------------------------------------

async function renderCrypto() {
  const rows = state.crypto;
  if (rows.length === 0) {
    $('#content').innerHTML = `
      <div class="empty">
        <div>No crypto holdings yet.</div>
        <div class="hint">Run <code>sudo -u ft /opt/ft/bin/ft seed</code> on the server to load demo data.</div>
      </div>
    `;
    return;
  }

  let totalCostUsd = 0;
  let totalValueUsd = 0;
  let totalPnlUsd = 0;
  let countValued = 0;
  for (const r of rows) {
    if (r.costBasisUsd != null) totalCostUsd += r.costBasisUsd;
    if (r.metrics.currentValueUsd != null) { totalValueUsd += r.metrics.currentValueUsd; countValued++; }
    if (r.metrics.pnlUsd != null) totalPnlUsd += r.metrics.pnlUsd;
  }
  const totalPnlPct = totalCostUsd > 0 ? (totalPnlUsd / totalCostUsd) * 100 : null;

  const chips = `
    <div class="summary-row">
      <div class="chip">
        <div class="label">Holdings</div>
        <div class="value">${rows.length}</div>
      </div>
      <div class="chip">
        <div class="label">Cost Basis</div>
        <div class="value">${fmtUSD.format(totalCostUsd)}</div>
      </div>
      <div class="chip">
        <div class="label">Value</div>
        <div class="value">${countValued > 0 ? fmtUSD.format(totalValueUsd) : '—'}</div>
      </div>
      <div class="chip">
        <div class="label">P&amp;L $</div>
        <div class="value ${totalPnlUsd > 0 ? 'gain' : totalPnlUsd < 0 ? 'loss' : ''}">${countValued > 0 ? fmtUSD.format(totalPnlUsd) : '—'}</div>
      </div>
      <div class="chip">
        <div class="label">P&amp;L %</div>
        <div class="value ${totalPnlPct > 0 ? 'gain' : totalPnlPct < 0 ? 'loss' : ''}">${totalPnlPct != null ? `${totalPnlPct > 0 ? '+' : ''}${fmtNum2.format(totalPnlPct)}%` : '—'}</div>
      </div>
    </div>
  `;

  // Spec 12 D6 — Crypto table refinements:
  //   D6a  Current Location column (where it lives now, vs wallet=where bought)
  //   D6b  Cost → "Original Cost", Value → "Current Value"
  //   D6c  Removed Sug SL / Sug TP columns (crypto uses Cowen risk bands)
  //   D6e  Added 12m Vol % column (replaces vol_tier dropdown on display)
  //   D6f  Auto Core/Alt (BTC/ETH) — Class column kept as a read-only label
  const body = rows.map((r) => {
    const m = r.metrics;
    const noteCell = r.note
      ? `<td class="note-cell"><span class="note-bubble" data-note="${escapeHTML(r.note)}" tabindex="0" aria-label="Show note" title="Hover for full note">💬</span></td>`
      : `<td></td>`;
    const sparkSvg = r.sparklineSvg || '<span class="sparkline-empty">—</span>';
    const symbolCell = `<span class="ticker-hover" data-row-id="${r.id}" data-row-kind="crypto" tabindex="0">${escapeHTML(r.symbol)}</span>`;
    const loc = r.currentLocation ? cryptoLocationLabel(r.currentLocation) : '';
    const locCell = loc
      ? `<td><span class="loc-pill" title="Current custody location">${loc}</span></td>`
      : `<td><span class="dim">—</span></td>`;
    const vol12mCell = r.volatility12mPct != null
      ? `<td class="num" title="Annualized 12m realized volatility">${fmtNum1.format(r.volatility12mPct)}%</td>`
      : `<td class="num dim" title="vol tier: ${escapeHTML(r.volTier || 'medium')}">— <span class="dim">(${escapeHTML(r.volTier || 'medium')})</span></td>`;
    return `
      <tr data-row-id="${r.id}" data-row-kind="crypto">
        <td class="holding-name-cell" data-holding-detail="crypto:${r.id}" title="Open detail page">
          <div>${escapeHTML(r.name)} ${symbolCell}</div>
          <div class="ticker">${r.category ? escapeHTML(r.category) : '—'}${r.wallet ? ' · <span class="dim">' + escapeHTML(r.wallet) + '</span>' : ''}</div>
        </td>
        <td><span class="tag ${r.classification === 'core' ? 'core' : ''}">${escapeHTML(r.classification)}</span></td>
        ${locCell}
        <td class="num">${fmtNum6.format(m.totalQuantity)}</td>
        <td class="num" data-flash-id="crypto-${r.id}-price" data-flash-value="${r.currentPriceUsd ?? ''}">${dash(r.currentPriceUsd, fmtNum4)}</td>
        <td class="num">${dash(r.costBasisUsd, fmtNum2)}</td>
        <td class="num" data-flash-id="crypto-${r.id}-value" data-flash-value="${m.currentValueUsd ?? ''}">${dash(m.currentValueUsd, fmtNum2)}</td>
        <td class="num" data-flash-id="crypto-${r.id}-pnl" data-flash-value="${m.pnlUsd ?? ''}">${dashSigned(m.pnlUsd, fmtNum2, '$')}</td>
        <td class="num">${pct(m.pnlPct, 2)}</td>
        <td class="num">${pct(r.change7dPct, 1)}</td>
        <td class="num">${pct(r.change30dPct, 1)}</td>
        ${vol12mCell}
        <td class="sparkline-cell">${sparkSvg}</td>
        <td>${scoreCell(r.score, true, 'crypto', r.id)}</td>
        ${noteCell}
        <td><button class="row-edit" data-row-id="${r.id}" data-row-kind="crypto" title="Edit">✎</button></td>
      </tr>
    `;
  }).join('');

  const toolbar = `
    <div class="table-toolbar">
      <button class="btn-ghost" id="add-crypto">+ Add crypto</button>
      <a class="btn-ghost" href="/api/export.csv?tab=crypto" download title="Download current rows as CSV">⬇ Download CSV</a>
      <a class="btn-ghost" href="/api/crypto/export.xlsx" download title="Download all crypto data (holdings + theses) as a multi-sheet Excel workbook">⬇ Download XLSX</a>
    </div>
  `;

  $('#content').innerHTML = chips + toolbar + `
    <div class="tablewrap">
      <table class="holdings">
        <thead>
          <tr>
            <th>Name / Symbol</th>
            <th title="Core (BTC/ETH) vs alt — auto-assigned by symbol.">Class</th>
            <th title="Where the asset currently lives.">Location</th>
            <th class="num">Qty</th>
            <th class="num">Price $</th>
            <th class="num" title="Cost basis at acquisition.">Original Cost</th>
            <th class="num" title="Current market value of the position.">Current Value</th>
            <th class="num" title="Profit/loss in absolute dollars.">P&amp;L $</th>
            <th class="num" title="Profit/loss as a % of cost basis.">P&amp;L %</th>
            <th class="num">7d %</th>
            <th class="num">30d %</th>
            <th class="num" title="Annualized realized volatility over 12m (365d). Falls back to vol tier when insufficient history.">12m Vol</th>
            <th>30-day</th>
            <th title="Latest Cowen framework score. Click to rescore.">Score</th>
            <th>Note</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  `;
  $('#add-crypto').addEventListener('click', () => openHoldingModal({ kind: 'crypto', mode: 'add' }));
  wireRowActions('crypto');
  wireTickerHover('crypto');
  flashOnRender();
}

// ---------- event handlers ------------------------------------------------

async function onSetup(ev) {
  ev.preventDefault();
  const form = ev.target;
  const btn = $('#submit', form);
  const err = $('#err');
  err.textContent = '';
  btn.disabled = true;
  try {
    const data = await api('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: form.email.value,
        password: form.password.value,
        displayName: form.display.value,
      }),
    });
    renderDashboard(data.user);
  } catch (e) {
    err.textContent = e.message;
    btn.disabled = false;
  }
}

async function onLogin(ev) {
  ev.preventDefault();
  const form = ev.target;
  const btn = $('#submit', form);
  const err = $('#err');
  err.textContent = '';
  btn.disabled = true;
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: form.email.value,
        password: form.password.value,
      }),
    });
    renderDashboard(data.user);
  } catch (e) {
    err.textContent = e.message;
    btn.disabled = false;
  }
}

async function onLogout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch (_) {
    // ignore — even on error we want to go back to login
  }
  // reset state
  state.user = null;
  state.stocks = null;
  state.crypto = null;
  renderLogin();
}

// ---------- Spec 3: holdings modal + Settings tab -----------------------

// Per-row edit button → reuse the same openHoldingModal in edit mode.
function wireRowActions(kind) {
  for (const btn of document.querySelectorAll(`.row-edit[data-row-kind="${kind}"]`)) {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.rowId, 10);
      const list = kind === 'stock' ? state.stocks : state.crypto;
      const holding = (list || []).find((h) => h.id === id);
      if (holding) openHoldingModal({ kind, mode: 'edit', holding });
    });
  }
  // Spec 10 — click name cell → open detail page.
  for (const cell of document.querySelectorAll('.holding-name-cell[data-holding-detail]')) {
    cell.addEventListener('click', (ev) => {
      // Don't trigger when clicking inside the cell (e.g. ticker hover).
      if (ev.target.closest('.row-edit')) return;
      const [k, idStr] = cell.dataset.holdingDetail.split(':');
      openHoldingDetail(k, parseInt(idStr, 10));
    });
  }
  // Backlog polish 2026-05-17 — click-to-rescore from holdings table.
  for (const cell of document.querySelectorAll(`[data-rescore-kind="${kind}"]`)) {
    cell.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const id = parseInt(cell.dataset.rescoreId, 10);
      const list = kind === 'stock' ? state.stocks : state.crypto;
      const h = (list || []).find((x) => x.id === id);
      if (!h) return;
      openScoreScreen({
        targetKind: 'holding',
        kind,
        id,
        ticker: h.ticker || h.symbol || h.name,
        name: h.name,
      });
    });
  }
}

// ---------- Spec 3 D9: ticker hover popover -----------------------------
//
// Single floating element reused across rows. mouseenter shows; mouseleave on
// both the ticker AND the popover removes it (so the user can hover into the
// popover itself if needed). Position chosen above-row when there's room,
// otherwise below.

let _popoverEl = null;
let _popoverHideTimer = null;

function ensurePopover() {
  if (_popoverEl) return _popoverEl;
  _popoverEl = document.createElement('div');
  _popoverEl.className = 'ticker-popover';
  _popoverEl.setAttribute('aria-hidden', 'true');
  _popoverEl.addEventListener('mouseenter', () => {
    if (_popoverHideTimer) { clearTimeout(_popoverHideTimer); _popoverHideTimer = null; }
  });
  _popoverEl.addEventListener('mouseleave', schedulePopoverHide);
  document.body.appendChild(_popoverEl);
  return _popoverEl;
}
function schedulePopoverHide() {
  if (_popoverHideTimer) clearTimeout(_popoverHideTimer);
  _popoverHideTimer = setTimeout(() => {
    if (_popoverEl) {
      _popoverEl.classList.remove('show');
      _popoverEl.setAttribute('aria-hidden', 'true');
    }
  }, 120);
}

function showPopover(kind, id, anchor) {
  const list = kind === 'stock' ? state.stocks : state.crypto;
  const r = (list || []).find((x) => x.id === id);
  if (!r) return;

  // Render content. Sparkline is the row's regular SVG scaled up via CSS — no
  // separate "large" SVG round-trip needed thanks to viewBox.
  const price = kind === 'stock' ? r.currentPrice : r.currentPriceUsd;
  const change = kind === 'stock' ? (r.metrics && r.metrics.pnlPct) : r.dailyChangePct;
  const today = kind === 'stock' ? r.dailyChangePct : r.dailyChangePct;
  const alertBadge = r.alert
    ? `<span class="alert-badge ${r.alert.status}"><span class="dot"></span>${r.alert.status}</span>`
    : '';
  const big = (r.sparklineSvg || '<span class="sparkline-empty">—</span>').replace(
    'class="sparkline"',
    'class="sparkline sparkline-lg"'
  );
  const labelTicker = kind === 'stock' ? (r.ticker || '') : r.symbol;
  const direction30 = r.sparkline30dPct != null
    ? `<span class="${r.sparkline30dPct > 0 ? 'gain' : r.sparkline30dPct < 0 ? 'loss' : ''}">${r.sparkline30dPct > 0 ? '+' : ''}${fmtNum1.format(r.sparkline30dPct)}% 30d</span>`
    : '';

  const html = `
    <div class="popover-head">
      <div class="popover-name">${escapeHTML(r.name)} <span class="popover-tk">${escapeHTML(labelTicker)}</span></div>
      ${alertBadge}
    </div>
    <div class="popover-stats">
      <div>${price != null ? `<strong>${fmtNum2.format(price)}</strong>` : '—'} ${today != null ? pct(today, 2) : ''}</div>
      <div class="dim">${direction30}</div>
    </div>
    <div class="popover-spark">${big}</div>
    ${r.note ? `<div class="popover-note">${escapeHTML(r.note)}</div>` : ''}
  `;

  const pop = ensurePopover();
  pop.innerHTML = html;

  // Position: prefer above the anchor; flip below if not enough room.
  const rect = anchor.getBoundingClientRect();
  pop.style.visibility = 'hidden';
  pop.classList.add('show');
  const popH = pop.offsetHeight;
  const popW = pop.offsetWidth;
  pop.style.visibility = '';

  const margin = 6;
  const spaceAbove = rect.top;
  const wantsBelow = spaceAbove < popH + margin + 20;
  const top = wantsBelow ? (rect.bottom + margin) : (rect.top - popH - margin);

  // Horizontal: anchor centred on ticker, clamped to viewport.
  let left = rect.left + (rect.width / 2) - (popW / 2);
  left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));

  pop.style.top = `${Math.max(8, top) + window.scrollY}px`;
  pop.style.left = `${left + window.scrollX}px`;
  pop.setAttribute('aria-hidden', 'false');
}

function wireTickerHover(kind) {
  for (const el of document.querySelectorAll(`.ticker-hover[data-row-kind="${kind}"]`)) {
    const id = parseInt(el.dataset.rowId, 10);
    el.addEventListener('mouseenter', () => {
      if (_popoverHideTimer) { clearTimeout(_popoverHideTimer); _popoverHideTimer = null; }
      showPopover(kind, id, el);
    });
    el.addEventListener('mouseleave', schedulePopoverHide);
    el.addEventListener('focus', () => showPopover(kind, id, el));
    el.addEventListener('blur', schedulePopoverHide);
  }
}

// Form schemas. Each field has: name (JSON key), label, type, optional opts.
// Spec 9c setup type + stage option lists, shared between stock + crypto.
const SETUP_TYPES = [
  { value: '',                   label: '(unset)' },
  { value: 'A_breakout_retest',  label: 'A — Breakout-retest' },
  { value: 'B_support_bounce',   label: 'B — Support bounce' },
  { value: 'C_continuation',     label: 'C — Continuation' },
];
const STAGES = [
  { value: 'pre_tp1',  label: 'pre-TP1' },
  { value: 'post_tp1', label: 'post-TP1' },
  { value: 'runner',   label: 'runner' },
  { value: 'stopped',  label: 'stopped' },
];

const stockFields = [
  { name: 'name',         label: 'Name',           type: 'text',     required: true },
  { name: 'ticker',       label: 'Ticker',         type: 'text' },
  { name: 'category',     label: 'Category',       type: 'text' },
  { name: 'sector',       label: 'Sector',         type: 'text' },
  // Spec 12 D7 AC #15 — listing currency auto-filled from Yahoo. Display
  // only; no P&L math depends on this.
  { name: 'currency',     label: 'Currency',       type: 'text' },
  { name: 'investedUsd',  label: 'Invested ($)',   type: 'number', required: true, step: '0.01' },
  { name: 'avgOpenPrice', label: 'Avg open price', type: 'number', step: '0.01' },
  { name: 'currentPrice', label: 'Current price',  type: 'number', step: '0.01' },
  { name: 'stopLoss',     label: 'Stop loss',      type: 'number', step: '0.01' },
  { name: 'takeProfit',   label: 'Take profit',    type: 'number', step: '0.01' },
  { name: 'beta',         label: 'Beta (manual)',  type: 'number', step: '0.01' },
  // Spec 9c — Percoco levels + setup classification.
  { name: 'support1',     label: 'Support 1',      type: 'number', step: '0.01', section: 'levels' },
  { name: 'support2',     label: 'Support 2',      type: 'number', step: '0.01', section: 'levels' },
  { name: 'resistance1',  label: 'Resistance 1 (TP1 ref)', type: 'number', step: '0.01', section: 'levels' },
  { name: 'resistance2',  label: 'Resistance 2 (TP2 ref)', type: 'number', step: '0.01', section: 'levels' },
  { name: 'setupType',    label: 'Setup type',     type: 'select-kv', options: SETUP_TYPES, section: 'levels' },
  { name: 'stage',        label: 'Stage',          type: 'select-kv', options: STAGES, section: 'levels' },
  // SC-08 — dual stop-loss methodology. A manual Stop loss (above) always
  // overrides whichever method is chosen here.
  { name: 'slMethod',     label: 'Stop method',    type: 'select-kv', section: 'levels',
    options: [
      { value: 'vol_envelope', label: 'Vol-envelope — annual-vol band below entry (catastrophe-only)' },
      { value: 'technical',    label: 'Technical — support − vol×ATR (shorter-term)' },
    ] },
  { name: 'slSafetyPct',  label: 'Vol-envelope safety (fraction, e.g. 0.02)', type: 'number', step: '0.005', section: 'levels' },
  // Spec 5 polish — manual override when ticker-suffix detection picks wrong.
  // Empty value = use suffix rule (default).
  { name: 'exchangeOverride', label: 'Exchange override', type: 'select-kv',
    options: [
      { value: '',         label: '— (auto from suffix)' },
      { value: 'US',       label: 'US (NYSE/NASDAQ)' },
      { value: 'LSE',      label: 'LSE (London)' },
      { value: 'EURONEXT', label: 'Euronext (Paris/Amsterdam/Brussels/Milan/Lisbon)' },
      { value: 'XETRA',    label: 'XETRA (Frankfurt)' },
      { value: 'TSE',      label: 'TSE (Tokyo)' },
      { value: 'HKEX',     label: 'HKEX (Hong Kong)' },
      { value: 'B3',       label: 'B3 (São Paulo)' },
    ] },
  { name: 'strategyNote', label: 'Strategy note',  type: 'textarea' },
  { name: 'note',         label: 'Note',           type: 'textarea' },
];
// Spec 12 D6a — current location options. Order matters: surface most-used
// first so the dropdown is usable without scrolling.
const CRYPTO_LOCATIONS = [
  { value: '',                label: '— (unset)' },
  { value: 'hardware_wallet', label: '🔐 Hardware wallet' },
  { value: 'ledger',          label: '🔐 Ledger' },
  { value: 'kraken',          label: '🏦 Kraken' },
  { value: 'binance',         label: '🏦 Binance' },
  { value: 'revolut',         label: '🏦 Revolut' },
  { value: 'etoro',           label: '🏦 eToro' },
  { value: 'phantom',         label: '👻 Phantom' },
  { value: 'metamask',        label: '🦊 MetaMask' },
  { value: 'other',           label: 'Other' },
];

function cryptoLocationLabel(code) {
  const found = CRYPTO_LOCATIONS.find(l => l.value === code);
  return found ? escapeHTML(found.label) : escapeHTML(code);
}

const cryptoFields = [
  { name: 'name',           label: 'Name',                 type: 'text',     required: true },
  { name: 'symbol',         label: 'Symbol',               type: 'text',     required: true },
  // Spec 12 D6f — Classification auto-assigned on save by symbol (BTC/ETH=core,
  // else alt). Kept in the form as a read-only-ish hint; user-typed value is
  // honoured server-side as an override.
  { name: 'classification', label: 'Classification',       type: 'select', options: ['core', 'alt'] },
  { name: 'volTier',        label: 'Volatility tier (manual override)', type: 'select', options: ['low','medium','high','extreme'] },
  // Spec 12 D6a — current custody location (vs `wallet` = where bought).
  { name: 'currentLocation', label: 'Current location',    type: 'select-kv', options: CRYPTO_LOCATIONS },
  { name: 'category',       label: 'Category',             type: 'text' },
  { name: 'wallet',         label: 'Wallet (where bought)',type: 'text' },
  { name: 'quantityHeld',   label: 'Quantity held',        type: 'number', step: 'any', required: true },
  { name: 'quantityStaked', label: 'Quantity staked',      type: 'number', step: 'any' },
  { name: 'avgBuyEur',      label: 'Avg buy €',            type: 'number', step: '0.0001' },
  { name: 'costBasisEur',   label: 'Cost basis €',         type: 'number', step: '0.01' },
  { name: 'currentPriceEur',label: 'Current price €',      type: 'number', step: '0.0001' },
  // Spec 9c — same Percoco fields apply to crypto.
  { name: 'support1',       label: 'Support 1',            type: 'number', step: '0.01', section: 'levels' },
  { name: 'support2',       label: 'Support 2',            type: 'number', step: '0.01', section: 'levels' },
  { name: 'resistance1',    label: 'Resistance 1 (TP1 ref)', type: 'number', step: '0.01', section: 'levels' },
  { name: 'resistance2',    label: 'Resistance 2 (TP2 ref)', type: 'number', step: '0.01', section: 'levels' },
  { name: 'setupType',      label: 'Setup type',           type: 'select-kv', options: SETUP_TYPES, section: 'levels' },
  { name: 'stage',          label: 'Stage',                type: 'select-kv', options: STAGES, section: 'levels' },
  { name: 'strategyNote',   label: 'Strategy note',        type: 'textarea' },
  { name: 'note',           label: 'Note',                 type: 'textarea' },
];

function openHoldingModal({ kind, mode, holding }) {
  const fields = kind === 'stock' ? stockFields : cryptoFields;
  const isEdit = mode === 'edit';
  const title = `${isEdit ? 'Edit' : 'Add'} ${kind === 'stock' ? 'stock' : 'crypto'} holding`;

  // Build form HTML. Spec 9c: fields marked `section:'levels'` cluster
  // visually under a "Levels & setup" heading with a thinner top border.
  // First emit non-level fields, then a separator + level fields.
  const renderField = (f) => {
    const id = `hm-${f.name}`;
    const val = isEdit && holding ? (holding[f.name] ?? '') : '';
    const req = f.required ? 'required' : '';
    let input;
    if (f.type === 'textarea') {
      input = `<textarea id="${id}" name="${f.name}" rows="2" ${req}>${escapeHTML(String(val ?? ''))}</textarea>`;
    } else if (f.type === 'select') {
      input = `<select id="${id}" name="${f.name}">` +
        f.options.map((o) => `<option value="${o}" ${o === val ? 'selected' : ''}>${o}</option>`).join('') +
        `</select>`;
    } else if (f.type === 'select-kv') {
      input = `<select id="${id}" name="${f.name}">` +
        f.options.map((o) => `<option value="${escapeHTML(o.value)}" ${o.value === val ? 'selected' : ''}>${escapeHTML(o.label)}</option>`).join('') +
        `</select>`;
    } else {
      const step = f.step ? ` step="${f.step}"` : '';
      input = `<input id="${id}" name="${f.name}" type="${f.type}" value="${escapeHTML(String(val ?? ''))}" ${req}${step} />`;
    }
    return `
      <div class="form-row">
        <label for="${id}">${escapeHTML(f.label)}${f.required ? ' *' : ''}</label>
        ${input}
      </div>
    `;
  };
  const mainFields = fields.filter(f => f.section !== 'levels').map(renderField).join('');
  const levelFields = fields.filter(f => f.section === 'levels').map(renderField).join('');
  // Spec 9c — Levels & Suggestions panel renders only in edit mode (needs
  // backend data from /levels endpoint).
  const levelsPanel = isEdit && holding ? `
    <div class="levels-panel" id="hm-levels-panel">
      <div class="levels-head">Suggestions <span class="dim" style="font-weight:normal">(updates as you change S/R)</span></div>
      <div class="levels-grid" id="hm-suggestions">loading…</div>
      <div class="position-size" id="hm-position-size"></div>
    </div>
  ` : '';
  const fieldRows = mainFields
    + (levelFields ? `<div class="form-section-head">Levels & setup (Spec 9c)</div>${levelFields}${levelsPanel}` : '');

  // Spec 12 D9 — structured reason dropdown + optional free-text. Submitted
  // as `reasonCode` (typed code) and `reason` (free-text); audit row stores
  // both. Codes shown only on edits where SL/TP/stage could change.
  const reasonCodes = [
    { code: '',                      label: '— (no code)' },
    { code: 'tech_break',            label: 'Move stop after technical break' },
    { code: 'tp1_hit',               label: 'Adjust after TP1 hit' },
    { code: 'tighten_on_profit',     label: 'Tighten as position moves to profit' },
    { code: 'loosen_vol',            label: 'Loosen due to volatility expansion' },
    { code: 'thesis_break',          label: 'Thesis broken — exit setup' },
    { code: 'earnings_approaching',  label: 'Earnings within 2 weeks' },
    { code: 'rebalance',             label: 'Portfolio rebalance' },
    { code: 'manual_other',          label: 'Other (free-text required)' },
  ];
  const reasonCodeOptions = reasonCodes
    .map(rc => `<option value="${escapeHTML(rc.code)}">${escapeHTML(rc.label)}</option>`)
    .join('');
  const reasonField = isEdit ? `
    <div class="form-row">
      <label for="hm-reason-code">Reason code</label>
      <select id="hm-reason-code" name="reasonCode">${reasonCodeOptions}</select>
    </div>
    <div class="form-row">
      <label for="hm-reason">Reason note <span class="dim">(optional unless code = Other)</span></label>
      <input id="hm-reason" name="reason" type="text" placeholder="e.g. broke trendline at $148; trailing stop to $142" />
    </div>
  ` : '';

  // SC-31 — manual analyst-target override (stock edit only). Mirror of the
  // watchlist modal section: a checkbox flips the row to a hand-entered
  // forecast that the daily 04:00 Yahoo job leaves alone (forecast_source =
  // 'manual'); unchecked reverts to auto.
  const fcVal = (k) => (isEdit && holding && holding[k] != null) ? String(holding[k]) : '';
  const forecastManualSection = (isEdit && kind === 'stock') ? `
    <fieldset class="forecast-manual-section">
      <legend>Analyst targets</legend>
      <label class="forecast-manual-toggle">
        <input type="checkbox" id="hm-fc-manual" name="forecastManual" ${holding && holding.forecastSource === 'manual' ? 'checked' : ''} />
        Override manually (daily auto-refresh will skip this row)
      </label>
      <div id="hm-fc-fields" class="forecast-manual-fields" ${holding && holding.forecastSource === 'manual' ? '' : 'hidden'}>
        <div class="form-row">
          <label for="hm-fc-low">Bear (low)</label>
          <input id="hm-fc-low" name="forecastLow" type="number" step="0.01" value="${escapeHTML(fcVal('forecastLow'))}" />
        </div>
        <div class="form-row">
          <label for="hm-fc-mean">Base (mean)</label>
          <input id="hm-fc-mean" name="forecastMean" type="number" step="0.01" value="${escapeHTML(fcVal('forecastMean'))}" />
        </div>
        <div class="form-row">
          <label for="hm-fc-high">Bull (high)</label>
          <input id="hm-fc-high" name="forecastHigh" type="number" step="0.01" value="${escapeHTML(fcVal('forecastHigh'))}" />
        </div>
        <div class="form-row">
          <label for="hm-fc-median">Median <span class="dim">(optional)</span></label>
          <input id="hm-fc-median" name="forecastMedian" type="number" step="0.01" value="${escapeHTML(fcVal('forecastMedian'))}" />
        </div>
      </div>
    </fieldset>` : '';

  const errBox = `<div class="error" id="hm-err"></div>`;

  // Modal mount
  closeImportModal(); // dispose any existing modal first
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${title}</div>
            ${isEdit && holding ? `<div class="desc tabular">${escapeHTML(holding.name)} ${holding.ticker || holding.symbol || ''}</div>` : ''}
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="hm-form" class="holding-form">
            ${fieldRows}
            ${forecastManualSection}
            ${reasonField}
            ${errBox}
          </form>
        </div>
        <div class="modal-foot">
          ${isEdit ? `<button class="btn-danger" id="hm-delete">Delete</button>` : ''}
          <button class="btn-secondary" id="hm-cancel">Cancel</button>
          <button class="btn-primary" id="hm-save">${isEdit ? 'Save changes' : 'Add holding'}</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#hm-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#hm-save').addEventListener('click', () => submitHoldingForm({ kind, mode, holding }));
  if (isEdit) $('#hm-delete').addEventListener('click', () => deleteHoldingFromModal({ kind, holding }));

  // SC-31 — manual-override toggle reveals/hides the Bear/Base/Bull inputs.
  const hmFcToggle = $('#hm-fc-manual');
  if (hmFcToggle) {
    hmFcToggle.addEventListener('change', () => {
      const f = $('#hm-fc-fields');
      if (f) f.hidden = !hmFcToggle.checked;
    });
  }

  // Spec 9c — wire the Levels & Suggestions panel (edit mode only).
  if (isEdit && holding) {
    setupHoldingLevelsPanel({ kind, holding });
  }

  // Spec 12 D7 — smart-autofill on the Add modal (and edits where blanks
  // exist). Debounced 300ms input on ticker/symbol/name fields. Never
  // overwrites a user-entered non-empty value; pings a small "auto-filled"
  // badge near each filled-in field.
  installAutofillForHoldingModal(kind, mode);
}

// Spec 12 D7 — autofill ticker → name/sector/currency for stocks, or
// symbol → name/category for crypto. Reverse-direction (name → ticker)
// also works because the lookup endpoint accepts freeform queries.
function installAutofillForHoldingModal(kind, mode) {
  // Edit-mode autofill is opt-in only on blanks; Add-mode fills aggressively.
  const tickerEl = document.querySelector(kind === 'stock' ? '#hm-ticker' : '#hm-symbol');
  const nameEl   = document.querySelector('#hm-name');
  if (!tickerEl && !nameEl) return;

  let timer = null;
  let lastLookup = '';
  const debounceMs = 350;

  const runLookup = async (rawQuery) => {
    const q = (rawQuery || '').trim();
    if (q.length < 2 || q === lastLookup) return;
    lastLookup = q;
    try {
      const p = await api(`/api/lookup/ticker?q=${encodeURIComponent(q)}&kind=${kind}`);
      applyAutofill(p);
    } catch (_) {
      // Silent — lookup is best-effort.
    }
  };

  const queue = (rawQuery) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => runLookup(rawQuery), debounceMs);
  };

  if (tickerEl) tickerEl.addEventListener('input', () => queue(tickerEl.value));
  if (nameEl)   nameEl.addEventListener('input',   () => queue(nameEl.value));

  function applyAutofill(p) {
    if (!p) return;
    const fillIfBlank = (selector, value) => {
      if (value == null || value === '') return;
      const el = document.querySelector(selector);
      if (!el) return;
      if (mode === 'edit' && el.value.trim() !== '') return; // preserve user value
      if (mode === 'add' && el.value.trim() !== '' && el !== tickerEl && el !== nameEl) {
        // Don't overwrite something the user explicitly typed.
        return;
      }
      el.value = value;
      el.classList.add('autofilled');
      // Quick decay on the visual hint.
      setTimeout(() => el.classList.remove('autofilled'), 1500);
    };
    if (kind === 'stock') {
      fillIfBlank('#hm-ticker', p.ticker);
      fillIfBlank('#hm-name', p.name);
      fillIfBlank('#hm-sector', p.sector);
      fillIfBlank('#hm-currency', p.currency);
    } else {
      fillIfBlank('#hm-symbol', p.symbol);
      fillIfBlank('#hm-name', p.name);
      fillIfBlank('#hm-category', p.category);
      // Auto core/alt — only set if the user hasn't picked yet.
      const cls = document.querySelector('#hm-classification');
      if (cls && (cls.value === '' || cls.value === 'alt') && p.isCore) {
        cls.value = 'core';
        cls.classList.add('autofilled');
        setTimeout(() => cls.classList.remove('autofilled'), 1500);
      }
    }
  }
}

// Spec 9c — fetch /api/holdings/.../levels, render the suggestions card,
// wire live re-compute as the user types in support_1 / resistance_1 / etc.
async function setupHoldingLevelsPanel({ kind, holding }) {
  let data;
  try {
    data = await api(`/api/holdings/${kind === 'stock' ? 'stocks' : 'crypto'}/${holding.id}/levels`);
  } catch (e) {
    const el = $('#hm-suggestions');
    if (el) el.textContent = 'levels endpoint failed: ' + e.message;
    return;
  }
  // Initial render from server values.
  recomputeLevelsPanel(data);
  // Live recompute as user edits S/R inputs. Math is identical to server's:
  // SL = support_1 − N×ATR; TP1 = R1 − 0.25×ATR; etc.
  ['support1','resistance1','resistance2','stopLoss'].forEach(name => {
    const el = document.querySelector(`#hm-${name}`);
    if (!el) return;
    el.addEventListener('input', () => {
      // Build an in-memory override of data with the typed values.
      const override = JSON.parse(JSON.stringify(data));
      const num = (id) => {
        const e = document.querySelector(`#hm-${id}`);
        const v = e ? e.value.trim() : '';
        return v === '' ? null : parseFloat(v);
      };
      override.support1 = num('support1') ?? data.support1;
      override.resistance1 = num('resistance1') ?? data.resistance1;
      override.resistance2 = num('resistance2') ?? data.resistance2;
      const atr = override.atrWeekly || 0;
      const tier = override.suggestions.usingTier;
      const N = ({ low: 1.5, medium: 2.0, high: 2.5, extreme: 3.0 }[tier] || 2.0);
      // Re-derive suggestions client-side (mirror of internal/technicals).
      override.suggestions.sl = (override.support1 && atr) ? override.support1 - N * atr : 0;
      override.suggestions.tp1 = (override.resistance1 && atr) ? override.resistance1 - 0.25 * atr : 0;
      override.suggestions.tp2 = (override.resistance2 && atr) ? override.resistance2 - 0.25 * atr : 0;
      // Use user-entered entry (currentPrice if missing) for R-multiples.
      const entry = override.currentPrice || 0;
      const sl = override.suggestions.sl;
      override.suggestions.rMultipleTp1 = (entry > sl && sl > 0 && override.suggestions.tp1)
        ? (override.suggestions.tp1 - entry) / (entry - sl) : 0;
      override.suggestions.rMultipleTp2 = (entry > sl && sl > 0 && override.suggestions.tp2)
        ? (override.suggestions.tp2 - entry) / (entry - sl) : 0;
      recomputeLevelsPanel(override);
    });
  });
}

function recomputeLevelsPanel(d) {
  const el = $('#hm-suggestions');
  if (!el) return;
  const s = d.suggestions || {};
  const atr = d.atrWeekly ? `$${fmtNum2.format(d.atrWeekly)}` : '—';
  const tier = s.usingTier ? `${s.usingTier} <span class="dim">(${s.usingTierSource})</span>` : '—';
  const slStr = s.sl > 0 ? `$${fmtNum2.format(s.sl)}` : '—';
  const tp1Str = s.tp1 > 0 ? `$${fmtNum2.format(s.tp1)}` : '—';
  const tp2Str = s.tp2 > 0 ? `$${fmtNum2.format(s.tp2)}` : '—';
  const r1 = s.rMultipleTp1;
  const r2 = s.rMultipleTp2;
  const r1Class = r1 >= 1.5 ? 'gain' : r1 > 0 ? 'loss' : 'dim';
  const r2Class = r2 >= 3.0 ? 'gain' : r2 > 0 ? 'loss' : 'dim';

  // S/R candidate buttons — one-click "Use this value".
  const candHTML = (rows, target) => (rows || []).slice(0, 3).map(c =>
    `<button class="sr-candidate" data-target="${target}" data-value="${c.price.toFixed(2)}">
        $${fmtNum2.format(c.price)} <span class="dim">(${c.touches}×)</span>
     </button>`).join('');

  el.innerHTML = `
    <div class="levels-row"><span class="dim">ATR (14w):</span> ${atr}</div>
    <div class="levels-row"><span class="dim">Vol tier:</span> ${tier}</div>
    <div class="levels-row"><span class="dim">Suggested SL:</span> <strong class="num">${slStr}</strong></div>
    <div class="levels-row"><span class="dim">Proposed TP1:</span> <strong class="num">${tp1Str}</strong> · R ≈ <span class="${r1Class} num">${r1 ? r1.toFixed(2) : '—'}</span></div>
    <div class="levels-row"><span class="dim">Proposed TP2:</span> <strong class="num">${tp2Str}</strong> · R ≈ <span class="${r2Class} num">${r2 ? r2.toFixed(2) : '—'}</span></div>
    ${d.candidates && d.candidates.supports && d.candidates.supports.length ? `
      <div class="levels-row"><span class="dim">Support candidates:</span> ${candHTML(d.candidates.supports, 'support1')}</div>` : ''}
    ${d.candidates && d.candidates.resistances && d.candidates.resistances.length ? `
      <div class="levels-row"><span class="dim">Resistance candidates:</span> ${candHTML(d.candidates.resistances, 'resistance1')}</div>` : ''}
  `;
  // Wire candidate buttons → set the corresponding input + retrigger input event.
  el.querySelectorAll('.sr-candidate').forEach(btn => {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      const target = btn.dataset.target;
      const value = btn.dataset.value;
      const input = document.querySelector(`#hm-${target}`);
      if (input) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
  });

  // Position Size Calculator below.
  renderPositionSizeCalc(d);
}

// Spec 9c — Position Size Calculator. Always pulls portfolio value from
// last loaded /api/summary; per-trade risk % defaults to 1% (override).
function renderPositionSizeCalc(d) {
  const el = $('#hm-position-size');
  if (!el) return;
  const portfolioValue = (state.summary && state.summary.kpis && state.summary.kpis.totalValue) || 100000;
  const entryEl = document.querySelector('#hm-currentPrice');
  const slEl = document.querySelector('#hm-stopLoss');
  // Live values: pull from the form so they update as user types.
  const entry = entryEl ? parseFloat(entryEl.value) || (d.currentPrice || 0) : (d.currentPrice || 0);
  const sl = slEl && slEl.value !== '' ? parseFloat(slEl.value) : (d.suggestions ? d.suggestions.sl : 0);
  el.innerHTML = `
    <div class="pos-size-head">Position size calculator <span class="dim">(1% per-trade risk default)</span></div>
    <div class="pos-size-grid">
      <div class="dim">Portfolio value</div><div class="num">$${fmtNum0.format(portfolioValue)}</div>
      <div class="dim">Per-trade risk %</div><div><input id="hm-risk-pct" type="number" step="0.1" min="0.1" max="5" value="1" /></div>
      <div class="dim">Entry</div><div class="num" id="ps-entry">$${entry ? fmtNum2.format(entry) : '—'}</div>
      <div class="dim">Stop loss (effective)</div><div class="num" id="ps-sl">$${sl ? fmtNum2.format(sl) : '—'}</div>
      <div class="dim">Position size</div><div id="ps-size" class="num"><strong>—</strong></div>
      <div class="dim">Max loss</div><div id="ps-loss" class="num">—</div>
    </div>
  `;
  const recompute = () => {
    const pct = parseFloat($('#hm-risk-pct').value) || 1;
    const eEl = document.querySelector('#hm-currentPrice');
    const sEl = document.querySelector('#hm-stopLoss');
    const e = eEl && eEl.value ? parseFloat(eEl.value) : entry;
    const s = sEl && sEl.value ? parseFloat(sEl.value) : sl;
    const riskUsd = portfolioValue * (pct / 100);
    if (!e || !s || e <= s) {
      $('#ps-size').innerHTML = '<span class="dim">invalid</span>';
      $('#ps-loss').innerHTML = '—';
      return;
    }
    const units = riskUsd / (e - s);
    const sizeUsd = units * e;
    const pctOfPort = (sizeUsd / portfolioValue) * 100;
    $('#ps-entry').textContent = `$${fmtNum2.format(e)}`;
    $('#ps-sl').textContent = `$${fmtNum2.format(s)}`;
    $('#ps-size').innerHTML = `<strong>${fmtNum2.format(units)}</strong> units · $${fmtNum0.format(sizeUsd)} (${pctOfPort.toFixed(1)}% of port)`;
    $('#ps-loss').innerHTML = `$${fmtNum0.format(riskUsd)} (${pct.toFixed(1)}%)`;
  };
  $('#hm-risk-pct').addEventListener('input', recompute);
  document.querySelector('#hm-currentPrice')?.addEventListener('input', recompute);
  document.querySelector('#hm-stopLoss')?.addEventListener('input', recompute);
  recompute();
}

async function submitHoldingForm({ kind, mode, holding }) {
  const form = $('#hm-form');
  const err = $('#hm-err');
  err.textContent = '';

  const fields = kind === 'stock' ? stockFields : cryptoFields;
  const body = {};
  for (const f of fields) {
    const el = form.querySelector(`[name="${f.name}"]`);
    if (!el) continue;
    let v = el.value;
    if (f.type === 'number') {
      if (v === '') v = null;
      else v = parseFloat(v);
    } else if (f.type === 'text' || f.type === 'textarea' || f.type === 'select') {
      v = v.trim();
      if (v === '' && f.name !== 'name' && f.name !== 'symbol' && f.name !== 'classification' && f.name !== 'volTier') {
        // exchangeOverride + currentLocation: empty string = "clear the
        // value" (user-intent signal); keep it so the server can blank
        // the field. Null would mean "preserve" instead.
        if (f.name !== 'exchangeOverride' && f.name !== 'currentLocation') {
          v = null;
        }
      }
    }
    body[f.name] = v;
  }
  // Required-field sanity
  if (!body.name || (kind === 'crypto' && !body.symbol)) {
    err.textContent = 'name' + (kind === 'crypto' ? ' and symbol' : '') + ' required';
    return;
  }
  // Crypto-specific: isCore defaults from classification
  if (kind === 'crypto') {
    body.isCore = body.classification === 'core';
  }
  // Update reason — Spec 12 D9 adds the typed reasonCode + keeps free-text.
  if (mode === 'edit') {
    const reasonEl = form.querySelector('[name="reason"]');
    const codeEl   = form.querySelector('[name="reasonCode"]');
    if (reasonEl && reasonEl.value.trim()) {
      body.reason = reasonEl.value.trim();
    }
    if (codeEl && codeEl.value) {
      body.reasonCode = codeEl.value;
      // Enforce "manual_other → text required" rule before submit.
      if (codeEl.value === 'manual_other' && !body.reason) {
        err.textContent = 'reason text required when code = Other';
        return;
      }
    }
  }

  // SC-31 — manual analyst-target override (stock edit only). The forecast
  // inputs live outside the stockFields loop, so collect them explicitly.
  const fcToggle = form.querySelector('[name="forecastManual"]');
  if (fcToggle) {
    body.forecastManual = fcToggle.checked;
    if (fcToggle.checked) {
      const fcNum = (n) => {
        const el = form.querySelector(`[name="${n}"]`);
        const v = el ? el.value.trim() : '';
        return v === '' ? null : parseFloat(v);
      };
      body.forecastLow = fcNum('forecastLow');
      body.forecastMean = fcNum('forecastMean');
      body.forecastHigh = fcNum('forecastHigh');
      body.forecastMedian = fcNum('forecastMedian');
      if (body.forecastLow != null && body.forecastHigh != null && body.forecastLow > body.forecastHigh) {
        err.textContent = 'Bear (low) must be ≤ Bull (high)';
        return;
      }
    }
  }

  const path = kind === 'stock' ? '/api/holdings/stocks' : '/api/holdings/crypto';
  const url = mode === 'add' ? path : `${path}/${holding.id}`;
  const method = mode === 'add' ? 'POST' : 'PUT';

  try {
    await api(url, { method, body: JSON.stringify(body) });
    closeImportModal();
    // Refetch the affected list + summary so the UI catches up
    if (kind === 'stock') state.stocks = null; else state.crypto = null;
    state.summary = null;
    loadActiveTab();
  } catch (e) {
    err.textContent = e.message;
  }
}

async function deleteHoldingFromModal({ kind, holding }) {
  const reasonEl = $('#hm-form').querySelector('[name="reason"]');
  const reason = reasonEl ? reasonEl.value.trim() : '';
  if (!confirm(`Soft-delete ${holding.name}? You can restore it from Settings → Deleted holdings.`)) return;
  const path = kind === 'stock' ? '/api/holdings/stocks' : '/api/holdings/crypto';
  try {
    await api(`${path}/${holding.id}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason: reason || 'soft-deleted from edit modal' }),
    });
    closeImportModal();
    if (kind === 'stock') state.stocks = null; else state.crypto = null;
    state.summary = null;
    loadActiveTab();
  } catch (e) {
    alert('Delete failed: ' + e.message);
  }
}

// ---------- Settings tab (Spec 3 D6 restore UI + D13 audit log) ----------

// Spec 9c D16 — Portfolio Risk Dashboard. Bar visualisations of
// concentration / theme / total active risk / drawdown against caps,
// plus circuit-breaker state.
function renderPortfolioRiskSection(r) {
  const caps = r.caps || {};
  const concEntries = Object.entries(r.concentration || {}).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const themeEntries = Object.entries(r.themeConcentration || {}).sort((a, b) => b[1] - a[1]);

  const barRow = (label, value, cap, suffix = '%') => {
    // Clamp bar at 100% even if value > cap.
    const widthPct = Math.min(100, (value / Math.max(cap, 0.01)) * 100);
    const over = value > cap;
    const tone = over ? 'risk-bar-over' : 'risk-bar-ok';
    return `
      <div class="risk-row">
        <div class="risk-label">${escapeHTML(label)}</div>
        <div class="risk-bar-track">
          <div class="risk-bar ${tone}" style="width:${widthPct.toFixed(1)}%"></div>
        </div>
        <div class="risk-value num">${value.toFixed(1)}${suffix}${over ? ' ⚠' : ''}</div>
      </div>
    `;
  };

  const concRows = concEntries.map(([t, p]) => barRow(t, p, caps.concentrationPct || 15)).join('');
  const themeRows = themeEntries.map(([t, p]) => barRow(t, p, caps.themeConcentrationPct || 30)).join('');

  const dd0 = (r.drawdownPct || 0);
  const cap0 = (r.caps && r.caps.drawdownCircuitPct) || 10;
  // FT-079/FT-106: the breaker is ADVISORY (it flags, it never blocks a trade). A breach that has not been armed yet
  // (the nightly job arms it) shows as BREACH, not NORMAL.
  const cbStatus = r.circuitBreakerActive
    ? `<span class="loss">🛑 ARMED${r.circuitBreakerUntil ? ` until ${escapeHTML(r.circuitBreakerUntil)}` : ''}</span> <span class="dim">(ADVISORY)</span>`
    : (dd0 <= -cap0
        ? '<span class="loss">⚠ BREACH, not yet armed</span> <span class="dim">(ADVISORY)</span>'
        : '<span class="gain">🟢 NORMAL</span> <span class="dim">(ADVISORY)</span>');

  const dd = (r.drawdownPct || 0);
  const ddCap = caps.drawdownCircuitPct || 10;

  const warns = (r.warnings || []).length
    ? `<ul class="risk-warnings">${r.warnings.map(w => `<li>⚠ ${escapeHTML(w)}</li>`).join('')}</ul>`
    : '';

  return `
    <section class="settings-block">
      <h3 class="settings-h3">Portfolio risk <span class="dim" style="font-size:0.78rem; font-weight:normal">(Spec 9c)</span></h3>
      <div class="risk-summary">
        <div class="risk-stat">
          <div class="risk-stat-label">Portfolio value</div>
          <div class="risk-stat-value num">$${fmtNum0.format(r.portfolioValue || 0)}</div>
        </div>
        <div class="risk-stat">
          <div class="risk-stat-label">Drawdown from peak</div>
          <div class="risk-stat-value num ${dd <= -ddCap ? 'loss' : dd < -3 ? 'amber-text' : ''}">${dd.toFixed(2)}%</div>
          <div class="risk-stat-sub dim">cap: -${ddCap}% · ${escapeHTML(r.drawdownBasis || '')}</div>
        </div>
        <div class="risk-stat">
          <div class="risk-stat-label">Total active risk</div>
          <div class="risk-stat-value num">${(r.totalActiveRiskPct || 0).toFixed(2)}%</div>
          <div class="risk-stat-sub dim">cap: ${caps.totalActivePct || 8}%</div>
        </div>
        <div class="risk-stat">
          <div class="risk-stat-label">Circuit breaker</div>
          <div class="risk-stat-value">${cbStatus}</div>
        </div>
      </div>

      <h4 class="rh-side" style="margin-top:1rem">Concentration (cap ${caps.concentrationPct || 15}%)</h4>
      <div class="risk-bars">${concRows || '<div class="dim">No positions.</div>'}</div>

      <h4 class="rh-side" style="margin-top:0.8rem">Theme exposure (cap ${caps.themeConcentrationPct || 30}%)</h4>
      <div class="risk-bars">${themeRows || '<div class="dim">No themed positions.</div>'}</div>

      ${warns}

      <div style="margin-top:0.8rem">
        <button class="btn-ghost" id="risk-snapshot-btn">Run snapshot now</button>
      </div>
    </section>
  `;
}

// Spec 7 — Diagnostics & provider-health section.
// Spec 8 / Master Spec — small Settings section linking into the
// Scorecards tab with master-spec preselected. Reuses 100% of the
// Scorecards machinery for storage, render, edit, and versioning.
// Maintenance checklist — hard-coded list of recurring tasks that
// aren't fully automated (or that benefit from a manual sanity-check).
// "Last done" timestamps stored in localStorage. As more things get
// automated, drop them from the list.
const MAINTENANCE_ITEMS = [
  {
    id: 'mtnc_master_spec_push',
    title: 'Master spec → live DB sync',
    cadence: 'After every deploy',
    detail: 'After git push + deploy, scp internal/scorecards/seed/master-spec.md to jarvis and UPDATE sector_scorecards SET current_version=…, markdown_current=readfile(…). Confirm via the Spec Docs link below.',
    checkLink: '#tab=scorecards',
  },
  {
    id: 'mtnc_signals_committees',
    title: 'Legislator + committee roster',
    cadence: 'Quarterly (1st of Jan / Apr / Jul / Oct, 02:00 UTC cron)',
    detail: 'Automated, but worth verifying after each quarter-end that legislators table is populated and last_refreshed is recent. Manual trigger: Signals tab → ⟳ Committees.',
  },
  {
    id: 'mtnc_eo_keywords_review',
    title: 'Review EO keyword false positives',
    cadence: 'Every 30 days',
    detail: 'Scan the Signals tab for any EO-tier INFO/FLAG rows that triggered on noisy keywords (e.g. "nuclear family" in social-policy EO). Remove problem keywords from eo_sector_keywords directly via sqlite or add a v1.x migration.',
  },
  {
    id: 'mtnc_committee_jurisdiction_review',
    title: 'Review committee→sector jurisdiction map',
    cadence: 'Every 6 months',
    detail: 'After a Congress turnover or major committee restructuring, audit committee_sector_map to make sure assignments still make sense. Currently 13 committees seeded in migration 0029.',
  },
  {
    id: 'mtnc_api_keys',
    title: 'API key health + rotation',
    cadence: 'Annually (or on alert)',
    detail: 'Check /etc/ft/env on jarvis: FINNHUB / TWELVEDATA / FRED / NEWSAPI / GITHUB. Rotate any keys that have leaked or whose free tier has changed. SEC EDGAR + DefiLlama + CoinGecko + Federal Register + RSS feeds all keyless.',
  },
  {
    id: 'mtnc_db_backup',
    title: 'Backup live DB',
    cadence: 'Weekly',
    detail: 'sudo cp /var/lib/ft/ft.db /var/lib/ft/backups/ft-$(date +%F).db on jarvis. Keep 4 weeks worth; older snapshots aren\'t worth the disk.',
  },
  {
    id: 'mtnc_holdings_audit',
    title: 'Holdings + watchlist sanity check',
    cadence: 'Monthly',
    detail: 'Re-import the brokerage CSV; verify no rows in Settings → Deleted stock holdings should actually be active.',
  },
  {
    id: 'mtnc_thesis_revision_scan',
    title: 'Scan revision-needed theses',
    cadence: 'Weekly',
    detail: 'Stock Theses tab → look for ⚠ badge. Earnings-revision trigger flags holdings whose thesis was locked before the latest earnings print. Refresh prompts as needed.',
  },
  {
    id: 'mtnc_sector_universe_review',
    title: 'Sector universe definitions',
    cadence: 'Quarterly',
    detail: 'sector_universe (33 sectors currently). New thematic adapters (Spec 9j) add rows; revisit ETF primary/secondary mappings as the market evolves.',
  },
];

function getMaintenanceState() {
  try {
    return JSON.parse(localStorage.getItem('ft_maintenance_state') || '{}');
  } catch { return {}; }
}
function setMaintenanceDone(id) {
  const s = getMaintenanceState();
  s[id] = new Date().toISOString();
  localStorage.setItem('ft_maintenance_state', JSON.stringify(s));
}
function clearMaintenanceDone(id) {
  const s = getMaintenanceState();
  delete s[id];
  localStorage.setItem('ft_maintenance_state', JSON.stringify(s));
}

function renderMaintenanceSection() {
  const state = getMaintenanceState();
  const fmt = (iso) => {
    if (!iso) return '<span class="dim">never marked done</span>';
    const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (days === 0) return `<span class="gain">today</span>`;
    if (days === 1) return `<span class="gain">yesterday</span>`;
    return `${days} days ago`;
  };
  const rows = MAINTENANCE_ITEMS.map(item => {
    const done = state[item.id];
    return `
      <tr class="maint-row">
        <td style="vertical-align:top;width:30%">
          <strong>${escapeHTML(item.title)}</strong><br>
          <span class="dim" style="font-size:0.78rem">${escapeHTML(item.cadence)}</span>
        </td>
        <td style="vertical-align:top">
          <span style="font-size:0.85rem">${escapeHTML(item.detail)}</span>
        </td>
        <td style="vertical-align:top;white-space:nowrap;text-align:right">
          <div style="font-size:0.78rem">Last: ${fmt(done)}</div>
          <button class="row-mini" data-maint-done="${item.id}" style="margin-top:0.3rem">${done ? '↻ redo' : '✓ done'}</button>
          ${done ? `<button class="row-mini" data-maint-clear="${item.id}" title="Clear last-done timestamp" style="margin-left:0.2rem">✕</button>` : ''}
        </td>
      </tr>
    `;
  }).join('');

  return `
    <section class="settings-block">
      <h3 class="settings-h3">Maintenance checklist <span class="dim" style="font-size:0.78rem;font-weight:normal">(recurring tasks worth a sanity-check)</span></h3>
      <div class="tablewrap">
        <table class="holdings">
          <thead>
            <tr><th>Task</th><th>Detail</th><th style="text-align:right">Status</th></tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>
  `;
}

function wireMaintenanceSection() {
  for (const btn of document.querySelectorAll('[data-maint-done]')) {
    btn.addEventListener('click', () => {
      setMaintenanceDone(btn.dataset.maintDone);
      renderSettings();
    });
  }
  for (const btn of document.querySelectorAll('[data-maint-clear]')) {
    btn.addEventListener('click', () => {
      clearMaintenanceDone(btn.dataset.maintClear);
      renderSettings();
    });
  }
}

function renderSpecDocsSection() {
  return `
    <section class="settings-block">
      <h3 class="settings-h3">Spec docs</h3>
      <p class="dim" style="font-size:0.85rem; margin: 0 0 0.6rem 0">
        Living documentation of FT's current behaviour. Updated after every shipped change.
      </p>
      <button class="btn-ghost" id="spec-docs-open-master">📄 Open Master Spec</button>
      <button class="btn-ghost" id="spec-docs-open-philosophy" style="margin-left:0.4rem">📖 Open Philosophy doctrine</button>
      <button class="btn-ghost" id="spec-docs-open-all" style="margin-left:0.4rem">All scorecards →</button>
    </section>
  `;
}

function renderDiagnosticsSection(d) {
  const fmtAgo = (sec) => {
    if (sec == null) return '—';
    if (sec < 60) return `${sec}s ago`;
    if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.round(sec / 3600)}h ago`;
    return `${Math.round(sec / 86400)}d ago`;
  };
  const fmtBytes = (n) => {
    if (n == null) return '—';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GiB`;
  };
  const now = new Date();
  const since = (iso) => {
    if (!iso) return null;
    const t = new Date(iso);
    return Math.max(0, Math.round((now - t) / 1000));
  };

  // Provider health rows. Color-coded by consecutive_failures + last_success age.
  const providers = (d.providers || []).slice().sort((a, b) => a.provider.localeCompare(b.provider));
  const provRows = providers.map(p => {
    const successAgo = p.lastSuccessAt ? since(p.lastSuccessAt) : null;
    let tone = 'dim';
    let pill = 'never';
    if (p.consecutiveFailures >= 3) { tone = 'loss'; pill = `❌ ${p.consecutiveFailures}× fail`; }
    else if (p.consecutiveFailures > 0) { tone = 'amber-text'; pill = `⚠ ${p.consecutiveFailures}× recent fail`; }
    else if (successAgo != null) { tone = 'gain'; pill = `✓ ok ${fmtAgo(successAgo)}`; }
    const lastErr = p.lastError ? `<div class="diag-err">${escapeHTML(p.lastError)}</div>` : '';
    return `
      <tr>
        <td><strong>${escapeHTML(p.provider)}</strong></td>
        <td><span class="${tone}">${pill}</span></td>
        <td class="num dim">${p.successCount}</td>
        <td class="num ${p.failureCount > 0 ? 'amber-text' : 'dim'}">${p.failureCount}</td>
        <td class="dim" style="font-size:0.78rem">${p.lastSuccessAt ? new Date(p.lastSuccessAt).toLocaleString() : '—'}${lastErr}</td>
      </tr>
    `;
  }).join('') || `<tr><td colspan="5" class="dim" style="text-align:center">No provider calls recorded yet. Trigger a refresh.</td></tr>`;

  // API keys table.
  const keyRows = (d.apiKeys || []).map(k => `
    <tr>
      <td><code style="font-family:var(--font-mono)">${escapeHTML(k.key)}</code></td>
      <td>${k.set ? '<span class="gain">✓ set</span>' : '<span class="dim">— missing</span>'}</td>
    </tr>
  `).join('');

  // System / backups / migrations.
  const sys = d.system || {};
  const backups = d.backups || [];
  const backupRow = backups[0]
    ? `${escapeHTML(backups[0].name)} <span class="dim">(${fmtBytes(backups[0].sizeBytes)}, ${backups[0].ageHours}h ago)</span>`
    : '<span class="dim">no backups found in /var/backups/ft</span>';
  const refreshLine = sys.lastRefreshAt
    ? `${new Date(sys.lastRefreshAt).toLocaleString()} <span class="dim">(${fmtAgo(sys.lastRefreshAgoSec)})</span>`
    : '<span class="dim">never</span>';
  const dailyLine = sys.lastDailyJobAt
    ? `${new Date(sys.lastDailyJobAt).toLocaleString()} <span class="dim">(${fmtAgo(sys.lastDailyJobAgoSec)})</span>`
    : '<span class="dim">never (runs at 04:00 UTC daily)</span>';
  const failLine = sys.lastPartialFailureAt
    ? `<span class="amber-text">⚠ ${new Date(sys.lastPartialFailureAt).toLocaleString()}</span>`
    : '<span class="dim">none</span>';

  // Frameworks.
  const fws = d.frameworks || [];
  const fwLine = fws.length === 0
    ? '<span class="loss">⚠ no frameworks loaded</span>'
    : fws.map(f => `<span class="diag-chip">${escapeHTML(f.id)} (${f.questions}Q, ${f.appliesTo})</span>`).join(' ');

  // Holidays.
  const hols = d.holidays || [];
  const holLine = hols.map(h => {
    const tone = h.count === 0 ? 'loss' : 'dim';
    return `<span class="diag-chip ${tone}">${escapeHTML(h.exchange)}: ${h.count}</span>`;
  }).join(' ');
  const missing = hols.filter(h => h.count === 0);
  const holWarn = missing.length > 0
    ? `<div class="diag-warn">⚠ ${missing.length} exchange${missing.length === 1 ? '' : 's'} have no holidays defined for ${hols[0]?.year}. Refresh JSON files in <code>internal/marketdata/holidays/</code>.</div>`
    : '';

  // SC-47 — connectivity monitor (freshness vs allowed silence, per source).
  const monRows = (d.monitor || []).map(m => {
    const tone = m.status === 'ok' ? 'gain' : (m.status === 'down' ? 'loss' : 'dim');
    const pill = m.status === 'ok' ? '✓ ok' : (m.status === 'down' ? '❌ stale' : '— stale (not alerting)');
    const last = m.ageSec != null ? fmtAgo(m.ageSec) : 'never';
    const allowed = m.maxAgeSec >= 86400 ? `${Math.round(m.maxAgeSec / 86400)}d` : `${Math.round(m.maxAgeSec / 3600)}h`;
    const det = m.detail ? `<div class="diag-err">${escapeHTML(m.detail)}</div>` : '';
    return `<tr><td><strong>${escapeHTML(m.label)}</strong></td><td><span class="${tone}">${pill}</span></td><td class="dim">${last}</td><td class="dim">${allowed}${det}</td></tr>`;
  }).join('');
  const monEvents = (d.monitorEvents || []).map(e =>
    `<li><span class="dim">${new Date(e.ts * 1000).toLocaleString()}</span> · ${escapeHTML(e.kind)} · ${escapeHTML(e.source)}${e.delivered ? '' : ' <span class="amber-text">(not delivered)</span>'}</li>`
  ).join('');
  const monAlerts = d.monitorAlertsConfigured
    ? '<span class="gain">✓ Telegram alerts on</span>'
    : '<span class="loss">⚠ Telegram not configured for FT (FT_TELEGRAM_BOT_TOKEN / FT_TELEGRAM_CHAT_ID missing) — nothing is being sent</span>';
  const monitorHTML = d.monitor ? `
      <h4 class="diag-h4">Connectivity monitor <span class="dim" style="font-size:0.78rem; font-weight:normal">${monAlerts}</span></h4>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Source</th><th>Status</th><th>Last success</th><th>Allowed silence</th>
      </tr></thead><tbody>${monRows}</tbody></table></div>
      ${monEvents ? `<ul class="diag-kv" style="margin-top:0.5rem">${monEvents}</ul>` : ''}
  ` : '';

  // ITC Phase 1B — shadow series freshness (read-only; shadow: not in the composite).
  const serRows = (d.series || []).map(x => {
    const tone = x.state === 'ok' ? 'gain' : (x.state === 'never' ? 'dim' : 'loss');
    const pill = x.state === 'ok' ? '✓ ok' : (x.state === 'stale' ? '⚠ stale' : (x.state === 'error' ? '❌ error' : '— never'));
    const err = x.lastError ? `<div class="diag-err">${escapeHTML(x.lastError)}</div>` : '';
    const last = x.lastObs ? `${escapeHTML(x.lastObs)}${x.ageDays != null ? ` <span class="dim">(${x.ageDays}d)</span>` : ''}` : '<span class="dim">—</span>';
    return `<tr><td><strong>${escapeHTML(x.id)}</strong><div class="dim" style="font-size:0.78rem">${escapeHTML(x.name)}</div></td><td class="dim">${escapeHTML(x.provider)}</td><td><span class="${tone}">${pill}</span>${err}</td><td>${last}</td><td class="num dim">${x.staleAfterDays}d</td><td class="num">${x.rows}</td><td class="dim">${escapeHTML(x.firstObs || '—')}</td></tr>`;
  }).join('');
  const seriesHTML = (d.series && d.series.length) ? `
      <h4 class="diag-h4">Shadow series freshness <span class="dim" style="font-size:0.78rem; font-weight:normal">(${d.series.length} series · shadow: not in the composite · a failing series never affects the others)</span></h4>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Series</th><th>Provider</th><th>State</th><th>Last observation</th><th class="num">Stale after</th><th class="num">Rows</th><th>First</th>
      </tr></thead><tbody>${serRows}</tbody></table></div>
  ` : '';

  // SC-48 — provider usage today vs limit, and a 7-day calls view.
  const u = d.usage || {};
  const usageLines = [];
  if (u.finnhub) {
    const f = u.finnhub;
    const head = f.remaining != null ? `${f.remaining}/${f.limitPerMin} calls left in the current minute` : `limit ${f.limitPerMin}/min`;
    usageLines.push(`<li><strong>Finnhub</strong>: ${f.calls} calls today (${f.ok} ok, <span class="${f.fail429 > 0 ? 'amber-text' : 'dim'}">${f.fail429} rate-limited</span>) <span class="dim">· ${head}</span></li>`);
  }
  if (u.yahoo) {
    const y = u.yahoo;
    usageLines.push(`<li><strong>Yahoo</strong>: ${y.calls} calls today, <span class="${(y.failRatePct || 0) > 10 ? 'amber-text' : 'dim'}">${y.failRatePct != null ? y.failRatePct.toFixed(1) : '0.0'}% failed</span></li>`);
  }
  if (u.bargo) {
    usageLines.push(`<li><strong>Bargo</strong>: ${u.bargo.rowsToday} rows today <span class="dim">of ${u.bargo.rowsLimitPerDay}/day</span></li>`);
  }
  const pd = d.providerDaily || [];
  const days = [...new Set(pd.map(r => r.day))].sort().reverse();
  const provs = [...new Set(pd.map(r => r.provider))].sort();
  const pdMap = {};
  pd.forEach(r => { pdMap[r.provider + '|' + r.day] = r; });
  const pdRows = provs.map(p => `<tr><td><strong>${escapeHTML(p)}</strong></td>` + days.map(dy => {
    const r = pdMap[p + '|' + dy];
    if (!r) return '<td class="num dim">—</td>';
    const bad = r.fail > 0 ? ` <span class="${r.fail429 > 0 || r.fail > r.ok ? 'amber-text' : 'dim'}">(${r.fail} fail)</span>` : '';
    return `<td class="num">${r.calls}${bad}</td>`;
  }).join('') + '</tr>').join('');
  // Jordi-46 Part B — CoinGecko: monthly keyed total vs soft stop and limit, per-endpoint calls, projection.
  const cg = d.coingecko;
  let cgHTML = '';
  if (cg) {
    const fmtF = (f) => f ? f.replace('partb_', 'Part B ') : 'existing';
    const epRows = (cg.month_endpoints || []).map(u => `<tr><td>${escapeHTML(fmtF(u.feature))}</td><td>${escapeHTML(u.endpoint)}</td><td>${u.keyed ? 'keyed' : 'keyless'}</td><td class="num">${u.calls}</td><td class="num">${u.fail}${u.fail429 ? ` <span class="amber-text">(${u.fail429} × 429)</span>` : ''}</td></tr>`).join('');
    const over = cg.monthKeyed >= cg.softStop;
    cgHTML = `
      <h4 class="diag-h4">CoinGecko calls <span class="dim" style="font-size:0.78rem; font-weight:normal">(${escapeHTML(cg.month)}, UTC)</span></h4>
      <ul class="diag-kv">
        <li><strong>Keyed this month</strong>: <span class="${over ? 'amber-text' : ''}">${cg.monthKeyed}</span> <span class="dim">of ${cg.monthlyLimit} (Part B soft stop ${cg.softStop}${over ? ' — reached: no new Part B calls' : ''})</span></li>
        <li><strong>Projected month-end keyed total</strong>: ${cg.projectedMonthKeyed ? cg.projectedMonthKeyed : '<span class="dim">—</span>'} <span class="dim">· ${escapeHTML(cg.projectionNote)}</span></li>
        <li><strong>Part B switch</strong>: ${cg.partBEnabled ? '<span class="gain">on</span>' : '<span class="dim">off</span>'} <span class="dim">(preference coingecko_partb_enabled)</span></li>
      </ul>
      ${epRows ? `<div class="tablewrap"><table class="holdings"><thead><tr><th>Feature</th><th>Endpoint</th><th>Key</th><th class="num">Calls</th><th class="num">Failed</th></tr></thead><tbody>${epRows}</tbody></table></div><p class="dim" style="font-size:0.78rem">Per-endpoint counters start when Part B is deployed; the keyed total above covers the whole month.</p>` : ''}
    `;
  }
  const usageHTML = (usageLines.length || pdRows || cgHTML) ? `
      <h4 class="diag-h4">Provider usage <span class="dim" style="font-size:0.78rem; font-weight:normal">(calls per UTC day)</span></h4>
      ${usageLines.length ? `<ul class="diag-kv">${usageLines.join('')}</ul>` : ''}
      ${pdRows ? `<div class="tablewrap"><table class="holdings"><thead><tr><th>Provider</th>${days.map(dy => `<th class="num">${escapeHTML(dy.slice(5))}</th>`).join('')}</tr></thead><tbody>${pdRows}</tbody></table></div>` : ''}
      ${cgHTML}
  ` : '';

  return `
    <section class="settings-block">
      <h3 class="settings-h3" style="display:flex; justify-content:space-between; align-items:center">
        <span>Diagnostics</span>
        <button class="btn-ghost" id="diag-refresh-btn" title="Reload diagnostics">↻</button>
      </h3>

      <div class="diag-grid">
        <div class="diag-card">
          <h4>System</h4>
          <ul class="diag-kv">
            <li><span class="dim">Last refresh:</span> ${refreshLine}</li>
            <li><span class="dim">Last daily job:</span> ${dailyLine}</li>
            <li><span class="dim">Last partial failure:</span> ${failLine}</li>
            <li><span class="dim">Latest migration:</span> ${escapeHTML(sys.latestMigration || '—')} ${sys.latestMigrationAt ? `<span class="dim">(${new Date(sys.latestMigrationAt).toLocaleDateString()})</span>` : ''}</li>
            <li><span class="dim">DB size:</span> ${fmtBytes(sys.dbSizeBytes)} <span class="dim">(${escapeHTML(sys.dbPath || '')})</span></li>
            <li><span class="dim">Latest backup:</span> ${backupRow}</li>
            ${d.etfFlow ? `<li><span class="dim">ETF-flow data:</span> newest row ${escapeHTML(d.etfFlow.asOf)} · ${d.etfFlow.ageTradingDays} US trading day${d.etfFlow.ageTradingDays === 1 ? '' : 's'} old${d.etfFlow.level ? ` <span class="${d.etfFlow.level === 'red' ? 'loss' : 'amber-text'}">(${escapeHTML(d.etfFlow.level)})</span>` : ''} <span class="dim">· scraper last OK ${d.etfFlow.scraperLastOk ? new Date(d.etfFlow.scraperLastOk).toLocaleString() : '—'}${d.etfFlow.scraperOk ? '' : ' ⚠ not running'}</span></li>` : ''}
            ${(d.indicatorFreshness || []).map((f) => `<li><span class="dim">${escapeHTML(f.name)}:</span> ${f.asOf ? `data ${escapeHTML(f.asOf)} · ${f.age != null ? f.age : '?'} ${f.unit === 'trading' ? 'US trading days' : 'days'} old` : 'no data date yet'}${f.level ? ` <span class="${f.level === 'red' ? 'loss' : 'amber-text'}">(${escapeHTML(f.level)})</span>` : ''} <span class="dim">· amber at ${f.amberAt}, red at ${f.redAt} · last fetch ${f.fetchError ? '⚠ ' + escapeHTML(f.fetchError) : (f.lastFetchAt ? 'OK ' + new Date(f.lastFetchAt * 1000).toLocaleString() : '—')}</span></li>`).join('')}
          </ul>
        </div>

        <div class="diag-card">
          <h4>API keys</h4>
          <table class="diag-table">
            <tbody>${keyRows}</tbody>
          </table>
        </div>
      </div>

      ${monitorHTML}
      ${seriesHTML}

      ${usageHTML}

      <h4 class="diag-h4">Provider health</h4>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Provider</th><th>Status</th><th class="num">OK</th><th class="num">Fail</th><th>Last success / error</th>
      </tr></thead><tbody>${provRows}</tbody></table></div>

      <h4 class="diag-h4">Frameworks</h4>
      <div class="diag-line">${fwLine}</div>

      <h4 class="diag-h4">Exchange holidays <span class="dim" style="font-size:0.78rem; font-weight:normal">(current year)</span></h4>
      <div class="diag-line">${holLine}</div>
      ${holWarn}
    </section>
  `;
}

// Spec 10 D9 — aggregated Tax Lots section.
function renderTaxLotsSection(lots) {
  if (lots.length === 0) return '';
  const rows = lots.map((l) => {
    const longTerm = l.holdingDays >= 365;
    return `
      <tr>
        <td><strong>${escapeHTML(l.ticker)}</strong> <span class="dim">${escapeHTML(l.kind)}</span></td>
        <td class="dim">${escapeHTML(new Date(l.openedAt).toLocaleDateString())}</td>
        <td class="num">${l.holdingDays}d ${longTerm ? '<span class="gain" style="font-size:0.7rem">LT</span>' : ''}</td>
        <td class="num">${fmtNum6.format(l.quantityOpen)}</td>
        <td class="num">$${fmtNum2.format(l.pricePerUnit)}</td>
        <td class="num">$${fmtNum2.format(l.currentPrice || 0)}</td>
        <td class="num ${l.unrealizedPnlUsd > 0 ? 'gain' : l.unrealizedPnlUsd < 0 ? 'loss' : ''}">${l.unrealizedPnlUsd >= 0 ? '+' : '-'}$${fmtNum2.format(Math.abs(l.unrealizedPnlUsd || 0))}</td>
      </tr>
    `;
  }).join('');
  return `
    <section class="settings-block">
      <h3 class="settings-h3" style="display:flex; justify-content:space-between; align-items:center">
        <span>Tax lots <span class="dim" style="font-size:0.78rem; font-weight:normal">(FIFO; ${lots.length} open; "LT" = held ≥365 days)</span></span>
        <button class="btn-ghost" id="txn-import-btn">Import historical CSV…</button>
      </h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Ticker</th><th>Opened</th><th class="num">Held</th>
        <th class="num">Qty open</th><th class="num">Cost / unit</th>
        <th class="num">Current</th><th class="num">Unrealized</th>
      </tr></thead><tbody>${rows}</tbody></table></div>
    </section>
  `;
}

// Spec 10 D10 — Import historical transactions CSV.
function openTxnImportModal() {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Import historical transactions</div>
            <div class="desc">CSV with header: ticker, holding_kind, executed_at, txn_type, quantity, price_usd, [fees_usd, venue, note]</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <p class="dim" style="font-size:0.85rem">
            Rows matched to existing holdings by <strong>ticker</strong> (case-insensitive).
            Rows with no matching holding are skipped. Re-importing the same file
            duplicates rows — use this once per data source.
          </p>
          <input id="ti-file" type="file" accept=".csv" />
          <div class="error" id="ti-err"></div>
          <div id="ti-result" style="margin-top:0.8rem; font-size:0.85rem"></div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="ti-cancel">Close</button>
          <button class="btn-primary" id="ti-upload">Upload</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#ti-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#ti-upload').addEventListener('click', async () => {
    const err = $('#ti-err'); err.textContent = '';
    const result = $('#ti-result'); result.innerHTML = '';
    const file = $('#ti-file').files[0];
    if (!file) { err.textContent = 'pick a file first'; return; }
    const fd = new FormData();
    fd.append('file', file);
    try {
      const resp = await fetch('/api/transactions/import', { method: 'POST', credentials: 'same-origin', body: fd });
      if (!resp.ok) {
        const text = await resp.text();
        err.textContent = `HTTP ${resp.status}: ${text}`;
        return;
      }
      const d = await resp.json();
      const s = d.summary || {};
      result.innerHTML = `
        <div class="gain">✓ Imported ${s.imported} of ${s.total} rows</div>
        ${s.skipped ? `<div class="amber-text">↪ Skipped ${s.skipped} (no matching holding)</div>` : ''}
        ${s.errored ? `<div class="loss">✗ Errored ${s.errored}</div>` : ''}
        <details style="margin-top:0.5rem">
          <summary class="dim" style="cursor:pointer">Show per-row results</summary>
          <pre style="max-height:240px; overflow:auto; font-size:0.75rem">${escapeHTML(JSON.stringify(d.rows, null, 2))}</pre>
        </details>
      `;
    } catch (e) {
      err.textContent = e.message;
    }
  });
}

// Spec 9c.1 D7 — LLM Spend dashboard section. Renders monthly + daily
// progress bars, per-feature + per-model breakdown, status pills, and
// action buttons (Adjust budgets / Emergency override / Pause toggle /
// View log).
function renderLLMSpendSection(s) {
  const monthly = s.caps.effectiveMonthly || s.caps.monthlyUsd || 5;
  const daily = s.caps.dailyUsd || 0.5;
  const monthPct = monthly > 0 ? Math.min(100, (s.month / monthly) * 100) : 0;
  const dayPct = daily > 0 ? Math.min(100, (s.today / daily) * 100) : 0;
  const monthTone = monthPct >= 90 ? 'risk-bar-over' : 'risk-bar-ok';
  const dayTone = dayPct >= 90 ? 'risk-bar-over' : 'risk-bar-ok';

  const pauseStatus = s.caps.globallyPaused
    ? '<span class="loss">⏸ PAUSED</span>'
    : '<span class="gain">🟢 ACTIVE</span>';
  const hardStop = s.caps.hardStopEnabled
    ? '<span class="gain">Hard stop on</span>'
    : '<span class="amber-text">Hard stop OFF</span>';

  const overrideStr = s.override && s.override.extraUsd > 0
    ? `<div class="dim" style="font-size:0.78rem">Override: +$${fmtNum2.format(s.override.extraUsd)} until ${escapeHTML(s.override.until)} — "${escapeHTML(s.override.reason || '')}"</div>`
    : '';

  const featureRows = Object.entries(s.byFeature || {}).sort((a, b) => b[1] - a[1])
    .map(([f, v]) => `<li><span>${escapeHTML(f)}</span><span class="num">$${fmtNum2.format(v)}</span></li>`).join('');
  const modelRows = Object.entries(s.byModel || {}).sort((a, b) => b[1] - a[1])
    .map(([m, v]) => `<li><span>${escapeHTML(m)}</span><span class="num">$${fmtNum2.format(v)}</span></li>`).join('');

  // Tiny 30-day sparkline (vertical bars). Each day = max(daily total, 0).
  const daily30 = (s.daily || []).slice(0, 30).reverse(); // oldest-first
  const maxDay = daily30.reduce((m, d) => Math.max(m, d.totalCostUsd || 0), 0.01);
  const sparkBars = daily30.map((d) => {
    const h = Math.max(1, ((d.totalCostUsd || 0) / maxDay) * 30);
    return `<div class="llm-spark-bar" title="${escapeHTML(d.date)}: $${fmtNum2.format(d.totalCostUsd || 0)}" style="height:${h}px"></div>`;
  }).join('');

  return `
    <section class="settings-block">
      <h3 class="settings-h3">LLM spend <span class="dim" style="font-size:0.78rem; font-weight:normal">(Spec 9c.1 — preventive)</span></h3>

      <div class="risk-summary">
        <div class="risk-stat">
          <div class="risk-stat-label">This month</div>
          <div class="risk-stat-value num">$${fmtNum2.format(s.month)} of $${fmtNum2.format(monthly)}</div>
          <div class="risk-bar-track" style="margin-top:0.3rem">
            <div class="risk-bar ${monthTone}" style="width:${monthPct.toFixed(1)}%"></div>
          </div>
          <div class="risk-stat-sub dim">${monthPct.toFixed(0)}% · ${s.counts.month || 0} calls${s.counts.blocked ? ` · ${s.counts.blocked} blocked` : ''}</div>
        </div>
        <div class="risk-stat">
          <div class="risk-stat-label">Today</div>
          <div class="risk-stat-value num">$${fmtNum2.format(s.today)} of $${fmtNum2.format(daily)}</div>
          <div class="risk-bar-track" style="margin-top:0.3rem">
            <div class="risk-bar ${dayTone}" style="width:${dayPct.toFixed(1)}%"></div>
          </div>
          <div class="risk-stat-sub dim">${dayPct.toFixed(0)}%</div>
        </div>
        <div class="risk-stat">
          <div class="risk-stat-label">Status</div>
          <div class="risk-stat-value">${pauseStatus}</div>
          <div class="risk-stat-sub">${hardStop} · default ${escapeHTML(s.caps.defaultModel || '—')}</div>
        </div>
        <div class="risk-stat">
          <div class="risk-stat-label">Last 30 days</div>
          <div class="llm-spark">${sparkBars || '<span class="dim">no data yet</span>'}</div>
        </div>
      </div>

      ${overrideStr}

      <div class="llm-grid" style="margin-top:0.8rem">
        <div>
          <h4 class="rh-side">By feature (month)</h4>
          <ul class="llm-breakdown">${featureRows || '<li class="dim">No calls yet.</li>'}</ul>
        </div>
        <div>
          <h4 class="rh-side">By model (month)</h4>
          <ul class="llm-breakdown">${modelRows || '<li class="dim">No calls yet.</li>'}</ul>
        </div>
      </div>

      <div style="margin-top:0.8rem; display:flex; gap:0.4rem; flex-wrap:wrap">
        <button class="btn-ghost" id="llm-adjust-btn">Adjust budgets</button>
        <button class="btn-ghost" id="llm-override-btn">Emergency override</button>
        ${s.caps.globallyPaused
          ? '<button class="btn-ghost" id="llm-pause-btn">▶ Resume LLM features</button>'
          : '<button class="btn-ghost" id="llm-pause-btn">⏸ Pause LLM features</button>'}
        ${s.override && s.override.extraUsd > 0 ? '<button class="btn-ghost" id="llm-override-clear-btn">Clear override</button>' : ''}
      </div>

      <h4 class="rh-side" style="margin-top:1rem">Per-feature kill switches (Spec 9c.1 D13)</h4>
      <div class="check-col" id="llm-feature-toggles" style="font-size:0.85rem">
        <label><input type="checkbox" data-llm-feature="sunday_digest" /> Sunday digest summarisation</label>
        <label><input type="checkbox" data-llm-feature="rescoring" /> Framework re-scoring on news</label>
        <label><input type="checkbox" data-llm-feature="alert_text" /> LLM-generated alert text</label>
        <label><input type="checkbox" data-llm-feature="jarvis_query" /> Jarvis natural-language queries</label>
      </div>
    </section>
  `;
}

// Spec 9c.1 D8 — Adjust Budgets modal.
async function openLLMBudgetModal() {
  // Read current values from preferences (one round-trip each — could
  // batch later if perf matters; for now: 5 calls, ~50ms).
  const keys = ['llm_budget_monthly_usd', 'llm_budget_daily_usd', 'llm_default_model',
                'llm_alert_threshold_50_pct', 'llm_alert_threshold_75_pct',
                'llm_alert_threshold_90_pct', 'llm_alert_threshold_100_pct'];
  const values = {};
  for (const k of keys) {
    try { const r = await api('/api/preferences/' + k); values[k] = r.value; }
    catch (_) { values[k] = ''; }
  }
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Adjust LLM budgets</div>
            <div class="desc">Hard caps the system cannot exceed.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="lb-form" class="holding-form">
            <div class="form-row">
              <label for="lb-monthly">Monthly cap ($)</label>
              <input id="lb-monthly" type="number" step="0.10" min="0.10" value="${escapeHTML(values.llm_budget_monthly_usd || '5.00')}" />
            </div>
            <div class="form-row">
              <label for="lb-daily">Daily cap ($)</label>
              <input id="lb-daily" type="number" step="0.10" min="0.05" value="${escapeHTML(values.llm_budget_daily_usd || '0.50')}" />
            </div>
            <div class="form-row">
              <label for="lb-model">Default model</label>
              <select id="lb-model">
                ${['claude-haiku-4-5','claude-sonnet-4-6','claude-opus-4-7'].map(m =>
                  `<option value="${m}" ${m === (values.llm_default_model || 'claude-haiku-4-5') ? 'selected' : ''}>${m}</option>`).join('')}
              </select>
            </div>
            <div class="form-row">
              <label>Alert thresholds (Telegram)</label>
              <div class="check-col">
                <label><input type="checkbox" id="lb-t50" ${values.llm_alert_threshold_50_pct !== 'false' ? 'checked' : ''} /> 50%</label>
                <label><input type="checkbox" id="lb-t75" ${values.llm_alert_threshold_75_pct !== 'false' ? 'checked' : ''} /> 75%</label>
                <label><input type="checkbox" id="lb-t90" ${values.llm_alert_threshold_90_pct !== 'false' ? 'checked' : ''} /> 90%</label>
                <label><input type="checkbox" id="lb-t100" ${values.llm_alert_threshold_100_pct !== 'false' ? 'checked' : ''} /> 100%</label>
              </div>
            </div>
            <div class="error" id="lb-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="lb-cancel">Cancel</button>
          <button class="btn-primary" id="lb-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#lb-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#lb-save').addEventListener('click', async () => {
    const err = $('#lb-err'); err.textContent = '';
    const payload = [
      ['llm_budget_monthly_usd',       $('#lb-monthly').value],
      ['llm_budget_daily_usd',         $('#lb-daily').value],
      ['llm_default_model',            $('#lb-model').value],
      ['llm_alert_threshold_50_pct',   $('#lb-t50').checked ? 'true' : 'false'],
      ['llm_alert_threshold_75_pct',   $('#lb-t75').checked ? 'true' : 'false'],
      ['llm_alert_threshold_90_pct',   $('#lb-t90').checked ? 'true' : 'false'],
      ['llm_alert_threshold_100_pct',  $('#lb-t100').checked ? 'true' : 'false'],
    ];
    try {
      for (const [k, v] of payload) {
        await api('/api/preferences/' + k, { method: 'PUT', body: JSON.stringify({ value: String(v) }) });
      }
      closeImportModal();
      renderSettings();
    } catch (e) {
      err.textContent = e.message;
    }
  });
}

// Spec 9c.1 D9 — Emergency override modal.
function openLLMOverrideModal() {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Emergency override</div>
            <div class="desc">⚠ Temporarily raises the monthly cap. Time-bound + audited.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="lo-form" class="holding-form">
            <div class="form-row">
              <label for="lo-cap">Extra budget ($)</label>
              <input id="lo-cap" type="number" step="0.10" min="0.10" value="5.00" />
            </div>
            <div class="form-row">
              <label for="lo-hours">Active for (hours, max 168)</label>
              <input id="lo-hours" type="number" step="1" min="1" max="168" value="24" />
            </div>
            <div class="form-row">
              <label for="lo-reason">Reason (required)</label>
              <input id="lo-reason" type="text" placeholder="e.g. one-off thesis analysis on VST" required />
            </div>
            <div class="error" id="lo-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="lo-cancel">Cancel</button>
          <button class="btn-primary" id="lo-save">Activate override</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#lo-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#lo-save').addEventListener('click', async () => {
    const err = $('#lo-err'); err.textContent = '';
    const capUsd = parseFloat($('#lo-cap').value);
    const durationHours = parseInt($('#lo-hours').value, 10);
    const reason = $('#lo-reason').value.trim();
    if (!Number.isFinite(capUsd) || capUsd <= 0) { err.textContent = 'capUsd must be > 0'; return; }
    if (!Number.isFinite(durationHours) || durationHours <= 0 || durationHours > 168) {
      err.textContent = 'durationHours 1..168'; return;
    }
    if (reason.length < 3) { err.textContent = 'reason required (min 3 chars)'; return; }
    try {
      await api('/api/llm/override', { method: 'POST', body: JSON.stringify({ capUsd, durationHours, reason }) });
      closeImportModal();
      renderSettings();
    } catch (e) {
      err.textContent = e.message;
    }
  });
}

async function renderSettings() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading…</div>';

  const [delStocks, delCrypto, audit, regimeHist, risk, llmSpend, stocksForLots, cryptoForLots, diag] = await Promise.all([
    api('/api/holdings/stocks/deleted').catch(() => ({ holdings: [] })),
    api('/api/holdings/crypto/deleted').catch(() => ({ holdings: [] })),
    api('/api/audit?limit=100').catch(() => ({ audit: [] })),
    api('/api/regime/history?limit=50').catch(() => ({ history: [] })),
    api('/api/risk/dashboard').catch(() => null),
    api('/api/llm/spend').catch(() => null),
    api('/api/holdings/stocks').catch(() => ({ holdings: [] })),
    api('/api/holdings/crypto').catch(() => ({ holdings: [] })),
    // Spec 7 — diagnostics payload.
    api('/api/diagnostics').catch(() => null),
  ]);

  // Spec 10 D9 — gather all open tax lots across all holdings for the
  // Tax Lots section. Sequential because we want them in one ordered
  // list — could parallelise but list is small.
  const allLots = [];
  for (const h of (stocksForLots.holdings || [])) {
    try {
      const r = await api(`/api/holdings/stocks/${h.id}/taxlots`);
      for (const lot of (r.position?.taxLots || [])) {
        allLots.push({ ...lot, ticker: h.ticker || h.name, kind: 'stock', currentPrice: r.currentPrice });
      }
    } catch (_) { /* skip individual failures */ }
  }
  for (const h of (cryptoForLots.holdings || [])) {
    try {
      const r = await api(`/api/holdings/crypto/${h.id}/taxlots`);
      for (const lot of (r.position?.taxLots || [])) {
        allLots.push({ ...lot, ticker: h.symbol, kind: 'crypto', currentPrice: r.currentPrice });
      }
    } catch (_) { /* skip */ }
  }
  allLots.sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt));
  const taxLotsHTML = renderTaxLotsSection(allLots);

  // Spec 9c D16 — Portfolio Risk Dashboard. Renders first so it's the
  // most prominent thing on the Settings page (above regime history).
  const portfolioRiskHTML = risk ? renderPortfolioRiskSection(risk) : '';
  // Spec 9c.1 D7 — LLM Spend Dashboard. Renders between portfolio risk
  // and regime history.
  const llmSpendHTML = llmSpend ? renderLLMSpendSection(llmSpend) : '';

  // Regime history table — Spec 9b D13. Two columns (Jordi / Cowen).
  const hist = regimeHist.history || [];
  const jordi = hist.filter(h => h.frameworkId === 'jordi');
  const cowen = hist.filter(h => h.frameworkId === 'cowen');
  const fmtRegimeRow = (h) => {
    const r = (h.regime || 'unclassified').toUpperCase();
    const tone = h.regime === 'stable' ? 'gain' : h.regime === 'shifting' ? 'amber-text' : h.regime === 'defensive' ? 'loss' : 'dim';
    const when = new Date(h.ts).toLocaleDateString();
    const src = h.source === 'auto_cowen_form' ? 'auto' : 'manual';
    let extra = '';
    if (h.source === 'auto_cowen_form' && h.inputsJson) {
      try {
        const inp = JSON.parse(h.inputsJson);
        extra = ` <span class="dim">— phase ${inp.cycle_phase} · risk ${(inp.risk_indicator ?? 0).toFixed(2)}</span>`;
      } catch (_) { /* */ }
    }
    return `<li>${escapeHTML(when)} → <span class="${tone}">${escapeHTML(r)}</span> <span class="dim">(${src})</span>${extra}</li>`;
  };
  const regimeHistoryHTML = `
    <section class="settings-block">
      <h3 class="settings-h3">Regime history <span class="dim" style="font-size:0.78rem; font-weight:normal">(latest 50 per side)</span></h3>
      <div class="regime-history-grid">
        <div>
          <h4 class="rh-side">Jordi (stocks)</h4>
          <ul class="rh-list">${jordi.map(fmtRegimeRow).join('') || '<li class="dim">No history yet.</li>'}</ul>
        </div>
        <div>
          <h4 class="rh-side">Cowen (crypto)</h4>
          <ul class="rh-list">${cowen.map(fmtRegimeRow).join('') || '<li class="dim">No history yet.</li>'}</ul>
        </div>
      </div>
    </section>
  `;

  const delStocksRows = (delStocks.holdings || []).map((h) => `
    <tr>
      <td>${escapeHTML(h.name)}</td>
      <td class="ticker">${escapeHTML(h.ticker || '—')}</td>
      <td class="num">${fmtUSD.format(h.investedUsd || 0)}</td>
      <td class="dim">${escapeHTML(h.deletedAt || '')}</td>
      <td><button class="btn-ghost" data-restore-kind="stock" data-restore-id="${h.id}">Restore</button></td>
    </tr>
  `).join('') || `<tr><td colspan="5" class="dim" style="text-align:center; padding:0.7rem">No deleted stock holdings.</td></tr>`;

  const delCryptoRows = (delCrypto.holdings || []).map((h) => `
    <tr>
      <td>${escapeHTML(h.name)} <span class="ticker">${escapeHTML(h.symbol)}</span></td>
      <td>${escapeHTML(h.classification)}</td>
      <td class="num">${fmtNum6.format((h.quantityHeld || 0) + (h.quantityStaked || 0))}</td>
      <td class="dim">${escapeHTML(h.deletedAt || '')}</td>
      <td><button class="btn-ghost" data-restore-kind="crypto" data-restore-id="${h.id}">Restore</button></td>
    </tr>
  `).join('') || `<tr><td colspan="5" class="dim" style="text-align:center; padding:0.7rem">No deleted crypto holdings.</td></tr>`;

  const auditRows = (audit.audit || []).map((a) => {
    const tickerOrSymbol = a.ticker || a.symbol || '—';
    let changesPreview = '';
    try {
      const c = JSON.parse(a.changes || '{}');
      if (a.action === 'update') {
        const keys = Object.keys(c).slice(0, 3);
        changesPreview = keys.map((k) => `${k}`).join(', ');
        if (Object.keys(c).length > 3) changesPreview += ` +${Object.keys(c).length - 3}`;
      } else if (a.action === 'create') {
        changesPreview = 'created';
      }
    } catch (_) { /* keep empty */ }
    // Spec 12 D9 — surface typed reasonCode alongside the free-text reason.
    const reasonBlob = [a.reasonCode ? `[${a.reasonCode}]` : '', a.reason || '']
      .filter(Boolean).join(' ');
    return `
      <tr>
        <td class="num dim">${escapeHTML(new Date(a.ts).toLocaleString())}</td>
        <td>${escapeHTML(a.action)}</td>
        <td>${escapeHTML(a.holdingKind)}</td>
        <td class="ticker">${escapeHTML(tickerOrSymbol)}</td>
        <td class="dim" style="font-size:0.78rem">${escapeHTML(changesPreview)}</td>
        <td class="dim" style="font-size:0.78rem">${escapeHTML(reasonBlob)}</td>
      </tr>
    `;
  }).join('') || `<tr><td colspan="6" class="dim" style="text-align:center; padding:0.7rem">No audit entries yet. Audit log fills as you create / edit / delete / restore holdings.</td></tr>`;

  // Spec 7 — diagnostics panel. Conditionally rendered if endpoint responded.
  const diagnosticsHTML = diag ? renderDiagnosticsSection(diag) : '';

  // Spec 8 / Master Spec — link to the living-doc scorecard.
  const specDocsHTML = renderSpecDocsSection();
  // v1.11.1 — recurring maintenance checklist (localStorage-tracked).
  const maintenanceHTML = renderMaintenanceSection();

  content.innerHTML = `
    <h2 class="settings-h">Settings</h2>

    ${specDocsHTML}
    ${maintenanceHTML}
    ${portfolioRiskHTML}
    ${llmSpendHTML}
    ${diagnosticsHTML}
    ${taxLotsHTML}
    ${regimeHistoryHTML}

    <section class="settings-block">
      <h3 class="settings-h3">Deleted stock holdings</h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Name</th><th>Ticker</th><th class="num">Invested $</th><th>Deleted</th><th></th>
      </tr></thead><tbody>${delStocksRows}</tbody></table></div>
    </section>

    <section class="settings-block">
      <h3 class="settings-h3">Deleted crypto holdings</h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Name / Symbol</th><th>Class</th><th class="num">Qty</th><th>Deleted</th><th></th>
      </tr></thead><tbody>${delCryptoRows}</tbody></table></div>
    </section>

    <section class="settings-block">
      <h3 class="settings-h3">Audit log <span class="dim" style="font-size:0.78rem; font-weight:normal">(latest 100)</span></h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>When</th><th>Action</th><th>Kind</th><th>Ticker / Sym</th><th>Changed</th><th>Reason</th>
      </tr></thead><tbody>${auditRows}</tbody></table></div>
    </section>
  `;

  // Wire restore buttons
  for (const btn of document.querySelectorAll('[data-restore-id]')) {
    btn.addEventListener('click', async () => {
      const kind = btn.dataset.restoreKind;
      const id = btn.dataset.restoreId;
      const path = kind === 'stock' ? '/api/holdings/stocks' : '/api/holdings/crypto';
      try {
        await api(`${path}/${id}/restore`, { method: 'POST' });
        if (kind === 'stock') state.stocks = null; else state.crypto = null;
        state.summary = null;
        renderSettings();
      } catch (e) {
        alert('Restore failed: ' + e.message);
      }
    });
  }

  // Spec 9c — "Run snapshot now" button.
  const snapBtn = document.querySelector('#risk-snapshot-btn');
  if (snapBtn) {
    snapBtn.addEventListener('click', async () => {
      snapBtn.disabled = true;
      snapBtn.textContent = 'snapshotting…';
      try {
        await api('/api/risk/snapshot', { method: 'POST' });
        renderSettings();
      } catch (e) {
        alert('Snapshot failed: ' + e.message);
        snapBtn.disabled = false;
        snapBtn.textContent = 'Run snapshot now';
      }
    });
  }

  // Spec 10 D10 — Import historical transactions from CSV.
  document.querySelector('#txn-import-btn')?.addEventListener('click', openTxnImportModal);

  // Spec 7 — Diagnostics manual refresh.
  document.querySelector('#diag-refresh-btn')?.addEventListener('click', () => renderSettings());
  // v1.11.1 — wire maintenance checklist buttons.
  wireMaintenanceSection();

  // Spec 8 / Master Spec — jump into the Scorecards tab with the right doc.
  document.querySelector('#spec-docs-open-master')?.addEventListener('click', () => {
    state.selectedScorecard = 'master-spec';
    switchTab('scorecards');
  });
  document.querySelector('#spec-docs-open-philosophy')?.addEventListener('click', () => {
    state.selectedScorecard = 'philosophy';
    switchTab('scorecards');
  });
  document.querySelector('#spec-docs-open-all')?.addEventListener('click', () => {
    state.selectedScorecard = null;
    switchTab('scorecards');
  });

  // Spec 9c.1 — LLM Spend section action buttons.
  document.querySelector('#llm-adjust-btn')?.addEventListener('click', openLLMBudgetModal);
  document.querySelector('#llm-override-btn')?.addEventListener('click', openLLMOverrideModal);
  document.querySelector('#llm-pause-btn')?.addEventListener('click', async () => {
    const cur = (llmSpend && llmSpend.caps && llmSpend.caps.globallyPaused) || false;
    try {
      await api('/api/llm/pause', { method: 'POST', body: JSON.stringify({ paused: !cur }) });
      renderSettings();
    } catch (e) { alert('Pause toggle failed: ' + e.message); }
  });
  document.querySelector('#llm-override-clear-btn')?.addEventListener('click', async () => {
    if (!confirm('Clear active LLM override?')) return;
    try {
      await api('/api/llm/override/clear', { method: 'POST' });
      renderSettings();
    } catch (e) { alert('Clear failed: ' + e.message); }
  });
  // Spec 9c.1 D13 — per-feature kill switches. Read current state into
  // checkboxes, then wire change handlers that PUT to user_preferences.
  document.querySelectorAll('[data-llm-feature]').forEach(async (cb) => {
    const feature = cb.dataset.llmFeature;
    const key = `llm_feature_${feature}`;
    try {
      const r = await api('/api/preferences/' + key);
      cb.checked = r.value !== 'false'; // default on; 'false' switches off
    } catch (_) { cb.checked = true; }
    cb.addEventListener('change', async () => {
      try {
        await api('/api/preferences/' + key, {
          method: 'PUT',
          body: JSON.stringify({ value: cb.checked ? 'true' : 'false' }),
        });
      } catch (e) {
        alert(`${feature} toggle failed: ${e.message}`);
        cb.checked = !cb.checked;
      }
    });
  });
}

// ---------- boot ----------------------------------------------------------

async function boot() {
  wireGlobalExplainers(); // SC-09 — one-time delegated hover-explainer wiring
  try {
    const s = await api('/api/auth/state');
    if (s.state === 'needs_setup') {
      renderSetup();
    } else if (s.state === 'authenticated') {
      renderDashboard(s.user);
    } else {
      renderLogin();
    }
  } catch (err) {
    setScreen(`
      <div class="auth-screen">
        <div class="auth-card">
          <h1>FT</h1>
          <div class="error">Couldn't reach the server: ${escapeHTML(err.message)}</div>
        </div>
      </div>
    `);
  }
}

// ============================================================================
// Spec 4 — Watchlist + Framework Scoring
// ============================================================================

const FRAMEWORK_THRESHOLD = 12; // default; per-framework value is loaded on the score screen.

// Distance-to-entry classification for the watchlist table. Spec 9b D6:
// when `suppressed` is true, the "In range" pill is rendered with a strike
// indicator so Fin knows the regime is gating the alert.
function distanceToEntry(currentPrice, low, high, suppressed) {
  if (currentPrice == null) return { label: '—', cls: 'dim' };
  if (low == null && high == null) return { label: '—', cls: 'dim' };
  if (low != null && currentPrice < low) {
    const pct = ((low - currentPrice) / low) * 100;
    return { label: `${pct.toFixed(1)}% below`, cls: 'dist-below' };
  }
  if (high != null && currentPrice > high) {
    const pct = ((currentPrice - high) / high) * 100;
    return { label: `${pct.toFixed(1)}% above`, cls: 'dist-above' };
  }
  return suppressed
    ? { label: 'In range (suppressed)', cls: 'dist-suppressed', title: 'Regime ≠ STABLE — alert suppressed' }
    : { label: 'In range', cls: 'dist-in' };
}

// ---------- Screener tab (Spec 9b D9) -----------------------------------
//
// Pulls the existing S&P 500 sample dataset (with live overlay) from
// /api/screener and renders a filterable, sortable grid. "Add to watchlist"
// pre-fills the watchlist add modal.

const SCREENER_DEFAULT_SORT = { col: 'changePct', dir: 'desc' };

if (!state.screenerFilters) {
  state.screenerFilters = { sectors: [], mcapMin: '', mcapMax: '', changeMin: '', changeMax: '', held: '' };
  state.screenerSort = { ...SCREENER_DEFAULT_SORT };
  state.screenerRows = null;
}

// SC-21 — asset-class toggle (Equities | Crypto). The Screener tab now serves
// two views; default to equities to preserve prior behaviour.
if (state.screenerAsset == null) state.screenerAsset = 'equities';
const CRYPTO_SCREENER_DEFAULT_SORT = { col: 'marketCap', dir: 'desc' };
if (!state.cryptoScreenerFilters) {
  state.cryptoScreenerFilters = { category: '', tag: '', vertical: '', topN: 100 };
  state.cryptoScreenerSort = { ...CRYPTO_SCREENER_DEFAULT_SORT };
  state.cryptoScreenerRows = null;
  state.cryptoScreenerMeta = null;
}

// Asset-class toggle markup + wiring, shared by both screener views.
function screenerAssetToggle() {
  const a = state.screenerAsset || 'equities';
  return `
    <div class="screener-asset-toggle" role="tablist" aria-label="Asset class">
      <button class="sat-btn ${a === 'equities' ? 'active' : ''}" data-asset="equities" role="tab" aria-selected="${a === 'equities'}">Equities</button>
      <button class="sat-btn ${a === 'crypto' ? 'active' : ''}" data-asset="crypto" role="tab" aria-selected="${a === 'crypto'}">Crypto</button>
    </div>`;
}
function wireScreenerAssetToggle() {
  document.querySelectorAll('.screener-asset-toggle .sat-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const a = btn.dataset.asset;
      if (a === state.screenerAsset) return;
      state.screenerAsset = a;
      renderScreener();
    });
  });
}

// Dispatcher — routes the Screener tab to the equities or crypto view.
async function renderScreener() {
  if ((state.screenerAsset || 'equities') === 'crypto') return renderCryptoScreener();
  return renderEquitiesScreener();
}

async function renderEquitiesScreener() {
  // Refetch when filters change; cache in state.screenerRows.
  const f = state.screenerFilters;
  const params = new URLSearchParams();
  if (f.sectors.length) params.set('sectors', f.sectors.join(','));
  if (f.mcapMin)        params.set('mcap_min',   f.mcapMin);
  if (f.mcapMax)        params.set('mcap_max',   f.mcapMax);
  if (f.changeMin)      params.set('change_min', f.changeMin);
  if (f.changeMax)      params.set('change_max', f.changeMax);
  if (f.held)           params.set('held',       f.held);

  let data;
  try {
    data = await api('/api/screener?' + params.toString());
  } catch (e) {
    $('#content').innerHTML = `<div class="empty"><div class="loss">screener failed: ${escapeHTML(e.message)}</div></div>`;
    return;
  }
  state.screenerRows = data.rows || [];

  // Sort client-side so re-sorting doesn't roundtrip.
  const { col, dir } = state.screenerSort;
  state.screenerRows.sort((a, b) => {
    const av = a[col]; const bv = b[col];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'string') return dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
    return dir === 'asc' ? av - bv : bv - av;
  });

  const sectorOpts = SECTORS.map(s => {
    const checked = f.sectors.includes(s) ? 'checked' : '';
    return `<label class="screener-sector-chip"><input type="checkbox" data-sector="${escapeHTML(s)}" ${checked}/> ${escapeHTML(s)}</label>`;
  }).join('');

  const heldOpts = [['','any'],['hide','hide held'],['only','only held']]
    .map(([v,l]) => `<option value="${v}" ${f.held===v?'selected':''}>${l}</option>`).join('');

  const rows = state.screenerRows.map(r => {
    const changeCls = r.changePct > 0 ? 'gain' : r.changePct < 0 ? 'loss' : '';
    const tagPills = [
      r.held ? '<span class="screener-tag held">HELD</span>' : '',
      r.onWatchlist ? '<span class="screener-tag wl">✓ WL</span>' : '',
    ].join('');
    return `
      <tr data-ticker="${escapeHTML(r.ticker)}">
        <td><strong>${escapeHTML(r.ticker)}</strong> ${tagPills}</td>
        <td>${escapeHTML(r.name)}</td>
        <td class="dim">${escapeHTML(r.sector)}</td>
        <td class="num">${r.price ? fmtNum2.format(r.price) : '<span class="dim">—</span>'}</td>
        <td class="num ${changeCls}">${r.changePct >= 0 ? '+' : ''}${fmtNum2.format(r.changePct)}%</td>
        <td class="num" title="${r.marketCapApprox ? 'Approximate: seeded S&P sample figure, not refreshed' : 'Yahoo market cap' + (r.marketCapAsOf ? ', as of ' + new Date(r.marketCapAsOf * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '')}">${r.marketCapApprox ? '~' : ''}${fmtNum2.format(r.marketCapB)}B</td>
        <td>${r.onWatchlist
          ? '<span class="dim">on watchlist</span>'
          : '<button class="btn-ghost" data-add="' + escapeHTML(r.ticker) + '">+ watchlist</button>'}</td>
      </tr>
    `;
  }).join('') || `<tr><td colspan="7" class="dim" style="text-align:center; padding:1rem">No matches.</td></tr>`;

  const sortIcon = (c) => state.screenerSort.col === c
    ? (state.screenerSort.dir === 'asc' ? ' ↑' : ' ↓') : '';

  $('#content').innerHTML = `
    ${screenerAssetToggle()}
    <div class="screener-filters">
      <div class="screener-filter-row">
        <strong>Sectors</strong>
        <div class="screener-sectors">${sectorOpts}</div>
      </div>
      <div class="screener-filter-row">
        <strong>Market cap (B)</strong>
        <input type="number" id="sc-mcap-min" placeholder="min" value="${escapeHTML(f.mcapMin)}" />
        <input type="number" id="sc-mcap-max" placeholder="max" value="${escapeHTML(f.mcapMax)}" />
        <strong>Daily % range</strong>
        <input type="number" id="sc-chg-min" placeholder="min" step="0.1" value="${escapeHTML(f.changeMin)}" />
        <input type="number" id="sc-chg-max" placeholder="max" step="0.1" value="${escapeHTML(f.changeMax)}" />
        <strong>Held</strong>
        <select id="sc-held">${heldOpts}</select>
        <button class="btn-ghost" id="sc-reset">Reset</button>
      </div>
      <div class="screener-summary dim">${data.matched} of ${data.total} S&amp;P sample tickers</div>
    </div>
    <div class="tablewrap">
      <table class="holdings screener">
        <thead><tr>
          <th data-sort="ticker">Ticker${sortIcon('ticker')}</th>
          <th data-sort="name">Company${sortIcon('name')}</th>
          <th data-sort="sector">Sector${sortIcon('sector')}</th>
          <th class="num" data-sort="price">Price${sortIcon('price')}</th>
          <th class="num" data-sort="changePct">Today %${sortIcon('changePct')}</th>
          <th class="num" data-sort="marketCapB">Mkt Cap${sortIcon('marketCapB')}</th>
          <th></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  wireScreenerAssetToggle();

  // Wire filter inputs (debounced on number fields).
  let debounce;
  const reload = () => { clearTimeout(debounce); debounce = setTimeout(renderEquitiesScreener, 220); };
  document.querySelectorAll('.screener-sector-chip input').forEach(inp => {
    inp.addEventListener('change', () => {
      const sec = inp.dataset.sector;
      const idx = state.screenerFilters.sectors.indexOf(sec);
      if (inp.checked && idx < 0) state.screenerFilters.sectors.push(sec);
      if (!inp.checked && idx >= 0) state.screenerFilters.sectors.splice(idx, 1);
      reload();
    });
  });
  ['sc-mcap-min','sc-mcap-max','sc-chg-min','sc-chg-max'].forEach(id => {
    const el = $('#' + id);
    if (el) el.addEventListener('input', () => {
      state.screenerFilters.mcapMin = $('#sc-mcap-min').value;
      state.screenerFilters.mcapMax = $('#sc-mcap-max').value;
      state.screenerFilters.changeMin = $('#sc-chg-min').value;
      state.screenerFilters.changeMax = $('#sc-chg-max').value;
      reload();
    });
  });
  $('#sc-held').addEventListener('change', (ev) => {
    state.screenerFilters.held = ev.target.value;
    renderEquitiesScreener();
  });
  $('#sc-reset').addEventListener('click', () => {
    state.screenerFilters = { sectors: [], mcapMin: '', mcapMax: '', changeMin: '', changeMax: '', held: '' };
    state.screenerSort = { ...SCREENER_DEFAULT_SORT };
    renderEquitiesScreener();
  });

  // Header click → sort.
  document.querySelectorAll('th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const c = th.dataset.sort;
      if (state.screenerSort.col === c) {
        state.screenerSort.dir = state.screenerSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.screenerSort.col = c;
        state.screenerSort.dir = c === 'changePct' ? 'desc' : 'asc';
      }
      renderEquitiesScreener();
    });
  });

  // "+ watchlist" buttons → open prefilled add modal.
  document.querySelectorAll('button[data-add]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ticker = btn.dataset.add;
      const row = state.screenerRows.find(r => r.ticker === ticker);
      if (!row) return;
      openWatchlistModal({
        kind: 'stock',
        mode: 'add',
        entry: undefined,
        prefill: { ticker: row.ticker, companyName: row.name, sector: row.sector, currentPrice: row.price },
      });
    });
  });
}

// ---------- Crypto screener (SC-21) -------------------------------------
//
// Market-structure screener over CoinGecko's top-250 universe, enriched with
// DefiLlama TVL (enrich-and-flag — blank, never zero/guessed, when unmatched).
// Market data ONLY — no framework scores / cascade state (SC-21 §scope, S-B1).
// One cached /api/crypto-screener pull serves every sort/filter; sorting and
// filtering happen entirely client-side over that single 250-row payload.

// Compact USD in billions (raw-USD input → "$X.XXB"); blank-not-zero on null.
function fmtUsdB(v) {
  if (v == null) return '<span class="dim">—</span>';
  const b = v / 1e9;
  if (b >= 1) return '$' + fmtNum2.format(b) + 'B';
  const m = v / 1e6;
  if (m >= 1) return '$' + fmtNum2.format(m) + 'M';
  return '$' + fmtNum0.format(v);
}
// Crypto spot price — more precision for sub-dollar coins.
function fmtCryptoPrice(p) {
  if (p == null) return '<span class="dim">—</span>';
  if (p >= 1) return '$' + fmtNum2.format(p);
  if (p >= 0.01) return '$' + fmtNum4.format(p);
  return '$' + p.toPrecision(2);
}
// Signed percent cell with gain/loss colour; blank-not-zero on null.
function pctCell(v) {
  if (v == null) return '<td class="num"><span class="dim">—</span></td>';
  const cls = v > 0 ? 'gain' : v < 0 ? 'loss' : '';
  return `<td class="num ${cls}">${v >= 0 ? '+' : ''}${fmtNum2.format(v)}%</td>`;
}

// Crypto-46 tracking step 1: the level cells for one screener row (blank-not-zero; every value carries its source and date).
function fmtLevel(p) {
  if (p == null) return '';
  if (p >= 1000) return Math.round(p).toLocaleString('en-US');
  if (p >= 1) return String(Math.round(p * 100) / 100);
  return String(Number(p.toPrecision(3)));
}
// "13 Nov" under a level cell, plus "stale" when the read is more than 14 days old (the level is dated, not live).
const TRK_STALE_DAYS = 14;
function trkAsOf(asOf) {
  if (!asOf) return '';
  const d = new Date(asOf + 'T00:00:00Z');
  if (isNaN(d)) return '';
  const age = Math.floor((Date.now() - d.getTime()) / 86400000);
  const stale = age > TRK_STALE_DAYS;
  const label = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `<span class="trk-asof${stale ? ' stale' : ''}" title="${stale ? `read is ${age} days old` : `read is ${Math.max(age, 0)} days old`}">${label}${stale ? ' · stale' : ''}</span>`;
}
function trackingCells(r) {
  const t = r.tracking;
  const dash = '<span class="dim">—</span>';
  if (!t) return `<td class="num">${dash}</td><td class="num">${dash}</td><td>${dash}</td><td class="num">${dash}</td><td class="num">${dash}</td><td>${dash}</td>`;
  const lv = t.levels, st = t.stop, vd = t.verdict, tg = t.trigger;
  const lvTitle = lv ? `${lv.source} · not live` : '';
  const sup = lv && lv.support.length ? lv.support.map(fmtLevel).join(' / ') : dash;
  const res = lv && lv.resistance.length ? lv.resistance.map(fmtLevel).join(' / ') : dash;
  const vTitle = vd ? vd.source : '';
  const trig = [tg ? tg.text : '', st && st.text ? 'Stop: ' + st.text : ''].filter(Boolean).join(' · ');
  const trigTitle = [tg ? `trigger: ${tg.source}` : '', st ? `stop: ${st.source}` : ''].filter(Boolean).join(' | ');
  const flag = t.flags ? ` <span class="screener-tag" title="${escapeHTML(t.flags)}">${escapeHTML(t.flags.replace(/_/g, ' '))}</span>` : '';
  return `<td class="num" title="${escapeHTML(lvTitle)}">${sup}${lv ? trkAsOf(lv.asOf) : ''}</td>
        <td class="num" title="${escapeHTML(lvTitle)}">${res}${lv ? trkAsOf(lv.asOf) : ''}</td>
        <td title="${escapeHTML(vTitle)}">${vd ? escapeHTML(vd.verdict) : dash}${flag}${vd ? trkAsOf(vd.asOf) : ''}</td>
        ${pctCell(r.trkToSupport)}
        ${pctCell(r.trkToStop)}
        <td class="dim" title="${escapeHTML(trigTitle)}" style="min-width:19rem; white-space:normal; font-size:0.8rem">${trig ? escapeHTML(trig) : dash}${tg ? trkAsOf(tg.asOf) : (st ? trkAsOf(st.asOf) : '')}</td>`;
}

async function renderCryptoScreener() {
  // Fetch once and cache; sorting/filtering is all client-side. Re-fetch only
  // when the cache is empty or the user hits Refresh.
  if (state.cryptoScreenerRows == null) {
    $('#content').innerHTML = `${screenerAssetToggle()}<div class="empty"><div class="dim">Loading crypto market data…</div></div>`;
    wireScreenerAssetToggle();
    try {
      const data = await api('/api/crypto-screener');
      state.cryptoScreenerRows = data.rows || [];
      state.cryptoScreenerMeta = {
        categories: data.categories || [],
        count: data.count || 0,
        fetchedAt: data.fetchedAt || '',
        stale: !!data.stale,
      };
    } catch (e) {
      $('#content').innerHTML = `${screenerAssetToggle()}<div class="empty"><div class="loss">crypto screener failed: ${escapeHTML(e.message)}</div></div>`;
      wireScreenerAssetToggle();
      return;
    }
  }

  const f = state.cryptoScreenerFilters;
  const meta = state.cryptoScreenerMeta || { categories: [], count: 0, fetchedAt: '', stale: false };

  // Filter: category, held/watchlist/untagged tag, top-N by market-cap rank.
  let rows = state.cryptoScreenerRows.filter(r => {
    if (f.category && r.category !== f.category) return false;
    if (f.tag === 'held' && !r.held) return false;
    if (f.tag === 'watchlist' && !r.onWatchlist) return false;
    if (f.tag === 'untagged' && (r.held || r.onWatchlist)) return false;
    if (f.tag === 'visser46' && !r.visser46) return false;
    if (f.tag === 'tracked' && !r.tracking) return false;
    if (f.vertical && r.vertical !== f.vertical) return false;
    if (f.topN && r.rank > f.topN && !(f.tag === 'visser46' && r.visser46) && !(f.tag === 'tracked' && r.tracking)) return false; // members outside the top 250 still show
    return true;
  });

  // Crypto-46 tracking (step 1): Fin's dated chart-read levels, shown only in the Visser 46 / Tracked views. The
  // distances come from the server, computed from this row's live price; the levels are NOT live.
  const showTrk = f.tag === 'visser46' || f.tag === 'tracked';
  rows = rows.map(r => Object.assign({}, r, {
    trkToSupport: r.tracking && r.tracking.toSupport1 != null ? r.tracking.toSupport1 * 100 : null,
    trkToStop: r.tracking && r.tracking.toStop != null ? r.tracking.toStop * 100 : null,
  }));

  // Sort client-side; nulls always sort last regardless of direction.
  const { col, dir } = state.cryptoScreenerSort;
  rows = rows.slice().sort((a, b) => {
    const av = a[col]; const bv = b[col];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'string') return dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
    return dir === 'asc' ? av - bv : bv - av;
  });

  const catOpts = ['<option value="">All categories</option>']
    .concat(meta.categories.map(c => `<option value="${escapeHTML(c)}" ${f.category === c ? 'selected' : ''}>${escapeHTML(c)}</option>`))
    .join('');
  const tagOpts = [['', 'All coins'], ['held', 'Held'], ['watchlist', 'Watchlist'], ['untagged', 'Untagged'], ['visser46', 'Visser 46'], ['tracked', 'Tracked (levels)']]
    .map(([v, l]) => `<option value="${v}" ${f.tag === v ? 'selected' : ''}>${l}</option>`).join('');
  const verticals = [...new Set(state.cryptoScreenerRows.filter(r => r.visser46).map(r => r.vertical))].sort();
  const vertOpts = ['<option value="">All verticals</option>']
    .concat(verticals.map(v => `<option value="${escapeHTML(v)}" ${f.vertical === v ? 'selected' : ''}>${escapeHTML(v)}</option>`)).join('');
  const topNOpts = [25, 50, 100, 250]
    .map(n => `<option value="${n}" ${f.topN === n ? 'selected' : ''}>Top ${n}</option>`).join('');

  const sortIcon = (c) => state.cryptoScreenerSort.col === c
    ? (state.cryptoScreenerSort.dir === 'asc' ? ' ↑' : ' ↓') : '';

  const bodyRows = rows.map(r => {
    const tagPills = [
      r.held ? '<span class="screener-tag held">HELD</span>' : '',
      r.onWatchlist ? '<span class="screener-tag wl">✓ WL</span>' : '',
      r.visser46 ? `<span class="screener-tag" title="${escapeHTML(r.vertical || '')}${r.outsideTop250 ? ' · outside the CoinGecko top 250' : ''}">V46${r.outsideTop250 ? ' &gt;250' : ''}</span>` : '',
    ].join('');
    return `
      <tr data-symbol="${escapeHTML(r.symbol)}">
        <td class="num dim">${r.rank}</td>
        <td><strong>${escapeHTML(r.symbol)}</strong> <span class="dim">${escapeHTML(r.name)}</span> ${tagPills}</td>
        <td class="dim">${escapeHTML(r.category)}</td>
        <td class="dim">${escapeHTML(r.vertical || '')}</td>
        <td class="num">${fmtCryptoPrice(r.priceUsd)}</td>
        ${showTrk ? trackingCells(r) : ''}
        <td class="num">${fmtUsdB(r.marketCap)}</td>
        ${pctCell(r.change24h)}
        ${pctCell(r.change7d)}
        ${pctCell(r.change30d)}
        <td class="num">${fmtUsdB(r.volume24h)}</td>
        <td class="num">${r.volToMcap != null ? fmtNum2.format(r.volToMcap) : '<span class="dim">—</span>'}</td>
        <td class="num">${r.tvl != null ? fmtUsdB(r.tvl) : '<span class="dim">—</span>'}</td>
        <td class="num">${r.mcapToTvl != null ? fmtNum2.format(r.mcapToTvl) + '×' : '<span class="dim">—</span>'}</td>
        <td>${r.onWatchlist
          ? '<span class="dim">on watchlist</span>'
          : '<button class="btn-ghost" data-cadd="' + escapeHTML(r.symbol) + '">+ watchlist</button>'}</td>
      </tr>`;
  }).join('') || `<tr><td colspan="${showTrk ? 20 : 14}" class="dim" style="text-align:center; padding:1rem">No matches.</td></tr>`;

  const fetchedLabel = meta.fetchedAt
    ? new Date(meta.fetchedAt).toLocaleString('en-IE', { dateStyle: 'medium', timeStyle: 'short' })
    : '—';
  const staleBadge = meta.stale
    ? ' <span class="screener-tag" style="background:#7a5b1e;color:#ffd479">STALE</span>' : '';

  $('#content').innerHTML = `
    ${screenerAssetToggle()}
    ${f.tag === 'visser46' ? '<div id="v46-breadth" class="screener-summary dim">Loading Visser 46 breadth…</div>' : ''}
    ${showTrk ? '<div class="screener-summary dim">Support, resistance, verdict, trigger and stop are Fin\'s own dated chart reads (source and date on hover), not live and not a recommendation. Distances use the live price. No alert uses them.</div>' : ''}
    <div class="screener-filters">
      <div class="screener-filter-row">
        <strong>Category</strong>
        <select id="cs-cat">${catOpts}</select>
        <strong>Tag</strong>
        <select id="cs-tag">${tagOpts}</select>
        <strong>Vertical</strong>
        <select id="cs-vert">${vertOpts}</select>
        <strong>Universe</strong>
        <select id="cs-topn">${topNOpts}</select>
        <button class="btn-ghost" id="cs-reset">Reset</button>
        <button class="btn-ghost" id="cs-refresh">↻ Refresh</button>
      </div>
      <div class="screener-summary dim">
        ${rows.length} of top ${meta.count} coins · market data only · updated ${escapeHTML(fetchedLabel)}${staleBadge}
      </div>
    </div>
    <div class="tablewrap">
      <table class="holdings screener crypto-screener">
        <thead><tr>
          <th class="num" data-sort="rank">#${sortIcon('rank')}</th>
          <th data-sort="name">Coin${sortIcon('name')}</th>
          <th data-sort="category">Category${sortIcon('category')}</th>
          <th data-sort="vertical">Vertical (V46)${sortIcon('vertical')}</th>
          <th class="num" data-sort="priceUsd">Price${sortIcon('priceUsd')}</th>
          ${showTrk ? `<th class="num" title="Fin's chart-read support (dated, not live)">Support</th><th class="num" title="Fin's chart-read resistance (dated, not live)">Resist.</th><th>Verdict</th><th class="num" data-sort="trkToSupport" title="(price - support) / price, from the live price">To supp.${sortIcon('trkToSupport')}</th><th class="num" data-sort="trkToStop" title="(price - stop) / price, from the live price">To stop${sortIcon('trkToStop')}</th><th title="Entry trigger and stop, as written">Trigger / stop</th>` : ''}
          <th class="num" data-sort="marketCap">Mkt Cap${sortIcon('marketCap')}</th>
          <th class="num" data-sort="change24h">24h${sortIcon('change24h')}</th>
          <th class="num" data-sort="change7d">7d${sortIcon('change7d')}</th>
          <th class="num" data-sort="change30d">30d${sortIcon('change30d')}</th>
          <th class="num" data-sort="volume24h">Vol 24h${sortIcon('volume24h')}</th>
          <th class="num" data-sort="volToMcap">Vol/Mcap${sortIcon('volToMcap')}</th>
          <th class="num" data-sort="tvl">TVL${sortIcon('tvl')}</th>
          <th class="num" data-sort="mcapToTvl">Mcap/TVL${sortIcon('mcapToTvl')}</th>
          <th></th>
        </tr></thead>
        <tbody>${bodyRows}</tbody>
      </table>
    </div>
  `;

  wireScreenerAssetToggle();
  if (f.tag === 'visser46') loadV46Breadth();

  $('#cs-cat').addEventListener('change', (ev) => { state.cryptoScreenerFilters.category = ev.target.value; renderCryptoScreener(); });
  $('#cs-tag').addEventListener('change', (ev) => { state.cryptoScreenerFilters.tag = ev.target.value; renderCryptoScreener(); });
  $('#cs-vert').addEventListener('change', (ev) => { state.cryptoScreenerFilters.vertical = ev.target.value; renderCryptoScreener(); });
  $('#cs-topn').addEventListener('change', (ev) => { state.cryptoScreenerFilters.topN = Number(ev.target.value); renderCryptoScreener(); });
  $('#cs-reset').addEventListener('click', () => {
    state.cryptoScreenerFilters = { category: '', tag: '', vertical: '', topN: 100 };
    state.cryptoScreenerSort = { ...CRYPTO_SCREENER_DEFAULT_SORT };
    renderCryptoScreener();
  });
  $('#cs-refresh').addEventListener('click', () => {
    state.cryptoScreenerRows = null;
    state.cryptoScreenerMeta = null;
    renderCryptoScreener();
  });

  // Header click → sort (default desc for the numeric/% columns, asc for text).
  document.querySelectorAll('.crypto-screener th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const c = th.dataset.sort;
      if (state.cryptoScreenerSort.col === c) {
        state.cryptoScreenerSort.dir = state.cryptoScreenerSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.cryptoScreenerSort.col = c;
        state.cryptoScreenerSort.dir = (c === 'name' || c === 'category' || c === 'rank') ? 'asc' : 'desc';
      }
      renderCryptoScreener();
    });
  });

  // "+ watchlist" → open prefilled crypto add modal.
  document.querySelectorAll('button[data-cadd]').forEach(btn => {
    btn.addEventListener('click', () => {
      const sym = btn.dataset.cadd;
      const row = state.cryptoScreenerRows.find(r => r.symbol === sym);
      if (!row) return;
      openWatchlistModal({
        kind: 'crypto',
        mode: 'add',
        entry: undefined,
        prefill: { ticker: row.symbol, companyName: row.name, currentPrice: row.priceUsd },
      });
    });
  });
}

// Jordi-46 Part B — breadth of the 46-name index, computed by FT from stored closes (no CoinGecko call on load).
async function loadV46Breadth() {
  const el = document.getElementById('v46-breadth');
  if (!el) return;
  try {
    const d = await api('/api/crypto-index/visser46/breadth');
    const b = d.breadth || {};
    const cell = (m) => (m && m.n > 0) ? `${Math.round(m.pct)}% <span class="dim">(${m.yes}/${m.n})</span>` : '<span class="dim">—</span>';
    const row = (g, strong) => `<tr><td>${strong ? '<strong>' : ''}${escapeHTML(g.name)}${strong ? '</strong>' : ''} <span class="dim">${g.members}</span></td>` +
      `<td class="num">${cell(g.above50)}</td><td class="num">${cell(g.above200)}</td><td class="num">${cell(g.rising50)}</td><td class="num">${cell(g.rising200)}</td></tr>`;
    const miss = (b.missing || []).map(m => `<li><strong>${escapeHTML(m.symbol)}</strong> <span class="dim">${m.closes} closes${m.newest ? ', newest ' + escapeHTML(m.newest) : ''} — ${m.reasons.map(escapeHTML).join('; ')}</span></li>`).join('');
    el.classList.remove('dim');
    el.innerHTML = `
      <h4 class="diag-h4">Visser 46 breadth <span class="dim" style="font-size:0.78rem; font-weight:normal">as of ${escapeHTML(b.asOf || '')} · from stored closes · ${d.partB && d.partB.enabled ? 'Part B data on' : 'Part B data off'}</span></h4>
      <div class="tablewrap"><table class="holdings"><thead><tr><th>Vertical</th><th class="num">Above 50D</th><th class="num">Above 200D</th><th class="num">Rising 50D</th><th class="num">Rising 200D</th></tr></thead>
      <tbody>${row(b.total, true)}${(b.verticals || []).map(g => row(g, false)).join('')}</tbody></table></div>
      <p class="dim" style="font-size:0.78rem">${escapeHTML(b.note || '')} ${escapeHTML(d.publishedFigure || '')}</p>
      ${miss ? `<details><summary class="dim">${(b.missing || []).length} member(s) missing or short on history</summary><ul class="diag-kv">${miss}</ul></details>` : ''}`;
  } catch (e) {
    el.innerHTML = `<span class="loss">breadth failed: ${escapeHTML(e.message)}</span>`;
  }
}

// ---------- watchlist tab -----------------------------------------------

// Backlog polish 2026-05-17 — watchlist column sort state.
if (state.watchlistSort == null) state.watchlistSort = { key: 'addedAt', dir: 'desc' };

// SC-15 — flat vs grouped-by-sector view. The toggle choice persists across
// sessions (localStorage); collapsed-group state is session-only (in-memory).
if (state.watchlistGroupBy == null) {
  try { state.watchlistGroupBy = localStorage.getItem('ft.watchlistGroupBy') === 'sector' ? 'sector' : 'flat'; }
  catch (_) { state.watchlistGroupBy = 'flat'; }
}
if (state.watchlistCollapsedGroups == null) state.watchlistCollapsedGroups = new Set();

async function renderWatchlist() {
  const res = await api('/api/watchlist');
  state.watchlist = res.watchlist || [];
  // Spec 9f D6 — sector flow pill cache for watchlist rows.
  const sectorTagMap = await getSectorTagMap();
  await loadCommentaryChips('watchlist'); // FT-149

  if (state.watchlist.length === 0) {
    $('#content').innerHTML = `
      <div class="table-toolbar">
        <button class="btn-ghost" id="add-watchlist-stock">+ Add stock to watchlist</button>
        <button class="btn-ghost" id="add-watchlist-crypto">+ Add crypto to watchlist</button>
      </div>
      <div class="empty">
        <div>Watchlist is empty.</div>
        <div class="hint">Add tickers you're considering. Score them against the framework, then promote to a holding when ready.</div>
      </div>
    `;
    $('#add-watchlist-stock').addEventListener('click', () => openWatchlistModal({ kind: 'stock', mode: 'add' }));
    $('#add-watchlist-crypto').addEventListener('click', () => openWatchlistModal({ kind: 'crypto', mode: 'add' }));
    return;
  }

  // Backlog polish — sort rows per state.watchlistSort.
  const sortKey = state.watchlistSort.key;
  const sortDir = state.watchlistSort.dir;
  const sorted = state.watchlist.slice().sort((a, b) => {
    const cmp = compareWatchlistRows(a, b, sortKey);
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const wlRowHTML = (e) => {
    const dist = distanceToEntry(e.currentPrice, e.targetEntryLow, e.targetEntryHigh, !!e.alertSuppressed);
    const target = e.targetEntryLow != null && e.targetEntryHigh != null
      ? `$${fmtNum2.format(e.targetEntryLow)}–$${fmtNum2.format(e.targetEntryHigh)}`
      : e.targetEntryLow != null ? `≥ $${fmtNum2.format(e.targetEntryLow)}`
      : e.targetEntryHigh != null ? `≤ $${fmtNum2.format(e.targetEntryHigh)}`
      : '—';
    // SC-14 — SCORE column reads the thesis-preferred score (theses_index for
    // stocks, crypto_theses for crypto), rendered via the shared scoreCell()
    // helper so it matches the Stocks/Crypto tabs (🔒 lock, band, stale, link).
    const scoreCellHTML = scoreCell(e.score, false, e.kind, e.id);
    const tag = e.latestScore && e.latestScore.tagsJson ? parseFirstTag(e.latestScore.tagsJson) : null;
    const tagCell = tag ? `<span class="tag-pill">${escapeHTML(tag)}</span>` : `<span class="dim">—</span>`;
    const added = relativeAge(e.addedAt);
    const note = e.note
      ? `<span class="note-cell"><span class="note-bubble" data-note="${escapeHTML(e.note)}" tabindex="0" aria-label="Show note" title="Hover for full note">💬</span></span>`
      : '<span class="dim">—</span>';
    // Spec 12 D4a — analyst Bear/Base/Bull. Crypto rows always show "—".
    // SC-31 — surface median + analyst-count + source as a tooltip; a small
    // "✎" badge marks a manual (hand-entered) override so it's obvious the
    // daily Yahoo job is leaving this row alone.
    const fc = (v) => v != null ? `$${fmtNum2.format(v)}` : '<span class="dim">—</span>';
    const fcManual = e.forecastSource === 'manual';
    const fcTipParts = [];
    if (e.forecastMedian != null) fcTipParts.push(`Median $${fmtNum2.format(e.forecastMedian)}`);
    if (e.forecastAnalystCount != null) fcTipParts.push(`${e.forecastAnalystCount} analyst${e.forecastAnalystCount === 1 ? '' : 's'}`);
    fcTipParts.push(fcManual ? 'Manual override' : 'Yahoo (auto)');
    const fcTip = fcTipParts.join(' · ');
    const fcBadge = fcManual ? ` <span class="forecast-manual-badge" title="Manual override — daily job skips this row">✎</span>` : '';
    const forecastCell = `
      <td class="num forecast-stack" title="${escapeHTML(fcTip)}">
        <div class="forecast-row">
          <span class="forecast-label loss">Bear</span><span class="forecast-val">${fc(e.forecastLow)}</span>
        </div>
        <div class="forecast-row">
          <span class="forecast-label">Base</span><span class="forecast-val">${fc(e.forecastMean)}${fcBadge}</span>
        </div>
        <div class="forecast-row">
          <span class="forecast-label gain">Bull</span><span class="forecast-val">${fc(e.forecastHigh)}</span>
        </div>
      </td>
    `;
    return `
      <tr data-wid="${e.id}">
        <td><strong>${escapeHTML(e.ticker)}</strong>${sectorFlowPill(e.sectorUniverseId, sectorTagMap)}${commentaryChip(e.ticker)}</td>
        <td>${escapeHTML(e.companyName || '—')}${watchlistGapChips(e)}</td>
        <td><span class="dim">${escapeHTML(e.sector || '—')}</span></td>
        <td class="num">${dash(e.currentPrice, fmtNum2)}</td>
        ${forecastCell}
        <td class="num">${target}</td>
        <td><span class="${dist.cls}"${dist.title ? ` title="${escapeHTML(dist.title)}"` : ''}>${dist.label}</span></td>
        <td>${scoreCellHTML}</td>
        <td>${tagCell}</td>
        <td title="${escapeHTML(calendarTip(e.calendar))}">${e.kind === 'stock' ? (() => { const l = calendarLabel(e.calendar, null); return `<span class="${l.cls}">${escapeHTML(l.text)}</span>`; })() : '<span class="dim">—</span>'}</td>
        <td class="market-cell">${marketCell(e.market)}</td>
        <td><span class="dim">${added}</span></td>
        <td>${note}</td>
        <td class="wl-actions">
          <button class="row-mini" data-act="score" data-wid="${e.id}" title="Score">⚖</button>
          <button class="row-mini" data-act="edit" data-wid="${e.id}" title="Edit">✎</button>
          <button class="row-mini" data-act="promote" data-wid="${e.id}" title="Promote to Holdings">▲</button>
          <button class="row-mini danger" data-act="delete" data-wid="${e.id}" title="Delete">×</button>
        </td>
      </tr>
    `;
  };

  // SC-15 — build tbody flat or grouped-by-sector. Flat is the historical
  // path (unchanged). Grouped emits a collapsible header per sector, ordered
  // by user_sector_ordering when set else alphabetically, "Unsectored" last.
  const groupBy = state.watchlistGroupBy;
  let tbody;
  if (groupBy === 'sector') {
    const groups = watchlistGroups(sorted, sectorTagMap);
    tbody = groups.map((g) => {
      const collapsed = state.watchlistCollapsedGroups.has(g.key);
      const caret = collapsed ? '▸' : '▾';
      const header = `
        <tr class="wl-group-header${collapsed ? ' collapsed' : ''}" data-wl-group="${escapeHTML(g.key)}" tabindex="0" role="button" aria-expanded="${collapsed ? 'false' : 'true'}" title="Click to ${collapsed ? 'expand' : 'collapse'}">
          <td colspan="14">
            <span class="wl-group-caret">${caret}</span>
            <span class="wl-group-name">${escapeHTML(g.name)}</span>
            <span class="wl-group-count">${g.entries.length}</span>
          </td>
        </tr>`;
      const body = collapsed ? '' : g.entries.map(wlRowHTML).join('');
      return header + body;
    }).join('');
  } else {
    tbody = sorted.map(wlRowHTML).join('');
  }

  // Sortable column header helper.
  const sortHeader = (key, label, extraClass) => {
    const active = sortKey === key;
    const arrow = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    const cls = ['wl-sortable'];
    if (active) cls.push('active');
    if (extraClass) cls.push(extraClass);
    return `<th class="${cls.join(' ')}" data-sort-key="${key}" title="Click to sort">${label}${arrow}</th>`;
  };

  $('#content').innerHTML = `
    <div class="table-toolbar">
      <button class="btn-ghost" id="add-watchlist-stock">+ Add stock</button>
      <button class="btn-ghost" id="add-watchlist-crypto">+ Add crypto</button>
      <a class="btn-ghost" href="/api/export.csv?tab=watchlist" download title="Download current rows as CSV">⬇ Download CSV</a>
      <div class="wl-view-toggle" role="group" aria-label="Watchlist grouping">
        <button class="wl-view-btn ${groupBy === 'flat' ? 'active' : ''}" data-wl-view="flat" title="Show all rows in one flat table">Flat</button>
        <button class="wl-view-btn ${groupBy === 'sector' ? 'active' : ''}" data-wl-view="sector" title="Group rows into collapsible sections by sector">By sector</button>
      </div>
    </div>
    <div class="tablewrap">
      <table class="holdings watchlist">
        <thead>
          <tr>
            ${sortHeader('ticker',      'Ticker')}
            ${sortHeader('companyName', 'Company')}
            ${sortHeader('sector',      'Sector')}
            ${sortHeader('currentPrice','Price', 'num')}
            <th class="num" title="Analyst Bear/Base/Bull price targets (Yahoo financialData). Crypto: not available.">Forecast</th>
            ${sortHeader('target',      'Target', 'num')}
            ${sortHeader('distance',    'Distance')}
            ${sortHeader('score',       'Score')}
            <th>Tag</th>
            <th title="Next report (earnings) date. Hover for state, source and when it was fetched.">Report</th>
            <th title="Exchange hours for this ticker">Market</th>
            ${sortHeader('addedAt',     'Added')}
            <th>Note</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${tbody}</tbody>
      </table>
    </div>
  `;
  $('#add-watchlist-stock').addEventListener('click', () => openWatchlistModal({ kind: 'stock', mode: 'add' }));
  $('#add-watchlist-crypto').addEventListener('click', () => openWatchlistModal({ kind: 'crypto', mode: 'add' }));
  for (const btn of document.querySelectorAll('.row-mini')) {
    btn.addEventListener('click', () => onWatchlistAction(btn.dataset.act, parseInt(btn.dataset.wid, 10)));
  }
  // SC-15 — view toggle (flat ↔ by-sector), choice persisted to localStorage.
  for (const btn of document.querySelectorAll('.wl-view-btn')) {
    btn.addEventListener('click', () => {
      const v = btn.dataset.wlView === 'sector' ? 'sector' : 'flat';
      if (v === state.watchlistGroupBy) return;
      state.watchlistGroupBy = v;
      try { localStorage.setItem('ft.watchlistGroupBy', v); } catch (_) {}
      renderWatchlist();
    });
  }
  // SC-15 — collapsible group headers (click or Enter/Space toggles the section).
  for (const gh of document.querySelectorAll('.wl-group-header')) {
    const toggle = () => {
      const key = gh.dataset.wlGroup;
      if (state.watchlistCollapsedGroups.has(key)) state.watchlistCollapsedGroups.delete(key);
      else state.watchlistCollapsedGroups.add(key);
      renderWatchlist();
    };
    gh.addEventListener('click', toggle);
    gh.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); }
    });
  }
  // Wire column-header clicks.
  for (const th of document.querySelectorAll('.wl-sortable')) {
    th.addEventListener('click', () => {
      const k = th.dataset.sortKey;
      if (state.watchlistSort.key === k) {
        state.watchlistSort.dir = state.watchlistSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.watchlistSort = { key: k, dir: 'asc' };
      }
      renderWatchlist();
    });
  }
}

// watchlistGroups — SC-15. Buckets pre-sorted watchlist entries by
// sector_universe_id, preserving the global column sort within each bucket.
// Group order: user_sector_ordering (display_order_user) ascending when set,
// else alphabetical by display name; the "Unsectored" bucket (no sector id)
// always sorts last. sectorTagMap is the id → {name, order} lookup from
// getSectorTagMap(); ids absent from it fall back to a "Sector <id>" label.
function watchlistGroups(sortedEntries, sectorTagMap) {
  const groups = new Map();
  for (const e of sortedEntries) {
    const id = e.sectorUniverseId;
    const key = id == null ? '__unsectored__' : String(id);
    if (!groups.has(key)) {
      const meta = id != null && sectorTagMap ? sectorTagMap.get(id) : null;
      groups.set(key, {
        key,
        id: id == null ? null : id,
        name: id == null ? 'Unsectored' : (meta && meta.name ? meta.name : `Sector ${id}`),
        order: meta && meta.order != null ? meta.order : null,
        entries: [],
      });
    }
    groups.get(key).entries.push(e);
  }
  const arr = [...groups.values()];
  arr.sort((a, b) => {
    if (a.id == null) return 1;          // Unsectored always last
    if (b.id == null) return -1;
    if (a.order != null && b.order != null && a.order !== b.order) return a.order - b.order;
    if (a.order != null && b.order == null) return -1;  // ordered before unordered
    if (a.order == null && b.order != null) return 1;
    return a.name.localeCompare(b.name);
  });
  return arr;
}

// watchlistGapChips — SC-16 enrich-and-flag surfacing. Renders subtle chips
// when a row is missing enrichment: "needs data" (no current price — the
// provider couldn't resolve it) and "needs sector" (no sector_universe_id —
// never auto-guessed; the user assigns it via Edit, then it groups under
// SC-15). Empty string when the row is fully enriched.
function watchlistGapChips(e) {
  const chips = [];
  if (e.currentPrice == null) {
    chips.push('<span class="wl-gap-chip needs-data" title="Price not resolved on add — edit to fill, or refresh">needs data</span>');
  }
  if (e.sectorUniverseId == null) {
    chips.push('<span class="wl-gap-chip needs-sector" title="Not yet assigned to the sector taxonomy — edit to set a sector">needs sector</span>');
  }
  // SC-31 — "needs targets": stock rows with no covered analyst forecast.
  // S-31c — a target backed by 0 analysts is NOT coverage, so we require a
  // base (mean) AND analyst_count >= 1 before considering it covered. Crypto
  // has no analyst targets, so never nag it. Manual overrides count as covered.
  if (e.kind === 'stock' && e.forecastSource !== 'manual') {
    const covered = e.forecastMean != null &&
      e.forecastAnalystCount != null && e.forecastAnalystCount >= 1;
    if (!covered) {
      chips.push('<span class="wl-gap-chip needs-targets" title="No analyst price targets yet — edit to hand-enter Bear/Base/Bull, or wait for the daily refresh">needs targets</span>');
    }
  }
  return chips.length ? ` ${chips.join(' ')}` : '';
}

// compareWatchlistRows — typed comparator per column key.
function compareWatchlistRows(a, b, key) {
  const num = (v) => (v == null ? -Infinity : v);
  const str = (v) => (v == null ? '' : String(v).toLowerCase());
  switch (key) {
    case 'ticker':       return str(a.ticker).localeCompare(str(b.ticker));
    case 'companyName':  return str(a.companyName).localeCompare(str(b.companyName));
    case 'sector':       return str(a.sector).localeCompare(str(b.sector));
    case 'currentPrice': return num(a.currentPrice) - num(b.currentPrice);
    case 'target': {
      const av = a.targetEntryLow ?? a.targetEntryHigh ?? -Infinity;
      const bv = b.targetEntryLow ?? b.targetEntryHigh ?? -Infinity;
      return av - bv;
    }
    case 'distance': {
      // Distance = |currentPrice - midTarget| / midTarget. Smaller = closer.
      const distance = (e) => {
        if (e.currentPrice == null) return Infinity;
        const lo = e.targetEntryLow, hi = e.targetEntryHigh;
        if (lo == null && hi == null) return Infinity;
        const mid = (lo != null && hi != null) ? (lo + hi) / 2 : (lo ?? hi);
        return Math.abs(e.currentPrice - mid) / mid;
      };
      return distance(a) - distance(b);
    }
    case 'score': {
      // SC-14 — sort by the thesis-preferred score (matches the column).
      const s = (e) => (e.score ? e.score.totalScore : -1);
      return s(a) - s(b);
    }
    case 'addedAt':
    default:
      return new Date(a.addedAt || 0) - new Date(b.addedAt || 0);
  }
}

function parseFirstTag(jsonStr) {
  try {
    const obj = JSON.parse(jsonStr);
    for (const k of Object.keys(obj)) return obj[k];
  } catch (_) { /* ignore */ }
  return null;
}
function relativeAge(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  const days = Math.floor((Date.now() - t) / (1000 * 60 * 60 * 24));
  if (days === 0) return 'today';
  if (days === 1) return '1d ago';
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

async function onWatchlistAction(act, wid) {
  const entry = (state.watchlist || []).find((e) => e.id === wid);
  if (!entry) return;
  if (act === 'edit') return openWatchlistModal({ kind: entry.kind, mode: 'edit', entry });
  if (act === 'delete') {
    if (!confirm(`Remove ${entry.ticker} from watchlist?`)) return;
    try { await api(`/api/watchlist/${wid}`, { method: 'DELETE' }); state.watchlist = null; loadActiveTab(); }
    catch (e) { alert('delete failed: ' + e.message); }
    return;
  }
  if (act === 'score') return openScoreScreen(wid);
  if (act === 'promote') return openPromoteModal(entry);
}

// ---------- add / edit watchlist modal ---------------------------------

function openWatchlistModal({ kind, mode, entry, prefill }) {
  const isEdit = mode === 'edit';
  // Field-value source: edit mode → existing entry; add mode → prefill (if any).
  const t = (k) => {
    if (isEdit) return entry[k] ?? '';
    if (prefill) return prefill[k] ?? '';
    return '';
  };
  const safeTicker = isEdit ? escapeHTML(entry.ticker) : (prefill ? escapeHTML(prefill.ticker || '') : '');
  const html = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${isEdit ? 'Edit' : 'Add'} ${kind} watchlist entry</div>
            ${isEdit ? `<div class="desc tabular">${safeTicker}</div>` : ''}
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="wl-form" class="holding-form">
            ${isEdit ? '' : `
              <div class="form-row">
                <label for="wl-ticker">Ticker *</label>
                <input id="wl-ticker" name="ticker" type="text" required value="${escapeHTML(prefill && prefill.ticker ? String(prefill.ticker) : '')}" />
              </div>`}
            <div class="form-row">
              <label for="wl-company">Company name</label>
              <input id="wl-company" name="companyName" type="text" value="${escapeHTML(String(t('companyName')))}" />
            </div>
            <div class="form-row">
              <label for="wl-sector">Sector</label>
              <input id="wl-sector" name="sector" type="text" value="${escapeHTML(String(t('sector')))}" />
            </div>
            <div class="form-row">
              <label for="wl-price">Current price</label>
              <input id="wl-price" name="currentPrice" type="number" step="0.01" value="${escapeHTML(String(t('currentPrice')))}" />
            </div>
            <div class="form-row">
              <label for="wl-low">Target entry low</label>
              <input id="wl-low" name="targetEntryLow" type="number" step="0.01" value="${escapeHTML(String(t('targetEntryLow')))}" />
            </div>
            <div class="form-row">
              <label for="wl-high">Target entry high</label>
              <input id="wl-high" name="targetEntryHigh" type="number" step="0.01" value="${escapeHTML(String(t('targetEntryHigh')))}" />
            </div>
            <div class="form-row">
              <label for="wl-thesis">Thesis link</label>
              <input id="wl-thesis" name="thesisLink" type="text" value="${escapeHTML(String(t('thesisLink')))}" />
            </div>
            <div class="form-row">
              <label for="wl-note">Note</label>
              <textarea id="wl-note" name="note" rows="2">${escapeHTML(String(t('note')))}</textarea>
            </div>
            ${(isEdit && kind === 'stock') ? `
            <fieldset class="forecast-manual-section">
              <legend>Analyst targets</legend>
              <label class="forecast-manual-toggle">
                <input type="checkbox" id="wl-fc-manual" name="forecastManual" ${entry.forecastSource === 'manual' ? 'checked' : ''} />
                Override manually (daily auto-refresh will skip this row)
              </label>
              <div id="wl-fc-fields" class="forecast-manual-fields" ${entry.forecastSource === 'manual' ? '' : 'hidden'}>
                <div class="form-row">
                  <label for="wl-fc-low">Bear (low)</label>
                  <input id="wl-fc-low" name="forecastLow" type="number" step="0.01" value="${escapeHTML(String(t('forecastLow')))}" />
                </div>
                <div class="form-row">
                  <label for="wl-fc-mean">Base (mean)</label>
                  <input id="wl-fc-mean" name="forecastMean" type="number" step="0.01" value="${escapeHTML(String(t('forecastMean')))}" />
                </div>
                <div class="form-row">
                  <label for="wl-fc-high">Bull (high)</label>
                  <input id="wl-fc-high" name="forecastHigh" type="number" step="0.01" value="${escapeHTML(String(t('forecastHigh')))}" />
                </div>
                <div class="form-row">
                  <label for="wl-fc-median">Median <span class="dim">(optional)</span></label>
                  <input id="wl-fc-median" name="forecastMedian" type="number" step="0.01" value="${escapeHTML(String(t('forecastMedian')))}" />
                </div>
              </div>
            </fieldset>` : ''}
            <div class="error" id="wl-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="wl-cancel">Cancel</button>
          <button class="btn-primary" id="wl-save">${isEdit ? 'Save' : 'Add'}</button>
        </div>
      </div>
    </div>
  `;
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = html;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#wl-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  // Spec 9f D9 — surface a small chip when the modal was opened with a
  // pre-chosen sector. The hidden field carries it through to submit.
  if (!isEdit && prefill && prefill.sectorUniverseId != null) {
    const form = root.querySelector('#wl-form');
    const hidden = document.createElement('input');
    hidden.type = 'hidden';
    hidden.name = 'sectorUniverseId';
    hidden.value = String(prefill.sectorUniverseId);
    form.appendChild(hidden);
  }
  // SC-31 — manual-override toggle reveals/hides the Bear/Base/Bull inputs.
  const fcToggle = $('#wl-fc-manual');
  if (fcToggle) {
    fcToggle.addEventListener('change', () => {
      const fields = $('#wl-fc-fields');
      if (fields) fields.hidden = !fcToggle.checked;
    });
  }
  $('#wl-save').addEventListener('click', () => submitWatchlistForm({ kind, mode, entry }));
}

async function submitWatchlistForm({ kind, mode, entry }) {
  const form = $('#wl-form');
  const err = $('#wl-err');
  err.textContent = '';
  const num = (k) => { const v = form.querySelector(`[name=${k}]`).value.trim(); return v === '' ? null : parseFloat(v); };
  const str = (k) => { const v = form.querySelector(`[name=${k}]`).value.trim(); return v === '' ? null : v; };
  const body = {
    kind,
    companyName: str('companyName'),
    sector: str('sector'),
    currentPrice: num('currentPrice'),
    targetEntryLow: num('targetEntryLow'),
    targetEntryHigh: num('targetEntryHigh'),
    thesisLink: str('thesisLink'),
    note: str('note'),
  };
  // Spec 9f D9 — sector tag passed through from the rotation tab.
  const sectorField = form.querySelector('[name=sectorUniverseId]');
  if (sectorField && sectorField.value) {
    body.sectorUniverseId = parseInt(sectorField.value, 10);
  }
  if (body.targetEntryLow != null && body.targetEntryHigh != null && body.targetEntryLow > body.targetEntryHigh) {
    err.textContent = 'target low must be ≤ target high';
    return;
  }
  // SC-31 — manual analyst-target override (stock edit only). The checkbox
  // drives forecastManual: true sends hand-entered values that the daily job
  // skips; false reverts the row to auto (yahoo). Field absent when not stock.
  const fcToggle = form.querySelector('[name=forecastManual]');
  if (fcToggle) {
    body.forecastManual = fcToggle.checked;
    if (fcToggle.checked) {
      body.forecastLow = num('forecastLow');
      body.forecastMean = num('forecastMean');
      body.forecastHigh = num('forecastHigh');
      body.forecastMedian = num('forecastMedian');
      if (body.forecastLow != null && body.forecastHigh != null && body.forecastLow > body.forecastHigh) {
        err.textContent = 'Bear (low) must be ≤ Bull (high)';
        return;
      }
    }
  }
  let url = '/api/watchlist';
  let method = 'POST';
  if (mode === 'edit') {
    url = `/api/watchlist/${entry.id}`;
    method = 'PUT';
  } else {
    body.ticker = form.querySelector('[name=ticker]').value.trim().toUpperCase();
    if (!body.ticker) { err.textContent = 'ticker is required'; return; }
  }
  try {
    await api(url, { method, body: JSON.stringify(body) });
    closeImportModal();
    state.watchlist = null;
    loadActiveTab();
  } catch (e) {
    err.textContent = e.message;
  }
}

// ---------- 8-question scoring screen ----------------------------------
//
// openScoreScreen accepts either:
//   - a number (legacy) → treated as a watchlist id; entry pulled from
//     state.watchlist
//   - { targetKind: 'holding', kind: 'stock'|'crypto', id, ticker, name } →
//     used for in-place rescoring of held positions (backlog polish 2026-05-17)
async function openScoreScreen(arg) {
  let targetKind, targetId, entry;
  if (typeof arg === 'object' && arg && arg.targetKind === 'holding') {
    targetKind = 'holding';
    targetId = arg.id;
    entry = {
      id: arg.id,
      kind: arg.kind, // 'stock' | 'crypto'
      ticker: arg.ticker,
      companyName: arg.name,
    };
  } else {
    // Legacy path: numeric watchlist id.
    const wid = typeof arg === 'object' ? arg.id : arg;
    entry = (state.watchlist || []).find((e) => e.id === wid);
    if (!entry) return;
    targetKind = 'watchlist';
    targetId = entry.id;
  }
  // Load the framework definition + any existing latest score in parallel.
  const fwID = entry.kind === 'stock' ? 'jordi' : 'cowen';
  let fw, prior, contradictions;
  try {
    [fw, prior, contradictions] = await Promise.all([
      api(`/api/frameworks/${fwID}`),
      api(`/api/scores?targetKind=${targetKind}&targetId=${targetId}`),
      // Spec 11 D7 — factor-invalidation flag from notes.
      api(`/api/notes/contradictions?targetKind=${targetKind}&targetId=${targetId}`).catch(() => ({ contradictions: [] })),
    ]);
  } catch (e) {
    alert('couldn\'t load framework: ' + e.message);
    return;
  }
  const priorScores = (prior.score && prior.score.scoresJson) ? JSON.parse(prior.score.scoresJson) : {};
  const priorTags = (prior.score && prior.score.tagsJson) ? JSON.parse(prior.score.tagsJson) : {};
  const strongSet = new Set(fw.scoring.strong_signals || []);
  const tagKeys = Object.keys(fw.tags || {});
  // Map factorId → latest contradicting note (only for this framework).
  const contraByFactor = {};
  for (const n of ((contradictions && contradictions.contradictions) || [])) {
    if (n.frameworkId === fw.id && n.factorId) contraByFactor[n.factorId] = n;
  }

  const questionsHtml = fw.questions.map((q) => {
    const cur = priorScores[q.id] ? priorScores[q.id].score : null;
    const note = priorScores[q.id] ? priorScores[q.id].note : '';
    const radios = [0, 1, 2].map((v) => `
      <label class="score-radio">
        <input type="radio" name="q-${q.id}" value="${v}" ${cur === v ? 'checked' : ''} />
        <span>${v}${v === 0 ? ' — no' : v === 1 ? ' — partial' : ' — yes'}</span>
      </label>
    `).join('');
    // Spec 11 D7 — contradicting-note banner.
    const contra = contraByFactor[q.id];
    const contraBlock = contra ? `
      <div class="score-q-contra">
        ⚠ <strong>Recent thesis note contradicts:</strong>
        <span>"${escapeHTML((contra.observationText || '').slice(0, 240))}"</span>
        <span class="dim">(${escapeHTML(contra.observationAt)})</span>
      </div>
    ` : '';
    return `
      <div class="score-q ${strongSet.has(q.id) ? 'strong' : ''} ${contra ? 'contradicted' : ''}" data-qid="${q.id}">
        <div class="score-q-head">
          <span class="score-q-label">${escapeHTML(q.label)}${strongSet.has(q.id) ? ' <span class="strong-pill">strong</span>' : ''}</span>
          <span class="score-q-prompt">${escapeHTML(q.prompt)}</span>
        </div>
        ${q.guidance ? `<div class="score-q-guidance">${escapeHTML(q.guidance)}</div>` : ''}
        ${contraBlock}
        <div class="score-q-radios">${radios}</div>
        <input class="score-q-note" name="qnote-${q.id}" type="text" placeholder="optional 1-line justification" value="${escapeHTML(note || '')}" />
      </div>
    `;
  }).join('');

  const tagSelectorsHtml = tagKeys.map((k) => {
    const opts = (fw.tags[k] || []).map((v) =>
      `<option value="${escapeHTML(v)}" ${priorTags[k] === v ? 'selected' : ''}>${escapeHTML(v)}</option>`
    ).join('');
    return `
      <div class="form-row">
        <label for="tag-${k}">${escapeHTML(humanizeKey(k))}</label>
        <select id="tag-${k}" name="tag-${k}">
          <option value="">—</option>${opts}
        </select>
      </div>
    `;
  }).join('');

  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal score-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${escapeHTML(fw.name)}</div>
            <div class="desc tabular">${escapeHTML(entry.ticker)} · ${escapeHTML(entry.companyName || entry.kind)}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="score-summary" id="score-summary">0/${fw.questions.length * 2}</div>
          <form id="score-form">
            ${questionsHtml}
            <div class="score-tags">${tagSelectorsHtml}</div>
            <div class="form-row">
              <label for="score-reviewer-note">Reviewer note</label>
              <textarea id="score-reviewer-note" name="reviewerNote" rows="2"></textarea>
            </div>
            <div class="error" id="score-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="score-cancel">Cancel</button>
          <button class="btn-primary" id="score-save">Save score</button>
        </div>
      </div>
    </div>
  `;
  closeImportModal();
  document.body.appendChild(root);

  const summaryEl = $('#score-summary');
  const max = fw.questions.length * 2;
  const threshold = fw.scoring.pass_threshold || FRAMEWORK_THRESHOLD;
  const updateSummary = () => {
    let total = 0;
    for (const q of fw.questions) {
      const checked = document.querySelector(`input[name="q-${q.id}"]:checked`);
      if (checked) total += parseInt(checked.value, 10);
    }
    const passes = total >= threshold;
    summaryEl.textContent = `${total}/${max} ${passes ? '✓ pass' : ''}`;
    summaryEl.className = `score-summary ${passes ? 'pass' : total > 0 ? 'fail' : ''}`;
  };
  document.querySelectorAll('input[type=radio]').forEach((r) => r.addEventListener('change', updateSummary));
  updateSummary();

  $('#modal-close').addEventListener('click', closeImportModal);
  $('#score-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#score-save').addEventListener('click', () => submitScore(fw, entry, prior.score, targetKind));
}

function humanizeKey(k) {
  return k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

async function submitScore(fw, entry, priorScore, targetKind) {
  const err = $('#score-err');
  err.textContent = '';
  const scores = {};
  for (const q of fw.questions) {
    const checked = document.querySelector(`input[name="q-${q.id}"]:checked`);
    if (!checked) {
      err.textContent = `Missing answer for "${q.label}"`;
      return;
    }
    const note = document.querySelector(`input[name="qnote-${q.id}"]`).value.trim();
    scores[q.id] = { score: parseInt(checked.value, 10), note: note || undefined };
  }
  const tags = {};
  for (const k of Object.keys(fw.tags || {})) {
    const v = document.querySelector(`[name="tag-${k}"]`).value;
    if (v) tags[k] = v;
  }
  const reviewerNote = document.querySelector('[name="reviewerNote"]').value.trim();

  try {
    await api('/api/scores', {
      method: 'POST',
      body: JSON.stringify({
        targetKind: targetKind || 'watchlist',
        targetId: entry.id,
        frameworkId: fw.id,
        scores,
        tags: Object.keys(tags).length ? tags : undefined,
        reviewerNote: reviewerNote || undefined,
      }),
    });
    closeImportModal();
    // Invalidate caches so the score badge reflects the new value.
    state.watchlist = null;
    state.stocks = null;
    state.crypto = null;
    state.summary = null;
    loadActiveTab();
  } catch (e) {
    err.textContent = e.message;
  }
}

// ---------- promote-to-holdings modal -----------------------------------

function openPromoteModal(entry) {
  const isStock = entry.kind === 'stock';
  const fields = isStock ? `
    <div class="form-row"><label>Invested $ *</label><input name="investedUsd" type="number" step="0.01" required /></div>
    <div class="form-row"><label>Avg open price</label><input name="avgOpenPrice" type="number" step="0.01" /></div>
    <div class="form-row"><label>Stop loss</label><input name="stopLoss" type="number" step="0.01" /></div>
    <div class="form-row"><label>Take profit</label><input name="takeProfit" type="number" step="0.01" /></div>
    <div class="form-row"><label>Category</label><input name="category" type="text" /></div>
  ` : `
    <div class="form-row"><label>Quantity held *</label><input name="quantityHeld" type="number" step="any" required /></div>
    <div class="form-row"><label>Quantity staked</label><input name="quantityStaked" type="number" step="any" /></div>
    <div class="form-row"><label>Avg buy €</label><input name="avgBuyEur" type="number" step="0.0001" /></div>
    <div class="form-row"><label>Cost basis €</label><input name="costBasisEur" type="number" step="0.01" /></div>
    <div class="form-row"><label>Classification</label>
      <select name="classification"><option value="alt">alt</option><option value="core">core</option></select>
    </div>
    <div class="form-row"><label>Volatility tier</label>
      <select name="volTier">
        <option value="low">low</option><option value="medium" selected>medium</option>
        <option value="high">high</option><option value="extreme">extreme</option>
      </select>
    </div>
  `;
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Promote to ${isStock ? 'holding' : 'crypto'}</div>
            <div class="desc tabular">${escapeHTML(entry.ticker)} · ${escapeHTML(entry.companyName || entry.kind)}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="promote-form" class="holding-form">${fields}
            <div class="form-row"><label>Reason (audit)</label><input name="reason" type="text" /></div>
            <div class="error" id="promote-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="promote-cancel">Cancel</button>
          <button class="btn-primary" id="promote-save">Confirm promote</button>
        </div>
      </div>
    </div>
  `;
  closeImportModal();
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#promote-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#promote-save').addEventListener('click', () => submitPromote(entry, isStock));
}

async function submitPromote(entry, isStock) {
  const form = $('#promote-form');
  const err = $('#promote-err');
  err.textContent = '';
  const num = (k) => { const el = form.querySelector(`[name=${k}]`); if (!el) return undefined; const v = el.value.trim(); return v === '' ? null : parseFloat(v); };
  const str = (k) => { const el = form.querySelector(`[name=${k}]`); if (!el) return undefined; const v = el.value.trim(); return v === '' ? null : v; };
  const body = isStock
    ? {
        investedUsd: num('investedUsd') || 0,
        avgOpenPrice: num('avgOpenPrice'),
        stopLoss: num('stopLoss'),
        takeProfit: num('takeProfit'),
        category: str('category'),
        reason: str('reason'),
      }
    : {
        quantityHeld: num('quantityHeld') || 0,
        quantityStaked: num('quantityStaked') || 0,
        avgBuyEur: num('avgBuyEur'),
        costBasisEur: num('costBasisEur'),
        classification: str('classification') || 'alt',
        volTier: str('volTier') || 'medium',
        reason: str('reason'),
      };
  if (isStock && !body.investedUsd) { err.textContent = 'invested $ required'; return; }
  if (!isStock && !body.quantityHeld) { err.textContent = 'quantity held required'; return; }
  try {
    await api(`/api/watchlist/${entry.id}/promote`, { method: 'POST', body: JSON.stringify(body) });
    closeImportModal();
    state.watchlist = null;
    if (isStock) state.stocks = null; else state.crypto = null;
    loadActiveTab();
  } catch (e) {
    err.textContent = e.message;
  }
}

// ============================================================================
// Spec 10 — Per-holding detail page
// ============================================================================
//
// Sections (top to bottom):
//   1. Header — name, ticker, sector, exchange, current price, P&L summary
//   2. Position & risk — stage, setup, ATR, vol tier, R captured, R at risk
//   3. Framework scores — Jordi/Cowen/Percoco latest + click-through to history
//   4. Transactions table — buys/sells/fees + Add Transaction button
//   5. Tax lots — FIFO breakdown
//   6. Dividends — table + Add Dividend button (stocks only)
//   7. Thesis — link + (Spec 11) notes
//   8. Audit trail — recent audit entries for this holding

// FT-149 PR B — a chip ("J 3d · C 12d") on Watchlist and AI Nexus rows; a click opens a drawer with the same panel.
// Context only (D6). Both the chips and the drawer stay hidden until the server enables them (video_links_chips).
let commentaryChips = {};
async function loadCommentaryChips(set) {
  commentaryChips = {};
  if (state.demo) return;
  try {
    const r = await api(`/api/commentary/summary?set=${encodeURIComponent(set)}`);
    if (r && r.enabled) commentaryChips = r.tickers || {};
  } catch (_) { /* chips are optional */ }
}

function commentaryChipHTML(ticker, entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.jordi) parts.push(`J ${entry.jordi.daysAgo}d`);
  if (entry.cowen) parts.push(`C ${entry.cowen.daysAgo}d`);
  if (!parts.length) return '';
  const t = escapeHTML(ticker);
  return `<button type="button" class="cm-chip" data-cm-ticker="${t}" title="What Jordi &amp; Cowen said about ${t} (context only)">💬 ${parts.join(' · ')}</button>`;
}

function commentaryChip(ticker) {
  return commentaryChipHTML(ticker, commentaryChips[String(ticker || '').toUpperCase()]);
}

let commentaryChipsBound = false;
function bindCommentaryChips() {
  if (commentaryChipsBound) return;
  commentaryChipsBound = true;
  document.addEventListener('click', (ev) => {
    const b = ev.target && ev.target.closest ? ev.target.closest('.cm-chip') : null;
    if (!b) return;
    ev.preventDefault();
    openCommentaryDrawer(b.dataset.cmTicker);
  });
}

async function openCommentaryDrawer(ticker) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal cm-drawer" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div><div class="title">What Jordi &amp; Cowen said · ${escapeHTML(ticker)}</div></div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body" id="cm-drawer-body"><p class="dim">loading…</p></div>
      </div>
    </div>`;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  const body = $('#cm-drawer-body');
  const load = async (days, limit) => {
    try {
      const res = await api(`/api/commentary?ticker=${encodeURIComponent(ticker)}&days=${days}&limit=${limit}`);
      body.innerHTML = renderCommentarySection(res) || '<p class="dim">Commentary is not enabled.</p>';
      const more = $('#dh-commentary-more');
      if (more) more.addEventListener('click', () => { more.disabled = true; load(730, 50); });
    } catch (e) {
      body.innerHTML = `<p class="loss">failed: ${escapeHTML(e.message)}</p>`;
    }
  };
  await load(90, 10);
}

// FT-146 PR B — "What Jordi & Cowen said". Context only (D6): reading material, never a score or a signal.
function renderCommentarySection(res) {
  if (!res || !res.enabled) return '';
  const c = res.commentary;
  const srcName = (s) => (s === 'jordi' ? 'Jordi' : 'Cowen');
  const head = '<h3 class="rh-side">What Jordi &amp; Cowen said <span class="dim" style="font-size:0.78rem; font-weight:normal">· context only, not a score or advice</span></h3>';
  if (!c) return `<section class="detail-section" id="dh-commentary">${head}<p class="dim">No commentary linked to this holding.</p></section>`;
  const last = ['jordi', 'cowen'].map((s) => {
    const l = c.last && c.last[s];
    return l ? `${srcName(s)} ${l.daysAgo}d ago${l.stance ? ` (${escapeHTML(l.stance)})` : ''}` : `${srcName(s)}: never`;
  }).join(' · ');
  const rows = (c.rows || []).map((r) => {
    const loose = r.citedLoosely ? ' <span class="amber-text" title="The name or value is in this video but not at the cited second">cited loosely</span>' : '';
    const dir = r.direction === 'contradicts' ? ` <span class="loss" title="${escapeHTML(r.directionView || '')}">⚠ against his net view</span>` : '';
    const note = r.snippetKind === 'note' ? ' <span class="dim">(digest note)</span>' : '';
    // FT-148: the snippet is always about the ticker; when none could be shown the row says so and shows no text.
    const text = r.snippetKind === 'none' || !r.snippet
      ? '<span class="dim">mentioned in this video</span>'
      : `${r.snippetKind === 'passage' ? '“…' : ''}${escapeHTML(r.snippet)}${r.snippetKind === 'passage' ? '…”' : ''}`;
    // FT-148: a YouTube row links to the video (at the second only when there is a real one), a 22v row to the 22v
    // page, and a row with no usable link shows none.
    const watch = !r.link ? '' : `<a href="${escapeHTML(r.link)}" target="_blank" rel="noopener noreferrer" title="${escapeHTML(r.title)}">${r.linkKind === '22v' ? 'open on 22v' : '▶ watch'}</a>`;
    return `<tr>
      <td class="dim">${escapeHTML(r.date)}</td>
      <td>${escapeHTML(srcName(r.source))}</td>
      <td>${escapeHTML(r.stance || '')}</td>
      <td>${text}${note}${loose}${dir}</td>
      <td>${watch}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="5" class="dim" style="text-align:center">Nothing in the last ${c.days} days.</td></tr>`;
  const more = c.total > c.shown ? `<button class="btn-ghost" id="dh-commentary-more">Show all ${c.total} (last 2 years)</button>` : '';
  const hidden = c.hidden > 0 ? `<span class="dim" style="font-size:0.78rem">${c.hidden} item${c.hidden === 1 ? '' : 's'} hidden by the grounding gate.</span>` : '';
  return `<section class="detail-section" id="dh-commentary">${head}
    <p class="dim" style="font-size:0.82rem; margin:0 0 0.5rem">Last mentioned: ${last}</p>
    <div class="tablewrap"><table class="holdings"><thead><tr><th>Date</th><th>Who</th><th>Stance</th><th>What was said</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
    <div style="margin-top:0.4rem">${more} ${hidden}</div>
  </section>`;
}

function bindCommentaryMore(kind, id) {
  const btn = $('#dh-commentary-more');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const res = await api(`/api/holdings/${kind}/${id}/commentary?days=730&limit=50`);
      const host = $('#dh-commentary');
      if (host) host.outerHTML = renderCommentarySection(res);
    } catch (_) { btn.disabled = false; }
  });
}

async function renderHoldingDetail({ kind, id }) {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading detail…</div>';

  let holding, txns, taxlots, audit, divs, notes, thesisData, allHoldings = [];
  try {
    const path = kind === 'stock' ? 'stocks' : 'crypto';
    const [hRes, txnRes, lotRes, auditRes, divRes, notesRes, thRes] = await Promise.all([
      api(`/api/holdings/${path}`),
      api(`/api/transactions?holdingKind=${kind}&holdingId=${id}`),
      api(`/api/holdings/${path}/${id}/taxlots`),
      api(`/api/audit?limit=50`),
      kind === 'stock' ? api(`/api/dividends?holdingId=${id}`) : Promise.resolve({ dividends: [] }),
      // Spec 11 D4 — thesis notes for this holding.
      api(`/api/notes?targetKind=holding&targetId=${id}`),
      // Spec 14 — in-app thesis (returns {thesis: null} when none yet).
      api(`/api/holdings/${kind}/${id}/thesis`).catch(() => ({ thesis: null })),
    ]);
    allHoldings = hRes.holdings || [];
    holding = allHoldings.find((h) => h.id === id);
    txns = txnRes.transactions || [];
    taxlots = lotRes.position || { taxLots: [] };
    audit = (auditRes.audit || []).filter((a) => a.holdingKind === kind && a.holdingId === id).slice(0, 20);
    divs = divRes.dividends || [];
    notes = notesRes.notes || [];
    thesisData = thRes;
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">detail failed: ${escapeHTML(err.message)}</div></div>`;
    return;
  }
  if (!holding) {
    content.innerHTML = `<div class="empty">Holding not found.</div>`;
    return;
  }

  // FT-146 — what Jordi and Cowen said about this holding (context only; off until the link audit passes).
  let commentary = { enabled: false };
  try { commentary = await api(`/api/holdings/${kind}/${id}/commentary`); } catch (_) { /* panel is optional */ }
  const tickerOrSym = holding.ticker || holding.symbol || '—';
  const currentPrice = kind === 'stock' ? holding.currentPrice : holding.currentPriceUsd;
  const positionUSD = taxlots.taxLots.reduce((s, l) => s + (l.quantityOpen * (currentPrice || 0)), 0);
  const unrealized = taxlots.taxLots.reduce((s, l) => s + (l.unrealizedPnlUsd || 0), 0);
  const totalDivs = divs.reduce((s, d) => s + (d.totalReceivedUsd || 0), 0);

  const header = `
    <div class="detail-header">
      <div class="detail-back"><button class="btn-ghost" id="dh-back">← Back to ${escapeHTML(kind === 'stock' ? 'Stocks' : 'Crypto')}</button></div>
      <h2 class="detail-name">${escapeHTML(tickerOrSym)} <span class="dim">${escapeHTML(holding.name)}</span></h2>
      <div class="detail-meta">
        ${holding.sector ? `<span>Sector: ${escapeHTML(holding.sector)}</span>` : ''}
        ${holding.market ? `<span>· Market: ${escapeHTML(holding.market.name || '')}</span>` : ''}
        <span>· Stage: <strong>${escapeHTML(holding.stage || 'pre_tp1')}</strong></span>
      </div>
      <div class="detail-kpi-row">
        <div class="detail-kpi">
          <div class="dim">Current price</div>
          <div class="num strong">$${currentPrice != null ? fmtNum2.format(currentPrice) : '—'}</div>
        </div>
        <div class="detail-kpi">
          <div class="dim">Position</div>
          <div class="num strong">${fmtNum6.format(taxlots.quantity || 0)} ${kind === 'stock' ? 'sh' : 'units'}</div>
          <div class="dim">Avg cost $${fmtNum2.format(taxlots.costBasisAvgUsd || 0)}</div>
        </div>
        <div class="detail-kpi">
          <div class="dim">Value</div>
          <div class="num strong">$${fmtNum0.format(positionUSD)}</div>
        </div>
        <div class="detail-kpi">
          <div class="dim">Unrealized P&L</div>
          <div class="num strong ${unrealized > 0 ? 'gain' : unrealized < 0 ? 'loss' : ''}">${unrealized >= 0 ? '+' : '-'}$${fmtNum0.format(Math.abs(unrealized))}</div>
        </div>
        <div class="detail-kpi">
          <div class="dim">Realized P&L</div>
          <div class="num strong ${holding.realizedPnlUsd > 0 ? 'gain' : holding.realizedPnlUsd < 0 ? 'loss' : ''}">${holding.realizedPnlUsd >= 0 ? '+' : '-'}$${fmtNum0.format(Math.abs(holding.realizedPnlUsd || 0))}</div>
        </div>
        ${kind === 'stock' ? `
        <div class="detail-kpi">
          <div class="dim">Dividends received</div>
          <div class="num strong">$${fmtNum0.format(totalDivs)}</div>
        </div>` : ''}
      </div>
    </div>
  `;

  // Position & risk section.
  const r1 = holding.resistance1, r2 = holding.resistance2, s1 = holding.support1;
  const positionRisk = `
    <section class="detail-section">
      <h3 class="rh-side">Position & risk</h3>
      <div class="detail-grid">
        <div><span class="dim">Setup type:</span> ${escapeHTML(holding.setupType || '—')}</div>
        <div><span class="dim">Vol tier:</span> ${escapeHTML(holding.volTierAuto || holding.volTier || '—')}</div>
        <div><span class="dim">ATR (14w):</span> ${holding.atrWeekly ? '$' + fmtNum2.format(holding.atrWeekly) : '—'}</div>
        <div><span class="dim">Support 1:</span> ${s1 ? '$' + fmtNum2.format(s1) : '—'}</div>
        <div><span class="dim">Resistance 1:</span> ${r1 ? '$' + fmtNum2.format(r1) : '—'}</div>
        <div><span class="dim">Resistance 2:</span> ${r2 ? '$' + fmtNum2.format(r2) : '—'}</div>
        <div><span class="dim">Stop loss:</span> ${holding.stopLoss ? '$' + fmtNum2.format(holding.stopLoss) : '—'}</div>
        <div><span class="dim">Take profit:</span> ${holding.takeProfit ? '$' + fmtNum2.format(holding.takeProfit) : '—'}</div>
        <div><span class="dim">TP1 hit:</span> ${holding.tp1HitAt ? escapeHTML(new Date(holding.tp1HitAt).toLocaleDateString()) : '—'}</div>
        <div><span class="dim">TP2 hit:</span> ${holding.tp2HitAt ? escapeHTML(new Date(holding.tp2HitAt).toLocaleDateString()) : '—'}</div>
      </div>
    </section>
  `;

  // Framework scores (latest).
  const scoreSection = `
    <section class="detail-section">
      <h3 class="rh-side">Framework scores</h3>
      <div class="detail-score-row">
        ${scoreCell(holding.score)} <span class="dim" style="font-size:0.85rem; margin-left:0.5rem">Latest score (click on Watchlist tab to re-score; see Spec 4)</span>
      </div>
    </section>
  `;

  // Transactions.
  const txnRows = txns.map((t) => `
    <tr>
      <td class="dim">${escapeHTML(new Date(t.executedAt).toLocaleDateString())}</td>
      <td>${escapeHTML(t.txnType)}</td>
      <td class="num">${fmtNum6.format(t.quantity)}</td>
      <td class="num">$${fmtNum2.format(t.priceUsd)}</td>
      <td class="num">$${fmtNum2.format(t.feesUsd)}</td>
      <td class="num">$${fmtNum2.format(t.totalUsd)}</td>
      <td class="dim">${escapeHTML(t.venue || '')}</td>
      <td>
        <button class="row-mini danger" data-supersede="${t.id}" title="Supersede (don't UPDATE — append correction)">×</button>
      </td>
    </tr>
  `).join('') || `<tr><td colspan="8" class="dim" style="text-align:center; padding:0.6rem">No transactions yet.</td></tr>`;

  const txnSection = `
    <section class="detail-section">
      <h3 class="rh-side" style="display:flex; justify-content:space-between; align-items:center">
        <span>Transactions <span class="dim" style="font-size:0.78rem; font-weight:normal">(append-only)</span></span>
        <button class="btn-ghost" id="dh-add-txn">+ Add transaction</button>
      </h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Date</th><th>Type</th><th class="num">Qty</th><th class="num">Price</th>
        <th class="num">Fees</th><th class="num">Total</th><th>Venue</th><th></th>
      </tr></thead><tbody>${txnRows}</tbody></table></div>
    </section>
  `;

  // Tax lots (FIFO).
  const lotRows = taxlots.taxLots.map((l) => `
    <tr>
      <td class="dim">${escapeHTML(new Date(l.openedAt).toLocaleDateString())}</td>
      <td class="num">${fmtNum6.format(l.quantityOpen)}</td>
      <td class="num">${fmtNum6.format(l.quantityOrig)}</td>
      <td class="num">$${fmtNum2.format(l.pricePerUnit)}</td>
      <td class="num">${l.holdingDays}d</td>
      <td class="num ${l.unrealizedPnlUsd > 0 ? 'gain' : l.unrealizedPnlUsd < 0 ? 'loss' : ''}">${l.unrealizedPnlUsd >= 0 ? '+' : '-'}$${fmtNum2.format(Math.abs(l.unrealizedPnlUsd))}</td>
    </tr>
  `).join('') || `<tr><td colspan="6" class="dim" style="text-align:center">No open lots.</td></tr>`;

  const lotsSection = `
    <section class="detail-section">
      <h3 class="rh-side">Tax lots <span class="dim" style="font-size:0.78rem; font-weight:normal">(FIFO)</span></h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>Opened</th><th class="num">Qty open</th><th class="num">Qty orig</th>
        <th class="num">Price</th><th class="num">Held</th><th class="num">Unrealized</th>
      </tr></thead><tbody>${lotRows}</tbody></table></div>
    </section>
  `;

  // Dividends (stocks only).
  let divSection = '';
  if (kind === 'stock') {
    const divRows = divs.map((d) => `
      <tr>
        <td class="dim">${escapeHTML(d.exDate)}</td>
        <td class="num">$${fmtNum4.format(d.amountPerShareUsd)}</td>
        <td class="num">${fmtNum2.format(d.sharesHeld)}</td>
        <td class="num">$${fmtNum2.format(d.totalReceivedUsd)}</td>
        <td class="dim">${escapeHTML(d.note || '')}</td>
      </tr>
    `).join('') || `<tr><td colspan="5" class="dim" style="text-align:center">No dividends recorded.</td></tr>`;
    divSection = `
      <section class="detail-section">
        <h3 class="rh-side" style="display:flex; justify-content:space-between; align-items:center">
          <span>Dividends</span>
          <button class="btn-ghost" id="dh-add-div">+ Record dividend</button>
        </h3>
        <div class="tablewrap"><table class="holdings"><thead><tr>
          <th>Ex-date</th><th class="num">Per share</th><th class="num">Shares</th>
          <th class="num">Total received</th><th>Note</th>
        </tr></thead><tbody>${divRows}</tbody></table></div>
      </section>
    `;
  }

  // Thesis section — Spec 14 in-app body + Spec 11 D4 notes + Spec 10 external link.
  const thesisLink = holding.thesisLink || '';
  const notesHTML = renderNotesList(notes);
  const thesis = thesisData?.thesis || null;
  const thesisHTML = thesisData?.html || '';

  // Sub-block: in-app long-form thesis. "Start one" CTA when absent.
  let thesisBodyBlock;
  if (thesis) {
    const statusTone = thesis.status === 'locked' ? 'gain' : thesis.status === 'needs-review' ? 'amber-text' : 'dim';
    thesisBodyBlock = `
      <div class="thesis-body-block">
        <div class="thesis-body-head">
          <span><strong>📄 In-app thesis</strong> · v${escapeHTML(thesis.currentVersion)} · <span class="${statusTone}">${escapeHTML(thesis.status)}</span></span>
          <span class="thesis-body-actions">
            <button class="btn-ghost" id="dh-thesis-edit">✎ Edit</button>
            <button class="btn-ghost" id="dh-thesis-versions">History</button>
          </span>
        </div>
        <div class="thesis-body-rendered">${thesisHTML}</div>
      </div>
    `;
  } else {
    thesisBodyBlock = `
      <div class="thesis-body-block thesis-body-empty">
        <p class="dim"><strong>📄 No in-app thesis yet.</strong> Start one to write the long-form argument for this holding.</p>
        <button class="btn-ghost" id="dh-thesis-edit">+ Start thesis</button>
      </div>
    `;
  }

  const thesisSection = `
    <section class="detail-section">
      <h3 class="rh-side" style="display:flex; justify-content:space-between; align-items:center">
        <span>Thesis <span class="dim" style="font-size:0.78rem; font-weight:normal">(${notes.length} note${notes.length === 1 ? '' : 's'})</span></span>
        <button class="btn-ghost" id="dh-add-note">+ Add note</button>
      </h3>
      ${thesisBodyBlock}
      <div class="form-row" style="margin: 0.8rem 0 0.6rem 0">
        <label for="dh-thesis-link">External thesis link <span class="dim" style="font-size:0.75rem">(GitHub — cross_sector_research)</span></label>
        <input id="dh-thesis-link" type="text" value="${escapeHTML(thesisLink)}" placeholder="https://github.com/finbarrcurran/cross_sector_research/blob/main/theses/&lt;adapter&gt;/&lt;TICKER&gt;_v1_locked.md" />
        <button class="btn-ghost" id="dh-thesis-save" style="margin-left:0.5rem">Save</button>
        ${thesisLink ? `<a class="btn-ghost" href="${escapeHTML(thesisLink)}" target="_blank" rel="noopener noreferrer" style="margin-left:0.4rem">Open ↗</a>` : ''}
      </div>
      ${notesHTML}
    </section>
  `;

  // Audit trail (last 20 for this holding).
  const auditRows = audit.map((a) => {
    let changes = '';
    try {
      const c = JSON.parse(a.changes || '{}');
      if (a.action === 'update') {
        changes = Object.keys(c).slice(0, 3).join(', ');
      } else if (a.action === 'create') changes = 'opened';
      else changes = a.action;
    } catch (_) { changes = a.action; }
    return `
      <tr>
        <td class="dim">${escapeHTML(new Date(a.ts).toLocaleString())}</td>
        <td>${escapeHTML(a.action)}</td>
        <td class="dim">${escapeHTML(changes)}</td>
        <td class="dim">${escapeHTML(a.reason || '')}</td>
      </tr>
    `;
  }).join('') || `<tr><td colspan="4" class="dim" style="text-align:center">No audit entries.</td></tr>`;

  const auditSection = `
    <section class="detail-section">
      <h3 class="rh-side">Audit trail <span class="dim" style="font-size:0.78rem; font-weight:normal">(last 20)</span></h3>
      <div class="tablewrap"><table class="holdings"><thead><tr>
        <th>When</th><th>Action</th><th>Changed</th><th>Reason</th>
      </tr></thead><tbody>${auditRows}</tbody></table></div>
    </section>
  `;

  // SC-19 — "Other holdings in this sector" panel (stock detail only).
  // Crypto detail pages are unchanged (their cascade graph is correct).
  // Peers are same-`sector_universe_id` stock holdings (excl. self), each
  // showing its score+band from the SC-10 overlay already on the holdings
  // list — self-maintaining, no extra fetch. Unsectored holding → empty,
  // never guesses (SC-16 enrich-and-flag gap). Capped at 8.
  let sectorPeersSection = '';
  if (kind === 'stock') {
    const sid = holding.sectorUniverseId;
    const sectorTagMap = await getSectorTagMap();
    const sectorMeta = sid != null ? sectorTagMap.get(sid) : null;
    const sectorName = sectorMeta ? sectorMeta.name : null;
    const sectorSub = sectorName
      ? `<span class="dim" style="font-size:0.78rem; font-weight:normal">${escapeHTML(sectorName)}</span>`
      : '';
    if (sid == null) {
      sectorPeersSection = `
        <section class="detail-section">
          <h3 class="rh-side">Other holdings in this sector</h3>
          <p class="dim">This holding isn’t tagged to a sector yet — no peers to show. Tag it via the sector taxonomy to populate this panel.</p>
        </section>
      `;
    } else {
      const peers = allHoldings
        .filter((h) => h.id !== id && h.sectorUniverseId === sid)
        .sort((a, b) => {
          const sa = a.score ? a.score.totalScore : -1;
          const sb = b.score ? b.score.totalScore : -1;
          if (sb !== sa) return sb - sa;
          return (a.ticker || '').localeCompare(b.ticker || '');
        })
        .slice(0, 8);
      const peerRows = peers.map((p) => `
        <tr class="sp-row" data-peer-id="${p.id}" tabindex="0" role="button">
          <td><strong>${escapeHTML(p.ticker || '—')}</strong></td>
          <td class="dim">${escapeHTML(p.name || '')}</td>
          <td>${scoreCell(p.score, false, 'stock', p.id)}</td>
        </tr>
      `).join('') || `<tr><td colspan="3" class="dim" style="text-align:center">No other holdings in this sector.</td></tr>`;
      sectorPeersSection = `
        <section class="detail-section">
          <h3 class="rh-side">Other holdings in this sector ${sectorSub}</h3>
          <div class="tablewrap"><table class="holdings"><thead><tr>
            <th>Ticker</th><th>Name</th><th>Score</th>
          </tr></thead><tbody>${peerRows}</tbody></table></div>
        </section>
      `;
    }
  }

  content.innerHTML = header + positionRisk + scoreSection + txnSection + lotsSection + divSection + thesisSection + renderCommentarySection(commentary) + sectorPeersSection
    + (kind === 'stock' && holding.ticker ? '<section class="detail-section"><h3 class="rh-side">Company figures</h3><div id="dh-facts"></div></section>' : '') + auditSection;
  bindCommentaryMore(kind, id);
  if ($('#dh-facts')) renderStockFacts($('#dh-facts'), holding.ticker.toUpperCase());

  // Wire interactions.
  $('#dh-back').addEventListener('click', () => {
    state.holdingDetail = null;
    loadActiveTab();
  });
  // SC-19 — sector peers: click/keyboard to navigate to a peer's detail.
  document.querySelectorAll('.sp-row[data-peer-id]').forEach((row) => {
    const go = () => openHoldingDetail('stock', parseInt(row.dataset.peerId, 10));
    row.addEventListener('click', go);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
    });
  });
  $('#dh-add-txn').addEventListener('click', () => openAddTxnModal({ kind, id, ticker: tickerOrSym, currentPrice }));
  // Spec 14 — in-app thesis editor.
  document.querySelector('#dh-thesis-edit')?.addEventListener('click', () => {
    openThesisEditor({ kind, id, ticker: tickerOrSym, name: holding.name, thesis: thesisData?.thesis || null });
  });
  document.querySelector('#dh-thesis-versions')?.addEventListener('click', () => {
    openThesisVersions({ kind, id, ticker: tickerOrSym });
  });
  $('#dh-thesis-save').addEventListener('click', async () => {
    const newLink = $('#dh-thesis-link').value.trim();
    try {
      // Build a minimal update body — the existing edit-modal payload shape.
      const body = kind === 'stock'
        ? { name: holding.name, ticker: holding.ticker, category: holding.category, sector: holding.sector,
            investedUsd: holding.investedUsd, avgOpenPrice: holding.avgOpenPrice, currentPrice: holding.currentPrice,
            stopLoss: holding.stopLoss, takeProfit: holding.takeProfit,
            strategyNote: holding.strategyNote || '', thesisLink: newLink }
        : { name: holding.name, symbol: holding.symbol, classification: holding.classification, isCore: holding.isCore,
            quantityHeld: holding.quantityHeld, quantityStaked: holding.quantityStaked,
            avgBuyEur: holding.avgBuyEur, costBasisEur: holding.costBasisEur,
            strategyNote: holding.strategyNote || '', volTier: holding.volTier, thesisLink: newLink };
      const path = kind === 'stock' ? 'stocks' : 'crypto';
      await api(`/api/holdings/${path}/${id}`, { method: 'PUT', body: JSON.stringify(body) });
      // Re-render to show the Open ↗ button.
      if (kind === 'stock') state.stocks = null;
      else state.crypto = null;
      renderHoldingDetail({ kind, id });
    } catch (e) {
      alert('Save failed: ' + e.message);
    }
  });
  if (kind === 'stock') {
    document.querySelector('#dh-add-div')?.addEventListener('click', () => openAddDividendModal({ id, ticker: tickerOrSym }));
  }
  // Spec 11 D3 — Add note button.
  document.querySelector('#dh-add-note')?.addEventListener('click', () => openAddNoteModal({
    targetKind: 'holding', targetId: id, ticker: tickerOrSym, holdingKind: kind,
    onSaved: () => renderHoldingDetail({ kind, id }),
  }));
  // Spec 11 D4 — note row actions (edit / delete).
  document.querySelectorAll('[data-note-edit]').forEach(btn => {
    btn.addEventListener('click', () => {
      const n = notes.find(x => String(x.id) === btn.dataset.noteEdit);
      if (!n) return;
      openAddNoteModal({
        targetKind: 'holding', targetId: id, ticker: tickerOrSym, holdingKind: kind,
        existing: n,
        onSaved: () => renderHoldingDetail({ kind, id }),
      });
    });
  });
  document.querySelectorAll('[data-note-del]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Soft-delete this note? It stays in history but won\'t show by default.')) return;
      try {
        await api(`/api/notes/${btn.dataset.noteDel}`, { method: 'DELETE' });
        renderHoldingDetail({ kind, id });
      } catch (e) { alert('Delete failed: ' + e.message); }
    });
  });
  // Supersede buttons.
  document.querySelectorAll('[data-supersede]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Supersede this transaction? It will be excluded from derivation but kept in history.')) return;
      try {
        await api(`/api/transactions/${btn.dataset.supersede}/supersede`, { method: 'POST' });
        if (kind === 'stock') state.stocks = null;
        else state.crypto = null;
        renderHoldingDetail({ kind, id });
      } catch (e) {
        alert('Supersede failed: ' + e.message);
      }
    });
  });
}

// Spec 10 D5 — Add Transaction modal.
function openAddTxnModal({ kind, id, ticker, currentPrice }) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  const nowISO = new Date().toISOString().slice(0, 16); // "2026-05-17T10:30"
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Add transaction — ${escapeHTML(ticker)}</div>
            <div class="desc">Buy / Sell / Fee. Recomputes position FIFO after save.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="at-form" class="holding-form">
            <div class="form-row">
              <label for="at-when">Executed at</label>
              <input id="at-when" type="datetime-local" value="${nowISO}" required />
            </div>
            <div class="form-row">
              <label for="at-type">Type</label>
              <select id="at-type">
                <option value="buy">Buy</option>
                <option value="sell">Sell</option>
                <option value="fee">Fee only</option>
              </select>
            </div>
            <div class="form-row">
              <label for="at-qty">Quantity</label>
              <input id="at-qty" type="number" step="any" min="0" required />
            </div>
            <div class="form-row">
              <label for="at-price">Price (USD per unit)</label>
              <input id="at-price" type="number" step="0.0001" min="0" required value="${currentPrice ? fmtNum2.format(currentPrice) : ''}" />
            </div>
            <div class="form-row">
              <label for="at-fees">Fees (USD)</label>
              <input id="at-fees" type="number" step="0.01" min="0" value="0" />
            </div>
            <div class="form-row">
              <label for="at-venue">Venue</label>
              <input id="at-venue" type="text" placeholder="e.g. eToro, Binance, Tangem" />
            </div>
            <div class="form-row">
              <label for="at-note">Note</label>
              <input id="at-note" type="text" />
            </div>
            <div class="error" id="at-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="at-cancel">Cancel</button>
          <button class="btn-primary" id="at-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#at-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#at-save').addEventListener('click', async () => {
    const err = $('#at-err'); err.textContent = '';
    const qty = parseFloat($('#at-qty').value);
    const price = parseFloat($('#at-price').value);
    if (!Number.isFinite(qty) || qty <= 0) { err.textContent = 'quantity required'; return; }
    if (!Number.isFinite(price) || price < 0) { err.textContent = 'price required'; return; }
    const body = {
      holdingKind: kind,
      holdingId: id,
      txnType: $('#at-type').value,
      executedAt: new Date($('#at-when').value).toISOString(),
      quantity: qty,
      priceUsd: price,
      feesUsd: parseFloat($('#at-fees').value) || 0,
      venue: $('#at-venue').value.trim(),
      note: $('#at-note').value.trim(),
    };
    try {
      await api('/api/transactions', { method: 'POST', body: JSON.stringify(body) });
      closeImportModal();
      if (kind === 'stock') state.stocks = null;
      else state.crypto = null;
      renderHoldingDetail({ kind, id });
    } catch (e) { err.textContent = e.message; }
  });
}

// Spec 10 D5 — Add Dividend modal (stocks only).
function openAddDividendModal({ id, ticker }) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Record dividend — ${escapeHTML(ticker)}</div>
            <div class="desc">Cash dividend received.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="ad-form" class="holding-form">
            <div class="form-row">
              <label for="ad-ex">Ex-date</label>
              <input id="ad-ex" type="date" required />
            </div>
            <div class="form-row">
              <label for="ad-pay">Pay date</label>
              <input id="ad-pay" type="date" />
            </div>
            <div class="form-row">
              <label for="ad-aps">Amount per share (USD)</label>
              <input id="ad-aps" type="number" step="0.0001" min="0" required />
            </div>
            <div class="form-row">
              <label for="ad-shares">Shares held</label>
              <input id="ad-shares" type="number" step="any" min="0" required />
            </div>
            <div class="form-row">
              <label for="ad-note">Note</label>
              <input id="ad-note" type="text" />
            </div>
            <div class="error" id="ad-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="ad-cancel">Cancel</button>
          <button class="btn-primary" id="ad-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#ad-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  $('#ad-save').addEventListener('click', async () => {
    const err = $('#ad-err'); err.textContent = '';
    const body = {
      holdingId: id,
      exDate: $('#ad-ex').value,
      payDate: $('#ad-pay').value || null,
      amountPerShareUsd: parseFloat($('#ad-aps').value),
      sharesHeld: parseFloat($('#ad-shares').value),
      note: $('#ad-note').value.trim(),
    };
    if (!body.exDate || !(body.amountPerShareUsd > 0) || !(body.sharesHeld > 0)) {
      err.textContent = 'all required fields must be set'; return;
    }
    try {
      await api('/api/dividends', { method: 'POST', body: JSON.stringify(body) });
      closeImportModal();
      renderHoldingDetail({ kind: 'stock', id });
    } catch (e) { err.textContent = e.message; }
  });
}

// ============================================================================
// Spec 11 — Thesis notes
// ============================================================================

// Direction → pill colour.
function noteDirCls(dir) {
  if (dir === 'confirms') return 'gain';
  if (dir === 'contradicts') return 'loss';
  if (dir === 'neutral') return 'dim';
  return '';
}

function noteDirGlyph(dir) {
  if (dir === 'confirms') return '✓';
  if (dir === 'contradicts') return '⚠';
  if (dir === 'neutral') return '·';
  return '';
}

// renderNotesList — D4 thesis notes display, newest-first.
function renderNotesList(notes) {
  if (!notes || notes.length === 0) {
    return `<p class="dim" style="font-size:0.85rem">No thesis notes yet. Click <strong>+ Add note</strong> to start capturing observations.</p>`;
  }
  const items = notes.map((n) => {
    const dirGlyph = noteDirGlyph(n.factorDirection);
    const dirCls = noteDirCls(n.factorDirection);
    const factorPill = (n.frameworkId && n.factorId)
      ? `<span class="note-factor ${dirCls}">${escapeHTML(n.frameworkId)}:${escapeHTML(n.factorId)} ${dirGlyph} ${escapeHTML(n.factorDirection || '')}</span>`
      : '';
    const srcKind = n.sourceKind ? `<span class="dim">· ${escapeHTML(n.sourceKind)}</span>` : '';
    const srcLink = n.sourceUrl
      ? `<a class="note-src" href="${escapeHTML(n.sourceUrl)}" target="_blank" rel="noopener noreferrer">source ↗</a>`
      : '';
    return `
      <li class="note-item">
        <div class="note-head">
          <span class="note-date">${escapeHTML(n.observationAt)}</span>
          ${factorPill}
          ${srcKind}
          <span class="note-actions">
            <button class="row-mini" data-note-edit="${n.id}" title="Edit">✎</button>
            <button class="row-mini danger" data-note-del="${n.id}" title="Soft-delete">×</button>
          </span>
        </div>
        <div class="note-body">${escapeHTML(n.observationText)}</div>
        ${srcLink ? `<div class="note-foot">${srcLink}</div>` : ''}
      </li>
    `;
  }).join('');
  return `<ul class="notes-list">${items}</ul>`;
}

// Cache of loaded frameworks for the cascading dropdown.
const _frameworksCache = { stock: null, crypto: null, all: null };
async function loadFrameworksFor(kind) {
  if (_frameworksCache.all) return _frameworksCache.all;
  try {
    const r = await api('/api/frameworks');
    _frameworksCache.all = r.frameworks || [];
    return _frameworksCache.all;
  } catch (_) {
    return [];
  }
}

// openAddNoteModal — D3. Triggered from detail page, news items, settings.
// args: { targetKind, targetId, ticker, holdingKind?, existing?, prefill?, onSaved? }
//   existing: full note object → edit mode
//   prefill: { observationText, sourceUrl, sourceKind } → new with seed
async function openAddNoteModal({ targetKind, targetId, ticker, holdingKind, existing, prefill, onSaved }) {
  closeImportModal();
  const today = new Date().toISOString().slice(0, 10);
  const e = existing || {};
  const p = prefill || {};
  // Load frameworks so we can render the cascading dropdown.
  const frameworks = await loadFrameworksFor(holdingKind);

  const root = document.createElement('div');
  root.id = 'modal-root';
  const fwOptions = frameworks.map((f) =>
    `<option value="${escapeHTML(f.id)}" ${e.frameworkId === f.id ? 'selected' : ''}>${escapeHTML(f.name || f.id)}</option>`
  ).join('');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${existing ? 'Edit' : 'Add'} thesis note — ${escapeHTML(ticker)}</div>
            <div class="desc">Observation + optional factor tagging. Confirms/contradicts feeds the next re-score.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <form id="nt-form">
            <div class="form-row">
              <label for="nt-when">Observation date</label>
              <input id="nt-when" type="date" value="${escapeHTML(e.observationAt || today)}" required />
            </div>
            <div class="form-row">
              <label for="nt-text">Observation</label>
              <textarea id="nt-text" rows="4" maxlength="4000" required placeholder="What did you observe? Be specific.">${escapeHTML(e.observationText || p.observationText || '')}</textarea>
            </div>
            <div class="form-row">
              <label for="nt-fw">Framework (optional)</label>
              <select id="nt-fw">
                <option value="">—</option>
                ${fwOptions}
              </select>
            </div>
            <div class="form-row" id="nt-factor-row" style="display:${e.frameworkId ? 'flex' : 'none'}">
              <label for="nt-factor">Factor</label>
              <select id="nt-factor">
                <option value="">—</option>
              </select>
            </div>
            <div class="form-row" id="nt-dir-row" style="display:${e.factorId ? 'flex' : 'none'}">
              <label for="nt-dir">Direction</label>
              <select id="nt-dir">
                <option value="">—</option>
                <option value="confirms" ${e.factorDirection === 'confirms' ? 'selected' : ''}>Confirms ✓</option>
                <option value="contradicts" ${e.factorDirection === 'contradicts' ? 'selected' : ''}>Contradicts ⚠</option>
                <option value="neutral" ${e.factorDirection === 'neutral' ? 'selected' : ''}>Neutral</option>
              </select>
            </div>
            <div class="form-row">
              <label for="nt-src-url">Source URL (optional)</label>
              <input id="nt-src-url" type="text" value="${escapeHTML(e.sourceUrl || p.sourceUrl || '')}" placeholder="https://..." />
            </div>
            <div class="form-row">
              <label for="nt-src-kind">Source kind</label>
              <select id="nt-src-kind">
                <option value="">—</option>
                ${['news','earnings','youtube','twitter','manual','cowen_weekly','other'].map(k =>
                  `<option value="${k}" ${(e.sourceKind || p.sourceKind) === k ? 'selected' : ''}>${k}</option>`
                ).join('')}
              </select>
            </div>
            <div class="error" id="nt-err"></div>
          </form>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="nt-cancel">Cancel</button>
          <button class="btn-primary" id="nt-save">${existing ? 'Save changes' : 'Add note'}</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#nt-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });

  // Cascading: when framework changes, repopulate factor select.
  const factorRow = $('#nt-factor-row');
  const factorSelect = $('#nt-factor');
  const dirRow = $('#nt-dir-row');
  const dirSelect = $('#nt-dir');
  const refreshFactors = (fwId) => {
    const fw = frameworks.find(f => f.id === fwId);
    if (!fw) {
      factorRow.style.display = 'none';
      dirRow.style.display = 'none';
      factorSelect.innerHTML = '<option value="">—</option>';
      return;
    }
    factorRow.style.display = 'flex';
    factorSelect.innerHTML = '<option value="">—</option>' + (fw.questions || []).map(q =>
      `<option value="${escapeHTML(q.id)}" ${e.factorId === q.id ? 'selected' : ''}>${escapeHTML(q.label || q.id)}</option>`
    ).join('');
    dirRow.style.display = e.factorId ? 'flex' : 'none';
  };
  $('#nt-fw').addEventListener('change', () => refreshFactors($('#nt-fw').value));
  factorSelect.addEventListener('change', () => {
    dirRow.style.display = factorSelect.value ? 'flex' : 'none';
  });
  // Seed initial state.
  if (e.frameworkId) refreshFactors(e.frameworkId);

  $('#nt-save').addEventListener('click', async () => {
    const errEl = $('#nt-err'); errEl.textContent = '';
    const body = {
      targetKind,
      targetId,
      ticker,
      observationAt: $('#nt-when').value,
      observationText: $('#nt-text').value.trim(),
      frameworkId: $('#nt-fw').value || undefined,
      factorId: factorSelect.value || undefined,
      factorDirection: dirSelect.value || undefined,
      sourceUrl: $('#nt-src-url').value.trim() || undefined,
      sourceKind: $('#nt-src-kind').value || undefined,
    };
    if (!body.observationText) { errEl.textContent = 'observation text required'; return; }
    if (body.factorId && !body.frameworkId) { errEl.textContent = 'framework required when factor is set'; return; }
    try {
      if (existing) {
        await api(`/api/notes/${existing.id}`, { method: 'PUT', body: JSON.stringify(body) });
      } else {
        await api('/api/notes', { method: 'POST', body: JSON.stringify(body) });
      }
      closeImportModal();
      if (typeof onSaved === 'function') onSaved();
    } catch (ex) {
      errEl.textContent = ex.message;
    }
  });
}

// ============================================================================
// Spec 14 — Per-holding thesis editor + version history
// ============================================================================

function openThesisEditor({ kind, id, ticker, name, thesis }) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  const startingMarkdown = thesis?.markdownCurrent || `# Thesis — ${name || ticker}\n\n## Why I own this\n\n_Write the core argument here._\n\n## Catalysts\n\n- \n\n## Risks\n\n- \n\n## Exit conditions\n\n- `;
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal sc-editor-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${thesis ? 'Edit thesis' : 'Start thesis'} — ${escapeHTML(ticker)}</div>
            <div class="desc">${thesis ? `Current v${escapeHTML(thesis.currentVersion)}. Save (no bump) or Save as new version.` : 'First save creates v1. Use "Save as new version" for substantive rewrites.'}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body sc-editor-body">
          <div class="sc-editor-split">
            <textarea id="th-md-text" class="sc-md-textarea" spellcheck="true">${escapeHTML(startingMarkdown)}</textarea>
            <div id="th-md-preview" class="sc-md-preview"></div>
          </div>
          <div class="error" id="th-edit-err"></div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="th-cancel">Cancel</button>
          <button class="btn-ghost" id="th-save-version">Save as new version…</button>
          <button class="btn-primary" id="th-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#th-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });

  const ta = $('#th-md-text');
  const pv = $('#th-md-preview');
  let previewTimer = null;
  const refreshPreview = async () => {
    try {
      const res = await fetch(`/api/holdings/${kind}/${id}/thesis/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: ta.value,
      });
      pv.innerHTML = await res.text();
    } catch (_) { /* keep last preview */ }
  };
  refreshPreview();
  ta.addEventListener('input', () => {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 300);
  });

  $('#th-save').addEventListener('click', async () => {
    const err = $('#th-edit-err'); err.textContent = '';
    try {
      await api(`/api/holdings/${kind}/${id}/thesis`, {
        method: 'PUT',
        body: JSON.stringify({ markdown: ta.value }),
      });
      closeImportModal();
      renderHoldingDetail({ kind, id });
    } catch (e) { err.textContent = e.message; }
  });
  $('#th-save-version').addEventListener('click', async () => {
    const err = $('#th-edit-err'); err.textContent = '';
    const version = prompt('New version string?', thesis ? '' : '1');
    if (!version) return;
    const note = prompt('Changelog note (one line)?', '') || '';
    try {
      await api(`/api/holdings/${kind}/${id}/thesis`, {
        method: 'PUT',
        body: JSON.stringify({
          markdown: ta.value,
          asNewVersion: { version, changelogNote: note },
        }),
      });
      closeImportModal();
      renderHoldingDetail({ kind, id });
    } catch (e) { err.textContent = e.message; }
  });
}

async function openThesisVersions({ kind, id, ticker }) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Thesis history — ${escapeHTML(ticker)}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div id="th-versions-list">loading…</div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  try {
    const r = await api(`/api/holdings/${kind}/${id}/thesis/versions`);
    const versions = r.versions || [];
    if (versions.length === 0) {
      $('#th-versions-list').innerHTML = '<p class="dim">No version history yet — first save creates v1.</p>';
      return;
    }
    $('#th-versions-list').innerHTML = versions.map(v => `
      <div class="sc-version-row">
        <div><strong>v${escapeHTML(v.version)}</strong> <span class="dim">${new Date(v.createdAt).toLocaleString()}</span></div>
        ${v.changelogNote ? `<div class="dim" style="font-size:0.85rem">${escapeHTML(v.changelogNote)}</div>` : ''}
      </div>
    `).join('');
  } catch (e) {
    $('#th-versions-list').innerHTML = `<p class="loss">load failed: ${escapeHTML(e.message)}</p>`;
  }
}

// ============================================================================
// Spec 9d — Performance tab
// ============================================================================

if (state.perfWindow == null) state.perfWindow = 'all';

// ---------- Spec 9e Phase 1: Crypto Indicators tab ----------------------
//
// Visual upgrade landed v1.12 (2026-05-28): hero SVG gauge replaces the
// linear bar, every indicator card carries a 30-day sparkline + colored
// score chip, BTC log-band chart added to the cowen bucket header, and
// the composite trend renders as a mini-sparkline next to the gauge.

const CI_BAND_COLOR = {
  strong_accumulate: 'gain',
  accumulate:        'gain',
  neutral:           'dim',
  caution:           'warn',
  distribute_wait:   'loss',
};

// ----- visual helpers ---------------------------------------------------

// renderCISparkline returns inline SVG for a 30-day indicator trend.
// history is the array of {date, value, score} objects from the API;
// key is 'value' or 'score'. Returns an empty placeholder if history
// has fewer than 2 usable points.
function renderCISparkline(history, key = 'value', opts = {}) {
  const w = opts.width || 90;
  const h = opts.height || 24;
  const stroke = opts.stroke || 'currentColor';
  if (!Array.isArray(history) || history.length < 2) {
    return `<span class="ci-spark-empty dim">—</span>`;
  }
  const pts = history
    .map((p) => (p[key] != null ? Number(p[key]) : null))
    .filter((v) => v != null && Number.isFinite(v));
  if (pts.length < 2) return `<span class="ci-spark-empty dim">—</span>`;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const range = max - min || 1;
  const stepX = w / (pts.length - 1);
  const path = pts
    .map((v, i) => {
      const x = i * stepX;
      const y = h - ((v - min) / range) * (h - 2) - 1;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const lastX = (pts.length - 1) * stepX;
  const lastY = h - ((pts[pts.length - 1] - min) / range) * (h - 2) - 1;
  const direction = pts[pts.length - 1] >= pts[0] ? 'up' : 'down';
  return `<svg class="ci-spark ci-spark-${direction}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />
    <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="1.8" fill="${stroke}" />
  </svg>`;
}

// renderCIScoreChip returns a coloured pill for a -1..+1 indicator score.
// Green for clearly bullish, red for clearly bearish, amber for neutral.
function renderCIScoreChip(score) {
  if (score == null) return `<span class="ci-chip ci-chip-empty">—</span>`;
  const s = Number(score);
  let cls = 'ci-chip-neutral';
  if (s >= 0.4) cls = 'ci-chip-strong-pos';
  else if (s >= 0.1) cls = 'ci-chip-pos';
  else if (s <= -0.4) cls = 'ci-chip-strong-neg';
  else if (s <= -0.1) cls = 'ci-chip-neg';
  const sign = s > 0 ? '+' : '';
  return `<span class="ci-chip ${cls}" title="Score ${s.toFixed(2)}">${sign}${s.toFixed(2)}</span>`;
}

// renderCIGauge returns an SVG arc gauge for the composite score on a
// -100..+100 scale. Color follows the action band.
function renderCIGauge(score, actionBand) {
  const r = 60;
  const cx = 80;
  const cy = 75;
  const arcWidth = 12;
  // Half-circle gauge spans 180° (from 180° at left to 360°/0° at right).
  // Position the needle at score-derived angle.
  const s = Math.max(-100, Math.min(100, Number(score) || 0));
  const angle = Math.PI * (s + 100) / 200; // 0..π from left to right
  const needleX = cx - r * Math.cos(angle);
  const needleY = cy - r * Math.sin(angle);

  // Background arc — full half-circle, segmented by band thirds.
  const arc = (a1, a2, color) => {
    const x1 = cx - r * Math.cos(a1);
    const y1 = cy - r * Math.sin(a1);
    const x2 = cx - r * Math.cos(a2);
    const y2 = cy - r * Math.sin(a2);
    const large = a2 - a1 > Math.PI ? 1 : 0;
    return `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 ${large} 1 ${x2.toFixed(1)},${y2.toFixed(1)}" stroke="${color}" stroke-width="${arcWidth}" fill="none" stroke-linecap="butt" />`;
  };
  const segments = [
    arc(0,             Math.PI * 0.2, '#cf3a3a'),  // -100..-60 distribute (red)
    arc(Math.PI * 0.2, Math.PI * 0.4, '#d8843a'),  // -60..-20  caution    (amber)
    arc(Math.PI * 0.4, Math.PI * 0.6, '#888'),     // -20..+20  neutral    (grey)
    arc(Math.PI * 0.6, Math.PI * 0.8, '#3d8a4d'),  // +20..+60  accumulate (green)
    arc(Math.PI * 0.8, Math.PI,       '#1f6e2e'),  // +60..+100 strong     (deep green)
  ].join('');

  const bandColors = {
    strong_accumulate: '#1f6e2e',
    accumulate:        '#3d8a4d',
    neutral:           '#888',
    caution:           '#d8843a',
    distribute_wait:   '#cf3a3a',
  };
  const needleColor = bandColors[actionBand] || '#aaa';

  return `<svg class="ci-gauge" width="160" height="100" viewBox="0 0 160 100" aria-label="Composite gauge">
    ${segments}
    <line x1="${cx}" y1="${cy}" x2="${needleX.toFixed(1)}" y2="${needleY.toFixed(1)}" stroke="${needleColor}" stroke-width="2.5" stroke-linecap="round" />
    <circle cx="${cx}" cy="${cy}" r="4" fill="${needleColor}" />
    <text x="8"  y="92" font-size="9" fill="#888">-100</text>
    <text x="76" y="92" font-size="9" fill="#888" text-anchor="middle">0</text>
    <text x="146" y="92" font-size="9" fill="#888" text-anchor="end">+100</text>
  </svg>`;
}

// renderCIBTCChart — multi-indicator BTC visualisation. v1.15 upgrades
// the original price-line chart to:
//   • Background shading for the 3 Cowen log-bands (lower / mid / upper)
//     computed from a log-linear regression on the full history
//   • True 200-week MA (1400-day) overlay where data permits
//   • BTC price line on top
// history is the array of {date, closeUsd} from
// /api/crypto-indicators/btc-history (typically ~730 days).
function renderCIBTCChart(history) {
  const w = 720;
  const h = 220;
  const padL = 50;
  const padR = 12;
  const padT = 8;
  const padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  if (!Array.isArray(history) || history.length < 30) {
    return `<div class="ci-chart-empty dim">BTC price history loading…</div>`;
  }
  const closes = history.map((p) => p.closeUsd).filter((v) => v > 0);
  const logMin = Math.log10(Math.min(...closes) * 0.9);
  const logMax = Math.log10(Math.max(...closes) * 1.1);
  const logRange = logMax - logMin || 1;
  const stepX = plotW / (history.length - 1);
  const yFor = (close) => padT + plotH - ((Math.log10(close) - logMin) / logRange) * plotH;
  const xFor = (i) => padL + i * stepX;

  // ----- Log-linear regression for Cowen band shading ----------------
  // Treat day 1 = the earliest sample. Fit log10(close) = a + b*log10(day).
  // Then compute residual quintiles to map current price into a 5-band
  // classification (we shade as 3 zones: lower / mid / upper for clarity).
  let bandSegments = '';
  let bandMidLogClose = null;
  let bandLowerLogClose = null;
  let bandUpperLogClose = null;
  if (history.length >= 100) {
    let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0, n = 0;
    for (let i = 0; i < history.length; i++) {
      const c = history[i].closeUsd;
      if (c <= 0) continue;
      const x = Math.log10(i + 1);
      const y = Math.log10(c);
      sumX += x; sumY += y; sumXX += x * x; sumXY += x * y;
      n++;
    }
    if (n > 30) {
      const meanX = sumX / n;
      const meanY = sumY / n;
      const denom = sumXX - n * meanX * meanX;
      if (denom !== 0) {
        const slope = (sumXY - n * meanX * meanY) / denom;
        const intercept = meanY - slope * meanX;
        const residuals = [];
        for (let i = 0; i < history.length; i++) {
          const c = history[i].closeUsd;
          if (c <= 0) continue;
          residuals.push(Math.log10(c) - (intercept + slope * Math.log10(i + 1)));
        }
        residuals.sort((a, b) => a - b);
        const q = (p) => residuals[Math.max(0, Math.min(residuals.length - 1, Math.floor(p * (residuals.length - 1))))];
        const qLower = q(0.20);
        const qUpper = q(0.80);
        // Compute the actual log-close for each band boundary at every
        // x-position so the shading follows the trend slope (not flat).
        const lowerPath = [];
        const midPath  = [];
        for (let i = 0; i < history.length; i++) {
          const predLog = intercept + slope * Math.log10(i + 1);
          const lowerY  = yFor(Math.pow(10, predLog + qLower));
          const upperY  = yFor(Math.pow(10, predLog + qUpper));
          lowerPath.push(`${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${lowerY.toFixed(1)}`);
          midPath.push(`${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${upperY.toFixed(1)}`);
        }
        // Build 3 polygons:
        //   green band (lower)  — from chart top of lower line down to chart bottom
        //   yellow band (mid)   — between lower and upper
        //   red band (upper)    — from chart top down to upper line
        const top = padT;
        const bot = padT + plotH;
        const closePath = (linePath, baseY) => {
          // Close a line path into a polygon by going right→left at baseY.
          const rightX = xFor(history.length - 1);
          const leftX = xFor(0);
          return `${linePath.join(' ')} L${rightX.toFixed(1)},${baseY} L${leftX.toFixed(1)},${baseY} Z`;
        };
        // Red zone: above upper line (chart top → upper). midPath holds upper.
        const redPath = `M${xFor(0).toFixed(1)},${top} L${xFor(history.length - 1).toFixed(1)},${top} ` +
          midPath.slice().reverse().join(' ').replace(/M/g, 'L').replace(/^L/, ' ') + ' Z';
        // Yellow zone: between upper and lower.
        const yellowPath = midPath.join(' ') + ' ' +
          lowerPath.slice().reverse().join(' ').replace(/M/g, 'L') + ' Z';
        // Green zone: below lower line (lower → chart bottom).
        const greenPath = closePath(lowerPath, bot);
        bandSegments = `
          <path d="${redPath}"    fill="#cf3a3a" opacity="0.10" />
          <path d="${yellowPath}" fill="#d8843a" opacity="0.08" />
          <path d="${greenPath}"  fill="#3d8a4d" opacity="0.10" />
        `;
        // For the chart-head label, classify the latest close.
        const latestI = history.length - 1;
        const predLogLatest = intercept + slope * Math.log10(latestI + 1);
        const latestResidual = Math.log10(history[latestI].closeUsd) - predLogLatest;
        bandLowerLogClose = latestResidual <= qLower;
        bandUpperLogClose = latestResidual >= qUpper;
        bandMidLogClose = !bandLowerLogClose && !bandUpperLogClose;
      }
    }
  }
  const bandLabel = bandLowerLogClose ? 'Lower band' : bandUpperLogClose ? 'Upper band' : bandMidLogClose ? 'Mid band' : '';
  const bandClass = bandLowerLogClose ? 'gain' : bandUpperLogClose ? 'loss' : 'dim';

  // ----- Price line --------------------------------------------------
  const path = history
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(p.closeUsd).toFixed(1)}`)
    .join(' ');

  // ----- 200-week MA (1400-day SMA) when we have ≥1400 daily samples;
  // otherwise fall back to 50-bar MA so the chart never looks empty.
  const maWindow = history.length >= 1400 ? 1400 : 50;
  const maLabel = maWindow === 1400 ? '200-week MA' : '50-bar MA';
  const maPath = [];
  for (let i = 0; i < history.length; i++) {
    if (i < maWindow - 1) continue;
    let sum = 0;
    for (let j = i - maWindow + 1; j <= i; j++) sum += history[j].closeUsd;
    const avg = sum / maWindow;
    maPath.push(`${maPath.length === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(avg).toFixed(1)}`);
  }

  // Y-axis labels at min/mid/max of the log range.
  const yLabels = [logMin, (logMin + logMax) / 2, logMax]
    .map((lv) => Math.pow(10, lv))
    .map((v, idx) => {
      const y = padT + plotH * (1 - idx / 2);
      const text = v >= 1000 ? `$${(v / 1000).toFixed(0)}k` : `$${v.toFixed(0)}`;
      return `<text x="${padL - 6}" y="${(y + 3).toFixed(0)}" font-size="9" fill="#888" text-anchor="end">${text}</text>
              <line x1="${padL}" y1="${y.toFixed(0)}" x2="${(w - padR).toFixed(0)}" y2="${y.toFixed(0)}" stroke="#2a2a2a" stroke-width="0.5" stroke-dasharray="2,3" />`;
    })
    .join('');

  // X-axis labels at first/middle/last dates.
  const xLabels = [0, Math.floor(history.length / 2), history.length - 1]
    .map((i) => {
      const d = history[i].date;
      return `<text x="${xFor(i).toFixed(0)}" y="${(h - 8).toFixed(0)}" font-size="9" fill="#888" text-anchor="middle">${d}</text>`;
    })
    .join('');

  const latestClose = history[history.length - 1].closeUsd;

  return `<div class="ci-chart-wrap">
    <div class="ci-chart-head">
      <strong>BTC-USD</strong>
      <span class="dim">log-scale · Cowen band shading · ${maLabel} · ${history.length} days</span>
      ${bandLabel ? `<span class="ci-chart-band ${bandClass}">${bandLabel}</span>` : ''}
      <span class="ci-chart-latest">$${latestClose >= 1000 ? (latestClose / 1000).toFixed(1) + 'k' : latestClose.toFixed(0)}</span>
    </div>
    <svg class="ci-chart" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="BTC price log chart with Cowen band shading">
      ${bandSegments}
      ${yLabels}
      ${xLabels}
      ${maPath.length ? `<path d="${maPath.join(' ')}" fill="none" stroke="#cbd5e1" stroke-width="1.2" stroke-dasharray="3,2" opacity="0.7" />` : ''}
      <path d="${path}" fill="none" stroke="#f59e0b" stroke-width="1.6" stroke-linejoin="round" />
    </svg>
  </div>`;
}

// renderCIFearGreedGauge — half-circle dial for the 0-100 Crypto Fear &
// Greed reading. v1.15 replaces the plain text card in the sentiment
// bucket. Colour zones: red (0-25 Extreme Fear), orange (25-45 Fear),
// yellow (45-55 Neutral), light green (55-75 Greed), dark green
// (75-100 Extreme Greed).
function renderCIFearGreedGauge(value, label) {
  const r = 70;
  const cx = 95;
  const cy = 85;
  const arcWidth = 14;
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  const angle = (Math.PI * v) / 100; // 0..π from left to right
  const needleX = cx - r * Math.cos(angle);
  const needleY = cy - r * Math.sin(angle);

  const arc = (a1, a2, color) => {
    const x1 = cx - r * Math.cos(a1);
    const y1 = cy - r * Math.sin(a1);
    const x2 = cx - r * Math.cos(a2);
    const y2 = cy - r * Math.sin(a2);
    const large = a2 - a1 > Math.PI ? 1 : 0;
    return `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} A${r},${r} 0 ${large} 1 ${x2.toFixed(1)},${y2.toFixed(1)}" stroke="${color}" stroke-width="${arcWidth}" fill="none" stroke-linecap="butt" />`;
  };
  // 5 colour zones across the half-circle: 0-25 / 25-45 / 45-55 / 55-75 / 75-100
  const segs = [
    arc(0,             Math.PI * 0.25, '#cf3a3a'),  // extreme fear
    arc(Math.PI * 0.25, Math.PI * 0.45, '#d8843a'), // fear
    arc(Math.PI * 0.45, Math.PI * 0.55, '#c7b450'), // neutral
    arc(Math.PI * 0.55, Math.PI * 0.75, '#3d8a4d'), // greed
    arc(Math.PI * 0.75, Math.PI,        '#1f6e2e'), // extreme greed
  ].join('');

  // Needle colour = zone colour
  const needleColor =
    v < 25 ? '#cf3a3a' :
    v < 45 ? '#d8843a' :
    v < 55 ? '#c7b450' :
    v < 75 ? '#3d8a4d' : '#1f6e2e';
  const valueColor = needleColor;

  // Friendly classification (falls back to numeric ranges if label missing)
  const classification = label || (
    v < 25 ? 'Extreme Fear' :
    v < 45 ? 'Fear' :
    v < 55 ? 'Neutral' :
    v < 75 ? 'Greed' : 'Extreme Greed'
  );

  return `<svg class="ci-fg-gauge" width="190" height="115" viewBox="0 0 190 115" aria-label="Fear & Greed dial">
    ${segs}
    <line x1="${cx}" y1="${cy}" x2="${needleX.toFixed(1)}" y2="${needleY.toFixed(1)}" stroke="${needleColor}" stroke-width="2.5" stroke-linecap="round" />
    <circle cx="${cx}" cy="${cy}" r="4" fill="${needleColor}" />
    <text x="${cx}" y="${(cy - 14).toFixed(0)}" font-size="22" font-weight="600" fill="${valueColor}" text-anchor="middle">${Math.round(v)}</text>
    <text x="12"  y="105" font-size="9" fill="#888">0</text>
    <text x="${cx}" y="105" font-size="9" fill="#888" text-anchor="middle">${classification}</text>
    <text x="178" y="105" font-size="9" fill="#888" text-anchor="end">100</text>
  </svg>`;
}

// renderCIHeatmap — single-row horizontal strip, one cell per indicator,
// colour-coded by current score. Grouped visually by bucket via small
// gaps. Hover any cell for full name + exact score. v1.15.
function renderCIHeatmap(indicators) {
  if (!Array.isArray(indicators) || indicators.length === 0) return '';
  // Order: cowen → pal → universal → sentiment.
  const order = { cowen: 1, pal: 2, universal: 3, sentiment: 4 };
  const ind = [...indicators].sort((a, b) => {
    const ao = order[a.bucket] || 9;
    const bo = order[b.bucket] || 9;
    if (ao !== bo) return ao - bo;
    return a.id.localeCompare(b.id);
  });
  const cellFor = (i) => {
    const s = i.currentScore == null ? null : Number(i.currentScore);
    let cls = 'ci-hm-empty';
    if (s != null) {
      if (s >= 0.4)       cls = 'ci-hm-strong-pos';
      else if (s >= 0.1)  cls = 'ci-hm-pos';
      else if (s <= -0.4) cls = 'ci-hm-strong-neg';
      else if (s <= -0.1) cls = 'ci-hm-neg';
      else                cls = 'ci-hm-neutral';
    }
    const shortLabel = (i.id || '').replace(/^[a-z]+_/, '').replace(/_/g, ' ').replace(/-/g, ' ').slice(0, 14);
    const tip = `${i.displayName}${s != null ? ` · score ${s.toFixed(2)}` : ' · no data'}`;
    return `<div class="ci-hm-cell ci-hm-bucket-${i.bucket} ${cls}" title="${escapeHTML(tip)}">
      <div class="ci-hm-label">${escapeHTML(shortLabel)}</div>
      <div class="ci-hm-val">${s != null ? (s > 0 ? '+' : '') + s.toFixed(2) : '—'}</div>
    </div>`;
  };
  // Build cells with bucket separators (a thin gap between buckets).
  const groups = { cowen: [], pal: [], universal: [], sentiment: [] };
  for (const i of ind) {
    if (groups[i.bucket]) groups[i.bucket].push(cellFor(i));
  }
  const html = ['cowen', 'pal', 'universal', 'sentiment']
    .filter((b) => groups[b].length)
    .map((b) => `<div class="ci-hm-group ci-hm-group-${b}" data-bucket-label="${b}">${groups[b].join('')}</div>`)
    .join('');
  return `<div class="ci-heatmap-wrap">
    <div class="ci-heatmap-head"><span class="dim">All indicators · current score</span></div>
    <div class="ci-heatmap">${html}</div>
  </div>`;
}

// renderCICompositeExpanded — multi-line chart of composite + 4 sub-scores
// over the selected time range. Surfaced when the hero gauge is clicked
// (v1.17). Composite plotted on a -100..+100 axis (normalised to -1..+1
// scale by dividing by 100 so all five lines share one Y-axis cleanly);
// sub-scores already live on -1..+1.
function renderCICompositeExpanded(history, rangeLabel) {
  const w = 960;
  const h = 240;
  const padL = 44;
  const padR = 90; // legend column on the right
  const padT = 18;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  if (!Array.isArray(history) || history.length < 2) {
    return `<div class="ci-chart-empty dim">Composite history will populate as the daily 00:30 UTC cron writes more snapshots…</div>`;
  }
  // Build series. Composite normalised to -1..+1 so it shares the axis.
  const series = [
    { key: 'composite',  label: 'Composite (÷ 100)', color: '#f59e0b', width: 2.0, dash: '',     get: (p) => (p.compositeScore != null ? p.compositeScore / 100 : null) },
    { key: 'cowen',      label: 'Cowen',             color: '#60a5fa', width: 1.4, dash: '',     get: (p) => p.cowenSubscore },
    { key: 'pal',        label: 'Pal',               color: '#f97316', width: 1.4, dash: '',     get: (p) => p.palSubscore },
    { key: 'universal',  label: 'Universal',         color: '#34d399', width: 1.4, dash: '',     get: (p) => p.universalSubscore },
    { key: 'sentiment',  label: 'Sentiment',         color: '#a78bfa', width: 1.4, dash: '',     get: (p) => p.sentimentSubscore },
  ];

  const yMin = -1, yMax = 1;
  const range = yMax - yMin;
  const stepX = plotW / (history.length - 1);
  const yFor = (v) => padT + plotH - ((v - yMin) / range) * plotH;
  const xFor = (i) => padL + i * stepX;
  const zeroY = yFor(0);

  // Y-axis labels at -1, -0.5, 0, +0.5, +1.
  const yLabels = [-1, -0.5, 0, 0.5, 1].map((v) => {
    const y = yFor(v);
    const text = v === 0 ? '0' : (v > 0 ? '+' : '') + v.toFixed(1);
    return `<text x="${padL - 6}" y="${(y + 3).toFixed(0)}" font-size="9" fill="#888" text-anchor="end">${text}</text>
            <line x1="${padL}" y1="${y.toFixed(0)}" x2="${(w - padR).toFixed(0)}" y2="${y.toFixed(0)}" stroke="#2a2a2a" stroke-width="0.5" stroke-dasharray="${v === 0 ? '0' : '2,3'}" />`;
  }).join('');

  // X-axis labels at first / middle / last dates.
  const xLabels = [0, Math.floor(history.length / 2), history.length - 1].map((i) => {
    return `<text x="${xFor(i).toFixed(0)}" y="${(h - 8).toFixed(0)}" font-size="9" fill="#888" text-anchor="middle">${history[i].date}</text>`;
  }).join('');

  // Build paths per series.
  const paths = series.map((s) => {
    let started = false;
    const pts = [];
    history.forEach((p, i) => {
      const v = s.get(p);
      if (v == null) return;
      pts.push(`${started ? 'L' : 'M'}${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`);
      started = true;
    });
    if (pts.length === 0) return '';
    return `<path d="${pts.join(' ')}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linejoin="round" stroke-linecap="round" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} />`;
  }).join('');

  // Legend (right column).
  const legendStartY = padT + 6;
  const legend = series.map((s, idx) => {
    const last = [...history].reverse().find((p) => s.get(p) != null);
    const lastV = last ? s.get(last) : null;
    const y = legendStartY + idx * 18;
    const lastFmt = lastV != null
      ? (s.key === 'composite'
          ? `${(lastV * 100).toFixed(1)}`
          : (lastV > 0 ? '+' : '') + lastV.toFixed(2))
      : '—';
    return `<g>
      <line x1="${(w - padR + 6).toFixed(0)}" y1="${y.toFixed(0)}" x2="${(w - padR + 22).toFixed(0)}" y2="${y.toFixed(0)}" stroke="${s.color}" stroke-width="${s.width}" />
      <text x="${(w - padR + 26).toFixed(0)}" y="${(y + 3).toFixed(0)}" font-size="10" fill="#ccc">${s.label}</text>
      <text x="${(w - 4).toFixed(0)}" y="${(y + 3).toFixed(0)}" font-size="10" fill="${s.color}" text-anchor="end" font-weight="600">${lastFmt}</text>
    </g>`;
  }).join('');

  return `<div class="ci-chart-wrap ci-comp-expanded">
    <div class="ci-chart-head">
      <strong>Composite + sub-score history</strong>
      <span class="dim">${escapeHTML(rangeLabel)} · ${history.length} snapshots</span>
    </div>
    <svg class="ci-chart" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Composite + sub-score multi-line chart">
      ${yLabels}
      <line x1="${padL}" y1="${zeroY.toFixed(0)}" x2="${(w - padR).toFixed(0)}" y2="${zeroY.toFixed(0)}" stroke="#444" stroke-width="0.5" />
      ${paths}
      ${xLabels}
      ${legend}
    </svg>
  </div>`;
}

// renderCIModalChart — full-width line chart for the drill-down modal.
// Primary indicator is plotted in its native units (left Y-axis). Up to
// 2 compare indicators can be overlaid; each compare line is normalised
// to a 0..1 range within the visible window and plotted using a shared
// right-side normalised axis so the SHAPE of trends is comparable even
// when the underlying units differ (e.g., overlaying DXY against
// stablecoin supply ROC).
function renderCIModalChart(primary, comparedList) {
  const w = 960;
  const h = 280;
  const padL = 60;
  const padR = 60;
  const padT = 18;
  const padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const series = [{ ...primary, role: 'primary' }, ...comparedList.map((c) => ({ ...c, role: 'compare' }))];

  // Build per-series numeric series (filter null/missing).
  const buckets = series.map((s, idx) => {
    const hist = (s.history || []).filter((p) => p.value != null);
    const vals = hist.map((p) => Number(p.value));
    const min = vals.length ? Math.min(...vals) : 0;
    const max = vals.length ? Math.max(...vals) : 1;
    const colors = ['#f59e0b', '#60a5fa', '#a78bfa']; // primary + 2 compares
    return {
      ...s,
      hist,
      vals,
      min,
      max,
      range: (max - min) || (Math.abs(max) * 0.02) || 1,
      color: colors[idx] || '#888',
    };
  });

  if (!buckets[0].hist.length) {
    return `<div class="ci-chart-empty dim">No history data yet for this indicator.</div>`;
  }

  // Primary Y-axis uses primary's real units. Find a consistent X-axis
  // across all series (use the date axis from the primary).
  const primaryB = buckets[0];
  const xCount = primaryB.hist.length;
  const stepX = xCount > 1 ? plotW / (xCount - 1) : plotW;
  const xFor = (i) => padL + i * stepX;
  const yForPrimary = (v) => padT + plotH - ((v - primaryB.min) / primaryB.range) * (plotH - 4) - 2;
  const yForNorm = (v, b) => padT + plotH - ((v - b.min) / b.range) * (plotH - 4) - 2;

  // Build paths.
  const paths = buckets.map((b, idx) => {
    if (!b.hist.length) return '';
    const yFn = idx === 0 ? yForPrimary : (v) => yForNorm(v, b);
    // Align compare series to primary index by date matching where possible;
    // simpler: just plot at its own index spacing.
    const compStepX = b.hist.length > 1 ? plotW / (b.hist.length - 1) : plotW;
    const xCompFor = (i) => padL + i * compStepX;
    const xUse = idx === 0 ? xFor : xCompFor;
    const pts = b.hist.map((p, i) => `${i === 0 ? 'M' : 'L'}${xUse(i).toFixed(1)},${yFn(Number(p.value)).toFixed(1)}`);
    const sw = idx === 0 ? 2.0 : 1.4;
    const dash = idx === 0 ? '' : (idx === 1 ? '0' : '3,2');
    const opacity = idx === 0 ? 1.0 : 0.85;
    return `<path d="${pts.join(' ')}" fill="none" stroke="${b.color}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" opacity="${opacity}" ${dash ? `stroke-dasharray="${dash}"` : ''} />`;
  }).join('');

  // Y-axis labels for the primary (real units).
  const fmtVal = (v) => Math.abs(v) >= 1000
    ? `${(v / 1000).toFixed(1)}k`
    : Math.abs(v) >= 10
      ? v.toFixed(1)
      : v.toFixed(3).replace(/\.?0+$/, '');
  const yLabels = [primaryB.min, (primaryB.min + primaryB.max) / 2, primaryB.max].map((v, idx) => {
    const y = padT + plotH * (1 - idx / 2);
    return `<text x="${padL - 6}" y="${(y + 3).toFixed(0)}" font-size="9" fill="#888" text-anchor="end">${fmtVal(v)}</text>
            <line x1="${padL}" y1="${y.toFixed(0)}" x2="${(w - padR).toFixed(0)}" y2="${y.toFixed(0)}" stroke="#2a2a2a" stroke-width="0.5" stroke-dasharray="2,3" />`;
  }).join('');

  // X-axis: first / middle / last date from primary.
  const xLabels = [0, Math.floor(xCount / 2), xCount - 1].map((i) => {
    const d = primaryB.hist[i]?.date || '';
    return `<text x="${xFor(i).toFixed(0)}" y="${(h - 10).toFixed(0)}" font-size="9" fill="#888" text-anchor="middle">${escapeHTML(d)}</text>`;
  }).join('');

  // Legend (top, in-chart).
  const legend = buckets.map((b, idx) => {
    const last = b.vals.length ? b.vals[b.vals.length - 1] : null;
    const lab = b.role === 'primary' ? (b.displayName || b.id) : (b.displayName || b.id) + ' (norm)';
    const lastFmt = last != null ? fmtVal(last) : '—';
    const x = w - padR + 6;
    const y = padT + 6 + idx * 16;
    return `<g>
      <line x1="${x.toFixed(0)}" y1="${y.toFixed(0)}" x2="${(x + 14).toFixed(0)}" y2="${y.toFixed(0)}" stroke="${b.color}" stroke-width="${idx === 0 ? 2.0 : 1.4}" />
      <text x="${(x + 18).toFixed(0)}" y="${(y + 3).toFixed(0)}" font-size="9" fill="#ccc">${escapeHTML(lab)} ${lastFmt}</text>
    </g>`;
  }).join('');

  return `<svg class="ci-modal-chart" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Indicator drill-down chart">
    ${yLabels}
    ${xLabels}
    ${paths}
    ${legend}
  </svg>`;
}

// renderCIModal — full drill-down modal HTML for a single indicator.
// Includes header + current state + big chart with optional compare
// overlay + methodology + recent samples table. Closes on Esc / backdrop
// click / X button (wired up in renderCryptoIndicators).
function renderCIModal(indicator, allIndicators, compareIds) {
  if (!indicator) return '';
  const i = indicator;
  const score = renderCIScoreChip(i.currentScore);
  const trend = i.trend4w != null
    ? `<span class="${i.trend4w > 0.5 ? 'gain' : i.trend4w < -0.5 ? 'loss' : 'dim'}">${i.trend4w > 0.5 ? '▲' : i.trend4w < -0.5 ? '▼' : '▬'} ${Number(i.trend4w).toFixed(1)}% 4w</span>`
    : '<span class="dim">no 4w trend</span>';
  const lastUpdated = i.updatedAt
    ? new Date(i.updatedAt * 1000).toLocaleString()
    : 'unknown';
  const valStr = i.currentValue != null
    ? Number(i.currentValue).toFixed(Math.abs(i.currentValue) < 1 ? 4 : 2)
    : '—';

  // Compare dropdown options: every indicator except the primary and
  // already-selected compares.
  const compareIndicators = (compareIds || [])
    .map((id) => allIndicators.find((x) => x.id === id))
    .filter(Boolean);
  const compareOptions = allIndicators
    .filter((x) => x.id !== i.id && !compareIds.includes(x.id))
    .map((x) => `<option value="${escapeHTML(x.id)}">${escapeHTML(x.displayName)} (${escapeHTML(x.bucket)})</option>`)
    .join('');
  const compareCanAdd = compareIds.length < 2;

  // Recent samples table (last 20 entries from history, newest first).
  const samples = (i.history || []).slice().reverse().slice(0, 20);
  const samplesRows = samples.map((p) => {
    const v = p.value != null ? Number(p.value).toFixed(Math.abs(p.value) < 1 ? 4 : 2) : '—';
    const s = p.score != null ? renderCIScoreChip(p.score) : '<span class="dim">—</span>';
    return `<tr><td>${escapeHTML(p.date)}</td><td class="num">${v}</td><td>${s}</td></tr>`;
  }).join('');
  const samplesTable = samples.length
    ? `<table class="ci-modal-table">
        <thead><tr><th>Date</th><th class="num">Value</th><th>Score</th></tr></thead>
        <tbody>${samplesRows}</tbody>
      </table>`
    : `<p class="dim">No snapshot history yet — the daily 00:30 UTC cron writes one row per day.</p>`;

  return `
    <div class="ci-modal-backdrop" id="ci-modal-backdrop">
      <div class="ci-modal" role="dialog" aria-modal="true" aria-labelledby="ci-modal-title">
        <div class="ci-modal-head">
          <div class="ci-modal-title-wrap">
            <span class="ci-modal-bucket-pill ci-hm-bucket-${i.bucket}">${escapeHTML(i.bucket)}</span>
            <strong id="ci-modal-title">${escapeHTML(i.displayName)}</strong>
            <span class="dim" style="font-size:0.78rem">${escapeHTML(i.id)}</span>
          </div>
          <button class="ci-modal-close" id="ci-modal-close" aria-label="Close" title="Close (Esc)">×</button>
        </div>
        <div class="ci-modal-body">
          <div class="ci-modal-current">
            <div class="ci-modal-val-block">
              <div class="ci-modal-val">${valStr}<span class="ci-modal-val-unit dim"> ${i.unit ? escapeHTML(i.unit) : ''}</span></div>
              <div class="ci-modal-meta">${score} ${trend} <span class="dim">· last updated ${escapeHTML(lastUpdated)}</span>${i.dataAsOf ? ` <span class="dim">· data as of <strong>${escapeHTML(i.dataAsOf)}</strong></span> ${ciFreshnessBadge(i.staleLevel, i.dataAge != null ? i.dataAge : i.dataAgeTradingDays, i.dataAsOf, i.dataAgeUnit)}` : ''}</div>
              ${i.fetchError ? `<div class="loss" style="font-size:0.82rem; margin-top:0.3rem">⚠ ${escapeHTML(i.fetchError)}</div>` : ''}
            </div>
          </div>

          <div class="ci-modal-chart-wrap">
            ${renderCIModalChart(i, compareIndicators)}
          </div>

          <div class="ci-modal-compare">
            <label class="dim" style="font-size:0.82rem">Compare with:</label>
            ${compareCanAdd ? `
              <select id="ci-modal-compare-add" class="ci-range-select">
                <option value="">— Add an indicator —</option>
                ${compareOptions}
              </select>
            ` : '<span class="dim" style="font-size:0.78rem">2 compares max</span>'}
            <div class="ci-modal-compare-pills">
              ${compareIndicators.map((c) => `
                <span class="ci-modal-compare-pill">
                  ${escapeHTML(c.displayName)}
                  <button class="ci-modal-compare-remove" data-id="${escapeHTML(c.id)}" title="Remove">×</button>
                </span>
              `).join('')}
            </div>
          </div>

          <div class="ci-modal-section">
            <h4 class="ci-modal-h4">Methodology</h4>
            <p class="ci-modal-p">${escapeHTML(i.tooltip || 'No methodology note yet for this indicator.')}</p>
          </div>

          <div class="ci-modal-section">
            <h4 class="ci-modal-h4">Recent samples</h4>
            ${samplesTable}
          </div>
        </div>
      </div>
    </div>
  `;
}

// renderCIMacroMiniChart — small line chart for an indicator's value
// history (typically pal-bucket macro readings like DXY, US 2Y, CFNAI).
// Used by the macro strip above the pal bucket and by the stablecoin
// card in the universal bucket. Includes axis labels (min/max/current).
function renderCIMacroMiniChart(indicator, opts = {}) {
  const w = opts.width || 230;
  const h = opts.height || 60;
  const padL = 6;
  const padR = 6;
  const padT = 8;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const hist = (indicator.history || []).filter((p) => p.value != null);
  if (hist.length < 2) {
    return `<svg class="ci-macro-mini" width="${w}" height="${h}"><text x="${w/2}" y="${h/2}" font-size="10" fill="#888" text-anchor="middle">awaiting data</text></svg>`;
  }
  const vals = hist.map((p) => Number(p.value));
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const range = max - min || Math.abs(max) * 0.02 || 1;
  const stepX = plotW / (hist.length - 1);
  const yFor = (v) => padT + plotH - ((v - min) / range) * plotH;
  const xFor = (i) => padL + i * stepX;
  const path = hist.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(Number(p.value)).toFixed(1)}`).join(' ');
  const lastV = vals[vals.length - 1];
  const direction = vals[vals.length - 1] >= vals[0] ? 'up' : 'down';
  const stroke = direction === 'up' ? '#6bd47c' : '#ee8a8a';
  const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(3)).replace(/\.?0+$/, '');
  // Score chip + name + axis labels under the line.
  return `<svg class="ci-macro-mini" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="${escapeHTML(indicator.displayName || indicator.id)} mini chart">
    <path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />
    <circle cx="${xFor(hist.length - 1).toFixed(1)}" cy="${yFor(lastV).toFixed(1)}" r="2" fill="${stroke}" />
    <text x="${padL}" y="${(h - 4).toFixed(0)}" font-size="9" fill="#888">${fmt(min)}</text>
    <text x="${(w - padR).toFixed(0)}" y="${(h - 4).toFixed(0)}" font-size="9" fill="#888" text-anchor="end">${fmt(max)}</text>
  </svg>`;
}

// renderCIMacroStrip — a row of mini line charts for the pal-bucket
// macro indicators (DXY, US 2Y, CFNAI). Goes above the standard pal
// bucket cards as a contextual overview.
function renderCIMacroStrip(palIndicators) {
  if (!Array.isArray(palIndicators) || palIndicators.length === 0) return '';
  const panels = palIndicators.map((i) => {
    const val = i.currentValue != null ? Number(i.currentValue).toFixed(i.currentValue < 1 && i.currentValue > -1 ? 3 : 2) : '—';
    const score = renderCIScoreChip(i.currentScore);
    const trend = i.trend4w != null
      ? `<span class="dim" style="font-size:0.72rem">${i.trend4w > 0 ? '▲' : i.trend4w < 0 ? '▼' : '▬'} ${Number(i.trend4w).toFixed(1)}% 4w</span>`
      : '';
    return `<div class="ci-macro-panel">
      <div class="ci-macro-panel-head">
        <span class="ci-macro-panel-title">${escapeHTML(i.displayName)}</span>
        ${score}
      </div>
      <div class="ci-macro-panel-val">${val}<span class="dim ci-macro-panel-unit"> ${i.unit ? escapeHTML(i.unit) : ''}</span></div>
      ${renderCIMacroMiniChart(i)}
      ${trend ? `<div class="ci-macro-panel-foot">${trend}</div>` : ''}
    </div>`;
  }).join('');
  return `<div class="ci-macro-strip">${panels}</div>`;
}

// renderCIStablecoinChart — bigger inline line chart for the stablecoin
// supply indicator card in the universal bucket. Shows the 4w-ROC %
// history (which is what the indicator value is — see definitions).
function renderCIStablecoinChart(indicator) {
  const w = 480;
  const h = 90;
  const padL = 8;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const hist = (indicator.history || []).filter((p) => p.value != null);
  if (hist.length < 2) {
    return `<svg class="ci-mini-chart" width="${w}" height="${h}"><text x="${w/2}" y="${h/2}" font-size="11" fill="#888" text-anchor="middle">awaiting data</text></svg>`;
  }
  const vals = hist.map((p) => Number(p.value));
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  // Make Y axis symmetric around zero IF the range straddles zero so
  // sign reads naturally; otherwise standard min/max range.
  const straddles = min < 0 && max > 0;
  const padAbs = Math.max(Math.abs(min), Math.abs(max)) || 1;
  const yMin = straddles ? -padAbs : min;
  const yMax = straddles ? padAbs : max;
  const range = (yMax - yMin) || 1;
  const stepX = plotW / (hist.length - 1);
  const yFor = (v) => padT + plotH - ((v - yMin) / range) * plotH;
  const xFor = (i) => padL + i * stepX;
  const path = hist.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(i).toFixed(1)},${yFor(Number(p.value)).toFixed(1)}`).join(' ');
  const lastV = vals[vals.length - 1];
  const stroke = lastV >= 0 ? '#6bd47c' : '#ee8a8a';
  const zeroY = straddles ? yFor(0) : null;
  // Y-axis: label min/max + zero if visible.
  const yLabels = [
    `<text x="${padL}" y="${(padT + 6).toFixed(0)}" font-size="9" fill="#888">${yMax.toFixed(1)}</text>`,
    `<text x="${padL}" y="${(h - 4).toFixed(0)}" font-size="9" fill="#888">${yMin.toFixed(1)}</text>`,
    straddles ? `<text x="${padL}" y="${(zeroY + 3).toFixed(0)}" font-size="9" fill="#666">0</text>` : '',
  ].join('');
  return `<svg class="ci-mini-chart" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="${escapeHTML(indicator.displayName)}">
    ${yLabels}
    ${straddles ? `<line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${(w - padR).toFixed(0)}" y2="${zeroY.toFixed(1)}" stroke="#3a3a3a" stroke-width="0.5" stroke-dasharray="2,2" />` : ''}
    <path d="${path}" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" />
    <circle cx="${xFor(hist.length - 1).toFixed(1)}" cy="${yFor(lastV).toFixed(1)}" r="2.4" fill="${stroke}" />
  </svg>`;
}

// SC-49 — data freshness badge shared by the ETF-flow card and chart. `level` comes from the
// server (US trading days since the data's own date: none <= 2, amber 3-4, red >= 5), so the
// card, the chart and the monitor can never disagree.
function ciFreshnessBadge(level, ageTd, asOf, unit) {
  if (level !== 'amber' && level !== 'red') return '';
  const cls = level === 'red' ? 'ci-pill err' : 'ci-pill stale';
  // SC-49b: calendar-day series say "days"; trading-day series say "trading days".
  const days = ageTd != null ? ` ${ageTd} ${unit === 'calendar' ? 'days' : 'trading days'}` : '';
  return `<span class="${cls}" title="Latest data ${escapeHTML(asOf || '')} — ${days.trim()} old">⚠ stale${days ? ' ·' + days : ''}</span>`;
}

// renderCIETFFlowChart returns inline SVG of daily BTC spot-ETF net
// aggregate flow (USD millions). One bar per day. Green for net inflows,
// red for outflows, grey for zero. Mirrors the BTC log-band chart that
// sits at the top of the cowen bucket — this one sits at the top of the
// universal bucket. Data from /api/crypto-indicators/etf-flow/history
// which reads the Playwright-scraped Farside JSON cache.
function renderCIETFFlowChart(history, meta) {
  const w = 720;
  const h = 180;
  const padL = 60;
  const padR = 12;
  const padT = 12;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  if (!Array.isArray(history) || history.length < 2) {
    return `<div class="ci-chart-empty dim">ETF flow history loading…</div>`;
  }
  const values = history.map((p) => Number(p.totalM) || 0);
  // Symmetric Y range around zero so both directions read fairly.
  const maxAbs = Math.max(...values.map((v) => Math.abs(v)), 1);
  const yFor = (v) => padT + plotH / 2 - (v / maxAbs) * (plotH / 2 - 4);
  const zeroY = padT + plotH / 2;
  const barGap = 2;
  const barW = Math.max(2, (plotW - barGap * (history.length - 1)) / history.length);

  const bars = history
    .map((p, i) => {
      const v = Number(p.totalM) || 0;
      const x = padL + i * (barW + barGap);
      const y = v >= 0 ? yFor(v) : zeroY;
      const hgt = Math.max(1, Math.abs(yFor(v) - zeroY));
      const color = v > 0 ? '#3d8a4d' : v < 0 ? '#cf3a3a' : '#666';
      const title = `${p.date}: ${v >= 0 ? '+' : ''}${v.toFixed(1)}M`;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${hgt.toFixed(1)}" fill="${color}" opacity="0.85"><title>${title}</title></rect>`;
    })
    .join('');

  const yLabel = (v, y) => {
    const sign = v > 0 ? '+' : v < 0 ? '−' : '';
    const abs = Math.abs(v);
    const text = abs >= 1000 ? `${sign}${(abs / 1000).toFixed(1)}B` : `${sign}${abs.toFixed(0)}M`;
    return `<text x="${padL - 6}" y="${(y + 3).toFixed(0)}" font-size="9" fill="#888" text-anchor="end">${text}</text>`;
  };
  const yLabels = [
    yLabel(maxAbs, padT + 4),
    yLabel(0, zeroY),
    yLabel(-maxAbs, padT + plotH - 4),
  ].join('');

  const xLabels = [0, Math.floor(history.length / 2), history.length - 1]
    .map((i) => {
      const x = padL + i * (barW + barGap) + barW / 2;
      return `<text x="${x.toFixed(0)}" y="${(h - 8).toFixed(0)}" font-size="9" fill="#888" text-anchor="middle">${history[i].date}</text>`;
    })
    .join('');

  const sum = values.reduce((s, v) => s + v, 0);
  const inflowDays = values.filter((v) => v > 0).length;
  const outflowDays = values.filter((v) => v < 0).length;
  const latest = values[values.length - 1];

  return `<div class="ci-chart-wrap">
    <div class="ci-chart-head">
      <strong>BTC Spot-ETF Daily Net Flow</strong>
      <span class="dim">${history.length}-day window · USD millions</span>
      <span class="ci-chart-latest ${sum >= 0 ? 'gain' : 'loss'}">${sum >= 0 ? '+' : ''}${sum.toFixed(0)}M total</span>
      ${meta && meta.staleLevel ? ciFreshnessBadge(meta.staleLevel, meta.ageTradingDays, meta.asOf) : ''}
    </div>
    <svg class="ci-chart" width="100%" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="ETF flow bar chart">
      ${yLabels}
      <line x1="${padL}" y1="${zeroY.toFixed(1)}" x2="${(w - padR).toFixed(0)}" y2="${zeroY.toFixed(1)}" stroke="#444" stroke-width="0.5" />
      ${bars}
      ${xLabels}
    </svg>
    <div class="ci-chart-foot dim">
      ${inflowDays} inflow / ${outflowDays} outflow days · latest ${latest >= 0 ? '+' : ''}${latest.toFixed(1)}M
      · <strong>latest data ${escapeHTML((meta && meta.asOf) || history[history.length - 1].date)}</strong>${meta && meta.ageTradingDays != null ? ` <span class="dim">(${meta.ageTradingDays} US trading day${meta.ageTradingDays === 1 ? '' : 's'} ago)</span>` : ''}
    </div>
  </div>`;
}

// v1.17 — time range selector state. Persisted across re-renders.
const CI_RANGE_OPTIONS = [
  { key: '30d',  days: 30,   label: '30 days' },
  { key: '90d',  days: 90,   label: '90 days' },
  { key: '6mo',  days: 180,  label: '6 months' },
  { key: '1y',   days: 365,  label: '1 year' },
  { key: 'all',  days: 1825, label: 'All' },
];
if (!state.cryptoIndicators) state.cryptoIndicators = {};
if (!state.cryptoIndicators.rangeKey) state.cryptoIndicators.rangeKey = '90d';
if (state.cryptoIndicators.heroExpanded == null) state.cryptoIndicators.heroExpanded = false;
if (state.cryptoIndicators.modalIndicatorId == null) state.cryptoIndicators.modalIndicatorId = null;
if (!Array.isArray(state.cryptoIndicators.compareIds)) state.cryptoIndicators.compareIds = [];

function ciRangeDays() {
  const opt = CI_RANGE_OPTIONS.find((o) => o.key === state.cryptoIndicators.rangeKey);
  return opt ? opt.days : 90;
}

async function renderCryptoIndicators(target) {
  // Hosted under the Composite sub-tab it draws into the sub-tab body; its own re-renders find that body too.
  const hosted = $('#sub-body');
  // A delayed re-render (after Refresh or a range change) must not paint over another sub-tab the user has moved to.
  if (!target && hosted && hosted.dataset.token !== 'composite') return;
  const content = target || hosted || $('#content');
  content.innerHTML = `<div class="empty"><div>Loading crypto indicators…</div></div>`;

  // v1.17 — every time-series call now parameterised by the selected range.
  const days = ciRangeDays();
  // BTC chart benefits from a long window even at short ranges (so the
  // log-band regression is fit on enough history); we cap min at 180 days
  // and bypass for "all".
  const btcDays = Math.max(180, days);
  // ETF cap at 90 days (Farside JSON cache caps at 90 days of detail).
  const etfDays = Math.min(90, Math.max(30, days));

  let listResp, compResp, fg, btcHist, compHist, etfHist;
  try {
    [listResp, compResp, fg, btcHist, compHist, etfHist] = await Promise.all([
      api(`/api/crypto-indicators?historyDays=${days}`),
      api('/api/crypto-indicators/composite/latest'),
      api('/api/feargreed').catch(() => null),
      api(`/api/crypto-indicators/btc-history?days=${btcDays}`).catch(() => ({ history: [] })),
      api(`/api/crypto-indicators/composite/history?days=${days}`).catch(() => ({ history: [] })),
      api(`/api/crypto-indicators/etf-flow/history?days=${etfDays}`).catch(() => ({ history: [] })),
    ]);
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">error: ${escapeHTML(err.message)}</div></div>`;
    return;
  }

  const indicators = listResp.indicators || [];
  const bucketLabels = listResp.bucketLabels || {};
  const comp = (compResp && compResp.composite) || { compositeScore: 0, actionBand: 'neutral', subScores: {}, effectiveWeights: {} };
  const bandLabel = (compResp && compResp.bandLabel) || 'NEUTRAL';
  const bandClass = CI_BAND_COLOR[comp.actionBand] || 'dim';
  const btcHistory = (btcHist && btcHist.history) || [];
  const compHistory = (compHist && compHist.history) || [];
  const etfHistory = (etfHist && etfHist.history) || [];

  // Group indicators by bucket.
  const byBucket = { cowen: [], pal: [], universal: [], sentiment: [] };
  for (const i of indicators) {
    if (byBucket[i.bucket]) byBucket[i.bucket].push(i);
  }

  // ----- Hero composite with SVG gauge + per-bucket sub-sparklines ----
  // v1.16: each sub-score chip now carries a 90-day sparkline of that
  // bucket's score history alongside the current value.
  const dispScore = Number(comp.compositeScore || 0).toFixed(1);
  const subChip = (label, key, histKey) => {
    const v = comp[key];
    const histPoints = (compHistory || []).map((p) => ({ value: p[histKey] }));
    const spark = renderCISparkline(histPoints, 'value', { width: 60, height: 16 });
    if (v == null) {
      return `<span class="ci-sub dim ci-sub-row"><span class="ci-sub-label">${label}${explainerMark('ci-bucket-' + label.toLowerCase())}</span> <span class="ci-sub-spark">${spark}</span> <span class="ci-sub-val">—</span></span>`;
    }
    const cls = v >= 0.1 ? 'gain' : v <= -0.1 ? 'loss' : 'dim';
    const sign = v >= 0 ? '+' : '';
    return `<span class="ci-sub ci-sub-row">
      <span class="ci-sub-label dim">${label}${explainerMark('ci-bucket-' + label.toLowerCase())}</span>
      <span class="ci-sub-spark">${spark}</span>
      <span class="ci-sub-val ${cls}">${sign}${Number(v).toFixed(2)}</span>
    </span>`;
  };
  const compSpark = renderCISparkline(
    compHistory.map((p) => ({ value: p.compositeScore })),
    'value',
    { width: 120, height: 32 },
  );
  const heroExpanded = !!state.cryptoIndicators.heroExpanded;
  const rangeLabel = (CI_RANGE_OPTIONS.find((o) => o.key === state.cryptoIndicators.rangeKey) || {}).label || `${days} days`;

  // Spec 9l D30 — 9e sell-window verdict badge.
  // Fires when 9e composite is in Distribute/Strong-Distribute AND at least
  // one locked Crypto Thesis is in Trim or Exit band. Phase 1 MVP: doesn't
  // gate on held-coin marking (Spec 9l §41 says "user-marked-as-held";
  // Phase 2 will fetch holdings + intersect).
  let sellWindowHTML = '';
  const distRegime = comp.actionBand === 'distribute' || comp.actionBand === 'strong_distribute';
  if (distRegime) {
    try {
      const theses = (await api('/api/crypto/theses').catch(() => ({ theses: [] }))).theses || [];
      const trimExitTheses = theses.filter(t => t.status === 'locked' && (t.band === 'trim' || t.band === 'exit'));
      if (trimExitTheses.length > 0) {
        const list = trimExitTheses.slice(0, 4).map(t => `<a href="#" class="ci-sw-thesis" data-sym="${escapeHTML(t.coinSymbol)}" data-ver="${escapeHTML(t.version)}">${escapeHTML(t.coinSymbol)} (${escapeHTML(t.band)})</a>`).join(', ');
        const more = trimExitTheses.length > 4 ? ` +${trimExitTheses.length - 4} more` : '';
        sellWindowHTML = `
          <div class="ci-sell-window-banner">
            <strong>🔔 Favourable selling window</strong> — 9e in ${escapeHTML(bandLabel)} regime AND
            <span class="ci-sw-coins">${list}${more}</span> currently scored Trim or Exit on Crypto Theses tab.
            <span class="dim">(Phase 1 fires per locked Crypto Thesis; Phase 2 will gate on user-held coins.)</span>
          </div>
        `;
      }
    } catch (_) {}
  }

  const heroHTML = `
    ${sellWindowHTML}
    <div class="ci-hero ci-hero-v2 ${heroExpanded ? 'ci-hero-expanded' : ''}" id="ci-hero">
      <div class="ci-hero-left" id="ci-hero-gauge" title="Click to ${heroExpanded ? 'collapse' : 'expand'} composite history">
        ${renderCIGauge(Number(dispScore), comp.actionBand)}
        <div class="ci-hero-num-row">
          <span class="ci-hero-num ${bandClass}">${dispScore}</span>
          <span class="ci-band ${bandClass}">${escapeHTML(bandLabel)}</span>
          ${explainerMark('ci-composite')}
        </div>
        <div class="ci-hero-expand-hint dim">${heroExpanded ? '▼ collapse' : '▲ expand'}</div>
      </div>
      <div class="ci-hero-right">
        <div class="ci-hero-trend">
          <span class="dim">${escapeHTML(rangeLabel)} composite trend${explainerMark('ci-trend')}</span>
          <div class="ci-hero-spark">${compSpark}</div>
        </div>
        <div class="ci-hero-subs ci-hero-subs-v2">
          ${subChip('Cowen',     'cowenSubscore',     'cowenSubscore')}
          ${subChip('Pal',       'palSubscore',       'palSubscore')}
          ${subChip('Universal', 'universalSubscore', 'universalSubscore')}
          ${subChip('Sentiment', 'sentimentSubscore', 'sentimentSubscore')}
        </div>
        ${comp.notes ? `<div class="dim ci-hero-notes">${escapeHTML(comp.notes)}</div>` : ''}
      </div>
    </div>
    ${heroExpanded ? `<div class="ci-hero-expanded-chart">${renderCICompositeExpanded(compHistory, rangeLabel)}</div>` : ''}
  `;

  // ----- BTC log-band chart (cowen bucket header) ---------------------
  const btcChartHTML = btcHistory.length >= 30
    ? `<div class="ci-btc-chart"><div class="ci-chart-cap dim">BTC cycle position${explainerMark('ci-btc-chart')}</div>${renderCIBTCChart(btcHistory)}</div>`
    : '';

  // ----- ETF flow bar chart (universal bucket header) -----------------
  const etfChartHTML = etfHistory.length >= 2
    ? `<div class="ci-etf-chart">${renderCIETFFlowChart(etfHistory, etfHist)}</div>`
    : '';

  // ----- Bucket card rendering with sparklines + chips ----------------
  const renderBucket = (bucketKey) => {
    const rows = byBucket[bucketKey] || [];
    const label = bucketLabels[bucketKey] || bucketKey;
    if (rows.length === 0) return '';
    const items = rows.map((i) => {
      const val = i.currentValue != null
        ? Number(i.currentValue).toFixed(i.currentValue < 1 && i.currentValue > -1 ? 4 : 2)
        : '—';
      const score = renderCIScoreChip(i.currentScore);
      const trend = i.trend4w != null
        ? `<span class="${i.trend4w > 0.5 ? 'gain' : i.trend4w < -0.5 ? 'loss' : 'dim'}">${i.trend4w > 0.5 ? '▲' : i.trend4w < -0.5 ? '▼' : '▬'} ${pctText(Number(i.trend4w))}</span>`
        : '<span class="dim">—</span>';
      // SC-18 serve-stale: a fetchError with a preserved value means the
      // last good reading is still showing — flag it ⚠ STALE (not a blank
      // "error"). Only a fetchError with NO value at all is a true error.
      const stale = i.fetchError
        ? (i.currentValue != null
            ? `<span class="ci-pill stale" title="${escapeHTML(i.fetchError)}">⚠ stale</span>`
            : `<span class="ci-pill err" title="${escapeHTML(i.fetchError)}">⚠ error</span>`)
        : (!i.currentValue ? '<span class="ci-pill stale">awaiting data</span>' : '');
      const spark = renderCISparkline(i.history || [], 'value', { width: 100, height: 28 });
      // v1.16: stablecoin supply gets an inline bigger line chart in
      // place of the standard sparkline (more visual room for a single
      // composable indicator). All other cards keep the sparkline.
      const isWideChart = i.id === 'universal_stablecoin_supply';
      const sparkBlock = isWideChart
        ? `<div class="ci-card-mini-chart">${renderCIStablecoinChart(i)}</div>`
        : `<div class="ci-card-spark">${spark}</div>`;
      return `
        <div class="ci-card ci-card-v2 ${isWideChart ? 'ci-card-wide' : ''} ci-card-clickable" data-indicator-id="${escapeHTML(i.id)}" tabindex="0" role="button" aria-label="Open ${escapeHTML(i.displayName)} details">
          <div class="ci-card-head">
            <span class="ci-card-title">${escapeHTML(i.displayName)}</span>
            ${explainerMark(i.id) || `<span class="ci-info" title="${escapeHTML(i.tooltip || '')}">ⓘ</span>`}
          </div>
          <div class="ci-card-body">
            <div class="ci-card-val-row">
              <span class="ci-card-val">${val}</span>
              ${i.unit ? `<span class="dim ci-card-unit">${escapeHTML(i.unit)}</span>` : ''}
              ${score}
            </div>
            ${sparkBlock}
            <div class="ci-card-meta">
              <span class="dim">4w</span> ${trend}
              ${stale}
              ${i.dataAsOf ? `<span class="dim ci-asof" title="Date of the newest data point behind this value">as of ${escapeHTML(i.dataAsOf)}</span>${i.fetchError ? '' : ciFreshnessBadge(i.staleLevel, i.dataAge != null ? i.dataAge : i.dataAgeTradingDays, i.dataAsOf, i.dataAgeUnit)}` : ''}
            </div>
          </div>
        </div>
      `;
    }).join('');
    // v1.16: pal bucket gains a macro strip header showing all 3 pal
    // indicators as compact mini line charts (above the standard cards).
    let chartHead = '';
    if (bucketKey === 'cowen') {
      chartHead = btcChartHTML;
    } else if (bucketKey === 'universal') {
      chartHead = etfChartHTML;
    } else if (bucketKey === 'pal') {
      chartHead = renderCIMacroStrip(rows);
    }
    return `
      <section class="ci-bucket">
        <h3 class="ci-bucket-head">${escapeHTML(label)}${explainerMark('ci-bucket-' + bucketKey)}</h3>
        ${chartHead}
        <div class="ci-card-row">${items}</div>
      </section>
    `;
  };

  // Sentiment bucket renders identically now (uses same renderBucket).
  // Keep live F&G inline note for clarity on origin.
  const fgValue = fg && (fg.value != null ? fg.value : null);
  const fgLabel = fg && fg.valueClassification ? fg.valueClassification : (fg && fg.classification ? fg.classification : '');
  const sentimentExtra = fgValue != null ? `
    <div class="ci-fg-inline">
      <span class="dim">Live F&amp;G:</span>
      <strong>${escapeHTML(String(fgValue))}</strong>
      <span class="dim">${escapeHTML(fgLabel)}</span>
    </div>
  ` : '';

  // ----- Sentiment bucket — F&G card now hosts the dial gauge --------
  // v1.15: the Fear & Greed card renders a proper half-circle dial
  // instead of just a number. Other future sentiment indicators (if any
  // are added) still render as standard cards.
  const sentimentBucket = `
    <section class="ci-bucket">
      <h3 class="ci-bucket-head">${escapeHTML(bucketLabels.sentiment || 'Sentiment')}${explainerMark('ci-bucket-sentiment')}</h3>
      <div class="ci-card-row">${(byBucket.sentiment || []).map((i) => {
        const isFearGreed = i.id === 'sentiment_fear_greed';
        const val = i.currentValue != null ? Number(i.currentValue) : (fgValue != null ? Number(fgValue) : null);
        const score = renderCIScoreChip(i.currentScore);
        const spark = renderCISparkline(i.history || [], 'value', { width: 100, height: 28 });
        if (isFearGreed && val != null) {
          return `
            <div class="ci-card ci-card-v2 ci-card-fg ci-card-clickable" data-indicator-id="${escapeHTML(i.id)}" tabindex="0" role="button" aria-label="Open ${escapeHTML(i.displayName)} details">
              <div class="ci-card-head">
                <span class="ci-card-title">${escapeHTML(i.displayName)}</span>
                ${explainerMark(i.id) || `<span class="ci-info" title="${escapeHTML(i.tooltip || '')}">ⓘ</span>`}
              </div>
              <div class="ci-card-body ci-card-fg-body">
                ${renderCIFearGreedGauge(val, fgLabel)}
                <div class="ci-card-fg-meta">
                  ${score}
                  <div class="ci-card-spark">${spark}</div>
                </div>
              </div>
            </div>
          `;
        }
        return `
          <div class="ci-card ci-card-v2 ci-card-clickable" data-indicator-id="${escapeHTML(i.id)}" tabindex="0" role="button" aria-label="Open ${escapeHTML(i.displayName)} details">
            <div class="ci-card-head">
              <span class="ci-card-title">${escapeHTML(i.displayName)}</span>
              ${explainerMark(i.id) || `<span class="ci-info" title="${escapeHTML(i.tooltip || '')}">ⓘ</span>`}
            </div>
            <div class="ci-card-body">
              <div class="ci-card-val-row">
                <span class="ci-card-val">${val != null ? val.toFixed(2) : '—'}</span>
                ${score}
              </div>
              <div class="ci-card-spark">${spark}</div>
            </div>
          </div>
        `;
      }).join('')}</div>
    </section>
  `;

  // v1.15 — at-a-glance heatmap strip beneath the hero.
  const heatmapHTML = renderCIHeatmap(indicators);

  // v1.17 — time range dropdown options.
  const rangeOpts = CI_RANGE_OPTIONS.map((o) => {
    const sel = o.key === state.cryptoIndicators.rangeKey ? ' selected' : '';
    return `<option value="${o.key}"${sel}>${escapeHTML(o.label)}</option>`;
  }).join('');

  // v1.18 — drill-down modal HTML (rendered only when an indicator is
  // selected; null modalIndicatorId = no modal).
  const modalIndicator = state.cryptoIndicators.modalIndicatorId
    ? indicators.find((x) => x.id === state.cryptoIndicators.modalIndicatorId)
    : null;
  const modalHTML = modalIndicator
    ? renderCIModal(modalIndicator, indicators, state.cryptoIndicators.compareIds)
    : '';

  content.innerHTML = `
    <div class="crypto-indicators-tab">
      <div class="ci-toolbar">
        <button class="btn-ghost" id="ci-refresh" title="Fetch latest readings from FRED + CoinGecko + DefiLlama + Farside + F&G">⟳ Refresh now</button>
        <label class="ci-range-wrap dim" style="font-size:0.78rem">
          Range:
          <select id="ci-range" class="ci-range-select">${rangeOpts}</select>
        </label>
        <span class="dim" style="font-size:0.78rem; margin-left:auto">Auto-syncs daily at 00:30 UTC · v1.18 · click any card for details</span>
      </div>
      ${heroHTML}
      ${heatmapHTML}
      ${renderBucket('cowen')}
      ${renderBucket('pal')}
      ${renderBucket('universal')}
      ${sentimentBucket}
      <div class="ci-footer dim">
        Decision support only. Not financial advice. Composite tracks correlation, not causation.
      </div>
    </div>
    ${modalHTML}
  `;

  $('#ci-ism-upload')?.addEventListener('click', () => $('#ci-ism-file').click());
  $('#ci-ism-file')?.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    let payload;
    try { payload = JSON.parse(text); } catch (err) {
      alert('Invalid JSON: ' + err.message);
      return;
    }
    if (!payload.prints || !Array.isArray(payload.prints)) {
      alert('JSON must have a "prints" array. See https://ft.curranhouse.dev/help for the format.');
      return;
    }
    try {
      const resp = await fetch('/api/crypto-indicators/ism', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json();
      if (!resp.ok) { alert('Upload failed: ' + (data.error || `HTTP ${resp.status}`)); return; }
      alert(`✓ ISM data uploaded (${data.count} prints). Refreshing indicators…`);
      setTimeout(() => renderCryptoIndicators(), 600);
    } catch (err) {
      alert('Upload failed: ' + err.message);
    }
  });

  // v1.17 — time range selector
  $('#ci-range')?.addEventListener('change', (e) => {
    state.cryptoIndicators.rangeKey = e.target.value;
    renderCryptoIndicators();
  });

  // v1.17 — hero gauge expand/collapse
  $('#ci-hero-gauge')?.addEventListener('click', () => {
    state.cryptoIndicators.heroExpanded = !state.cryptoIndicators.heroExpanded;
    renderCryptoIndicators();
  });

  // Spec 9l D30 — sell-window thesis links open detail modal.
  document.querySelectorAll('.ci-sw-thesis').forEach((a) => {
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      openCryptoThesisDetail(a.dataset.sym, a.dataset.ver);
    });
  });

  // v1.18 — drill-down modal: card click opens modal
  document.querySelectorAll('.ci-card-clickable').forEach((card) => {
    const openModal = () => {
      const id = card.getAttribute('data-indicator-id');
      if (!id) return;
      state.cryptoIndicators.modalIndicatorId = id;
      state.cryptoIndicators.compareIds = [];
      renderCryptoIndicators();
    };
    card.addEventListener('click', openModal);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openModal();
      }
    });
  });

  // v1.18 — modal close handlers (X button, backdrop click, Escape)
  if (state.cryptoIndicators.modalIndicatorId) {
    const closeModal = () => {
      state.cryptoIndicators.modalIndicatorId = null;
      state.cryptoIndicators.compareIds = [];
      renderCryptoIndicators();
    };
    $('#ci-modal-close')?.addEventListener('click', closeModal);
    $('#ci-modal-backdrop')?.addEventListener('click', (e) => {
      // Only close when the backdrop itself is the click target — not its children.
      if (e.target === e.currentTarget) closeModal();
    });
    // Single global Esc listener; safe to re-attach because we keyed by
    // a marker function reference is overwritten on each render.
    document.removeEventListener('keydown', window.__ciModalEsc || (() => {}));
    window.__ciModalEsc = (e) => { if (e.key === 'Escape') closeModal(); };
    document.addEventListener('keydown', window.__ciModalEsc);

    // Compare-indicator dropdown: add a compare
    $('#ci-modal-compare-add')?.addEventListener('change', (e) => {
      const id = e.target.value;
      if (!id) return;
      const arr = state.cryptoIndicators.compareIds || [];
      if (!arr.includes(id) && arr.length < 2) {
        state.cryptoIndicators.compareIds = [...arr, id];
        renderCryptoIndicators();
      }
    });
    // Compare-indicator remove buttons
    document.querySelectorAll('.ci-modal-compare-remove').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-id');
        state.cryptoIndicators.compareIds = (state.cryptoIndicators.compareIds || []).filter((x) => x !== id);
        renderCryptoIndicators();
      });
    });
  } else {
    // Ensure stray Esc listener from a previous open is removed.
    if (window.__ciModalEsc) {
      document.removeEventListener('keydown', window.__ciModalEsc);
      window.__ciModalEsc = null;
    }
  }

  $('#ci-refresh')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = '⟳ Refreshing…';
    try {
      await api('/api/crypto-indicators/refresh', { method: 'POST' });
      setTimeout(() => renderCryptoIndicators(), 400);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = orig;
      alert(`Refresh failed: ${err.message}`);
    }
  });
}
// ---------- Spec 9k Phase A: Signals tab -------------------------------
//
// Insider Form 4 MVP. Congress + EO arrive in 9k.B; full UI polish (row
// expansion, ack workflow, gap report) in 9k.B/C.

if (!state.signalsFilter) {
  state.signalsFilter = { tier: '', range: 30, includeAcked: false, universe: '' };
}
// Per-section sort state. col ∈ {date, ticker, actor, amount, tier}; dir ∈ {asc, desc}.
if (!state.signalsSort) {
  state.signalsSort = {
    insider:         { col: 'date', dir: 'desc' },
    congress:        { col: 'date', dir: 'desc' },
    executive_order: { col: 'date', dir: 'desc' },
    oge_278t:        { col: 'date', dir: 'desc' },
    thirteenf:       { col: 'date', dir: 'desc' },
  };
}

// SC-24 — mandatory 278-T caveat label (spec §C / AC4). Mirrors the server
// constant signals.Caveat278T; the live value also arrives in API payloads.
const CAVEAT_278T = 'Periodic (~quarterly) · ~45-day lag · OGE value bands (not exact) · does not state who directed the trade.';
// SC-23 — mandatory 13F caveat label (spec §C / AC5). Mirrors signals.Caveat13F.
const CAVEAT_13F = 'Quarterly · ~45-day lag · long-equity + listed-options only · not the full book (no shorts / swaps / cash).';

const SIGNAL_TYPE_ICON = {
  insider: '📈',
  congress: '🏛',
  executive_order: '📜',
  oge_278t: '🏛️',
  thirteenf: '🏦',
};
const SIGNAL_TIER_PILL = {
  info:  '<span class="tier-pill info">INFO</span>',
  flag:  '<span class="tier-pill flag">FLAG</span>',
  alarm: '<span class="tier-pill alarm">ALARM</span>',
};

async function renderSignals() {
  const content = $('#content');
  content.innerHTML = `<div class="empty"><div>Loading signals…</div></div>`;
  const f = state.signalsFilter;
  const q = new URLSearchParams();
  if (f.tier) q.set('tier', f.tier);
  if (f.universe) q.set('universe', f.universe);
  q.set('range', String(f.range));
  if (f.includeAcked) q.set('include_acked', '1');

  let payload;
  try {
    payload = await api('/api/signals?' + q.toString());
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">error: ${escapeHTML(err.message)}</div></div>`;
    return;
  }
  const rows = payload.signals || [];
  const counts = payload.counts || { info: 0, flag: 0, alarm: 0 };
  state.signalsAlarmCount = counts.alarm || 0;
  state.signalsCongressFeed = payload.congressFeed || null; // SC-52 P5

  // SC-24 — named-individual watchlist (best-effort; panel hidden on error).
  let tracked = [];
  try {
    const tp = await api('/api/signals/tracked-individuals');
    tracked = tp.individuals || [];
  } catch (_) { /* panel simply won't render */ }

  // SC-23 — 13F institutional fund watchlist (best-effort).
  let funds = [];
  try {
    const fp = await api('/api/signals/tracked-funds');
    funds = fp.funds || [];
  } catch (_) { /* panel simply won't render */ }

  const REGIME_META = {
    executive_278t:    { label: 'OGE 278-T', cls: 'exec', hint: 'Files periodic transaction reports' },
    congressional_ptr: { label: 'STOCK Act PTR', cls: 'congress', hint: 'Files congressional PTRs' },
    none:              { label: 'No filings', cls: 'none', hint: 'No federal disclosure duty' },
  };
  const trackedPanel = tracked.length === 0 ? '' : `
    <section class="tracked-panel">
      <h3 class="signal-section-h">👤 Tracked individuals <span class="dim" style="font-size:0.85rem;font-weight:normal">${tracked.length}</span></h3>
      <div class="tracked-grid">
        ${tracked.map(t => {
          const m = REGIME_META[t.disclosureRegime] || REGIME_META.none;
          const sub = t.disclosureRegime === 'none'
            ? `<span class="tracked-nofile">no trade filings — tracked via linked tickers + news only</span>`
            : `<span class="dim">${t.signalCount} signal${t.signalCount === 1 ? '' : 's'} matched</span>`;
          return `
            <div class="tracked-card ${m.cls}">
              <div class="tracked-name">${escapeHTML(t.name)}<span class="regime-pill ${m.cls}" title="${escapeHTML(m.hint)}">${m.label}</span></div>
              ${t.role ? `<div class="dim" style="font-size:0.75rem">${escapeHTML(t.role)}</div>` : ''}
              <div class="tracked-sub">${sub}</div>
              ${t.notes ? `<div class="tracked-note dim">${escapeHTML(t.notes)}</div>` : ''}
            </div>`;
        }).join('')}
      </div>
      <div class="dim" style="font-size:0.72rem;margin-top:0.4rem">⚠️ ${escapeHTML(CAVEAT_278T)}</div>
    </section>`;

  // SC-23 — tracked 13F funds panel. Each card shows the latest-period diff
  // summary; "view changes" expands the per-position diff (AC3). The §C caveat
  // is non-negotiable on every view (AC5 / S-23a).
  const fundCard = (fn) => {
    const diffBits = [
      fn.diffNew ? `<span class="f13-chip new">+${fn.diffNew} new</span>` : '',
      fn.diffExit ? `<span class="f13-chip exit">−${fn.diffExit} exit</span>` : '',
      fn.diffIncrease ? `<span class="f13-chip inc">▲${fn.diffIncrease}</span>` : '',
      fn.diffDecrease ? `<span class="f13-chip dec">▼${fn.diffDecrease}</span>` : '',
    ].filter(Boolean).join(' ');
    const overlapBadge = fn.overlaps
      ? `<span class="f13-overlap" title="Changes touching your holdings / watchlist / sector ETFs">${fn.overlaps} overlap${fn.overlaps === 1 ? '' : 's'}${fn.alarms ? ` · ${fn.alarms} 🔴` : ''}</span>`
      : '';
    const period = fn.lastPeriod
      ? `<span class="dim">latest 13F: ${escapeHTML(fn.lastPeriod)} · ${fn.holdings} position${fn.holdings === 1 ? '' : 's'}</span>`
      : `<span class="dim">no filing pulled yet — hit ⟳ 13F</span>`;
    return `
      <div class="fund-card${fn.alarms ? ' has-alarm' : ''}">
        <div class="fund-head">
          <strong>${escapeHTML(fn.name)}</strong>
          <span class="fund-cik">CIK ${escapeHTML(fn.cik)}</span>
          <button class="btn-ghost btn-mini fund-remove" data-fund-remove="${escapeHTML(fn.cik)}" title="Stop tracking (keeps history)">remove</button>
        </div>
        <div class="fund-meta">${period}</div>
        ${diffBits || overlapBadge ? `<div class="fund-diffs">${diffBits} ${overlapBadge}</div>` : ''}
        ${fn.notes ? `<div class="tracked-note dim">${escapeHTML(fn.notes)}</div>` : ''}
        ${fn.lastPeriod ? `<button class="btn-ghost btn-mini fund-view" data-fund-view="${escapeHTML(fn.cik)}">view changes →</button>` : ''}
        <div class="fund-diff-detail" id="fund-diff-${escapeHTML(fn.cik)}" hidden></div>
      </div>`;
  };
  const fundsPanel = `
    <section class="tracked-panel funds-panel">
      <h3 class="signal-section-h">🏦 13F institutional funds <span class="dim" style="font-size:0.85rem;font-weight:normal">${funds.length}</span>
        <button class="btn-ghost btn-mini" id="funds-refresh" title="Pull each fund's latest 13F from SEC EDGAR + recompute diffs">⟳ 13F</button>
        <span class="dim" id="funds-refresh-status" style="font-size:0.74rem"></span>
      </h3>
      <div class="tracked-grid">
        ${funds.map(fundCard).join('') || '<div class="dim">No funds tracked. Add a 13F filer CIK below.</div>'}
      </div>
      <div class="fund-add-row">
        <input type="text" id="fund-add-cik" placeholder="fund CIK (e.g. 0002045724)" class="fund-add-input" />
        <input type="text" id="fund-add-name" placeholder="name (optional)" class="fund-add-input" />
        <button class="btn-ghost btn-mini" id="fund-add-btn">+ track fund</button>
      </div>
      <div class="dim" style="font-size:0.72rem;margin-top:0.4rem">⚠️ ${escapeHTML(CAVEAT_13F)}</div>
    </section>`;

  const tierChip = (key, label, count) => {
    const active = f.tier === key;
    return `<button class="ci-chip ${active ? 'active' : ''}" data-signal-tier="${key}">${label}${count != null ? ` <span class="dim">${count}</span>` : ''}</button>`;
  };
  const rangeChip = (n, label) => {
    const active = f.range === n;
    return `<button class="ci-chip ${active ? 'active' : ''}" data-signal-range="${n}">${label}</button>`;
  };
  const univChip = (key, label) => {
    const active = (f.universe || '') === key;
    return `<button class="ci-chip ${active ? 'active' : ''}" data-signal-universe="${key}">${label}</button>`;
  };

  const fmtAmt = (n) => n == null ? '—' : '$' + new Intl.NumberFormat('en-US', {maximumFractionDigits: 0}).format(n);

  const UNIV_BADGE = {
    owned:      '<span class="univ-badge owned" title="In holdings">💼</span>',
    watchlist:  '<span class="univ-badge watchlist" title="In watchlist">👁</span>',
    sector_etf: '<span class="univ-badge sector"  title="Sector ETF match">🏷</span>',
    unowned:    '',
  };
  // Split rows by signal type. Then sort each section by its own
  // sort-state (state.signalsSort[type]).
  const sectionsConfig = [
    { type: 'oge_278t',        label: '🏛️ Exec PTR (OGE 278-T)', endpoint: null, caveat: CAVEAT_278T },
    { type: 'thirteenf',       label: '🏦 13F Institutional',  endpoint: '/api/signals/refresh-13f', caveat: CAVEAT_13F },
    { type: 'insider',         label: '📈 Insider Form 4',     endpoint: '/api/signals/refresh-insiders' },
    { type: 'congress',        label: '🏛 Congress (PTRs)',    endpoint: '/api/signals/refresh-congress' },
    { type: 'executive_order', label: '📜 Executive Orders',   endpoint: '/api/signals/refresh-eo' },
  ];

  const sortRows = (xs, sort) => {
    const dir = sort.dir === 'asc' ? 1 : -1;
    const cmp = {
      date:   (a, b) => (a.eventDate || '').localeCompare(b.eventDate || ''),
      ticker: (a, b) => (a.ticker || '~').localeCompare(b.ticker || '~'),
      actor:  (a, b) => (a.actorName || '~').localeCompare(b.actorName || '~'),
      amount: (a, b) => (a.amountUsd || 0) - (b.amountUsd || 0),
      tier:   (a, b) => {
        const rank = { alarm: 0, flag: 1, info: 2 };
        return (rank[a.tier] ?? 9) - (rank[b.tier] ?? 9);
      },
    }[sort.col] || ((a, b) => 0);
    return [...xs].sort((a, b) => dir * cmp(a, b));
  };

  const sortHdr = (type, col, label, extraCls = '') => {
    const s = state.signalsSort[type];
    const active = s.col === col;
    const arrow = active ? (s.dir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="signal-sort ${extraCls}" data-sort-type="${type}" data-sort-col="${col}" style="cursor:pointer;user-select:none">${label}${arrow}</th>`;
  };

  const renderSection = (cfg) => {
    const sectionRows = sortRows(rows.filter(r => r.signalType === cfg.type), state.signalsSort[cfg.type]);
    const count = sectionRows.length;
    const body = sectionRows.length === 0
      ? `<tr><td colspan="9"><div class="empty"><div class="dim">No ${cfg.type.replace('_', ' ')} signals in window. Try widening Range or hit ⟳ Refresh all.</div></div></td></tr>`
      : sectionRows.map(buildRowHTML).join('');
    let feedLine = '';
    if (cfg.type === 'congress' && state.signalsCongressFeed && state.signalsCongressFeed.lastSyncAt) {
      const cf = state.signalsCongressFeed;
      feedLine = `<div class="dim" style="font-size:0.78rem;margin:0.1rem 0 0.4rem" title="Bargo is the only live Congress source; the Capitol Trades rows (${cf.legacyRows}) are history kept for reference">Bargo feed synced ${escapeHTML(cf.lastSyncAt.slice(0, 16).replace('T', ' '))} UTC${cf.lastStatus && cf.lastStatus !== 'ok' ? ` (latest run: ${escapeHTML(cf.lastStatus)})` : ''} · newest disclosure ${escapeHTML(cf.newestFiled || '—')} · newest trade ${escapeHTML(cf.newestTrade || '—')} · ${cf.houseMembers} House / ${cf.senateMembers} Senate members</div>`;
    }
    const caveatBanner = cfg.caveat
      ? `<div class="caveat-278t" title="Mandatory disclosure caveat">⚠️ ${escapeHTML(cfg.caveat)}</div>`
      : '';
    return `
      <section class="signal-section">
        <h3 class="signal-section-h">
          ${cfg.label} <span class="dim" style="font-size:0.85rem;font-weight:normal">${count} row${count === 1 ? '' : 's'}</span>
        </h3>
        ${caveatBanner}${feedLine}
        <div class="tablewrap">
          <table class="holdings signals-table">
            <thead>
              <tr>
                ${sortHdr(cfg.type, 'date',   'Date')}
                ${sortHdr(cfg.type, 'tier',   'Tier')}
                ${sortHdr(cfg.type, 'ticker', 'Ticker')}
                ${sortHdr(cfg.type, 'actor',  'Actor')}
                <th>Action</th>
                ${sortHdr(cfg.type, 'amount', 'Amount', 'num')}
                <th>Reason</th>
                <th>Source</th>
                <th></th>
              </tr>
            </thead>
            <tbody>${body}</tbody>
          </table>
        </div>
      </section>
    `;
  };

  content.innerHTML = `
    <div class="signals-tab">
      <div class="theses-toolbar" style="margin-bottom:0.6rem">
        <button class="btn-primary" id="signals-refresh-all"
                title="Run all four ingests in parallel">⟳ Refresh all signals</button>
        <span class="dim" id="signals-refresh-status" style="font-size:0.78rem"></span>
        <details style="margin-left:auto">
          <summary class="dim" style="font-size:0.78rem;cursor:pointer">individual triggers</summary>
          <div style="display:flex;gap:0.5rem;margin-top:0.4rem">
            <button class="btn-ghost" id="signals-refresh"            title="SEC EDGAR Form 4">⟳ Insiders</button>
            <button class="btn-ghost" id="signals-refresh-congress"   title="Bargo Congress feed">⟳ Congress</button>
            <button class="btn-ghost" id="signals-refresh-eo"         title="Federal Register">⟳ EO</button>
            <button class="btn-ghost" id="signals-refresh-committees" title="unitedstates/congress-legislators">⟳ Committees</button>
          </div>
        </details>
      </div>
      <div class="dim" style="font-size:0.75rem;margin-bottom:0.5rem">
        Auto-ingest daily: insiders 23:00 · congress 23:10 · EO 23:20 UTC · committees quarterly
      </div>

      <div class="signal-chip-row">
        <span class="dim" style="font-size:0.78rem">Tier:</span>
        ${tierChip('', 'All')}
        ${tierChip('alarm', '🔴 Alarm', counts.alarm)}
        ${tierChip('flag', '🟡 Flag', counts.flag)}
        ${tierChip('info', '⚪ Info', counts.info)}
      </div>
      <div class="signal-chip-row">
        <span class="dim" style="font-size:0.78rem">Range:</span>
        ${rangeChip(1, '24h')} ${rangeChip(7, '7d')} ${rangeChip(30, '30d')} ${rangeChip(90, '90d')}
      </div>
      <div class="signal-chip-row">
        <span class="dim" style="font-size:0.78rem">Universe:</span>
        ${univChip('', 'All')}
        ${univChip('owned', '💼 Owned')}
        ${univChip('watchlist', '👁 Watchlist')}
        ${univChip('sector_etf', '🏷 Sector ETF')}
        ${univChip('unowned', '🌐 Unowned')}
      </div>

      ${trackedPanel}

      ${fundsPanel}

      ${sectionsConfig.map(renderSection).join('')}

      <div class="ci-footer dim">
        Spec 9k Phase A + B — insider + congressional + EO. SC-24 named-figure tracker (OGE 278-T + linked tickers + EO cross-link). Telegram routing ships in v1.12.0.
        <br>Congress data: <a href="https://www.bargo.ai/free-apis/congress" target="_blank" rel="noopener noreferrer">Bargo</a> (built from official House and Senate disclosures; informational only, not investment advice). Disclosures can lag trades by up to ~45 days.
      </div>
    </div>
  `;

  // Helper used by renderSection above.
  function buildRowHTML(r) {
    const univ = UNIV_BADGE[r.universe] || '';
    const eoLine = (r.signalType === 'executive_order' && r.notes)
      ? `<span class="dim" style="font-size:0.78rem"><em>${escapeHTML(r.notes)}</em></span>` : '';
    const issuerLine = r.issuerName ? `<br><span class="dim" style="font-size:0.72rem">${escapeHTML(r.issuerName)}</span>` : '';
    const sectorLine = r.sector ? `<br><span class="sector-chip">${escapeHTML(r.sector)}</span>` : '';
    let tickerLink;
    if (r.ticker) {
      tickerLink = `${univ}<strong>${escapeHTML(r.ticker)}</strong>${issuerLine}${sectorLine}`;
    } else if (eoLine) {
      tickerLink = `${eoLine}${sectorLine}`;
    } else {
      tickerLink = '<span class="dim">—</span>';
    }
    const actor = r.actorName ? `${escapeHTML(r.actorName)}${r.actorRole ? `<br><span class="dim" style="font-size:0.75rem">${escapeHTML(r.actorRole)}</span>` : ''}` : '<span class="dim">—</span>';
    const action = r.action ? `<span class="${r.action === 'BUY' ? 'gain' : r.action === 'SELL' ? 'loss' : 'dim'}">${escapeHTML(r.action)}</span>` : '—';
    let reasonChips = '';
    if (r.alarmReasons) {
      try {
        const parsed = JSON.parse(r.alarmReasons);
        reasonChips = parsed.map(s => `<span class="reason-chip">${escapeHTML(s)}</span>`).join(' ');
      } catch (_) {}
    }
    return `
      <tr class="signal-row ${r.acknowledged ? 'acked' : ''}" data-signal-id="${r.id}">
        <td><span>${escapeHTML(r.eventDate)}</span>${r.filedDate && r.filedDate !== r.eventDate ? `<br><span class="dim" style="font-size:0.72rem">filed ${escapeHTML(r.filedDate)}</span>` : ''}</td>
        <td>${SIGNAL_TIER_PILL[r.tier] || r.tier}</td>
        <td>${tickerLink}</td>
        <td>${actor}</td>
        <td>${action}</td>
        <td class="num">${r.amountUsd == null ? (r.amountBucket ? `<span class="band-cell" title="OGE value band — not an exact figure">${escapeHTML(r.amountBucket)}</span>` : '—') : '$' + new Intl.NumberFormat('en-US', {maximumFractionDigits: 0}).format(r.amountUsd)}</td>
        <td>${reasonChips}</td>
        <td>${r.sourceUrl ? `<a href="${escapeHTML(r.sourceUrl)}" target="_blank" rel="noopener" class="dim" title="Open source">↗</a>` : ''}</td>
        <td>${r.acknowledged ? '<span class="dim">✓</span>' : `<button class="row-mini" data-signal-ack="${r.id}" title="Acknowledge">ack</button>`}</td>
      </tr>
    `;
  }

  // Wire interactions.
  for (const btn of document.querySelectorAll('[data-signal-tier]')) {
    btn.addEventListener('click', () => { state.signalsFilter.tier = btn.dataset.signalTier; renderSignals(); });
  }
  for (const btn of document.querySelectorAll('[data-signal-range]')) {
    btn.addEventListener('click', () => { state.signalsFilter.range = parseInt(btn.dataset.signalRange, 10); renderSignals(); });
  }
  for (const btn of document.querySelectorAll('[data-signal-universe]')) {
    btn.addEventListener('click', () => { state.signalsFilter.universe = btn.dataset.signalUniverse; renderSignals(); });
  }
  // Sort-header clicks: toggle dir on same col, switch to new col defaults desc.
  for (const th of document.querySelectorAll('[data-sort-type]')) {
    th.addEventListener('click', () => {
      const type = th.dataset.sortType;
      const col = th.dataset.sortCol;
      const s = state.signalsSort[type];
      if (s.col === col) {
        s.dir = s.dir === 'asc' ? 'desc' : 'asc';
      } else {
        s.col = col;
        s.dir = 'desc';
      }
      renderSignals();
    });
  }
  for (const btn of document.querySelectorAll('[data-signal-ack]')) {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.signalAck;
      try {
        await api('/api/signals/' + id + '/ack', { method: 'POST' });
        renderSignals();
      } catch (err) {
        alert('Ack failed: ' + err.message);
      }
    });
  }
  const wireSignalsRefreshBtn = (id, endpoint) => {
    $(id)?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      const orig = btn.textContent;
      btn.textContent = '⟳ Started — polling…';
      try {
        await api(endpoint, { method: 'POST' });
        const baseline = (state.signalsRows || []).length;
        for (let i = 0; i < 12; i++) {
          await new Promise((r) => setTimeout(r, 10000));
          try {
            const data = await api(`/api/signals?range=${state.signalsRange || 30}`);
            if ((data.signals || []).length !== baseline) {
              await renderSignals();
              return;
            }
          } catch { /* keep polling */ }
          btn.textContent = `⟳ Still running… (${(i + 1) * 10}s)`;
        }
        btn.disabled = false;
        btn.textContent = orig;
        await renderSignals();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = orig;
        alert('Refresh failed: ' + err.message);
      }
    });
  };
  wireSignalsRefreshBtn('#signals-refresh',            '/api/signals/refresh-insiders');
  wireSignalsRefreshBtn('#signals-refresh-congress',   '/api/signals/refresh-congress');
  wireSignalsRefreshBtn('#signals-refresh-eo',         '/api/signals/refresh-eo');
  wireSignalsRefreshBtn('#signals-refresh-committees', '/api/signals/refresh-committees');

  // ⟳ Refresh all signals — fires all four endpoints in parallel and
  // polls /api/signals every 10s until the row count changes or we
  // time out at ~2 min. Status text updates inline.
  $('#signals-refresh-all')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const status = $('#signals-refresh-status');
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = '⟳ All started — polling…';
    const targets = [
      ['insiders',   '/api/signals/refresh-insiders'],
      ['congress',   '/api/signals/refresh-congress'],
      ['EO',         '/api/signals/refresh-eo'],
      ['committees', '/api/signals/refresh-committees'],
    ];
    // Fire all four; tolerate individual failures.
    const launched = [];
    for (const [name, ep] of targets) {
      try {
        await api(ep, { method: 'POST' });
        launched.push(name);
      } catch (err) {
        if (status) status.textContent = `(${name} failed: ${err.message})`;
      }
    }
    if (status) status.textContent = `Running: ${launched.join(', ')}`;

    // Poll for new rows. Baseline = current count.
    const baseline = rows.length;
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 10000));
      try {
        const data = await api(`/api/signals?range=${state.signalsFilter.range || 30}`);
        if ((data.signals || []).length !== baseline) {
          await renderSignals();
          return;
        }
      } catch { /* keep polling */ }
      btn.textContent = `⟳ Still running… (${(i + 1) * 10}s)`;
    }
    btn.disabled = false;
    btn.textContent = orig;
    if (status) status.textContent = 'done (no new rows)';
    await renderSignals();
  });

  // ---- SC-23 13F funds panel wiring ----
  // Refresh: background EDGAR pull for all funds, then re-render.
  $('#funds-refresh')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const status = $('#funds-refresh-status');
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = '⟳ pulling…';
    try {
      await api('/api/signals/refresh-13f', { method: 'POST' });
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 10000));
        if (status) status.textContent = `EDGAR pull running… (${(i + 1) * 10}s)`;
        if (i >= 2) { await renderSignals(); return; }
      }
      await renderSignals();
    } catch (err) {
      btn.disabled = false; btn.textContent = orig;
      if (status) status.textContent = `failed: ${err.message}`;
    }
  });
  // Add a fund CIK.
  $('#fund-add-btn')?.addEventListener('click', async () => {
    const cik = ($('#fund-add-cik')?.value || '').trim();
    const name = ($('#fund-add-name')?.value || '').trim();
    if (!cik) { $('#fund-add-cik')?.focus(); return; }
    try {
      await api('/api/signals/tracked-funds', { method: 'POST', body: JSON.stringify({ cik, name }) });
      await renderSignals();
    } catch (err) { alert('Add fund failed: ' + err.message); }
  });
  // Remove a fund.
  for (const btn of document.querySelectorAll('[data-fund-remove]')) {
    btn.addEventListener('click', async () => {
      const cik = btn.dataset.fundRemove;
      if (!confirm(`Stop tracking CIK ${cik}? (history is kept)`)) return;
      try {
        await api('/api/signals/tracked-funds/remove', { method: 'POST', body: JSON.stringify({ cik }) });
        await renderSignals();
      } catch (err) { alert('Remove failed: ' + err.message); }
    });
  }
  // View per-position diff detail (AC3).
  for (const btn of document.querySelectorAll('[data-fund-view]')) {
    btn.addEventListener('click', async () => {
      const cik = btn.dataset.fundView;
      const box = document.getElementById('fund-diff-' + cik);
      if (!box) return;
      if (!box.hidden) { box.hidden = true; btn.textContent = 'view changes →'; return; }
      btn.textContent = 'loading…';
      try {
        const data = await api('/api/signals/fund-13f-diffs?cik=' + encodeURIComponent(cik));
        const diffs = data.diffs || [];
        if (diffs.length === 0) {
          box.innerHTML = '<div class="dim" style="font-size:0.78rem">No quarter-over-quarter changes (need two filed periods).</div>';
        } else {
          const ctLabel = { new: '+ NEW', exit: '− EXIT', increase: '▲ INC', decrease: '▼ DEC' };
          box.innerHTML = `<table class="holdings f13-diff-table"><thead><tr>
              <th>Change</th><th>Ticker / Issuer</th><th>Type</th><th class="num">Value</th><th>Flags</th>
            </tr></thead><tbody>${diffs.map(d => {
              const tierCls = d.tier === 'alarm' ? 'alarm' : d.tier === 'flag' ? 'flag' : 'info';
              const tkr = d.ticker
                ? `<strong>${escapeHTML(d.ticker)}</strong>`
                : `<span class="dim" title="CUSIP not mapped — flagged, not guessed">${escapeHTML(d.cusip)} ⚑</span>`;
              const iss = d.issuerName ? `<br><span class="dim" style="font-size:0.72rem">${escapeHTML(d.issuerName)}</span>` : '';
              const pc = d.putCall ? `<span class="f13-chip ${d.putCall === 'put' ? 'exit' : 'inc'}">${d.putCall.toUpperCase()}</span>` : '';
              const val = d.newValue != null ? '$' + fmtUSDShort(d.newValue) : (d.priorValue != null ? '(was $' + fmtUSDShort(d.priorValue) + ')' : '—');
              const flags = (d.reasons || []).map(rsn => `<span class="f13-reason">${escapeHTML(rsn)}</span>`).join(' ');
              return `<tr class="tier-row ${tierCls}">
                <td>${SIGNAL_TIER_PILL[d.tier] || ''} ${ctLabel[d.changeType] || d.changeType}</td>
                <td>${tkr}${iss}</td><td>${pc || '<span class="dim">equity</span>'}</td>
                <td class="num">${val}</td><td>${flags}</td>
              </tr>`;
            }).join('')}</tbody></table>
            <div class="dim" style="font-size:0.7rem;margin-top:0.3rem">⚠️ ${escapeHTML(CAVEAT_13F)}</div>`;
        }
        box.hidden = false;
        btn.textContent = 'hide changes';
      } catch (err) {
        btn.textContent = 'view changes →';
        alert('Load diffs failed: ' + err.message);
      }
    });
  }
}

// Compact USD formatter for the 13F panel (mirrors Go formatUSDShort).
function fmtUSDShort(v) {
  if (v == null) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(1) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return String(Math.round(v));
}

// SC-38 — Thesis Calibration (forward · price-return-since-lock · thesis-level).
// Read-only over /api/calibration/theses; never adjusts a band/weight/pillar.
function renderThesisCalibrationPanel(tc) {
  if (!tc || !tc.summary) return '';
  const s = tc.summary;
  const rows = tc.rows || [];
  const no = tc.noOutcomeData || [];
  const W = 540, H = 300, ml = 56, mr = 16, mt = 14, mb = 40;
  const pw = W - ml - mr, ph = H - mt - mb;
  const xmin = 0, xmax = 16;
  let ymin = 0, ymax = 0;
  for (const p of rows) { ymin = Math.min(ymin, p.excessReturn); ymax = Math.max(ymax, p.excessReturn); }
  ymin = Math.min(ymin, -0.05); ymax = Math.max(ymax, 0.05);
  const yp = (ymax - ymin) * 0.1 || 0.05; ymin -= yp; ymax += yp;
  const sx = (v) => ml + (v - xmin) / (xmax - xmin) * pw;
  const sy = (v) => mt + (ymax - v) / (ymax - ymin) * ph;
  const xticks = [0, 4, 8, 12, 16].map(v =>
    `<line x1="${sx(v)}" y1="${mt}" x2="${sx(v)}" y2="${H - mb}" class="tc-grid"/><text x="${sx(v)}" y="${H - mb + 15}" class="tc-axl" text-anchor="middle">${v}</text>`).join('');
  const yticks = [ymax, (ymax + ymin) / 2, ymin].map(v =>
    `<text x="${ml - 8}" y="${sy(v) + 3}" class="tc-axl" text-anchor="end">${(v * 100).toFixed(0)}%</text>`).join('');
  const dots = rows.map(p => {
    const cls = p.tooFresh ? 'tc-dot tc-fresh' : 'tc-dot';
    const title = `${p.ticker} · score ${p.score}/${p.maxScore} · ${p.holdingPeriodTradingDays}td · abs ${(p.absoluteReturn * 100).toFixed(1)}% · excess ${(p.excessReturn * 100).toFixed(1)}%${p.tooFresh ? ' · too fresh (<20td)' : ''}`;
    return `<circle cx="${sx(p.score).toFixed(1)}" cy="${sy(p.excessReturn).toFixed(1)}" r="4" class="${cls}"><title>${escapeHTML(title)}</title></circle>`;
  }).join('');
  const svg = `<svg viewBox="0 0 ${W} ${H}" class="tc-svg" role="img" aria-label="Thesis calibration scatter: score vs excess return">
    ${xticks}${yticks}
    <line x1="${ml}" y1="${sy(0)}" x2="${W - mr}" y2="${sy(0)}" class="tc-zero"/>
    ${dots}
    <text x="${ml + pw / 2}" y="${H - 2}" class="tc-axl" text-anchor="middle">Thesis score</text>
    <text transform="translate(13 ${mt + ph / 2}) rotate(-90)" class="tc-axl" text-anchor="middle">Excess return vs SPY</text>
  </svg>`;
  const statLine = (s.correlationEligible && s.spearmanRho != null)
    ? `Spearman &rho; = <strong>${s.spearmanRho.toFixed(2)}</strong> <span class="dim">(n=${s.spearmanN}, horizon: median ${s.medianHoldingDays} trading days since lock)</span>`
    : `<span class="dim">Sample insufficient for a correlation stat (n=${s.nSettled}, need 30).</span>`;
  let verdictLine;
  if (s.verdictEligible && s.spearmanRho != null) {
    if (s.spearmanRho > 0) verdictLine = `Framework <strong class="gain">appears calibrated</strong> (positive rank correlation). No auto-adjustment.`;
    else if (s.spearmanRho < 0) verdictLine = `Framework <strong class="loss">appears miscalibrated</strong> (flat/negative) — flag for human review. No auto-adjustment.`;
    else verdictLine = `Neutral — no clear rank relationship. No auto-adjustment.`;
  } else {
    verdictLine = `<span class="dim">Sample insufficient for a calibration verdict (n=${s.nSettled}, need 50).</span>`;
  }
  const noFoot = no.length
    ? `<div class="tc-foot dim">No outcome data (excluded, never zero-filled): ${no.map(n => `${escapeHTML(n.ticker)} (${escapeHTML(n.reason)})`).join(', ')}.</div>`
    : '';
  return `
    <h4 class="rh-side" style="margin-top:1.4rem">Thesis Calibration <span class="dim" style="font-size:0.78rem; font-weight:normal">(forward · price-return-since-lock · thesis-level)</span></h4>
    <div class="tc-contrast dim">Forward, thesis-level, n=${s.n} (excess vs SPY = headline). Distinct from the realised trade-level calibration above (dormant until trades close). Grey points are too fresh (&lt;20 trading days) and excluded from the stat.</div>
    <div class="tc-panel">
      <div class="tc-svgwrap">${svg}</div>
      <div class="tc-stats">
        <div class="tc-stat">${statLine}</div>
        <div class="tc-verdict">${verdictLine}</div>
        <div class="tc-median dim">Median excess ${(s.medianExcess * 100).toFixed(1)}% · mean ${(s.meanExcess * 100).toFixed(1)}% · ${s.tooFreshCount} too-fresh of ${s.n}.</div>
      </div>
    </div>
    <div class="tc-disclosure">Descriptive only. All theses were locked within one ~2-month regime, so cross-thesis returns partly reflect lock-timing, not score quality. This view is watched forward — it grows more reliable as sample and horizon grow. It never adjusts any band or weight.</div>
    ${noFoot}`;
}

async function renderPerformance() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading performance…</div>';

  let overview, cohorts, calib, thesisCalib;
  try {
    [overview, cohorts, calib, thesisCalib] = await Promise.all([
      api(`/api/performance/overview?window=${state.perfWindow}`),
      api(`/api/performance/cohorts?window=${state.perfWindow}`),
      api('/api/performance/calibration'),
      api('/api/calibration/theses').catch(() => null),
    ]);
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">performance failed: ${escapeHTML(err.message)}</div></div>`;
    return;
  }

  const m = overview.metrics || {};
  const isEmpty = (m.count || 0) === 0;

  // Window selector + export button at top.
  const windows = [['all','All-time'],['365d','Last 365 days'],['90d','Last 90 days'],['30d','Last 30 days']];
  const windowSel = windows.map(([v,l]) =>
    `<button class="ct-btn ${v === state.perfWindow ? 'active' : ''}" data-pwin="${v}">${escapeHTML(l)}</button>`).join('');

  // Headline KPIs.
  const kpiCard = (label, value, sub, tone) => `
    <div class="kpi-card">
      <div class="kpi-label">${label}</div>
      <div class="kpi-value num ${tone || ''}">${value}</div>
      <div class="kpi-sub num ${tone === 'gain' ? 'gain' : tone === 'loss' ? 'loss' : 'dim'}">${sub || '&nbsp;'}</div>
    </div>
  `;
  const winRatePct = isEmpty ? '—' : `${(m.winRate * 100).toFixed(1)}%`;
  const expectancyStr = isEmpty ? '—' : `${m.expectancy >= 0 ? '+' : ''}${m.expectancy.toFixed(2)}R`;
  const expectancyTone = isEmpty ? '' : m.expectancy >= 0.5 ? 'gain' : m.expectancy >= 0 ? '' : 'loss';
  const pnlStr = isEmpty ? '—' : `${m.totalPnlUsd >= 0 ? '+' : '-'}$${fmtNum0.format(Math.abs(m.totalPnlUsd))}`;
  const pnlTone = isEmpty ? '' : m.totalPnlUsd > 0 ? 'gain' : m.totalPnlUsd < 0 ? 'loss' : '';

  const kpiRow = `
    <div class="kpi-row">
      ${kpiCard('Trades', isEmpty ? '—' : String(m.count), isEmpty ? '' : `${m.winCount} winners · ${m.lossCount} losers`, '')}
      ${kpiCard('Win rate', winRatePct, isEmpty ? '' : `avg winner +${m.avgWinnerR.toFixed(2)}R · avg loser ${m.avgLoserR.toFixed(2)}R`, '')}
      ${kpiCard('Expectancy', expectancyStr, 'per trade', expectancyTone)}
      ${kpiCard('Realized P&L', pnlStr, isEmpty ? '' : `avg hold ${m.avgHoldDays.toFixed(0)}d`, pnlTone)}
    </div>
  `;

  // R-multiple histogram.
  const histMax = (overview.histogram || []).reduce((mx, b) => Math.max(mx, b.count), 0);
  const histBars = (overview.histogram || []).map(b => {
    const h = histMax > 0 ? (b.count / histMax) * 70 : 0;
    const tone = b.label.startsWith('+') || b.label.startsWith('≥+') ? 'gain' : b.label.startsWith('0') ? 'dim' : 'loss';
    return `
      <div class="hist-col">
        <div class="hist-bar-wrap"><div class="hist-bar ${tone}" style="height:${h}px"></div></div>
        <div class="hist-count num">${b.count || ''}</div>
        <div class="hist-label dim">${escapeHTML(b.label)}</div>
      </div>
    `;
  }).join('');

  // Equity curve (SVG line).
  const equity = overview.equity || [];
  let equityHTML = '';
  if (equity.length >= 2) {
    const W = 800, H = 200, P = 20;
    const minV = Math.min(...equity.map(e => e.portfolioValue));
    const maxV = Math.max(...equity.map(e => e.portfolioValue));
    const rng = Math.max(1, maxV - minV);
    const pts = equity.map((e, i) => {
      const x = P + (i / (equity.length - 1)) * (W - 2 * P);
      const y = H - P - ((e.portfolioValue - minV) / rng) * (H - 2 * P);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const peak = equity.reduce((mx, e) => e.portfolioValue > mx.portfolioValue ? e : mx, equity[0]);
    const cur = equity[equity.length - 1];
    const maxDd = equity.reduce((mn, e) => e.drawdownFromPeak < mn.drawdownFromPeak ? e : mn, equity[0]);
    equityHTML = `
      <h4 class="rh-side" style="margin-top:1rem">Equity curve · ${equity.length} days</h4>
      <div class="equity-wrap">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%; height:200px; background:rgb(var(--color-surface-sunken)); border-radius:var(--radius); border:1px solid rgb(var(--color-border))">
          <polyline fill="none" stroke="rgb(var(--color-accent))" stroke-width="1.6" points="${pts}"/>
        </svg>
        <div class="equity-summary dim">
          Start $${fmtNum0.format(equity[0].portfolioValue)}
          · Peak $${fmtNum0.format(peak.portfolioValue)} (${escapeHTML(peak.date)})
          · Current $${fmtNum0.format(cur.portfolioValue)}
          · Max DD ${maxDd.drawdownFromPeak.toFixed(2)}%
          · Time underwater ${overview.underwaterPct.toFixed(0)}%
        </div>
      </div>
    `;
  }

  // Cohort breakdown table — group cohorts by family.
  const byFamily = {};
  for (const c of cohorts.cohorts || []) {
    const fam = c.key.includes(':') ? c.key.split(':')[0] : 'all';
    (byFamily[fam] = byFamily[fam] || []).push(c);
  }
  const familyOrder = ['all', 'kind', 'setup', 'regime', 'percoco', 'jordi', 'cowen', 'hold', 'exit'];
  const familyLabels = {
    all: 'Overall', kind: 'By kind', setup: 'By setup type', regime: 'By regime',
    percoco: 'By Percoco score', jordi: 'By Jordi score', cowen: 'By Cowen score',
    hold: 'By holding period', exit: 'By exit reason',
  };
  const cohortSections = familyOrder.filter(f => byFamily[f]).map(fam => {
    const rows = byFamily[fam].map(c => {
      const expTone = c.expectancy >= 0.5 ? 'gain' : c.expectancy < 0 ? 'loss' : 'dim';
      const lowConfTag = c.lowConfidence ? '<span class="dim" style="font-size:0.7rem"> (n&lt;5)</span>' : '';
      return `
        <tr data-cohort="${escapeHTML(c.key)}">
          <td>${escapeHTML(c.label)}${lowConfTag}</td>
          <td class="num">${c.tradeCount}</td>
          <td class="num">${(c.winRate * 100).toFixed(0)}%</td>
          <td class="num">${c.avgWinR ? c.avgWinR.toFixed(2) : '—'}R / ${c.avgLossR ? c.avgLossR.toFixed(2) : '—'}R</td>
          <td class="num ${expTone}">${c.expectancy >= 0 ? '+' : ''}${c.expectancy.toFixed(2)}R</td>
          <td class="num ${c.totalPnlUsd > 0 ? 'gain' : c.totalPnlUsd < 0 ? 'loss' : ''}">
            ${c.totalPnlUsd >= 0 ? '+' : '-'}$${fmtNum0.format(Math.abs(c.totalPnlUsd))}
          </td>
        </tr>
      `;
    }).join('');
    return `
      <h4 class="rh-side" style="margin-top:1rem">${escapeHTML(familyLabels[fam] || fam)}</h4>
      <div class="tablewrap"><table class="holdings perf-cohort"><thead><tr>
        <th>Cohort</th><th class="num">N</th><th class="num">Win%</th>
        <th class="num">Avg win / loss R</th><th class="num">Expectancy</th><th class="num">$ P&L</th>
      </tr></thead><tbody>${rows}</tbody></table></div>
    `;
  }).join('');

  // Calibration panel.
  const calibBlocks = (calib.frameworks || []).map(fw => {
    const buckets = ['le-8','9-12','13-16'];
    const rows = buckets.map(b => {
      const v = fw.buckets[b] || 0;
      const n = fw.counts[b] || 0;
      const tone = v >= 0.5 ? 'gain' : v >= 0 ? '' : 'loss';
      const icon = v >= 0.5 ? '✓' : v >= 0 ? '⚠' : '✗';
      return `<li><span>${escapeHTML(b)}</span> → <span class="num ${tone}">${v >= 0 ? '+' : ''}${v.toFixed(2)}R</span> <span class="dim">${icon} n=${n}</span></li>`;
    }).join('');
    let banner = '';
    if (!fw.sufficient) {
      banner = '<div class="dim" style="font-size:0.78rem; font-style:italic">Insufficient data (need ≥5 trades per bucket) — treat as informational only.</div>';
    } else if (!fw.monotonic) {
      banner = `<div class="loss" style="font-size:0.8rem">⚠ Non-monotonic: ${escapeHTML(fw.warning)}</div>`;
    } else {
      banner = '<div class="gain" style="font-size:0.8rem">✓ Monotonic — framework is well-calibrated.</div>';
    }
    return `
      <div class="calib-fw">
        <h4 class="rh-side">${escapeHTML(fw.framework)}</h4>
        <ul class="calib-list">${rows}</ul>
        ${banner}
      </div>
    `;
  }).join('');

  // Empty state guidance.
  const emptyBanner = isEmpty ? `
    <div class="stale-banner">
      ⚠ No closed trades yet. The Performance tab fills in once positions
      open + close (via soft-delete on the holdings table). Run
      <code>sudo -u ft /opt/ft/bin/ft perf-derive</code> if you've
      already had closures and want to re-derive.
    </div>
  ` : '';

  // SC-26 — the Performance tab's home/primary content is the SC-17 eToro
  // realised history (real P&L from performance_history). The FT-native
  // regime-cohort analytics below are relabelled "Forward-looking" — they
  // populate as FT logs its own trades (closed_trades/performance_snapshots).
  // Currency follows the existing display_currency cookie convention (no
  // summary payload is guaranteed on this tab, so read it directly).
  const ccyMatch = document.cookie.match(/(?:^|;\s*)display_currency=(EUR|USD)/);
  const perfCcy = ccyMatch ? ccyMatch[1] : 'USD';

  content.innerHTML = `
    <div id="etoro-perf-panel" class="etoro-perf"></div>

    <div class="perf-forward">
      <div class="perf-forward-head">
        <h3 class="perf-section-title">Forward-looking — populates as FT logs its own trades</h3>
        <p class="dim perf-forward-note">
          FT-native regime-cohort analytics from FT's own logged closures
          (separate from the eToro realised history above). Sample sizes below
          n=5 are dimmed as low-confidence.
        </p>
      </div>
      <div class="perf-toolbar">
        <div class="currency-toggle" role="tablist">${windowSel}</div>
        <a class="btn-ghost" href="/api/performance/export.csv" download>Export CSV</a>
      </div>
      ${emptyBanner}
      ${kpiRow}
      <h4 class="rh-side" style="margin-top:1rem">R-multiple distribution</h4>
      <div class="hist-row">${histBars}</div>
      ${equityHTML}
      <h4 class="rh-side" style="margin-top:1.2rem">Methodology calibration <span class="dim" style="font-size:0.78rem; font-weight:normal">(does scoring trades higher produce better outcomes?)</span></h4>
      <div class="calib-row">${calibBlocks}</div>
      ${renderThesisCalibrationPanel(thesisCalib)}
      <h4 class="rh-side" style="margin-top:1.2rem">Cohort breakdown</h4>
      ${cohortSections || '<div class="dim">No cohort data yet.</div>'}
    </div>
  `;

  // SC-26 — mount the eToro realised history as the tab's primary surface.
  renderEtoroPerformance(perfCcy);

  // Window selector clicks.
  document.querySelectorAll('[data-pwin]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.perfWindow = btn.dataset.pwin;
      renderPerformance();
    });
  });
  // Cohort row click → drill-down (alert for v1 since the modal would be huge)
  document.querySelectorAll('tr[data-cohort]').forEach(row => {
    row.style.cursor = 'pointer';
    row.addEventListener('click', () => openPerfCohortDrill(row.dataset.cohort));
  });
}

async function openPerfCohortDrill(key) {
  let d;
  try {
    d = await api(`/api/performance/cohort/${encodeURIComponent(key)}?window=${state.perfWindow}`);
  } catch (e) {
    alert('drill-down failed: ' + e.message);
    return;
  }
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  const tradeRows = (d.trades || []).map(t => `
    <tr>
      <td>${escapeHTML(new Date(t.openedAt).toLocaleDateString())} → ${escapeHTML(new Date(t.closedAt).toLocaleDateString())}</td>
      <td><strong>${escapeHTML(t.ticker)}</strong> <span class="dim">${escapeHTML(t.kind)}</span></td>
      <td>${escapeHTML(t.setupType || '—')}</td>
      <td>${escapeHTML(t.exitReason)}</td>
      <td class="num">$${fmtNum2.format(t.entryPrice)}</td>
      <td class="num">$${fmtNum2.format(t.exitPriceAvg)}</td>
      <td class="num ${t.realizedRMultiple > 0 ? 'gain' : 'loss'}">${t.realizedRMultiple >= 0 ? '+' : ''}${t.realizedRMultiple.toFixed(2)}R</td>
      <td class="num ${t.realizedPnlUsd > 0 ? 'gain' : 'loss'}">${t.realizedPnlUsd >= 0 ? '+' : '-'}$${fmtNum0.format(Math.abs(t.realizedPnlUsd))}</td>
    </tr>
  `).join('') || '<tr><td colspan="8" class="dim" style="text-align:center">No trades.</td></tr>';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" style="max-width:900px" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">${escapeHTML(d.label)}</div>
            <div class="desc dim">${d.trades.length} trade${d.trades.length === 1 ? '' : 's'} · window: ${escapeHTML(d.window)}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="tablewrap"><table class="holdings"><thead><tr>
            <th>Opened → Closed</th><th>Ticker</th><th>Setup</th><th>Exit</th>
            <th class="num">Entry</th><th class="num">Exit</th>
            <th class="num">R</th><th class="num">P&L</th>
          </tr></thead><tbody>${tradeRows}</tbody></table></div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
}

// ============================================================================
// Spec 11b — Command palette (Cmd/Ctrl+K)
// ============================================================================
//
// One overlay, one search input, fuzzy-filtered list of jumpable items:
//   - Tabs (Summary / Stocks / Crypto / …)
//   - Active holdings by ticker (jump to detail page)
//   - Watchlist entries
//   - Actions: refresh, import CSV, add stock, add crypto, …
//
// Keys when open:
//   Esc            close
//   Up/Down        move highlight
//   Enter          activate
//   Cmd/Ctrl+K     also closes (toggle)
//
// Keys when closed (only when no input is focused):
//   Cmd/Ctrl+K     open palette
//   /              same (treat as quick-search)

let _cmdPaletteEls = null; // { root, input, list }
let _cmdPaletteItems = [];
let _cmdPaletteFiltered = [];
let _cmdPaletteCursor = 0;

// Build candidate items each open — holdings/watchlist may have changed.
async function buildCommandPaletteItems() {
  const items = [];
  // Tabs.
  const tabs = [
    { id: 'summary',     label: 'Summary' },
    { id: 'stocks',      label: 'Stocks & ETFs' },
    { id: 'crypto',      label: 'Crypto' },
    { id: 'performance', label: 'Performance' },
    { id: 'screener',    label: 'Screener' },
    { id: 'watchlist',   label: 'Watchlist' },
    { id: 'heatmap',     label: 'Heatmap' },
    { id: 'news',        label: 'News' },
    { id: 'crypto-news', label: 'Crypto News' },
    { id: 'settings',    label: 'Settings' },
  ];
  for (const t of tabs) {
    items.push({
      kind: 'tab',
      label: 'Go to ' + t.label,
      hint: 'tab',
      sort: 'a' + t.id,
      action: () => switchTab(t.id),
    });
  }
  // Actions.
  items.push(
    { kind: 'action', label: 'Refresh market data',  hint: 'action', sort: 'b1', action: () => onRefresh() },
    { kind: 'action', label: 'Import xlsx / csv',    hint: 'action', sort: 'b2', action: () => openImportModal() },
    { kind: 'action', label: 'Export master xlsx',   hint: 'action', sort: 'b3', action: () => onExport() },
    { kind: 'action', label: 'Add stock',            hint: 'action', sort: 'b4', action: () => openHoldingModal({ kind: 'stock', mode: 'add' }) },
    { kind: 'action', label: 'Add crypto',           hint: 'action', sort: 'b5', action: () => openHoldingModal({ kind: 'crypto', mode: 'add' }) },
    { kind: 'action', label: 'Import historical transactions (CSV)', hint: 'action', sort: 'b6', action: () => openTxnImportModal() },
  );
  // Holdings — lazy-load if not in state.
  try {
    if (state.stocks == null) {
      const r = await api('/api/holdings/stocks');
      state.stocks = r.holdings || [];
    }
    if (state.crypto == null) {
      const r = await api('/api/holdings/crypto');
      state.crypto = r.holdings || [];
    }
  } catch (_) { /* tolerate */ }
  for (const h of (state.stocks || [])) {
    const tk = h.ticker || h.name;
    items.push({
      kind: 'holding',
      label: `${tk} — ${h.name}`,
      hint: 'stock',
      sort: 'c' + tk,
      action: () => openHoldingDetail('stock', h.id),
    });
  }
  for (const h of (state.crypto || [])) {
    items.push({
      kind: 'holding',
      label: `${h.symbol} — ${h.name}`,
      hint: 'crypto',
      sort: 'c' + h.symbol,
      action: () => openHoldingDetail('crypto', h.id),
    });
  }
  // Watchlist — lazy-load.
  try {
    if (state.watchlist == null) {
      const r = await api('/api/watchlist');
      state.watchlist = r.watchlist || [];
    }
  } catch (_) { /* tolerate */ }
  for (const w of (state.watchlist || [])) {
    items.push({
      kind: 'watchlist',
      label: `${w.ticker} — ${w.companyName || w.kind} (watchlist)`,
      hint: 'watchlist',
      sort: 'd' + w.ticker,
      action: () => { switchTab('watchlist'); /* future: scroll to row */ },
    });
  }
  items.sort((a, b) => a.sort.localeCompare(b.sort));
  return items;
}

// Subsequence fuzzy match: returns true if every char of q appears in s in
// order. Case-insensitive. Empty q → match everything.
function fuzzyMatch(q, s) {
  if (!q) return true;
  q = q.toLowerCase();
  s = s.toLowerCase();
  let qi = 0;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] === q[qi]) qi++;
  }
  return qi === q.length;
}

function renderCommandPaletteList() {
  if (!_cmdPaletteEls) return;
  const html = _cmdPaletteFiltered.slice(0, 50).map((it, i) => `
    <li class="cp-item ${i === _cmdPaletteCursor ? 'active' : ''}" data-cp-idx="${i}">
      <span class="cp-label">${escapeHTML(it.label)}</span>
      <span class="cp-hint dim">${escapeHTML(it.hint)}</span>
    </li>
  `).join('') || `<li class="cp-empty dim">No matches</li>`;
  _cmdPaletteEls.list.innerHTML = html;
  // Click-to-activate.
  _cmdPaletteEls.list.querySelectorAll('[data-cp-idx]').forEach(el => {
    el.addEventListener('click', () => {
      const idx = parseInt(el.dataset.cpIdx, 10);
      activateCommandPaletteItem(idx);
    });
  });
}

function activateCommandPaletteItem(idx) {
  const it = _cmdPaletteFiltered[idx];
  if (!it) return;
  closeCommandPalette();
  try { it.action(); } catch (e) { console.warn('cmd palette action failed', e); }
}

async function openCommandPalette() {
  if (_cmdPaletteEls) return; // already open
  _cmdPaletteItems = await buildCommandPaletteItems();
  _cmdPaletteFiltered = _cmdPaletteItems;
  _cmdPaletteCursor = 0;
  const root = document.createElement('div');
  root.id = 'cmd-palette-root';
  root.innerHTML = `
    <div class="cp-overlay" id="cp-overlay">
      <div class="cp" role="dialog" aria-label="Command palette">
        <input id="cp-input" class="cp-input" type="text" placeholder="Search tabs, holdings, actions…  (Esc to close)" autocomplete="off" />
        <ul class="cp-list" id="cp-list"></ul>
        <div class="cp-foot dim">↑↓ navigate · Enter open · Esc close</div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  _cmdPaletteEls = {
    root,
    input: root.querySelector('#cp-input'),
    list:  root.querySelector('#cp-list'),
  };
  renderCommandPaletteList();
  _cmdPaletteEls.input.focus();
  _cmdPaletteEls.input.addEventListener('input', () => {
    const q = _cmdPaletteEls.input.value.trim();
    _cmdPaletteFiltered = _cmdPaletteItems.filter(it => fuzzyMatch(q, it.label));
    _cmdPaletteCursor = 0;
    renderCommandPaletteList();
  });
  _cmdPaletteEls.input.addEventListener('keydown', (ev) => {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (_cmdPaletteCursor < _cmdPaletteFiltered.length - 1) {
        _cmdPaletteCursor++;
        renderCommandPaletteList();
      }
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (_cmdPaletteCursor > 0) {
        _cmdPaletteCursor--;
        renderCommandPaletteList();
      }
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      activateCommandPaletteItem(_cmdPaletteCursor);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      closeCommandPalette();
    }
  });
  root.querySelector('#cp-overlay').addEventListener('click', (ev) => {
    if (ev.target.id === 'cp-overlay') closeCommandPalette();
  });
}

function closeCommandPalette() {
  if (!_cmdPaletteEls) return;
  _cmdPaletteEls.root.remove();
  _cmdPaletteEls = null;
}

// Global keyboard listener — installed once at boot.
function installCommandPaletteShortcut() {
  document.addEventListener('keydown', (ev) => {
    // Cmd/Ctrl+K toggles.
    if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'k' || ev.key === 'K')) {
      ev.preventDefault();
      if (_cmdPaletteEls) closeCommandPalette();
      else openCommandPalette();
      return;
    }
    // "/" opens too — but only when nothing else has focus.
    if (ev.key === '/' && !_cmdPaletteEls) {
      const active = document.activeElement;
      const tag = active && active.tagName;
      const editable = active && (tag === 'INPUT' || tag === 'TEXTAREA' || active.isContentEditable);
      if (!editable) {
        ev.preventDefault();
        openCommandPalette();
      }
    }
  });
}

// ============================================================================
// Spec 9f — Sector Rotation tab + helpers shared with Stocks/Watchlist
// ============================================================================

// Spec 9f D6 — cache the sector_universe_id → {name, tag} lookup so the
// Stocks + Watchlist rows can show a small "Sector: ↑ Foo" pill without
// re-querying per render.
const _sectorTagCache = { byId: null, fetchedAt: 0 };

async function getSectorTagMap() {
  // 5min TTL — tags update with the 22:00 UTC daily ingest.
  if (_sectorTagCache.byId && (Date.now() - _sectorTagCache.fetchedAt) < 5 * 60 * 1000) {
    return _sectorTagCache.byId;
  }
  try {
    const r = await api('/api/sector-rotation/metrics');
    const m = new Map();
    for (const s of (r.sectors || [])) {
      m.set(s.sectorId, { name: s.displayName, tag: s.tag, code: s.code, order: s.displayOrderUser });
    }
    _sectorTagCache.byId = m;
    _sectorTagCache.fetchedAt = Date.now();
    return m;
  } catch (_) {
    return new Map();
  }
}

// Spec 9f D6 — render the sector-flow pill for one holding/watchlist row.
// Returns '' when sector is neutral / unlinked / no_data so we don't
// clutter the table.
function sectorFlowPill(sectorId, byId) {
  if (sectorId == null || !byId) return '';
  const s = byId.get(sectorId);
  if (!s || s.tag === 'neutral' || s.tag === 'no_data') return '';
  const arrow = s.tag === 'rotating_in' ? '↑' : '↓';
  const tone = s.tag === 'rotating_in' ? 'gain' : 'loss';
  return `<span class="sector-flow-pill ${tone}" title="Sector rotation tag">Sector: ${arrow} ${escapeHTML(s.name)}</span>`;
}



// Tag styling
function sectorTagPill(tag) {
  if (tag === 'rotating_in') return '<span class="tag-pill gain">↑ rotating in</span>';
  if (tag === 'rotating_out') return '<span class="tag-pill loss">↓ rotating out</span>';
  if (tag === 'no_data') return '<span class="tag-pill dim">no data</span>';
  return '<span class="tag-pill">neutral</span>';
}

// Inline sparkline SVG (26 weekly closes). Color tied to overall direction.
function sectorSparkSvg(points, tag) {
  if (!points || points.length < 2) return '<span class="dim">—</span>';
  const w = 80, h = 24;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const rng = max - min || 1;
  const stepX = w / (points.length - 1);
  const coords = points.map((p, i) => {
    const x = i * stepX;
    const y = h - ((p - min) / rng) * h;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
  const stroke = tag === 'rotating_in' ? 'rgb(16,200,124)' :
                 tag === 'rotating_out' ? 'rgb(245,80,110)' : 'rgb(150,155,165)';
  return `<svg class="sector-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${coords}" fill="none" stroke="${stroke}" stroke-width="1.5"/></svg>`;
}

// Format pct return as +/−x.x%, "—" when nil.
function pctReturn(v, digits) {
  if (v == null) return '<span class="dim">—</span>';
  const x = v * 100;
  const cls = x > 0.5 ? 'gain' : x < -0.5 ? 'loss' : 'dim';
  return `<span class="${cls}">${x >= 0 ? '+' : ''}${x.toFixed(digits != null ? digits : 1)}%</span>`;
}

// ===================== Spec 9p — Macro Regime layer =====================
// The macro band that sits above the existing Sector Rotation table.
// Backbone = growth × inflation quadrant (§A); P2 adds the playbook
// doctrine + divergence overlay + suggest-a-Jordi-regime (D5/D6/D8).
// Source of truth = /api/macro/regime (deterministic server classifier).

let _macroBandOpen = true; // collapsed state persists across renders within a session

const MACRO_QUADRANT_TONE = {
  Q1: 'gain', Q2: 'amber-text', Q3: 'loss', Q4: 'loss', unclassified: 'dim',
};
const MACRO_QUADRANT_BLURB = {
  Q1: 'Growth accelerating, inflation decelerating — risk-on, long-duration.',
  Q2: 'Growth + inflation accelerating — reflation, cyclicals & hard assets.',
  Q3: 'Growth decelerating, inflation accelerating — stagflation, defensives & gold.',
  Q4: 'Growth + inflation decelerating — deflation/recession, duration & quality.',
  unclassified: 'Not enough fresh data to classify the quadrant yet.',
};

// Format an indicator's level for display (units differ by group).
function fmtMacroValue(ind) {
  if (ind.value == null) return '—';
  const v = ind.value;
  switch (ind.group) {
    case 'cpi': return `${v.toFixed(1)}% YoY`;
    case 'liquidity': return `$${(v / 1000).toFixed(1)}T`;
    case 'rates': return `${v.toFixed(2)}%`;
    case 'curve': return `${v.toFixed(2)}%`;
    case 'credit': return `${v.toFixed(2)}%`;
    case 'dollar': return v.toFixed(1);
    default: return v.toFixed(1); // regional_fed / output / employment
  }
}
// Format an indicator's rate-of-change with the right units.
function fmtMacroRoc(ind) {
  if (ind.roc == null) return '<span class="dim">—</span>';
  const r = ind.roc;
  const sign = r > 0 ? '+' : '';
  let txt;
  switch (ind.group) {
    case 'cpi': txt = `${sign}${r.toFixed(2)}pp`; break;          // pct-points of YoY change
    case 'liquidity': txt = `${sign}${r.toFixed(1)}% 13wk`; break;
    case 'regional_fed': case 'curve': txt = `${sign}${r.toFixed(1)}`; break; // absolute delta
    default: txt = `${sign}${r.toFixed(1)}%`;
  }
  const arrow = r > 0 ? '▲' : r < 0 ? '▼' : '→';
  const cls = r > 0 ? 'gain' : r < 0 ? 'loss' : 'dim';
  return `<span class="${cls}">${arrow} ${txt}</span>`;
}
// Generic small sparkline for a macro indicator's history.
function macroSparkSvg(points) {
  if (!points || points.length < 2) return '';
  const w = 64, h = 18;
  const min = Math.min(...points), max = Math.max(...points);
  const rng = max - min || 1;
  const stepX = w / (points.length - 1);
  const coords = points.map((p, i) => `${(i * stepX).toFixed(1)},${(h - ((p - min) / rng) * h).toFixed(1)}`).join(' ');
  return `<svg class="macro-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${coords}" fill="none" stroke="rgb(150,155,165)" stroke-width="1.3"/></svg>`;
}

function macroIndicatorCard(ind) {
  const stale = ind.fetchError ? `<span class="macro-stale" title="${escapeHTML(ind.fetchError)}">stale</span>` : '';
  return `
    <div class="macro-card" title="FRED: ${escapeHTML(ind.fredId || '')}">
      <div class="macro-card-name">${escapeHTML(ind.name)} ${stale}</div>
      <div class="macro-card-val">${escapeHTML(fmtMacroValue(ind))}</div>
      <div class="macro-card-roc">${fmtMacroRoc(ind)}</div>
      <div class="macro-card-spark">${macroSparkSvg(ind.history)}</div>
    </div>`;
}

// Augmenting-state chips from the regime read.
function macroAugmentChips(rg) {
  const chips = [];
  const add = (label, val, tone) => { if (val) chips.push(`<span class="macro-chip ${tone || ''}">${label}: <strong>${escapeHTML(val)}</strong></span>`); };
  add('Rates', rg.ratesRegime, rg.ratesRegime === 'hiking' ? 'loss' : rg.ratesRegime === 'cutting' ? 'gain' : 'dim');
  add('Liquidity', rg.liquidityRegime, rg.liquidityRegime === 'expansion' ? 'gain' : 'loss');
  add('Curve', rg.curveRegime, rg.curveRegime === 'inverted' ? 'loss' : 'dim');
  add('Credit', rg.creditRegime, rg.creditRegime === 'widening' ? 'loss' : 'gain');
  add('Dollar', rg.dollarRegime, 'dim');
  return chips.join('');
}

// Render the whole macro band. `macro` = /api/macro/regime payload (or null).
function renderMacroBand(macro) {
  if (!macro) {
    return `<div class="macro-band"><div class="dim" style="padding:0.6rem">Macro regime data unavailable (FRED fetch pending). The nightly job populates this at 01:00 UTC; or click <strong>Refresh</strong> once available.</div></div>`;
  }
  const rg = macro.regime;
  const inds = macro.indicators || [];
  const byAxis = (ax) => inds.filter(i => i.axis === ax).map(macroIndicatorCard).join('');
  const open = _macroBandOpen ? ' open' : '';

  // Regime banner.
  let banner;
  if (!macro.hasRegime || !rg || rg.quadrant === 'unclassified' || !rg.quadrant) {
    banner = `<div class="macro-banner dim"><strong>Regime: Unclassified</strong> — ${escapeHTML(MACRO_QUADRANT_BLURB.unclassified)}</div>`;
  } else {
    const tone = MACRO_QUADRANT_TONE[rg.quadrant] || 'dim';
    const gArrow = rg.growthDir === 'accel' ? '▲ accel' : rg.growthDir === 'decel' ? '▼ decel' : '—';
    const iArrow = rg.inflationDir === 'accel' ? '▲ accel' : rg.inflationDir === 'decel' ? '▼ decel' : '—';
    const conf = rg.confidence || 'low';
    const flags = (rg.thematicFlags || []).map(f => `<span class="macro-chip macro-flag">${escapeHTML(f.replace(/_/g, ' '))}</span>`).join('');
    banner = `
      <div class="macro-banner">
        <div class="macro-banner-main">
          <span class="macro-quad ${tone}">${escapeHTML(rg.quadrant)} · ${escapeHTML(rg.shorthand)}</span>
          <span class="macro-conf macro-conf-${conf}" title="Classifier confidence">${escapeHTML(conf)} confidence</span>
        </div>
        <div class="macro-banner-axes">
          <span>Growth <strong class="${rg.growthDir === 'accel' ? 'gain' : 'loss'}">${gArrow}</strong></span>
          <span>Inflation <strong class="${rg.inflationDir === 'accel' ? 'loss' : 'gain'}">${iArrow}</strong></span>
        </div>
        <div class="macro-banner-blurb dim">${escapeHTML(MACRO_QUADRANT_BLURB[rg.quadrant] || '')}</div>
        <div class="macro-augment">${macroAugmentChips(rg)} ${flags}</div>
      </div>`;
  }

  // ISM override row.
  const ism = macro.ism || {};
  const ismStr = ism.value != null
    ? `current override <strong>${ism.value.toFixed(1)}</strong> ${ism.fresh ? '<span class="gain">(fresh)</span>' : '<span class="loss">(stale → nowcast)</span>'}`
    : '<span class="dim">none — using regional-Fed nowcast</span>';

  // Suggested Jordi (D8) — suggest-only.
  let jordiSuggest = '';
  if (macro.hasRegime && rg && rg.suggestedJordi && rg.suggestedJordi !== 'unclassified') {
    jordiSuggest = `
      <div class="macro-jordi-suggest">
        <span class="dim">Suggested Jordi regime:</span>
        <span class="macro-jordi-val">${escapeHTML(rg.suggestedJordi)}</span>
        <button class="btn-ghost btn-mini" id="macro-apply-jordi" data-jordi="${escapeHTML(rg.suggestedJordi)}" title="Apply this as your Jordi manual toggle (you stay in control — never auto-set)">Apply →</button>
        <span class="dim" style="font-size:0.7rem">suggest-only, never auto-applied</span>
      </div>`;
  }

  // Playbook (D5) for the live regime.
  let playbookBlock = '';
  if (macro.hasRegime && rg && rg.quadrant && rg.quadrant !== 'unclassified' && Array.isArray(macro.playbook) && macro.playbook.length) {
    const col = (stance, label, tone) => {
      const items = macro.playbook.filter(p => p.stance === stance);
      if (!items.length) return '';
      return `<div class="macro-pb-col"><div class="macro-pb-head ${tone}">${label}</div>${items.map(p =>
        `<span class="macro-pb-item" title="${escapeHTML(p.rationale || '')}">${escapeHTML(p.assetOrSector)}</span>`).join('')}</div>`;
    };
    playbookBlock = `
      <div class="macro-playbook">
        <div class="macro-pb-title">In <strong>${escapeHTML(rg.shorthand)}</strong>, historically:</div>
        <div class="macro-pb-cols">
          ${col('favored', 'Favoured', 'gain')}
          ${col('neutral', 'Neutral', 'dim')}
          ${col('avoid', 'Avoid', 'loss')}
        </div>
      </div>`;
  }

  return `
    <details class="macro-band"${open} id="macro-band">
      <summary class="macro-summary">
        <span class="macro-summary-title">📊 Macro Regime</span>
        ${macro.hasRegime && rg && rg.quadrant && rg.quadrant !== 'unclassified'
          ? `<span class="macro-summary-quad ${MACRO_QUADRANT_TONE[rg.quadrant] || 'dim'}">${escapeHTML(rg.quadrant)} · ${escapeHTML(rg.shorthand)}</span>`
          : '<span class="dim">Unclassified</span>'}
        <span class="macro-summary-actions">
          <button class="btn-ghost btn-mini" id="macro-refresh" title="Re-fetch FRED + reclassify now">↻ Refresh</button>
        </span>
      </summary>
      <div class="macro-body">
        ${banner}
        ${jordiSuggest}
        <div class="macro-axes">
          <div class="macro-axis"><div class="macro-axis-label">Growth</div><div class="macro-axis-cards">${byAxis('growth')}</div></div>
          <div class="macro-axis"><div class="macro-axis-label">Inflation</div><div class="macro-axis-cards">${byAxis('inflation')}</div></div>
          <div class="macro-axis"><div class="macro-axis-label">Augmenting</div><div class="macro-axis-cards">${byAxis('augment')}</div></div>
        </div>
        <div class="macro-ism">
          <span class="dim">ISM override:</span> ${ismStr}
          <input type="number" id="macro-ism-input" min="0" max="100" step="0.1" placeholder="e.g. 48.5" class="macro-ism-input">
          <button class="btn-ghost btn-mini" id="macro-ism-save">Save ISM</button>
        </div>
        ${playbookBlock}
        <p class="dim macro-foot">Deterministic growth×inflation quadrant from FRED series (rate-of-change framed). Nightly fetch 01:00 UTC; regime recomputes on new monthly prints. Personal use only. Not investment advice.</p>
      </div>
    </details>`;
}

// ---- Divergence overlay (P2 D6) ----
// Map a sector row to a playbook asset-class stance by keyword. Returns
// {stance, key} or null. Fuzzy but clearly-labelled judgment overlay.
const SECTOR_PLAYBOOK_SYNONYMS = [
  { re: /\b(ai|semi|gpu|chip|silicon|foundry)\b/i, keys: ['ai-semi'] },
  { re: /\bcloud|software|saas|data center|datacenter\b/i, keys: ['cloud', 'long-duration growth', 'high-beta tech', 'growth/tech'] },
  { re: /\bgold\b/i, keys: ['gold'] },
  { re: /\bsilver\b/i, keys: ['silver'] },
  { re: /\b(lithium|copper|material|mining|metal)\b/i, keys: ['mining/materials', 'mining', 'lithium'] },
  { re: /\b(energy|oil|gas|hydrocarbon|power|utilit|electric|grid)\b/i, keys: ['hydrocarbons/energy', 'energy', 'hydrocarbons', 'industrials/power'] },
  { re: /\b(defense|defence|aerospace|military)\b/i, keys: ['defense'] },
  { re: /\b(pharma|health|staple|consumer staple|tobacco)\b/i, keys: ['defensives'] },
  { re: /\b(bank|financ|credit|insur)\b/i, keys: ['credit', 'value'] },
  { re: /\b(industrial|machin)\b/i, keys: ['industrials/power', 'cyclicals'] },
  { re: /\b(btc|bitcoin|eth|crypto)\b/i, keys: ['btc/eth', 'btc', 'crypto alts'] },
];
function playbookStanceForSector(sector, playbookRows) {
  if (!Array.isArray(playbookRows) || !playbookRows.length) return null;
  const hay = `${sector.displayName} ${sector.code} ${sector.parentGics}`.toLowerCase();
  const lookup = {};
  for (const p of playbookRows) lookup[p.assetOrSector.toLowerCase()] = p;
  for (const syn of SECTOR_PLAYBOOK_SYNONYMS) {
    if (!syn.re.test(hay)) continue;
    for (const k of syn.keys) {
      if (lookup[k]) return { stance: lookup[k].stance, key: lookup[k].assetOrSector, rationale: lookup[k].rationale };
    }
  }
  return null;
}
function divergenceMarker(sector, playbookRows) {
  const m = playbookStanceForSector(sector, playbookRows);
  if (!m) return '';
  const held = (sector.holdingsCount || 0) > 0;
  const cfg = {
    favored: { sym: '✓', tone: 'gain', label: 'Favoured' },
    neutral: { sym: '○', tone: 'dim', label: 'Neutral' },
    avoid: { sym: '✕', tone: 'loss', label: 'Avoid' },
  }[m.stance] || { sym: '', tone: 'dim', label: '' };
  const warn = (m.stance === 'avoid' && held)
    ? `<span class="macro-diverge-warn" title="You hold a sector this regime's playbook says to avoid">⚠ holding a disfavoured sector</span>`
    : '';
  return `<span class="macro-diverge ${cfg.tone}" title="${cfg.label} in this regime (matched: ${escapeHTML(m.key)})">${cfg.sym} ${cfg.label}</span>${warn}`;
}

function wireMacroBand(content, macro) {
  const band = content.querySelector('#macro-band');
  if (band) {
    band.addEventListener('toggle', () => { _macroBandOpen = band.open; });
  }
  const refreshBtn = content.querySelector('#macro-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      refreshBtn.disabled = true; refreshBtn.textContent = '↻ fetching…';
      try { await api('/api/macro/refresh', { method: 'POST', body: '{}' }); await renderSectorRotation(); }
      catch (e) { refreshBtn.textContent = '↻ failed'; refreshBtn.disabled = false; }
    });
  }
  const ismSave = content.querySelector('#macro-ism-save');
  if (ismSave) {
    ismSave.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const inp = content.querySelector('#macro-ism-input');
      const v = parseFloat(inp.value);
      if (isNaN(v) || v < 0 || v > 100) { inp.focus(); return; }
      ismSave.disabled = true; ismSave.textContent = 'saving…';
      try { await api('/api/macro/ism', { method: 'POST', body: JSON.stringify({ value: v }) }); await renderSectorRotation(); }
      catch (e) { ismSave.textContent = 'failed'; ismSave.disabled = false; }
    });
  }
  const applyJordi = content.querySelector('#macro-apply-jordi');
  if (applyJordi) {
    applyJordi.addEventListener('click', async (ev) => {
      ev.preventDefault();
      const regime = applyJordi.dataset.jordi;
      if (!regime) return;
      applyJordi.disabled = true; applyJordi.textContent = 'applying…';
      try {
        await api('/api/regime/jordi', { method: 'POST', body: JSON.stringify({ regime, note: 'Applied from macro-regime suggestion (Spec 9p)' }) });
        applyJordi.textContent = 'applied ✓';
        await renderSectorRotation();
      } catch (e) { applyJordi.textContent = 'failed'; applyJordi.disabled = false; }
    });
  }
}

let _sectorSort = { key: 'return3m', dir: 'desc' };
// Spec 9f D9 — Whitespace filter mode.
//   'all'        → every sector (default)
//   'whitespace' → tag=rotating_in AND holdingsCount=0 (where you don't have exposure but the rotation says you might want some)
let _sectorFilter = 'all';

async function renderSectorRotation(target) {
  // Hosted under Macro & Markets the page draws into the sub-tab body; a re-render from its own buttons finds it there too.
  const content = target || $('#sub-body') || $('#content');
  content.innerHTML = '<div class="empty">loading sector rotation…</div>';

  let data, regime, macro;
  try {
    [data, regime, macro] = await Promise.all([
      api('/api/sector-rotation/metrics'),
      api('/api/regime').catch(() => null),
      api('/api/macro/regime').catch(() => null),
    ]);
  } catch (e) {
    content.innerHTML = `<div class="empty"><div class="loss">sector rotation failed: ${escapeHTML(e.message)}</div></div>`;
    return;
  }

  let sectors = data.sectors || [];
  const allSectorsCount = sectors.length;
  const hasUserOrder = sectors.some(s => s.displayOrderUser != null);

  // Spec 9f D9 — Whitespace filter: sub-sectors rotating in where the
  // portfolio has zero exposure. Surfaces "the rotation says yes but I
  // don't own any of it yet".
  let whitespaceCount = 0;
  for (const s of sectors) {
    if (s.tag === 'rotating_in' && (s.holdingsCount || 0) === 0) whitespaceCount++;
  }
  if (_sectorFilter === 'whitespace') {
    sectors = sectors.filter(s => s.tag === 'rotating_in' && (s.holdingsCount || 0) === 0);
  }

  // If user has saved an order, server already sorted; otherwise apply
  // local column sort (defaults to 3M desc per spec).
  if (!hasUserOrder) {
    sectors = sortSectors(sectors, _sectorSort.key, _sectorSort.dir);
  }

  // Spec 9f D7 — Macro strip.
  const effective = regime?.effective || 'unclassified';
  const regimeTone = effective === 'stable' ? 'gain' : effective === 'shifting' ? 'amber-text' : effective === 'defensive' ? 'loss' : 'dim';
  const jordiRead = await loadJordiSectorRead();
  // SC-25 — the Jordi regime is an interactive, shared control here (same modal
  // the Summary tab uses), not a display-only mirror. Effective stays read-only.
  const jordiData = (regime && regime.jordi) ? regime.jordi : { regime: 'unclassified', stale: false };
  const macroStrip = `
    <div class="sector-macro-strip">
      <div class="sm-regime">
        <span class="dim">Jordi regime:</span>
        ${regimePillHTML({ side: 'jordi', label: 'Jordi', data: jordiData })}
        <span class="dim" title="Effective = Jordi blended with Cowen">Effective:</span>
        <span class="${regimeTone}"><strong>${escapeHTML(effective.toUpperCase())}</strong></span>
      </div>
      <div class="sm-jordi">
        <span class="dim">Jordi's read:</span>
        <span class="sm-jordi-text" id="sm-jordi-text" contenteditable="true" spellcheck="true" title="Click to edit">${escapeHTML(jordiRead)}</span>
        <span class="dim sm-jordi-save" id="sm-jordi-save" style="display:none">(saving…)</span>
      </div>
    </div>
  `;

  // Sortable header helper.
  const hdr = (key, label, extra) => {
    const active = _sectorSort.key === key;
    const arrow = active ? (_sectorSort.dir === 'asc' ? ' ▲' : ' ▼') : '';
    const cls = ['sr-sortable'];
    if (active) cls.push('active');
    if (extra) cls.push(extra);
    const lockHint = hasUserOrder ? ' title="Manual order active — Reset to sort by columns"' : '';
    return `<th class="${cls.join(' ')}" data-sort-key="${key}"${lockHint}>${label}${arrow}</th>`;
  };

  // Build a map from sector code → scorecard.code so we know which 📋
  // button to render (jumps to existing scorecard or "Add scorecard").
  const scorecardMap = await loadScorecardCoverage();

  const rows = sectors.map((s) => {
    const sc = scorecardMap.get(s.code);
    const scBtn = sc
      ? `<button class="sr-sc-btn" title="View scorecard: ${escapeHTML(sc.displayName)}" data-sc-jump="${escapeHTML(sc.code)}">📋</button>`
      : `<button class="sr-sc-btn dim" title="No scorecard yet — opens Scorecards tab" data-sc-jump="">📋</button>`;
    return `
    <tr data-sector-id="${s.sectorId}">
      <td class="sr-handle" draggable="true" title="Drag to reorder">⋮⋮</td>
      <td class="sr-name">
        <div><strong>${escapeHTML(s.displayName)}</strong> ${scBtn}</div>
        <div class="dim" style="font-size:0.72rem">${escapeHTML(s.parentGics)} · ${escapeHTML(s.etfTickerPrimary)}${s.jordiStage != null ? ' · stage ' + s.jordiStage : ''}</div>
        ${macro && macro.hasRegime ? `<div class="sr-diverge-row">${divergenceMarker(s, macro.playbook)}</div>` : ''}
      </td>
      <td class="num">${pctReturn(s.return1w, 1)}</td>
      <td class="num">${pctReturn(s.return1m, 1)}</td>
      <td class="num"><strong>${s.return3m != null ? pctReturn(s.return3m, 1) : '<span class="dim">—</span>'}</strong></td>
      <td class="num">${pctReturn(s.return6m, 1)}</td>
      <td class="num">${pctReturn(s.returnYtd, 1)}</td>
      <td class="num">${s.rsVsSpy3m != null ? `<span class="${s.rsVsSpy3m >= 1.05 ? 'gain' : s.rsVsSpy3m <= 0.95 ? 'loss' : 'dim'}">${s.rsVsSpy3m.toFixed(2)}×</span>` : '<span class="dim">—</span>'}</td>
      <td>${sectorTagPill(s.tag)}</td>
      <td>${sectorSparkSvg(s.sparkline, s.tag)}</td>
      <td class="num">${(s.holdingsCount || 0) + (s.watchlistCount || 0) === 0
        ? '<span class="dim">—</span>'
        : data.demo
          ? `<span class="dim">${s.watchlistCount}w</span>`
          : `<span class="${s.holdingsCount > 0 ? '' : 'dim'}">${s.holdingsCount || 0}h${s.watchlistCount > 0 ? ` · ${s.watchlistCount}w` : ''}</span>`}</td>
      <td class="sr-actions">
        ${(s.tag === 'rotating_in' && (s.holdingsCount || 0) === 0)
          ? `<button class="btn-ghost btn-mini sr-add-candidate" data-sr-add-sector="${s.sectorId}" data-sr-add-code="${escapeHTML(s.code)}" title="Add a candidate to the watchlist for this sub-sector">+ watchlist</button>`
          : ''}
      </td>
    </tr>
  `;
  }).join('');

  // Reset-to-auto button only useful when user has an order saved.
  const resetBtn = hasUserOrder
    ? `<button class="btn-ghost" id="sr-reset">↻ Reset to auto-ranking</button>`
    : '';
  const saveBtn = `<button class="btn-ghost" id="sr-save" disabled>Save order</button>`;

  // Spec 9f D9 — filter toggle pills.
  const filterToggle = `
    <div class="sr-filter-toggle" role="tablist" aria-label="Sector filter">
      <button class="srf-btn ${_sectorFilter === 'all' ? 'active' : ''}" data-srf="all" role="tab">All sectors <span class="dim">${allSectorsCount}</span></button>
      <button class="srf-btn ${_sectorFilter === 'whitespace' ? 'active' : ''}" data-srf="whitespace" role="tab" title="Sub-sectors rotating in where you have no exposure yet">
        Whitespace <span class="dim">${whitespaceCount}</span>
      </button>
    </div>
  `;

  content.innerHTML = `
    ${renderMacroBand(macro)}
    ${macroStrip}
    <div class="table-toolbar">
      ${filterToggle}
      ${saveBtn}
      ${resetBtn}
      <span class="dim" id="sr-saved-stamp" style="margin-left:0.5rem;font-size:0.78rem">
        ${_sectorFilter === 'whitespace'
          ? `Whitespace view — ${whitespaceCount} sub-sector${whitespaceCount === 1 ? '' : 's'} rotating in with zero exposure.`
          : (hasUserOrder ? 'Manual order active.' : 'Auto-ranking (3M descending). Drag rows to reorder.')}
      </span>
    </div>
    <div class="tablewrap">
      <table class="holdings sector-rotation">
        <thead>
          <tr>
            <th title="Drag to reorder"></th>
            <th>Sub-sector / GICS / ETF</th>
            ${hdr('return1w', '1W', 'num')}
            ${hdr('return1m', '1M', 'num')}
            ${hdr('return3m', '3M ★', 'num')}
            ${hdr('return6m', '6M', 'num')}
            ${hdr('returnYtd','YTD','num')}
            ${hdr('rsVsSpy3m','RS vs SPY (3M)','num')}
            <th title="rotating_in if RS ≥ 1.05; rotating_out if ≤ 0.95">Tag</th>
            <th title="26-week weekly closes">Spark</th>
            <th class="num" title="Holdings (h) + Watchlist (w) tagged to this sector">In portfolio</th>
            <th></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <p class="dim" style="font-size:0.78rem; margin-top:1rem">
      <span style="color:rgb(var(--color-gain))">↑ rotating in</span> = sector's 3M return ≥ 1.05× SPY's.
      <span style="color:rgb(var(--color-loss))">↓ rotating out</span> = ≤ 0.95×.
      Daily ETF ingest runs at 22:00 UTC after US close.
    </p>
    <details class="sector-recent-reads" id="sr-recent-reads">
      <summary>Recent weekly reads</summary>
      <div id="sr-digest-list" class="dim">loading…</div>
    </details>
  `;

  // Spec 9p — wire the macro band (refresh / ISM override / apply-Jordi / collapse).
  wireMacroBand(content, macro);

  // SC-25 — Macro-tab Jordi pill opens the SAME modal as the Summary tab and
  // re-renders this tab on save (instant pill update + effective-regime UI),
  // while refreshRegime() inside the modal keeps the Summary pills in sync.
  for (const node of content.querySelectorAll('.sm-regime .regime-pill[data-side="jordi"]')) {
    const open = () => openManualRegimeModal('jordi', renderSectorRotation);
    node.addEventListener('click', open);
    node.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
  }

  // Spec 9f D9 — filter toggle.
  for (const btn of content.querySelectorAll('.srf-btn[data-srf]')) {
    btn.addEventListener('click', () => {
      _sectorFilter = btn.dataset.srf;
      renderSectorRotation();
    });
  }
  // Spec 9f D9 — "+ watchlist" candidate-add affordance on whitespace rows.
  for (const btn of content.querySelectorAll('.sr-add-candidate')) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const sectorId = parseInt(btn.dataset.srAddSector, 10);
      // Pre-fill the watchlist add modal with the sector preselected.
      openWatchlistModal({
        kind: 'stock',
        mode: 'add',
        prefill: { sectorUniverseId: sectorId },
      });
    });
  }

  // Spec 9g D4 — wire 📋 Scorecard buttons.
  for (const btn of content.querySelectorAll('.sr-sc-btn[data-sc-jump]')) {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const code = btn.dataset.scJump;
      if (code) state.selectedScorecard = code;
      switchTab('scorecards');
    });
  }

  // Wire column sort (only effective when no user order — otherwise
  // sorting fights the saved order).
  for (const th of content.querySelectorAll('.sr-sortable')) {
    th.addEventListener('click', () => {
      if (hasUserOrder) return; // disabled while manual order active
      const k = th.dataset.sortKey;
      if (_sectorSort.key === k) {
        _sectorSort.dir = _sectorSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        _sectorSort = { key: k, dir: 'desc' };
      }
      renderSectorRotation();
    });
  }

  // Spec 9f D7 — Jordi read editable.
  const jt = $('#sm-jordi-text');
  if (jt) {
    let saveTimer = null;
    jt.addEventListener('input', () => {
      if (saveTimer) clearTimeout(saveTimer);
      $('#sm-jordi-save').style.display = 'inline';
      saveTimer = setTimeout(async () => {
        try {
          await api('/api/preferences/jordi_current_sector_read', {
            method: 'PUT',
            body: JSON.stringify({ value: jt.textContent.trim() }),
          });
          $('#sm-jordi-save').textContent = '(saved)';
          setTimeout(() => { $('#sm-jordi-save').style.display = 'none'; $('#sm-jordi-save').textContent = '(saving…)'; }, 1200);
        } catch (e) {
          $('#sm-jordi-save').textContent = '(save failed)';
        }
      }, 900);
    });
  }

  // D5 — drag-and-drop reorder.
  installSectorDragReorder(content, hasUserOrder);

  // Reset button.
  $('#sr-reset')?.addEventListener('click', async () => {
    if (!confirm('Remove your custom order and revert to data-driven 3M-descending ranking?')) return;
    try {
      await api('/api/sector-rotation/ordering', { method: 'DELETE' });
      renderSectorRotation();
    } catch (e) { alert('Reset failed: ' + e.message); }
  });

  // Spec 9f D8 — populate Recent reads expander lazily on first open.
  const recentDetails = $('#sr-recent-reads');
  recentDetails?.addEventListener('toggle', async () => {
    if (!recentDetails.open) return;
    const list = $('#sr-digest-list');
    if (!list || list.dataset.loaded) return;
    list.dataset.loaded = '1';
    try {
      const r = await api('/api/sector-rotation/digests?limit=8');
      const digests = r.digests || [];
      if (digests.length === 0) {
        list.innerHTML = '<p class="dim">No digests yet. They write on Fridays at 22:00 UTC.</p>';
        return;
      }
      list.innerHTML = digests.map(d => `
        <div class="digest-card">
          <div class="digest-date">Week ending ${escapeHTML(d.weekEnding)}</div>
          ${escapeHTML(d.markdown)}
        </div>
      `).join('');
    } catch (e) {
      list.innerHTML = `<p class="loss">load failed: ${escapeHTML(e.message)}</p>`;
    }
  });
}

// D5 — drag-and-drop reorder. HTML5 native, no library.
function installSectorDragReorder(scope, hasUserOrder) {
  let dragging = null;
  const tbody = scope.querySelector('tbody');
  const saveBtn = scope.querySelector('#sr-save');
  let dirty = false;

  for (const handle of scope.querySelectorAll('.sr-handle')) {
    handle.addEventListener('dragstart', (ev) => {
      dragging = handle.closest('tr');
      dragging.classList.add('dragging');
      ev.dataTransfer.effectAllowed = 'move';
    });
    handle.addEventListener('dragend', () => {
      if (dragging) dragging.classList.remove('dragging');
      dragging = null;
    });
  }
  tbody.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    const target = ev.target.closest('tr');
    if (!target || !dragging || target === dragging) return;
    const rect = target.getBoundingClientRect();
    const before = (ev.clientY - rect.top) < rect.height / 2;
    if (before) target.parentNode.insertBefore(dragging, target);
    else target.parentNode.insertBefore(dragging, target.nextSibling);
    dirty = true;
    if (saveBtn) saveBtn.disabled = false;
  });

  saveBtn?.addEventListener('click', async () => {
    if (!dirty) return;
    const pairs = [];
    let pos = 1;
    for (const tr of tbody.querySelectorAll('tr[data-sector-id]')) {
      pairs.push({ id: parseInt(tr.dataset.sectorId, 10), position: pos++ });
    }
    try {
      await api('/api/sector-rotation/ordering', {
        method: 'POST',
        body: JSON.stringify(pairs),
      });
      dirty = false;
      saveBtn.disabled = true;
      $('#sr-saved-stamp').textContent = `Saved ${new Date().toLocaleTimeString()} — manual order active.`;
      renderSectorRotation(); // re-render so reset button appears
    } catch (e) { alert('Save failed: ' + e.message); }
  });
}

function sortSectors(rows, key, dir) {
  const mult = dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const av = a[key], bv = b[key];
    if (av == null && bv == null) return 0;
    if (av == null) return 1; // nils last
    if (bv == null) return -1;
    return (av - bv) * mult;
  });
}

// Spec 9g D4 — sector code → scorecard map. Cached for the page lifetime
// since scorecards rarely change. Returns Map<sectorCode, {code, displayName}>.
let _scorecardCoverageCache = null;
async function loadScorecardCoverage() {
  if (_scorecardCoverageCache) return _scorecardCoverageCache;
  const map = new Map();
  try {
    const r = await api('/api/scorecards');
    for (const sc of (r.scorecards || [])) {
      for (const code of (sc.appliesToSectors || [])) {
        if (!map.has(code)) map.set(code, { code: sc.code, displayName: sc.displayName });
      }
    }
  } catch (_) { /* empty map */ }
  _scorecardCoverageCache = map;
  return map;
}

async function loadJordiSectorRead() {
  try {
    const r = await api('/api/preferences/jordi_current_sector_read');
    return r.value || '';
  } catch (_) {
    return '';
  }
}

// ============================================================================
// Spec 9g — Scorecard Repository tab
// ============================================================================
//
// Two-pane layout: scorecard list left, viewer/editor right. URL hash (or
// state.selectedScorecard) determines which scorecard is open. Linked nav
// from the Sector Rotation tab routes here with a code preselected.

if (state.selectedScorecard == null) state.selectedScorecard = null;
let _scorecardListCache = null;

// SC-34 — static "Process / Playbook" doctrine card pinned to the top of the
// Scorecards tab. Renders the FT process-flow flowchart (idea → locked thesis):
// Phase A (hedge-fund-analyst skill → candidate) → Phase B (ft-thesis skill →
// lock). Reference material only — no DB schema, no endpoints, no data binding.
// The SVG is inlined (not served as a file) to match FT's single-file SPA
// convention and so neutral structural fills theme via FT's CSS vars; the
// semantic A-teal / B-blue / decision-amber / veto-red / locked-green colours
// are kept hardcoded because they carry meaning (per the handover). Update the
// chart only when the process itself changes (re-issue the asset from Claude.ai).
const PLAYBOOK_SVG = `<svg viewBox="0 0 720 1440" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="FT process flow from idea to locked thesis">
  <style>
    text { font-family: var(--font-sans), system-ui, -apple-system, 'Segoe UI', sans-serif; fill: rgb(var(--color-text)); }
    .mono { font-family: var(--font-mono), ui-monospace,'SF Mono',Menlo,Consolas,monospace; }
    .dim  { fill: rgb(var(--color-text-muted)); }
    .ttl  { font-weight:700; }
    .teal { fill:#2dd4bf; } .blue { fill:#60a5fa; } .amber{ fill:#f5a524; }
    .red  { fill:#f87171; } .grn  { fill:#4ade80; }
    .ls   { letter-spacing:1.6px; }
    .panel{ fill: rgb(var(--color-bg)); stroke: rgb(var(--color-border)); }
    .ncard{ fill: rgb(var(--color-surface)); stroke: rgb(var(--color-border-strong)); }
  </style>
  <defs>
    <marker id="ah" markerWidth="12" markerHeight="12" refX="5" refY="5" orient="auto">
      <path d="M1,1 L9,5 L1,9" fill="none" stroke="#566472" stroke-width="1.6"/>
    </marker>
  </defs>

  <rect x="6" y="6" width="708" height="1428" rx="14" class="panel"/>

  <text x="40" y="44" class="ttl" font-size="22">FT — From Idea to Locked Thesis</text>
  <text x="40" y="64" class="dim" font-size="12.5">Two skills, two phases. They never overlap — and don't skip a stage.</text>
  <text x="680" y="40" class="mono dim" font-size="10" text-anchor="end">personal use · not advice</text>
  <line x1="40" y1="80" x2="680" y2="80" stroke="#1f2630"/>

  <!-- PHASE A -->
  <text x="40" y="108" class="mono teal ls" font-size="13">PHASE A · IDENTIFY THE PICK</text>
  <text x="680" y="108" class="mono teal" font-size="11" text-anchor="end">hedge-fund-analyst skill</text>
  <line x1="40" y1="116" x2="680" y2="116" stroke="#2dd4bf" stroke-opacity="0.45"/>
  <rect x="44" y="132" width="3" height="488" fill="#2dd4bf" fill-opacity="0.4"/>

  <rect x="56" y="132" width="608" height="60" rx="9" class="ncard"/>
  <text x="76" y="160" class="ttl" font-size="14">① Signal spotted</text>
  <text x="76" y="180" class="mono dim" font-size="11">podcast · article · earnings transcript · a raw idea — you notice it (human-led)</text>
  <line x1="360" y1="192" x2="360" y2="212" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <rect x="56" y="216" width="608" height="76" rx="9" fill="#1a1710" stroke="#f5a524"/>
  <rect x="76" y="228" width="64" height="16" rx="3" fill="#f5a524" fill-opacity="0.15" stroke="#f5a524" stroke-opacity="0.5"/>
  <text x="108" y="240" class="mono amber" font-size="9" text-anchor="middle">DECISION</text>
  <text x="76" y="266" class="ttl" font-size="13.5">Is the theme worth the research bandwidth?</text>
  <text x="76" y="284" class="mono dim" font-size="11">scale · transmission mechanism · opportunity cost (Jordi evaluation gate)</text>
  <text x="644" y="240" class="mono dim" font-size="10" text-anchor="end">no → park / monitor</text>
  <line x1="360" y1="292" x2="360" y2="312" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <!-- A3 skill -->
  <rect x="56" y="316" width="608" height="144" rx="9" fill="#0f211f" stroke="#2dd4bf" stroke-width="1.5"/>
  <rect x="76" y="328" width="46" height="16" rx="3" fill="#2dd4bf" fill-opacity="0.15" stroke="#2dd4bf" stroke-opacity="0.5"/>
  <text x="99" y="340" class="mono teal" font-size="9" text-anchor="middle">SKILL</text>
  <text x="76" y="366" class="ttl" font-size="14">② Run hedge-fund-analyst → PM Research Memo</text>
  <text x="76" y="386" class="mono dim" font-size="11">value-chain · 2nd/3rd-order · Bull/Base/Bear · candidate watchlist</text>
  <line x1="76" y1="398" x2="644" y2="398" stroke="#243a38"/>
  <rect x="76" y="406" width="44" height="18" rx="3" fill="#2dd4bf" fill-opacity="0.18" stroke="#2dd4bf" stroke-opacity="0.6"/>
  <text x="98" y="419" class="mono teal" font-size="9" text-anchor="middle">TYPE</text>
  <text x="128" y="419" class="mono teal" font-size="11">Use the "hedge-fund-analyst" skill<tspan class="dim"> + your input</tspan></text>
  <text x="76" y="443" class="mono dim" font-size="10">or fires automatically on investment material — "read-through?", "winners/losers?", "thesis on X"</text>
  <line x1="360" y1="460" x2="360" y2="480" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <rect x="56" y="484" width="608" height="56" rx="9" class="ncard"/>
  <text x="76" y="510" class="ttl" font-size="14">③ Candidate name(s) → add to FT watchlist</text>
  <text x="76" y="528" class="mono dim" font-size="11">the memo's names are leads to investigate, never scored verdicts</text>
  <line x1="360" y1="540" x2="360" y2="560" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <rect x="56" y="564" width="608" height="56" rx="9" fill="#1a1710" stroke="#f5a524"/>
  <rect x="76" y="574" width="64" height="16" rx="3" fill="#f5a524" fill-opacity="0.15" stroke="#f5a524" stroke-opacity="0.5"/>
  <text x="108" y="586" class="mono amber" font-size="9" text-anchor="middle">DECISION</text>
  <text x="150" y="587" class="ttl" font-size="13.5">Does it clear YOUR judgment?</text>
  <text x="76" y="610" class="mono dim" font-size="11">crowding · sentiment · macro / regime · portfolio fit (the human call)</text>
  <text x="644" y="587" class="mono dim" font-size="10" text-anchor="end">no → watchlist</text>

  <line x1="360" y1="620" x2="360" y2="688" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>
  <rect x="252" y="654" width="216" height="20" rx="4" fill="#0d1117"/>
  <text x="360" y="668" class="mono" font-size="10.5" fill="#9fb0c0" text-anchor="middle">HANDOFF · you've chosen a ticker to score</text>

  <!-- PHASE B -->
  <text x="40" y="714" class="mono blue ls" font-size="13">PHASE B · COMPLETE THE THESIS</text>
  <text x="680" y="714" class="mono blue" font-size="11" text-anchor="end">ft-thesis skill (in build)</text>
  <line x1="40" y1="722" x2="680" y2="722" stroke="#60a5fa" stroke-opacity="0.45"/>
  <rect x="44" y="738" width="3" height="600" fill="#60a5fa" fill-opacity="0.4"/>

  <rect x="56" y="738" width="608" height="68" rx="9" class="ncard"/>
  <text x="76" y="766" class="ttl" font-size="14">④ Route to sector adapter (+ sub-type)</text>
  <text x="76" y="786" class="mono dim" font-size="11">pick the adapter · new sector? register its slug in the FT parser first</text>
  <line x1="360" y1="806" x2="360" y2="826" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <!-- B2 skill -->
  <rect x="56" y="830" width="608" height="240" rx="9" fill="#101a2b" stroke="#60a5fa" stroke-width="1.5"/>
  <rect x="76" y="842" width="46" height="16" rx="3" fill="#60a5fa" fill-opacity="0.15" stroke="#60a5fa" stroke-opacity="0.5"/>
  <text x="99" y="854" class="mono blue" font-size="9" text-anchor="middle">SKILL</text>
  <text x="76" y="880" class="ttl" font-size="14">⑤ Run ft-thesis → Stage 1–4 lock</text>
  <text x="76" y="904" class="mono" font-size="11"><tspan class="blue">Stage 1</tspan> — Gemini 3.1 Pro blind draft (8-Q scorecard; NO expected band)</text>
  <text x="76" y="924" class="mono" font-size="11"><tspan class="blue">Stage 2</tspan> — Claude empirical audit: primary sources, flag fabrications,</text>
  <text x="150" y="940" class="mono dim" font-size="11">and ask "why is this NOT a higher score?"</text>
  <text x="76" y="960" class="mono" font-size="11"><tspan class="blue">Stage 3</tspan> — optional Gemini re-pass; skip / abandon if it adds errors (CCJ)</text>
  <text x="76" y="980" class="mono" font-size="11"><tspan class="blue">Stage 4</tspan> — Claude + you → tally + pass-gate (6+ pillars ≥1; Q1 and Q3 ≥1) + band</text>
  <line x1="76" y1="996" x2="644" y2="996" stroke="#21304a"/>
  <rect x="76" y="1002" width="44" height="18" rx="3" fill="#60a5fa" fill-opacity="0.18" stroke="#60a5fa" stroke-opacity="0.6"/>
  <text x="98" y="1015" class="mono blue" font-size="9" text-anchor="middle">TYPE</text>
  <text x="128" y="1015" class="mono blue" font-size="11">Use the "ft-thesis" skill<tspan class="dim"> then: score / audit / lock TICKER</tspan></text>
  <text x="76" y="1038" class="mono dim" font-size="10">or: "score TICKER" · "build the stage-1 prompt" · "which adapter?" · "re-score after earnings"</text>
  <text x="76" y="1056" class="mono dim" font-size="10">two-step guard: the skill confirms scope, waits, then runs</text>
  <line x1="360" y1="1070" x2="360" y2="1090" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <rect x="56" y="1094" width="608" height="56" rx="9" fill="#1a1710" stroke="#f5a524"/>
  <rect x="76" y="1104" width="64" height="16" rx="3" fill="#f5a524" fill-opacity="0.15" stroke="#f5a524" stroke-opacity="0.5"/>
  <text x="108" y="1116" class="mono amber" font-size="9" text-anchor="middle">DECISION</text>
  <text x="150" y="1117" class="ttl" font-size="13.5">Do YOU lock it? — the skill never auto-locks</text>
  <text x="76" y="1140" class="mono dim" font-size="11">hold or re-score if it doesn't clear; lock as v1 when it does</text>
  <line x1="360" y1="1150" x2="360" y2="1170" stroke="#566472" stroke-width="1.6" marker-end="url(#ah)"/>

  <rect x="56" y="1174" width="608" height="56" rx="9" fill="#0f1f16" stroke="#4ade80" stroke-width="1.3"/>
  <text x="76" y="1200" class="ttl" font-size="14">⑥ Locked thesis v1 — stored</text>
  <text x="76" y="1218" class="mono dim" font-size="11">title em-dashes · &gt; metadata · Status: Locked — date · Final Score line</text>
  <line x1="360" y1="1230" x2="360" y2="1254" stroke="#566472" stroke-width="1.6" stroke-dasharray="4 4" marker-end="url(#ah)"/>
  <text x="372" y="1246" class="mono dim" font-size="10">at entry</text>

  <rect x="56" y="1258" width="608" height="80" rx="9" class="ncard"/>
  <text x="76" y="1284" class="ttl" font-size="14">⑦ At entry → Execution layer (Percoco)</text>
  <text x="76" y="1304" class="mono dim" font-size="11">regime check + Percoco 8-Q + position sizing + portfolio-risk caps</text>
  <text x="76" y="1322" class="mono" font-size="11">all three layers must clear  ·  <tspan class="red">R-multiple &lt; 1.5 = VETO</tspan></text>

  <line x1="40" y1="1370" x2="680" y2="1370" stroke="#1f2630"/>
  <text x="40" y="1392" class="mono dim" font-size="10.5">Phase A = candidates and context, never a score.   Phase B = scores and locks, never invents the idea.</text>
  <text x="40" y="1410" class="mono dim" font-size="10.5">Colours remap to FT's CSS vars on embed.  ·  Not investment advice — personal use.</text>
</svg>`;

function playbookCardHTML(collapsed) {
  return `
    <div class="ct-section playbook-card">
      <div class="playbook-head" id="playbook-head" role="button" tabindex="0"
           aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="playbook-body"
           title="Click to ${collapsed ? 'expand' : 'collapse'}">
        <span class="playbook-caret">${collapsed ? '▸' : '▾'}</span>
        <h3 class="ct-section-head" style="margin:0">Process / Playbook <span class="dim">— idea → locked thesis</span></h3>
      </div>
      <div class="playbook-body${collapsed ? ' collapsed' : ''}" id="playbook-body">
        <div class="playbook-svg-wrap">${PLAYBOOK_SVG}</div>
      </div>
    </div>
  `;
}

async function renderScorecards() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading scorecards…</div>';

  // SC-27: two labelled sections on the Scorecards tab — "Stock Scorecards"
  // (sector_scorecards) then "Crypto Scorecards". The crypto section is a
  // second mount of the Crypto Theses tab's Adapter-Repository render reading
  // the same live /api/crypto/adapters path (mirror, not relocate; read-only,
  // no copy). The Crypto Theses tab itself is unchanged.
  let list, cryptoAdapters, playbookCollapsed = false;
  try {
    const [scRes, caRes, pbRes] = await Promise.all([
      api('/api/scorecards'),
      api('/api/crypto/adapters').catch(() => ({ adapters: [] })),
      // SC-34 — collapse state for the Process/Playbook card (default expanded).
      api('/api/preferences/playbook_card_collapsed').catch(() => ({ value: null })),
    ]);
    list = scRes.scorecards || [];
    cryptoAdapters = caRes.adapters || [];
    playbookCollapsed = !!(pbRes && pbRes.value === 'true');
    _scorecardListCache = list;
    _cryptoAdapterListCache = cryptoAdapters;
  } catch (e) {
    content.innerHTML = `<div class="empty"><div class="loss">scorecards failed: ${escapeHTML(e.message)}</div></div>`;
    return;
  }

  // Pre-select stock: state.selectedScorecard → first locked → first row.
  let selected = state.selectedScorecard
    || list.find(s => s.status === 'locked' && !s.isDoctrine)?.code
    || list.find(s => s.status === 'locked')?.code
    || list[0]?.code
    || null;
  state.selectedScorecard = selected;

  // Pre-select crypto (dedicated key so it never bleeds into the Crypto
  // Theses tab's own selection state).
  let cryptoSelected = state.selectedScCryptoAdapter
    || cryptoAdapters.find(a => a.status === 'locked')?.slug
    || cryptoAdapters[0]?.slug
    || null;
  state.selectedScCryptoAdapter = cryptoSelected;

  const statusIcon = (s) => {
    if (s.isDoctrine) return '📖';
    if (s.status === 'locked') return '🔒';
    if (s.status === 'needs-review') return '🔄';
    return '⚠';
  };
  const statusLabel = (s) => {
    if (s.isDoctrine) return 'doctrine';
    return s.status;
  };

  const leftPane = list.map(s => {
    const cls = ['sc-row'];
    if (s.code === selected) cls.push('active');
    const hcount = s.holdingsCount || 0;
    return `
      <div class="${cls.join(' ')}" data-sc-code="${escapeHTML(s.code)}" tabindex="0">
        <div class="sc-row-title">${escapeHTML(s.displayName)}</div>
        <div class="sc-row-meta">
          <span class="sc-version">v${escapeHTML(s.currentVersion)}</span>
          <span class="sc-status">${statusIcon(s)} ${escapeHTML(statusLabel(s))}</span>
          ${hcount > 0 ? `<span class="sc-holdings">${hcount} holding${hcount === 1 ? '' : 's'}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');

  content.innerHTML = `
    ${playbookCardHTML(playbookCollapsed)}
    <div class="ct-section">
      <h3 class="ct-section-head">Stock Scorecards <span class="dim">(${list.length})</span></h3>
      <div class="scorecards-layout">
        <aside class="sc-left">
          <div class="sc-list">${leftPane || '<p class="dim">No scorecards seeded.</p>'}</div>
        </aside>
        <section class="sc-right" id="sc-right">
          <div class="empty">loading…</div>
        </section>
      </div>
    </div>
    ${renderAdapterRepository(cryptoAdapters, cryptoSelected, 'Crypto Scorecards')}
  `;

  // SC-34 — wire the Process/Playbook collapse toggle. Pure DOM toggle (no
  // re-render) + persist the new state to user_preferences.playbook_card_collapsed.
  const pbHead = content.querySelector('#playbook-head');
  if (pbHead) {
    const pbToggle = async () => {
      const body = content.querySelector('#playbook-body');
      const caret = pbHead.querySelector('.playbook-caret');
      const nowCollapsed = !body.classList.contains('collapsed');
      body.classList.toggle('collapsed', nowCollapsed);
      if (caret) caret.textContent = nowCollapsed ? '▸' : '▾';
      pbHead.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true');
      pbHead.title = 'Click to ' + (nowCollapsed ? 'expand' : 'collapse');
      try {
        await api('/api/preferences/playbook_card_collapsed', {
          method: 'PUT',
          body: JSON.stringify({ value: String(nowCollapsed) }),
        });
      } catch (e) { /* persistence is best-effort; UI already toggled */ }
    };
    pbHead.addEventListener('click', pbToggle);
    pbHead.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pbToggle(); }
    });
  }

  // Wire stock left-pane clicks.
  for (const row of content.querySelectorAll('.sc-row[data-sc-code]')) {
    const open = () => {
      state.selectedScorecard = row.dataset.scCode;
      renderScorecards();
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
  }

  // SC-27: wire crypto adapter pane clicks (stay on the Scorecards tab — keep
  // the crypto selection in the dedicated Scorecards-tab state key).
  for (const row of content.querySelectorAll('.ca-row[data-ca-slug]')) {
    const open = () => {
      state.selectedScCryptoAdapter = row.dataset.caSlug;
      renderScorecards();
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
  }

  // Load both right panes (#sc-right and #ca-right are unique on this tab).
  await Promise.all([
    selected ? loadScorecardRightPane(selected) : Promise.resolve(),
    cryptoSelected ? loadCryptoAdapterRightPane(cryptoSelected) : Promise.resolve(),
  ]);
}

// ---------- Spec 15: Theses tab (GitHub-backed thesis library) ---------

// state.theses { adapterFilter, urgencyFilter, sortKey, sortDir, selectedId }
if (!state.theses) {
  state.theses = { adapterFilter: '', urgencyFilter: '', sortKey: 'score', sortDir: 'desc', selectedId: null };
}

const ADAPTER_LABEL = {
  pharma: 'Pharma',
  ai_infra_semi: 'AI-Infra/Semi',
  hydrocarbons: 'Hydrocarbons',
  energy_power: 'Energy-Power',
  defense: 'Defense',
  mining_metals: 'Mining & Metals',
  industrial_electrical: 'Industrial-Electrical',
  cloud_infra: 'Cloud-Infra',
  asset_hedge: 'Asset-Hedge',  // Spec 9i 4-pillar /8 framework
};

// SC-55 P4 — loud ingest problems: files FT could not ingest, a failing sync, a reconciliation that found
// something. Nothing is rendered while everything is healthy.
function thesisHealthBanner(h) {
  if (!h || !h.configured) return '';
  const parts = [];
  const fails = h.failures || [];
  if (fails.length) {
    parts.push(`<div><strong>${fails.length} file${fails.length === 1 ? '' : 's'} could not be ingested</strong> (any existing thesis for the file is archived, not deleted):<ul style="margin:0.3rem 0 0 1.2rem">${
      fails.map(f => `<li><code>${escapeHTML(f.path)}</code> — ${escapeHTML(f.error)} <span class="dim">(since ${escapeHTML(new Date(f.firstSeen * 1000).toISOString().slice(0, 16).replace('T', ' '))} UTC)</span></li>`).join('')}</ul></div>`);
  }
  const sy = h.sync || {};
  if ((sy.consecutiveFailures || 0) >= 1) {
    parts.push(`<div><strong>Sync is failing</strong> — ${sy.consecutiveFailures} in a row${sy.lastError ? ': ' + escapeHTML(sy.lastError) : ''}. New or edited theses are not being picked up.</div>`);
  }
  const rc = h.reconcile;
  if (rc && rc.status !== 'ok') {
    parts.push(`<div><strong>Repo vs index: ${rc.status === 'aborted' ? 'sync aborted, nothing changed' : rc.mismatches + ' mismatch' + (rc.mismatches === 1 ? '' : 'es')}</strong> <span class="dim">(last check ${escapeHTML(new Date(rc.ranAt * 1000).toISOString().slice(0, 16).replace('T', ' '))} UTC, ${escapeHTML(rc.trigger)})</span></div>`);
  }
  if (!parts.length) return '';
  return `<div class="thesis-gaps" style="border-left:3px solid var(--loss, #c0392b);padding:0.6rem 0.9rem;margin-bottom:0.8rem">
    <div class="gap-title loss">⚠ Thesis library needs attention</div>
    ${parts.join('')}
  </div>`;
}

function urgencyBadge(u, dateStr, t) {
  // u ∈ {none, amber, red, revision_needed}. t (optional) is the /api/theses row, for SC-56 provenance.
  const cal = t ? { status: t.earningsStatus, date: t.nextEarningsDate, isEstimate: t.earningsIsEstimate, source: t.earningsSource,
    fetchedAt: t.earningsFetchedAt, lastReportedDate: t.lastReportedDate, note: t.earningsNote } : null;
  const tip = escapeHTML(calendarTip(cal));
  const lbl = calendarLabel(cal, dateStr);
  const reported = cal && cal.lastReportedDate ? `<div class="dim" style="font-size:0.8em">reported ${escapeHTML(cal.lastReportedDate)}</div>` : '';
  const nextLine = `<span class="${lbl.cls}">${escapeHTML(lbl.text)}</span>`;
  if (u === 'revision_needed') {
    return `<span class="urgency-badge revision" title="A report (${escapeHTML((cal && cal.lastReportedDate) || 'date unknown')}) has come out since the thesis was locked — re-score recommended">📝 revision</span>${reported}${dateStr || (cal && cal.status) ? `<div title="${tip}" style="font-size:0.8em">next: ${nextLine}</div>` : ''}`;
  }
  if (u === 'red') {
    return `<span class="urgency-badge red" title="Earnings in ≤3 days · ${tip}">🔴 ${escapeHTML(dateStr || '')}${cal && cal.isEstimate ? ' est' : ''}</span>${reported}`;
  }
  if (u === 'amber') {
    return `<span class="urgency-badge amber" title="Earnings in ≤14 days · ${tip}">🟡 ${escapeHTML(dateStr || '')}${cal && cal.isEstimate ? ' est' : ''}</span>${reported}`;
  }
  return `<span title="${tip}">${nextLine}</span>${reported}`;
}

function scoreCellTheses(score, max) {
  if (score == null) return '<span class="dim">—</span>';
  // Pass thresholds differ per framework per Spec 9i calibration ladders:
  //   /16 operating stock: 12+ = strong (passes screen)
  //   /8  asset hedge:     5+  = strong (core allocation)
  //   default fallback:    >= 75% of max
  let threshold;
  if (max === 16) threshold = 12;
  else if (max === 8) threshold = 5;
  else threshold = Math.ceil(max * 0.75);
  const passed = score >= threshold;
  return `<span class="score-badge ${passed ? 'pass' : 'fail'}">${score}/${max}${passed ? ' ✓' : ''}</span>`;
}

async function renderTheses() {
  const content = $('#content');
  content.innerHTML = `<div class="empty"><div>Loading thesis library…</div></div>`;
  let payload, gaps, health;
  try {
    [payload, gaps, health] = await Promise.all([
      api('/api/theses' + (state.theses.adapterFilter ? `?adapter=${encodeURIComponent(state.theses.adapterFilter)}` : '')),
      api('/api/theses/gaps').catch(() => ({ gaps: [] })),
      api('/api/theses/health').catch(() => null), // SC-55 P4
    ]);
  } catch (err) {
    content.innerHTML = `<div class="empty"><div class="loss">error loading theses: ${escapeHTML(err.message)}</div></div>`;
    return;
  }

  if (!payload.configured) {
    content.innerHTML = `
      <div class="empty">
        <div>Thesis Library is not configured on this server.</div>
        <div class="hint">Server admin needs to set <code>FT_GITHUB_TOKEN</code> (a fine-grained PAT with Contents:write on <code>cross_sector_research</code>) in <code>/etc/ft/env</code> and restart FT.</div>
      </div>`;
    return;
  }

  let theses = payload.theses || [];
  // v1.9.0 — refresh the nav-bar badge count.
  state.thesesRevisionCount = theses.filter(t => t.earningsUrgency === 'revision_needed').length;
  // Client-side urgency filter (server only filters adapter).
  if (state.theses.urgencyFilter) {
    theses = theses.filter(t => t.earningsUrgency === state.theses.urgencyFilter);
  }
  // Client-side sort.
  const { sortKey, sortDir } = state.theses;
  theses.sort((a, b) => {
    let av, bv;
    switch (sortKey) {
      case 'ticker':     av = a.ticker; bv = b.ticker; break;
      case 'adapter':    av = a.adapter; bv = b.adapter; break;
      case 'lockedDate': av = a.lockedDate || ''; bv = b.lockedDate || ''; break;
      case 'nextEarnings': av = a.nextEarningsDate || '9999'; bv = b.nextEarningsDate || '9999'; break;
      case 'score':
      default: av = a.score == null ? -1 : a.score; bv = b.score == null ? -1 : b.score; break;
    }
    if (av < bv) return sortDir === 'asc' ? -1 : 1;
    if (av > bv) return sortDir === 'asc' ? 1 : -1;
    return 0;
  });

  // Adapter filter options.
  const adapterOpts = Object.entries(ADAPTER_LABEL)
    .map(([k, v]) => `<option value="${k}" ${state.theses.adapterFilter === k ? 'selected' : ''}>${escapeHTML(v)}</option>`)
    .join('');

  // Gap report — split owned (holdings) from watchlist, show ALL of each.
  const gapList = (gaps.gaps || []);
  const ownedGaps = gapList.filter(g => g.kind === 'holding');
  const watchGaps = gapList.filter(g => g.kind === 'watchlist');
  const otherGaps = gapList.filter(g => g.kind !== 'holding' && g.kind !== 'watchlist'); // SC-55 P3: file in repo, not indexed, ticker neither held nor watched
  // SC-55: a gap can mean "thesis archived" (file gone or unreadable) or "no live thesis"; plain gaps have no reason.
  const gapReasonLabel = { archived: 'thesis archived (file missing or unreadable)', no_live_thesis: 'no live thesis (only superseded versions)', file_not_indexed: 'locked file is in the repo but not indexed' };
  const renderGapPill = (g, klass) => `
    <span class="gap-pill ${klass}" title="${escapeHTML(g.name)}${g.sector ? ' · ' + escapeHTML(g.sector) : ''}${g.reason ? ' · ' + escapeHTML(gapReasonLabel[g.reason] || g.reason) : ''}">
      ${escapeHTML(g.ticker)}${g.reason ? ' ⚠' : ''}
    </span>`;
  const gapHTML = gapList.length === 0
    ? `<div class="gap-empty">✓ Every holding and watchlist stock has a thesis on file.</div>`
    : `
      <div class="gap-section">
        <div class="gap-section-title">
          <span class="gap-section-label owned">Owned</span>
          <span class="dim">${ownedGaps.length} without thesis</span>
        </div>
        ${ownedGaps.length === 0
          ? `<div class="gap-empty-sub">✓ All holdings have a thesis on file.</div>`
          : `<div class="gap-pills">${ownedGaps.map(g => renderGapPill(g, 'holding')).join('')}</div>`}
      </div>
      <div class="gap-section">
        <div class="gap-section-title">
          <span class="gap-section-label watch">Watchlist</span>
          <span class="dim">${watchGaps.length} without thesis</span>
        </div>
        ${watchGaps.length === 0
          ? `<div class="gap-empty-sub">✓ All watchlist stocks have a thesis on file.</div>`
          : `<div class="gap-pills">${watchGaps.map(g => renderGapPill(g, 'watch')).join('')}</div>`}
      </div>${otherGaps.length === 0 ? '' : `
      <div class="gap-section">
        <div class="gap-section-title">
          <span class="gap-section-label watch">Not indexed</span>
          <span class="dim">${otherGaps.length} locked file${otherGaps.length === 1 ? '' : 's'} in the repo without a row</span>
        </div>
        <div class="gap-pills">${otherGaps.map(g => renderGapPill(g, 'watch')).join('')}</div>
      </div>`}`;

  // Group sorted theses by ownership (owned > watchlist > other).
  const owned     = theses.filter(t => t.ownership === 'owned');
  const watchlist = theses.filter(t => t.ownership === 'watchlist');
  const other     = theses.filter(t => t.ownership === 'other' || !t.ownership);

  const sortHead = (key, label) => {
    const active = state.theses.sortKey === key;
    const arrow = active ? (state.theses.sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<th class="th-sort ${active ? 'active' : ''}" data-sort-key="${key}">${label}${arrow}</th>`;
  };

  const rowHTML = (t) => {
    const sel = state.theses.selectedId === t.id ? 'selected' : '';
    return `
      <tr class="thesis-row ${sel}" data-thesis-id="${t.id}">
        <td><strong>${escapeHTML(t.ticker)}</strong></td>
        <td>${escapeHTML(t.companyName || '—')}</td>
        <td><span class="dim">${escapeHTML(ADAPTER_LABEL[t.adapter] || t.adapter)}${t.subType ? ' · ' + escapeHTML(t.subType) : ''}</span></td>
        <td>${scoreCellTheses(t.score, t.maxScore)}</td>
        <td><span class="dim">v${t.version}</span></td>
        <td><span class="dim">${escapeHTML(t.lockedDate || '—')}</span></td>
        <td>${urgencyBadge(t.earningsUrgency, t.nextEarningsDate, t)}</td>
        <td>
          ${t.earningsUrgency === 'revision_needed'
            ? `<button class="row-mini" data-revprompt="${t.id}" title="Generate LLM prompt to revise this thesis">📋</button>`
            : ''}
          <a href="${escapeHTML(t.githubUrl)}" target="_blank" rel="noopener" class="dim" title="Open on GitHub">↗</a>
        </td>
      </tr>
    `;
  };

  const tableSection = (label, klass, rows, emptyMsg) => `
    <div class="theses-section">
      <div class="theses-section-head">
        <span class="theses-section-label ${klass}">${label}</span>
        <span class="dim">${rows.length} thesis${rows.length === 1 ? '' : 'es'}</span>
      </div>
      <div class="tablewrap">
        <table class="holdings theses-table">
          <thead>
            <tr>
              ${sortHead('ticker', 'Ticker')}
              <th>Company</th>
              ${sortHead('adapter', 'Adapter · sub-type')}
              ${sortHead('score', 'Score')}
              <th>Ver</th>
              ${sortHead('lockedDate', 'Locked')}
              ${sortHead('nextEarnings', 'Next earnings')}
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${rows.length > 0
              ? rows.map(rowHTML).join('')
              : `<tr><td colspan="8"><div class="theses-section-empty dim">${emptyMsg}</div></td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  content.innerHTML = `
    <div class="theses-tab">
      <!-- Drop zone -->
      <div class="thesis-dropzone" id="thesis-dropzone">
        <div class="dz-icon">📄</div>
        <div class="dz-headline">Drop a locked thesis .md here</div>
        <div class="dz-sub">
          Auto-detects ticker · adapter · score · version.
          Optional: drop the updated <code>_scoring_log.md</code> alongside.
        </div>
        <input type="file" id="dz-file-input" accept=".md,text/markdown" multiple hidden />
        <button class="btn-ghost" id="dz-browse">Choose file(s)…</button>
        <button class="btn-ghost" id="dz-guided" title="Fill a guided form → generates a strict-format MD → uploads it">✍️ Guided form…</button>
        <button class="btn-ghost" id="dz-refresh" title="Re-pull from GitHub now">⟳ Refresh</button>
      </div>
      <div id="dz-status"></div>

      ${thesisHealthBanner(health)}
      <!-- Gap report -->
      <div class="thesis-gaps">
        <div class="gap-title">Coverage gaps <span class="dim">— ${ownedGaps.length + watchGaps.length} stock${ownedGaps.length + watchGaps.length === 1 ? '' : 's'} without a thesis</span></div>
        ${gapHTML}
      </div>

      <!-- Filters -->
      <div class="theses-toolbar">
        <label>Adapter
          <select id="th-adapter-filter">
            <option value="">All adapters</option>
            ${adapterOpts}
          </select>
        </label>
        <label>Urgency
          <select id="th-urgency-filter">
            <option value="" ${!state.theses.urgencyFilter ? 'selected' : ''}>All</option>
            <option value="red" ${state.theses.urgencyFilter === 'red' ? 'selected' : ''}>🔴 ≤3 days</option>
            <option value="amber" ${state.theses.urgencyFilter === 'amber' ? 'selected' : ''}>🟡 ≤14 days</option>
            <option value="revision_needed" ${state.theses.urgencyFilter === 'revision_needed' ? 'selected' : ''}>📝 revision needed</option>
            <option value="none" ${state.theses.urgencyFilter === 'none' ? 'selected' : ''}>No flag</option>
          </select>
        </label>
        <span class="dim" style="margin-left:auto">${theses.length} thesis${theses.length === 1 ? '' : 'es'} on file</span>
      </div>

      <!-- Index tables — grouped by ownership -->
      ${theses.length === 0
        ? '<div class="empty"><div>No theses on file. Drop your first .md above.</div></div>'
        : `
          ${tableSection('OWNED', 'owned', owned, 'No theses for stocks you currently hold.')}
          ${tableSection('WATCHLIST', 'watch', watchlist, 'No theses for watchlist stocks.')}
          ${other.length > 0 ? tableSection('OTHER', 'other', other, '') : ''}
        `}

      <!-- Inline viewer -->
      <div class="thesis-viewer" id="thesis-viewer">
        <div class="dim">Click any row above to read the thesis here.</div>
      </div>
    </div>
  `;

  wireThesesEvents();
  if (state.theses.selectedId) {
    loadThesisIntoViewer(state.theses.selectedId);
  }
}

function wireThesesEvents() {
  const dz = $('#thesis-dropzone');
  const fi = $('#dz-file-input');
  if (!dz || !fi) return;

  $('#dz-browse')?.addEventListener('click', () => fi.click());
  fi.addEventListener('change', () => handleThesisDrop([...fi.files]));
  $('#dz-guided')?.addEventListener('click', () => openStockThesisForm());

  ['dragenter', 'dragover'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach(ev => dz.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation(); dz.classList.remove('dragging');
  }));
  dz.addEventListener('drop', e => {
    const files = [...(e.dataTransfer?.files || [])].filter(f => f.name.endsWith('.md'));
    if (files.length === 0) {
      setDropStatus('error', 'No .md files in the drop — ignoring.');
      return;
    }
    handleThesisDrop(files);
  });

  $('#dz-refresh')?.addEventListener('click', async () => {
    setDropStatus('info', 'Pulling latest from GitHub…');
    try {
      await api('/api/theses/sync', { method: 'POST' });
      setDropStatus('ok', 'Synced — refreshing.');
      setTimeout(() => renderTheses(), 400);
    } catch (err) {
      setDropStatus('error', err.message);
    }
  });

  $('#th-adapter-filter')?.addEventListener('change', e => {
    state.theses.adapterFilter = e.target.value;
    renderTheses();
  });
  $('#th-urgency-filter')?.addEventListener('change', e => {
    state.theses.urgencyFilter = e.target.value;
    renderTheses();
  });
  for (const th of document.querySelectorAll('.theses-table .th-sort')) {
    th.addEventListener('click', () => {
      const k = th.dataset.sortKey;
      if (state.theses.sortKey === k) {
        state.theses.sortDir = state.theses.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.theses.sortKey = k;
        state.theses.sortDir = k === 'score' ? 'desc' : 'asc';
      }
      renderTheses();
    });
  }
  for (const tr of document.querySelectorAll('.thesis-row')) {
    tr.addEventListener('click', () => {
      const id = parseInt(tr.dataset.thesisId, 10);
      state.theses.selectedId = id;
      // Toggle .selected row styling without full re-render
      document.querySelectorAll('.thesis-row.selected').forEach(r => r.classList.remove('selected'));
      tr.classList.add('selected');
      loadThesisIntoViewer(id);
    });
  }
  // v1.9.0 — "Generate revision prompt" buttons. Don't bubble to the
  // row-click handler.
  for (const btn of document.querySelectorAll('[data-revprompt]')) {
    btn.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      const id = parseInt(btn.dataset.revprompt, 10);
      await openRevisionPromptModal(id);
    });
  }
}

async function openRevisionPromptModal(thesisId) {
  let payload;
  try {
    payload = await api('/api/theses/' + thesisId + '/revision-prompt');
  } catch (err) {
    alert('Could not generate prompt: ' + err.message);
    return;
  }
  // Simple inline modal — no existing modal infra to plug into.
  const wrap = document.createElement('div');
  wrap.className = 'rev-prompt-modal';
  wrap.innerHTML = `
    <div class="rev-prompt-backdrop"></div>
    <div class="rev-prompt-box">
      <div class="rev-prompt-head">
        <strong>Revision prompt — ${escapeHTML(payload.ticker)} v${payload.nextVersion}</strong>
        <button class="btn-ghost" id="rev-close" title="Close">×</button>
      </div>
      <div class="rev-prompt-hint dim">
        Paste this into Gemini / Claude / ChatGPT. The model returns the revised thesis markdown. Save as
        <code>${escapeHTML(payload.ticker)}_v${payload.nextVersion}_locked.md</code> and drop into the Stock Theses tab.
      </div>
      <textarea class="rev-prompt-text" readonly>${escapeHTML(payload.prompt)}</textarea>
      <div class="rev-prompt-foot">
        <button class="btn-primary" id="rev-copy">📋 Copy to clipboard</button>
        <span id="rev-copied" class="dim" style="margin-left:0.6rem"></span>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  $('#rev-close').addEventListener('click', close);
  wrap.querySelector('.rev-prompt-backdrop').addEventListener('click', close);
  $('#rev-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(payload.prompt);
      $('#rev-copied').textContent = '✓ Copied';
      setTimeout(() => { const el = $('#rev-copied'); if (el) el.textContent = ''; }, 2000);
    } catch (err) {
      $('#rev-copied').textContent = 'Copy failed — select & ⌘C';
    }
  });
}

function setDropStatus(kind, msg) {
  const el = $('#dz-status');
  if (!el) return;
  const cls = kind === 'error' ? 'loss' : kind === 'ok' ? 'gain' : 'dim';
  el.innerHTML = `<div class="${cls}" style="padding:0.5rem 0">${escapeHTML(msg)}</div>`;
}

// ============================================================
// SC-13 — Stock theses guided form → strict-format MD → existing
// /api/theses/upload (GitHub-first preserved; no DB-first lifecycle,
// no new table). The serializer guarantees the exact format the
// server parser expects (em-dashes, `>`-prefixed metadata, sub-type
// in backticks on the Adapter line, standalone Final Score line).
// (Handover SC-13 / Format Spec §1–§4.)
// ============================================================

// Canonical operating-stock adapter names the parser recognises (Format Spec §4).
const STOCK_ADAPTERS = [
  'Pharma',
  'AI-Infra/Semi',
  'Hydrocarbons',
  'Energy-Power',
  'Defense',
  'Mining/Metals',
  'Industrial-Electrical',
  'Industrial Electrical Equipment',
  'Cloud-Infra',
  'AI-Frontier-Tech',
];

// Serialize the guided-form payload to a strict-format locked-thesis MD.
function serializeStockThesisMD(d) {
  const dash = '—'; // em-dash U+2014
  const lines = [];
  lines.push(`# ${d.ticker} ${dash} ${d.company} ${dash} Locked Thesis ${d.version}`);
  lines.push('');
  lines.push(`> **Ticker:** ${d.ticker}${d.listing ? ` (${d.listing})` : ''}`);
  if (d.pattern === 'asset_hedge') {
    lines.push(`> **Framework:** Asset-Hedge Scorecard (4-pillar /8)`);
    if (d.instrumentType) lines.push(`> **Instrument Type:** ${d.instrumentType}`);
  } else {
    if (d.explicitFramework) lines.push(`> **Framework:** 8-Q Operating Stock (/16)`);
    const subPart = d.subType ? ` (\`${d.subType}\` sub-type ${dash} new)` : '';
    lines.push(`> **Adapter:** ${d.adapter}${subPart}`);
  }
  lines.push(`> **Status:** ${d.status}${d.statusDate ? ` ${dash} ${d.statusDate}` : ''}`);
  lines.push(`> **Final Score:** ${d.score} / ${d.maxScore} ${dash} ${d.verdict}`);
  lines.push(`> **Personal use only. Not investment advice.**`);
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push(d.body && d.body.trim() ? d.body.trim() : `## Thesis\n\n_(body to be completed)_`);
  lines.push('');
  return lines.join('\n');
}

function openStockThesisForm() {
  closeImportModal();
  const today = new Date().toISOString().slice(0, 10);
  const root = document.createElement('div');
  root.id = 'modal-root';
  const adapterOpts = STOCK_ADAPTERS.map(a => `<option value="${escapeHTML(a)}">${escapeHTML(a)}</option>`).join('');
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal modal-wide" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Guided stock thesis</div>
            <div class="desc">Generates a strict-format MD and uploads it via the existing path (→ GitHub → theses index).</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="form-row st-pattern-row">
            <label><input type="radio" name="st-pattern" value="operating" checked> Operating stock <span class="dim">(/16)</span></label>
            <label><input type="radio" name="st-pattern" value="asset_hedge"> Asset-hedge <span class="dim">(/8)</span></label>
          </div>
          <div class="st-grid">
            <div class="form-row"><label for="st-ticker">Ticker *</label><input id="st-ticker" type="text" placeholder="TSM" style="text-transform:uppercase"></div>
            <div class="form-row"><label for="st-version">Version</label><input id="st-version" type="text" value="v1"></div>
            <div class="form-row st-full"><label for="st-company">Company / full name *</label><input id="st-company" type="text" placeholder="Taiwan Semiconductor Manufacturing Co. Ltd."></div>
            <div class="form-row st-full"><label for="st-listing">Listing notes <span class="dim">(Ticker parens)</span></label><input id="st-listing" type="text" placeholder="NYSE ADR / 2330.TW (TWSE primary)"></div>

            <div class="form-row st-operating"><label for="st-adapter">Adapter *</label><select id="st-adapter">${adapterOpts}</select></div>
            <div class="form-row st-operating"><label for="st-subtype">Sub-type <span class="dim">(free-form)</span></label><input id="st-subtype" type="text" placeholder="pure-play-foundry"></div>
            <div class="form-row st-operating st-full"><label class="st-check"><input id="st-explicit-fw" type="checkbox"> Include explicit <code>Framework: 8-Q Operating Stock (/16)</code> line (Pattern C)</label></div>

            <div class="form-row st-hedge st-full" hidden><label for="st-instrument">Instrument Type *</label><input id="st-instrument" type="text" placeholder="Physical-silver-backed ETF — price-tracking"></div>

            <div class="form-row"><label for="st-status">Status</label><select id="st-status"><option>Locked</option><option>Draft</option><option>Superseded</option></select></div>
            <div class="form-row"><label for="st-status-date">Status date</label><input id="st-status-date" type="date" value="${today}"></div>

            <div class="form-row"><label for="st-score">Final score *</label><input id="st-score" type="number" min="0" step="1" placeholder="13"></div>
            <div class="form-row"><label for="st-max">Out of</label><input id="st-max" type="number" value="16" readonly></div>
            <div class="form-row st-full"><label for="st-verdict">Verdict *</label><input id="st-verdict" type="text" placeholder="Core anchor / Strong watchlist / etc."></div>
            <div class="form-row st-full"><label for="st-body">Body markdown <span class="dim">(optional)</span></label><textarea id="st-body" rows="6" placeholder="## Action recommendation&#10;..."></textarea></div>
          </div>
          <div class="st-preview-wrap">
            <div class="st-preview-head">Preview <span class="dim">(this exact MD is uploaded)</span></div>
            <pre class="st-preview" id="st-preview"></pre>
          </div>
          <div class="error" id="st-err"></div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="st-cancel">Cancel</button>
          <button class="btn-primary" id="st-submit">Generate + upload</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);

  const collect = () => {
    const pattern = (document.querySelector('input[name="st-pattern"]:checked') || {}).value || 'operating';
    return {
      pattern,
      ticker: $('#st-ticker').value.trim().toUpperCase(),
      version: ($('#st-version').value.trim() || 'v1').replace(/^v?/i, 'v'),
      company: $('#st-company').value.trim(),
      listing: $('#st-listing').value.trim(),
      adapter: $('#st-adapter').value,
      subType: $('#st-subtype').value.trim(),
      explicitFramework: $('#st-explicit-fw').checked,
      instrumentType: $('#st-instrument').value.trim(),
      status: $('#st-status').value,
      statusDate: $('#st-status-date').value,
      score: $('#st-score').value.trim(),
      maxScore: pattern === 'asset_hedge' ? 8 : 16,
      verdict: $('#st-verdict').value.trim(),
      body: $('#st-body').value,
    };
  };

  const syncPatternUI = () => {
    const pattern = (document.querySelector('input[name="st-pattern"]:checked') || {}).value || 'operating';
    const isHedge = pattern === 'asset_hedge';
    document.querySelectorAll('.st-operating').forEach(el => el.hidden = isHedge);
    document.querySelectorAll('.st-hedge').forEach(el => el.hidden = !isHedge);
    $('#st-max').value = isHedge ? 8 : 16;
  };

  const refreshPreview = () => {
    syncPatternUI();
    const d = collect();
    d.ticker = d.ticker || '<TICKER>';
    d.company = d.company || '<Company>';
    d.verdict = d.verdict || '<verdict>';
    d.score = d.score === '' ? '<N>' : d.score;
    $('#st-preview').textContent = serializeStockThesisMD(d);
  };

  root.querySelectorAll('input, select, textarea').forEach(el => {
    el.addEventListener('input', refreshPreview);
    el.addEventListener('change', refreshPreview);
  });
  refreshPreview();

  $('#modal-close').addEventListener('click', closeImportModal);
  $('#st-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });

  $('#st-submit').addEventListener('click', async () => {
    const err = $('#st-err');
    err.textContent = '';
    const d = collect();
    // Validation (catch problems here rather than via an upload failure — Format Spec §6).
    const missing = [];
    if (!d.ticker) missing.push('Ticker');
    if (!d.company) missing.push('Company');
    if (d.score === '' || isNaN(Number(d.score))) missing.push('Final score');
    if (!d.verdict) missing.push('Verdict');
    if (d.pattern === 'asset_hedge' && !d.instrumentType) missing.push('Instrument Type');
    if (missing.length) { err.textContent = 'Required: ' + missing.join(', ') + '.'; return; }
    if (Number(d.score) < 0 || Number(d.score) > d.maxScore) { err.textContent = `Final score must be 0–${d.maxScore}.`; return; }
    if (d.pattern !== 'asset_hedge' && !STOCK_ADAPTERS.includes(d.adapter)) {
      err.textContent = `Adapter "${d.adapter}" isn't a recognised parser adapter — pick one from the list (new adapters need an FT parser change).`;
      return;
    }

    const md = serializeStockThesisMD(d);
    const fname = `${d.ticker}_${d.version}_locked.md`;
    const file = new File([md], fname, { type: 'text/markdown' });
    const form = new FormData();
    form.append('thesis', file);

    const submitBtn = $('#st-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Uploading…';
    try {
      const resp = await fetch('/api/theses/upload', { method: 'POST', credentials: 'same-origin', body: form });
      const txt = await resp.text();
      if (!resp.ok) {
        let msg = txt; try { msg = JSON.parse(txt).error || txt; } catch {}
        err.textContent = `Upload failed: ${msg}`;
        submitBtn.disabled = false;
        submitBtn.textContent = 'Generate + upload';
        return;
      }
      const result = JSON.parse(txt);
      closeImportModal();
      const scorePart = result.score != null ? ` ${result.score}/${result.maxScore}` : '';
      if (result.syncError) {
        setDropStatus('error', `Pushed ${result.ticker} v${result.version} to GitHub (commit ${result.commitSha.slice(0, 7)}) but the index sync FAILED: ${result.syncError}. The file is safe on GitHub; FT retries on its next sync.`);
      } else
      setDropStatus('ok', `✓ Pushed ${result.ticker} v${result.version} (${result.adapter}${scorePart}) — commit ${result.commitSha.slice(0, 7)}. View on GitHub: ${result.githubUrl}`);
      setTimeout(() => renderTheses(), 600);
    } catch (e) {
      err.textContent = e.message;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Generate + upload';
    }
  });
}

async function handleThesisDrop(files) {
  if (!files || files.length === 0) return;
  // Scoring log: match by substring so browser-added " (N)" suffixes
  // (e.g. "_scoring_log (3).md") still classify correctly.
  const scoringLog = files.find(f => /scoring_log/i.test(f.name));
  let thesis = files.find(f => /_v\d+_locked\.md$/i.test(f.name));
  if (!thesis) thesis = files.find(f => f !== scoringLog && f.name.toLowerCase().endsWith('.md'));

  // Scoring-log-only path: refresh the log on GitHub without touching any thesis.
  if (!thesis && scoringLog) {
    setDropStatus('info', `Refreshing scoring log (${scoringLog.name})…`);
    const form = new FormData();
    form.append('scoring_log', scoringLog);
    try {
      const resp = await fetch('/api/theses/scoring-log', { method: 'POST', credentials: 'same-origin', body: form });
      const txt = await resp.text();
      if (!resp.ok) {
        let msg = txt; try { msg = JSON.parse(txt).error || txt; } catch {}
        setDropStatus('error', `Upload failed: ${msg}`);
        return;
      }
      const result = JSON.parse(txt);
      setDropStatus('ok', `✓ Scoring log updated — commit ${result.commitSha.slice(0, 7)}.`);
      setTimeout(() => renderTheses(), 600);
    } catch (err) {
      setDropStatus('error', err.message);
    }
    return;
  }

  if (!thesis) {
    setDropStatus('error', 'Could not identify a thesis file. Expected <TICKER>_v<N>_locked.md.');
    return;
  }

  setDropStatus('info', `Uploading ${thesis.name}${scoringLog ? ' + ' + scoringLog.name : ''}…`);

  const form = new FormData();
  form.append('thesis', thesis);
  if (scoringLog) form.append('scoring_log', scoringLog);

  try {
    const resp = await fetch('/api/theses/upload', { method: 'POST', credentials: 'same-origin', body: form });
    if (!resp.ok) {
      const txt = await resp.text();
      let msg = txt;
      try { msg = JSON.parse(txt).error || txt; } catch {}
      setDropStatus('error', `Upload failed: ${msg}`);
      return;
    }
    const result = await resp.json();
    const scorePart = result.score != null ? ` ${result.score}/${result.maxScore}` : '';
    if (result.syncError) {
      setDropStatus('error', `Pushed ${result.ticker} v${result.version} to GitHub (commit ${result.commitSha.slice(0, 7)}) but the index sync FAILED: ${result.syncError}. The file is safe on GitHub; FT retries on its next sync.`);
    } else
    setDropStatus('ok',
      `✓ Pushed ${result.ticker} v${result.version} (${result.adapter}${scorePart}) — commit ${result.commitSha.slice(0, 7)}. View on GitHub: ${result.githubUrl}`);
    setTimeout(() => renderTheses(), 600);
  } catch (err) {
    setDropStatus('error', err.message);
  }
}

async function loadThesisIntoViewer(id) {
  const viewer = $('#thesis-viewer');
  if (!viewer) return;
  viewer.innerHTML = `<div class="dim">Loading…</div>`;
  try {
    const t = await api('/api/theses/' + id);
    const head = `
      <div class="thesis-viewer-head">
        <div>
          <strong>${escapeHTML(t.ticker)}</strong>
          <span class="dim"> — ${escapeHTML(t.companyName || '')}</span>
          <span class="dim"> · ${escapeHTML(ADAPTER_LABEL[t.adapter] || t.adapter)}</span>
          ${t.subType ? `<span class="dim"> · ${escapeHTML(t.subType)}</span>` : ''}
          <span style="margin-left:0.6rem">${scoreCellTheses(t.score, t.maxScore)}</span>
          <span class="dim" style="margin-left:0.6rem">v${t.version} · locked ${escapeHTML(t.lockedDate || '—')}</span>
        </div>
        <a class="btn-ghost" href="${escapeHTML(t.githubUrl)}" target="_blank" rel="noopener">Open on GitHub ↗</a>
      </div>
      <div class="thesis-md md-body">${t.renderedHtml}</div>
    `;
    viewer.innerHTML = head;
  } catch (err) {
    viewer.innerHTML = `<div class="loss">Could not load thesis: ${escapeHTML(err.message)}</div>`;
  }
}

async function loadScorecardRightPane(code) {
  const right = $('#sc-right');
  if (!right) return;
  right.innerHTML = '<div class="empty">loading…</div>';
  let data;
  try {
    data = await api(`/api/scorecards/${encodeURIComponent(code)}`);
  } catch (e) {
    right.innerHTML = `<div class="empty"><div class="loss">load failed: ${escapeHTML(e.message)}</div></div>`;
    return;
  }
  const sc = data.scorecard;
  const html = data.html;

  // Holdings-using-this-adapter section (9g D5).
  let holdingsBlock = '';
  if (sc.appliesToSectors && sc.appliesToSectors.length > 0) {
    try {
      const r = await api('/api/holdings/stocks');
      const sectorMap = await getSectorTagMap();
      const idsByCode = new Map();
      for (const [id, info] of sectorMap.entries()) idsByCode.set(info.code, id);
      const matchedSectorIds = new Set(sc.appliesToSectors.map(c => idsByCode.get(c)).filter(Boolean));
      const matched = (r.holdings || []).filter(h => h.sectorUniverseId != null && matchedSectorIds.has(h.sectorUniverseId));
      if (matched.length > 0) {
        const chips = matched.map(h => `
          <a class="sc-holding-chip" href="#" data-sc-jump-holding-kind="stock" data-sc-jump-holding-id="${h.id}">
            ${escapeHTML(h.ticker || h.name)} <span class="dim">${escapeHTML(h.name)}</span>
          </a>
        `).join('');
        holdingsBlock = `
          <div class="sc-holdings-block">
            <h4>Holdings using this adapter</h4>
            <div class="sc-chip-row">${chips}</div>
          </div>
        `;
      } else {
        holdingsBlock = `
          <div class="sc-holdings-block">
            <h4>Holdings using this adapter</h4>
            <p class="dim">No current holdings mapped to this adapter.</p>
          </div>
        `;
      }
    } catch (_) { /* silent */ }
  }

  const editBtn = sc.isDoctrine
    ? '<span class="sc-doctrine-tag">📖 doctrine — read-only</span>'
    : `<button class="btn-ghost" id="sc-edit-btn">✎ Edit</button>`;
  const versionsBtn = `<button class="btn-ghost" id="sc-versions-btn">View versions</button>`;
  const statusBtns = sc.isDoctrine ? '' : `
    <span class="dim" style="margin:0 0.4rem">·</span>
    <span class="dim" style="font-size:0.78rem">Mark as</span>
    ${['draft','locked','needs-review'].filter(x => x !== sc.status).map(x =>
      `<button class="btn-ghost btn-mini" data-sc-status="${x}">${x}</button>`
    ).join('')}
  `;

  right.innerHTML = `
    <div class="sc-viewer-head">
      <div>
        <h2 class="sc-title">${escapeHTML(sc.displayName)}</h2>
        <div class="dim">${escapeHTML(sc.shortDescription)}</div>
        <div class="dim" style="font-size:0.78rem; margin-top:0.3rem">
          v${escapeHTML(sc.currentVersion)} · status: <strong>${escapeHTML(sc.status)}</strong> · updated ${new Date(sc.updatedAt).toLocaleDateString()}
        </div>
      </div>
      <div class="sc-actions">${editBtn} ${versionsBtn}${statusBtns}</div>
    </div>
    <div class="sc-md-rendered" id="sc-md-rendered">${html}</div>
    ${holdingsBlock}
  `;

  // Wire actions.
  if (!sc.isDoctrine) {
    $('#sc-edit-btn')?.addEventListener('click', () => openScorecardEditor(sc));
    for (const btn of right.querySelectorAll('[data-sc-status]')) {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/scorecards/${encodeURIComponent(sc.code)}/status`, {
            method: 'PUT',
            body: JSON.stringify({ status: btn.dataset.scStatus }),
          });
          renderScorecards();
        } catch (e) { alert('Status update failed: ' + e.message); }
      });
    }
  }
  $('#sc-versions-btn')?.addEventListener('click', () => openScorecardVersions(sc.code));
  // Holding chips — open detail page.
  for (const ch of right.querySelectorAll('[data-sc-jump-holding-kind]')) {
    ch.addEventListener('click', (ev) => {
      ev.preventDefault();
      openHoldingDetail(ch.dataset.scJumpHoldingKind, parseInt(ch.dataset.scJumpHoldingId, 10));
    });
  }
}

// Edit mode: textarea + live preview split view.
function openScorecardEditor(sc) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal sc-editor-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Edit — ${escapeHTML(sc.displayName)}</div>
            <div class="desc">Current v${escapeHTML(sc.currentVersion)}. Save (no bump) or Save as new version.</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body sc-editor-body">
          <div class="sc-editor-split">
            <textarea id="sc-md-text" class="sc-md-textarea" spellcheck="false">${escapeHTML(sc.markdownCurrent)}</textarea>
            <div id="sc-md-preview" class="sc-md-preview"></div>
          </div>
          <div class="error" id="sc-edit-err"></div>
        </div>
        <div class="modal-foot">
          <button class="btn-secondary" id="sc-cancel">Cancel</button>
          <button class="btn-ghost" id="sc-save-version">Save as new version…</button>
          <button class="btn-primary" id="sc-save">Save</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#sc-cancel').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });

  const ta = $('#sc-md-text');
  const pv = $('#sc-md-preview');
  let previewTimer = null;
  const refreshPreview = async () => {
    try {
      const res = await fetch('/api/scorecards/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: ta.value,
      });
      pv.innerHTML = await res.text();
    } catch (_) { /* keep last preview */ }
  };
  refreshPreview();
  ta.addEventListener('input', () => {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(refreshPreview, 300);
  });

  $('#sc-save').addEventListener('click', async () => {
    const err = $('#sc-edit-err'); err.textContent = '';
    try {
      await api(`/api/scorecards/${encodeURIComponent(sc.code)}`, {
        method: 'PUT',
        body: JSON.stringify({ markdown: ta.value }),
      });
      closeImportModal();
      renderScorecards();
    } catch (e) { err.textContent = e.message; }
  });
  $('#sc-save-version').addEventListener('click', async () => {
    const err = $('#sc-edit-err'); err.textContent = '';
    const version = prompt('New version string?', '');
    if (!version) return;
    const note = prompt('Changelog note (one line)?', '') || '';
    try {
      await api(`/api/scorecards/${encodeURIComponent(sc.code)}`, {
        method: 'PUT',
        body: JSON.stringify({
          markdown: ta.value,
          asNewVersion: { version, changelogNote: note },
        }),
      });
      closeImportModal();
      renderScorecards();
    } catch (e) { err.textContent = e.message; }
  });
}

async function openScorecardVersions(code) {
  closeImportModal();
  const root = document.createElement('div');
  root.id = 'modal-root';
  root.innerHTML = `
    <div class="modal-overlay" id="modal-overlay">
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div>
            <div class="title">Version history — ${escapeHTML(code)}</div>
          </div>
          <button class="modal-close" id="modal-close" aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div id="sc-versions-list">loading…</div>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(root);
  $('#modal-close').addEventListener('click', closeImportModal);
  $('#modal-overlay').addEventListener('click', (ev) => { if (ev.target.id === 'modal-overlay') closeImportModal(); });
  try {
    const r = await api(`/api/scorecards/${encodeURIComponent(code)}/versions`);
    const versions = r.versions || [];
    if (versions.length === 0) {
      $('#sc-versions-list').innerHTML = '<p class="dim">No version history yet.</p>';
      return;
    }
    $('#sc-versions-list').innerHTML = versions.map(v => `
      <div class="sc-version-row">
        <div><strong>v${escapeHTML(v.version)}</strong> <span class="dim">${new Date(v.createdAt).toLocaleString()}</span></div>
        ${v.changelogNote ? `<div class="dim" style="font-size:0.85rem">${escapeHTML(v.changelogNote)}</div>` : ''}
      </div>
    `).join('');
  } catch (e) {
    $('#sc-versions-list').innerHTML = `<p class="loss">load failed: ${escapeHTML(e.message)}</p>`;
  }
}

installCommandPaletteShortcut();

// Spec 12 D8 — Notes-as-hover-bubbles popover. Single floating element
// reused across Stocks / Crypto / Watchlist tables. Delegated listeners so
// per-render wiring isn't needed.
let _noteBubbleEl = null;
function ensureNoteBubble() {
  if (_noteBubbleEl) return _noteBubbleEl;
  _noteBubbleEl = document.createElement('div');
  _noteBubbleEl.className = 'note-bubble-popover';
  _noteBubbleEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(_noteBubbleEl);
  return _noteBubbleEl;
}
function showNoteBubble(el) {
  const text = el.dataset.note;
  if (!text) return;
  const pop = ensureNoteBubble();
  pop.textContent = text;
  const r = el.getBoundingClientRect();
  pop.style.display = 'block';
  // Position above the bubble, fall back to below if no room.
  const popH = pop.offsetHeight;
  const top = r.top - popH - 8 > 0 ? (r.top - popH - 8) : (r.bottom + 8);
  let left = r.left;
  // Keep it inside the viewport horizontally.
  const popW = pop.offsetWidth;
  if (left + popW > window.innerWidth - 12) left = window.innerWidth - popW - 12;
  if (left < 8) left = 8;
  pop.style.top = `${top + window.scrollY}px`;
  pop.style.left = `${left + window.scrollX}px`;
  pop.setAttribute('aria-hidden', 'false');
}
function hideNoteBubble() {
  if (!_noteBubbleEl) return;
  _noteBubbleEl.style.display = 'none';
  _noteBubbleEl.setAttribute('aria-hidden', 'true');
}
document.addEventListener('mouseover', (ev) => {
  const t = ev.target.closest('.note-bubble');
  if (t) showNoteBubble(t);
});
document.addEventListener('mouseout', (ev) => {
  const t = ev.target.closest('.note-bubble');
  if (t) hideNoteBubble();
});
document.addEventListener('focusin', (ev) => {
  const t = ev.target.closest('.note-bubble');
  if (t) showNoteBubble(t);
});
document.addEventListener('focusout', (ev) => {
  const t = ev.target.closest('.note-bubble');
  if (t) hideNoteBubble();
});

// ---------- Spec 9l: Crypto Theses tab — Repository view (D24) ---------
//
// Phase 1 ships the two-pane Adapter Repository (parallel to Spec 9g
// Scorecards). 8 adapters seed as drafts via SeedIfEmpty on first run;
// real adapter MDs replace placeholders via the Edit button when authored.
//
// Future phases (post-BTC adapter MD arrival from Claude.ai):
//   - D25 Scoring Engine modal
//   - D26 Cross-thesis table
//   - D27 Per-thesis detail page
//   - D29 Allocation Panel
//   - D30 9e sell-window verdict badge

let _cryptoAdapterListCache = null;

// ===== SC-36 W5 — AI Nexus tab ============================================
// Visser replication layer: three sub-views (Technical / Exhaustion /
// Fundamentals) via the D25 view-swap, a shared header strip (benchmarks +
// theme rollups), filter pills, and held/watchlist badges. Excluded in Demo
// Mode (Visser-derived universe + methodology must not appear in shareable
// surfaces).

const NEXUS_STRAPLINE = {
  technical: 'What to own this week',
  exhaustion: "What's stretched",
  fundamentals: "What's cheap",
  entry: "What's buyable and not stretched",
};

function nexusMembership(ticker) {
  const t = (ticker || '').toUpperCase();
  const d = state.nexusData;
  if (!d) return 'nexus';
  if (d.owned.has(t)) return 'holdings';
  if (d.watch.has(t)) return 'watchlist';
  return 'nexus';
}
function nexusBadge(m) {
  if (m === 'holdings') return '<span class="nx-badge held" title="In your holdings">📌</span>';
  if (m === 'watchlist') return '<span class="nx-badge watch" title="On your watchlist">👁</span>';
  return '';
}
function nexusFilterMatch(m, f) {
  if (f === 'all') return true;
  if (f === 'nexus') return true; // every row shown here is a nexus member
  if (f === 'holdings') return m === 'holdings';
  if (f === 'watchlist') return m === 'watchlist';
  return true;
}
const nxNum = (v, d = 1) => (v == null || v === '' ? '—' : Number(v).toFixed(d));
const nxPct = (v) => (v == null ? '—' : (v >= 0 ? '+' : '') + Number(v).toFixed(1) + '%');
const NX_SETUP_TIP = {
  'Strong Uptrend / Buyable': 'Strongest bucket (score ≥80): price trending firmly higher with broad confirmation.',
  'Strong but Extended': 'Strong uptrend but RSI >72 — stretched short-term, prone to pullback. Excluded from Entry Candidates.',
  'Constructive': 'Intact, orderly uptrend (65–79) without the extremes — steady rather than spectacular.',
  'Pullback Opportunity': 'Uptrend intact above the 200-day, but recently dipped with RSI <45 — the classic reset entry shape.',
  'Neutral / Watch': 'Mid-range (50–64), no clear edge either way. Watch, don’t chase.',
  'Early Trend Improvement': 'Weak overall (35–49) but the slope is turning up — possible early recovery, not yet proven.',
  'Weakening': 'Trend deteriorating (35–49), momentum fading.',
  'Breakdown Risk': 'Weakest bucket: trend broken or breaking — highest risk of further downside.',
};

function nxSetupClass(label) {
  if (!label) return '';
  if (label.includes('Buyable')) return 'nx-buy';
  if (label.includes('Extended')) return 'nx-ext';
  if (label.includes('Constructive')) return 'nx-con';
  if (label.includes('Pullback')) return 'nx-pull';
  if (label.includes('Breakdown')) return 'nx-down';
  if (label.includes('Weakening')) return 'nx-weak';
  return 'nx-neu';
}
function nxBandClass(b) {
  return b === 'Extreme' ? 'nx-extreme' : b === 'Elevated' ? 'nx-elevated' : b === 'Moderate' ? 'nx-moderate' : 'nx-low';
}

function nexusThemeCards(techRows, exhRows) {
  const byTheme = {};
  const add = (theme) => { if (!byTheme[theme]) byTheme[theme] = { theme, t: [], e: [], elevated: 0, top: null }; return byTheme[theme]; };
  for (const r of techRows) { if (r.theme && r.trendScore != null) add(r.theme).t.push(r.trendScore); }
  for (const r of exhRows) {
    if (!r.theme || r.exhScore == null) continue;
    const g = add(r.theme); g.e.push(r.exhScore);
    if (r.exhScore >= 60) g.elevated++;
    if (!g.top || r.exhScore > g.top.s) g.top = { ticker: r.ticker, s: r.exhScore };
  }
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const cards = Object.values(byTheme).sort((a, b) => (avg(b.t) || 0) - (avg(a.t) || 0));
  return cards.map((c) => `
    <div class="nx-theme-card${state.nexusThemeFilter === c.theme ? ' selected' : ''}" data-nxtheme="${escapeHTML(c.theme)}" title="Click to filter the table to ${escapeHTML(c.theme)}">
      <div class="nx-theme-name">${escapeHTML(c.theme)}</div>
      <div class="nx-theme-row"><span>Trend</span><b>${nxNum(avg(c.t), 0)}</b></div>
      <div class="nx-theme-row"><span>Exhaustion</span><b>${nxNum(avg(c.e), 0)}</b></div>
      <div class="nx-theme-row"><span>Elevated+</span><b>${c.elevated}</b></div>
      <div class="nx-theme-top">top: ${c.top ? escapeHTML(c.top.ticker) + ' ' + nxNum(c.top.s, 0) : '—'}</div>
    </div>`).join('');
}

function nexusBenchStrip(benches) {
  if (!benches || !benches.length) return '';
  return '<div class="nx-bench">' + benches.map((b) =>
    `<span class="nx-bench-item"><b>${escapeHTML(b.ticker)}</b> $${nxNum(b.price, 2)} <span class="${(b.ret1w||0) >= 0 ? 'gain' : 'loss'}">${nxPct(b.ret1w)} 1w</span></span>`
  ).join('') + '</div>';
}

function nexusSortRows(rows, view) {
  const s = state.nexusSort[view];
  if (s.k === '__server') return rows.slice(); // SC-39: keep server within-theme ranking
  const dir = s.dir;
  return rows.slice().sort((a, b) => {
    const av = a[s.k], bv = b[s.k];
    if (av == null && bv == null) return 0;
    if (av == null) return 1;   // nulls last
    if (bv == null) return -1;
    if (typeof av === 'string') return av.localeCompare(bv) * dir;
    return (av - bv) * dir;
  });
}

// SC-36.1 — plain-language column tooltips (implemented verbatim from the
// Claude.ai copy doc 2026-06-11). Shared tooltips cover grouped columns.
const NX_TIP = {
  trend: '0–100 health check of the trend. Ten yes/no tests (above key moving averages, rising averages, positive returns, healthy RSI, beating the S&P, volume support). Higher = stronger, more established uptrend.',
  setup: 'What the score means in practice — from "Strong Uptrend / Buyable" down to "Breakdown Risk". "Strong but Extended" = great trend, but stretched right now; don\'t chase.',
  vs: 'How far price sits above (+) or below (−) its 20-day, 50-day, and 200-day average price. Above all three = trend intact.',
  slope: 'Whether the average itself is rising or falling. A rising 200-day is a long-term uptrend; price above a falling average is less trustworthy.',
  ret: 'Price change over the last week, month, and three months.',
  rsi: 'Momentum gauge 0–100. 50–70 = healthy. Above ~72 = overheated; below ~45 = washed out.',
  rsSpy: "Last month's return minus the S&P 500's. Positive = beating the market.",
  rsRank: "Where this name's market-beating strength ranks inside the 100-stock universe (1 = strongest).",
  volT: "Today's trading volume vs its 20-day average. Above 1.0 = more interest than usual.",
  atrT: 'Typical daily price swing as a % of price — how jumpy the stock is.',
  dist52: 'Distance below the highest price of the past year. Near 0% = at the highs.',
  exh: '1–100 composite of eleven "how stretched is this move?" signals. ≥75 Extreme, 60–74 Elevated, 40–59 Moderate, <40 Low. High = the rally looks tired; not a sell signal by itself, but a poor place to chase.',
  band: 'The score in words: Extreme / Elevated / Moderate / Low.',
  rsiE: 'Momentum over 14 days (the standard gauge) and 5 days (the short-fuse version). Both hot at once = a sprint that usually needs a breather.',
  wr: 'Williams %R: where price closed inside its recent range. Pinned near 0 = closing at the very top of the range day after day.',
  pos: 'Where price sits in its 20-day high–low range. 100% = at the top of the range.',
  ext: 'How many "typical daily swings" price is above its 20- and 50-day averages. The further above, the more rubber-band-stretched the move.',
  retVol: "Last month's gain measured against the stock's normal choppiness. Above ~2× = an unusually fast move for this name.",
  imp: "The last five days' move in units of typical daily swing — did it just go vertical?",
  volE: 'Volume vs its 20-day average on an up day. Spikes can mark buying climaxes.',
  atrExp: 'Whether daily swings themselves are widening vs the last 60 days — late-stage moves often get wilder.',
  td: 'Streak counters (Tom DeMark-style): how many days in a row price keeps beating its recent self. 9 (setup) or 13 (countdown) = the streak is fully mature and often pauses or reverses. Score blends both to 0–100.',
  dataWt: 'How much of the model had data available. Below 100% = some inputs missing; treat the score with more caution.',
  mktcap: 'Total value of the company at today\'s price.',
  fwdpe: "Today's price ÷ next year's expected earnings per share. Lower = paying less per euro of expected profit.",
  growth: 'How much earnings per share are expected to grow next fiscal year vs this one.',
  peg: 'Forward P/E ÷ expected growth. The "growth-adjusted" price tag: under ~1 historically = cheap for the growth on offer. Ranked within each theme — compare against peers, not across themes.',
  unstable: 'This PEG is built on tiny or swinging earnings, so the ratio is mathematically fragile — read it as indicative only.',
  status: 'Estimate missing or negative earnings base; ratio not meaningful. Row kept for completeness.',
  thesis: 'FT locked thesis score (8-Q /16 or asset-hedge /8). Blank = not yet scored.',
};
const NX_STRAP_TIP = {
  technical: "Visser-style weekly trend dashboard, computed nightly from FT's own price data.",
  exhaustion: 'Measures how stretched recent gains are — high scores flag rallies that usually need to cool off.',
  fundamentals: "Valuation screen: what you pay today for next year's expected earnings, ranked within theme.",
  entry: "Intact-uptrend, not-stretched names ranked by valuation within theme. A screen for the three-gate process (thesis \u2192 regime \u2192 Percoco) \u2014 never a buy signal.",
};
const nxCls = (v) => (v == null ? '' : (v >= 0 ? 'gain' : 'loss'));

function nexusEntryTable(rows, entry, demo) {
  const banner = `<div class="nx-entry-banner">Candidates only. Entry still requires: locked thesis → regime → Percoco levels. This view never says buy.</div>`;
  if (!rows.length) {
    const tally = (entry && entry.tally) || [];
    const dip = entry && entry.dip;
    const cell = (b) => b ? '<span class="gain">✓</span>' : '<span class="loss">✗</span>';
    const score = (t) => (t.g1 ? 1 : 0) + (t.g2 ? 1 : 0) + (dip && t.g3 ? 1 : 0);
    const trows = tally.slice().sort((a, b) => score(b) - score(a) || a.ticker.localeCompare(b.ticker))
      .map((t) => `<tr><td class="nx-tk">${escapeHTML(t.ticker)}</td><td class="num">${cell(t.g1)}</td><td class="num">${cell(t.g2)}</td>${dip ? `<td class="num">${cell(t.g3)}</td>` : ''}</tr>`).join('');
    return banner + `<div class="nx-empty-note">No names clear ${dip ? 'all gates' : 'both gates'} today — that's information, not an error.</div>` +
      `<table class="nx-table nx-tally"><thead><tr><th>Ticker</th><th>Trend intact</th><th>Not stretched</th>${dip ? '<th>Dip</th>' : ''}</tr></thead><tbody>${trows}</tbody></table>`;
  }
  const cols = [['ticker', 'Ticker', ''], ['theme', 'Theme', ''], ['trendScore', 'Trend', NX_TIP.trend], ['setupLabel', 'Setup', NX_TIP.setup], ['exhScore', 'Exh', NX_TIP.exh], ['band', 'Band', NX_TIP.band], ['themeRank', 'Rank', 'Order among names that cleared both gates, cheapest-by-theme first (1 = best Fwd PEG in-theme). A rank is not a buy.'], ['fwdPeg', 'Fwd PEG', NX_TIP.peg], ['change5d', '5D %', 'Price change over the last 5 trading days. Negative = recent dip.'], ['change20d', '20D %', 'Price change over the last 20 trading days — the medium-term move behind the dip.'], ['priceVsMa50', 'vs MA50', 'How far price sits above (+) or below (−) its 50-day average. Context only — no weight in ranking.']];
  if (!demo) cols.push(['_thesisSort', 'Thesis', NX_TIP.thesis]);
  return banner + nexusTable('entry', cols, rows, (r) => `
    <td class="nx-tk">${escapeHTML(r.ticker)}${nexusBadge(r._m)}${commentaryChip(r.ticker)}</td>
    <td class="nx-theme-cell">${escapeHTML(r.theme || '—')}</td>
    <td class="num"><span class="nx-score">${r.trendScore == null ? '—' : r.trendScore}</span></td>
    <td><span class="nx-setup ${nxSetupClass(r.setupLabel)}" title="${escapeHTML(NX_SETUP_TIP[r.setupLabel] || '')}">${escapeHTML(r.setupLabel || '—')}</span></td>
    <td class="num">${r.exhScore == null ? '—' : nxNum(r.exhScore, 0)}</td>
    <td><span class="nx-band ${nxBandClass(r.band)}">${escapeHTML(r.band || '—')}</span></td>
    <td class="num">${r.themeRank || '—'}</td>
    <td class="num">${nxNum(r.fwdPeg, 2)}</td>
    <td class="num ${nxCls(r.change5d)}">${nxPct(r.change5d)}</td>
    <td class="num ${nxCls(r.change20d)}">${nxPct(r.change20d)}</td>
    <td class="num ${nxCls(r.priceVsMa50)}">${nxPct(r.priceVsMa50)}</td>
    ${demo ? '' : `<td class="nx-thesis">${r._thesisStr || '—'}</td>`}`);
}

function nexusTechTable(rows) {
  const cols = [['ticker', 'Ticker', ''], ['trendScore', 'Score', NX_TIP.trend], ['setupLabel', 'Setup', NX_TIP.setup], ['ret1w', '1W', NX_TIP.ret], ['ret1m', '1M', NX_TIP.ret], ['ret3m', '3M', NX_TIP.ret], ['rsi14', 'RSI', NX_TIP.rsi], ['vs20d', 'vs20D', NX_TIP.vs], ['vs50d', 'vs50D', NX_TIP.vs], ['vs200d', 'vs200D', NX_TIP.vs], ['slope50d', '50D Slp', NX_TIP.slope], ['slope200d', '200D Slp', NX_TIP.slope], ['rsSpy', 'RS·SPY', NX_TIP.rsSpy], ['rsRank', 'RS#', NX_TIP.rsRank], ['volRatio', 'Vol×', NX_TIP.volT], ['atrPct', 'ATR%', NX_TIP.atrT], ['dist52wHi', '52W Hi', NX_TIP.dist52], ['price', 'Price', ''], ['_thesisSort', 'Thesis', NX_TIP.thesis]].filter((c) => !(state.demo && c[0] === '_thesisSort'));
  return nexusTable('technical', cols, rows, (r) => `
    <td class="nx-tk">${escapeHTML(r.ticker)}${nexusBadge(r._m)}${commentaryChip(r.ticker)}</td>
    <td class="num"><span class="nx-score">${nxNum(r.trendScore, 0)}</span></td>
    <td><span class="nx-setup ${nxSetupClass(r.setupLabel)}" title="${escapeHTML(NX_SETUP_TIP[r.setupLabel] || '')}">${escapeHTML(r.setupLabel || '—')}</span></td>
    <td class="num ${nxCls(r.ret1w)}">${nxPct(r.ret1w)}</td>
    <td class="num ${nxCls(r.ret1m)}">${nxPct(r.ret1m)}</td>
    <td class="num ${nxCls(r.ret3m)}">${nxPct(r.ret3m)}</td>
    <td class="num">${nxNum(r.rsi14, 0)}</td>
    <td class="num">${nxPct(r.vs20d)}</td>
    <td class="num">${nxPct(r.vs50d)}</td>
    <td class="num">${nxPct(r.vs200d)}</td>
    <td class="num ${nxCls(r.slope50d)}">${nxPct(r.slope50d)}</td>
    <td class="num ${nxCls(r.slope200d)}">${nxPct(r.slope200d)}</td>
    <td class="num ${nxCls(r.rsSpy)}">${nxPct(r.rsSpy)}</td>
    <td class="num">${r.rsRank == null ? '—' : '#' + r.rsRank}</td>
    <td class="num">${nxNum(r.volRatio, 2)}</td>
    <td class="num">${nxNum(r.atrPct, 1)}</td>
    <td class="num">${nxPct(r.dist52wHi)}</td>
    <td class="num">${nxNum(r.price, 2)}</td>
    ${state.demo ? '' : `<td class="nx-thesis">${r._thesisStr || '—'}</td>`}`);
}

function nexusExhTable(rows) {
  const cols = [['ticker', 'Ticker', ''], ['exhScore', 'Exh', NX_TIP.exh], ['band', 'Band', NX_TIP.band], ['rsi14', 'RSI14', NX_TIP.rsiE], ['rsi5', 'RSI5', NX_TIP.rsiE], ['williamsR', 'W%R', NX_TIP.wr], ['pos20d', '20D Pos', NX_TIP.pos], ['ext20dAtr', '20D Ext', NX_TIP.ext], ['ext50dAtr', '50D Ext', NX_TIP.ext], ['retVol1m', 'Ret/Vol', NX_TIP.retVol], ['imp5dAtr', '5D Imp', NX_TIP.imp], ['volRatio', 'Vol×', NX_TIP.volE], ['atrExpansion', 'ATR Exp', NX_TIP.atrExp], ['tdSetup', 'TD-S', NX_TIP.td], ['tdCountdown', 'TD-C', NX_TIP.td], ['tdScore', 'TD', NX_TIP.td], ['dataWtPct', 'Wt%', NX_TIP.dataWt], ['_thesisSort', 'Thesis', NX_TIP.thesis]].filter((c) => !(state.demo && c[0] === '_thesisSort'));
  return nexusTable('exhaustion', cols, rows, (r) => `
    <td class="nx-tk">${escapeHTML(r.ticker)}${nexusBadge(r._m)}${commentaryChip(r.ticker)}</td>
    <td class="num"><span class="nx-score">${nxNum(r.exhScore, 0)}</span></td>
    <td><span class="nx-band ${nxBandClass(r.band)}">${escapeHTML(r.band || '—')}</span></td>
    <td class="num">${nxNum(r.rsi14, 0)}</td>
    <td class="num">${nxNum(r.rsi5, 0)}</td>
    <td class="num">${nxNum(r.williamsR, 0)}</td>
    <td class="num">${nxNum(r.pos20d, 0)}</td>
    <td class="num">${nxNum(r.ext20dAtr, 1)}</td>
    <td class="num">${nxNum(r.ext50dAtr, 1)}</td>
    <td class="num">${nxNum(r.retVol1m, 2)}</td>
    <td class="num">${nxNum(r.imp5dAtr, 1)}</td>
    <td class="num">${nxNum(r.volRatio, 2)}</td>
    <td class="num">${nxNum(r.atrExpansion, 2)}</td>
    <td class="num">${r.tdSetup == null ? '—' : r.tdSetup}</td>
    <td class="num">${r.tdCountdown == null ? '—' : r.tdCountdown}</td>
    <td class="num">${nxNum(r.tdScore, 0)}</td>
    <td class="num">${r.dataWtPct != null && r.dataWtPct < 100 ? '<span class="nx-lowwt">' + nxNum(r.dataWtPct, 0) + '</span>' : nxNum(r.dataWtPct, 0)}</td>
    ${state.demo ? '' : `<td class="nx-thesis">${r._thesisStr || '—'}</td>`}`);
}

function nexusFundTable(rows) {
  const cols = [['theme', 'Theme', ''], ['ticker', 'Ticker', ''], ['marketCap', 'Mkt Cap', NX_TIP.mktcap], ['fwdPe', 'Fwd P/E', NX_TIP.fwdpe], ['nextFyEpsGrowth', 'NTM Growth', NX_TIP.growth], ['fwdPeg', 'Fwd PEG', NX_TIP.peg], ['dataStatus', 'Status', NX_TIP.status], ['_thesisSort', 'Thesis', NX_TIP.thesis]].filter((c) => !(state.demo && c[0] === '_thesisSort'));
  return nexusTable('fundamentals', cols, rows, (r) => {
    const unstable = r.dataStatus === 'UNSTABLE_BASE';
    const pegCell = r.fwdPeg == null ? '—' : nxNum(r.fwdPeg, 2) + (unstable ? ` <span class="nx-warn" title="${escapeHTML(NX_TIP.unstable)}">⚠</span>` : '');
    return `
    <td class="nx-theme-cell">${escapeHTML(r.theme || '—')}</td>
    <td class="nx-tk">${escapeHTML(r.ticker)}${nexusBadge(r._m)}${commentaryChip(r.ticker)}</td>
    <td class="num">${r.marketCap == null ? '—' : '$' + fmtCompact(r.marketCap)}</td>
    <td class="num">${nxNum(r.fwdPe, 1)}</td>
    <td class="num">${r.nextFyEpsGrowth == null ? '—' : (r.nextFyEpsGrowth * 100).toFixed(0) + '%'}</td>
    <td class="num">${pegCell}</td>
    <td><span class="nx-status nx-st-${(r.dataStatus || 'ok').toLowerCase()}">${escapeHTML(r.dataStatus || 'OK')}</span></td>
    ${state.demo ? '' : `<td class="nx-thesis">${r._thesisStr || '—'}</td>`}`;
  });
}

function nexusTable(view, cols, rows, rowFn) {
  const s = state.nexusSort[view];
  const head = cols.map(([k, label, tip]) =>
    `<th data-nxsort="${k}"${tip ? ` title="${escapeHTML(tip)}"` : ''} class="nx-th ${s.k === k ? 'sorted' : ''}">${label}${s.k === k ? (s.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`).join('');
  const body = rows.length
    ? rows.map((r) => `<tr>${rowFn(r)}</tr>`).join('')
    : `<tr><td colspan="${cols.length}" class="empty">no rows</td></tr>`;
  return `<table class="nx-table" data-nxview="${view}"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function fmtCompact(n) {
  const a = Math.abs(n);
  if (a >= 1e12) return (n / 1e12).toFixed(1) + 'T';
  if (a >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(0) + 'M';
  return String(Math.round(n));
}

async function renderNexus() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading…</div>';

  // SC-36.3 — demo renders the Nexus tab UNIVERSE-ONLY: portfolio-linked signals
  // (held/watchlist membership, thesis scores) are neither fetched nor joined, so
  // no research footprint reaches the browser (D22.7). Pills + Thesis col dropped below.
  const demo = !!state.demo;
  if (demo && (state.nexusFilter === 'holdings' || state.nexusFilter === 'watchlist')) state.nexusFilter = 'all';

  // Membership + locked-thesis-score join (client-side, like the badges).
  if (!state.nexusData || state.nexusData.demo !== demo) {
    if (demo) {
      const uni = await api('/api/nexus/universe');
      state.nexusData = { universe: uni.universe || [], owned: new Set(), watch: new Set(), thesis: {}, demo: true };
    } else {
    const [uni, stocks, watch, theses] = await Promise.all([
      api('/api/nexus/universe'),
      api('/api/holdings/stocks').catch(() => ({ holdings: [] })),
      api('/api/watchlist').catch(() => ({ watchlist: [] })),
      api('/api/theses').catch(() => ({ theses: [] })),
    ]);
    const owned = new Set((stocks.holdings || []).map((h) => (h.ticker || '').toUpperCase()).filter(Boolean));
    const watchset = new Set(((watch.watchlist || watch.rows || [])).map((w) => (w.ticker || '').toUpperCase()).filter(Boolean));
    // SC-36.2 — highest locked version per ticker; display the score string verbatim.
    const thesis = {};
    for (const t of (theses.theses || [])) {
      if (t.score == null) continue;
      const tk = (t.ticker || '').toUpperCase();
      if (!tk) continue;
      const ex = thesis[tk];
      if (!ex || (t.version || 0) > ex.version) {
        thesis[tk] = { version: t.version || 0, str: `${t.score}/${t.maxScore}`, sort: t.score / (t.maxScore || 1) };
      }
    }
    state.nexusData = { universe: uni.universe || [], owned, watch: watchset, thesis, demo: false };
    }
  }

  await loadCommentaryChips('universe'); // FT-149

  const view = state.nexusView;
  // Header always needs technical (for benchmarks + trend theme avg) + exhaustion.
  const exhPath = '/api/nexus/exhaustion' + (state.nexusAsOf ? `?as_of=${state.nexusAsOf}` : '');
  const [tech, exh, fund] = await Promise.all([
    api('/api/nexus/technical'),
    api(exhPath),
    view === 'fundamentals' ? api('/api/nexus/fundamentals') : Promise.resolve(null),
  ]);
  const tag = (r) => {
    const th = state.nexusData.thesis[(r.ticker || '').toUpperCase()];
    return { ...r, _m: nexusMembership(r.ticker), _thesisStr: th ? th.str : null, _thesisSort: th ? th.sort : null };
  };
  const techRows = (tech.rows || []).map(tag);
  const exhRows = (exh.rows || []).map(tag);
  const fundRows = fund ? (fund.rows || []).map(tag) : [];

  // SC-39 — Entry Candidates: a server-ranked screen over the 3 engines.
  let entry = null;
  if (view === 'entry') {
    const eq = `?dip=${state.nexusDip ? 1 : 0}` + (state.nexusAsOf ? `&as_of=${encodeURIComponent(state.nexusAsOf)}` : '');
    entry = await api('/api/nexus/entry-candidates' + eq);
  }

  // Active view rows + filter + sort.
  let active, table;
  if (view === 'entry') {
    let cands = (entry.candidates || []).map(tag);
    cands = cands.filter((r) => nexusFilterMatch(r._m, state.nexusFilter) && (!state.nexusThemeFilter || r.theme === state.nexusThemeFilter));
    cands = nexusSortRows(cands, 'entry');
    active = cands;
    table = nexusEntryTable(cands, entry, demo);
  } else {
    active = view === 'technical' ? techRows : view === 'exhaustion' ? exhRows : fundRows;
    active = active.filter((r) => nexusFilterMatch(r._m, state.nexusFilter) && (!state.nexusThemeFilter || r.theme === state.nexusThemeFilter));
    active = nexusSortRows(active, view);
    table = view === 'technical' ? nexusTechTable(active) : view === 'exhaustion' ? nexusExhTable(active) : nexusFundTable(active);
  }

  const asOfLabel = view === 'fundamentals' ? (fund && fund.asOf) : (view === 'exhaustion' ? exh.asOf : tech.asOf);
  const pill = (k, label) => `<button class="nx-pill ${state.nexusFilter === k ? 'active' : ''}" data-nxfilter="${k}">${label}</button>`;
  const vtab = (k, label) => `<button class="nx-vtab ${state.nexusView === k ? 'active' : ''}" data-nxview="${k}">${label}</button>`;

  // Exhaustion as_of date picker (distinct ingested dates available client-side is awkward; use a date input bound to the exhaustion as_of).
  let datePicker = '';
  if (view === 'exhaustion' && exh.dates && exh.dates.length) {
    const cur = state.nexusAsOf || exh.asOf || '';
    datePicker = `<label class="nx-datepick">as of <select id="nx-asof">` +
      exh.dates.slice().reverse().map((d) => `<option value="${escapeHTML(d)}"${d === cur ? ' selected' : ''}>${escapeHTML(d)}</option>`).join('') +
      `</select></label>`;
  }

  content.innerHTML = `
    <div class="nx-wrap">
      <div class="nx-head">
        <h2>AI Nexus <span class="nx-sub">— Visser replication (personal use)</span>${demo ? ' <span class="nx-demo-mark" title="Holdings, watchlist, and thesis data are hidden in demo mode.">Demo — universe view only.</span>' : ''}</h2>
        ${nexusBenchStrip(tech.benchmarks)}
      </div>
      <div class="nx-themes">${nexusThemeCards(techRows, exhRows)}</div>
      <div class="nx-controls">
        <div class="nx-vtabs">${vtab('technical', 'Technical')}${vtab('exhaustion', 'Exhaustion')}${vtab('fundamentals', 'Fundamentals')}${vtab('entry', 'Entry Candidates')}</div>
        <div class="nx-strap" title="${escapeHTML(NX_STRAP_TIP[view])}">${escapeHTML(NEXUS_STRAPLINE[view])}${asOfLabel ? ` · ${escapeHTML(asOfLabel)}` : ''}</div>
      </div>
      <div class="nx-filters">
        ${pill('all', 'All')}${pill('nexus', 'Nexus')}${demo ? '' : `${pill('holdings', '📌 Holdings')}${pill('watchlist', '👁 Watchlist')}`}
        ${view === 'entry' ? `<button class="nx-pill nx-dip ${state.nexusDip ? 'active' : ''}" data-nxdip="1" title="Extra filter: intact uptrend that pulled back this week with RSI reset (35–50). Off by default.">Dip</button>` : ''}
        ${state.nexusThemeFilter ? `<button class="nx-themeclear" data-nxthemeclear="1" title="Clear theme filter">${escapeHTML(state.nexusThemeFilter)} ×</button>` : ''}
        ${datePicker}
        <span class="nx-count">${active.length}${view === 'entry' ? ' candidates' : ' names'}</span>
      </div>
      <div class="nx-tablewrap">${table}</div>
    </div>`;

  // Wire interactions.
  for (const el of content.querySelectorAll('[data-nxview]')) {
    if (el.tagName === 'BUTTON') el.addEventListener('click', () => { state.nexusView = el.dataset.nxview; renderNexus(); });
  }
  for (const el of content.querySelectorAll('[data-nxfilter]')) {
    el.addEventListener('click', () => { state.nexusFilter = el.dataset.nxfilter; renderNexus(); });
  }
  // SC-36.2 — theme-card click filter (toggle; clears on re-click of the active card).
  for (const card of content.querySelectorAll('[data-nxtheme]')) {
    card.addEventListener('click', () => {
      const th = card.dataset.nxtheme;
      state.nexusThemeFilter = (state.nexusThemeFilter === th) ? '' : th;
      renderNexus();
    });
  }
  const themeClear = content.querySelector('[data-nxthemeclear]');
  if (themeClear) themeClear.addEventListener('click', () => { state.nexusThemeFilter = ''; renderNexus(); });
  const dipBtn = content.querySelector('[data-nxdip]');
  if (dipBtn) dipBtn.addEventListener('click', () => { state.nexusDip = !state.nexusDip; renderNexus(); });
  for (const th of content.querySelectorAll('th[data-nxsort]')) {
    th.addEventListener('click', () => {
      const k = th.dataset.nxsort, s = state.nexusSort[view];
      if (s.k === k) s.dir = -s.dir; else { s.k = k; s.dir = (k === 'ticker' || k === 'theme' || k === 'fwdPeg' || k === 'fwdPe' || k === 'themeRank') ? 1 : -1; }
      renderNexus();
    });
  }
  const dp = content.querySelector('#nx-asof');
  if (dp) dp.addEventListener('change', () => { state.nexusAsOf = dp.value; renderNexus(); });
}

// Summary-tab card: held tickers at Elevated+ exhaustion (≥60). Hidden (not
// rendered) when none qualify. Best-effort; never blocks the summary.
async function injectNexusSummaryCard() {
  try {
    const exh = await api('/api/nexus/exhaustion');
    let owned = state.nexusData && state.nexusData.owned;
    if (!owned) {
      const stocks = await api('/api/holdings/stocks').catch(() => ({ holdings: [] }));
      owned = new Set((stocks.holdings || []).map((h) => (h.ticker || '').toUpperCase()).filter(Boolean));
    }
    const hot = (exh.rows || [])
      .filter((r) => owned.has((r.ticker || '').toUpperCase()) && r.exhScore != null && r.exhScore >= 60)
      .sort((a, b) => b.exhScore - a.exhScore);
    if (!hot.length) return;
    const items = hot.map((r) => `<span class="nx-sum-item ${nxBandClass(r.band)}">${escapeHTML(r.ticker)} <b>${nxNum(r.exhScore, 0)}</b> ${escapeHTML(r.band || '')}</span>`).join('');
    const card = `<div class="nx-sum-card"><div class="nx-sum-title">⚠ Nexus exhaustion — holdings stretched (≥60)</div><div class="nx-sum-items">${items}</div></div>`;
    const content = $('#content');
    if (!content || state.tab !== 'summary') return;
    content.insertAdjacentHTML('afterbegin', card);
    const el = content.querySelector('.nx-sum-card');
    if (el) el.addEventListener('click', () => switchTab('nexus'));
  } catch (_) { /* best-effort */ }
}

async function renderCryptoTheses() {
  // D25 Phase 2: dispatch on state.cryptoView for create/drafts/edit pages
  if (state.cryptoView === 'drafts') return renderCryptoDraftsList();
  if (state.cryptoView === 'create') return renderCryptoCreatePage();
  if (typeof state.cryptoView === 'string' && state.cryptoView.startsWith('edit:')) {
    const [, sym, ver] = state.cryptoView.split(':');
    return renderCryptoEditDraftPage(sym, ver);
  }
  state.cryptoView = 'list';

  const content = $('#content');
  content.innerHTML = '<div class="empty">loading crypto theses…</div>';

  let adapters = [], theses = [], allocation = null;
  try {
    const [adapterRes, thesesRes, allocRes] = await Promise.all([
      api('/api/crypto/adapters'),
      api('/api/crypto/theses').catch(() => ({ theses: [] })),
      api('/api/crypto/allocation').catch(() => null),
    ]);
    adapters = adapterRes.adapters || [];
    theses = thesesRes.theses || [];
    allocation = allocRes?.current || null;
    _cryptoAdapterListCache = adapters;
  } catch (e) {
    content.innerHTML = `<div class="empty"><div class="loss">crypto theses load failed: ${escapeHTML(e.message)}</div></div>`;
    return;
  }

  // Pre-select adapter for Repository pane.
  let selected = state.selectedCryptoAdapter
    || adapters.find(a => a.status === 'locked')?.slug
    || adapters[0]?.slug
    || null;
  state.selectedCryptoAdapter = selected;

  // Render full layout: Allocation Panel → Cross-thesis table → Repository.
  content.innerHTML = `
    ${renderAllocationPanel(allocation, theses)}
    <div class="d25-list-actions">
      <button class="btn-ghost" id="d25-open-drafts">📝 Draft theses…</button>
      <button class="btn-primary" id="d25-open-create">+ Create new thesis</button>
    </div>
    <div class="d25-ingest-zone" id="d25-ingest-zone" tabindex="0" role="button" aria-label="Drop a locked-thesis markdown file to pre-fill the D25 form">
      <input type="file" id="d25-ingest-input" accept=".md,text/markdown" hidden>
      <span class="d25-ingest-zone-text">📥 Drop a <strong>crypto locked-thesis .md</strong> here (or click) to parse &amp; pre-fill the D25 form</span>
    </div>
    ${renderCrossThesisTable(theses)}
    ${renderAdapterRepository(adapters, selected)}
  `;

  // Wire D25 Phase 2 buttons.
  $('#d25-open-create').addEventListener('click', () => {
    state.cryptoView = 'create';
    renderCryptoCreatePage();
  });
  $('#d25-open-drafts').addEventListener('click', () => {
    state.cryptoView = 'drafts';
    renderCryptoDraftsList();
  });

  // SC-12: locked-thesis MD drop box (click / drag-drop) → parse → pre-fill.
  const izone = $('#d25-ingest-zone');
  const iinput = $('#d25-ingest-input');
  if (izone && iinput) {
    izone.addEventListener('click', () => iinput.click());
    izone.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); iinput.click(); }
    });
    iinput.addEventListener('change', () => {
      if (iinput.files && iinput.files[0]) handleCryptoThesisFile(iinput.files[0]);
    });
    izone.addEventListener('dragover', (ev) => { ev.preventDefault(); izone.classList.add('dragover'); });
    izone.addEventListener('dragleave', () => izone.classList.remove('dragover'));
    izone.addEventListener('drop', (ev) => {
      ev.preventDefault();
      izone.classList.remove('dragover');
      const file = ev.dataTransfer?.files?.[0];
      if (file) handleCryptoThesisFile(file);
    });
  }

  // Wire allocation save.
  wireAllocationPanel();

  // Wire thesis row clicks.
  for (const row of content.querySelectorAll('.ct-thesis-row[data-thesis-key]')) {
    const open = () => {
      const [sym, ver] = row.dataset.thesisKey.split('|');
      openCryptoThesisDetail(sym, ver);
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
  }

  // Wire adapter pane clicks.
  for (const row of content.querySelectorAll('.ca-row[data-ca-slug]')) {
    const open = () => {
      state.selectedCryptoAdapter = row.dataset.caSlug;
      renderCryptoTheses();
    };
    row.addEventListener('click', open);
    row.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); }
    });
  }

  if (selected) {
    await loadCryptoAdapterRightPane(selected);
  }
}

// ---------- Cross-thesis table (Spec 9l D26) ---------------------------
function renderCrossThesisTable(theses) {
  if (!theses || !theses.length) {
    return `
      <div class="ct-section">
        <h3 class="ct-section-head">Locked Theses <span class="dim">(0)</span></h3>
        <p class="dim">No theses locked yet. Use the Scoring Engine modal (coming Step 6) to score your first coin.</p>
      </div>
    `;
  }

  const bandPill = (band) => {
    const bands = { strong:'Strong', accumulate:'Accumulate', hold:'Hold', trim:'Trim', exit:'Exit' };
    return `<span class="ct-band ct-band-${escapeHTML(band)}">${bands[band] || band}</span>`;
  };
  const statusPill = (status) => {
    const ic = { locked:'🔒', 'needs-review':'🔄', watching:'👁', draft:'⚠', invalidated:'⛔', forked:'🔱' };
    return `<span class="ct-status">${ic[status] || ''} ${escapeHTML(status)}</span>`;
  };
  const scoreCell = (t) => {
    if (t.pillarPassGateFailed && t.rawBand !== t.band) {
      return `${t.score}/${t.maxScore} <span class="dim" title="raw band capped by pillar pass gate">→ ${bandPill(t.band)}</span>`;
    }
    return `${t.score}/${t.maxScore}`;
  };
  const vetoCell = (t) => t.activeVeto
    ? `<span class="ct-veto" title="${escapeHTML(t.activeVetoReason || '')}">🛑 ${escapeHTML(t.activeVeto)}</span>`
    : '<span class="dim">—</span>';

  const rows = theses.map(t => `
    <tr class="ct-thesis-row" data-thesis-key="${escapeHTML(t.coinSymbol)}|${escapeHTML(t.version)}" tabindex="0">
      <td><strong>${escapeHTML(t.coinSymbol)}</strong></td>
      <td>${escapeHTML(t.coinName)}</td>
      <td><code>${escapeHTML(t.adapterSlug)}</code></td>
      <td>${scoreCell(t)}</td>
      <td>${bandPill(t.band)}</td>
      <td>${statusPill(t.status)}</td>
      <td>${escapeHTML(t.holdingHorizon)}</td>
      <td>${escapeHTML(t.btcBeta)}</td>
      <td>${t.parentSymbol ? `${escapeHTML(t.parentSymbol)} ${escapeHTML(t.parentVersion)}` : '<span class="dim">—</span>'}</td>
      <td>${vetoCell(t)}</td>
      <td class="dim">${t.nextReviewDate || '—'}</td>
    </tr>
  `).join('');

  return `
    <div class="ct-section">
      <h3 class="ct-section-head">
        Locked Theses
        <span class="dim" style="font-size:0.72rem; font-weight:normal">(${theses.length})</span>
      </h3>
      <div class="ct-table-wrap">
        <table class="ct-thesis-table">
          <thead>
            <tr>
              <th>Coin</th><th>Name</th><th>Adapter</th><th>Score</th><th>Band</th>
              <th>Status</th><th>Horizon</th><th>BTC-β</th><th>Parent</th><th>VETO</th><th>Next RS</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

// ---------- Allocation Panel (Spec 9l D29 — two-table backend) ---------
function renderAllocationPanel(alloc, theses) {
  if (!alloc) {
    return `<div class="ct-section"><h3 class="ct-section-head">Allocation Panel</h3><p class="dim">Allocation API unavailable.</p></div>`;
  }
  const totalAltScore = theses
    .filter(t => t.status === 'locked' && t.adapterSlug !== 'btc' && t.coinSymbol !== 'ETH')
    .reduce((sum, t) => sum + (t.score || 0), 0);
  const altRows = theses
    .filter(t => t.status === 'locked' && t.adapterSlug !== 'btc' && t.coinSymbol !== 'ETH')
    .map(t => {
      const share = totalAltScore > 0 ? (t.score / totalAltScore) : 0;
      const weight = (share * (alloc.pctAlts || 0)).toFixed(2);
      return `<tr><td>${escapeHTML(t.coinSymbol)}</td><td>${t.score}/${t.maxScore}</td><td>${(share * 100).toFixed(1)}%</td><td>${weight}%</td></tr>`;
    }).join('');

  return `
    <div class="ct-section">
      <h3 class="ct-section-head">Allocation Panel</h3>
      <div class="ct-alloc-grid">
        <label>Stocks <input type="number" id="alloc-stocks" min="0" max="100" step="0.5" value="${alloc.pctStocks}"></label>
        <label>BTC <input type="number" id="alloc-btc" min="0" max="100" step="0.5" value="${alloc.pctBTC}"></label>
        <label>ETH <input type="number" id="alloc-eth" min="0" max="100" step="0.5" value="${alloc.pctETH}"></label>
        <label>Alts <input type="number" id="alloc-alts" min="0" max="100" step="0.5" value="${alloc.pctAlts}"></label>
        <label>Cash <input type="number" id="alloc-cash" min="0" max="100" step="0.5" value="${alloc.pctCash}"></label>
        <div class="ct-alloc-sum">Sum: <span id="alloc-sum">100</span>%</div>
        <button class="btn" id="alloc-save" disabled>Save</button>
      </div>
      ${altRows ? `
        <details class="ct-alloc-breakdown">
          <summary>Suggested per-coin alt allocation <span class="dim">(thesis_score / total_alt_score × pct_alts)</span></summary>
          <table class="ct-thesis-table">
            <thead><tr><th>Coin</th><th>Score</th><th>Share</th><th>Suggested %</th></tr></thead>
            <tbody>${altRows}</tbody>
          </table>
        </details>
      ` : ''}
    </div>
  `;
}

function wireAllocationPanel() {
  const fields = ['stocks', 'btc', 'eth', 'alts', 'cash'];
  const inputs = fields.map(f => document.getElementById(`alloc-${f}`)).filter(Boolean);
  const sumEl = document.getElementById('alloc-sum');
  const saveBtn = document.getElementById('alloc-save');
  if (!sumEl || !saveBtn) return;

  const updateSum = () => {
    const total = inputs.reduce((s, el) => s + (parseFloat(el.value) || 0), 0);
    sumEl.textContent = total.toFixed(2);
    sumEl.style.color = Math.abs(total - 100) < 0.01 ? '#22c55e' : '#ef4444';
    saveBtn.disabled = Math.abs(total - 100) >= 0.01;
  };
  for (const el of inputs) el.addEventListener('input', updateSum);
  updateSum();

  saveBtn.addEventListener('click', async () => {
    const payload = {
      pctStocks: parseFloat(document.getElementById('alloc-stocks').value) || 0,
      pctBTC: parseFloat(document.getElementById('alloc-btc').value) || 0,
      pctETH: parseFloat(document.getElementById('alloc-eth').value) || 0,
      pctAlts: parseFloat(document.getElementById('alloc-alts').value) || 0,
      pctCash: parseFloat(document.getElementById('alloc-cash').value) || 0,
    };
    try {
      await api('/api/crypto/allocation', { method: 'PUT', body: JSON.stringify(payload) });
      saveBtn.textContent = '✓ Saved';
      setTimeout(() => { saveBtn.textContent = 'Save'; renderCryptoTheses(); }, 800);
    } catch (e) {
      alert('Save failed: ' + e.message);
    }
  });
}

// ---------- Adapter Repository pane (existing, extracted) --------------
function renderAdapterRepository(adapters, selected, sectionTitle = 'Adapter Repository') {
  const statusIcon = (a) => {
    if (a.status === 'locked') return '🔒';
    if (a.status === 'needs-review') return '🔄';
    return '⚠';
  };
  const scorecardChip = (a) => {
    if (a.scorecardType === 'monetary_12')
      return '<span class="ca-chip ca-chip-btc">/12 monetary</span>';
    if (a.scorecardType === 'safety_10')
      return '<span class="ca-chip ca-chip-safety">/10 safety</span>';
    return '<span class="ca-chip ca-chip-alt">/18 alt</span>';
  };
  const leftPane = adapters.map(a => {
    const cls = ['sc-row', 'ca-row'];
    if (a.slug === selected) cls.push('active');
    return `
      <div class="${cls.join(' ')}" data-ca-slug="${escapeHTML(a.slug)}" tabindex="0">
        <div class="sc-row-title">${escapeHTML(a.displayName)}</div>
        <div class="sc-row-meta">
          <span class="sc-version">v${escapeHTML(a.currentVersion)}</span>
          <span class="sc-status">${statusIcon(a)} ${escapeHTML(a.status)}</span>
          ${scorecardChip(a)}
        </div>
      </div>
    `;
  }).join('');

  return `
    <div class="ct-section">
      <h3 class="ct-section-head">${escapeHTML(sectionTitle)} <span class="dim">(${adapters.length})</span></h3>
      <div class="scorecards-layout">
        <aside class="sc-left">
          <div class="sc-list">${leftPane || '<p class="dim">No adapters seeded yet.</p>'}</div>
        </aside>
        <section class="sc-right" id="ca-right">
          <div class="empty">loading…</div>
        </section>
      </div>
    </div>
  `;
}

// ---------- Per-thesis detail modal (Spec 9l D27) ----------------------
async function openCryptoThesisDetail(symbol, version) {
  let payload;
  try {
    payload = await api(`/api/crypto/theses/${encodeURIComponent(symbol)}/${encodeURIComponent(version)}`);
  } catch (e) {
    alert('Thesis load failed: ' + e.message);
    return;
  }
  const t = payload.thesis;
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';

  const pillarRows = Object.entries(t.pillarScores || {})
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([k, v]) => `<tr><td>${k}</td><td><strong>${v}</strong>/2</td></tr>`).join('');
  const q5 = t.q5AnnualUSD != null && t.q5FDVUSD != null
    ? `<div><strong>Mechanism:</strong> ${escapeHTML(t.q5Mechanism)}; $${(t.q5AnnualUSD / 1e6).toFixed(1)}M annual / $${(t.q5FDVUSD / 1e9).toFixed(2)}B FDV = <strong>${(t.q5AccrualPct || 0).toFixed(2)}%</strong></div>`
    : (t.q5Mechanism ? `<div><strong>Mechanism:</strong> ${escapeHTML(t.q5Mechanism)} (no $ figures stored)</div>` : '<span class="dim">no Q5 detail</span>');

  const depRows = (t.dependencies || []).map(d =>
    `<li><strong>${d.direction === 'parent_of' ? '↓ parent of' : '↑ child of'}</strong> ${escapeHTML(d.otherSymbol)} ${escapeHTML(d.otherVersion)} <code>${escapeHTML(d.dependencyType)}</code> <span class="dim">${escapeHTML(d.cascadeStrength)}</span>${d.note ? ` — <span class="dim">${escapeHTML(d.note)}</span>` : ''}</li>`
  ).join('');

  const vetoBlock = t.activeVeto ? `
    <div class="ct-veto-box">
      <strong>🛑 ACTIVE VETO:</strong> <code>${escapeHTML(t.activeVeto)}</code><br>
      ${escapeHTML(t.activeVetoReason || '')}
    </div>` : '';

  // D26: needs-review acknowledgment banner — surfaces when cascade engine
  // flagged this thesis. Lets user inspect cascade_events + re-lock.
  const needsReviewBlock = (t.status === 'needs-review') ? `
    <div class="d26-needsreview-box">
      <strong>🔄 NEEDS REVIEW</strong> — cascade engine flagged this thesis after a parent thesis band change.
      <br>
      <button class="btn-primary" id="d26-show-ack" style="margin-top:0.5rem;">Review cascade events + re-lock…</button>
      <button class="btn-ghost" id="d27-show-fork" style="margin-top:0.5rem;margin-left:0.5rem;">Fork to v${parseInt((t.version||'v1').replace(/^v/, ''), 10) + 1}…</button>
    </div>` : '';

  // D27: fork-to-v2 button — surfaces for locked theses (and is in the
  // needs-review banner above too). Lets author spawn a new draft for
  // material amendments. Source goes to status=forked.
  const forkBlock = (t.status === 'locked') ? `
    <div class="d27-fork-action">
      <button class="btn-ghost" id="d27-show-fork-locked">⑂ Fork to v${parseInt((t.version||'v1').replace(/^v/, ''), 10) + 1}…</button>
      <span class="dim">— spawn new draft for material amendments (source → forked)</span>
    </div>` : '';

  modal.innerHTML = `
    <div class="modal modal-wide">
      <div class="modal-head">
        <h3>
          ${escapeHTML(t.coinSymbol)} — ${escapeHTML(t.coinName)} <span class="sc-version-pill">v${escapeHTML(t.version)}</span>
          <span style="margin-left:0.6rem; font-size:0.85rem;">${t.score}/${t.maxScore} <span class="ct-band ct-band-${escapeHTML(t.band)}">${escapeHTML(t.band)}</span></span>
        </h3>
        <button class="btn-ghost" data-close>×</button>
      </div>
      <div class="modal-body">
        ${vetoBlock}
        ${needsReviewBlock}
        ${forkBlock}
        <div class="ca-meta-grid">
          <div><span class="dim">Adapter:</span> <code>${escapeHTML(t.adapterSlug)}</code> (${escapeHTML(t.scorecardType)})${t.secondaryAdapterSlug ? ` <span class="ct-hybrid-tag" title="Hybrid coin — secondary adapter advisory only per Spec 9l §13">+ ${escapeHTML(t.secondaryAdapterSlug)} advisory</span>` : ''}</div>
          <div><span class="dim">Horizon:</span> ${escapeHTML(t.holdingHorizon)}</div>
          <div><span class="dim">BTC-β:</span> ${escapeHTML(t.btcBeta)}</div>
          <div><span class="dim">PPG failed:</span> ${t.pillarPassGateFailed ? '⚠ yes' : '✓ no'}</div>
          <div><span class="dim">Raw band:</span> ${escapeHTML(t.rawBand)}${t.rawBand !== t.band ? ` → capped to <strong>${escapeHTML(t.band)}</strong>` : ''}</div>
          <div><span class="dim">Liquidity:</span> ${(t.liquidityVenues || []).join(', ') || '—'}</div>
        </div>
        <h4>Pillar scores</h4>
        <table class="ct-pillar-table"><tbody>${pillarRows}</tbody></table>
        <h4>Q5 Value Accrual</h4>
        ${q5}
        ${t.q9TeamNote ? `<h4>Q9 Team / Founder Note</h4><div class="ct-q9-note">${escapeHTML(t.q9TeamNote)}</div>` : ''}
        ${depRows ? `<h4>Cascade dependencies</h4><ul class="ct-dep-list">${depRows}</ul>` : ''}
        <details>
          <summary>Locked thesis markdown</summary>
          <article class="sc-body">${t.renderedHTML || '<p class="dim">no rendered HTML</p>'}</article>
        </details>
      </div>
      <div class="modal-foot">
        <button class="btn-ghost" data-close>Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  for (const c of modal.querySelectorAll('[data-close]')) c.addEventListener('click', () => modal.remove());

  // D26 — wire acknowledge cascade flow.
  const ackBtn = modal.querySelector('#d26-show-ack');
  if (ackBtn) {
    ackBtn.addEventListener('click', () => d26OpenAcknowledgeFlow(t, modal));
  }

  // D27 — wire fork-to-v2 flow (button surfaces on locked + needs-review).
  for (const btnId of ['#d27-show-fork', '#d27-show-fork-locked']) {
    const forkBtn = modal.querySelector(btnId);
    if (forkBtn) {
      forkBtn.addEventListener('click', () => d27OpenForkFlow(t, modal));
    }
  }
}

async function d27OpenForkFlow(thesis, parentModal) {
  const currentN = parseInt((thesis.version || 'v1').replace(/^v/, ''), 10);
  const nextN = currentN + 1;

  const confirmModal = document.createElement('div');
  confirmModal.className = 'modal-backdrop';
  confirmModal.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Fork ${escapeHTML(thesis.coinSymbol)} v${escapeHTML(thesis.version)} → v${nextN}</h3>
        <button class="btn-ghost" data-close>×</button>
      </div>
      <div class="modal-body">
        <p>Spawning a new draft thesis at v${nextN} for material amendments. This action:</p>
        <ul class="dim" style="margin: 0.5rem 0 1rem 1.5rem;">
          <li>Creates a new <code>draft</code> thesis at v${nextN} inheriting all content from v${currentN} (pillar scores + sub-criteria + Q5 mechanism + DePIN/RWA quant fields + body + cascade declarations)</li>
          <li>Transitions source v${currentN} from <code>${escapeHTML(thesis.status)}</code> to <code>forked</code></li>
          <li>Auto-resolves any unresolved cascade events on v${currentN} (note: "forked to v${nextN}")</li>
          <li>Writes <code>fork_rescore</code> audit rows on both v${currentN} (source) and v${nextN} (target)</li>
          <li>Cascade dependency rows in <code>crypto_thesis_dependencies</code> will re-create when v${nextN} locks — v${currentN} rows remain pointing at v${currentN}</li>
        </ul>
        <p class="dim">After this action, edit the new v${nextN} draft via Crypto Theses → Draft theses, then lock when ready.</p>
        <label class="d25-field d25-field-full" style="margin-top: 1rem;">
          <span>Fork rationale (optional but recommended)</span>
          <input type="text" id="d27-fork-note" placeholder="e.g. EIGEN ELIP-12 activated; Q5 re-score required">
        </label>
      </div>
      <div class="modal-foot" style="padding: 0.75rem 1.25rem; display: flex; justify-content: flex-end; gap: 0.5rem; border-top: 1px solid var(--border, #2a2a2a);">
        <button class="btn-ghost" data-close>Cancel</button>
        <button class="btn-primary" id="d27-confirm-fork">Fork to v${nextN}</button>
      </div>
    </div>
  `;
  document.body.appendChild(confirmModal);
  for (const c of confirmModal.querySelectorAll('[data-close]')) c.addEventListener('click', () => confirmModal.remove());

  confirmModal.querySelector('#d27-confirm-fork').addEventListener('click', async () => {
    const note = confirmModal.querySelector('#d27-fork-note').value || '';
    try {
      const res = await api(`/api/crypto/theses/${encodeURIComponent(thesis.coinSymbol)}/${encodeURIComponent(thesis.version)}/fork`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      const r = res.forked;
      alert(`Forked: ${r.sourceSymbol} v${r.sourceVersion} (${r.sourcePreviousStatus} → forked) → ${r.newSymbol} v${r.newVersion} (draft)\n` +
            `Cascade events resolved: ${r.cascadeEventsResolvedCount}\n` +
            `Source history row id: ${r.sourceHistoryRowId}\n` +
            `New (target) history row id: ${r.newHistoryRowId}\n\n` +
            `Edit the v${r.newVersion.replace(/^v/, '')} draft now via Crypto Theses → Draft theses, then lock when ready.`);
      confirmModal.remove();
      parentModal.remove();
      // Drop user into the draft edit page
      state.cryptoView = `edit:${r.newSymbol}:${r.newVersion}`;
      renderCryptoEditDraftPage(r.newSymbol, r.newVersion);
    } catch (e) {
      alert('Fork failed: ' + e.message);
    }
  });
}

async function d26OpenAcknowledgeFlow(thesis, parentModal) {
  // Fetch unresolved cascade_events for this thesis.
  let events = [];
  try {
    const res = await api(`/api/crypto/theses/${encodeURIComponent(thesis.coinSymbol)}/${encodeURIComponent(thesis.version)}/events?unresolvedOnly=true`);
    events = res.events || [];
  } catch (e) {
    alert('Cascade event load failed: ' + e.message);
    return;
  }

  const eventRows = events.length === 0
    ? '<p class="dim">No unresolved cascade events found. (This thesis may have been flagged before cascade_events audit was active; you can still acknowledge to re-lock.)</p>'
    : '<ul class="d26-event-list">' + events.map(ev =>
      `<li><strong>${escapeHTML(ev.dependencyType)}</strong> <span class="dim">${escapeHTML(ev.priority)}</span> — <code>${escapeHTML(ev.triggerReason)}</code> → <em>${escapeHTML(ev.action)}</em> <span class="dim">(${new Date(ev.createdAt * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC)</span></li>`
    ).join('') + '</ul>';

  const confirmModal = document.createElement('div');
  confirmModal.className = 'modal-backdrop';
  confirmModal.innerHTML = `
    <div class="modal">
      <div class="modal-head">
        <h3>Acknowledge cascade impact — ${escapeHTML(thesis.coinSymbol)} v${escapeHTML(thesis.version)}</h3>
        <button class="btn-ghost" data-close>×</button>
      </div>
      <div class="modal-body">
        <p>Re-locking this thesis after reviewing the cascade engine's flagging. This action:</p>
        <ul class="dim" style="margin: 0.5rem 0 1rem 1.5rem;">
          <li>Marks all unresolved cascade events for this thesis as resolved</li>
          <li>Writes an <code>event_rescore</code> audit row with reason <code>cascade_acknowledgment</code></li>
          <li>Transitions status <code>needs-review</code> → <code>locked</code></li>
        </ul>
        <h4>Triggering cascade events (${events.length}):</h4>
        ${eventRows}
        <label class="d25-field d25-field-full" style="margin-top: 1rem;">
          <span>Acknowledgment note (optional)</span>
          <input type="text" id="d26-ack-note" placeholder="e.g. reviewed parent band drop, fundamentals unchanged">
        </label>
      </div>
      <div class="modal-foot" style="padding: 0.75rem 1.25rem; display: flex; justify-content: flex-end; gap: 0.5rem; border-top: 1px solid var(--border, #2a2a2a);">
        <button class="btn-ghost" data-close>Cancel</button>
        <button class="btn-primary" id="d26-confirm-ack">Acknowledge + re-lock</button>
      </div>
    </div>
  `;
  document.body.appendChild(confirmModal);
  for (const c of confirmModal.querySelectorAll('[data-close]')) c.addEventListener('click', () => confirmModal.remove());

  confirmModal.querySelector('#d26-confirm-ack').addEventListener('click', async () => {
    const note = confirmModal.querySelector('#d26-ack-note').value || '';
    try {
      const res = await api(`/api/crypto/theses/${encodeURIComponent(thesis.coinSymbol)}/${encodeURIComponent(thesis.version)}/acknowledge-cascade`, {
        method: 'POST',
        body: JSON.stringify({ note }),
      });
      const r = res.acknowledged;
      alert(`Acknowledged: ${r.symbol} v${r.version}\n` +
            `Status: ${r.previousStatus} → ${r.newStatus}\n` +
            `Cascade events resolved: ${r.cascadeEventsResolvedCount}\n` +
            `History row id: ${r.historyRowId}`);
      confirmModal.remove();
      parentModal.remove();
      // Re-render Crypto Theses tab so updated status reflects in the cross-thesis table.
      renderCryptoTheses();
    } catch (e) {
      alert('Acknowledge failed: ' + e.message);
    }
  });
}

async function loadCryptoAdapterRightPane(slug) {
  const right = $('#ca-right');
  if (!right) return;
  right.innerHTML = '<div class="empty">loading…</div>';

  let payload;
  try {
    payload = await api(`/api/crypto/adapters/${encodeURIComponent(slug)}`);
  } catch (e) {
    right.innerHTML = `<div class="empty"><div class="loss">${escapeHTML(e.message)}</div></div>`;
    return;
  }
  const a = payload.adapter || {};
  const html = payload.html || '';

  // Format primary data sources + kill criteria for the meta strip.
  const dataSources = (a.primaryDataSources || []).map(s =>
    `<span class="ca-meta-pill">${escapeHTML(s)}</span>`).join('') ||
    '<span class="dim">no data sources declared</span>';
  const killCriteria = (a.killCriteria || []).map(kc =>
    `<li><strong>${escapeHTML(kc.slug)}</strong> — ${escapeHTML(kc.description || '')}</li>`).join('') ||
    '<li class="dim">none authored yet (pending adapter MD)</li>';
  const scorecardLabel = a.scorecardType === 'monetary_12'
    ? '6-pillar Monetary-Asset Scorecard (/12)'
    : a.scorecardType === 'safety_10'
      ? '5-pillar Safety/Utility Screen (/10)'
      : '9-Q Crypto Operating Scorecard (/18)';
  const lockedAt = a.lockedAt
    ? new Date(a.lockedAt * 1000).toISOString().slice(0, 10)
    : '<span class="dim">not locked</span>';

  right.innerHTML = `
    <div class="sc-detail">
      <div class="sc-detail-head">
        <div>
          <h2 class="sc-title">${escapeHTML(a.displayName)} <span class="sc-version-pill">v${escapeHTML(a.currentVersion)}</span></h2>
          <p class="dim sc-subtitle">${escapeHTML(a.shortDescription || '')}</p>
        </div>
        <div class="sc-actions">
          <button class="btn-ghost" id="ca-edit-btn">Edit body</button>
          <button class="btn-ghost" id="ca-versions-btn">History</button>
        </div>
      </div>
      <div class="ca-meta-grid">
        <div><span class="dim">Scorecard:</span> ${escapeHTML(scorecardLabel)}</div>
        <div><span class="dim">Adapter type:</span> <code>${escapeHTML(a.adapterType)}</code></div>
        <div><span class="dim">Status:</span> ${escapeHTML(a.status)}</div>
        <div><span class="dim">Locked:</span> ${lockedAt}</div>
        <div><span class="dim">Primary data sources:</span> ${dataSources}</div>
      </div>
      <details class="ca-kill-criteria">
        <summary>Kill criteria (adapter-specific VETO triggers)</summary>
        <ul>${killCriteria}</ul>
      </details>
      <article class="sc-body">${html}</article>
    </div>
  `;

  $('#ca-edit-btn').addEventListener('click', () => openCryptoAdapterEditor(a));
  $('#ca-versions-btn').addEventListener('click', () => openCryptoAdapterVersions(a.slug));
}

function openCryptoAdapterEditor(adapter) {
  const slug = adapter.slug;
  const current = adapter.markdownCurrent || '';
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal modal-wide">
      <div class="modal-head">
        <h3>Edit adapter — ${escapeHTML(adapter.displayName)} <span class="sc-version-pill">v${escapeHTML(adapter.currentVersion)}</span></h3>
        <button class="btn-ghost" data-close>×</button>
      </div>
      <div class="modal-body">
        <label class="dim" style="font-size:0.72rem">Markdown body</label>
        <textarea id="ca-edit-textarea" class="ca-edit-textarea" rows="24" style="width:100%; font-family:monospace; font-size:0.85rem">${escapeHTML(current)}</textarea>
        <div class="ca-edit-options" style="margin-top:0.8rem">
          <label><input type="checkbox" id="ca-edit-newversion"> Save as new version</label>
          <div id="ca-edit-newversion-fields" style="display:none; margin-top:0.5rem">
            <input id="ca-edit-version-label" placeholder="new version label e.g. v1.1" style="margin-right:0.5rem" />
            <input id="ca-edit-changelog" placeholder="changelog note" style="width:60%" />
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn-ghost" data-close>Cancel</button>
        <button class="btn" id="ca-edit-save">Save</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  for (const c of modal.querySelectorAll('[data-close]')) c.addEventListener('click', close);

  modal.querySelector('#ca-edit-newversion').addEventListener('change', (ev) => {
    modal.querySelector('#ca-edit-newversion-fields').style.display = ev.target.checked ? 'block' : 'none';
  });

  modal.querySelector('#ca-edit-save').addEventListener('click', async () => {
    const markdown = modal.querySelector('#ca-edit-textarea').value;
    const newVerToggle = modal.querySelector('#ca-edit-newversion').checked;
    const body = { markdown };
    if (newVerToggle) {
      body.asNewVersion = {
        version: modal.querySelector('#ca-edit-version-label').value.trim(),
        changelogNote: modal.querySelector('#ca-edit-changelog').value.trim(),
      };
      if (!body.asNewVersion.version) {
        alert('New version label required.');
        return;
      }
    }
    try {
      await api(`/api/crypto/adapters/${encodeURIComponent(slug)}`, {
        method: 'PUT', body: JSON.stringify(body),
      });
      close();
      renderCryptoTheses();
    } catch (e) {
      alert('Save failed: ' + e.message);
    }
  });
}

async function openCryptoAdapterVersions(slug) {
  let versions = [];
  try {
    const r = await api(`/api/crypto/adapters/${encodeURIComponent(slug)}/versions`);
    versions = r.versions || [];
  } catch (e) {
    alert('History load failed: ' + e.message);
    return;
  }
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  const rows = versions.map(v => `
    <tr>
      <td><code>${escapeHTML(v.version)}</code></td>
      <td>${new Date(v.createdAt * 1000).toISOString().slice(0, 16).replace('T', ' ')}</td>
      <td>${escapeHTML(v.changelogNote || '')}</td>
    </tr>
  `).join('');
  modal.innerHTML = `
    <div class="modal modal-wide">
      <div class="modal-head">
        <h3>Version history — <code>${escapeHTML(slug)}</code></h3>
        <button class="btn-ghost" data-close>×</button>
      </div>
      <div class="modal-body">
        <table class="ca-version-table">
          <thead><tr><th>Version</th><th>Created</th><th>Changelog</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="3" class="dim">No archived versions yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  for (const c of modal.querySelectorAll('[data-close]')) c.addEventListener('click', () => modal.remove());
}

// ============================================================================
// D25 Scoring Engine — Phase 2 (frontend)
//
// Authored 2026-05-30 evening per D25_Build_Doctrine_Handoff.md (6 locked
// scope decisions) + FT_Spec_9l_v0_6_1_supplement.md §A (v0.5.1 #4 LOCKED)
// + FT_Spec_9l_v0_9_patch.md (Phase 1 backend as-built).
//
// Contents:
//   - d25ComputePillarScore      JS mirror of Go ComputePillarScore (v0.5
//                                strict + v0.5.1 #4 tie-break LOCKED).
//                                MUST stay byte-identical with Go side —
//                                drift-prevention test fixtures in
//                                cmd/ft-d25-p1-test/.
//   - d25ComputeRawAndFinalBand  JS mirror of PPG cap logic.
//   - D25_SCHEMA                 Adapter sub-criteria labels schema
//                                (hard-coded per architectural Q A —
//                                Phase 3 will extract from adapter MDs).
//   - renderCryptoCreatePage     New thesis create form.
//   - renderCryptoEditDraftPage  Existing draft edit form.
//   - renderCryptoDraftsList     List view of all drafts.
// ============================================================================

// ---------- JS port of ComputePillarScore (Go: internal/cryptotheses/scoring.go)

function d25ComputePillarScore(subs) {
  if (!subs || subs.length === 0) return 0;
  let sum = 0, zeros = 0, loweqOne = 0;
  for (const s of subs) {
    sum += s;
    if (s === 0) zeros++;
    if (s <= 1) loweqOne++;
  }
  const avg = sum / subs.length;
  // Rule 1: round DOWN if any sub-criterion = 0
  if (zeros > 0) return Math.min(2, Math.max(0, Math.floor(avg)));
  // Rule 2: round DOWN if 2+ sub-criteria ≤ 1 in a 5+ sub-criterion pillar
  if (subs.length >= 5 && loweqOne >= 2) return Math.min(2, Math.max(0, Math.floor(avg)));
  // v0.5.1 #4: round DOWN on exact 0.5/1.5 ties
  if (avg === 0.5 || avg === 1.5) return Math.min(2, Math.max(0, Math.floor(avg)));
  // Default: round to nearest (half-up)
  return Math.min(2, Math.max(0, Math.round(avg)));
}

function d25BandFromTotal(total, scorecardType) {
  if (scorecardType === 'monetary_12') {
    if (total >= 9) return 'strong';
    if (total >= 7) return 'accumulate';
    if (total >= 5) return 'hold';
    if (total >= 3) return 'trim';
    return 'exit';
  }
  if (total >= 13) return 'strong';
  if (total >= 10) return 'accumulate';
  if (total >= 7) return 'hold';
  if (total >= 4) return 'trim';
  return 'exit';
}

function d25OneBandBelow(b) {
  return ({ strong: 'accumulate', accumulate: 'hold', hold: 'trim', trim: 'exit', exit: 'exit' })[b] || b;
}

function d25ComputeRawAndFinalBand(scores, scorecardType) {
  let total = 0;
  for (const k in scores) total += scores[k];
  const raw = d25BandFromTotal(total, scorecardType);
  const failedGates = [];
  let hasZero = false;
  for (const k in scores) {
    if (scores[k] === 0) {
      hasZero = true;
      failedGates.push(k + '_pillar_zero');
    }
  }
  if (scorecardType === 'alt_18') {
    for (const k of ['Q1', 'Q2', 'Q6', 'Q9']) {
      if (scores[k] != null && scores[k] < 1) {
        failedGates.push(k + '_below_one');
      }
    }
  }
  const ppgFailed = hasZero;
  let final = raw;
  let capped = false;
  if (ppgFailed && raw !== 'exit') {
    final = d25OneBandBelow(raw);
    capped = true;
  }
  return { total, rawBand: raw, finalBand: final, ppgCapApplied: capped, ppgFailedGates: failedGates };
}

// ---------- Sub-criteria schema (option B per architectural Q A; Phase 3 extracts from MDs)

const D25_SCHEMA = {
  alt_18: {
    Q1: { label: 'Bottleneck / Narrative State', subs: [
      'Narrative state (early/maturing/mature)',
      'Narrative durability (multi-cycle)',
      'Mispricing vs narrative',
      'Position within sub-sector rotation',
    ] },
    Q2: { label: 'Tokenomics', subs: [
      'Inflation rate (net of any burn)',
      'Unlock schedule (next 12 months)',
      'Distribution concentration (top 100)',
      'Insider / team / VC overhang',
      'Token utility (separate from governance)',
    ] },
    Q3: { label: 'Moat / Network Effect', subs: [
      'Service share within sub-category',
      'Integration density (composability)',
      'Multi-cycle persistence',
      'Multi-chain deployment quality',
      'Treasury value vs FDV',
    ] },
    Q4: { label: 'Adoption Intensity', subs: [
      'Primary sub-type metric (90d trend)',
      'Operator / user count (90d MA)',
      'Service revenue trend (90d, USD)',
      'Cross-protocol composability usage',
      'Developer activity',
    ] },
    Q5: { label: 'Value Accrual', subs: [
      'Mechanism strength',
      'Annualized $ to holders vs FDV',
      'Trend (90d)',
      'Sustainability',
    ] },
    Q6: { label: 'Security & Decentralization', subs: [
      'Smart contract audit history',
      'Operational track record',
      'Decentralization of dependencies',
      'Oracle dependency risk',
      'Governance / upgrade risk',
      'Sub-type-specific (e.g. slashing for restaking)',
    ] },
    Q7: { label: 'Catalyst', subs: [
      'Highest-scoring catalyst within window',
    ] },
    Q8: { label: 'Technicals & Regime Alignment', subs: [
      'Price vs 50-day MA',
      'Price vs 200-day MA',
      'Weekly RSI',
      '9e Cowen cycle alignment',
      'Parent host chain thesis band (cascade)',
      'ETH/BTC ratio (for non-ETH alt-cycle)',
      '9e Pal macro regime',
      'Sentiment / community signal',
    ] },
    Q9: { label: 'Team & Founder Risk', subs: [
      'Founder credibility',
      'Team operational track record',
      'Foundation / DAO governance health',
      'Insider / team token lock-ups',
      'Multi-year roadmap delivery',
      'Investor / backer quality',
    ] },
  },
  // monetary_12 canonical keys M1-M6 per BTC adapter MD §3 (Six-Pillar
  // Monetary-Asset Scorecard). BTC v1 fixture stores {"M1":..,"M6":..}.
  // Generic fallback labels here; D25_SCHEMA_BY_ADAPTER.btc has canonical
  // sub-criteria extracted from the BTC adapter MD.
  monetary_12: {
    M1: { label: 'Cycle Phase', subs: ['Sub-criterion 1', 'Sub-criterion 2'] },
    M2: { label: 'Macro Regime', subs: ['Sub-criterion 1', 'Sub-criterion 2'] },
    M3: { label: 'Flows', subs: ['Sub-criterion 1', 'Sub-criterion 2'] },
    M4: { label: 'Network Health', subs: ['Sub-criterion 1', 'Sub-criterion 2'] },
    M5: { label: 'Sentiment', subs: ['Sub-criterion 1', 'Sub-criterion 2'] },
    M6: { label: 'Technical & Structural Regime', subs: ['Sub-criterion 1', 'Sub-criterion 2'] },
  },
};

// ---------- D25_SCHEMA_BY_ADAPTER — per-adapter sub-criterion overrides
//
// Closes the Phase 2 architectural Q A TODO. Extracted from live DB
// crypto_adapters.markdown_current via tools/extract_adapter_schemas.py
// during v1.22.12 polish work. Falls back to generic D25_SCHEMA when
// adapter not in this map.
//
// Sub-criterion counts differ from generic D25_SCHEMA — e.g., L1 Q1 has
// 3 sub-criteria (Narrative state / durability / mispricing) while
// generic Q1 has 4. The form re-renders fully when adapter changes
// (existing adapterSel change handler resets subCriteria), so this is
// safe to swap dynamically.
//
// Re-extract via:
//   ssh curran@jarvis "sudo -u ft python3 \
//     /opt/ft/src/tools/extract_adapter_schemas.py /var/lib/ft/ft.db" \
//     > web/app_d25_schema.js
// then splice into this block.

const D25_SCHEMA_BY_ADAPTER = {
  "l1": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "Narrative state",
        "Narrative durability",
        "Mispricing vs narrative"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Inflation rate (net of burn)",
        "Unlock schedule (next 12 months)",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang",
        "Supply cap structure"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "Active developer count (Electric Capital quarterly)",
        "TVL durability (6-month MA vs prior peak)",
        "Stablecoin issuance on chain",
        "Cross-chain dependency"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "Daily active addresses (90d MA vs prior 90d)",
        "Transaction count (90d MA, weighted by value, not raw count)",
        "Fee revenue (90d, USD-denominated)",
        "Stablecoin transfer volume on chain (settled USD value)",
        "Developer activity (commits, deployments per quarter)"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "Annualized $ vs FDV",
        "Trend (90d)"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "Validator / staker count",
        "Geographic decentralization",
        "Client diversity",
        "Audit history + exploit record",
        "Governance capture risk",
        "Regulatory exposure"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 200-day MA",
        "Price vs 200-week MA (log scale)",
        "Weekly RSI",
        "9e Cowen cycle alignment",
        "ETH/BTC ratio (for non-ETH L1s)",
        "9e Pal macro regime"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder credibility",
        "Team operational track record",
        "Insider / team token lock-ups",
        "Foundation / DAO health",
        "Prior project history"
      ]
    }
  },
  "l2": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "Narrative state",
        "Narrative durability",
        "Mispricing vs narrative",
        "Position within L2 narrative rotation"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Inflation rate (net of any burn)",
        "Unlock schedule (next 12 months)",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang",
        "Token utility (separate from L2 utility)"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "TVL share within parent L1 L2 ecosystem",
        "Application ecosystem depth",
        "Daily active users vs sibling L2s",
        "Stablecoin TVL on chain",
        "Switching costs for users"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "Daily transactions (90d MA, value-weighted)",
        "Daily active users (90d MA)",
        "Sequencer fee revenue (90d, USD)",
        "Stablecoin transfer volume on chain",
        "Developer deployments (new contracts)"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "Annualized $ vs FDV",
        "Trend (90d)"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "L2BEAT Stage classification",
        "Sequencer decentralization",
        "Fraud / validity proof status",
        "Audit history + exploit record",
        "Upgrade key / security council risk",
        "Regulatory exposure"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 50-day MA",
        "Price vs 200-day MA",
        "Weekly RSI",
        "9e Cowen cycle alignment",
        "Parent L1 thesis band",
        "L2/parent ratio (token vs parent L1 token)",
        "9e Pal macro regime"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder/parent organization credibility",
        "Team operational track record",
        "Foundation / DAO governance health",
        "Sequencer operator dependency risk",
        "Insider / team token lock-ups",
        "Prior project history"
      ]
    }
  },
  "defi": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "Narrative state",
        "Narrative durability",
        "Mispricing vs narrative",
        "Position within DeFi sub-sector rotation"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Inflation rate (net of any burn)",
        "Unlock schedule (next 12 months)",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang",
        "Token utility (separate from governance)"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "TVL share within sub-category",
        "Integration count (composability)",
        "Multi-cycle persistence",
        "**Multi-chain deployment quality** (sub-type-dependent — see §3)",
        "Treasury value vs FDV"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "Primary sub-type metric (90d trend)",
        "Active user count (90d MA)",
        "Revenue trend (90d, USD-denominated)",
        "Cross-protocol composability usage",
        "Developer activity"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "Annualized $ vs FDV (yield-equivalent)",
        "Trend (90d)",
        "Sustainability"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "Smart contract audit history",
        "Time in production without major exploit",
        "Admin keys / upgrade mechanism",
        "Oracle dependency risk",
        "Regulatory exposure",
        "Governance capture risk"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 50-day MA",
        "Price vs 200-day MA",
        "Weekly RSI",
        "9e Cowen cycle alignment",
        "Parent host chain thesis band",
        "Token/parent ratio (protocol vs host chain token)",
        "9e Pal macro regime"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder / core team credibility",
        "Team operational track record",
        "Foundation / DAO governance health",
        "Insider / team token lock-ups",
        "Prior project history",
        "Post-founder maturity (relevant for older protocols)"
      ]
    }
  },
  "infra": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "Narrative state",
        "Narrative durability",
        "Mispricing vs narrative",
        "Position within infrastructure rotation"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Inflation rate (net of any burn)",
        "Unlock schedule (next 12 months)",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang",
        "Token utility (separate from governance)"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "Integration count within sub-category",
        "Multi-chain deployment breadth",
        "Operational history",
        "Switching cost for integrated protocols",
        "Operator/validator decentralization"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "Primary sub-type metric (90d trend)",
        "Integration / consumer count (90d)",
        "Service revenue (90d, USD-denominated)",
        "New chain / new market expansion",
        "Operator/validator growth"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "Annualized $ vs FDV",
        "Trend (90d)",
        "Sustainability"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "Smart contract audit history",
        "Operational track record",
        "Decentralization of service providers",
        "Sub-type-specific reliability metric",
        "Upgrade key / governance risk",
        "Regulatory exposure"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 50-day MA",
        "Price vs 200-day MA",
        "Weekly RSI",
        "9e Cowen cycle alignment",
        "Parent host chain thesis band",
        "Token/parent ratio (Infrastructure token vs host chain token)",
        "9e Pal macro regime"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder/core team credibility",
        "Team operational track record",
        "Foundation / DAO governance health",
        "Insider / team token lock-ups",
        "Multi-year roadmap delivery",
        "Post-founder maturity"
      ]
    }
  },
  "depin": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "Narrative state",
        "Narrative durability",
        "Mispricing vs narrative",
        "Position within DePIN rotation"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Inflation rate (net of any burn, including contributor emissions)",
        "Unlock schedule (next 12 months)",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang",
        "Emissions schedule design"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "Deployed infrastructure scale within sub-category",
        "Geographic / market coverage",
        "Paying customer diversity (top 10 = % of revenue)",
        "Multi-year operational track record",
        "Customer integration depth (switching cost)"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "Primary sub-type metric (90d trend)",
        "Paying customer count (90d trend)",
        "Service revenue (90d, USD-denominated)",
        "RYR trend (90d)",
        "Geographic / market expansion"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "RYR level (90d avg) — primary sustainability marker",
        "Annualized $ accrual vs FDV",
        "Trend (90d)"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "Smart contract audit history",
        "Operational reliability (service uptime)",
        "Contributor decentralization",
        "Geographic decentralization",
        "Hardware vendor concentration risk",
        "Regulatory exposure"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 50-day MA",
        "Price vs 200-day MA",
        "Weekly RSI",
        "9e Cowen cycle alignment",
        "Parent host chain thesis band",
        "Token/parent ratio",
        "9e Pal macro regime"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder/core team credibility",
        "Team operational track record",
        "Foundation / DAO governance health",
        "Insider / team token lock-ups",
        "Hardware / operations partnership quality",
        "Multi-year roadmap delivery"
      ]
    }
  },
  "rwa": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "Narrative state",
        "Narrative durability",
        "Mispricing vs narrative",
        "Position within RWA rotation"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Token supply mechanism",
        "Unlock schedule (next 12 months) — applies to RWA governance tokens",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang (governance tokens)",
        "Token-to-asset relationship clarity"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "AUM scale within sub-category",
        "Institutional / brand quality",
        "Regulatory wrapper quality",
        "Yield/cost spread vs traditional alternative",
        "DeFi composability"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "AUM trend (90d)",
        "Holder count (90d)",
        "Sub-type-specific operational metric",
        "New institutional / large customer onboarding",
        "Integration depth (DeFi protocols accepting / building on this RWA)"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "RABR (primary backing marker)",
        "Annualized $ accrual vs FDV",
        "Trend (90d)"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "Smart contract audit history",
        "Custody Verification Tier (CRITICAL)",
        "Custodian quality",
        "Legal recoverability",
        "Regulatory exposure",
        "Smart contract upgrade governance"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 50-day MA (for governance tokens) OR NAV deviation (for direct asset tokens)",
        "Price vs 200-day MA (governance) OR multi-year NAV consistency (asset tokens)",
        "9e Cowen cycle alignment",
        "9e Pal macro regime",
        "Parent host chain thesis band",
        "Yield/asset price environment vs RWA token economics",
        "Macro-driven sub-type rotation favorability"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder / core team credibility (TradFi side)",
        "Founder / core team credibility (Crypto side)",
        "Foundation / DAO governance health",
        "Insider / team token lock-ups (governance tokens)",
        "Auditor / custodian relationship quality",
        "Multi-year operational delivery"
      ]
    }
  },
  "speculative": {
    "Q1": {
      "label": "Bottleneck / Narrative State",
      "subs": [
        "**Narrative state** (universal)",
        "Narrative durability",
        "Mispricing vs narrative",
        "**Attention velocity** (sub-type specific)"
      ]
    },
    "Q2": {
      "label": "Tokenomics",
      "subs": [
        "Inflation / emission rate (next 12mo)",
        "Unlock schedule (next 90d)",
        "Distribution concentration (top 100 holders)",
        "Insider / team / VC overhang",
        "Supply cap structure"
      ]
    },
    "Q3": {
      "label": "Moat / Network Effect",
      "subs": [
        "Community cohesion",
        "Exchange listing depth",
        "Brand / cultural footprint",
        "**Sub-type-specific moat** (sub-type dependent)"
      ]
    },
    "Q4": {
      "label": "Adoption Intensity",
      "subs": [
        "Active holder count (90d MA)",
        "Holder concentration trend",
        "**Liquidity depth** (DEX + CEX combined)",
        "**Sub-type-specific engagement** (sub-type dependent — see below)"
      ]
    },
    "Q5": {
      "label": "Value Accrual",
      "subs": [
        "Mechanism strength",
        "Annualized $ vs FDV",
        "Trend (90d)"
      ]
    },
    "Q6": {
      "label": "Security & Decentralization",
      "subs": [
        "Smart contract audit history",
        "Mint authority / admin keys",
        "Regulatory exposure",
        "Exchange delisting risk",
        "Custody risk for sub-type"
      ]
    },
    "Q7": {
      "label": "Catalyst",
      "subs": [
        "Highest-scoring catalyst within window"
      ]
    },
    "Q8": {
      "label": "Technicals & Regime Alignment",
      "subs": [
        "Price vs 50-day MA",
        "Price vs 200-day MA",
        "Daily RSI",
        "Volume profile (30d)",
        "9e Cowen cycle alignment",
        "Risk-on / risk-off macro (Pal regime)",
        "ETH/BTC ratio (for alt-cycle confirmation)"
      ]
    },
    "Q9": {
      "label": "Team & Founder Risk",
      "subs": [
        "Founder credibility",
        "Team operational track record",
        "Insider / team token lock-ups",
        "Foundation / treasury health",
        "Prior project history"
      ]
    }
  },
  "btc": {
    "M1": {
      "label": "Cycle Phase",
      "subs": [
        "200WMA position",
        "Cowen log regression band",
        "Cowen Risk Indicator (0–1 composite)"
      ]
    },
    "M2": {
      "label": "Macro Regime",
      "subs": [
        "DXY trend (level + 4-week direction)",
        "US 2-Year yield trend",
        "ISM Manufacturing PMI",
        "Global M2 ROC (when 9e Phase 2 ships)"
      ]
    },
    "M3": {
      "label": "Flows",
      "subs": [
        "ETF 7-day net flows",
        "Stablecoin supply trend (USDT + USDC, 30d)",
        "Sovereign / corporate treasury announcements (90d window)"
      ]
    },
    "M4": {
      "label": "Network Health",
      "subs": [
        "Hash rate (90d trend)",
        "Active addresses (90d MA)",
        "MVRV-Z score",
        "Miner balance / sell pressure"
      ]
    },
    "M5": {
      "label": "Sentiment",
      "subs": [
        "Crypto Fear & Greed Index",
        "Funding rates (perp markets, when 9e Phase 2 ships)",
        "Google Trends \"bitcoin\" (90d relative)"
      ]
    },
    "M6": {
      "label": "Technical & Structural Regime",
      "subs": [
        "Price vs 200-week MA",
        "Weekly RSI",
        "Cycle structure (higher highs / higher lows)",
        "Wrapper / custodian quality (sub-type-dependent)"
      ]
    }
  }
};

// Q5 mechanism dropdown options (post-Migration 0033, 14 values)
const D25_Q5_MECHANISMS = [
  ['fee_burn', 'fee_burn (ETH-style)'],
  ['fee_share', 'fee_share'],
  ['buyback', 'buyback'],
  ['staking_yield', 'staking_yield'],
  ['real_yield_staking', 'real_yield_staking (paid from real fees)'],
  ['burn_and_mint', 'burn_and_mint (BME / tax-burn)'],
  ['buyback_stake', 'buyback_stake'],
  ['direct_asset_claim', 'direct_asset_claim (RWA)'],
  ['required_for_service', 'required_for_service (Infrastructure)'],
  ['dsr_surplus', 'dsr_surplus (stablecoin issuer)'],
  ['governance_with_fee_switch', 'governance_with_fee_switch (proposed not active)'],
  ['governance_only', 'governance_only'],
  ['none', 'none'],
  ['other', 'other'],
];

const D25_HORIZONS = [
  ['never_sell', 'Never-Sell'],
  ['cycle', 'Cycle (3-4yr)'],
  ['multi_year', 'Multi-year (1-3yr)'],
  ['medium', 'Medium (3-12mo)'],
  ['trade', 'Trade (<3mo)'],
  ['tbd', 'TBD'],
];

const D25_BETAS = [
  ['high', 'high'],
  ['medium', 'medium'],
  ['low', 'low'],
  ['inverse', 'inverse'],
  ['reference', 'reference (BTC only)'],
];

const D25_CUSTODY_TIERS = [
  ['', '(none)'],
  ['tier_1', 'Tier 1 (monthly Big-4 OR daily admin by G-SIB)'],
  ['tier_2', 'Tier 2 (quarterly mid-firm)'],
  ['tier_3', 'Tier 3 (annual / none — caps Q6)'],
];

// Universal 6 VETO conditions (Spec 9l §20)
const D25_UNIVERSAL_VETOS = [
  ['unlockCliffOver20Pct', 'Unlock cliff > 20% of float in next 90d'],
  ['activeSecEnforcement', 'Active SEC enforcement / litigation'],
  ['holderConcentrationOver50', 'Validator/holder concentration > 50% one entity'],
  ['exploitUnresolved60d', 'Exchange hack / depeg / governance attack within 60d unresolved'],
  ['founderRug', 'Founder rug / criminal record / disappearance'],
  ['liquidityPrefilterFail', 'Liquidity pre-filter fail (not on Kraken/Coinbase/Binance)'],
];

// ---------- Drafts list view

async function renderCryptoDraftsList() {
  const content = $('#content');
  content.innerHTML = '<div class="empty">loading drafts…</div>';
  let drafts = [];
  try {
    const res = await api('/api/crypto/theses/drafts');
    drafts = res.drafts || [];
  } catch (e) {
    content.innerHTML = `<div class="empty"><div class="loss">drafts load failed: ${escapeHTML(e.message)}</div></div>`;
    return;
  }

  const backBtn = `<button class="btn-ghost" id="d25-back-list">← Back to Theses</button>`;
  const createBtn = `<button class="btn-primary" id="d25-create-new">+ New thesis</button>`;

  let rows = '';
  if (drafts.length === 0) {
    rows = '<tr><td colspan="7" class="dim">No draft theses. Click <strong>+ New thesis</strong> to start one.</td></tr>';
  } else {
    rows = drafts.map(d => `
      <tr>
        <td><strong>${escapeHTML(d.coinSymbol)}</strong></td>
        <td>${escapeHTML(d.coinName)}</td>
        <td><code>${escapeHTML(d.adapterSlug)}</code></td>
        <td>${d.score}/${d.maxScore}</td>
        <td>${escapeHTML(d.holdingHorizon)}</td>
        <td>${escapeHTML(d.btcBeta)}</td>
        <td>
          <button class="btn-ghost d25-edit-draft" data-key="${escapeHTML(d.coinSymbol)}|${escapeHTML(d.version)}">edit</button>
          <button class="btn-ghost d25-delete-draft" data-key="${escapeHTML(d.coinSymbol)}|${escapeHTML(d.version)}">delete</button>
        </td>
      </tr>
    `).join('');
  }

  content.innerHTML = `
    <div class="d25-page">
      <div class="d25-page-head">
        ${backBtn}
        <h2>Draft theses</h2>
        ${createBtn}
      </div>
      <table class="ct-table">
        <thead>
          <tr><th>Symbol</th><th>Name</th><th>Adapter</th><th>Score (preview)</th><th>Horizon</th><th>BTC-β</th><th>Actions</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  $('#d25-back-list').addEventListener('click', () => {
    state.cryptoView = 'list';
    renderCryptoTheses();
  });
  $('#d25-create-new').addEventListener('click', () => {
    state.cryptoView = 'create';
    renderCryptoCreatePage();
  });
  for (const btn of content.querySelectorAll('.d25-edit-draft')) {
    btn.addEventListener('click', () => {
      const [sym, ver] = btn.dataset.key.split('|');
      state.cryptoView = `edit:${sym}:${ver}`;
      renderCryptoEditDraftPage(sym, ver);
    });
  }
  for (const btn of content.querySelectorAll('.d25-delete-draft')) {
    btn.addEventListener('click', async () => {
      const [sym, ver] = btn.dataset.key.split('|');
      if (!confirm(`Delete draft ${sym} v${ver}?`)) return;
      try {
        await api(`/api/crypto/theses/${encodeURIComponent(sym)}/${encodeURIComponent(ver)}`, { method: 'DELETE' });
        renderCryptoDraftsList();
      } catch (e) {
        alert('Delete failed: ' + e.message);
      }
    });
  }
}

// ============================================================
// SC-12 — Crypto locked-thesis MD drop box → parse → pre-fill
// the D25 create form → reconciliation badge → user reviews +
// locks via the existing path. Crypto-only; the manual D25 form
// is unchanged. Parse-confident-or-blank: any pillar whose score
// can't be read is left blank + flagged, never inferred.
// (Handover SC-12 / Crypto Supplement C2–C7.)
// ============================================================

// Adapter display-name (from the MD "Adapter:" line) → form slug.
// NOTE: the MD/registry says "Infrastructure" but the form/API slug is `infra`.
const CRYPTO_ADAPTER_NAME_TO_SLUG = {
  btc: 'btc', bitcoin: 'btc',
  l1: 'l1', l2: 'l2',
  defi: 'defi', depin: 'depin', rwa: 'rwa',
  infrastructure: 'infra', infra: 'infra',
  speculative: 'speculative',
};

const CRYPTO_HORIZON_NAME_TO_SLUG = {
  'never-sell': 'never_sell', 'never sell': 'never_sell',
  'cycle': 'cycle',
  'multi-year': 'multi_year', 'multi year': 'multi_year',
  'medium': 'medium',
  'short': 'trade', 'trade': 'trade',
  'tbd': 'tbd',
};

function cryptoNormalizeAdapterName(name) {
  if (!name) return '';
  return CRYPTO_ADAPTER_NAME_TO_SLUG[name.trim().toLowerCase()] || '';
}

// Best-effort map of a Q5 named-mechanism phrase → the 14-value enum.
// Mechanism does not affect the reconciliation total, so an unmapped value
// is flagged (not guessed) and left for the user to pick.
function cryptoMapQ5Mechanism(text) {
  const t = (text || '').toLowerCase();
  if (!t) return '';
  if (t.includes('buyback') && t.includes('stake')) return 'buyback_stake';
  if (t.includes('buyback')) return 'buyback';
  if (t.includes('real yield') || t.includes('real-yield')) return 'real_yield_staking';
  if (t.includes('burn and mint') || t.includes('burn-and-mint') || t.includes('bme')) return 'burn_and_mint';
  if (t.includes('fee switch') || t.includes('fee-switch')) return 'governance_with_fee_switch';
  if (t.includes('fee share') || t.includes('fee-share')) return 'fee_share';
  if (t.includes('fee burn') || t.includes('fee-burn')) return 'fee_burn';
  if (t.includes('dsr') || t.includes('surplus')) return 'dsr_surplus';
  if (t.includes('direct asset') || t.includes('asset claim')) return 'direct_asset_claim';
  if (t.includes('required for service') || t.includes('required-for-service')) return 'required_for_service';
  if (t.includes('staking yield') || t.includes('staking')) return 'staking_yield';
  if (t.includes('governance')) return 'governance_only';
  if (t.includes('burn')) return 'fee_burn';
  return '';
}

// parseCryptoLockedThesis: pure text → structured parse result.
// Returns {ok:false, error} for non-thesis files (e.g. XVM pre-filter block,
// whose title isn't "… — Locked Thesis vN"). On success returns
// {ok:true, meta, pillarScores, parsedFinalScore, flags}.
function parseCryptoLockedThesis(text) {
  const flags = [];

  // Title: "# <SYMBOL> — <Name> — Locked Thesis v<N>" (em-dashes). This alone
  // rejects pre-filter/disposition records (no "Locked Thesis vN" tail).
  const titleRe = /^#\s+([A-Za-z0-9._-]+)\s+[—-]\s+(.+?)\s+[—-]\s+Locked\s+Thesis\s+v(\d+)\s*$/m;
  const tm = text.match(titleRe);
  if (!tm) {
    return { ok: false, error: 'Not a locked-thesis MD. The title must read "# <SYMBOL> — <Name> — Locked Thesis v<N>". Pre-filter block / disposition records (e.g. XVM) are not ingestible as theses.' };
  }
  const meta = {
    symbol: tm[1].toUpperCase(),
    name: tm[2].trim(),
    version: 'v' + tm[3],
    adapterSlug: '', secondaryAdapterSlug: '', subType: '',
    horizon: '', btcBeta: '', primaryChainSymbol: '',
    q5Mechanism: '', q5MechanismNote: '',
  };

  // Final Score (required) — the raw pillar total we reconcile against.
  const fsm = text.match(/^>\s*\*\*Final Score:\*\*\s*(\d+)\s*\/\s*(\d+)/m);
  if (!fsm) {
    return { ok: false, error: 'No "> **Final Score:** N/M" line found — cannot ingest without a stated score to reconcile against.' };
  }
  const parsedFinalScore = { raw: parseInt(fsm[1], 10), max: parseInt(fsm[2], 10) };

  // Adapter line (+ optional hybrid secondary).
  const adm = text.match(/^>\s*\*\*Adapter:\*\*\s*(.+)$/m);
  if (adm) {
    const line = adm[1];
    const pm = line.match(/^([A-Za-z0-9 ._-]+?)\s*\(`([^`]+)`/);
    if (pm) {
      meta.adapterSlug = cryptoNormalizeAdapterName(pm[1]);
      meta.subType = pm[2].trim();
      if (!meta.adapterSlug) flags.push(`Adapter "${pm[1].trim()}" not recognised — pick the adapter manually.`);
    } else {
      flags.push('Could not parse the Adapter line — set adapter + sub-type manually.');
    }
    const sm = line.match(/\+\s*([A-Za-z0-9 ._-]+?)\s*\(`([^`]+)`[^)]*secondary/i);
    if (sm) {
      meta.secondaryAdapterSlug = cryptoNormalizeAdapterName(sm[1]);
      if (!meta.secondaryAdapterSlug) flags.push(`Secondary (hybrid) adapter "${sm[1].trim()}" not recognised.`);
    }
  } else {
    flags.push('No Adapter line found — set adapter manually.');
  }

  // Holding Horizon.
  const hzm = text.match(/^>\s*\*\*Holding Horizon:\*\*\s*([A-Za-z][A-Za-z -]*?)(?:\s*\(|\s*$|\s+—)/m);
  if (hzm) {
    const key = hzm[1].trim().toLowerCase();
    meta.horizon = CRYPTO_HORIZON_NAME_TO_SLUG[key] || CRYPTO_HORIZON_NAME_TO_SLUG[key.split(/\s+/)[0]] || '';
    if (!meta.horizon) flags.push(`Holding Horizon "${hzm[1].trim()}" not mapped — please set it.`);
  }

  // BTC-Beta.
  const btm = text.match(/^>\s*\*\*BTC-Beta:\*\*\s*([A-Za-z-]+)/m);
  if (btm) {
    const b = btm[1].trim().toLowerCase();
    if (['high', 'medium', 'low', 'inverse', 'reference'].includes(b)) meta.btcBeta = b;
    else flags.push(`BTC-Beta "${btm[1].trim()}" not mapped.`);
  }

  // Parent Chain Thesis → protocol_host / platform_parent driver (primary chain).
  const pcm = text.match(/^>\s*\*\*Parent Chain Thesis:\*\*\s*(.+)$/m);
  if (pcm && !/^none/i.test(pcm[1].trim())) {
    const ppm = pcm[1].match(/([A-Z0-9._-]+)\s+v(\d+)/);
    if (ppm) meta.primaryChainSymbol = ppm[1].toUpperCase();
  }

  // Per-pillar scores from "### Q<n> — …: **<score>**".
  const pillarScores = {};
  const pillarRe = /^###\s+([QM])(\d+)\b.*:\s*\*\*(\d+)\*\*/gm;
  let pmx;
  while ((pmx = pillarRe.exec(text)) !== null) {
    pillarScores[parseInt(pmx[2], 10)] = parseInt(pmx[3], 10);
  }

  // Cross-check / fallback against the Score-derivation table row:
  // "| Score | 2 | 1 | 1 | 2 | 0 | 1 | 2 | 1 | 1 | **11/18** |".
  const dm = text.match(/^\|\s*Score\s*\|([^\n]+?)\|\s*\*\*(\d+)\s*\/\s*\d+\*\*\s*\|/m);
  if (dm) {
    const cells = dm[1].split('|').map(s => s.trim()).filter(s => s !== '');
    cells.forEach((c, i) => {
      const s = parseInt(c, 10);
      const n = i + 1;
      if (!Number.isFinite(s)) return;
      if (pillarScores[n] === undefined) pillarScores[n] = s;
      else if (pillarScores[n] !== s) flags.push(`Q${n}: header score ${pillarScores[n]} ≠ derivation-table score ${s} — using header; please verify.`);
    });
  }

  // Q5 named mechanism + $ figure.
  const q5m = text.match(/\*\*Named mechanism[^:]*:\*\*\s*\*?([^*\n]+?)\*?\s*$/m);
  if (q5m) {
    meta.q5MechanismNote = q5m[1].trim();
    meta.q5Mechanism = cryptoMapQ5Mechanism(q5m[1]);
    if (!meta.q5Mechanism) flags.push('Q5 mechanism — could not map the named mechanism to an enum value; please select.');
  }

  return { ok: true, meta, pillarScores, parsedFinalScore, flags };
}

// Read a dropped/selected file, parse, and (if a thesis) pre-fill the form.
async function handleCryptoThesisFile(file) {
  if (!/\.(md|markdown)$/i.test(file.name) && file.type !== 'text/markdown') {
    alert('Please drop a markdown (.md) locked-thesis file.');
    return;
  }
  let text = '';
  try { text = await file.text(); } catch (e) { alert('Could not read file: ' + e.message); return; }
  const parsed = parseCryptoLockedThesis(text);
  if (!parsed.ok) {
    alert('Not ingestible as a crypto thesis:\n\n' + parsed.error);
    return;
  }
  state.cryptoView = 'create';
  await ingestCryptoThesis(parsed);
}

// Build a D25 draft from the parse result and render the create form pre-filled.
async function ingestCryptoThesis(parsed) {
  let adapters = [];
  try {
    const res = await api('/api/crypto/adapters');
    adapters = (res.adapters || []).filter(a => a.status === 'locked');
  } catch (e) {
    alert('Adapter load failed: ' + e.message);
    return;
  }

  const flags = parsed.flags.slice();
  const m = parsed.meta;
  const draft = d25EmptyDraft();
  draft.symbol = m.symbol;
  draft.version = m.version;
  draft.name = m.name;
  draft.subType = m.subType || '';
  if (m.horizon) draft.horizon = m.horizon;
  if (m.btcBeta) draft.btcBeta = m.btcBeta;
  if (m.primaryChainSymbol) draft.primaryChainSymbol = m.primaryChainSymbol;
  if (m.q5Mechanism) draft.q5Mechanism = m.q5Mechanism;
  if (m.q5MechanismNote) draft.q5MechanismNote = m.q5MechanismNote;

  // Resolve primary adapter against the locked-adapter list.
  let adapterObj = null;
  if (m.adapterSlug) {
    adapterObj = adapters.find(a => a.slug === m.adapterSlug);
    if (adapterObj) draft.adapterSlug = m.adapterSlug;
    else flags.push(`Adapter "${m.adapterSlug}" is not a locked adapter — defaulting to ${draft.adapterSlug}; pick manually.`);
  }
  if (!adapterObj) adapterObj = adapters.find(a => a.slug === draft.adapterSlug) || adapters[0];

  // Secondary (hybrid) adapter — round-trips via payload even without a form control.
  if (m.secondaryAdapterSlug) {
    if (adapters.find(a => a.slug === m.secondaryAdapterSlug)) draft.secondaryAdapterSlug = m.secondaryAdapterSlug;
    else flags.push(`Secondary adapter "${m.secondaryAdapterSlug}" not locked — left unset.`);
  }

  // Express each parsed pillar score through the form's sub-inputs: filling all
  // schema subs with the pillar score deterministically rounds back to it, so the
  // engine reconciles exactly. MD sub-rows don't match the form's sub counts, so a
  // 1:1 sub map isn't safe — the pillar score is the confident parse. Pillars with
  // no parsed score are left blank + flagged (never inferred).
  const pillars = d25PillarsForAdapter(adapterObj);
  draft.subCriteria = {};
  for (const key of Object.keys(pillars)) {
    const n = parseInt(key.replace(/^[QM]/, ''), 10);
    const score = parsed.pillarScores[n];
    const def = pillars[key];
    if (score === undefined || !Number.isFinite(score)) {
      flags.push(`${key}: pillar score not found in the MD — left blank, please complete.`);
      continue;
    }
    draft.subCriteria[key] = new Array(def.subs.length).fill(score);
  }

  await renderCryptoFormPage({ mode: 'create', adapters, initial: draft });
  _d25ParsedFinalScore = { raw: parsed.parsedFinalScore.raw, max: parsed.parsedFinalScore.max };
  d25RenderSummary();
  d25RenderIngestBanner(parsed, flags, draft);
}

// Banner above the form: parse provenance + reconciliation guidance + flags.
function d25RenderIngestBanner(parsed, flags, draft) {
  const layout = document.querySelector('.d25-form-layout');
  if (!layout) return;
  const existing = document.getElementById('d25-ingest-banner');
  if (existing) existing.remove();
  const banner = document.createElement('div');
  banner.id = 'd25-ingest-banner';
  banner.className = 'd25-ingest-banner';
  const hybrid = draft.secondaryAdapterSlug
    ? `<span class="d25-ingest-hybrid">hybrid: + <code>${escapeHTML(draft.secondaryAdapterSlug)}</code> secondary (advisory, will be saved)</span>`
    : '';
  const flagHtml = flags.length
    ? `<div class="d25-ingest-flags"><strong>${flags.length} item${flags.length > 1 ? 's' : ''} to review before lock:</strong><ul>${flags.map(f => `<li>${escapeHTML(f)}</li>`).join('')}</ul></div>`
    : `<div class="d25-ingest-flags ok">✓ All pillars and metadata parsed cleanly — check the reconciliation badge, then lock.</div>`;
  banner.innerHTML = `
    <div class="d25-ingest-head">
      <span class="d25-ingest-title">📥 Pre-filled from <code>${escapeHTML(parsed.meta.symbol)} ${escapeHTML(parsed.meta.version)}</code> locked-thesis MD ${hybrid}</span>
      <span class="dim">Parse-confident-or-blank — review, fix any flags, then lock via the existing button (cascades fire on lock).</span>
    </div>
    ${flagHtml}
  `;
  layout.parentNode.insertBefore(banner, layout);
}

// ---------- Create page

async function renderCryptoCreatePage() {
  let adapters = [];
  try {
    const res = await api('/api/crypto/adapters');
    adapters = (res.adapters || []).filter(a => a.status === 'locked');
  } catch (e) {
    alert('Adapter load failed: ' + e.message);
    return;
  }
  renderCryptoFormPage({
    mode: 'create',
    adapters,
    initial: d25EmptyDraft(),
  });
}

async function renderCryptoEditDraftPage(symbol, version) {
  let adapters = [], thesis = null;
  try {
    const [aRes, tRes] = await Promise.all([
      api('/api/crypto/adapters'),
      api(`/api/crypto/theses/${encodeURIComponent(symbol)}/${encodeURIComponent(version)}`),
    ]);
    adapters = (aRes.adapters || []).filter(a => a.status === 'locked');
    thesis = tRes.thesis;
  } catch (e) {
    alert('Draft load failed: ' + e.message);
    return;
  }
  const initial = d25ThesisToFormState(thesis);
  renderCryptoFormPage({
    mode: 'edit',
    symbol,
    version,
    adapters,
    initial,
  });
}

function d25EmptyDraft() {
  return {
    symbol: '',
    version: 'v1',
    name: '',
    coinGeckoId: '',
    adapterSlug: 'defi',
    subType: '',
    primaryChainSymbol: 'ETH',
    secondaryAdapterSlug: '',
    horizon: 'multi_year',
    btcBeta: 'high',
    subCriteria: {},
    q5Mechanism: 'real_yield_staking',
    q5MechanismNote: '',
    q5AnnualUSD: 0,
    q5FDVUSD: 0,
    q4q5Ryr: null,
    q5PaidRevenueUSD: null,
    q5EmissionsUSD: null,
    networkAgeMonths: null,
    q5Rabr: null,
    q5VerifiedAssetValueUSD: null,
    q5TokenSupplyAtParUSD: null,
    q5AuditDate: '',
    q5Auditor: '',
    q6CustodyTier: '',
    q6CustodyCadence: '',
    q6CustodyJurisdiction: '',
    oracleDependencyParentSymbol: '',
    oracleDependencyParentVersion: 'v1',
    vetoConditions: { adapterSpecificConditions: {}, adapterSpecificNotes: {} },
    q9TeamNote: '',
    catalystDate: '',
    catalystNote: '',
    secondaryTags: [],
    liquidityVenues: [],
    liquidityPassed: true,
    markdownCurrent: '',
    nextReviewDate: '',
  };
}

function d25ThesisToFormState(t) {
  // Best-effort hydration from existing thesis read shape (compound or legacy)
  const f = d25EmptyDraft();
  f.symbol = t.coinSymbol;
  f.version = t.version;
  f.name = t.coinName;
  f.coinGeckoId = t.coingeckoID || '';
  f.adapterSlug = t.adapterSlug;
  f.horizon = t.holdingHorizon;
  f.btcBeta = t.btcBeta;
  f.q5Mechanism = t.q5Mechanism || 'governance_only';
  f.q5AnnualUSD = t.q5AnnualUSD || 0;
  f.q5FDVUSD = t.q5FDVUSD || 0;
  f.q4q5Ryr = t.q4q5Ryr ?? null;
  f.q5PaidRevenueUSD = t.q5PaidRevenueUSD ?? null;
  f.q5EmissionsUSD = t.q5EmissionsUSD ?? null;
  f.networkAgeMonths = t.networkAgeMonths ?? null;
  f.q5Rabr = t.q5Rabr ?? null;
  f.q5VerifiedAssetValueUSD = t.q5VerifiedAssetValueUSD ?? null;
  f.q5TokenSupplyAtParUSD = t.q5TokenSupplyAtParUSD ?? null;
  f.q5AuditDate = t.q5AuditDate || '';
  f.q5Auditor = t.q5Auditor || '';
  f.q6CustodyTier = t.q6CustodyTier || '';
  f.q6CustodyCadence = t.q6CustodyCadence || '';
  f.q6CustodyJurisdiction = t.q6CustodyJurisdiction || '';
  f.q9TeamNote = t.q9TeamNote || '';
  f.catalystDate = t.catalystDate || '';
  f.catalystNote = t.catalystNote || '';
  f.liquidityVenues = t.liquidityVenues || [];
  f.markdownCurrent = t.markdownCurrent || '';
  f.parentSymbol = t.parentSymbol || '';
  // Sub-criteria — only available for D25-authored compound shape; legacy fixtures don't expose subs via this endpoint
  // (They're not editable via D25 anyway — locked.)
  return f;
}

// ---------- Form page (shared by create + edit)

let _d25FormState = null;
let _d25Adapters = [];
let _d25LockedTheses = null;
// SC-12: when an MD is ingested, this holds the parsed Final Score so the live
// summary can show a reconciliation badge (computed total vs parsed). Null for
// the plain manual create/edit flow.
let _d25ParsedFinalScore = null;

async function renderCryptoFormPage({ mode, symbol, version, adapters, initial }) {
  _d25FormState = JSON.parse(JSON.stringify(initial)); // deep clone
  _d25Adapters = adapters;
  _d25ParsedFinalScore = null; // cleared for manual flow; ingest re-sets it after render
  const _staleBanner = document.getElementById('d25-ingest-banner');
  if (_staleBanner) _staleBanner.remove();
  // Cache locked theses for cascade dropdown (Infrastructure only)
  try {
    const r = await api('/api/crypto/theses');
    _d25LockedTheses = (r.theses || []).filter(t => t.status === 'locked' || t.status === 'needs-review');
  } catch (_) {
    _d25LockedTheses = [];
  }

  const content = $('#content');
  content.innerHTML = `
    <div class="d25-page">
      <div class="d25-page-head">
        <button class="btn-ghost" id="d25-back">← Back</button>
        <h2>${mode === 'create' ? 'Create new thesis' : `Edit draft — ${escapeHTML(symbol)} v${escapeHTML(version)}`}</h2>
        <div class="d25-actions">
          ${mode === 'create' ? '' : `<button class="btn-ghost" id="d25-delete">delete</button>`}
          <button class="btn-ghost" id="d25-save">save draft</button>
          <button class="btn-primary" id="d25-lock">lock thesis</button>
        </div>
      </div>
      <div class="d25-form-layout">
        <div class="d25-form-main" id="d25-form-main"></div>
        <aside class="d25-summary-pane" id="d25-summary-pane"></aside>
      </div>
    </div>
  `;

  $('#d25-back').addEventListener('click', () => {
    if (mode === 'edit') {
      state.cryptoView = 'drafts';
      renderCryptoDraftsList();
    } else {
      state.cryptoView = 'list';
      renderCryptoTheses();
    }
  });

  $('#d25-save').addEventListener('click', () => d25SaveDraft(mode, symbol, version));
  $('#d25-lock').addEventListener('click', () => d25LockDraft(mode, symbol, version));

  const delBtn = document.getElementById('d25-delete');
  if (delBtn) {
    delBtn.addEventListener('click', async () => {
      if (!confirm(`Delete draft ${symbol} v${version}?`)) return;
      try {
        await api(`/api/crypto/theses/${encodeURIComponent(symbol)}/${encodeURIComponent(version)}`, { method: 'DELETE' });
        state.cryptoView = 'drafts';
        renderCryptoDraftsList();
      } catch (e) { alert('Delete failed: ' + e.message); }
    });
  }

  d25RenderForm();
  d25RenderSummary();
}

function d25CurrentAdapter() {
  return _d25Adapters.find(a => a.slug === _d25FormState.adapterSlug);
}

// d25PillarsForAdapter returns the per-pillar schema for the given adapter,
// preferring D25_SCHEMA_BY_ADAPTER (canonical labels extracted from adapter
// MDs) and falling back to the generic D25_SCHEMA when adapter not mapped.
function d25PillarsForAdapter(adapter) {
  const sc = adapter?.scorecardType || 'alt_18';
  if (adapter?.slug && D25_SCHEMA_BY_ADAPTER[adapter.slug]) {
    return D25_SCHEMA_BY_ADAPTER[adapter.slug];
  }
  return D25_SCHEMA[sc] || D25_SCHEMA.alt_18;
}

function d25RenderForm() {
  const f = _d25FormState;
  const adapter = d25CurrentAdapter();
  const scorecardType = adapter?.scorecardType || 'alt_18';
  const pillars = d25PillarsForAdapter(adapter);

  const pillarBlocks = Object.entries(pillars).map(([key, def]) => {
    const subs = f.subCriteria[key] || new Array(def.subs.length).fill(0);
    return d25RenderPillarBlock(key, def, subs);
  }).join('');

  let adapterSpecific = '';
  if (adapter?.adapterType === 'depin') {
    adapterSpecific = d25RenderDepinSection(f);
  } else if (adapter?.adapterType === 'rwa') {
    adapterSpecific = d25RenderRwaSection(f);
  }

  // Forward cascade declaration (DeFi/Speculative only)
  let cascadeBlock = '';
  if (adapter?.adapterType === 'defi' || adapter?.adapterType === 'speculative') {
    const infraTheses = (_d25LockedTheses || []).filter(t => t.adapterSlug === 'infra');
    const opts = ['<option value="">— none —</option>']
      .concat(infraTheses.map(t => `<option value="${escapeHTML(t.coinSymbol)}" ${f.oracleDependencyParentSymbol === t.coinSymbol ? 'selected' : ''}>${escapeHTML(t.coinSymbol)} v${escapeHTML(t.version)} — ${escapeHTML(t.coinName)} (${escapeHTML(t.band)})</option>`))
      .join('');
    cascadeBlock = `
      <section class="d25-section">
        <h3>Forward cascade declaration (Decision 5)</h3>
        <p class="dim">Optional. Selecting an Infrastructure parent creates a forward <code>oracle_dependency</code> moderate cascade row on lock per Infrastructure adapter §3 bidirectional design.</p>
        <label class="d25-field">
          <span>Oracle / Infrastructure dependency parent</span>
          <select id="d25-oracle-parent">${opts}</select>
        </label>
      </section>
    `;
  }

  // VETO checklist
  const vetoRows = D25_UNIVERSAL_VETOS.map(([key, label]) => {
    const on = !!f.vetoConditions[key];
    const noteField = key + 'Note';
    const noteValue = f.vetoConditions[noteField] || '';
    return `
      <div class="d25-veto-row">
        <label class="d25-veto-check">
          <input type="checkbox" data-veto="${key}" ${on ? 'checked' : ''}>
          <span>${escapeHTML(label)}</span>
        </label>
        <input type="text" class="d25-veto-note" data-veto-note="${noteField}" placeholder="note (optional)" value="${escapeHTML(noteValue)}" ${on ? '' : 'disabled'}>
      </div>
    `;
  }).join('');

  const mechanismOpts = D25_Q5_MECHANISMS.map(([v, label]) =>
    `<option value="${v}" ${f.q5Mechanism === v ? 'selected' : ''}>${escapeHTML(label)}</option>`
  ).join('');
  const horizonOpts = D25_HORIZONS.map(([v, label]) =>
    `<option value="${v}" ${f.horizon === v ? 'selected' : ''}>${escapeHTML(label)}</option>`
  ).join('');
  const betaOpts = D25_BETAS.map(([v, label]) =>
    `<option value="${v}" ${f.btcBeta === v ? 'selected' : ''}>${escapeHTML(label)}</option>`
  ).join('');
  const adapterOpts = _d25Adapters.map(a =>
    `<option value="${escapeHTML(a.slug)}" ${f.adapterSlug === a.slug ? 'selected' : ''}>${escapeHTML(a.slug)} (${escapeHTML(a.scorecardType)})</option>`
  ).join('');

  const main = $('#d25-form-main');
  main.innerHTML = `
    <section class="d25-section">
      <h3>1. Identity</h3>
      <div class="d25-grid-2">
        <label class="d25-field">
          <span>Symbol *</span>
          <input type="text" id="d25-symbol" value="${escapeHTML(f.symbol)}" placeholder="BTC, ETH, etc." style="text-transform:uppercase">
        </label>
        <label class="d25-field">
          <span>Version</span>
          <input type="text" id="d25-version" value="${escapeHTML(f.version)}" placeholder="v1">
        </label>
        <label class="d25-field d25-field-full">
          <span>Name *</span>
          <input type="text" id="d25-name" value="${escapeHTML(f.name)}">
        </label>
        <label class="d25-field">
          <span>CoinGecko ID</span>
          <input type="text" id="d25-coingecko" value="${escapeHTML(f.coinGeckoId)}">
        </label>
        <label class="d25-field">
          <span>Adapter *</span>
          <select id="d25-adapter">${adapterOpts}</select>
        </label>
        <label class="d25-field">
          <span>Sub-type</span>
          <input type="text" id="d25-subtype" value="${escapeHTML(f.subType)}" placeholder="lending, oracle, hp-l1, etc.">
        </label>
        <label class="d25-field">
          <span>Primary chain</span>
          <input type="text" id="d25-primary-chain" value="${escapeHTML(f.primaryChainSymbol)}" placeholder="ETH, SOL, BTC; for protocol_host cascade">
        </label>
        <label class="d25-field">
          <span>Horizon *</span>
          <select id="d25-horizon">${horizonOpts}</select>
        </label>
        <label class="d25-field">
          <span>BTC-β *</span>
          <select id="d25-beta">${betaOpts}</select>
        </label>
      </div>
    </section>

    <section class="d25-section">
      <h3>2. Pillar scoring <span class="dim">(v0.5 + v0.5.1 #4 tie-break LOCKED — round DOWN on 0.5/1.5)</span></h3>
      ${pillarBlocks}
    </section>

    <section class="d25-section">
      <h3>3. Q5 mechanism + quantification</h3>
      <div class="d25-grid-2">
        <label class="d25-field d25-field-full">
          <span>Mechanism *</span>
          <select id="d25-q5-mech">${mechanismOpts}</select>
        </label>
        <label class="d25-field">
          <span>Annualized $ to holders</span>
          <input type="number" step="any" id="d25-q5-annual" value="${f.q5AnnualUSD}">
        </label>
        <label class="d25-field">
          <span>FDV (USD)</span>
          <input type="number" step="any" id="d25-q5-fdv" value="${f.q5FDVUSD}">
        </label>
        <label class="d25-field d25-field-full">
          <span>Mechanism note</span>
          <textarea id="d25-q5-note" rows="2">${escapeHTML(f.q5MechanismNote)}</textarea>
        </label>
      </div>
    </section>

    ${adapterSpecific}

    ${cascadeBlock}

    <section class="d25-section">
      <h3>${cascadeBlock ? '5' : '4'}. VETO conditions <span class="dim">(any checked → band forced to Exit per Spec 9l §20)</span></h3>
      ${vetoRows}
    </section>

    <section class="d25-section">
      <h3>${cascadeBlock ? '6' : '5'}. Q9 + catalyst + body</h3>
      <label class="d25-field d25-field-full">
        <span>Q9 team note</span>
        <textarea id="d25-q9-note" rows="3">${escapeHTML(f.q9TeamNote)}</textarea>
      </label>
      <label class="d25-field d25-field-full">
        <span>Catalyst note</span>
        <textarea id="d25-catalyst-note" rows="2">${escapeHTML(f.catalystNote)}</textarea>
      </label>
      <label class="d25-field d25-field-full">
        <span>Liquidity venues (comma-separated)</span>
        <input type="text" id="d25-venues" value="${escapeHTML((f.liquidityVenues || []).join(', '))}" placeholder="kraken, coinbase, binance">
      </label>
      <label class="d25-field d25-field-full">
        <span>Markdown body</span>
        <textarea id="d25-markdown" rows="10" placeholder="# Thesis body in markdown…">${escapeHTML(f.markdownCurrent)}</textarea>
      </label>
      <label class="d25-field">
        <span>Next review date</span>
        <input type="date" id="d25-next-review" value="${escapeHTML(f.nextReviewDate)}">
      </label>
    </section>
  `;

  d25WireFormInputs();
}

function d25RenderPillarBlock(key, def, subs) {
  const segments = def.subs.map((label, i) => `
    <div class="d25-sub-row">
      <span class="d25-sub-label">${escapeHTML(label)}</span>
      <div class="d25-seg-control">
        ${[0, 1, 2].map(v => `
          <label class="d25-seg-opt ${subs[i] === v ? 'active' : ''}">
            <input type="radio" name="d25-${key}-${i}" data-pillar="${key}" data-sub-index="${i}" value="${v}" ${subs[i] === v ? 'checked' : ''}>
            ${v}
          </label>
        `).join('')}
      </div>
    </div>
  `).join('');
  return `
    <div class="d25-pillar-block" data-pillar-key="${key}">
      <div class="d25-pillar-head">
        <h4>${key}: ${escapeHTML(def.label)}</h4>
        <span class="d25-pillar-score" id="d25-pillar-${key}-score">—</span>
      </div>
      ${segments}
      <div class="d25-math-line" id="d25-pillar-${key}-math"></div>
    </div>
  `;
}

function d25RenderDepinSection(f) {
  return `
    <section class="d25-section">
      <h3>4. DePIN mandatory fields <span class="dim">(RYR per DePIN adapter §3)</span></h3>
      <div class="d25-grid-2">
        <label class="d25-field">
          <span>RYR (q4q5Ryr) — paid revenue / emissions</span>
          <input type="number" step="any" id="d25-ryr" value="${f.q4q5Ryr ?? ''}">
        </label>
        <label class="d25-field">
          <span>Network age (months)</span>
          <input type="number" id="d25-age" value="${f.networkAgeMonths ?? ''}">
        </label>
        <label class="d25-field">
          <span>Paid revenue (USD, 90d annualized)</span>
          <input type="number" step="any" id="d25-paid-rev" value="${f.q5PaidRevenueUSD ?? ''}">
        </label>
        <label class="d25-field">
          <span>Emissions (USD, 90d annualized at spot)</span>
          <input type="number" step="any" id="d25-emissions" value="${f.q5EmissionsUSD ?? ''}">
        </label>
      </div>
      <p class="dim">Pre-revenue DePIN protocols: enter <strong>0</strong> for paid revenue (meaningful data). Leaving blank rejects lock.</p>
    </section>
  `;
}

function d25RenderRwaSection(f) {
  const tierOpts = D25_CUSTODY_TIERS.map(([v, label]) =>
    `<option value="${v}" ${f.q6CustodyTier === v ? 'selected' : ''}>${escapeHTML(label)}</option>`
  ).join('');
  return `
    <section class="d25-section">
      <h3>4a. RWA RABR mandatory fields <span class="dim">(per RWA adapter §3)</span></h3>
      <div class="d25-grid-2">
        <label class="d25-field">
          <span>RABR (q5Rabr) — verified value / supply at par</span>
          <input type="number" step="any" id="d25-rabr" value="${f.q5Rabr ?? ''}">
        </label>
        <label class="d25-field">
          <span>Audit date</span>
          <input type="date" id="d25-audit-date" value="${escapeHTML(f.q5AuditDate)}">
        </label>
        <label class="d25-field">
          <span>Verified asset value (USD)</span>
          <input type="number" step="any" id="d25-vav" value="${f.q5VerifiedAssetValueUSD ?? ''}">
        </label>
        <label class="d25-field">
          <span>Token supply at par (USD)</span>
          <input type="number" step="any" id="d25-supply-par" value="${f.q5TokenSupplyAtParUSD ?? ''}">
        </label>
        <label class="d25-field d25-field-full">
          <span>Auditor</span>
          <input type="text" id="d25-auditor" value="${escapeHTML(f.q5Auditor)}" placeholder="e.g. BDO, Mazars, Deloitte">
        </label>
      </div>
    </section>
    <section class="d25-section">
      <h3>4b. RWA Custody Verification Tier <span class="dim">(per RWA adapter §3)</span></h3>
      <div class="d25-grid-2">
        <label class="d25-field">
          <span>Custody Tier *</span>
          <select id="d25-custody-tier">${tierOpts}</select>
        </label>
        <label class="d25-field">
          <span>Cadence</span>
          <input type="text" id="d25-custody-cadence" value="${escapeHTML(f.q6CustodyCadence)}" placeholder="monthly / quarterly / annual / none">
        </label>
        <label class="d25-field d25-field-full">
          <span>Jurisdiction</span>
          <input type="text" id="d25-custody-jurisdiction" value="${escapeHTML(f.q6CustodyJurisdiction)}" placeholder="US / EU / Cayman / etc.">
        </label>
      </div>
      ${f.q6CustodyTier === 'tier_3' ? '<p class="d25-warning">⚠ Tier 3 custody structurally caps Q6 sub-criterion 1 below Strong Conviction band-eligible levels (RWA adapter §3 soft warning — does not block lock).</p>' : ''}
    </section>
  `;
}

function d25WireFormInputs() {
  const set = (id, getter) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => { getter(el); d25RecomputeAndRender(); });
  };

  set('d25-symbol', (e) => _d25FormState.symbol = e.value.toUpperCase());
  set('d25-version', (e) => _d25FormState.version = e.value);
  set('d25-name', (e) => _d25FormState.name = e.value);
  set('d25-coingecko', (e) => _d25FormState.coinGeckoId = e.value);
  set('d25-subtype', (e) => _d25FormState.subType = e.value);
  set('d25-primary-chain', (e) => _d25FormState.primaryChainSymbol = e.value.toUpperCase());
  set('d25-q5-annual', (e) => _d25FormState.q5AnnualUSD = parseFloat(e.value) || 0);
  set('d25-q5-fdv', (e) => _d25FormState.q5FDVUSD = parseFloat(e.value) || 0);
  set('d25-q5-note', (e) => _d25FormState.q5MechanismNote = e.value);
  set('d25-q9-note', (e) => _d25FormState.q9TeamNote = e.value);
  set('d25-catalyst-note', (e) => _d25FormState.catalystNote = e.value);
  set('d25-venues', (e) => _d25FormState.liquidityVenues = e.value.split(',').map(s => s.trim()).filter(s => s));
  set('d25-markdown', (e) => _d25FormState.markdownCurrent = e.value);
  set('d25-next-review', (e) => _d25FormState.nextReviewDate = e.value);

  // dropdowns (use change so adapter switch can re-render the whole form)
  const adapterSel = document.getElementById('d25-adapter');
  if (adapterSel) adapterSel.addEventListener('change', () => {
    _d25FormState.adapterSlug = adapterSel.value;
    _d25FormState.subCriteria = {}; // reset; pillar sizes can differ
    d25RenderForm();
    d25RenderSummary();
  });
  const horizonSel = document.getElementById('d25-horizon');
  if (horizonSel) horizonSel.addEventListener('change', () => { _d25FormState.horizon = horizonSel.value; });
  const betaSel = document.getElementById('d25-beta');
  if (betaSel) betaSel.addEventListener('change', () => { _d25FormState.btcBeta = betaSel.value; });
  const mechSel = document.getElementById('d25-q5-mech');
  if (mechSel) mechSel.addEventListener('change', () => { _d25FormState.q5Mechanism = mechSel.value; });

  // DePIN fields
  const depinSetNum = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => {
      _d25FormState[key] = el.value === '' ? null : parseFloat(el.value);
      d25RenderSummary();
    });
  };
  depinSetNum('d25-ryr', 'q4q5Ryr');
  depinSetNum('d25-age', 'networkAgeMonths');
  depinSetNum('d25-paid-rev', 'q5PaidRevenueUSD');
  depinSetNum('d25-emissions', 'q5EmissionsUSD');

  // RWA fields
  depinSetNum('d25-rabr', 'q5Rabr');
  depinSetNum('d25-vav', 'q5VerifiedAssetValueUSD');
  depinSetNum('d25-supply-par', 'q5TokenSupplyAtParUSD');
  const setVal = (id, key) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => { _d25FormState[key] = el.value; });
  };
  setVal('d25-audit-date', 'q5AuditDate');
  setVal('d25-auditor', 'q5Auditor');
  setVal('d25-custody-cadence', 'q6CustodyCadence');
  setVal('d25-custody-jurisdiction', 'q6CustodyJurisdiction');
  const tierSel = document.getElementById('d25-custody-tier');
  if (tierSel) tierSel.addEventListener('change', () => {
    _d25FormState.q6CustodyTier = tierSel.value;
    d25RenderForm(); // re-render to surface tier_3 soft warning
    d25RenderSummary();
  });

  // Cascade
  const oracleSel = document.getElementById('d25-oracle-parent');
  if (oracleSel) oracleSel.addEventListener('change', () => {
    _d25FormState.oracleDependencyParentSymbol = oracleSel.value;
  });

  // VETO checkboxes
  for (const cb of document.querySelectorAll('input[data-veto]')) {
    cb.addEventListener('change', () => {
      const key = cb.dataset.veto;
      _d25FormState.vetoConditions[key] = cb.checked;
      // Enable/disable note input
      const noteInput = document.querySelector(`input[data-veto-note="${key}Note"]`);
      if (noteInput) noteInput.disabled = !cb.checked;
      d25RenderSummary();
    });
  }
  for (const ni of document.querySelectorAll('input[data-veto-note]')) {
    ni.addEventListener('input', () => {
      const key = ni.dataset.vetoNote;
      _d25FormState.vetoConditions[key] = ni.value;
    });
  }

  // Pillar radio buttons
  for (const radio of document.querySelectorAll('input[data-pillar]')) {
    radio.addEventListener('change', () => {
      const k = radio.dataset.pillar;
      const idx = parseInt(radio.dataset.subIndex, 10);
      const val = parseInt(radio.value, 10);
      if (!_d25FormState.subCriteria[k]) {
        const adapter = d25CurrentAdapter();
        const def = d25PillarsForAdapter(adapter)[k];
        _d25FormState.subCriteria[k] = new Array(def.subs.length).fill(0);
      }
      _d25FormState.subCriteria[k][idx] = val;
      d25RecomputeAndRender();
    });
  }
}

function d25RecomputeAndRender() {
  const adapter = d25CurrentAdapter();
  const sc = adapter?.scorecardType || 'alt_18';
  const pillars = d25PillarsForAdapter(adapter);
  for (const [key, def] of Object.entries(pillars)) {
    const subs = _d25FormState.subCriteria[key] || new Array(def.subs.length).fill(0);
    const score = d25ComputePillarScore(subs);
    const scoreEl = document.getElementById(`d25-pillar-${key}-score`);
    if (scoreEl) scoreEl.textContent = `${score}/2`;
    const mathEl = document.getElementById(`d25-pillar-${key}-math`);
    if (mathEl) mathEl.innerHTML = d25MathAnnotation(subs);
    // Active segment styling
    for (let i = 0; i < def.subs.length; i++) {
      for (const v of [0, 1, 2]) {
        const opt = document.querySelector(`input[name="d25-${key}-${i}"][value="${v}"]`);
        if (opt) {
          const lbl = opt.closest('.d25-seg-opt');
          if (lbl) lbl.classList.toggle('active', subs[i] === v);
        }
      }
    }
  }
  d25RenderSummary();
}

function d25MathAnnotation(subs) {
  if (!subs || subs.length === 0) return '<span class="dim">no sub-criteria scored yet</span>';
  const sum = subs.reduce((a, b) => a + b, 0);
  const avg = sum / subs.length;
  const zeros = subs.filter(s => s === 0).length;
  const lowOnes = subs.filter(s => s <= 1).length;
  let rule = '';
  if (zeros > 0) rule = 'any sub-criterion = 0, round <strong>DOWN</strong>';
  else if (subs.length >= 5 && lowOnes >= 2) rule = `${lowOnes} sub-criteria ≤ 1 in ${subs.length}-pillar, round <strong>DOWN</strong>`;
  else if (avg === 0.5 || avg === 1.5) rule = `exact tie (avg ${avg}), v0.5.1 #4 round <strong>DOWN</strong>`;
  else rule = `round to nearest`;
  const result = d25ComputePillarScore(subs);
  return `<span class="dim">Sub-criteria [${subs.join(', ')}] → avg ${avg.toFixed(2)} → ${rule} → pillar = <strong>${result}</strong></span>`;
}

function d25RenderSummary() {
  const f = _d25FormState;
  const adapter = d25CurrentAdapter();
  const sc = adapter?.scorecardType || 'alt_18';
  const pillars = d25PillarsForAdapter(adapter);

  const scores = {};
  for (const key of Object.keys(pillars)) {
    const subs = f.subCriteria[key] || [];
    if (subs.length > 0) scores[key] = d25ComputePillarScore(subs);
  }

  const result = d25ComputeRawAndFinalBand(scores, sc);
  const maxScore = sc === 'monetary_12' ? 12 : 18;

  // VETO check
  const triggeredVetos = D25_UNIVERSAL_VETOS.filter(([k]) => f.vetoConditions[k]);
  const vetoActive = triggeredVetos.length > 0;
  const finalBand = vetoActive ? 'exit' : result.finalBand;

  const bandPill = (b) => `<span class="ct-band ct-band-${b}">${b}</span>`;
  const ppgIndicator = result.ppgCapApplied
    ? `<span class="loss">⚠ FAIL</span> <span class="dim">(${result.ppgFailedGates.join(', ')})</span>`
    : '<span class="ok">✓ PASS</span>';
  const vetoIndicator = vetoActive
    ? `<span class="loss">🛑 TRIGGERED</span> (${triggeredVetos.map(v => v[0]).join(', ')})`
    : '<span class="ok">clean</span>';

  const reconRow = d25ReconRowHTML(result.total);

  const pane = $('#d25-summary-pane');
  pane.innerHTML = `
    <div class="d25-summary-card">
      <h3>Live preview</h3>
      <div class="d25-summary-row">
        <span>Symbol</span>
        <strong>${escapeHTML(f.symbol || '—')} v${escapeHTML(f.version || 'v1')}</strong>
      </div>
      <div class="d25-summary-row">
        <span>Adapter</span>
        <code>${escapeHTML(f.adapterSlug)}</code> (${escapeHTML(sc)})
      </div>
      <div class="d25-summary-row">
        <span>Raw total</span>
        <strong>${result.total}/${maxScore}</strong>
      </div>
      <div class="d25-summary-row">
        <span>Raw band</span>
        ${bandPill(result.rawBand)}
      </div>
      <div class="d25-summary-row">
        <span>PPG</span>
        ${ppgIndicator}
      </div>
      <div class="d25-summary-row">
        <span>VETO</span>
        ${vetoIndicator}
      </div>
      <div class="d25-summary-row d25-summary-final">
        <span>Final band</span>
        ${bandPill(finalBand)}
        ${vetoActive ? '<span class="dim"> (VETO override)</span>' : (result.ppgCapApplied ? '<span class="dim"> (PPG cap)</span>' : '')}
      </div>
      ${reconRow}
      ${vetoActive ? '<p class="d25-veto-banner">🛑 VETO will trigger — band forced to Exit on lock regardless of pillar math.</p>' : ''}
    </div>
  `;
}

// SC-12 reconciliation badge — only shown after an MD ingest. Compares the live
// engine's raw total against the Final Score parsed from the MD.
function d25ReconRowHTML(computedTotal) {
  if (!_d25ParsedFinalScore) return '';
  const stated = _d25ParsedFinalScore.raw;
  const ok = computedTotal === stated;
  const body = ok
    ? `✓ ${computedTotal}/${_d25ParsedFinalScore.max} matches parsed Final Score`
    : `✗ parsed ${stated}, form computes ${computedTotal} (Δ ${computedTotal - stated > 0 ? '+' : ''}${computedTotal - stated}) — check sub-scores`;
  return `<div class="d25-summary-row d25-recon-row">
        <span>Reconciliation</span>
        <span class="d25-recon-badge ${ok ? 'ok' : 'err'}">${body}</span>
      </div>`;
}

// ---------- Save + Lock actions

function d25BuildPayload(f) {
  const adapter = d25CurrentAdapter();
  const sc = adapter?.scorecardType || 'alt_18';
  // Normalize sub-criteria keys to lowercase for API contract; backend normalizes to uppercase for storage
  const subCriteria = {};
  for (const k in f.subCriteria) subCriteria[k.toLowerCase()] = f.subCriteria[k];

  const payload = {
    symbol: f.symbol,
    version: f.version || 'v1',
    name: f.name,
    coinGeckoId: f.coinGeckoId || undefined,
    adapterSlug: f.adapterSlug,
    secondaryAdapterSlug: f.secondaryAdapterSlug || undefined,
    subType: f.subType || undefined,
    primaryChainSymbol: f.primaryChainSymbol || undefined,
    horizon: f.horizon,
    btcBeta: f.btcBeta,
    subCriteria,
    q5Mechanism: f.q5Mechanism,
    q5MechanismNote: f.q5MechanismNote || undefined,
    q5AnnualUSD: f.q5AnnualUSD || undefined,
    q5FDVUSD: f.q5FDVUSD || undefined,
    vetoConditions: d25BuildVetoPayload(f),
    q9TeamNote: f.q9TeamNote || undefined,
    catalystDate: f.catalystDate || undefined,
    catalystNote: f.catalystNote || undefined,
    liquidityVenues: f.liquidityVenues || [],
    liquidityPassed: f.liquidityPassed === false ? false : true,
    markdownCurrent: f.markdownCurrent || '',
    nextReviewDate: f.nextReviewDate || undefined,
  };
  // DePIN fields
  if (adapter?.adapterType === 'depin') {
    payload.q4q5Ryr = f.q4q5Ryr;
    payload.q5PaidRevenueUSD = f.q5PaidRevenueUSD;
    payload.q5EmissionsUSD = f.q5EmissionsUSD;
    payload.networkAgeMonths = f.networkAgeMonths;
  }
  // RWA fields
  if (adapter?.adapterType === 'rwa') {
    payload.q5Rabr = f.q5Rabr;
    payload.q5VerifiedAssetValueUSD = f.q5VerifiedAssetValueUSD;
    payload.q5TokenSupplyAtParUSD = f.q5TokenSupplyAtParUSD;
    payload.q5AuditDate = f.q5AuditDate || undefined;
    payload.q5Auditor = f.q5Auditor || undefined;
    payload.q6CustodyTier = f.q6CustodyTier || undefined;
    payload.q6CustodyCadence = f.q6CustodyCadence || undefined;
    payload.q6CustodyJurisdiction = f.q6CustodyJurisdiction || undefined;
  }
  // Forward cascade
  if (f.oracleDependencyParentSymbol) {
    payload.oracleDependencyParentSymbol = f.oracleDependencyParentSymbol;
    payload.oracleDependencyParentVersion = f.oracleDependencyParentVersion || 'v1';
  }
  // Drop undefined
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];
  return payload;
}

function d25BuildVetoPayload(f) {
  const vc = f.vetoConditions || {};
  const out = {
    unlockCliffOver20Pct: !!vc.unlockCliffOver20Pct,
    activeSecEnforcement: !!vc.activeSecEnforcement,
    holderConcentrationOver50: !!vc.holderConcentrationOver50,
    exploitUnresolved60d: !!vc.exploitUnresolved60d,
    founderRug: !!vc.founderRug,
    liquidityPrefilterFail: !!vc.liquidityPrefilterFail,
  };
  if (vc.unlockCliffOver20PctNote) out.unlockCliffNote = vc.unlockCliffOver20PctNote;
  if (vc.activeSecEnforcementNote) out.activeSecEnforcementNote = vc.activeSecEnforcementNote;
  if (vc.holderConcentrationOver50Note) out.holderConcentrationNote = vc.holderConcentrationOver50Note;
  if (vc.exploitUnresolved60dNote) out.exploitUnresolved60dNote = vc.exploitUnresolved60dNote;
  if (vc.founderRugNote) out.founderRugNote = vc.founderRugNote;
  if (vc.liquidityPrefilterFailNote) out.liquidityPrefilterFailNote = vc.liquidityPrefilterFailNote;
  return out;
}

async function d25SaveDraft(mode, symbol, version) {
  const f = _d25FormState;
  if (!f.symbol || !f.name) {
    alert('Symbol and Name are required.');
    return;
  }
  const payload = d25BuildPayload(f);
  try {
    if (mode === 'create') {
      const res = await api('/api/crypto/theses', { method: 'POST', body: JSON.stringify(payload) });
      alert(`Draft created: ${res.thesisId || res.symbol}`);
      state.cryptoView = 'drafts';
      renderCryptoDraftsList();
    } else {
      await api(`/api/crypto/theses/${encodeURIComponent(symbol)}/${encodeURIComponent(version)}`, {
        method: 'PUT', body: JSON.stringify(payload),
      });
      alert('Draft saved.');
    }
  } catch (e) {
    alert('Save failed: ' + e.message);
  }
}

async function d25LockDraft(mode, symbol, version) {
  // First save (so latest field state is persisted), then lock.
  d25ClearAllFieldErrors();
  const f = _d25FormState;
  if (!f.symbol || !f.name) {
    if (!f.symbol) d25ShowFieldError('d25-symbol', 'Symbol is required.');
    if (!f.name) d25ShowFieldError('d25-name', 'Name is required.');
    return;
  }
  const payload = d25BuildPayload(f);
  try {
    let sym, ver;
    if (mode === 'create') {
      const res = await api('/api/crypto/theses', { method: 'POST', body: JSON.stringify(payload) });
      sym = f.symbol;
      ver = f.version || 'v1';
    } else {
      await api(`/api/crypto/theses/${encodeURIComponent(symbol)}/${encodeURIComponent(version)}`, {
        method: 'PUT', body: JSON.stringify(payload),
      });
      sym = symbol;
      ver = version;
    }
    const lockRes = await api(`/api/crypto/theses/${encodeURIComponent(sym)}/${encodeURIComponent(ver)}/lock`, {
      method: 'POST',
    });
    const r = lockRes.locked;
    alert(`Locked: ${r.symbol} v${r.version}\nTotal: ${r.total}/${r.maxScore}\nRaw band: ${r.rawBand}\nFinal band: ${r.finalBand}${r.ppgCapApplied ? ' (PPG cap)' : ''}${r.vetoTriggered ? ' (VETO → Exit)' : ''}\nCascade rows: ${(r.cascadeRowsCreated || []).join('; ') || 'none'}`);
    state.cryptoView = 'list';
    renderCryptoTheses();
  } catch (e) {
    d25SurfaceLockError(e.message || String(e));
  }
}

// ---------- D25 inline error rendering (P2.AC9 polish)

// Map backend field names → DOM input IDs for inline error placement.
// When the backend rejects with ErrMissingMandatoryField{Field: "<name>"},
// the error message contains `missing mandatory field "<name>"`. We parse
// that and look up the input ID here. Falls back to top-of-form banner
// for unmappable errors.
const D25_FIELD_TO_INPUT_ID = {
  q4q5Ryr: 'd25-ryr',
  q5PaidRevenueUSD: 'd25-paid-rev',
  q5EmissionsUSD: 'd25-emissions',
  networkAgeMonths: 'd25-age',
  q5Rabr: 'd25-rabr',
  q5VerifiedAssetValueUSD: 'd25-vav',
  q5TokenSupplyAtParUSD: 'd25-supply-par',
  q5AuditDate: 'd25-audit-date',
  q5Auditor: 'd25-auditor',
  q6CustodyTier: 'd25-custody-tier',
  q5Mechanism: 'd25-q5-mech',
};

function d25ClearAllFieldErrors() {
  for (const el of document.querySelectorAll('.d25-field-error')) el.remove();
  for (const el of document.querySelectorAll('.d25-field.has-error')) el.classList.remove('has-error');
  const banner = document.getElementById('d25-lock-error-banner');
  if (banner) banner.remove();
}

function d25ShowFieldError(inputId, message) {
  const input = document.getElementById(inputId);
  if (!input) return false;
  const fieldEl = input.closest('.d25-field');
  if (fieldEl) {
    fieldEl.classList.add('has-error');
    // Remove any existing field error first
    const existing = fieldEl.querySelector('.d25-field-error');
    if (existing) existing.remove();
    const err = document.createElement('div');
    err.className = 'd25-field-error';
    err.textContent = message;
    fieldEl.appendChild(err);
  } else {
    // No wrapping .d25-field — fall back to inline div after input
    const err = document.createElement('div');
    err.className = 'd25-field-error';
    err.textContent = message;
    input.parentElement.insertBefore(err, input.nextSibling);
  }
  input.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return true;
}

function d25SurfaceLockError(message) {
  // Parse "missing mandatory field "<name>": <reason>" pattern.
  const m = message.match(/missing mandatory field "([^"]+)":\s*(.*)/);
  if (m) {
    const field = m[1];
    const reason = m[2] || message;
    const inputId = D25_FIELD_TO_INPUT_ID[field];
    if (inputId && d25ShowFieldError(inputId, reason)) {
      return;
    }
  }
  // Parse "pillar QN sub-criteria required for lock" pattern.
  const pm = message.match(/^pillar (Q\d+) sub-criteria required for lock$/i);
  if (pm) {
    const pillar = pm[1].toUpperCase();
    const scoreEl = document.getElementById(`d25-pillar-${pillar}-score`);
    if (scoreEl) {
      const block = scoreEl.closest('.d25-pillar-block');
      if (block) {
        block.classList.add('has-error');
        let err = block.querySelector('.d25-field-error');
        if (!err) {
          err = document.createElement('div');
          err.className = 'd25-field-error';
          block.appendChild(err);
        }
        err.textContent = `Pillar ${pillar} requires all sub-criteria scored before lock.`;
        block.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
  }
  // Fallback: top-of-form banner so error stays visible.
  const main = document.getElementById('d25-form-main');
  if (!main) {
    alert('Lock failed: ' + message);
    return;
  }
  const banner = document.createElement('div');
  banner.id = 'd25-lock-error-banner';
  banner.className = 'd25-lock-error-banner';
  banner.textContent = 'Lock failed: ' + message;
  main.prepend(banner);
  main.scrollTop = 0;
}

boot();
