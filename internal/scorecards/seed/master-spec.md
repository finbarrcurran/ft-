# FT — Master Spec (living document)

> **What this is.** The single canonical record of how FT works *right now*. Updated after every shipped change. If something in production behaves differently from what's here, this doc is wrong and should be fixed.
>
> **What this is not.** Not a roadmap or requirements; future work is in the deferred list at the bottom.
>
> **Editing.** `Edit` updates inline; `Save as new version` records the changelog.
>
> **Current version: v1.167.0 · 2026-12-24** — latest change: Sentiment and tracked-coin market cap (shadow) (§13).
>
> Sections 1–12 are the current state of FT. §13 lists the ten newest changes in short form; every older entry, and the full text of these, is in the archive — `docs/spec-archive/` in the repo (`INDEX.md` maps every version and pass to its file), mirrored to Drive at `FT-Bridge/spec/archive/`.

---

<!-- reference_reviewed: v1.167.0 2026-12-24 -->

> **Sections 1–12 were re-derived from the running build on 2026-10-09 (v1.76.0)** and have been kept current since (each bump updates the affected parts). Items marked *(carried over)* were not re-verified in that pass. **These sections are the current state.**

## 1. What FT is

A single-user portfolio dashboard for Fin Curran. Tracks stock + crypto holdings (stocks kept in step with eToro automatically), regime overlays (crypto + macro), sector rotation, realised performance, transaction history, framework scoring, stock and crypto thesis libraries, political/insider/13F signals, the AI Nexus replication layer and a video-digest brain. Deployed at `https://ft.curranhouse.dev` (Cloudflare Tunnel → `127.0.0.1:8081`).

Built in Go + SQLite + vanilla HTML/JS, no framework, no bundler. One binary (`/opt/ft/bin/ft`), one database (`/var/lib/ft/ft.db`), ~50 MB RSS on `jarvis` alongside HCT.

**Who can read it:** the browser UI (cookie login), the FT Telegram bot (bearer token), and Claude through a **read-only** MCP connector at `/mcp` (SC-41). **Demo / privacy mode** (SC-22) is a server-side toggle that serves a synthetic book; broker data (eToro positions, proposals) is never served in demo mode.

**LLM use** goes through one governor (`internal/llm`, Spec 9c.1): Haiku default, per-call caps of 30,000 input / 4,000 output tokens, hard stops at $0.50/day and $15/month (the live preferences `llm_budget_daily_usd` and `llm_budget_monthly_usd`; the monthly default in code is $5), per-feature kill switches. The only scheduled LLM feature is the video digest (SC-43). The eToro sync and reconcile make no LLM calls.

## 2. Layout — tabs in order

Nineteen tabs, in nav order:

| # | Tab | Spec | Role |
|---|------|------|------|
| 1 | Summary | 2, SC-22 | KPIs, donuts, stale-score / stale-thesis banners, regime pills, market pill, demo-mode toggle, AI Nexus summary card |
| 2 | Stocks & ETFs | 3, 9c, 12, SC-35, SC-42, SC-44 | Holdings table with alerts, proposed SL/TP, eToro's own SL/TP shown as a second line (`⚠ no eToro SL` when none), 12m vol, score, sector-flow pill, HOLD/TRADE class. **"eToro changes need your approval" panel** at the top (SC-44). Toolbar: Add stock, Reconcile with eToro statement (manual fallback), Download CSV |
| 3 | Crypto | 3, 9c, 12, SC-29 | Crypto holdings by wallet with classification (Core/Alt), current location, 12m vol, score; XLSX export |
| 4 | Crypto Indicators | 9e, SC-20, ITC 1D | BTC-primary regime layer — Cowen 4-phase, Pal macro, ETF flows, F&G, stablecoin supply; indicator explainers. Sub-tabs (remembered per browser): **Composite** (this page, unchanged), **Price & Risk** and **On-chain** (shadow series from the shared series layer: the BTC cycle score card (Risk v2, not validated), price with 200-day average and drawdown, MVRV and MVRV Z-score, NUPL, Puell, market and realized cap; active addresses, transactions, fees, hash rate, exchange flows, issuance, supply), all labelled `shadow: not in the composite`. **MSTR watch** (read-only, v1.158.0): eight funding-health metrics for Strategy, solvency gate and market stress shown apart, information rows, reserve events, weekly charts, stale and stale-anchor warnings, the funding health label (v1.160.0) and, since v1.166.0, the BTC cycle score beside it (shadow, information only); action on a red left blank |
| 5 | Crypto Theses | 9l | 12-adapter repository + per-coin scored theses with lock / fork / cascade acknowledgement, and the crypto allocation table |
| 6 | Signals | 9k, SC-23, SC-24 | Insider (SEC Form 4), Congress (Bargo feed, with a visible attribution line), executive-order, OGE 278-T, named political-figure tracker, 13F institutional tracker. Tab badge on alarms |
| 7 | Performance | 9d, SC-17, SC-26, SC-30 | Leads with real eToro realised history (annual + YTD from statement imports), copy-vs-systematic split; closed-trade retrospective below. Hosts "Upload statement" and "Reconcile holdings". **SC-51:** a "Statement data through <date>" label (amber chip after 35 days) and a trade-statistics panel (win rate, payoff, profit factor, expectancy, median hold by scope/year). **One scope control (Discretionary default / Copy-CFD / All, v1.84.1)** drives the year tables and the statistics panel together; in the filtered views only realised P&L and trade counts are scoped, dividends/fees/interest/refunds show once as an "Account-level (not split by strategy)" row and no Net is computed; Net exists only in All and on the YTD card ("YTD <year> · realised"). Browser test: `tools/e2e/performance_scope.js` (Playwright) |
| 8 | Screener | 9b, SC-21, Jordi-46 | Stock screener ("+ watchlist") and the crypto market screener (CoinGecko top 250, plus a "Visser 46" filter and vertical column for the 46-name index, members outside the top 250 fetched by one extra call) |
| 9 | Macro & Markets | 9f, 9p, ITC 1D | Sub-tabs (remembered per browser): **TradFi** (shadow series: equity indices, S&P 200-day average and drawdown, gold, WTI, dollar, Shiller CAPE and excess CAPE yield), **Rates & Liquidity** (Treasury yields, curve, real yield and breakeven, Fed balance sheet, net liquidity, M2, credit spreads with the Dec 2023 note, NFCI, STLFSI4, VIX), **Inflation** (CPI, core CPI, PCE, core PCE and PPI all commodities year over year, price levels, 10-year breakeven), **Growth & Labor** (unemployment, Sahm rule with recession probability, payrolls change, jobless claims, real GDP growth, industrial production, consumer sentiment, retail sales), and **Macro Regime** (the former tab "Macro Regime & Sector Rotation", unchanged: macro regime band above the 34-row sector taxonomy with multi-window returns, RS vs SPY, tag pills, weekly digest). The old tab id `sector-rotation` still lands on the Macro Regime sub-tab. Every shadow chart and table is labelled `shadow: not in the composite`; nothing there feeds the composite, scoring or an alert. Still nineteen tabs |
| 10 | AI Nexus | SC-36, SC-39 | Visser replication: Trend Score, Exhaustion, Forward PEG over the Nexus universe; Entry Candidates view |
| 11 | Video Digest | SC-43 | LLM digests of Jordi Visser / Benjamin Cowen videos: summary, themes, mentions with timestamp links, verified quotes, Cowen snapshot fields |
| 12 | Scorecards | 9g, SC-34 | Adapter / doctrine document repository (18 documents incl. this Master Spec), two-pane viewer/editor, Process/Playbook card pinned on top |
| 13 | Stock Theses | 15, SC-38 | GitHub-backed thesis library (`cross_sector_research`), grouped owned / watchlist / other, earnings-revision warnings, score-vs-outcome calibration |
| 14 | Watchlist | 4, 9b, 12, SC-14/15/16, SC-31 | Names under consideration, framework-scored, Bear/Base/Bull forecasts with manual override, grouped-by-sector view, promotable |
| 15 | Heatmap | 6, 9d | SVG treemap: market_cap / my_holdings / pnl |
| 16 | News | 2 D6, 12 D10 | NewsAPI feed + stocks F&G chip + macro calendar cards |
| 17 | Crypto News | 2 D6 | CryptoPanic feed + alternative.me F&G chip |
| 18 | Registry | SC-28 | Document-control view of the methodology-notes registry and doctrine documents |
| 19 | Settings | 3, 7, 9b, 9c, 9c.1, 11 | Portfolio risk dashboard, LLM spend dashboard, diagnostics + provider health + connectivity monitor, deleted-holdings restore, audit log, regime history |

Top bar: brand · market pill (all 7 exchanges, click-to-focus) · regime pills (Jordi / Cowen / Effective) · refresh status · refresh / import / save master / ⌘K palette / user / sign out.

## 3. Schema — every migration

Latest migration `0078_crypto_tracking.sql`.

| # | File | Adds |
|---|------|------|
| 0001 | `init.sql` | `users`, `sessions`, `service_tokens`, `stock_holdings`, `crypto_holdings`, `meta`, `news_cache`, `notification_log` |
| 0002 | `daily_change` | `daily_change_pct` on stock/crypto |
| 0003 | `crypto_is_core` | `is_core` on crypto (BTC/ETH=1) |
| 0004 | `spec3_holdings_extensions` | `note`, `deleted_at`, `beta`, `earnings_date`, `ex_dividend_date`, `vol_tier`. `holdings_audit`, `price_history` tables |
| 0005 | `watchlist_frameworks` | `watchlist`, `framework_scores` (append-only) |
| 0006 | `exchange_override` | `stock_holdings.exchange_override` |
| 0007 | `user_preferences` | k/v store, seeded `heatmap_mode=market_cap` |
| 0008 | `regime_history` | Append-only regime log; preference seeds for current state |
| 0009 | `percoco_execution` | Spec 9c columns: `support_1/2`, `resistance_1/2`, `atr_weekly`, `vol_tier_auto`, `setup_type`, `stage`, `tp1/tp2_hit_at`, `time_stop_review_at`. New: `portfolio_value_history`, `sr_candidates`, `daily_bars`, `weekly_bars`. 8 risk-cap preference seeds |
| 0010 | `llm_cost_discipline` | `llm_usage_log`, `llm_usage_daily`. 25 user_preferences seeds (caps, model, tools=0, kill-switches) |
| 0011 | `performance` | `closed_trades` (UNIQUE source_audit_close_id), `performance_snapshots` |
| 0012 | `transactions` | `transactions` (append-only, supersede column), `dividends`. `thesis_link` + `realized_pnl_usd` on holdings. Backfill: synthetic `opening_position` per active holding |
| 0013 | `thesis_notes` | Append-only observation log (target_kind, factor_id, factor_direction, source_kind) |
| 0014 | `provider_health` | One row per external provider tracking last_success/failure + counts |
| 0015 | `spec12_batch_a` | Cash balance preference seeds + focused_exchange seed + `holdings_audit.reason_code` |
| 0016 | `spec12_batch_b` | `crypto_holdings.current_location`, `volatility_12m_pct` on both holdings tables |
| 0017 | `spec12_batch_c` | Forecast columns (low/mean/high/fetched_at) on watchlist + stock_holdings |
| 0018 | `spec12_currency` | `stock_holdings.currency` (autofilled from Yahoo) |
| 0019 | `sector_rotation` | `sector_universe` (34 rows), `sector_snapshots`, `user_sector_ordering`, `sector_rotation_digests`. `sector_universe_id` on holdings + watchlist. 22/24 holdings backfilled |
| 0020 | `scorecards` | `sector_scorecards`, `sector_scorecard_versions`. Seeded 5 docs (Philosophy + Energy-Power + Hydrocarbons + Pharma + Master Spec) |
| 0021 | `holding_theses` | `holding_theses` (one per kind+holding_id), `holding_thesis_versions` (append-only history) |
| 0022 | `mapping_v1_1_retag` | Refresh-session re-tag of ORCL → `data_center_reits` and WPM → `precious_metals_gold` per Sector_Holdings_Mapping_v1.1 |
| 0023 | `theses_index` | Spec 15 — GitHub-backed thesis library cache |
| 0024 | `crypto_indicators` | Spec 9e Phase 1 — `crypto_indicators`, `crypto_indicator_snapshots`, `crypto_indicator_weights`, `crypto_composite_snapshots` |
| 0025 | `btc_price_history` | Spec 9e — daily BTC OHLC for Cowen log-band + 200WMA |
| 0026 | `pal_ism_to_cfnai` | Spec 9e — swap ISM proxy to CFNAI series |
| 0027 | `signals` | Spec 9k Phase A — political + insider event store |
| 0028 | `signals_issuer` | Spec 9k — issuer-side attribution columns |
| 0029 | `signals_committee_seed` | Spec 9k — committee allow-list seed |
| 0030 | `signal_events_oge` | Spec 9k Phase B — adds 'oge' to signal_type CHECK + 'HOLD' action |
| 0031 | `crypto_theses` | Spec 9l Phase 1 — `crypto_adapters` + `crypto_adapter_versions` + `crypto_theses` + `crypto_thesis_history` + `crypto_thesis_dependencies` + `cascade_events` + `crypto_allocation_current` + `crypto_allocation_history`. 8 adapters seeded as drafts |
| 0032 | `crypto_theses_speculative_horizon` | Spec 9l v0.3 — BEFORE INSERT/UPDATE trigger pair on `crypto_theses`. Blocks Speculative adapter theses from locking at Never-Sell/Cycle/Multi-year horizon. Trade/Medium/TBD allowed |
| 0033 | `crypto_theses_q5_ryr_rabr_custody_btc_ref` | Spec 9l v0.6/v0.7: one table rebuild of `crypto_theses` — Q5 mechanism CHECK widened 7→14 values; DePIN RYR and RWA RABR cross-pillar columns; RWA custody tier (`q6_custody_*`); BTC β CHECK gains `reference`; the 0032 indexes and Speculative-horizon triggers re-created; seeded LINK, AAVE, BUIDL, LUNC, RNDR rows re-tagged. Column list: the migration file. |
| 0034 | `stock_holdings_sector_adapter_subtype` | `stock_holdings.sector_adapter_subtype` (table rebuild) — stock-side sector-adapter sub-type tag |
| 0035 | `relax_sector_adapter_subtype_check` | Loosens the 0034 CHECK so single-word adapter slugs are accepted (table rebuild) |
| 0036 | `stock_holdings_sl_method` | SC-08 — explicit per-holding stop-loss method (`sl_method`, `sl_safety_pct`) |
| 0037 | `macro_regime` | Spec 9p — `macro_indicators`, `macro_indicator_snapshots`, `macro_regime_history`, `regime_playbook`, `ism_manual` |
| 0038 | `etoro_performance` | SC-17 P1 — `etoro_performance`, `etoro_performance_year` (statement-import performance history) |
| 0039 | `stock_holding_isin` | SC-17 P2 — `stock_holdings.isin` (durable match key for statement reconcile) |
| 0040 | `crypto_adapters_expand_12` | Spec 9l — crypto adapters 8 → 12 (Stablecoin, Privacy, CeFi/Exchange, AI-Agent) |
| 0041 | `tracked_individuals` | SC-24 — `tracked_individuals` + OGE 278-T signal class |
| 0042 | `13f_tracker` | SC-23 — `tracked_funds`, `fund_13f_holdings`, `fund_13f_diffs`, `cusip_ticker_map` |
| 0043 | `forecast_targets_sc31` | SC-31 — `forecast_median`, `forecast_analyst_count`, `forecast_source` on watchlist + stock_holdings |
| 0044 | `position_class_levels_source` | SC-35 — per-holding `position_class` (hold/trade) and `levels_source`; `ma_50w`, `ma_200d` |
| 0045 | `nexus` | SC-36 — `nexus_universe`, `nexus_ticker_map`, `nexus_technical`, `nexus_exhaustion`, `nexus_fundamentals` |
| 0046 | `video_digest` | SC-43 — `video_sources` (seeded: jordi, cowen), `video_digests`, `video_mentions`, `video_quotes`, `video_frames`, `cowen_weekly_snapshot` |
| 0047 | `etoro_sync` | SC-42 — `etoro_instruments`, `etoro_sync_runs`, `etoro_holdings_lots` (per-lot change history), `etoro_holdings_effective` (per ticker + direction) |
| 0053 | `etoro_positions` | SC-50 — `etoro_closed_positions` and `etoro_dividend_rows` (keyed by eToro Position ID), `etoro_statement_periods` (whole-period Financial Summary lines per statement), and new columns on `etoro_performance_year` (refunds, other income, unclassified, net-reconciliation delta, coverage note) |
| 0054 | `etoro_position_open` | SC-51 — `etoro_closed_positions.open_date` and `.amount_usd` (hold time and the small-position filter); NULL until a statement carrying them is imported, a re-import fills them and a dateless re-import never erases them |
| 0055 | `ft_snapshots` | SC-46 (P5) — `ft_snapshots` (one row per ISO week, `week_start` = Monday UNIQUE, `payload_json`); the same week is replaced, earlier weeks are kept |
| 0056 | `video_digest_regime_fields` | SC-52 P0 — `video_digests` gains `extraction_version`, `regime_narrative`, `catalysts`, `proposed_regime/_confidence/_quote/_quote_ts` (evidence quote grounded in the transcript), `cross_asset_tilt` (+quote), `accumulation_stance` (+quote); `suggested_regime` is LEGACY (kept, never written, never shown) |
| 0057 | `video_transcripts` | SC-52 P2 — `video_transcripts` (one row per video: id, source, title, date, captions text with `[NNNs]` markers, sha) + `video_transcripts_fts` (FTS5 external-content index kept by triggers); free of LLM spend, carried by any DB backup |
| 0058 | `etoro_capital_flows` | SC-52 P4 — `etoro_capital_flows` (dated deposits, transfers, withdrawals, reversals and FX fees from Account Activity; idempotent on a row hash; `manual = 1` rows are the deletable fallback) and `etoro_statement_periods.flows_summary_json` (Account Summary vs rows reconciliation) |
| 0059 | `regime_history_seed_flag` | SC-52 P6 — `regime_history.seed_excluded` (rows kept, skipped when the weekly snapshot seeds history); the four 2026-05-16 smoke-test rows are flagged; the June 2026 Jordi flips wait for Fin (`ft regime-history flag --ids …`) |
| 0064 | `crypto_index_exchanges` | Jordi-46 follow-up — records the exchange of COIN and HOOD (Nasdaq) and CRCL (NYSE) in `crypto_index_members`, checked against Finnhub and Yahoo responses |
| 0065 | `theses_archive` | SC-55 P1 — `theses_index` gains `archived_at`, `archive_reason` (status `archived`); `thesis_delete_unlock` + trigger `theses_index_no_delete` block any DELETE unless an admin inserts an unlock row |
| 0066 | `thesis_reconcile` | SC-55 P2 — `thesis_reconcile_runs`: one row per repo-vs-database reconciliation (after every sync and nightly; latest 90 kept; `detail` is a JSON list of issues) |
| 0067 | `thesis_ingest_health` | SC-55 P4 — `thesis_ingest_failures` (files that could not be ingested; `resolved_at` when fixed) and `thesis_sync_state` (consecutive failed sync passes) |
| 0068 | `ticker_calendar` | SC-56 — `ticker_calendar` (next report date, estimate flag, status, source, fetched-at, error, last reported date, ex-dividend), `ticker_symbol_map` (BESI→BESI.AS, BYD→1211.HK), `ticker_calendar_na` (GLD, SLV, WBA, DJTWW); seeded from `stock_holdings.earnings_date` |
| 0069 | `ticker_calendar_digest` | SC-56 P4 — `ticker_calendar_digest_sent` (one row per UTC day the date-change digest went out) |
| 0070 | `calendar_second_source_health` | SC-56 follow-ups — `ticker_calendar.second_error`, `second_error_count`, `quote_checked_at` |
| 0071 | `ticker_market_stats` | SC-57 — `ticker_market_stats` (52-week range, all-time high + history range, market cap, as-of, last error) |
| 0072 | `ticker_stats_price` | FT-082 — price columns |
| 0073 | `portfolio_cash` | FT-110 — `cash_value_usd` on `portfolio_value_history` |
| 0081 | `series_provider_open` | ITC Wave 1, W1-05 — rebuilds `series_def` (rows copied unchanged, foreign keys off during the swap) so any non-empty provider name is allowed; Go checks the list. Nothing else changes (§8a) |
| 0080 | `series_provider_shiller` | ITC Phase 1A Stage 2 batch B — rebuilds `series_def` (rows copied unchanged, foreign keys off during the swap) so its provider list allows `shiller`. Nothing else changes (§8a) |
| 0079 | `series_shadow` | ITC Phase 0 — `series_def`, `series_obs`, `series_state`, `shadow_snapshots`; pref `series_shadow_enabled` (ships off). Does not touch the crypto indicator tables (§8a) |
| 0078 | `crypto_tracking` | Crypto-46 tracking step 1 — Fin's dated chart-read levels per coin, one row per user, symbol and source; read only by `/api/crypto-tracking` and the crypto screener |
| 0077 | `visser46_partb` | Jordi-46 Part B — `coingecko_calls`, `crypto_index_snapshot`; prefs `coingecko_partb_enabled` (kill switch, ships `off`), `coingecko_partb_soft_stop` |
| 0076 | `video_links` | FT-146 — `video_links` (mention or v5 ticker item → ticker FT holds, watches or tracks; kind, method, gate class; rebuilt in full nightly) |
| 0075 | `cash_source_pulls` | FT-142 — `portfolio_value_history.cash_source` (etoro_api:nightly, etoro_api:balances/history, manual) and `etoro_cash_pulls` (one row per cash pull: component, source, status, USD, error) |
| 0074 | `etoro_cash` | FT-142 — `etoro_cash` (latest value of two components: `trading_available`, `money_cash`; native amount, currency, USD, rate, source, as-of) |
| 0063 | `crypto_index_members` | Jordi-46 Phase 1 — the 46 constituents of the Visser-Labs tokenized index (list_version 2026-09-21; 42 tokens with CoinGecko ids, 4 stocks COIN/HOOD/CRCL/FIGR; 10 verticals; soft `removed_at`); reference only, read by the screener and the list endpoint and by nothing else (no alert, gap-report, entry-zone, watchlist, holdings or thesis code) |
| 0062 | `video_frame_reads` | SC-54 — `video_frame_reads` (what the vision model read off each chart frame: series, visible values, confidence, model, date; re-reads add rows) and `video_frame_runs` (one row per pass: status, reason, frames, calls, reads, cost) |
| 0061 | `video_items` | SC-53 — `video_item_runs` (one per digest: model, chunks, tokens, cost, gate counts, status) and `video_items` (block, fields, cited span, gate class + issues, chart-unverified numbers, ticker resolution, direction verdict/speaker view/reason) |
| 0060 | `digest_proposal_votes` | SC-52 — `video_digests.proposal_runs` / `proposal_agree` (how many extractions voted on the newest Jordi digest and how many gave the kept state; NULL for every other digest) |
| 0052 | `indicator_data_as_of` | SC-49 — `crypto_indicators.data_as_of` (date of the newest data point behind a reading) |
| 0051 | `provider_daily` | SC-48 — per-provider per-day call counters; retired providers' health rows removed |
| 0050 | `oauth` | SC-41b — `oauth_clients`, `oauth_codes`, `oauth_tokens` (hashes only; refresh tokens rotate, families revoked on reuse) |
| 0049 | `bargo_congress_monitor` | SC-47 — `congress_trades_raw` (every Congress trade ever received, unfiltered, unique on `source_key`), `bargo_sync_runs`, `monitor_state`, `monitor_events` |
| 0048 | `etoro_reconcile` | SC-44 — `etoro_reconcile_proposals`; `amount_usd` on lots, `invested_usd` on effective, `values_updated` / `proposals_pending` on sync runs |

**Holdings model, as it stands:** `stock_holdings` has no units column — it stores `invested_usd` and `avg_open_price` (in the listing's own currency); units live only in the eToro tables. Deletes are soft (`deleted_at`). Thesis links are `stock_holdings.thesis_link` (legacy URL) and `holding_theses` (in-app); both survive a soft-delete.

## 4. Background jobs

**Inside the FT process** (all times UTC):

| Job | Schedule | What |
|-----|----------|------|
| Live refresh | `FT_REFRESH_INTERVAL` (default 15m), plus once ~5 s after boot | FX → stocks → crypto → heatmap. Provider chain: Finnhub → TwelveData → Yahoo |
| eToro sync + holdings reconcile | every 30 min, around the clock; first run ~1 min after boot | SC-42: one portfolio call to eToro's Public API → lot history + effective SL/TP. SC-44: then diffs against FT holdings — matched values update silently, adds/removes queue for approval |
| Report-date refresh | hourly, first pass 2 min after boot; 3-minute budget | SC-56: for every active stock holding, stock-watchlist row and live thesis (about 63 tickers) asks Yahoo `calendarEvents` (symbol via `ticker_symbol_map`; `ticker_calendar_na` tickers are not asked) and stores the result in `ticker_calendar`. A passed date becomes `last_reported_date` / `REPORTED`; the next date is then read from Yahoo's earnings calendar page, at most daily per ticker and 8 pages per run (then up to 3 history lookups), labelled an estimate. An answer without a date never clears a stored future date; a failed fetch keeps it and sets `FETCH_ERROR`. Logs each failure and state counts, then ticks `report_dates`. `ft calendar-refresh [--second-per-run N]` (backfill, N≈40), `ft calendar-report` |
| Thesis Library sync | `FT_THESIS_SYNC_EVERY` (default 5m) | `git fetch` + `reset --hard origin/main`, then re-index of `cross_sector_research`; no-op without `FT_GITHUB_TOKEN`. **Never deletes** (SC-55): a row whose file is gone or no longer parses is archived; supersede is recomputed every pass; a missing `theses/` directory aborts the pass with no change |
| Thesis reconciliation | 02:40 UTC (and after every sync) | SC-55: repo files vs `theses_index`, clone vs `origin/main`; `thesis_reconcile_runs`; `thesis_reconcile` monitor check |
| Session GC | hourly | Purges expired sessions |
| Crypto Indicators | 00:30, plus ~30 s after boot | Refresh all indicators + composite snapshot |
| Macro Regime | 01:00, plus ~75 s after boot | FRED refresh + regime snapshot |
| Legislators / committees | 02:00, self-gated to the first day of each quarter | Signals reference data, from `unitedstates.github.io/congress-legislators` (current members and committee seats) |
| Visser 46 (Part B) | refresh every 30 min; daily close 00:35 | ONE keyed `/coins/markets` call for the 42 index tokens into `crypto_index_snapshot`; the close appends from it, insert-only, skipping held coins (no call; above the soft stop ONE exempt `partb_dailyclose_exempt` call a day). Dormant unless `coingecko_partb_enabled` = `on`; gated before every call (key, month's keyed calls below `coingecko_partb_soft_stop`). CLI `ft visser46-backfill [--dry-run]`, `ft visser46-report` |
| Shadow series (ITC Phase 0) | 00:45 | `series.RunDaily` (§8a): refresh the shared series, one `shadow_snapshots` row each. Own 15-min timeout; writes only its own tables; idle while the switch is off |
| Tracked-coin market cap (ITC Wave 1) | 01:20 | `series.RunBasket` (§8a): one Coin Metrics download, the five `bk_*` series and `d_bk_log_trend_gap`. Own 15-min timeout; same shadow switch; the 00:45 job leaves these out |
| MSTR watch | Mon and Tue 14:00 | v1.158.0: fetches new Strategy 8-Ks from SEC (1 request/s, contact from `FT_SEC_CONTACT`; unset = no SEC call), recomputes the eight metrics and history into `mstr_watch/status.json` beside the DB (atomic). Two SEC block pages stop it and pause scheduled fetching until a manual `ft mstr-watch-refresh` succeeds. The refresh itself sends nothing; see MSTR watch alerts below. Thresholds: `internal/mstrwatch/config.json`; 10-Q/10-K anchors: `anchors.json` (update the top-level one each quarter and move the old one into `history.anchors`; a test checks this) |
| MSTR watch alerts | every 5 min, sends only 09:00–10:00 UTC | v1.160.0 (Phase 4C): replays the weekly history in `status.json` and sends one Telegram message with the changes not yet sent (a metric's green/amber/red, or the funding health label). A change needs two weekly readings; #5 and #6 change at once, as does the label when they move it; a missing figure is no reading. A red in the solvency gate, or a stressed label, adds "Stop adding and review within a week." (display text; `rollup.action_on_red` stays blank). State: `mstr_watch/alerts.json` (no DB). The first run records the newest week and sends nothing; changes more than 21 days behind the newest week are dropped. Direct send, not through the connectivity monitor's overnight hold. No timing or DCA prompts |
| Daily job | 04:00 | 365-day price history, calendar dates, beta, 12m vol, analyst forecasts, market stats (SC-57; a failed half keeps stored values; `ft market-stats-refresh`). CLI: `ft daily` |
| Weekly FT snapshot (SC-46) | Sunday 18:00 UTC + Monday 07:00 UTC catch-up | `Server.RunScheduledSnapshot`: builds the deterministic weekly snapshot from the same in-process handlers the connector tools call (portfolio, YTD performance and trade statistics, thesis scores and locks, gap report, watchlist in-zone set, alerts raised, regimes, crypto indicators with data dates, non-ok monitor entries, the latest week of video digests), compares it with earlier weeks (deltas, 4-week trend, set changes, a Top-changes block of at most 8 lines), saves it to `ft_snapshots`, writes `/var/lib/ft/data/bridge/snapshot/ft-snapshot.md`, sends one Telegram note. The Monday run takes the week only if Sunday's did not run. A failed section is omitted with a note, never invented; demo mode refuses. **Snapshot v2 (v1.86.1):** regimes show set-at date, age and the 14-day stale flag; value changes carry an "of which" note from `holdings_audit`; the Watchlist section lists "In entry zone without a thesis"; header `ft_snapshot_version: 2`. Weeks before the first snapshot are filled only from existing history tables. Monitor `snapshot`: alert when the newest snapshot is older than 8 days (full text: spec archive, v1.86.0-1) |
| Video digest sweep | 09:15, plus ~2 min after boot | SC-43: ingests any complete package in `/var/lib/video_digest` not yet digested (one governor LLM call per new video) |
| eToro Money cash (FT-142) | 03:40 (+2 min after boot) | one read-only `GET /api/v1/balances` (Cash accounts); the Trading cash is stored by every 30-min sync |
| Video links (FT-146) | 05:10 | rebuild `video_links` (no LLM) |
| Risk check (SC-59) | 09:00 | cash-inclusive drawdown; arms the ADVISORY breaker + one Telegram alert |
| Sector rotation ingest | 22:00 | 34 sector ETFs + SPY + VWRL daily close. CLI: `ft sector-ingest`; FT-081: split steps repaired after each run (`ft sector-repair`) |
| Weekly sector digest | Fri 22:00 | Top/bottom by RS, WoW movers → `sector_rotation_digests` |
| AI Nexus daily | 22:30 | Universe + benchmark bars, Trend Score + Exhaustion |
| AI Nexus weekly | Sun 22:45 | Forward PEG recompute |
| Signals ingest | 23:00 / 23:10 / 23:20 (+ quarterly legislators 02:00) | SEC Form 4 insiders (firehose + per-ticker) (contact from `FT_SEC_CONTACT`), Congress, executive orders. The 23:10 Congress step (SC-47) imports the legacy Capitol Trades file into `congress_trades_raw` once, syncs Bargo (a rolling window of recent transaction dates, 7-day slices; first run backfills 3 months; Sundays re-read 60 days because disclosures lag up to ~45 days). **Before v1.80.1 only the 23:00 insider job ever ran** (see the scheduler note below), then turns recent raw rows into tiered `signal_events` |
| Connectivity monitor | every 10 min (first run 5 min after start) | SC-47: reads each watched source's last success (`provider_health`, `bargo_sync_runs`, `etoro_sync_runs`, Farside file mtime, newest DB backup) against the silence that source is allowed (`internal/monitor/checks.go`). One Telegram message when a source goes stale, a reminder every 24 h, one on recovery; on first sight, stale sources fold into one "monitor is on" message. Known-dead feeds are Optional (shown, never alert; the ITC Phase 0 shared series are Optional too, §8a). **Indicator data dates (SC-49b):** one check per series (`ci_pal_us2y`, `ci_pal_dxy`, `ci_pal_cfnai`, `ci_universal_stablecoin_supply`) alerts at the amber age of its rule, names the cause (FETCH FAILED vs SOURCE not updated), reminds every 24 h (CFNAI 7 days), says when it recovers; Diagnostics lists each series' data date and age. **`statement_coverage` (SC-51)** watches the eToro statement coverage end (35 days, weekly reminders; `Check.ReminderEvery`). **Farside ETF flow (SC-49)** is judged by the newest ROW's date in US trading days (alert at 3 or more; names scraper failed vs source not updated). Alerts go to Telegram via `FT_TELEGRAM_BOT_TOKEN` / `FT_TELEGRAM_CHAT_ID`; unset, events are recorded undelivered. FT-170: alerts raised 22:00-10:00 UTC are held to 10:00. |
| Feed warm-up | 06:30 daily | SC-48: runs the real handlers for CNN Fear & Greed, crypto Fear & Greed, market news and crypto news once (same path as a user request, cache and stale fallback included) so request-driven feeds stay fresh; one Telegram alert naming any that still fail. Startup (30 s after boot): one Telegram alert naming any missing required provider variable (names only) |
| Scheduler note | — | `scheduleAt` (cmd/ft/main.go) runs each job in its own goroutine since v1.80.1. It used to block, so in a goroutine that armed several jobs only the first ever fired: the Congress/Bargo ingest (23:10), the executive-order ingest (23:20), the quarterly legislator refresh (02:00) and the weekly Nexus fundamentals job (Sunday 22:45) had never run on schedule since v1.11.0 (Congress and EO data were only ever refreshed by manual buttons or one-off runs). A regression test arms three jobs in a row and requires all to fire |

**On Jarvis, outside the FT process:**

| Job | Schedule | What |
|-----|----------|------|
| `ft-bridge-spec.timer` | every 10 min | SC-45: exports the working spec (live DB row) and the archive (`docs/spec-archive/`) to Google Drive (`FT-Bridge/spec`, `FT-Bridge/spec/archive`) when either changes (spec as two documents, §7; `ft-bridge-spec [--force] [--dry-run]`, dry run uploads nothing). Source and installer in `ops/bridge/` (`sudo ops/bridge/install.sh`) |
| `ft-bridge-snapshot.timer` | every 10 min | SC-46: pushes `/var/lib/ft/data/bridge/snapshot/ft-snapshot.md` to `FT-Bridge/reports/ft-snapshot.md` (same Drive file, replaced in place through `ft_bridge_push.sh`) only when it changed and only if it ends with its `<!-- END ft-snapshot vN -->` marker; touches `snapshot.ok` (monitor `drive_snapshot`, 2 h) |
| `ft-bridge-library.timer` | every 10 min | SC-47: mirrors the research library to Google Drive `FT-Bridge/library/` (one-way, Claude reads only): `specs/` (repo `ft_specs/`), `handovers/`, `theses/<adapter>/` (per-ticker locked stock theses, added v1.79.1), `scoring/` (stock + crypto logs, methodology registry, and the GENERATED `scoring_log_live` / `crypto_scoring_log_live` tallies built from `theses_index` / `crypto_theses`), `crypto/` (log, `adapters/`, `theses/`) and `FT-library-INDEX` (per-file last-updated + source commit + repo HEAD). Uploads only documents whose content changed (so a thesis lock/upload or a DB change shows within 10 min); `flock` prevents overlap. Source `ops/bridge/ft-bridge-library`; both bridge exporters touch `/var/lib/ft/data/bridge/{spec,library}.ok` on success, which the connectivity monitor watches (stale > 2 h → Telegram) |
| `video-digest.timer` | daily 05:25 Europe/Dublin | SC-43 P0: fetches new Jordi/Cowen videos into `/var/lib/video_digest` |
| `jordi-watch.timer` | 08:00, 15:00, 21:00 Europe/Dublin | `ops/video_digest/jordi_watch.py` (runs as `curran`): packages a new Jordi video (captions only; the 05:25 job keeps the Whisper fallback), copies its frames to Drive `FT-Bridge/frames/<package>/`, runs the FT digest, vote, items and frame read, adds the transcript to the 22v brain (keeps its own last two `brain.db` backups), sends a Telegram message. No new video = no LLM call; three attempts per video. The written weekly report is made on request, not automatically |
| `ft-backup.timer`, `ft-restore-verify.timer` | systemd timers | SC-37 backup / DR and restore verification. SC-55: the restore check compares the restored `theses_index` counts (locked, superseded, archived) with the live DB, tolerance max(3, 5% of live rows) each, instead of a fixed floor |
| DB backup (cron, user `ft`) | 03:15 daily | `/opt/ft/bin/backup-db.sh` |
| Jarvis config backup (cron) | Sun 03:30 | `/opt/ft/bin/backup-jarvis-config.sh` |
| Whole-box backup (cron) | 03:30 daily | `jarvis_backup.sh` — restic to Backblaze B2 |
| Capitol-trades fetch (cron) | **retired; actually removed 2026-10-19** | Replaced by Bargo (SC-47, Fin's decision 2026-10-19). The 2026-10-11 entry here said the cron was removed, but `/etc/cron.d/ft-capitol-trades` was still installed and ran (and failed) every night at 23:05 UTC until it was deleted on 2026-10-19; the repo's `ft-capitol-trades.cron` is gone too. The script `capitol-trades-fetch.js` is kept until Fin says delete; `trades.json` (last written 2026-08-14) is history only, imported into `congress_trades_raw` (285 rows, 2024-08-20 to 2026-08-05) |
| Farside ETF-flow fetch (cron, user `curran`) | 00:25 daily | Playwright scraper → `/var/lib/ft/data/farside/etf-flow.json` (the Crypto Indicators ETF-flow chart reads it; the card falls back to a live fetch when it is older than 36 h). **Working again since 2026-10-11.** Logs to `~curran/logs/ft-farside-fetch.log`. Scripts, cron entries and installer in `ops/scrapers/` |
| FT Telegram bot | see §6 | Proactive alert crons |

<!-- PART 2 -->
## 5. Endpoints — by area

Cookie auth unless marked **T** (cookie or bearer token). About 190 routes; grouped, not exhaustive per verb.

**Auth:** `GET /api/auth/{state,me}`, `POST /api/auth/{setup,login,logout}`. `GET /healthz` (no auth).

**Holdings:** `GET /api/holdings/{stocks,crypto}`, `POST`, `PUT/{id}`, `DELETE/{id}` (soft), `POST/{id}/restore`, `GET .../deleted`. Stock-only setters: `PUT /api/holdings/stocks/{id}/{sector,sl-method,position-class,levels-source}`.

**Summary + status:** `GET /api/summary`, `/api/marketstatus`, `/api/marketstatus/all`, `/api/audit`

**Refresh:** `POST /api/refresh` **T**, `GET /api/refresh-status` **T**

**Import/export:** `POST /api/import/{preview,apply}` (master file, `.xlsx`/`.csv`; an eToro account statement is rejected with a pointer to the eToro importers), `GET /api/export.xlsx`, `GET /api/export.csv?tab=stocks|crypto|watchlist`, `GET /api/crypto/export.xlsx`

**eToro (SC-17, SC-42, SC-44):**
- Direct sync: `GET /api/etoro/sync` (last run + effective per-ticker SL/TP), `POST /api/etoro/sync` (run now).
- Approval queue: `GET /api/etoro/reconcile/proposals?status=`, `POST /api/etoro/reconcile/proposals/{id}/{approve,dismiss}`.
- Statement fallback (`.xlsx` only): `POST /api/etoro/reconcile/{preview,apply}` — the preview returns `coverage {complete, reason, startDate, endDate, oldestOpen, newestOpen}`; an incomplete statement has closure/drift rows withheld, and copy-trade lots are left out. **Rules since 2026-10-11:** only crypto in the `eToro` wallet is reconciled (other wallets are never matched or proposed for closure); FT has no units column, so "FT units" are the live SC-42 broker units when known (units are derived as invested ÷ avg only for USD listings — for GBp/JPY/EUR listings that mixes currencies); when FT already matches the live data a differing statement is shown in sync with a partial-close note and never applied; drift proposals carry the live figures, and the statement's USD average is never written to a non-USD listing; a statement ticker without an exchange suffix (`SU`) matches the single FT holding with that base (`SU.PA`); applied crypto adds are tagged wallet `eToro`; every applied change writes a `holdings_audit` row (reason_code `etoro_statement_reconcile`).
- Performance history: `POST /api/etoro/import/{preview,apply}`, `GET /api/etoro/performance` (now also returns `coverage {has,start,end,nextStart,ageDays,stale}` and `capitalFlows {has,first,last,inUsd,outUsd,netUsd,feesUsd,byYear}`), `GET|POST /api/etoro/capital-flows` and `DELETE /api/etoro/capital-flows/{id}` (SC-52 P4: the dated flows; POST `{day,direction:in|out,amountUsd,note}` is the manual fallback and only manual rows can be deleted), `GET /api/etoro/trade-stats?scope=discretionary|copy|all&year=YYYY|all&minAmount=N` (SC-51).
  **Scope (v1.84.1):** `GET /api/etoro/performance` asset rows also carry `tradeCountDisc`/`tradeCountCopy`. The UI scope is one variable (`ft.etoroScope.v2` in localStorage) shared by the year tables and the statistics panel.
  **Trade statistics (SC-51 A):** read from `etoro_closed_positions` only, USD only (per-position EUR does not sum to eToro's EUR summary); never the dividend or Income & other tables. Scope uses the same rule as the year tables (`is_copy`: discretionary = 0, copy/CFD = 1, so a discretionary CFD counts as discretionary); default = discretionary and the YTD year. Metrics: n, win rate (break-even counts in n only), average winner/loser, payoff ratio, profit factor, expectancy, median hold (calendar days, positions with a known open date), largest winner/loser, top-5 winners' share of total P&L (hidden when total <= 0); breakdowns by asset class and, for "All years", by year. n < 10 is greyed "small sample"; an empty scope says "no trades". "Exclude under $X invested" (off by default) drops small positions and states how many and their P&L. Sums per scope and period equal the year-table closed-trade P&L. No R-multiples, no thesis linkage, no EUR.
  **Capital flows (SC-52 P4):** the importer also reads each statement's Account Activity sheet (deposits, transfers to trading and to eToro Money with reversals, withdrawals, conversion fees). Each row is stored once; each statement is reconciled to its own Account Summary (cents tolerated); a mismatch, a non-zero Credits / Internal Transfer / Transfer in / Transfer out line, or an unrecognised flow-like type is a warning. Stored today: 93 rows, 2025-08-31 to 2026-06-01; no flow row exists after 2026-06-01, so later flows are unknown, not zero. The Performance tab shows a "Capital flows (statements)" line; the weekly snapshot quotes flows in the period, says "none recorded" where a statement covers it and "not known" after the last one (full text: spec archive, SC-52 P4).
  **Statement coverage (SC-51 B):** coverage end = latest End Date and start = earliest Start Date of the non-superseded `etoro_statement_periods`. The preview classifies the new statement's Start Date: `clean` (= end + 1), `gap` (after end + 1: apply is refused with 409 `needsConfirm` until `{"confirmGap":true}` is sent; the dialog needs a ticked box) or `overlap` (the existing double-count warning). The upload dialog says "Next statement should start <end + 1>". Monitor check `statement_coverage`: alert when the coverage end is more than 35 days old, reminder every 7 days, recovery on import. The year-end tiled-sum check was not built.
  **Statement importer (SC-50, v1.83.0):** a statement is *merged*, never replaced. Each closed position and dividend row is stored once, keyed by eToro's **Position ID** (`etoro_closed_positions`, `etoro_dividend_rows`), so re-imports and overlapping statements never double-count; each position lands in the year of its own close date, each dividend in its payment year. The Financial Summary's whole-period lines (fees, interest, refunds, airdrops, staking, corporate actions, stocks lending, index adjustments) are stored per statement period (`etoro_statement_periods`) and shown in the End Date year as **"Income & other"**, counted in total return and never in per-trade statistics; a non-zero line with no rule shows as "Unclassified: <label> $x". The preview reconciles in **USD and EUR**; a delta above $1 or €1 warns. A year row is REPLACED only when the imported statements together cover it (a past year: one merged range spanning it; the current year: back to 1 January). A statement inside an earlier one records its whole-period lines as superseded; a partial overlap warns. `internal/etoro` reads accounting negatives `(11.50)` as −11.50. The master-file import rejects eToro statements (v1.77.3).

**Heatmap:** `GET /api/heatmap.svg?mode={market_cap|my_holdings|pnl}&sector=`

**News + F&G:** `GET /api/news/{market,crypto}`, `GET /api/feargreed{,/stocks}`

**Watchlist + frameworks (Spec 4):** `GET/POST /api/watchlist` (SC-57: rows and MCP `get_watchlist` carry `priceAsOf` (FT-082), `marketStats`: `high52w`, `low52w`, `ath` (+ `date`, `historyFrom`, `historyTo`), `marketCap`, each `{value, source, asOf}`, null when unavailable; `ath` = highest monthly high in Yahoo's returned history, never estimated), `PUT/DELETE/{id}`, `POST/{id}/promote`. `GET /api/frameworks{,/{id}}`. `GET/POST /api/scores`

**Preferences (Spec 6):** `GET /api/preferences` **T**, `GET/PUT /api/preferences/{key}` **T**

**Regime (9b) + macro (9p):** `GET /api/regime` **T**, `POST /api/regime/{jordi,cowen/manual,cowen/auto}`, `GET /api/regime/history`. `GET /api/macro/regime` **T**, `POST /api/macro/{refresh,ism}`, `GET/POST /api/macro/playbook`, `DELETE /api/macro/playbook/{id}`, `GET /api/macro`

**Screeners:** `GET /api/screener`, `GET /api/crypto-screener` (SC-21; rows carry `visser46`, `vertical`, `outsideTop250`), `GET /api/crypto-index/visser46` (Jordi-46 Phase 1: the reference list of the 46 members with verticals and ids; read-only, no portfolio data), `GET /api/crypto-index/visser46/breadth` (Part B: breadth from stored closes; no CoinGecko call), `GET /api/crypto-tracking` (the 46 plus holdings outside it: Fin's dated levels, stop, verdict, distances from the live price; hidden in demo mode; screener rows carry the same block); Diagnostics `coingecko` block (keyed calls, per endpoint, projection)

**Percoco levels + risk (9c, SC-35):** `GET /api/holdings/{stocks,crypto}/{id}/levels` **T**, `POST .../autoscore`, `GET /api/risk/dashboard` **T**, `POST /api/risk/snapshot` **T**

**LLM governor (9c.1):** `GET /api/llm/{spend,log}` **T**, `POST /api/llm/{pause,override,override/clear}` **T**

**Performance (9d):** `GET /api/performance/{overview,cohorts,calibration,cohort/{key},export.csv}` **T**

**Transactions (Spec 10):** `GET/POST /api/transactions`, `POST /api/transactions/{id}/supersede`, `GET /api/holdings/{kind}/{id}/taxlots`, `GET/POST /api/dividends`, `POST /api/transactions/import` (historical transactions, `.csv` only)

**Thesis notes (Spec 11):** `GET/POST /api/notes` **T**, `PUT/DELETE /api/notes/{id}` **T**, `GET /api/notes/{stale,contradictions,resolve}` **T**

**Diagnostics + lookup:** `GET /api/diagnostics` **T** (also returns the connectivity monitor: `monitor[]` per-source freshness, `monitorEvents[]` last 15 alerts, `monitorAlertsConfigured`; `series[]`: shared-series freshness, §8a; the Settings panel shows it as a table), `GET /api/lookup/ticker?q=&kind=`

**Sector rotation (9f):** `GET /api/sector-rotation/{metrics,sectors,digests}` **T**, `POST/DELETE /api/sector-rotation/ordering`, `POST /api/sector-rotation/refresh` **T**

**Scorecards (9g) + Registry (SC-28):** `GET /api/scorecards{,/{code}{,/versions}}` **T**, `PUT /api/scorecards/{code}`, `POST /api/scorecards/preview`, `PUT /api/scorecards/{code}/status`, `GET /api/registry`

**Per-holding theses (Spec 14):** `GET/PUT /api/holdings/{kind}/{id}/thesis`, `GET .../thesis/versions`, `PUT .../thesis/status`, `POST .../thesis/preview`

**Stock Thesis Library (Spec 15, SC-38):** `GET /api/theses{,/gaps,/health,/{id},/{id}/revision-prompt}`, `POST /api/theses/{upload,scoring-log,sync}`, `GET /api/calibration/theses`. GitHub repo `finbarrcurran/cross_sector_research` is the source of truth; FT keeps a clone at `/var/lib/ft/research/`.
  **Thesis lifecycle (SC-55, v1.100.0):** status is `locked`, `draft`, `superseded` or `archived`. Per ticker every non-archived version below the highest is `superseded`, recomputed each sync (removing v2 restores v1). A row whose file is gone, or whose header no longer parses, is archived (`file_missing` / `header_invalid`), keeps its markdown and SHA, and is restored when a valid file returns. Nothing deletes from `theses_index` (a DB trigger enforces it); a missing `theses/` directory aborts the pass. The Theses tab, `get_theses` and the score overlay show `locked`/`draft` rows only; the gap report counts a ticker as covered only with a `locked` row and gives gaps an optional `reason` (`archived`, `no_live_thesis`, `file_not_indexed` = a valid file in the repo with no row).
  **Reconciliation (SC-55, v1.101.0):** after every sync and nightly (02:40 UTC, which also checks the clone is not behind `origin/main`) the repo's files are compared with `theses_index` into `thesis_reconcile_runs`. Safety stop: a pass that would archive over 2 rows (5% from 20 rows up) archives nothing. Monitor check `thesis_reconcile` (domain "thesis library", also in Diagnostics): one Telegram message when a run is not clean, a daily reminder, a recovery message; silent when clean.
  **Loud ingest failures (SC-55, v1.103.0):** a locked file that cannot be ingested (bad header, duplicate ticker+version, unreadable, database error) is recorded in `thesis_ingest_failures` and shown in a red box on the Theses tab until it parses or is gone (`GET /api/theses/health`); monitor check `thesis_ingest` alerts once, `thesis_sync` alerts after 6 failed sync passes in a row (`thesis_sync_state`). A header fault is reported once, by the ingest check. An upload whose follow-up sync failed says so (`syncError`). `thesis_token` alerts when `FT_GITHUB_TOKEN` is missing while the clone exists; a rejected token (401/403) is a failed pass and counts toward the six.
  **Report dates (SC-56, v1.104.0):** `earnings_urgency` comes from `ticker_calendar`: `revision_needed` when the LAST REPORTED date is later than the thesis lock (a re-lock clears it; it survives the next date rolling forward and beats red/amber), else `red`/`amber` from the next date (≤3 / ≤14 days). `/api/theses` rows gain optional `earningsStatus`, `earningsIsEstimate`, `earningsSource`, `earningsFetchedAt`, `lastReportedDate`, `earningsNote`; holdings and watchlist rows gain a `calendar` object. A past date is never shown as next; the UI shows "reported <date>", "est", "n/a", "not announced" or ⚠ (fetch error), with source and fetch time on hover. Statuses: DATE_KNOWN, DATE_ESTIMATED, REPORTED, NOT_ANNOUNCED, NOT_APPLICABLE, FETCH_ERROR. **Alerts (v1.105.0):** monitor check `report_dates` (domain "report dates") flags holdings/watchlist stocks with a 404 or 3+ consecutive failed fetches, no row, or a past date shown as next (one message, daily reminder, recovery); a 07:30 UTC digest lists the last 24 h's date changes for owned and watchlist tickers (one a day at most, silent when none). **Follow-ups (v1.107.0):** a missing or 220+-day-old last-reported date is backfilled daily from `v7/quote`; `report_dates_second` alerts when 3+ tickers fail the earnings page twice in a row. Demo mode masks the calendar fields. **Re-score summary (v1.108.0):** held `revision_needed` theses are one Telegram message a day (07:35 UTC, days since the report), not per-holding bot alerts.

**Crypto Indicators (9e):** `GET /api/crypto-indicators{,/composite/latest,/composite/history,/btc-history,/etf-flow/history,/ism}`, `POST /api/crypto-indicators/{refresh,backfill,ism}`; `GET /api/mstr-watch` (MSTR watch status file, read-only, with `stale`, `stale_reasons`, `funding` and `funding_history`: healthy / on watch / stressed from gate metrics #1, #4, #5, #6, #7, with how many of the five had a figure)

**Crypto Theses (9l):** adapters — `GET /api/crypto/adapters{,/{slug}{,/versions{,/{ver}}}}` **T**, `PUT /api/crypto/adapters/{slug}{,/status}`, `POST /api/crypto/adapters/preview`. Theses — `GET /api/crypto/theses` **T**, `GET /api/crypto/theses/drafts`, `POST /api/crypto/theses`, and per `{symbol}/{version}`: `GET` **T**, `PUT`, `DELETE`, `POST .../{lock,fork,acknowledge-cascade}`, `GET .../events` **T**. Allocation — `GET` **T** / `PUT /api/crypto/allocation`.

**Signals (9k, SC-23, SC-24):** `GET /api/signals` (also returns `congressFeed`: Bargo's last good sync, newest disclosure and trade date, member counts per chamber; the Signals tab shows it under the Congress section — SC-52 P5), `POST /api/signals/{id}/ack`, `POST /api/signals/refresh-{insiders,congress,eo,committees,13f,278t-eo-link}`, `POST /api/signals/upload-{oge,278t}`, `GET /api/signals/universe`, `GET/POST /api/signals/tracked-individuals`, `GET/POST /api/signals/tracked-funds`, `POST /api/signals/tracked-funds/remove`, `GET /api/signals/fund-13f-diffs`

**AI Nexus (SC-36, SC-39):** `POST /api/nexus/upload`, `GET /api/nexus/{universe,technical,exhaustion,fundamentals,entry-candidates}`

**Video Digest (SC-43):** `GET /api/video-digest?source=`, `POST /api/video-digest/ingest`; **transcript search (SC-52 P2):** `GET /api/transcripts/search?q=&source=&from=&to=&limit=` (a word, several words that must all occur, or a "quoted phrase"; returns video, date, a highlighted snippet and a `youtu.be/…?t=` link; query text is never passed to FTS5 as an expression) and the read-only connector tool `search_transcripts`
  **Extraction v4 (SC-52 P0.2, v1.93.0) refines v3 below:** the model no longer copies the evidence quote; it CITES the supporting passage as `evidence_ref` {start_sec, end_sec} (the `[NNNs]` markers, now every 15 seconds, at most 30 s apart; a wider reference is clamped to 45 s) and FT supplies the words from the transcript (at most 60, cut at a sentence end), so the stored text is verbatim by construction (`proposed_quote_match` = `cited`). The model's own quote (`exact`) and the closest-passage snap (`nearest`) remain only as fallbacks when the reference is unusable; a state with none of the three is dropped. Cross-asset tilt and accumulation stance cite the same way. State determination is unchanged. P0.1 wording fix (ai, 2026-10-27): holding without adding is Stable unless he tells people to wait for stability, a pullback or an event before adding; "hold what you have" is gone from Shifting. **Extraction v3 (SC-52 P0 + P0.1, v1.92.0):** the prompt carries FT's own regime definitions, written around the POSTURE the speaker recommends for adding or holding equity risk: Stable = holding and/or adding; Shifting = caution about ADDING (wait for stability or a pullback, be selective, hedge, hold more cash) without a broad drawdown call; Defensive = materially cutting equity risk or expecting a broad material drawdown; Unclassified = no posture. Naming catalysts, events or volatility does NOT make a view Shifting, crypto views go to `cross_asset_tilt`, a speaker's "regime shift" is NOT FT "Shifting", mixed evidence takes the more cautious state with confidence low; the accumulation stance has definitions too (accumulating / waiting / holding / reducing / unstated). The model gets the transcript and definitions only and returns `regime_narrative`, `catalysts`, `ft_regime` {state, confidence, evidence_quote}, `cross_asset_tilt`, `accumulation_stance`. A state is kept only if it is one of the four and its quote is grounded: verbatim (`exact`) or snapped to the closest passage (`nearest`, never shown as proof); otherwise dropped. Captions are HTML-unescaped first. `extraction_version` 3 marks the revised prompt. (Full definitions: spec archive, v1.92.0.) Never auto-applied (D6, D7). `ft video-digest-extract --source jordi|cowen [--flagship-only] [--newest-first] [--from D] [--to D] [--max-videos N] [--max-cost USD] [--daily-cap USD] [--dry-run]   SC-52 P3: digest packages that have no digest, within a spend ceiling (daily cap lifted for the run and restored)
ft video-digest-preview --video-id ID [--prior with|without|both]` runs an extraction without storing it.
  **v5 items (SC-53, v1.95.0):** after each ingest (and its vote) the sweep makes a separate Haiku 5.5 call (thinking off, no regime block, feature `video_items`, output cap 8,000; transcripts over 60 min are read in 60-min chunks with a 60 s overlap) that extracts EVERY causal claim, analogue, seasonality pattern, key level, indicator, named ticker/company/token, prediction and self-correction, each with a 15 to 30 s cited span and no quote field. The **grounding gate** (`internal/videoitems`) checks every ticker, number and year against the passage 30 s before to 45 s after the cited span (at most 300 words; SC-69): `grounded`, `wrong_place` (in the transcript within 120 s), `far`, `invented` or `name_mapping`. Failing items are stored and shown with their flag, never deleted; only `invented` and `name_mapping` stay out of signals. Numbers only a chart can show are marked "from chart, unverified". Named companies are resolved after extraction (alias file `internal/videoitems/ticker_aliases.tsv`, then edit-distance-2 match for ASR spellings, then Yahoo symbol search); unresolved names stay shown as unresolved. A second cheap call (`video_direction`) flags causal claims, predictions and ticker stances whose direction contradicts the speaker's net view, showing that view beside the flag. `GET /api/video-digest/{id}/items`; `ft video-digest-items --video-id ID[,ID] [--force] [--dry-run] [--show]`; the Video Digest tab shows an "Items (v5)" section per card. Items are re-extracted when a digest is re-ingested.
  **Majority vote for the newest Jordi digest (SC-52, v1.94.0):** the regime state of one extraction is not perfectly stable, so the sweep extracts the newest Jordi digest (the one behind the login card) three times (the stored run plus two that are not stored) and keeps the majority state; a split (2 of 3, or three different states, where the more cautious state wins) forces confidence to `low` and the card shows "2 OF 3 RUNS"; a unanimous result shows "3 OF 3 RUNS". Never applied to the backfill or to `ft video-digest-extract` (about $0.06 extra per new video). `ft video-digest-vote --video-id ID [--runs 3]` does it by hand. **Backfill (SC-52 P3, v1.93.0):** `ops/video_digest/video_digest.py` gained a range mode (`--from/--to`, `--no-frames`, `--transcripts-only`, `--captions-only`, `--max-videos`, `--sleep`; metadata cache; stops and reports on a YouTube rate limit). A transcript-only package carries `meta.extract = false`: the daily sweep stores and indexes its transcript but never sends it to the LLM. `ft video-digest-extract --source jordi|cowen [--flagship-only] [--newest-first] [--from D] [--to D] [--max-videos N] [--max-cost USD] [--daily-cap USD] [--dry-run]` digests packages that have no digest, newest or oldest first, never twice, stops at the ceiling (a margin of one more video under it), and with `--daily-cap` lifts `llm_budget_daily_usd` for the run and always restores the previous value (also on Ctrl-C or SIGTERM); the monthly cap is never touched.
  **Login regime proposal (SC-52 P1, v1.92.0, Jordi only):** `GET /api/regime/proposal` says whether to show a card; `POST /api/regime/proposal/{approve,set,dismiss}`. It shows when the newest Jordi digest (extraction v3) has a proposed state Fin has not approved, set, dismissed or superseded (a later manual set supersedes it), or when the Jordi regime is past the 14-day stale flag and the newest digest is unhandled. The card shows the narrative, the proposed state with confidence, the evidence passage ("closest passage" when snapped) with a timestamped link, the current state and age, FT's own macro suggestion (Spec 9p) beside it, a consequence preview from the live alert logic, and the catalysts. Buttons: Approve (the server applies the digest's own state), Set a different state, Dismiss until the next video, or x (hide for the session). Approval writes through the manual regime path (`regime_jordi*`, source `video-suggestion`, a `regime_history` row with source `manual` whose note and `inputs_json` name the digest, quote, match type, confidence and prior state). No LLM call at login; nothing automatic; no Cowen card; hidden in demo mode.
ft video-links rebuild|review-queue [--out F]   FT-146: link commentator mentions/items to holdings and watchlist (no LLM); review-queue exports the unresolved names as CSV
ft cash-backfill [--apply]   FT-142: fill the history cash column from eToro's end-of-day balances (read-only; dry run unless --apply)
ft video-items-regate [--apply] [--list]   SC-69: re-run the gate over stored v5 items, no LLM; dry run unless --apply
ft transcripts [sync|import|search|stats]   SC-52 P2: store every on-disk package transcript (free, idempotent) / SC-67: import plain-text 22v transcripts (--only N,N DIR) / full-text search / corpus size (flags may follow the query; every CLI command except serve/seed refuses to create a missing database, FT_ALLOW_NEW_DB=1 overrides)
ft video-digest-preview --video-id ID [--prior with|without|both]` runs an extraction without storing it.

**Bot:** `GET /api/bot/{alerts,holdings/summary,holdings/movers,refresh-status}` **T**, `POST /api/bot/{alerts/ack,refresh}` **T**

**MCP connector (SC-41):** `/mcp` — JSON-RPC, bearer token whose scope contains `read` (minted with `ft token create-mcp`). Ten read-only tools: the six above, `search_transcripts` and four `brain_*` tools (loopback; hidden in demo mode, as are `22v-*` transcripts in search). The first seven return dashboard data in a `queriedAt` envelope. No write tool exists.

**OAuth for the claude.ai connector (SC-41b, v1.79.0):** `/mcp` also accepts an OAuth access token (`ft_oat_…`, 1 h, scope `read`, bound to `https://ft.curranhouse.dev/mcp`) issued by FT's own single-user OAuth 2.1 server, because the claude.ai connector dialog has no field for a static bearer. Routes (no cookie; each authenticates itself): `GET /.well-known/oauth-protected-resource[/…]` (RFC 9728), `GET /.well-known/oauth-authorization-server` (RFC 8414), `POST /register` (RFC 7591; redirect URIs limited to `https://claude.ai/api/mcp/auth_callback` and loopback; 50-client cap, 10 registrations/h/IP), `GET|POST /authorize` (Fin approves with his FT email + password; PKCE S256 required; single-use code, 60 s), `POST /token` (form-encoded; 1 h access tokens, rotating 30-day refresh tokens; a re-presented spent refresh token revokes its family and alerts). An unauthenticated `/mcp` call now answers 401 with `WWW-Authenticate: Bearer resource_metadata=…, scope="read"`; unknown `/.well-known/*` paths return JSON 404 (they used to return the SPA page). **Login hardening (same release):** `POST /api/auth/login` and `/authorize` share a limiter — 5 failed attempts per client IP per 15 min and 30 overall per hour, then 429 with `Retry-After`, never a permanent lock; failures are logged and the first lockout sends a Telegram alert. The static `ft_mcp_` tokens keep working. Kill switches: `ft oauth revoke-all`, `ft oauth revoke-client`, `ft token revoke`; Diagnostics shows client and sign-in counts. **Cloudflare:** FT cannot apply the recommended WAF rule itself (no API token); it must be set in the dashboard (restrict `/mcp`, `/token`, `/register`, `/.well-known/*` to `160.79.104.0/21`, and rate-limit `/api/auth/login`).

## 6. FT Telegram bot

*(carried over — the service is running; commands and schedules were not re-verified in the 2026-10-09 pass.)*

Standalone Node 22 daemon at `/opt/ft-bot/`, system user `ft-bot`. Bearer-token auth. Bot identity `@FinsFTAlerts_bot`.

**Reactive commands:** `/alerts /summary /movers /regime /skip /levels /size /risk /positions /done /llm /perf /note /snooze /unsnooze /help`

**Proactive crons:**
- 13:00 / 17:00 / 21:00 UTC weekdays — RED/AMBER alerts with `notification_log` dedup
- Sunday 18:00 UTC — regime nudge (unless `regime_skip_week` set or Cowen submitted in last 7 days)
- Sunday 19:00 UTC — weekly perf summary
- AI Nexus anomaly flags are relayed through the alert poll (SC-36 W4)

`/snooze [hours]` writes `alerts_snooze_until`; proactive crons short-circuit when set.

## 7. Conventions

- Schema changes → new migration `internal/store/migrations/00NN_foo.sql`
- All numeric columns get `class="num"`
- Frontend is vanilla JS in `web/app.js`; no framework, no bundler
- Cache-busting via 8-char hash of every `.js` and `.css` file under `web/` (app.js, app.css, and any module or vendored library beside them; paths are part of the hash) stamped into index.html as `?v=`; `make sync-assets` copies the whole `web/` tree into the embed dir
- **Shared chart (v1.152.0, Phase 1C):** `web/chart.js` (uPlot-based card: title, the label `shadow: not in the composite` on every chart, 1Y/5Y/10Y/All buttons, hover readout, one or two y axes, optional log scale that falls back to linear when a value is zero or negative, horizontal bands, recession shading from `fred_usrec`, hollow ring on a provisional last point, a note line) and `web/chartmath.js` (pure helpers, tested with `node --test web_test/chartmath.test.mjs`). uPlot 1.6.32 (MIT) is vendored unmodified in `web/vendor/` — no CDN, no bundler. New modules are imported by absolute path and listed in the **import map in `index.html`** with the same `?v=` stamp as `app.js`, so a deploy refreshes them too (`internal/web/index_test.go` fails if an import is missing from the map). 6,000 daily points draw in well under a second. Nothing uses it yet: the tabs are step 1D.
- Every mutation writes a `holdings_audit` row with `changes_json` + optional `reason_code`. That includes SC-44's: silent eToro value updates (actor `etoro-sync`) and approved adds/removals (actor `fin`), all with `reason_code = etoro_reconcile` and **no** `trade_snapshot_json` (so `performance.DeriveAll` never turns an eToro-side closure into a closed trade)
- `user_preferences` is the home for any new k/v setting; per-key validation in `validPreferenceValue()`
- Endpoints the bot or the MCP connector need accept a bearer token as well as the cookie (marked **T** in §5); everything else is cookie-only
- Append-only tables (`transactions`, `closed_trades`, `thesis_notes`, `sector_snapshots`, `sector_scorecard_versions`, `framework_scores`, `holdings_audit`, `etoro_holdings_lots`) — corrections via supersede/soft-delete, never UPDATE on data columns. Not on this list, on purpose: `series_obs` upserts a revised provider value (§8a)
- **Broker data rules:** eToro owns units, `invested_usd` and `avg_open_price` (taken from eToro's own USD figures — no FT-side FX math); FT owns stop/TP, `sl_method`, notes, sector tags and thesis links. Copy-trade positions are stored but never become FT holdings. Anything that changes *which* holdings exist needs explicit approval. Crypto reconciles only against rows whose wallet is `eToro` — in SC-44 and in the statement fallback alike.
- **Demo mode** is enforced server-side; portfolio and broker data are never served in demo.
- **LLM calls** only through the `internal/llm` governor, each feature behind its own kill switch.
- **Methodology-notes registry is the canonical note list** — the numbered notes live in `cross_sector_research/theses/_methodology_notes_registry.md`, version-stamped, and integrity-checked by `tools/check_registry.sh`. Cite a note ONLY by its exact registry number + name; a `candidate` note is never citable as established. After editing the registry, bump its `REGISTRY v<N>` stamp or `check_registry.sh` fails.
- **Registry + doctrine drop-ins are re-exported on change** (set 2026-06-10) so the ai-side reads the fresh, stamped copy.
- **Master Spec is bumped on every completed section or spec** (set 2026-05-19). Versioning: patch for polish batches, minor for new specs/features, major for breaking architecture. **Each bump (rule changed 2026-10-10, v1.77.0):** (a) run `tools/spec_archive.py bump --version X.Y.Z --full FULL.md --short SHORT.md` — it appends the *full* entry (one `> **Overhaul:** …` line, no length limit) to the archive, puts the *short* entry (≤800 characters: what and why in two sentences, behaviour change yes/no, migrations/endpoints, binding rulings, `Supersedes vX`) at the top of §13, drops the oldest beyond ten, and refreshes the current-version line, the END marker and `docs/spec-archive/INDEX.md`; (b) **the affected parts of sections 1–12 are updated in the same commit** and the `reference_reviewed` marker is set to the new version (a bump that only adds an entry leaves the reference stale — how these sections drifted from v1.5x to v1.75); (c) `tools/spec_archive.py check` and `go test ./internal/scorecards/` must pass; (d) the commit includes the spec and the archive; (e) the live DB row is updated after deploy. Anything that must stay true goes in sections 1–12, not in a change entry. Archive text is **never edited** — a correction is a new entry.
- **The spec is mirrored to Google Drive** (`FT-Bridge/spec`, SC-45): the working spec (live DB row) is mirrored as TWO documents, cut at the `<!-- PART 2 -->` marker before §5 (v1.148.0): `FT-master-spec` is part 1 (header, §1–4, §13), ending `<!-- END FT-master-spec-part-1 vX.Y.Z -->`; `FT-master-spec-part-2` is §5–12, ending `<!-- END FT-master-spec vX.Y.Z -->` (the Drive copy adds one tail line after each). A row without the marker is mirrored as one document. `spec_archive.py check` and `go test ./internal/scorecards/` hold each part to 90,000 characters, and the marker must appear once, between §4 and §5. `FT-spec-current` is the index and freshness page, and `spec/archive/` carries the archive. Claude's Drive read stops near 100,000 characters, so no file may be larger than that (the 90,000 limit now applies per part, not to the whole spec). The mirror marks the reference STALE when `reference_reviewed` is behind the spec version or the live schema is ahead of §3.

## 8. Provider chain

*(Rewritten 2026-10-12 from the SC-48 diagnosis; each row was checked against the code and a live probe from Jarvis on 2026-10-11. Per-provider call counts per UTC day are in `provider_daily` and Settings → Diagnostics.)*

| Domain | Primary | Fallback | Notes |
|--------|---------|----------|-------|
| US stock quote (holdings) | Finnhub `/quote` | Yahoo | Free tier **60 calls/min** (read from the `x-ratelimit-*` response headers, shown in Diagnostics). FT gates calls ≥ 1.1 s apart with jitter, backs off 30 s on a 429, caches 5 min, collapses duplicate requests, and **skips tickers with an exchange suffix** (`.L .PA .DE .T`: not served by the free tier). A rejected or skipped ticker falls to Yahoo. |
| Non-US stock quote | Yahoo (crumb dance) | — | Unofficial; fragile by nature |
| Heatmap tiles (~80 S&P sample) | Yahoo (direct) | previous live values kept | Sequential, 150 ms apart; the batch stops after 5 consecutive failures. Refreshed **every ~30 minutes while the tile's exchange is open**, once more after the close (closing prints), and not at all while closed (`internal/refresh`, uses `marketdata.Status`); all 80 tiles are US, so this is the US session. They never touch Finnhub |
| Stock history (sparkline + 12m vol) | Yahoo `v8/chart` | — | 365-day window |
| Stock fundamentals (beta, targets) | Yahoo `quoteSummary` | — | Patchy for non-US |
| Report (earnings) dates | Yahoo `calendarEvents` | Yahoo earnings calendar page (HTML), next date only | Checked 2026-11-06: the JSON alternatives repeat the stale date. The page has no estimate flag; a generic page without the `Earnings Date` column is a fetch failure, not "no date" |
| ~~Twelve Data~~ | **retired 2026-10-12 (SC-48)** | | Its free plan is US-only and capped at 800 credits/day; FT spent ~3,400/day on it and every call failed (Yahoo supplied the data). No key use remains; the variable may stay in env unused |
| Congress trades | Bargo Congress API (`bargo.ai/free-apis/congress/v1`) | — | Free key (`FT_BARGO_API_KEY`, Bearer header): 100 requests + 1,000 rows/day, 250 rows/page; free tier serves only the last ~3 months, so FT keeps its own history in `congress_trades_raw`. Terms: visible attribution (Signals tab footer) and no bulk redistribution |
| Broker positions, SL/TP, invested USD | eToro Public API (`public-api.etoro.com`) | manual `.xlsx` statement upload | Key pair in env; 60 req/60 s shared limit; one call per 30-min sync; the sync transaction is `BEGIN IMMEDIATE` |
| Crypto quote | CoinGecko `/simple/price` | serve-stale | Demo key `FT_COINGECKO_API_KEY`; free Demo plan 10,000 calls/month and 100 calls/min (checked on CoinGecko's pricing page 2026-11-02: "Call credits /mo 10k, Rate limit /min 100" for the free plan). **Measured call volume (corrected v1.98.0):** before v1.98.0 FT made about 2,600 CoinGecko calls a day (every 15-minute refresh made 1 `/simple/price` plus 2 `/market_chart` per held coin × 13 coins = 27 calls × 96), almost all keyless and uncounted; `provider_daily` showed only the 96 `/simple/price` calls. Since v1.98.0 the refresh makes 1 keyless `/simple/price` per 15 minutes (96/day) plus 1 keyed `/coins/markets` for all held coins' 7d/30d changes at most once an hour (24/day), the 04:00 daily job makes 13 keyed `/market_chart` calls, and the indicator job's calls are counted too; every call is recorded in `provider_daily` as `coingecko` (keyless) or `coingecko_key` (Demo key) |
| Crypto history | CoinGecko `/market_chart` | — | Sequential w/ 2.5s gap |
| Crypto market screener | CoinGecko top 250 | — | SC-21 |
| Macro + Pal indicators | FRED | manual ISM entry | `FRED_API_KEY`. **Freshness (SC-49b, v1.85.0):** `data_as_of` = the newest observation date used (FRED) or the newest point of DefiLlama's array (stablecoin supply; a real dated element, so a provider that stops publishing stops advancing it). One rule per series in `internal/cryptoindicators/freshness` (cards, Diagnostics and the monitor all use it; age >= amber is amber, >= red is red): `pal_us2y` 5 / 8 US trading days; `pal_dxy` 14 / 21 calendar days (daily series published weekly, 6-11 day lag); `pal_cfnai` 95 / 120 calendar days from the observation date (dated the 1st, released ~3-4 weeks after month end: the real FRED release dates 2025-2026 give a longest normal wait of ~87 days; a fixed number was used rather than "next release + 7 days"); `universal_stablecoin_supply` 3 / 5 calendar days. A fresh refresh time with an old data date is stale. Error pill still takes precedence; stale data is never hidden |
| FX EUR→USD | Frankfurter (`api.frankfurter.dev/v1`) | stored rate, then static 1.08 | No key; moved from `frankfurter.app` (v1.80.0) |
| Stocks Fear & Greed | CNN `production.dataviz.cnn.io` | stale cache ≤ 6 h | Unofficial; answers HTTP 418 unless a cnn.com `Referer`/`Origin` is sent (sent since v1.80.0). Fragile: the daily warm-up alerts if it still fails |
| Crypto Fear & Greed | alternative.me | stale cache | Stable |
| News (stocks) | **Free publisher RSS** (cut over 2026-10-13) | stale cache | **Tier A (displayed):** CNBC Top News, BBC Business, Nasdaq Markets. **Tier B (backup, fetched every run so its health is measured, displayed only when < 2 tier-A feeds are healthy or < 10 tier-A items are under 24 h old):** MarketWatch Top Stories, The Guardian Business. No key. Headline, source, time, link out, plus the feed's own summary snippet (≤ ~200 chars) when it supplies one; no article body is fetched or stored. Merge deduped by URL and normalised title, newest first, per-feed attribution, a dead feed never blanks the tab; per-feed health `rss_market_<key>` in the monitor (one alert per outage names the feed). A feed can be dropped without a deploy: `meta.market_news_disabled_feeds` (comma-separated keys: cnbc, bbc, nasdaq, marketwatch, guardian). **NewsAPI is a disabled fallback, not a source** (Fin, 2026-10-19: the planned ~2026-10-27 code removal is cancelled). RSS is the default, including on a rebuilt database where `meta.market_news_source` is unset; the NewsAPI path runs only if that setting is explicitly `newsapi`, and no call is made otherwise (provider counters: one call on 2026-10-12 and 2026-10-13, none since). `NEWSAPI_API_KEY` stays in `/etc/ft/env`, and the startup missing-key alert only asks for it when the fallback is selected. Terms: see §13 entry. RSS requests use the User-Agent `Mozilla/5.0 (compatible; FT-Dashboard/1.0)` (no URL: Nasdaq's CDN resets connections otherwise) |
| News (crypto) | Publisher RSS (CoinDesk, Cointelegraph, The Block, Decrypt) | stale cache | No key. (CryptoPanic and CryptoCompare are no longer used; CryptoCompare's stale health row was removed) |
| Sector ETFs | Yahoo daily closes | — | 36 ETFs × 1 call/day |
| Shared series (ITC Phase 0) | FRED history (120/min limiter), Coin Metrics Community (keyless, BTC, CC BY-NC 4.0, under its 6,000 per 20 s window), Yahoo chart history (6 s apart, retry on 429) | — | Providers `series_fred`, `series_coinmetrics`, `series_yahoo`: each call through `health.Record` and so `provider_daily`; errors scrubbed of keys. Not in the free catalog: `CapRealUSD`, `FeeTotUSD`, `RevAllTimeUSD`, `NVTAdj` |
| Insider / 13F filings | SEC EDGAR | — | Daily ingest; 13F on demand |
| Video digests | Anthropic API via the governor | — | Haiku; packages come from the Jarvis yt-dlp pipeline |
| ETF flows (crypto) | Farside via the Playwright cron | live HTTP for the card after 36 h | **Freshness (SC-49):** the card and the chart show the data's own date ("as of …" / "latest data …"); a badge appears by US trading days since that date (none ≤ 2, amber 3–4, red ≥ 5; never hides data); computed server-side from `crypto_indicators.data_as_of` (card) and the chart's last bar, so both use `marketdata.USTradingDaysSince`/`StaleLevel`. The 36 h file-age rule stays a *fetch* decision only. Settings → Diagnostics shows newest row, age and scraper last success. The cache file holds ONE series (BTC spot-ETF aggregate, newest-first, 90 rows), so one as-of covers card and chart; there is no ETH-flow series. **Trailing zero row (v1.83.2):** Farside lists the current day with `totalM = 0` until it publishes; when the newest row is 0 and the next-older is non-zero, the newest is ignored for the as-of date (`providers.EffectiveAsOf`, used by the card, the chart endpoint and the monitor). The chart endpoint `/api/crypto-indicators/etf-flow/history` returns `asOf`, `ageTradingDays`, `staleLevel` |

**Request-driven feeds** (CNN F&G, both news feeds, alternative.me) are only fetched when a tab/card is opened and cached 60 minutes; a **daily 06:30 UTC warm-up** (`internal/server/warmup.go`) runs the real handlers once so they stay fresh, and sends a Telegram alert for any that still fail. The monitor allows them 36 h. All provider calls go through `health.Record` (Spec 7), which also feeds the per-day counters. **At startup** FT sends one Telegram alert naming any missing required provider variable (names only).

## 8a. Shared series layer and shadow snapshots (ITC Phase 0)

Daily SHADOW snapshots of free indicators; the locked composite, weights and bands are untouched. Package `internal/series`, migration 0079 (0080 adds the `shiller` provider; 0081 leaves the provider list to the Go check), seed list `internal/cryptoindicators/definitions/series_seed.json` (106 series since v1.167.0: Fear & Greed, two stablecoin series and six tracked-coin series; before that 97 since v1.164.0: ITC Wave 1 added `shiller_cpi` and six `d_{btc,eth}_*` regression ratios; before that 90 since v1.163.0: the price engine added the ETH price; before that 89 since v1.161.0: Risk v2 added 11, below; before that 78 since v1.151.0: batch B added 10 — Shiller's CAPE, total-return CAPE, excess CAPE yield (his equity risk premium measure), 10-year yield, S&P price, dividends and earnings; BTC market cap expanding standard deviation and the MVRV Z-score; US net liquidity; before that 68 since v1.150.0: Phase 1A Stage 2 batch A added 26 — credit spreads (ICE BofA high-yield and investment-grade, history from Dec 2023 only, said so in the series note), NFCI, STLFSI4, VIX, PCE, core PCE, core CPI and PPI all commodities (PPIACO) with year-over-year versions, unemployment, payrolls and their monthly change, jobless claims, recession probability, Sahm rule, real GDP and its year-over-year, industrial production, consumer sentiment, advance retail sales, and BTC unrealized profit and NUPL derived from existing series; before that 42 since v1.149.0: the 23 of Phase 0 plus Stage 1 of Phase 1A — 5 more Coin Metrics BTC series (active addresses, transactions, fees, price, supply), 3 derived (fees in USD, Puell multiple and its 365-day mean) and 11 FRED (Treasury yields, effective funds rate, real yield, breakeven, Fed assets, reverse repo, TGA, broad dollar, NBER recession flag)). 

- **Tables:** `series_def` (registry), `series_obs` (raw and derived, PK series+date, upsert on revision), `series_state` (freshness, last error), `shadow_snapshots` (latest value per enabled series per day, `score` NULL).
- **A series is a definition:** the seed syncs into `series_def` at boot (never deletes; a hand-inserted row is picked up). Derived series are JSON transforms (ratio, difference, product, yoy, change, rolling mean, expanding percentile, expanding standard deviation, expanding z-score, linear combination with one scale coefficient per input, running sum, drawdown from the running high, log-trend gap, mean of started inputs), causal: the value at D never changes when later data arrives (unit-tested for the new ops by running them on a prefix and on the whole series).
- **Shiller provider (v1.151.0):** monthly series from Robert Shiller's `ie_data.xls`, read from shillerdata.com (the Yale copy stopped updating in Oct 2023). The download link is taken from the page on every run (https, wsimg.com or shillerdata.com hosts only); the file is read by `internal/series/xls.go` (a small .xls reader, because the repo only has `.xlsx` support) and cached 15 minutes so one run downloads once. The parser checks the header row and the first and last rows and **fails loudly** on any change: an error, nothing written, the series goes stale. No licence or use terms are stated on either site; the workbook's Disclaimer sheet gives no accuracy guarantee; personal use only, Shiller attributed in each series. **Provisional month:** the newest month (a few days' close, estimated CPI and earnings) is stored and shown, overwritten as Shiller revises it, and **left out of percentiles and z-scores** (derived statistical ops drop it; the API's percentile is taken at the last finalised month and says which: `provisional`, `percentileAsOf`; history marks `provisionalLast`).
- **Risk v2, BTC cycle score (v1.161.0, shadow, not validated):** `d_btc_cycle_score`, 0-100, low = cheap against its own history. Mean of `d_btc_cycle_price_group` (price / 1,400-day average, drawdown, log-trend gap) and `d_btc_cycle_onchain_group` (MVRV, Puell); each input is its expanding percentile with 365 values first. The log-trend gap is ln(price) minus a line refitted daily on data up to that day (log days since 2009-01-03, 730 prices first, the minimum Addendum 2 was tested with). An input is left out of a mean only before its first ever value; after that a day missing any input has no value, so the score carries the oldest input's date (normally two days back at 00:45). **Stale:** the score and its two groups (`blank_when_stale`) return no `latest` (reason in `noValue`) and a NULL snapshot once over their 4-day limit; history stays. All other series keep showing their last value. The 9e log-band and 200-week indicators (from `btc_price_history`) are separate and unchanged. **Card (v1.162.0):** read-only, top of Crypto Indicators > Price & Risk (`web/risk-v2.js`, content and helpers in `web/risk-v2-math.js`): score, zone on the rounded score (Low 0-25, Mid 26-69, High 70-100), both groups, five inputs with percentiles, days since halving and since the last top (`LAST_TOP`, set by hand), zone history chart and the "where it would have misled" table (fixed text). Since v1.165.1 both groups and all five inputs are shown as at the score's own date (fetched from the history endpoint when newer values exist), so they average to the score; with no score each row shows its own newest date. A stale input shows "No score" and names the input. **MSTR watch (v1.166.0):** a small score block (`renderScoreBlock` in `web/risk-v2.js`, same zone, stale and same-date code) sits beside the funding column: score, zone, date, both groups, two fixed lines and a link to the full card. It reads `/api/series`; `/api/mstr-watch`, `status.json` and the alerts are untouched, and the two are never combined into one verdict. No score = "No score" and why; funding health still shows. No alert. The card also shows BTC price coloured by zone, the share of days in each zone (all history and past 4 years) and the short-term stretch (`d_btc_corridor_position`, not part of the score).
- **Price engine (ITC Wave 1, v1.163.0-v1.164.0, shadow):** `web/price-engine.js`, one chart block with an asset picker (BTC, ETH, S&P 500, Nasdaq-100, Russell 2000, gold, WTI, DXY) used on Crypto Indicators > Price & Risk (opens on BTC) and Macro & Markets > TradFi (opens on the S&P 500). Everything is computed in the browser from stored closes; each group of views is its own file registered with one line in `VIEWS`. Weekly = last close of the ISO week, the running week marked provisional; a non-positive close (WTI, 2020-04-20) is left out. Opens on price with moving averages, fall from the high and RSI. Trend views (`price-trend.js`): moving averages, 20-week/21-week support band, golden/death crosses, Mayer multiple. `cm_eth_price_usd` (from 2015-08-08) is the one new stored price. Momentum and risk views (`price-momentum.js`): MACD, Bollinger Bands, volatility, correlation (shared dates only) with an 8x8 table, BTC against DXY, ratio of any two assets. Regression views for BTC and ETH (`price-regression.js`), each day refitted on data up to it: log regression, fair value (days at or below the line at the time), rainbow (expanding 5th to 95th percentiles of past gaps), FT corridor (140-day average with expanding 5th/95th percentile bands; not Cowen's Corridor). Stored nightly for possible later scoring: `d_{btc,eth}_price_vs_140d`, `d_{btc,eth}_mayer`, `d_{btc,eth}_corridor_position` (op `vs_rolling_mean`). Returns views (`price-returns.js`, close to close, nothing stored): running ROI over 30 to 1460 calendar days, one-year ROI against its expanding 10th/50th/90th percentiles, monthly and quarterly tables, average return by calendar month (finished months only) and by weekday, year to date against earlier years, calendar years with the deepest fall inside each year. Cycles views (`price-cycles.js`, paths set to 1.0 on day 0, start dates named in hindsight, nothing stored): BTC and ETH after cycle bottoms, peaks and halvings (dates in `price-cycles-math.js`; ETH uses its own high or low within 180 days of the BTC date), every asset since its first stored close, the S&P 500 in bear and bull markets (20% rule on closes) and after 10-year minus 3-month inversions, with the low in the next 730 days. Extras (`price-extras.js`, nothing stored): Pi Cycle top (111-day against 2 x 350-day average) and bottom (150-day EMA against 0.745 x 471-day average) for BTC, moving average strength (0 to 6 of the 20/50/100/200-day and 20/50-week averages), days since a big one-day move (5/10/20% crypto, 2/3/5% others), cheapest weekday and day of the month over 3 years and all history, and Benford's law.
- **S&P 500 valuation (ITC Wave 1, v1.164.0, shadow):** `web/valuation.js` on Macro & Markets > TradFi, worked out in the browser from the Shiller columns and FRED DFII10: CAPE, total-return CAPE, excess CAPE yield, trailing PE, earnings and dividend yield, equity risk premium (from 2003), and real price, earnings, dividends and total return. Each has its past-only percentile (120 months first; the provisional month left out). Ratios stop where Shiller's earnings or dividends stop. `shiller_cpi` is stored for this.
- **Sentiment and stablecoins (ITC Wave 1, v1.167.0, shadow):** `web/sentiment.js` on Crypto Indicators > Price & Risk: Fear & Greed with a 90-value average and BTC, stablecoin supply (all dollar-pegged, and USDT) with its 30-day change, and the supply ratio (BTC market cap / all stablecoins). Own shadow series `am_fear_greed` (alternative.me, from 2018-02-01), `dl_stablecoins_usd` and `dl_usdt_usd` (DefiLlama, from 2017-11-29), fetched by the 00:45 job; the composite's own inputs are separate. Missing days stay gaps. Migration 0081 leaves the list of series providers to the Go check.
- **Tracked-coin market cap (ITC Wave 1, v1.167.0, shadow):** `web/market.js` on Crypto Indicators > Price & Risk: total with its past-data-only log trend, distance from trend, BTC share beside FT's stored CoinGecko dominance, altcoin market cap, altcoin season index (50 largest, 90-day gain against BTC, 30 needed), and a market cap calculator. Own job at 01:20 UTC (`RunBasket`, same shadow switch); the 00:45 job leaves it out. Coins: `internal/series/basket_coins.json` (76, no stablecoins, wrapped, gold-backed or duplicate-chain entries). Stored: `bk_total_usd`, `bk_btc_share`, `bk_eth_share`, `bk_alt_index`, `bk_coins`, `d_bk_log_trend_gap`. A day is held back while a coin worth over 1% of the last total has been missing for 7 days or less. On 2026-12-21 the total was 74% of CoinGecko's and BTC's share 73% against 54%: free data has no SOL or TRX, and no BNB after April 2019.
- **Risk dashboards (ITC Wave 3, shadow, not validated):** cards at the top of the Macro & Markets sub-tabs (`web/dash.js`), stored nightly, blank while an input is stale. Inputs are sampled every Friday as they were known then (op `asof`): monthly figures from one month after their month ends, quarterly surveys 3 months after their date, weekly ones 7 days later. History uses revised data and flatters the record. **Live reading:** `/api/series` also gives these series `live` (`internal/series/live.go`): the same definitions run in memory with the newest published figures, no delay (the yield curve still counts finished months), not stored. The cards show it; stored history, snapshots, charts and tests keep the delays.
  - **Recession risk** (Growth & Labor, `recession.js`): two counts, never merged. Early warning `d_rec_early_count`: curve inverted in 3+ of 18 months, bank tightening above 20%, NFCI above 0, permits down 10%+. Now `d_rec_now_count`: Sahm 0.5+, industrial production below a year earlier, payrolls falling over 3 months, claims up 15%+. New FRED series: `fred_permit` (PERMIT), `fred_drtscilm` (DRTSCILM).
  - **Liquidity risk** (Rates & Liquidity, `liquidity.js`): `d_liq_score`, weekly, 0 to 100, high = tight: the mean expanding percentile (156 weeks first) of net liquidity over 13 weeks and M2 year on year (both turned round), NFCI, the broad dollar over 13 weeks and the 10-year real yield over 13 weeks. Zones on the rounded score: 0-30 Loose, 31-69 Neutral, 70-100 Tight.
  - **S&P 500 risk** (TradFi, `spx-risk.js`): `d_spx_risk_score`, daily, 0 to 100, high = stretched: the mean of a price group (percentiles of price / 1,000-close average, fall from the high, gap from a constant-growth line; 2,520 closes first) and a valuation group (percentiles of CAPE and of the excess CAPE yield turned round; 120 months first, finalised months, stale after 100 days). Zones: 0-25 Low, 26-69 Mid, 70-100 High.
  - **Business cycle** (Growth & Labor, `cycle-risk.js`): `d_cycle_score`, one value per month end: the mean of expanding z-scores (120 months first, limited to -3 to +3, at least 4 inputs) of industrial production, payrolls, real retail sales and real income without transfers (year on year), and unemployment over 12 months and claims year on year (both sign flipped). Phase from the level and the 6-month change: Expansion, Slowdown, Contraction, Recovery. The label moves only after the same new phase has shown 3 months in a row; the month's own phase is shown beside it. New FRED series: `fred_rrsfs` (RRSFS), `fred_w875rx1` (W875RX1).
- **MVRV Z-score** (`d_btc_mvrv_z`) is (market cap − realized cap) / expanding-window standard deviation of market cap, using data up to each date; the commonly published version divides by the standard deviation of the whole history, so its past values change as data arrives and these do not. Net liquidity (`d_net_liquidity_usd_mn`) = WALCL − TGA − 1000 × reverse repo (the last is in USD bn).
- **Job 00:45 UTC**, switch `series_shadow_enabled` (shipped off; on in production since 2026-12-06). One failing series sets only its own `last_error`.
- **Job 01:30 UTC, display series (ITC Wave 2):** `macro_seed.json`, schedule `national` (every night) or `states` (Saturdays, after national); same switch, no snapshot unless a definition asks for one, not in the alert checks. Migration 0082 adds `schedule` and `snapshot` to `series_def`. The "More charts" picker on a Macro & Markets sub-tab lists the entries of `web/macro-charts.js`; nothing loads until one is picked (`/api/series?ids=`). A new FRED chart is one line in each of those two files, no code. Housing is a sub-tab with only the picker.
- **Job 02:00 UTC, crypto display series (ITC Wave 4):** `crypto_seed.json`, schedule `crypto`; same switch, no snapshot, not in the alert checks, never read by the composite. Charts are entries of `web/crypto-charts.js`, behind the same "More charts" picker in Crypto Indicators; `more: '<chart id>'` in `macro-pages.js` opens a sub-tab on that chart.
  - **Derivatives** (sub-tab; `internal/series/derivs.go`): BTC and ETH USDT perpetuals on Binance, Bybit and OKX (public APIs, no key): funding per UTC day x 365, open interest in USD, share of accounts net long; Deribit options open interest and put/call ratio. Readings are at the end of the UTC day. Bybit publishes both sides of each contract, so it is halved. The open interest total needs all three exchanges; account shares are never averaged. Binance keeps 30 days and Deribit none, so those lines grow from the first run.
  - W2-01 Rates and credit: target range, 11 Treasury maturities, curve on any date (against 1 month and 1 year earlier), spreads, spread paths after each inversion and its end (inversion rule as in the price engine: 10 negative readings in a row, one start per 365 days; it ends at the first 10 readings in a row at or above zero), real rates, spreads and curve, breakevens, credit spreads.
  - W2-02 Money, dollar, stress and volatility: 19 charts. `d_global_liquidity_usd_mn` = Fed assets less TGA and reverse repo + ECBASSETSW x DEXUSEU + 100 x JPNASSETS / DEXJPUS (USD mn), on the Fed's weekly dates, Bank of Japan by its newest finished month. CURRCIR is discontinued: WCURCIR instead.
  - W2-03 Inflation: 7 charts with a Level / Year on year switch, 9 CPI categories. Category contributions are skipped: BLS refuses automated downloads of its weights table.
  - W2-04 Labor: 20 charts (unemployment, claims, participation, payrolls, openings and quits, KC Fed). Challenger job cuts are skipped: no free series.
  - W2-05 Growth, income and business: 31 charts. Replaced IDs: net saving W201RC1Q027SBEA, real GNI A023RX1Q020SBEA, manufacturing confidence BSCICP02USM460S (the BSCICP03 series stopped in January 2024). Skipped: AI investment contributions, data-centre investment, AI adoption by firm size (official files are spreadsheets only).
  - W2-06 Recessions: 6 charts and the table of past recessions (start, end, length, rise in unemployment, largest fall in the S&P monthly average). The CLI uses USALOLITOAASTSAM: the normalised series stopped in January 2024.
  - W2-07 Housing: 17 charts. Zillow's index comes through FRED. Price-to-rent `d_price_to_rent` = Case-Shiller over CPI rent, first month = 100. The four MBA charts are on hold (paid).
  - W2-08 Credit & Debt (Rates & Liquidity): 17 charts on banks, borrowing, wealth shares by group (Fed Distributional Financial Accounts) and federal debt. The yearly deficit is a running 12-month sum of the monthly series, not FYFSD.
  - W2-09 States: 204 series (unemployment, initial and continued claims, population for 50 states and DC), fetched on Saturdays. Views in `macro-states.js`: tile map and per-state lines, Sahm rule per state and how many are at 0.5 or more, how many have unemployment above a year earlier, how many have 4-week claims above a year earlier, and claims as a share of population against a typed threshold. Every count says how many states had data.
  - **Mining** (On-chain, More charts): hash rate with 30 and 60 day means, hash ribbons (days the 30-day mean is below the 60-day one, and the cross back; `crypto-custom.js`), miner revenue (issuance + fees, USD), hash rate / price, blocks per day, mean block size and difficulty (mempool.space).
  - **Supply and valuation** (On-chain, More charts): new coins, supply inflation, stock to flow (ratio only, no price model), fees with a 7-day mean, realized price, thermocap (running issuance + fees in USD from July 2010), MCTC and RCTC.
  - **Breadth** (sub-tab; `internal/series/breadth.go`): over the coins of `basket_coins.json`, percent above the 50 and 200 day mean, rising / falling coins, their running sum, absolute breadth and the median distance from the highest close. At least 30 coins a date; a date with under 90% of the coins priced the day before is left out until the feed catches up. Labelled for survivorship bias. The whole price history is read each night; only the daily counts are stored.
  - **Network activity** (On-chain, More charts): active addresses and transfers with 30 and 365 day means, addresses with a balance, transfer volume, NVT (market cap / 90-day mean volume) and velocity (365-day volume / market cap). Volume is Blockchain.com's estimate, net of change; it can lag by weeks and then shows as stale.
  - **Ethereum** (On-chain, More charts): ETH and BTC supply set to 100 on a chosen start date (`crypto-custom.js`), and the net change over 30 and 365 days.
  - **Hyperliquid** (Derivatives, `internal/series/hyperliquid.go`): BTC and ETH funding (history from May 2023), open interest and 24-hour volume (one reading a day, forward only). Its open interest is shown as published and never added to the three-exchange total.
- **Simulators (ITC Wave 5, shadow):** `web/price-sims.js`, group Simulators of the price engine (Price & Risk and TradFi): regular buying against paying it all on day one, selling in steps at typed levels against holding, and asset against benchmark. Worked out in the browser from stored closes; no fees, tax or dividends; no suggested levels and no search for the best setting.
- **Politics and presidential terms (ITC Wave 5, shadow):** `web/politics.js` on TradFi, 14 charts and tables behind a picker, worked out in the browser from stored series; no new series. `web/politics-data.js` is the hand-typed table of presidents and House and Senate control since 1928 (sources in the file; known to 2 January 2029, blank after). A month belongs to whoever held office on its first day, a year to whoever held it on 1 July. Fewer than 5 separate periods: greyed. S&P 500 since 1928 uses Shiller's monthly averages.
- **Company figures on the stock detail page (ITC Wave 5, context only):** `web/stock-facts.js`, 16 charts and tables behind a picker (P/E, P/B, P/S, earnings yield, market value, EPS, dividends, revenue and net income, capital spending, assets, liabilities and debt, shares, current and quick ratio, debt to assets, ROE and ROA, big tech capital spending). `internal/stockfacts` reads SEC company facts (`FT_SEC_CONTACT`, one call a second) and Yahoo weekly closes for stocks held or watched plus six big tech names, Saturdays 03:00 UTC, behind `series_shadow_enabled`; `ft stock-facts` runs it by hand. Tables `stock_facts`, `stock_facts_state`, `stock_week_closes`, `stock_splits` (migration 0083). Every figure is the first one filed, used from its filing day; four-quarter sums are blank if a quarter is missing; a report over 200 days old is not carried. Companies without US 10-K and 10-Q reports, funds and warrants: "not available". Not linked to thesis scores, `crypto_indicators` or the composite. Off in demo mode (`/api/stock-facts`).
- **Freshness:** ok / stale / error / never in Diagnostics (`series[]`); Optional monitor checks, so **no Telegram alert**.
- **Isolation:** nothing writes the crypto indicator, snapshot or composite tables; tests scan the code both ways (`isolation_test.go`).
- **Read API (Phase 1B, v1.149.0, cookie auth, no broker data):** `GET /api/series[?group=crypto|macro|tradfi&family=M01]` returns every enabled series with `latest`, `change`, `percentile`, `freshness` and the label `shadow: not in the composite`; `GET /api/series/{id}/history[?from=&to=]` returns dates and values in columns (at most 30,000 points, oldest cut first, `truncated` says so). **`change.abs`** is always the absolute move in the series' own unit: over the value on or before 28 days earlier (`basis` `4w`), or over the previous observation for monthly and quarterly series (`prev_obs`). **`change.pct`** is given only when the series has never been zero or negative and is not itself a rate (`%`, `pct pts`, `0/1`, `ratio`); otherwise it is absent and `pctNote` says why: never a percent change near zero. **`percentile`** is the share of observations dated on or before the latest one that are at or below it (an expanding window, no look-ahead); absent below 30 observations. The Diagnostics panel (Settings) lists every series' freshness.
- **CLI:** `ft series-backfill`, `ft series-report` (§11). Not yet: tabs, charts, alerts, scoring.

## 9. Environment variables

In `/etc/ft/env` (mode 0600, root:root). Names only — values never leave that file.

**Set on Jarvis today:** `FT_FINNHUB_API_KEY`, `FT_TWELVEDATA_API_KEY`, `FT_GITHUB_TOKEN`, `FRED_API_KEY`, `NEWSAPI_API_KEY`, `FT_COINGECKO_API_KEY`, `FT_ANTHROPIC_API_KEY`, `FT_ETORO_API_KEY`, `FT_ETORO_USER_KEY`, `FT_BARGO_API_KEY` (SC-47). **Not yet set unless noted in §13:** `FT_TELEGRAM_BOT_TOKEN`, `FT_TELEGRAM_CHAT_ID` (needed by the connectivity monitor and the LLM budget alerts; the Telegram bot itself keeps its own copy in `/etc/ft-bot/env`).

**eToro key pair — easy to swap by mistake:** `FT_ETORO_API_KEY` is the *Public Key* shown on eToro's settings page (sent as `x-api-key`); `FT_ETORO_USER_KEY` is the long key generated by "Create Your API Key" (sent as `x-user-key`). Swapped keys give a 401.

**Read by the code, optional / defaulted:** `FT_HTTP_CONTACT` (contact for the non-SEC public feeds; unset = none sent), `CRYPTOPANIC_API_KEY`, `FT_TELEGRAM_BOT_TOKEN`, `FT_TELEGRAM_CHAT_ID`, `FT_ETORO_API_BASE`, `FT_VIDEO_DIGEST_ROOT` (default `/var/lib/video_digest`), `FT_THESIS_REPO_OWNER` / `_NAME` / `_DIR`, `FT_THESIS_SYNC_EVERY` (5m), `FT_CRYPTO_INDICATORS_DATA_DIR`.

**SEC requests:** `FT_SEC_CONTACT` ("Name email", a monitored mailbox; sent to sec.gov only, never logged). The insider Form 4 ingest and the 13F refresh use it too (v1.158.1): unset or invalid = no SEC request.

**Runtime:** `FT_ADDR` (`:8081`), `FT_BASE_URL`, `FT_DB_PATH`, `FT_SESSION_DAYS` (30), `FT_COOKIE_SECURE`, `FT_COOKIE_DOMAIN`, `FT_REFRESH_INTERVAL` (15m; 0 disables).

Backups have their own credentials outside `/etc/ft/env` (`/etc/ft/backup.env` and the backup tools' own config — see SC-37 in the change log). The Google Drive mirror uses an rclone remote owned by user `curran`, scope `drive.file`.

## 10. Iteration loop

As actually practised (the laptop has no Go toolchain; the server's GitHub deploy key is read-only):

1. Claude.ai (ai) writes a build handover; Claude Code (cc) confirms its premises against the code before building.
2. cc edits `/opt/ft/src` on Jarvis as user `ft`, then `go build ./... && go vet ./... && go test ./...` there (Go 1.26).
3. Commit on Jarvis — code plus this spec: `tools/spec_archive.py bump` (short entry in §13, full entry in the archive), the affected sections 1–12 and the `reference_reviewed` marker; `tools/spec_archive.py check` and `go test ./internal/scorecards/` must pass.
4. `sudo /opt/ft/bin/deploy.sh` — pulls, builds, installs, installs `ops/bridge/ft-bridge-spec` to `/usr/local/sbin` (the timer runs that copy, not the repo's), restarts, checks `/healthz`, then compares the four `ops/bridge` scripts in `/usr/local/sbin` with the repo and exits 5 with an error if any differ (fix: `sudo ops/bridge/install.sh`).
5. Update the live spec row in the DB from the committed file. The Drive mirror picks it up within 10 minutes.
6. Bundle the commit back to the laptop clone (`~/ft-src`) and `git push` to GitHub from there.
7. cc writes a status report for ai covering each acceptance criterion, including anything not verified.

## 11. CLI subcommands

```
ft                                        run server
ft serve                                  run server (explicit)
ft seed [--user-id N]                     load Fin's holdings
ft daily [--user-id N] [--days 365]       daily job (history, calendar, beta, 12m vol, market stats)
ft market-stats-refresh                   SC-57: 52-week range, all-time high, market cap for the stock watchlist
ft backfill-bars [--user-id N] [--range 2y]   Spec 9c daily OHLC
ft perf-derive [--user-id N]              Spec 9d derive closed_trades + snapshots
ft sector-backfill [--months 14]          Spec 9f one-off ETF history
ft sector-ingest                          Spec 9f manual daily ingest
ft nexus-ingest | nexus-backfill | nexus-compute | nexus-fundamentals    SC-36 AI Nexus
ft video-digest-preview --video-id ID [--prior with|without|both]   SC-52 P0: run one extraction without storing it (prints the sanitised result, its cost and what the model said before sanitising)
ft video-digest-reground                  SC-43 re-ground stored digest timestamps (no LLM call)
ft token create --user-id N --name X      mint a bearer token (plaintext shown once)
ft token create-mcp ...                   mint a read-scoped token for the MCP connector (SC-41)
ft token list                             list tokens (no plaintext)
ft token revoke --id N [--user-id N]      revoke a service token
ft snapshot [--now] [--dry-run] [--week-start YYYY-MM-DD]   SC-46: take the weekly FT snapshot now (build, compare, save to ft_snapshots, write the Drive file, Telegram note); --dry-run prints the Markdown and saves nothing
ft etoro-import [--user-id N] [--dry-run] FILE.xlsx...   import eToro statements (merged by Position ID, SC-50; capital flows reconciled to the Account Summary, SC-52 P4); --dry-run only parses and prints the reconciliations
ft crypto-tracking-import [--user-id N] [--dry-run] FILE.xlsx   import Fin's Crypto Register into `crypto_tracking` (idempotent; the dry run lists new/updated/unchanged and unmatched names; no LLM, no alert)
ft series-backfill [--only ID,ID] [--dry-run] [--refetch]   ITC Phase 0: full history for the shared series; resumable (skips series with rows unless --refetch); needs series_shadow_enabled = on
ft series-report                          ITC Phase 0: each shared series with rows, dates, state, last error (read-only)
ft oauth status | revoke-all | revoke-client --id ID | create-client [--name N] [--redirect URI] [--secret]   SC-41b OAuth sign-ins
ft mstr-watch-refresh [--no-fetch] [--dir DIR]   manual MSTR watch run (needs FT_SEC_CONTACT unless --no-fetch)
ft mstr-watch-alerts [--dir DIR]          dry run: funding health by week and the alerts the history gives; sends nothing
ft help
```

`ft help` was brought in line with this list in v1.79.0.

## 12. What's deferred — known queue

Current as of 2026-10-12 (verified against the code and the repo unless marked):

| Item | Purpose | Status |
|------|---------|--------|
| P5 — FT snapshot report | Weekly snapshot persisted in the DB with deltas and 4-week trends, rendered to `FT-Bridge/reports/ft-snapshot.md` | **Built (SC-46, v1.86.0).** Phase 2 (P5b: read-only connector tools `get_snapshot` / `get_trends`) is a proposal only, awaiting Fin |
| SC-43 P2 / SC-54 frame reads | Vision read of chart frames; fill the Cowen snapshot columns left NULL in P1 (200WMA, log band, dominance, ETH/BTC) | **Partly built (SC-54).** Chart frames of every new public Jordi and Cowen video are read automatically, by the 09:15 sweep or `jordi-watch.timer` (§4), into `video_frame_reads`; 61 digests by 2026-12-23, about $0.14 in total. Older videos are read only on request (`ft video-digest-frames`). Not built: nothing feeds `cowen_weekly_snapshot` from the reads, so those four columns are still NULL. |
| SC-52 P2 transcripts | Full transcripts stored and searchable | **Built (v1.88.0).** Every complete package is stored by the daily sweep (and `ft transcripts sync`), digested or not; plain-text 22v Whisper transcripts load with `ft transcripts import` (SC-67, id `22v-<n>`, no timestamps). Keyword and phrase search only (FTS5): CLI, `GET /api/transcripts/search` and the `search_transcripts` connector tool; there is no search box in the web UI. |
| SC-52 P1 login regime card | Jordi regime proposal on login | **Built (v1.92.0).** Cowen has no card (manual). |
| SC-43 P3 / P4 | Mention-to-holdings linking (P3); digest query tool (P4) | **P3 built (SC-80/81), panel OFF:** `video_links` (nightly, exact alias/symbol or trusted resolved ticker; no fuzzy, no LLM; D6, D7) and the holding-detail panel "What Jordi & Cowen said" (`GET /api/holdings/{kind}/{id}/commentary`), off until `video_links_panel` = on, which waits for a 100-link audit at 98% precision. P4 not built. |
| ITC indicator expansion, Phases 1-4 | Charts, tabs, Risk v2, cycle-phase layer, regime alerts, shared Telegram gate, scoring of shadow series | **Phase 0 (v1.147.0), Phase 1 charts and tabs (v1.149.0-v1.157.2) Risk v2 series and card (v1.161.0-v1.162.0) and the ITC Wave 1 price engine, its extra chart groups, S&P 500 valuation, sentiment and tracked-coin market cap (v1.163.0-v1.167.0) built, §8a.** The rest waits on Fin. The 9e Phase 2/3 extras (MVRV-Z, Global M2, funding/OI, TOTAL3, backtest view, weights UI) are not built |
| SC-04 batch automation | Thesis updates at scale | Parked pending Fin's decisions on model / scope / sourcing |
| Cron scrapers (Farside) | Restore on the Lenovo, or replace | **Farside: fixed 2026-10-11** — three post-migration causes: cron logs pointed at `/var/log` (now `~curran/logs`); `curran` could not write `/var/lib/ft/data/{farside,capitol-trades}` (joined group `ft`, dirs `curran:ft` 2775; `/var/lib/ft` stays 750); Playwright and Chromium were missing (installed v1.60; all in `ops/scrapers/install.sh`, logrotate keeps 8 weekly logs). **Capitol Trades: replaced by Bargo (SC-47, 2026-10-11)** — the cron was removed. Farside: the ETF-flow **card** stays live regardless (FT ignores a cache file older than 36 h and fetches directly), but the **chart** reads the cache file with no freshness check, so a stale file shows silently |
| Manual eToro statement fallback | Retire or keep as break-glass | Kept (permanent break-glass). Fixed 2026-10-11: wallet scoping, live units, SU/SU.PA matching, audit rows (see §5). Remaining limit: a statement can't see partial closes (when live data exists it no longer proposes updates from the statement). Still open: the performance importer's handling of multi-year statements (whole statement attributed to the End-Date year), "Income from Refunds" in the Financial Summary, and its €-only reconciliation warning — ai to spec |
| eToro crypto | First real eToro-held crypto position | Path is test-only; FT's EUR-based crypto refresh may recompute the USD cost fields SC-44 writes — check on first use |

*(older queue — checked 2026-10-12 against the code and the spec files in the research repo:)*

| Spec | Purpose | Status |
|------|---------|--------|
| 9e (old numbering) | Correlation matrix tracking | **Not built** (no matrix code; the only correlation in FT is the score-vs-outcome calibration, SC-38). Original rationale (30+ positions) not re-checked |
| 9h | Real-time technicals monitoring (Finnhub WebSocket level breaks) | **Not built** (no WebSocket code). Note Finnhub's free tier is rate-limited to 60 calls/min (§8) |
| 9i | *(label corrected)* The repo spec `FT_Spec_9i` is "Three-Framework Integration Architecture v1 (draft)". The crypto scoring engine shipped as D25 (§3, §5); the stock-side status of 9i was **not verified** | Mixed; see note |
| 16 | Alert strategy overhaul | **Closed as unverified (2026-10-13):** no record of it in the archive or backlog; SC-35 (Percoco levels + alert intelligence, §5) shipped later. Reopen only if Fin names it |
| 13 (numbering collision) | "Test coverage" vs "Score automation engine" — rename one | **Closed as unverified (2026-10-13):** the archive records Spec 13 = test coverage as shipped (v1.4, 2026-05-18); no second "Score automation engine" 13 exists in the archive, backlog or repo. The only numbering collision on record is SC-36 vs SC-40, resolved in v1.61.0 |

## 13. Recent changes and the archive

The ten newest changes, newest first, short form (≤ 800 characters). Full text and every older change: `docs/spec-archive/` (`INDEX.md` maps versions to files), mirrored to Drive `FT-Bridge/spec/archive/`. Anything that must stay true is in sections 1–12.

### v1.167.0 · 2026-12-24 · pass 197 · ITC Wave 1, batch 2: sentiment and tracked-coin market cap

**Sentiment and tracked-coin market cap (shadow).** Two blocks on Price & Risk: Fear & Greed, stablecoin supply and supply ratio; tracked-coin market cap, BTC share, altcoin season index and calculator (§8a). Tracked coins cover about 74% of the usual total. Nine new series (106 in all), a new 01:20 UTC job, migration 0081. No endpoint, alert or tab; composite unchanged. Supersedes v1.166.2.

### v1.166.2 · 2026-12-23 · pass 196 · SC-54 row corrected

**The spec now says chart frames are read for every new video.** §12 had called SC-54 a proof of concept on a handful of digests; the daily sweep and the Jordi watcher read every new public Jordi and Cowen video. Feeding the Cowen snapshot columns is still not built. Text only. Supersedes v1.166.1.


### v1.166.1 · 2026-12-23 · pass 195 · Members-only videos are skipped

**The morning video job no longer fails on members-only videos.** They report `skipped (members only)`; other fetch errors still fail the run. No binary change. Supersedes v1.166.0.



### v1.166.0 · 2026-12-23 · pass 194 · BTC cycle score on the MSTR watch

**BTC cycle score beside funding health (shadow, information only).** Score, zone, date and both groups on Crypto Indicators > MSTR watch, read from `/api/series` with the Risk v2 card's own code, plus a link to the full card. A stale input shows "No score" and why; funding health still shows (§8a). No combined verdict, prompt or alert; `/api/mstr-watch`, `status.json` and alerts unchanged. Supersedes v1.165.1.




### v1.165.1 · 2026-12-23 · pass 193 · Risk v2 card: one date for groups and inputs

**Risk v2 card values as at the score's date.** Both groups and all five inputs are shown as at the score's date, so they average to it; before, price values were a day newer than the score (§8a). Groups and percentiles show one decimal. With no score, rows keep their own newest date. Card only: score, series and composite unchanged. Supersedes v1.165.0.





### v1.165.0 · 2026-12-23 · pass 192 · Jordi watcher and frame gap fill

**New Jordi videos are filed automatically.** `jordi-watch.timer` (08:00, 15:00, 21:00 Dublin): package, frames to Drive, FT digest and frame read, transcript into the 22v brain, Telegram message (§12). Nothing new = no LLM call. The written report stays on request. Jordi packages also get a frame inside any stretch over 90 s without one. No binary change, migration or tab. Supersedes v1.164.0.






### v1.164.0 · 2026-12-23 · pass 191 · ITC Wave 1, batch 1: chart groups and valuation

**Price engine groups and S&P 500 valuation (shadow).** Momentum, volatility, correlation, ratios; log regression, rainbow, FT corridor; returns and seasonality; cycle and event ROI; extras, all in the price engine. S&P 500 valuation on TradFi replaces the two CAPE panels (§8a). Seven new stored series (97 in all). No migration, endpoint, alert or tab; composite unchanged. Supersedes v1.163.0.







### v1.163.0 · 2026-12-23 · pass 190 · ITC Wave 1, W1-01: price engine

**Price engine (shadow).** One chart block with a picker for eight assets, on Price & Risk (BTC) and TradFi (S&P 500): moving averages, support band, golden/death crosses, Mayer multiple, fall from the high, RSI (§8a). Replaces the old BTC and S&P price and drawdown panels. One new stored series, `cm_eth_price_usd`. No migration, endpoint, alert or tab; composite unchanged. Supersedes v1.162.0.








### v1.162.0 · 2026-12-22 · pass 189 · Risk v2 phase R2: BTC cycle score card

**Risk v2 card (shadow, not validated).** Read-only card at the top of Crypto Indicators > Price & Risk: score, zone, groups, inputs with percentiles, day counts, zone history and the "where it would have misled" table. A stale input shows "No score" and why (§8a). No migration, endpoint, alert or tab; composite unchanged. Supersedes v1.161.1.









### v1.161.1 · 2026-12-22 · pass 188 · Spec correction: monthly LLM cap

**Documentation only.** §1 now gives the live monthly LLM cap, $15 (code default $5); daily cap unchanged at $0.50. No code, setting or schema change. Supersedes v1.161.0.










---

*Personal use only. Not investment advice.*

<!-- END FT-master-spec v1.167.0 -->
