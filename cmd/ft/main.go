// FT — Finance Tracker.
//
// Usage:
//
//	ft                run server (default)
//	ft serve          run server (explicit)
//	ft help           print this usage
//
// More subcommands (user, token) will be added as the port progresses.
package main

import (
	"encoding/json"
	"ft/internal/etoro"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"ft/internal/auth"
	"ft/internal/config"
	"ft/internal/etorosync"
	"ft/internal/cryptoindicators"
	"ft/internal/cryptotheses"
	"ft/internal/frameworks"
	"ft/internal/monitor"
	"ft/internal/oauth"
	"ft/internal/health"
	"ft/internal/llm"
	"ft/internal/macro"
	"ft/internal/macroregime"
	"ft/internal/heatmap"
	"ft/internal/market"
	"ft/internal/marketdata"
	"ft/internal/nexus"
	"ft/internal/performance"
	"ft/internal/refresh"
	"ft/internal/scorecards"
	"ft/internal/series"
	"ft/internal/sector_rotation"
	"ft/internal/server"
	"ft/internal/signals"
	"ft/internal/stockfacts"
	"ft/internal/store"
	"ft/internal/technicals"
	"ft/internal/theses"
	"ft/internal/videodigest"
	"ft/internal/videolinks"
	"ft/internal/visser46"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

// requireExistingDB stops a CLI command from silently creating an empty database when FT_DB_PATH
// is unset or wrong (the 2026-10-28 stray ./data/ft.db). serve and seed may create one;
// FT_ALLOW_NEW_DB=1 overrides for any other command.
func requireExistingDB(cmd string) {
	switch cmd {
	case "serve", "seed", "help", "-h", "--help", "mstr-watch-report", "mstr-watch-refresh", "mstr-watch-alerts": // the MSTR watch uses filings and files only, no DB
		return
	}
	if os.Getenv("FT_ALLOW_NEW_DB") == "1" {
		return
	}
	path := os.Getenv("FT_DB_PATH")
	if path == "" {
		path = "./data/ft.db"
	}
	if _, err := os.Stat(path); err != nil {
		fmt.Fprintf(os.Stderr, "ft %s: database %q does not exist (set FT_DB_PATH, or FT_ALLOW_NEW_DB=1 to create one)\n", cmd, path)
		os.Exit(2)
	}
}

func main() {
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	slog.SetDefault(logger)

	cmd := "serve"
	if len(os.Args) > 1 && !strings.HasPrefix(os.Args[1], "-") {
		cmd = os.Args[1]
	}

	requireExistingDB(cmd)

	switch cmd {
	case "serve":
		runServe()
	case "seed":
		runSeed(os.Args[2:])
	case "daily":
		runDaily(os.Args[2:])
	case "visser46-backfill":
		runVisser46Backfill(os.Args[2:])
	case "visser46-report":
		runVisser46Report(os.Args[2:])
	case "stock-facts":
		runStockFacts()
	case "world-figures":
		runWorldFigures()
	case "series-backfill":
		runSeriesBackfill(os.Args[2:])
	case "series-report":
		runSeriesReport(os.Args[2:])
	case "token":
		runToken(os.Args[2:])
	case "backfill-bars":
		runBackfillBars(os.Args[2:])
	case "perf-derive":
		runPerfDerive(os.Args[2:])
	case "calendar-refresh":
		runCalendarRefresh(os.Args[2:])
	case "calendar-report":
		runCalendarReport(os.Args[2:])
	case "market-stats-refresh":
		runMarketStatsRefresh()
	case "sector-backfill":
		runSectorBackfill(os.Args[2:])
	case "sector-ingest":
		runSectorIngest(os.Args[2:])
	case "sector-repair":
		runSectorRepair(os.Args[2:])
	case "nexus-ingest":
		runNexusIngest(os.Args[2:])
	case "nexus-backfill":
		runNexusBackfill(os.Args[2:])
	case "nexus-compute":
		runNexusCompute(os.Args[2:])
	case "oauth":
		runOAuth(os.Args[2:])
	case "llm-alert-test":
		runLLMAlertTest()
	case "snapshot":
		runSnapshot(os.Args[2:])
	case "etoro-import":
		runEtoroImport(os.Args[2:])
	case "crypto-tracking-import":
		runCryptoTrackingImport(os.Args[2:])
	case "mstr-watch-refresh":
		runMstrWatchRefresh(os.Args[2:])
	case "mstr-watch-alerts":
		runMstrWatchAlerts(os.Args[2:])
	case "mstr-watch-report":
		runMstrWatch(os.Args[2:])
	case "video-digest-vote":
		runVideoDigestVote(os.Args[2:])
	case "video-digest-frames":
		runVideoDigestFrames(os.Args[2:])
	case "video-digest-items":
		runVideoDigestItems(os.Args[2:])
	case "video-digest-extract":
		runVideoDigestExtract(os.Args[2:])
	case "video-links":
		runVideoLinks(os.Args[2:])
	case "cash-backfill":
		runCashBackfill(os.Args[2:])
	case "video-items-regate":
		runVideoItemsRegate(os.Args[2:])
	case "video-digest-stored":
		runVideoDigestStored(os.Args[2:])
	case "regime-history":
		runRegimeHistory(os.Args[2:])
	case "transcripts":
		runTranscripts(os.Args[2:])
	case "video-digest-preview":
		runVideoDigestPreview(os.Args[2:])
	case "video-digest-reground":
		runVideoDigestReground()
		return
	case "nexus-fundamentals":
		runNexusFundamentals(os.Args[2:])
	case "help", "-h", "--help":
		printUsage(os.Stdout)
	default:
		fmt.Fprintf(os.Stderr, "unknown command: %s\n\n", cmd)
		printUsage(os.Stderr)
		os.Exit(2)
	}
}

// runSeed loads Fin's real 23 stocks + 13 crypto holdings into the DB,
// replacing anything currently owned by the target user (default user id 1).
// This is a one-shot demo command; once the xlsx import lands, it's the
// canonical way to get data in.
func runSeed(args []string) {
	fs := flag.NewFlagSet("seed", flag.ExitOnError)
	userID := fs.Int64("user-id", 1, "user id who owns the seeded holdings")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	nStocks, nCrypto, err := st.SeedHoldings(context.Background(), *userID)
	must("seed", err)
	fmt.Printf("seeded: %d stock holdings, %d crypto holdings (user_id=%d)\n", nStocks, nCrypto, *userID)
}

// runDaily executes the Spec 3 daily background job once: price_history
// backfill + earnings/ex-div + beta auto-resolve. Intended as a one-shot for
// first deploy (so sparklines render before the next 04:00 UTC cron) and as a
// manual diagnostic ("why did NVDA's sparkline disappear?").
func runDaily(args []string) {
	fs := flag.NewFlagSet("daily", flag.ExitOnError)
	userID := fs.Int64("user-id", 1, "user id whose holdings to refresh")
	// Spec 12 D5e bumped default to 365 (annualised vol needs the year).
	days := fs.Int("days", 365, "history depth in days")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	res := refresh.New(st).RunDailyJob(ctx, *userID, *days)
	fmt.Printf("daily: stocks_history=%d/%d crypto_history=%d/%d calendar=%d beta=%d pruned=%d errs=%d took=%s\n",
		res.StocksHistoryOK, res.StocksProcessed,
		res.CryptoHistoryOK, res.CryptoProcessed,
		res.CalendarOK, res.BetaOK, res.PrunedRows, len(res.Errors),
		res.FinishedAt.Sub(res.StartedAt).Round(time.Millisecond),
	)
	for _, e := range res.Errors {
		fmt.Fprintln(os.Stderr, "  err:", e)
	}
}

// runCalendarRefresh runs one SC-56 report-date pass (the hourly job's body) and prints the summary.
func runCalendarRefresh(args []string) {
	fs := flag.NewFlagSet("calendar-refresh", flag.ExitOnError)
	pages := fs.Int("second-per-run", 0, "cap on second-source page fetches this run (default 8; the post-deploy backfill uses ~40)")
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	svc := refresh.New(st)
	svc.SecondPerRun = *pages
	sum := svc.RefreshCalendar(ctx)
	fmt.Printf("calendar: %d tickers, %d answered by the provider, %d failed, %d not reached; states: %s\n",
		sum.Total, sum.Fetched, len(sum.Failed), len(sum.NotUpdated), sum.String())
	for _, f := range sum.Failed {
		fmt.Fprintln(os.Stderr, "  failed:", f)
	}
}

// runMarketStatsRefresh runs one SC-57 pass (52-week range, all-time high, market cap for the stock watchlist).
func runMarketStatsRefresh() {
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	sum := refresh.New(st).RefreshMarketStats(ctx)
	fmt.Printf("market stats: %d tickers, %d answered, %d with a failed half\n", sum.Total, sum.Answered, sum.Failed)
	for _, e := range sum.Errors {
		fmt.Fprintln(os.Stderr, "  failed:", e)
	}
}

// runCalendarReport prints the per-ticker report-date table from the store (no network).
func runCalendarReport(args []string) {
	fs := flag.NewFlagSet("calendar-report", flag.ExitOnError)
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	ctx := context.Background()
	set, err := st.CalendarTickerSet(ctx)
	must("ticker set", err)
	rows, err := st.ListTickerCalendar(ctx)
	must("calendar rows", err)
	today := time.Now().UTC().Format("2006-01-02")
	counts := map[string]int{}
	fmt.Printf("%-10s %-9s %-14s %-12s %-15s %-20s %-12s %s\n", "TICKER", "OWNERSHIP", "SYMBOL", "NEXT DATE", "STATE", "SOURCE", "LAST REPORT", "NOTE")
	for _, t := range set {
		own := "thesis"
		switch {
		case t.Holding:
			own = "owned"
		case t.Watchlist:
			own = "watchlist"
		}
		c := rows[t.Ticker]
		state, next, src, lastRep, note := "MISSING", "—", "", "—", ""
		if c != nil && c.Status != store.CalUnknown {
			state = c.Status
			if c.EarningsDate != nil {
				next = *c.EarningsDate
				if c.IsEstimate {
					next += " est"
				}
				if *c.EarningsDate < today {
					state = "STALE(past-as-next)"
				}
			}
			src = c.Source
			if c.LastReportedDate != nil {
				lastRep = *c.LastReportedDate
			}
			switch c.Status {
			case store.CalFetchError:
				note = c.LastError
			case store.CalNotApplicable:
				note = c.NotApplicableWhy
			}
		}
		counts[state]++
		fmt.Printf("%-10s %-9s %-14s %-12s %-15s %-20s %-12s %s\n", t.Ticker, own, t.ProviderSymbol, next, state, src, lastRep, note)
	}
	fmt.Printf("\n%d tickers:", len(set))
	for k, v := range counts {
		fmt.Printf(" %s=%d", k, v)
	}
	fmt.Println()
}

func printUsage(w *os.File) {
	fmt.Fprint(w, `FT — Finance Tracker

USAGE
  ft                       run server (default)
  ft serve                 run server (explicit)
  ft seed [--user-id N]    load Fin's real 23 stocks + 13 crypto into the DB
  ft daily [--user-id N]   run the Spec 3 D8/D10/D11 daily job once (sparklines + calendar + beta)
  ft token create --user-id N --name NAME      mint a new ft_st_… service token
  ft token create-mcp --user-id N --name NAME  mint a read-only ft_mcp_… token (scopes=[read], for /mcp)
  ft token list [--user-id N]                  list service tokens (no plaintext)
  ft backfill-bars [--user-id N] [--range 2y]  fetch 2y daily OHLC for all holdings (Spec 9c)
  ft perf-derive [--user-id N]                 derive closed_trades + regen snapshots (Spec 9d)
  ft calendar-refresh [--second-per-run N]     SC-56: one report-date pass over every holding, watchlist row and live thesis
  ft market-stats-refresh                      SC-57: refresh 52-week range, all-time high and market cap for the stock watchlist
  ft calendar-report                           SC-56: print the report-date state of every ticker (reads the store only)
  ft sector-backfill [--months 14]             one-off Spec 9f 14-month ETF snapshot backfill
  ft sector-repair [--apply]                   FT-081: find split steps in sector ETF closes; dry run unless --apply
  ft sector-ingest                             one Spec 9f daily sector ingest (manual trigger)
  ft nexus-ingest --dir DIR [--as-of DATE]     ingest AI-Nexus .xlsx snapshots (SC-36)
  ft nexus-backfill [--range 2y] [--gap-ms N]  fetch daily bars for the Nexus universe (SC-36)
  ft nexus-compute [--as-of DATE]              compute Nexus Trend + Exhaustion (SC-36)
  ft nexus-fundamentals [--as-of DATE]         snapshot Nexus Forward PEG fundamentals (SC-36)
  ft video-links rebuild|review-queue [--out F]  FT-146: link commentator mentions/items to holdings and watchlist (no LLM); review-queue writes the unresolved names as CSV
  ft cash-backfill [--apply]                   FT-142: fill portfolio_value_history.cash_value_usd from eToro's end-of-day balances (read-only GET); dry run unless --apply
  ft video-items-regate [--apply] [--list]     SC-69: re-run the grounding gate over stored v5 items (no LLM); dry run unless --apply
  ft video-digest-stored 22v-N [22v-N ...]     SC-68: digest 22v transcripts held only in the store (context only; is_flagship=0)
  ft video-digest-reground                     re-ground video-digest quotes against transcripts (SC-43)
  ft visser46-backfill [--dry-run]            Jordi-46 Part B: one-off year of daily closes for the 46-name index (keyed CoinGecko + Yahoo); --dry-run makes no call; needs coingecko_partb_enabled=on
  ft visser46-report                           Jordi-46 Part B: CoinGecko calls this month per endpoint and feature, keyed total, projection
  ft world-figures                                            ITC W6-03: refresh the world table now (the Saturday job); needs series_shadow_enabled=on
  ft stock-facts                                              ITC W5-03: fetch company figures and weekly prices now (the Saturday job); needs series_shadow_enabled=on
  ft series-backfill [--only ID,ID] [--dry-run] [--refetch]   ITC Phase 0: fetch full history for the shared series (resumable: skips series that already have rows unless --refetch); needs series_shadow_enabled=on
  ft series-report                             ITC Phase 0: every shared series with rows, first/last date, state and last error (reads the store only)
  ft token revoke --id N [--user-id N]         revoke a service token
  ft oauth status | revoke-all | revoke-client --id ID | create-client --name N --redirect URI [--secret]
                                               manage the claude.ai connector's OAuth sign-ins (SC-41b)
  ft snapshot [--now] [--dry-run] [--week-start YYYY-MM-DD]   SC-46 weekly FT snapshot: build, compare with earlier weeks, save, write the Drive file
  ft llm-alert-test                            send one TEST budget alert through Telegram (delivery check, no spend)
  ft etoro-import [--user-id N] [--dry-run] FILE.xlsx...   import eToro statements (merged by Position ID; SC-50)
  ft crypto-tracking-import [--user-id N] [--dry-run] FILE.xlsx   import Fin's Crypto Register levels into crypto_tracking (idempotent; no LLM, no alerts)
  ft help                  print this usage

ENVIRONMENT
  FT_ADDR              listen address                   (default :8081)
  FT_DB_PATH           path to sqlite file              (default ./data/ft.db)
  FT_BASE_URL          canonical public URL (no trailing slash)
  FT_COOKIE_SECURE     Secure flag on session cookie    (default true)
  FT_COOKIE_DOMAIN     cookie domain (optional)
  FT_SESSION_DAYS      session lifetime in days         (default 30)
  FT_REFRESH_INTERVAL  background market refresh        (default 15m)
  NEWSAPI_API_KEY      optional, for stock news adapter
  CRYPTOPANIC_API_KEY  optional, for crypto news adapter
  FT_BARGO_API_KEY     Bargo Congress feed key (SC-47; keyless works at a lower limit)
  FT_TELEGRAM_BOT_TOKEN, FT_TELEGRAM_CHAT_ID   connectivity-monitor and LLM-budget alerts

The full list of variables is in the master spec, section 9.
`)
}

func runServe() {
	cfg, err := config.Load()
	must("load config", err)

	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	// Spec 4: load Jordi/Cowen framework definitions. Malformed JSON disables
	// that framework with a warning but doesn't crash the server.
	must("frameworks", frameworks.Load())

	// Spec 5: load multi-exchange holiday calendars from embedded JSON. Bad
	// files log a warning and are skipped; we never crash for missing data
	// (worst-case the affected exchange treats every day as a trading day).
	must("holidays", marketdata.LoadHolidays())

	// Spec 9b D11: macro economic calendar (hand-curated, embedded JSON).
	must("macro", macro.Load())

	// Spec 9c.1: LLM cost-discipline service. API key from FT_ANTHROPIC_API_KEY
	// in /etc/ft/env; the budget gate and usage log work without it (every
	// call rejects with ErrAPIKeyMissing). Add the key when the first
	// LLM-flavored feature ships.
	llmSvc := llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY"))

	// Spec 7: provider-health tracking. Wires the store as the recorder so
	// internal/market and internal/news can call health.Record without
	// importing internal/store.
	health.Init(st)
	health.InitEndpoint(st) // Jordi-46 Part B: per-endpoint CoinGecko call counters

	// Spec 9g D7: seed Philosophy + Energy + Hydrocarbons scorecards on
	// first run. Idempotent — checks per-code before inserting. Uses a
	// short-lived context here since bgCtx isn't created yet.
	{
		seedCtx, seedCancel := context.WithTimeout(context.Background(), 10*time.Second)
		if err := scorecards.New(st.DB).SeedIfEmpty(seedCtx); err != nil {
			slog.Warn("scorecards seed failed (continuing)", "err", err)
		}
		if err := cryptotheses.New(st.DB).SeedIfEmpty(seedCtx); err != nil {
			slog.Warn("crypto adapters seed failed (continuing)", "err", err)
		}
		if err := nexus.New(st).SeedIfEmpty(seedCtx); err != nil {
			slog.Warn("nexus universe seed failed (continuing)", "err", err)
		}
		seedCancel()
	}

	srv := server.New(cfg, st, llmSvc)

	httpSrv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	// Periodic session GC. Runs forever in background; cancellation comes via
	// process shutdown.
	bgCtx, bgCancel := context.WithCancel(context.Background())
	defer bgCancel()

	// SC-47 — connectivity monitor: one Telegram alert when an external source
	// goes stale, a reminder every 24 h, and one when it recovers.
	// ITC Phase 0: the shared series definitions (seed JSON) are synced into series_def before the monitor is built, so
	// the per-series freshness checks exist. They are Optional: shown in Diagnostics, never a Telegram alert.
	seriesRunner := series.NewRunner(st.DB, cfg.FREDApiKey)
	if defs, err := series.ParseSeed(cryptoindicators.SeriesSeedJSON, cryptoindicators.MacroSeedJSON, cryptoindicators.CryptoSeedJSON); err != nil {
		slog.Error("series: seed file invalid", "err", err)
	} else if err := seriesRunner.SyncDefs(context.Background(), defs); err != nil {
		slog.Error("series: sync definitions", "err", err)
	}
	go (&monitor.Monitor{DB: st.DB, Checks: append(monitor.DefaultChecks(st.DB), series.Checks(st.DB)...), Notify: &monitor.Telegram{}}).Run(bgCtx)

	// SC-48 — daily warm-up of the request-driven feeds (CNN F&G, news) so they are always fresh.
	go srv.ScheduleWarmup(bgCtx, 6, 30)

	// SC-48 — a missing provider key fails loudly at startup: one Telegram alert listing the
	// missing variable NAMES (never values), so a host move cannot silently drop config again.
	go func() {
		time.Sleep(30 * time.Second) // let the network and the Telegram sender come up
		src, _ := st.GetMeta(bgCtx, "market_news_source")
		if missing := monitor.CheckKeys(bgCtx, &monitor.Telegram{}, monitor.RequiredProviderKeys(src == "newsapi")); len(missing) > 0 {
			slog.Error("startup: provider settings missing from the environment", "names", missing)
		}
	}()
	go func() {
		t := time.NewTicker(1 * time.Hour)
		defer t.Stop()
		for {
			select {
			case <-bgCtx.Done():
				return
			case <-t.C:
				if err := st.PurgeExpiredSessions(bgCtx); err != nil {
					slog.Warn("session gc", "err", err)
				}
			}
		}
	}()

	// Background market-data refresh. Skipped when FT_REFRESH_INTERVAL=0.
	if cfg.RefreshInterval > 0 {
		refreshSvc := refresh.New(st)
		go func() {
			slog.Info("auto-refresh enabled", "interval", cfg.RefreshInterval)
			// Brief delay so the HTTP server is up before we hit external APIs.
			select {
			case <-bgCtx.Done():
				return
			case <-time.After(5 * time.Second):
			}

			runOnce := func() {
				rctx, cancel := context.WithTimeout(bgCtx, 90*time.Second)
				defer cancel()
				// user_id = 1 — single-user app for now. Multi-user variant
				// would iterate over all known user ids.
				refreshSvc.RefreshAll(rctx, 1)
			}

			runOnce() // initial refresh on startup
			t := time.NewTicker(cfg.RefreshInterval)
			defer t.Stop()
			for {
				select {
				case <-bgCtx.Done():
					return
				case <-t.C:
					runOnce()
				}
			}
		}()
	} else {
		slog.Info("auto-refresh disabled (FT_REFRESH_INTERVAL=0)")
	}

	// Daily background job at 04:00 UTC: sparkline history + calendar + beta
	// + 12m volatility (Spec 12 D5e). Best-effort, decoupled from the 15-min
	// refresh so a transient Yahoo rate-limit can't take down both.
	//
	// 365-day window covers Spec 12's annualized realized vol math. Timeout
	// bumped to 15 min (~23 stocks × ~3s Yahoo + 13 crypto × 2.5s CoinGecko
	// + processing ≈ 10 min worst case).
	go func() {
		dailySvc := refresh.New(st)
		refresh.ScheduleDailyJob(bgCtx, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 15*time.Minute)
			defer cancel()
			dailySvc.RunDailyJob(ctx, 1, 365)
		})
	}()

	// Jordi-46 Part B: ONE keyed /coins/markets call every 30 minutes for the index tokens, and a daily close from
	// that snapshot at 00:35 UTC, followed by a catch-up for days a close missed. All stay dormant (no call) until the preference coingecko_partb_enabled is on;
	// every call is gated again at the moment it is made.
	go func() {
		v46 := visser46.New(st)
		go v46.RunRefreshLoop(bgCtx)
		scheduleAt(bgCtx, 0, 35, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 5*time.Minute)
			defer cancel()
			res, err := v46.DailyClose(ctx)
			if err != nil {
				slog.Warn("visser46 daily close failed", "err", err)
			} else {
				slog.Info("visser46 daily close", "date", res.Date, "appended", res.Appended, "missing", res.MissingTokens, "stocks", res.StocksUpdated, "stockErrors", res.StockErrors)
			}
			// then fill any earlier day a close missed (no call when there is none)
			cctx, ccancel := context.WithTimeout(bgCtx, 10*time.Minute)
			defer ccancel()
			cu, err := v46.CatchUp(cctx)
			if err != nil {
				slog.Warn("visser46 catch-up failed", "err", err)
			}
			if cu != nil && (cu.Calls > 0 || cu.StoppedBy != nil) {
				slog.Info("visser46 catch-up", "calls", cu.Calls, "filled", cu.Filled, "unfilled", cu.Unfilled, "failed", cu.Failed, "stoppedBy", cu.StoppedBy)
			}
		})
	}()

	// v1.9.0 — Hourly earnings-only refresh. Slim version of the daily
	// job — only updates earnings_date / ex_dividend_date so the Theses
	// tab's revision_needed trigger fires within ~1 hour of Yahoo
	// publishing the updated calendar (~3-4 hrs after the actual release).
	go func() {
		earningsSvc := refresh.New(st)
		// SC-56 P4 — fetch faults alert within the hour, through the same sender as the other monitors
		// (FT_TELEGRAM_*: the chat ft-bot uses, @FinsFTAlerts_bot).
		earningsSvc.Alerts = &monitor.Monitor{DB: st.DB, Checks: monitor.CalendarChecks(st.DB), Notify: &monitor.Telegram{}}
		// SC-56 P4 — daily digest of report-date changes for owned and watchlist tickers, 07:30 UTC; silent
		// when nothing changed, at most one per UTC day.
		scheduleAt(bgCtx, 7, 30, func() {
			ctx, cancel := context.WithTimeout(bgCtx, time.Minute)
			defer cancel()
			if _, err := monitor.CalendarDigest(ctx, st.DB, &monitor.Telegram{}, time.Now()); err != nil {
				slog.Warn("calendar: daily digest", "err", err)
			}
		})
		// SC-56b — one daily summary of held theses to re-score (replaces the per-holding bot nudges); silent when
		// there are none, at most one per UTC day.
		scheduleAt(bgCtx, 7, 35, func() {
			ctx, cancel := context.WithTimeout(bgCtx, time.Minute)
			defer cancel()
			if _, err := monitor.RevisionSummary(ctx, st.DB, &monitor.Telegram{}, time.Now()); err != nil {
				slog.Warn("thesis revision summary", "err", err)
			}
		})
		// SC-56 — first pass shortly after boot, so a deploy backfills the whole set without waiting an hour.
		select {
		case <-bgCtx.Done():
			return
		case <-time.After(2 * time.Minute):
			ctx, cancel := context.WithTimeout(bgCtx, 3*time.Minute)
			earningsSvc.RefreshEarningsOnly(ctx, 1)
			cancel()
		}
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			select {
			case <-bgCtx.Done():
				return
			case <-t.C:
				ctx, cancel := context.WithTimeout(bgCtx, 3*time.Minute)
				earningsSvc.RefreshEarningsOnly(ctx, 1)
				cancel()
			}
		}
	}()

	// FT-142 — the eToro Money cash account, one read-only balances call a day at 03:40 UTC (before the 04:00
	// value-history job and the 09:00 risk check), and once shortly after boot so a deploy fills it at once.
	// The Trading cash is stored by every eToro sync. No-op until the eToro key pair is set.
	go func() {
		pull := func() {
			ctx, cancel := context.WithTimeout(bgCtx, 2*time.Minute)
			defer cancel()
			if err := srv.PullEtoroMoneyCash(ctx); err != nil {
				slog.Warn("etoro money cash pull failed", "err", err)
			}
		}
		go scheduleAt(bgCtx, 3, 40, pull)
		select {
		case <-bgCtx.Done():
		case <-time.After(2 * time.Minute):
			pull()
		}
	}()

	// FT-146 — rebuild the commentator-to-holdings links nightly at 05:10 UTC (no LLM, a few seconds).
	go scheduleAt(bgCtx, 5, 10, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 5*time.Minute)
		defer cancel()
		r, err := videolinks.Rebuild(ctx, st.DB, time.Now())
		if err != nil {
			slog.Warn("video links rebuild failed", "err", err)
			return
		}
		slog.Info("video links rebuilt", "mentionsLinked", r.MentionsLinked, "itemsLinked", r.ItemsLinked, "links", r.Links)
	})

	// Spec 9f D2 — daily sector ETF ingest at 22:00 UTC (after US close,
	// before APAC open). Independent of the 04:00 UTC job so a stalled
	// Yahoo call in one path can't block the other.
	go func() {
		scheduleAt(bgCtx, 22, 0, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
			defer cancel()
			sector_rotation.IngestDaily(ctx, st, time.Now().UTC())
			sector_rotation.BustCache()
		})
	}()

	// Spec 9f D8 — Friday 22:00 UTC weekly digest. ScheduleWeeklyDigest
	// has its own next-Friday loop; we just kick it off in a goroutine.
	go sector_rotation.ScheduleWeeklyDigest(bgCtx, st)

	// Spec 9k Phase A (v1.10.0) — daily 23:00 UTC SEC EDGAR Form 4 ingest.
	// Spec 9k Phase B (v1.11.0) — adds Congress 23:10, EO 23:20, quarterly
	// legislator refresh (first day of quarter, 02:00 UTC).
	go func() {
		sigSvc := signals.New(st.DB)
		scheduleAt(bgCtx, 23, 0, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
			defer cancel()
			inserted, err := sigSvc.IngestInsiders(ctx)
			if err != nil {
				slog.Error("signals: insider ingest", "err", err)
			}
			slog.Info("signals: insider ingest complete", "inserted", inserted)
			// v1.21A — per-ticker pass for our universe (catches Form 4
			// filings the firehose missed because they fell outside the
			// last-100-filings window between ticks).
			ins2, err := sigSvc.IngestInsidersPerTicker(ctx)
			if err != nil {
				slog.Error("signals: per-ticker insider ingest", "err", err)
			}
			slog.Info("signals: per-ticker insider ingest complete", "inserted", ins2)
		})
		scheduleAt(bgCtx, 23, 10, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
			defer cancel()
			// SC-47 — Bargo feed into the raw history table, then signals.
			inserted, err := sigSvc.RefreshCongress(ctx)
			if err != nil {
				slog.Error("signals: congress ingest", "err", err)
			}
			slog.Info("signals: congress ingest complete", "inserted", inserted)
		})
		scheduleAt(bgCtx, 23, 20, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
			defer cancel()
			inserted, err := sigSvc.IngestEOs(ctx)
			if err != nil {
				slog.Error("signals: EO ingest", "err", err)
			}
			slog.Info("signals: EO ingest complete", "inserted", inserted)
		})
		// Quarterly legislator + committee refresh. The scheduleAt helper
		// is daily-only, so we do a daily 02:00 UTC tick and self-gate on
		// "is today the first of Jan/Apr/Jul/Oct".
		scheduleAt(bgCtx, 2, 0, func() {
			now := time.Now().UTC()
			if now.Day() != 1 {
				return
			}
			if now.Month() != time.January && now.Month() != time.April &&
				now.Month() != time.July && now.Month() != time.October {
				return
			}
			ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
			defer cancel()
			leg, com, err := sigSvc.IngestLegislators(ctx)
			if err != nil {
				slog.Error("signals: quarterly legislator refresh", "err", err)
			}
			slog.Info("signals: quarterly legislator refresh complete",
				"legislators", leg, "committee_rows", com)
		})
	}()

	// Spec 9e Phase 2 (v1.8.2) — daily Crypto Indicators refresh + snapshot
	// at 00:30 UTC. Plus a startup refresh after a 30s warm-up so the tab
	// has data on first visit without waiting for the cron tick.
	go func() {
		ciSvc := cryptoindicators.New(st.DB)
		refresher := cryptoindicators.NewRefresher(ciSvc, cfg.FREDApiKey, cfg.CryptoIndicatorsDataDir)

		// Initial refresh shortly after boot.
		time.Sleep(30 * time.Second)
		warmCtx, warmCancel := context.WithTimeout(bgCtx, 60*time.Second)
		if err := refresher.RefreshAll(warmCtx); err != nil {
			slog.Warn("crypto indicators: initial refresh failed", "err", err)
		}
		warmCancel()

		// Daily snapshot at 00:30 UTC.
		scheduleAt(bgCtx, 0, 30, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 5*time.Minute)
			defer cancel()
			if err := refresher.RefreshAllAndSnapshot(ctx); err != nil {
				slog.Error("crypto indicators: daily snapshot", "err", err)
			}
		})
	}()

	// ITC Phase 0 — the shadow series job at 00:45 UTC, after the 00:30 crypto-indicator snapshot and the 00:35 Part B close.
	// Own goroutine, own 15-minute timeout, writes only the series_* and shadow_snapshots tables; a failure here cannot
	// reach the 00:30 job. Does nothing while the preference series_shadow_enabled is off.
	scheduleAt(bgCtx, 0, 45, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 15*time.Minute)
		defer cancel()
		if err := seriesRunner.RunDaily(ctx); err != nil {
			slog.Error("series: daily shadow job", "err", err)
		}
	})

	// ITC Wave 1 (W1-08) — tracked-coin market cap at 01:20 UTC, in its own slot after the 00:45 and 01:00 jobs. Same shadow
	// switch and tables as the job above.
	scheduleAt(bgCtx, 1, 20, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 15*time.Minute)
		defer cancel()
		if err := seriesRunner.RunBasket(ctx); err != nil {
			slog.Error("series: tracked-coin job", "err", err)
		}
	})

	// ITC Wave 2 — the display-only macro series at 01:30 UTC, after the 01:00 macro regime job; state series on Saturdays.
	scheduleAt(bgCtx, 1, 30, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 45*time.Minute)
		defer cancel()
		if err := seriesRunner.RunMacro(ctx); err != nil {
			slog.Error("series: macro job", "err", err)
		}
	})

	// ITC Wave 4 — exchange derivatives and extra on-chain series at 02:00 UTC. Same shadow switch and tables.
	scheduleAt(bgCtx, 2, 0, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 30*time.Minute)
		defer cancel()
		if err := seriesRunner.RunCrypto(ctx); err != nil {
			slog.Error("series: crypto job", "err", err)
		}
	})

	// ITC Wave 5 — daily closes of held and watched stocks for the sector heatmap, 03:30 UTC after a trading day. Same switch.
	scheduleAt(bgCtx, 3, 30, func() {
		if d := time.Now().UTC().Weekday(); d == time.Sunday || d == time.Monday || !seriesRunner.Enabled(bgCtx) {
			return
		}
		ctx, cancel := context.WithTimeout(bgCtx, 15*time.Minute)
		defer cancel()
		if err := heatmap.RefreshCloses(ctx, st.DB, market.FetchYahooDailyCloses, 6*time.Second); err != nil {
			slog.Error("sector heatmap: daily closes", "err", err)
		}
	})

	// ITC Wave 5 — company figures from the SEC for the stock detail page: Saturdays 03:00 UTC, after the state series.
	// Same shadow switch. About eight seconds a company.
	scheduleAt(bgCtx, 3, 0, func() {
		if time.Now().UTC().Weekday() != time.Saturday || !seriesRunner.Enabled(bgCtx) {
			return
		}
		ctx, cancel := context.WithTimeout(bgCtx, 30*time.Minute)
		defer cancel()
		if err := stockfacts.NewLoader(st.DB).Run(ctx); err != nil {
			slog.Error("stock facts: weekly run", "err", err)
		}
	})

	// Spec 9p — daily Macro Regime refresh + snapshot at 01:00 UTC, plus a
	// startup refresh after a 45s warm-up so the macro band has a regime read
	// on first visit. FRED-only (reuses cryptoindicators/providers.FREDClient).
	go func() {
		mrSvc := macroregime.New(st.DB)
		mrRefresher := macroregime.NewRefresher(mrSvc, cfg.FREDApiKey)

		// Staggered past the 9e Pal FRED warm-up (45s) so the two FRED
		// sweeps don't collide and trip the shared rate limit.
		time.Sleep(75 * time.Second)
		warmCtx, warmCancel := context.WithTimeout(bgCtx, 3*time.Minute)
		if err := mrRefresher.RefreshAll(warmCtx); err != nil {
			slog.Warn("macro regime: initial refresh failed", "err", err)
		}
		warmCancel()

		scheduleAt(bgCtx, 1, 0, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 5*time.Minute)
			defer cancel()
			if err := mrRefresher.RefreshAllAndSnapshot(ctx); err != nil {
				slog.Error("macro regime: daily snapshot", "err", err)
			}
		})
	}()

	// SC-36 W4 — AI Nexus compute crons (pinned UTC per the locked decisions).
	// Daily 22:30 UTC: refresh universe + benchmark bars, then compute Trend +
	// Exhaustion for today. Staggered 30 min past the 22:00 sector-rotation job.
	// Weekly (Sunday) 22:45 UTC: recompute Forward PEG. Anomaly-only health
	// flags are logged at WARN (relayed to Telegram via the bot's alert poll).
	go func() {
		nx := nexus.New(st)
		scheduleAt(bgCtx, 22, 30, func() {
			ctx, cancel := context.WithTimeout(bgCtx, 30*time.Minute)
			defer cancel()
			res, err := nx.NexusDaily(ctx)
			if err != nil {
				slog.Error("nexus daily compute", "err", err)
				return
			}
			slog.Info("nexus daily compute", "asOf", res.AsOf,
				"trend", res.Trend, "exhaustion", res.Exhaustion,
				"barsOK", res.BarsOK, "barsFailed", res.BarsFailed)
			for _, an := range res.Anomalies {
				slog.Warn("nexus anomaly", "asOf", res.AsOf, "detail", an)
			}
		})
		scheduleAt(bgCtx, 22, 45, func() {
			if time.Now().UTC().Weekday() != time.Sunday {
				return
			}
			ctx, cancel := context.WithTimeout(bgCtx, 30*time.Minute)
			defer cancel()
			res, err := nx.NexusWeeklyFundamentals(ctx)
			if err != nil {
				slog.Error("nexus weekly fundamentals", "err", err)
				return
			}
			slog.Info("nexus weekly fundamentals", "asOf", res.AsOf,
				"rows", res.Computed, "degraded", len(res.Degraded))
		})
	}()

	// MSTR watch: Monday 14:00 UTC, after the weekly 8-K, with a second run on
	// Tuesday. State changes are sent separately, between 09:00 and 10:00 UTC.
	scheduleAt(bgCtx, 14, 0, func() {
		if d := time.Now().UTC().Weekday(); d != time.Monday && d != time.Tuesday {
			return
		}
		runMstrWatchScheduled(bgCtx, cfg.DBPath)
	})
	go sendMstrWatchAlerts(bgCtx, cfg.DBPath, &monitor.Telegram{})

	// SC-42 — eToro direct sync: holdings + broker SL/TP every 30 min, around the
	// clock (Fin decision). One portfolio call per run against a 60/min limit.
	// No-op until FT_ETORO_API_KEY / FT_ETORO_USER_KEY are set.
	go func() {
		run := func() {
			ctx, cancel := context.WithTimeout(bgCtx, 2*time.Minute)
			defer cancel()
			srv.RunEtoroSync(ctx)
		}
		select {
		case <-bgCtx.Done():
			return
		case <-time.After(time.Minute):
			run()
		}
		t := time.NewTicker(30 * time.Minute)
		defer t.Stop()
		for {
			select {
			case <-bgCtx.Done():
				return
			case <-t.C:
				run()
			}
		}
	}()

	// SC-43 P1 — video digest sweep: ingest any complete Jarvis package not yet
	// in FT (one governor-routed LLM call per new video). Once ~2 min after boot,
	// then daily 09:15 UTC — after the Jarvis Mon 08:00 Dublin catch-up run.
	// Idempotent: packages already ingested cost nothing.
	go func() {
		run := func() {
			ctx, cancel := context.WithTimeout(bgCtx, 45*time.Minute)
			defer cancel()
			srv.RunVideoDigestSweep(ctx)
		}
		select {
		case <-bgCtx.Done():
			return
		case <-time.After(2 * time.Minute):
			run()
		}
		scheduleAt(bgCtx, 9, 15, run)
	}()

	// SC-46 — weekly FT snapshot: Sunday evening (Dublin) takes the week's snapshot; Monday
	// 07:00 UTC takes the week that just ended if Sunday's run did not happen.
	scheduleAt(bgCtx, 18, 0, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
		defer cancel()
		if err := srv.RunScheduledSnapshot(ctx, time.Now(), "sunday", &monitor.Telegram{}); err != nil {
			slog.Error("snapshot: scheduled run failed", "err", err)
		}
	})
	scheduleAt(bgCtx, 7, 0, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 10*time.Minute)
		defer cancel()
		if err := srv.RunScheduledSnapshot(ctx, time.Now(), "catchup", &monitor.Telegram{}); err != nil {
			slog.Error("snapshot: catch-up run failed", "err", err)
		}
	})

	// FT-079 — daily circuit-breaker check at 09:00 UTC (moved from 04:30 by FT-113 so the Telegram alert does not
	// wake anyone), after the 04:00 job has written the day's value row. It
	// records the cash balance with that row (FT-110), reads the cash-inclusive drawdown and arms or clears the
	// ADVISORY breaker, with one Telegram alert on a trip. Nothing in the trade flow reads the breaker.
	scheduleAt(bgCtx, 9, 0, func() {
		ctx, cancel := context.WithTimeout(bgCtx, 2*time.Minute)
		defer cancel()
		if err := srv.RunNightlyRiskCheck(ctx, time.Now(), &monitor.Telegram{}); err != nil {
			slog.Error("risk: nightly check failed", "err", err)
		}
	})

	// Spec 15 — Thesis Library sync. Periodically `git pull` the
	// cross_sector_research clone and re-index. No-op if FT_GITHUB_TOKEN
	// isn't set (graceful degradation in dev).
	if cfg.GitHubToken != "" {
		go func() {
			eng := theses.New(st.DB, cfg.ThesisRepoDir, cfg.ThesisRepoOwner,
				cfg.ThesisRepoName, cfg.GitHubToken)
			// Initial sync — clones if needed.
			initCtx, initCancel := context.WithTimeout(bgCtx, 2*time.Minute)
			if err := eng.Sync(initCtx); err != nil {
				slog.Warn("theses: initial sync failed", "err", err)
			}
			initCancel()
			// SC-55 P2 — nightly repo-vs-database reconciliation (02:40 UTC, before the 03:15 DB backup
			// and the 04:00 daily job). Also checks the clone is not behind origin/main.
			scheduleAt(bgCtx, 2, 40, func() {
				ctx, cancel := context.WithTimeout(bgCtx, 2*time.Minute)
				defer cancel()
				if err := eng.ReconcileNow(ctx); err != nil {
					slog.Warn("theses: nightly reconcile failed", "err", err)
				}
			})
			t := time.NewTicker(cfg.ThesisSyncEvery)
			defer t.Stop()
			for {
				select {
				case <-bgCtx.Done():
					return
				case <-t.C:
					tickCtx, tickCancel := context.WithTimeout(bgCtx, 90*time.Second)
					if err := eng.Sync(tickCtx); err != nil {
						slog.Warn("theses: sync tick failed", "err", err)
					}
					tickCancel()
				}
			}
		}()
	}

	go func() {
		slog.Info("listening", "addr", cfg.Addr, "cookie_secure", cfg.CookieSecure)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("http server", "err", err)
			os.Exit(1)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop

	slog.Info("shutdown initiated")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := httpSrv.Shutdown(ctx); err != nil {
		slog.Error("shutdown", "err", err)
	}
	slog.Info("shutdown complete")
}

// runBackfillBars fetches ~2 years of daily OHLC for every active holding
// (stock + crypto), stores in daily_bars, and runs the technicals refresh
// (ATR, vol tier, S/R candidates). Spec 9c first-deploy bootstrap.
//
// Idempotent — UPSERT keys (ticker, kind, date). Re-run anytime.
// Sequential w/ 1.5s gap to stay under Yahoo's free-tier limits.
//
// Crypto NOT fetched in v1 — CoinGecko's market_chart doesn't reliably
// give OHLC on its free tier (only close + market cap). Crypto vol-tier
// continues to use the user-set value until a different OHLC source lands.
func runBackfillBars(args []string) {
	fs := flag.NewFlagSet("backfill-bars", flag.ExitOnError)
	userID := fs.Int64("user-id", 1, "user id whose holdings to backfill")
	rng := fs.String("range", "2y", "Yahoo range string: 1y, 2y, 5y, max")
	gap := fs.Int("gap-ms", 1500, "sleep between tickers (ms) to avoid rate limits")
	tickersFlag := fs.String("tickers", "", "SC-38: comma-separated tickers to backfill (bars only); when set, holdings are skipped")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()

	// SC-38 P1 — targeted bars-only back-fill for arbitrary tickers (e.g. locked
	// theses not in holdings/watchlist, + SPY for the excess baseline). No
	// technicals/SR pipeline (these aren't holdings); SC-38 only needs the bars.
	if strings.TrimSpace(*tickersFlag) != "" {
		list := strings.Split(*tickersFlag, ",")
		ok, fail := 0, 0
		for i, raw := range list {
			ticker := strings.TrimSpace(raw)
			if ticker == "" {
				continue
			}
			bars, ferr := market.FetchYahooDailyBars(ctx, ticker, *rng)
			if ferr != nil {
				fmt.Printf("  [%d/%d] %-10s  fetch failed: %s\n", i+1, len(list), ticker, ferr.Error())
				fail++
				time.Sleep(time.Duration(*gap) * time.Millisecond)
				continue
			}
			rows := make([]store.DailyBarRow, 0, len(bars))
			for _, b := range bars {
				rows = append(rows, store.DailyBarRow{Date: b.Date, Open: b.Open, High: b.High, Low: b.Low, Close: b.Close, Volume: b.Volume})
			}
			if serr := st.BulkInsertDailyBars(ctx, ticker, "stock", rows); serr != nil {
				fmt.Printf("  [%d/%d] %-10s  store failed: %s\n", i+1, len(list), ticker, serr.Error())
				fail++
				time.Sleep(time.Duration(*gap) * time.Millisecond)
				continue
			}
			fmt.Printf("  [%d/%d] %-10s  %d bars\n", i+1, len(list), ticker, len(rows))
			ok++
			time.Sleep(time.Duration(*gap) * time.Millisecond)
		}
		fmt.Printf("done (tickers mode). ok=%d failed=%d\n", ok, fail)
		return
	}

	stocks, err := st.ListStockHoldings(ctx, *userID)
	must("list stocks", err)

	fmt.Printf("backfill-bars: %d stock holdings, range=%s, gap=%dms\n", len(stocks), *rng, *gap)
	okCount, failCount, skipCount, srCount := 0, 0, 0, 0

	for i, h := range stocks {
		if h.Ticker == nil || *h.Ticker == "" {
			skipCount++
			continue
		}
		ticker := *h.Ticker
		bars, err := market.FetchYahooDailyBars(ctx, ticker, *rng)
		if err != nil {
			fmt.Printf("  [%d/%d] %-10s  fetch failed: %s\n", i+1, len(stocks), ticker, err.Error())
			failCount++
			time.Sleep(time.Duration(*gap) * time.Millisecond)
			continue
		}
		rows := make([]store.DailyBarRow, 0, len(bars))
		for _, b := range bars {
			rows = append(rows, store.DailyBarRow{
				Date: b.Date, Open: b.Open, High: b.High, Low: b.Low, Close: b.Close, Volume: b.Volume,
			})
		}
		if err := st.BulkInsertDailyBars(ctx, ticker, "stock", rows); err != nil {
			fmt.Printf("  [%d/%d] %-10s  store failed: %s\n", i+1, len(stocks), ticker, err.Error())
			failCount++
			time.Sleep(time.Duration(*gap) * time.Millisecond)
			continue
		}
		// Run the technicals pipeline now that bars are stored.
		var price float64
		if h.CurrentPrice != nil {
			price = *h.CurrentPrice
		} else if len(bars) > 0 {
			price = bars[len(bars)-1].Close
		}
		atrW, volT, err := technicals.Refresh(ctx, st, ticker, "stock", price)
		if err == nil && atrW > 0 {
			_ = st.SetStockTechnicals(ctx, h.ID, atrW, volT)
			// Count SR candidates that landed.
			cands, _ := st.GetSRCandidates(ctx, ticker, "stock")
			srCount += len(cands)
			fmt.Printf("  [%d/%d] %-10s  %d bars · ATR(14w) $%.2f · tier=%s · S/R %d\n",
				i+1, len(stocks), ticker, len(rows), atrW, volT, len(cands))
		} else {
			fmt.Printf("  [%d/%d] %-10s  %d bars · ATR unavailable\n", i+1, len(stocks), ticker, len(rows))
		}
		okCount++
		time.Sleep(time.Duration(*gap) * time.Millisecond)
	}
	fmt.Println()
	fmt.Printf("done. ok=%d  failed=%d  skipped=%d  S/R candidates=%d\n", okCount, failCount, skipCount, srCount)
}

// runPerfDerive walks the audit log to derive closed_trades for any
// completed positions, then regenerates performance_snapshots. Spec 9d.
// Idempotent; safe to re-run anytime.
func runPerfDerive(args []string) {
	fs := flag.NewFlagSet("perf-derive", flag.ExitOnError)
	userID := fs.Int64("user-id", 1, "user id")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	res, err := performance.DeriveAll(ctx, st, *userID)
	must("derive", err)
	fmt.Printf("derive: scanned=%d  closeEvents=%d  derived=%d  alreadyExist=%d  skippedNoOpen=%d  errors=%d\n",
		res.AuditScanned, res.CloseEvents, res.Derived, res.AlreadyExist, res.SkippedNoOpen, len(res.Errors))
	for _, e := range res.Errors {
		fmt.Println("  err:", e)
	}

	must("snapshots", performance.GenerateSnapshots(ctx, st))
	fmt.Println("snapshots regenerated.")
}

// Spec 9f — one-off 14-month sector ETF backfill. Run once after the
// 0019 migration lands; subsequent days are covered by the 22:00 UTC cron.
func runSectorBackfill(args []string) {
	fs := flag.NewFlagSet("sector-backfill", flag.ExitOnError)
	months := fs.Int("months", 14, "history depth in months")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	res := sector_rotation.BackfillHistory(ctx, st, *months)
	fmt.Printf("sector-backfill: sectors_ok=%d/%d errs=%d took=%s\n",
		res.SectorsOK, res.SectorsTried, len(res.Errors),
		res.FinishedAt.Sub(res.StartedAt).Round(time.Second))
	for _, e := range res.Errors {
		fmt.Println("  err:", e)
	}
}

// Spec 9f — manual trigger of the daily ingest (admin/debug).
func runSectorIngest(args []string) {
	fs := flag.NewFlagSet("sector-ingest", flag.ExitOnError)
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	res := sector_rotation.IngestDaily(ctx, st, time.Now().UTC())
	fmt.Printf("sector-ingest: sectors_ok=%d/%d errs=%d\n",
		res.SectorsOK, res.SectorsTried, len(res.Errors))
}

// FT-081 — dry-run (default) or apply a split repair on sector_snapshots.
func runSectorRepair(args []string) {
	fs := flag.NewFlagSet("sector-repair", flag.ExitOnError)
	apply := fs.Bool("apply", false, "write the corrected closes (default: dry run)")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	res := sector_rotation.RepairSplits(ctx, st, market.FetchYahooDailyCloses, *apply)
	fmt.Printf("sector-repair: tickers_with_step=%v rows_to_change=%d applied=%v errs=%d\n",
		res.TickersWithStep, len(res.Changes), res.Applied, len(res.Errors))
	for _, c := range res.Changes {
		fmt.Printf("  %s %s %s %.4f -> %.4f\n", c.Ticker, c.Code, c.Date, c.Old, c.New)
	}
	for _, e := range res.Errors {
		fmt.Println("  err:", e)
	}
	sector_rotation.BustCache()
}

// runToken handles `ft token create` and `ft token list`.
//
// Plaintext token is printed ONCE on creation. Only the sha256 hash is
// persisted, so there's no way to recover the plaintext later — if Fin loses
// it he must mint a new one and update the consuming skill's config.
func runToken(args []string) {
	sub := "list"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	switch sub {
	case "create":
		fs := flag.NewFlagSet("token create", flag.ExitOnError)
		userID := fs.Int64("user-id", 1, "user id who owns the token")
		name := fs.String("name", "", "human-readable label, e.g. openclaw")
		_ = fs.Parse(args)
		if *name == "" {
			fmt.Fprintln(os.Stderr, "--name is required (e.g. --name openclaw)")
			os.Exit(2)
		}
		plain, hash, err := auth.NewServiceToken()
		must("generate token", err)
		id, err := st.CreateServiceToken(context.Background(), *userID, *name, nil, hash)
		must("persist token", err)
		fmt.Printf("token id   : %d\n", id)
		fmt.Printf("token name : %s\n", *name)
		fmt.Printf("user_id    : %d\n", *userID)
		fmt.Println()
		fmt.Println("Save this — it is shown ONCE and only the hash is stored:")
		fmt.Println()
		fmt.Println("  " + plain)
		fmt.Println()
	case "create-mcp":
		// SC-41 — mints an ft_mcp_-prefixed token with scopes=["read"], for
		// Claude.ai's MCP connector config. Distinct from "create": this is
		// the only path that produces a token requireReadToken will accept
		// on /mcp, and (per the SC-41 fix to requireUserOrToken) the only
		// kind of token that is actually blocked from non-GET routes
		// elsewhere in the app.
		fs := flag.NewFlagSet("token create-mcp", flag.ExitOnError)
		userID := fs.Int64("user-id", 1, "user id who owns the token")
		name := fs.String("name", "", "human-readable label, e.g. claude-mcp")
		_ = fs.Parse(args)
		if *name == "" {
			fmt.Fprintln(os.Stderr, "--name is required (e.g. --name claude-mcp)")
			os.Exit(2)
		}
		plain, hash, err := auth.NewReadOnlyToken()
		must("generate token", err)
		id, err := st.CreateServiceToken(context.Background(), *userID, *name, []string{"read"}, hash)
		must("persist token", err)
		fmt.Printf("token id   : %d\n", id)
		fmt.Printf("token name : %s\n", *name)
		fmt.Printf("user_id    : %d\n", *userID)
		fmt.Printf("scopes     : read\n")
		fmt.Println()
		fmt.Println("Save this — it is shown ONCE and only the hash is stored:")
		fmt.Println()
		fmt.Println("  " + plain)
		fmt.Println()
		fmt.Println("Enter this as the bearer credential in Claude.ai's MCP connector config,")
		fmt.Println("pointed at https://ft.curranhouse.dev/mcp — it can reach ONLY /mcp's six")
		fmt.Println("read tools, and is rejected with 403 on any write route elsewhere in FT.")
		fmt.Println()
	case "revoke":
		fs := flag.NewFlagSet("token revoke", flag.ExitOnError)
		userID := fs.Int64("user-id", 1, "user id who owns the token")
		id := fs.Int64("id", 0, "token id (see `ft token list`)")
		_ = fs.Parse(args)
		if *id == 0 {
			fmt.Fprintln(os.Stderr, "--id is required")
			os.Exit(2)
		}
		must("revoke token", st.RevokeServiceToken(context.Background(), *userID, *id))
		fmt.Printf("revoked token %d (user %d) at %s\n", *id, *userID, time.Now().UTC().Format(time.RFC3339))
	case "list":
		fs := flag.NewFlagSet("token list", flag.ExitOnError)
		userID := fs.Int64("user-id", 1, "user id")
		_ = fs.Parse(args)
		tokens, err := st.ListServiceTokens(context.Background(), *userID)
		must("list tokens", err)
		if len(tokens) == 0 {
			fmt.Println("no service tokens for user", *userID)
			return
		}
		fmt.Printf("%-4s  %-24s  %-20s  %s\n", "ID", "NAME", "CREATED", "STATUS")
		for _, t := range tokens {
			status := "active"
			if t.RevokedAt != nil {
				status = "revoked " + t.RevokedAt.Format(time.RFC3339)
			}
			fmt.Printf("%-4d  %-24s  %-20s  %s\n",
				t.ID, t.Name, t.CreatedAt.Format(time.RFC3339), status)
		}
	default:
		fmt.Fprintf(os.Stderr, "unknown token subcommand: %s\n", sub)
		fmt.Fprintln(os.Stderr, "  ft token create --user-id N --name NAME")
		fmt.Fprintln(os.Stderr, "  ft token create-mcp --user-id N --name NAME  (SC-41, scopes=[read])")
		fmt.Fprintln(os.Stderr, "  ft token list [--user-id N]")
		os.Exit(2)
	}
}

func must(what string, err error) {
	if err != nil {
		slog.Error(what, "err", err)
		os.Exit(1)
	}
}

// scheduleAt runs `fn` once at the next HH:MM UTC then every 24h after,
// for the lifetime of `ctx`. Spec 9f D2 daily ingest uses this for 22:00
// UTC. (refresh.ScheduleDailyJob already exists for 04:00 UTC but it's
// hardcoded; keeping a small generic helper here for additional cron
// slots.)
func scheduleAt(ctx context.Context, hour, minute int, fn func()) {
	// Runs in its own goroutine. It used to block forever, so in a goroutine that armed
	// several jobs in a row (signals: 23:00 / 23:10 / 23:20 / 02:00; Nexus: 22:30 / 22:45)
	// only the FIRST ever ran. Found 2026-10-13: the Bargo/Congress ingest, the executive-
	// order ingest, the quarterly legislator refresh and the weekly Nexus fundamentals job
	// had never fired on schedule since v1.11.0.
	go scheduleLoop(ctx, hour, minute, fn)
}

// schedAfter is time.After; tests replace it.
var schedAfter = time.After

func scheduleLoop(ctx context.Context, hour, minute int, fn func()) {
	for {
		now := time.Now().UTC()
		next := time.Date(now.Year(), now.Month(), now.Day(), hour, minute, 0, 0, time.UTC)
		if !next.After(now) {
			next = next.Add(24 * time.Hour)
		}
		wait := next.Sub(now)
		slog.Info("scheduled job", "fireAt", next.Format(time.RFC3339), "in", wait.Round(time.Second))
		select {
		case <-ctx.Done():
			return
		case <-schedAfter(wait):
		}
		fn()
	}
}

// runNexusIngest ingests Visser AI-Nexus xlsx snapshots from a directory into
// the nexus_* tables (source='upload'). SC-36 W1. The as_of comes from the
// sheet itself (Exhaustion/Fundamentals) or, for Technical sheets that carry no
// internal date, from a YYYY-MM-DD in the filename (or --as-of). Idempotent —
// a same-(as_of,kind) re-ingest replaces that slice.
func runNexusIngest(args []string) {
	fs := flag.NewFlagSet("nexus-ingest", flag.ExitOnError)
	dir := fs.String("dir", "", "directory of .xlsx snapshots to ingest")
	asOf := fs.String("as-of", "", "override as_of (YYYY-MM-DD) for Technical sheets")
	_ = fs.Parse(args)
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "nexus-ingest: --dir is required")
		os.Exit(2)
	}

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	svc := nexus.New(st)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	if err := svc.SeedIfEmpty(ctx); err != nil {
		fmt.Printf("  (universe seed warning: %s)\n", err)
	}

	entries, err := os.ReadDir(*dir)
	must("read dir", err)
	dateRe := regexp.MustCompile(`(\d{4}-\d{2}-\d{2})`)
	ok, failed := 0, 0
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".xlsx") {
			continue
		}
		path := filepath.Join(*dir, e.Name())
		data, rerr := os.ReadFile(path)
		if rerr != nil {
			fmt.Printf("  %-44s  read failed: %s\n", e.Name(), rerr)
			failed++
			continue
		}
		hint := *asOf
		if hint == "" {
			hint = dateRe.FindString(e.Name())
		}
		res, ierr := svc.Ingest(ctx, data, hint)
		if ierr != nil {
			fmt.Printf("  %-44s  FAILED: %s\n", e.Name(), ierr)
			failed++
			continue
		}
		fmt.Printf("  %-44s  %-12s %s  %d rows\n", e.Name(), res.Kind, res.AsOf, res.Rows)
		ok++
	}
	fmt.Printf("\nnexus-ingest done. ok=%d  failed=%d\n", ok, failed)
}

// runNexusBackfill fetches 2y daily OHLC for the nexus universe + the SPY/QQQ/
// SOXX benchmarks into daily_bars (benchmarks under kind='benchmark', equities
// under kind='stock'). SC-36 W2. --skip-existing avoids re-pulling tickers that
// already overlap the holdings backfill.
func runNexusBackfill(args []string) {
	fs := flag.NewFlagSet("nexus-backfill", flag.ExitOnError)
	rng := fs.String("range", "2y", "Yahoo range string: 1y, 2y, 5y, max")
	gap := fs.Int("gap-ms", 1200, "sleep between tickers (ms)")
	minBars := fs.Int("skip-existing", 400, "skip a ticker that already has >= this many bars AND is fresh (0 = never skip)")
	freshDays := fs.Int("fresh-days", 7, "a ticker is 'fresh' if its last bar is within this many calendar days of now (~5 trading days)")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Minute)
	defer cancel()
	freshCutoff := time.Now().AddDate(0, 0, -*freshDays).Format("2006-01-02")

	type job struct{ ticker, kind string }
	jobs := []job{{"SPY", "benchmark"}, {"QQQ", "benchmark"}, {"SOXX", "benchmark"}}
	uni, err := st.ListNexusUniverse(ctx)
	must("list nexus universe", err)
	for _, u := range uni {
		jobs = append(jobs, job{u.Ticker, "stock"})
	}

	fmt.Printf("nexus-backfill: %d jobs (3 benchmarks + %d universe), range=%s, gap=%dms\n",
		len(jobs), len(uni), *rng, *gap)
	ok, failed, skipped := 0, 0, 0
	for i, j := range jobs {
		// Skip only when a ticker is both well-covered AND fresh — a stale-but-
		// numerous series (the SC-35 holdings backfill artifact) must still be
		// topped up, not skipped on count alone.
		if *minBars > 0 {
			if n, _ := st.CountDailyBars(ctx, j.ticker, j.kind); n >= *minBars {
				last, _ := st.LastDailyBarDate(ctx, j.ticker, j.kind)
				if last >= freshCutoff {
					skipped++
					continue
				}
			}
		}
		bars, ferr := market.FetchYahooDailyBars(ctx, j.ticker, *rng)
		if ferr != nil {
			fmt.Printf("  [%d/%d] %-12s %-9s fetch failed: %s\n", i+1, len(jobs), j.ticker, j.kind, ferr)
			failed++
			time.Sleep(time.Duration(*gap) * time.Millisecond)
			continue
		}
		rows := make([]store.DailyBarRow, 0, len(bars))
		for _, b := range bars {
			rows = append(rows, store.DailyBarRow{Date: b.Date, Open: b.Open, High: b.High, Low: b.Low, Close: b.Close, Volume: b.Volume})
		}
		if serr := st.BulkInsertDailyBars(ctx, j.ticker, j.kind, rows); serr != nil {
			fmt.Printf("  [%d/%d] %-12s %-9s store failed: %s\n", i+1, len(jobs), j.ticker, j.kind, serr)
			failed++
			time.Sleep(time.Duration(*gap) * time.Millisecond)
			continue
		}
		fmt.Printf("  [%d/%d] %-12s %-9s %d bars\n", i+1, len(jobs), j.ticker, j.kind, len(rows))
		ok++
		time.Sleep(time.Duration(*gap) * time.Millisecond)
	}
	fmt.Printf("\nnexus-backfill done. ok=%d  failed=%d  skipped=%d\n", ok, failed, skipped)
}

// runNexusCompute runs the bar-based Trend + Exhaustion engines for the nexus
// universe and writes source='computed' snapshot rows. SC-36 W3. With no
// --as-of it computes for every ingested upload date (so computed vs upload can
// be compared for verification); otherwise just the given date.
func runNexusCompute(args []string) {
	fs := flag.NewFlagSet("nexus-compute", flag.ExitOnError)
	asOf := fs.String("as-of", "", "compute a single date (YYYY-MM-DD); empty = all ingested upload dates")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	svc := nexus.New(st)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()

	var dates []string
	if *asOf != "" {
		dates = []string{*asOf}
	} else {
		seen := map[string]bool{}
		for _, tbl := range []string{"nexus_technical", "nexus_exhaustion"} {
			ds, derr := svc.UploadDates(ctx, tbl)
			must("upload dates", derr)
			for _, d := range ds {
				if !seen[d] {
					seen[d] = true
					dates = append(dates, d)
				}
			}
		}
	}
	for _, d := range dates {
		tech, exh, cerr := svc.ComputeForDate(ctx, d)
		must("compute "+d, cerr)
		fmt.Printf("  %s  trend=%d (degraded %d)  exhaustion=%d (degraded %d)\n",
			d, tech.Computed, len(tech.Degraded), exh.Computed, len(exh.Degraded))
	}
	fmt.Printf("nexus-compute done. %d date(s).\n", len(dates))
}

// runNexusFundamentals fetches Yahoo earningsTrend per universe member and
// writes computed Forward-PEG snapshot rows. SC-36 W3. Default as_of = today.
func runNexusFundamentals(args []string) {
	fs := flag.NewFlagSet("nexus-fundamentals", flag.ExitOnError)
	asOf := fs.String("as-of", time.Now().Format("2006-01-02"), "snapshot date label (YYYY-MM-DD)")
	gap := fs.Int("gap-ms", 700, "sleep between Yahoo calls (ms)")
	_ = fs.Parse(args)

	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	res, ferr := nexus.New(st).ComputeFundamentals(ctx, *asOf, time.Duration(*gap)*time.Millisecond)
	must("compute fundamentals", ferr)
	fmt.Printf("nexus-fundamentals %s: %d rows written, %d degraded (non-OK / fetch fail)\n",
		res.AsOf, res.Computed, len(res.Degraded))
}

// runVideoDigestReground re-anchors stored video-digest mention/quote timestamps
// to where they are actually spoken in each package transcript (SC-43 P1). No
// LLM call; idempotent. Run as ft with FT_DB_PATH set.
// runVideoDigestPreview extracts one stored video WITHOUT writing it (SC-52 P0 review): prints
// the sanitised result as JSON, with and/or without the prior-video context block, plus the cost.
// It still migrates and records its LLM spend in the database it opens, so point FT_DB_PATH at a
// copy when the live schema must not change.
func runVideoDigestPreview(args []string) {
	fs := flag.NewFlagSet("video-digest-preview", flag.ExitOnError)
	id := fs.String("video-id", "", "YouTube video id of a stored package")
	prior := fs.String("prior", "both", "with | without | both (Jordi's PRIOR VIDEO CONTEXT block)")
	prompt := fs.Bool("print-prompt", false, "print the system prompt for the video's source and exit")
	src := fs.String("source", "jordi", "source for --print-prompt")
	_ = fs.Parse(args)
	if *prompt {
		fmt.Println(videodigest.SystemPromptText(*src))
		return
	}
	if *id == "" {
		fmt.Fprintln(os.Stderr, "usage: ft video-digest-preview --video-id ID [--prior with|without|both]")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")), os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	var modes []bool
	switch *prior {
	case "with":
		modes = []bool{true}
	case "without":
		modes = []bool{false}
	default:
		modes = []bool{true, false}
	}
	for _, with := range modes {
		res, err := svc.Preview(context.Background(), *id, with)
		must("preview", err)
		b, _ := json.MarshalIndent(map[string]any{
			"video": res.Title, "source": res.Source, "publishedAt": res.PublishedAt,
			"priorBlock": res.WithPrior, "priorVideo": res.PriorTitle, "costUsd": res.CostUSD, "inputTokens": res.InputTokens,
			"proposedRegime": res.Extraction.ProposedRegime, "confidence": res.Extraction.ProposedConfidence,
			"evidenceQuote": res.Extraction.ProposedQuote, "evidenceTs": res.Extraction.ProposedQuoteTs, "evidenceMatch": res.Extraction.ProposedQuoteMatch, "proposalRejected": res.Extraction.ProposalRejected,
			"regimeNarrative": res.Extraction.RegimeNarrative, "catalysts": res.Extraction.CatalystsClean,
			"crossAssetTilt": res.Extraction.Tilt, "crossAssetQuote": res.Extraction.TiltQuote,
			"accumulationStance": res.Extraction.AccumStance, "accumulationQuote": res.Extraction.AccumQuote,
			"modelFtRegime": rawField(res.Raw, "ft_regime"),
			"executiveSummary": res.Extraction.ExecutiveSummary, "themes": res.Extraction.Themes, "themeChanges": res.Extraction.ThemeChanges,
		}, "", "  ")
		fmt.Printf("===== prior block: %v =====\n%s\n", with, b)
	}
}

// rawField pulls one top-level key out of the model's raw JSON, for showing what the model said
// before FT's sanitising dropped or kept it.
// runVideoDigestVote: SC-52. Extracts a stored video's regime proposal again (runs-1 times, nothing
// stored from those runs) and keeps the majority state on the stored digest; a split sets confidence
// low and records "N of M runs". Meant for the NEWEST Jordi digest only.
func runVideoDigestVote(args []string) {
	fs := flag.NewFlagSet("video-digest-vote", flag.ExitOnError)
	id := fs.String("video-id", "", "YouTube video id of the digest")
	runs := fs.Int("runs", 3, "total extractions (the stored one counts as one)")
	_ = fs.Parse(args)
	if *id == "" {
		fmt.Fprintln(os.Stderr, "usage: ft video-digest-vote --video-id ID [--runs 3]")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")), os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	r, err := svc.VoteNewest(context.Background(), *id, *runs)
	must("vote", err)
	fmt.Printf("runs %d | counts %v | kept %q (%d of %d agree) | split=%v changed=%v | extra cost $%.4f\n", r.Runs, r.Counts, r.State, r.Agree, r.Runs, r.Split, r.Changed, r.CostUSD)
}

// runVideoDigestItems: SC-53. Runs the v5 item extraction (Haiku 5.5 through the governor, so every call
// is in the ledger), the grounding gate, the ticker resolver and the direction flag for stored digests.
// --dry-run stores nothing; --show prints every item with its flag.
func runVideoDigestItems(args []string) {
	fs := flag.NewFlagSet("video-digest-items", flag.ExitOnError)
	ids := fs.String("video-id", "", "YouTube video id of a stored digest (comma-separated for several)")
	force := fs.Bool("force", false, "replace an existing run")
	dry := fs.Bool("dry-run", false, "do the work but store nothing")
	show := fs.Bool("show", false, "print every item with its gate class, resolution and direction flag")
	_ = fs.Parse(args)
	if *ids == "" {
		fmt.Fprintln(os.Stderr, "usage: ft video-digest-items --video-id ID[,ID…] [--force] [--dry-run] [--show]")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")), os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	for _, id := range strings.Split(*ids, ",") {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		r := svc.ExtractItems(context.Background(), id, videodigest.ItemsOptions{Force: *force, DryRun: *dry})
		fmt.Printf("%s | %s | items %d %v | chunks %d | tokens in %d out %d | cost $%.4f + direction $%.4f | unresolved tickers %d | direction contradicts %d | stored=%v %s\n",
			r.VideoID, r.Status, r.Items, r.Counts, r.Chunks, r.InputTokens, r.OutputTokens, r.CostUSD, r.DirectionCost, r.Unresolved, r.Contradicts, r.Stored, r.Error)
		if *show {
			for _, it := range r.Preview {
				name, _ := it.Fields["name"].(string)
				if name == "" {
					for _, k := range []string{"claim", "cause", "level", "pattern", "then", "what"} {
						if v, ok := it.Fields[k].(string); ok {
							name = v
							break
						}
					}
				}
				extra := ""
				if it.Resolution != nil {
					extra = fmt.Sprintf(" [%s %s %s]", it.Resolution.Status, it.Resolution.Ticker, it.Resolution.Source)
				}
				if it.Direction != nil && it.Direction.Verdict == "contradicts" {
					extra += " DIRECTION: " + it.Direction.View
				}
				fmt.Printf("  %-16s %-13s %.70s%s %v\n", it.Block, it.Class, name, extra, it.Issues)
			}
		}
	}
}

// runVideoLinks: FT-146 (P3). `rebuild` recomputes the links (idempotent); `review-queue [--out file.csv]` exports the
// unresolved names with a category and a proposal for review. Nothing here applies a proposal.
func runVideoLinks(args []string) {
	sub := "rebuild"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet("video-links", flag.ExitOnError)
	out := fs.String("out", "", "review-queue: write the CSV to this file (default: standard output)")
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	ctx := context.Background()
	switch sub {
	case "rebuild":
		r, err := videolinks.Rebuild(ctx, st.DB, time.Now())
		must("rebuild", err)
		fmt.Printf("mentions %d (linked %d) | tickers_named items %d (linked %d) | links %d | by kind %v | by method %v\n",
			r.Mentions, r.MentionsLinked, r.Items, r.ItemsLinked, r.Links, r.ByKind, r.ByMethod)
	case "review-queue":
		rows, err := videolinks.ReviewQueue(ctx, st.DB, time.Now().UTC().Format("2006-01-02"))
		must("review queue", err)
		w := os.Stdout
		if *out != "" {
			f, err := os.Create(*out)
			must("create", err)
			defer f.Close()
			w = f
		}
		must("write csv", videolinks.WriteCSV(w, rows))
		byCat := map[string]int{}
		items := 0
		for _, r := range rows {
			byCat[r.Category]++
			items += r.Items
		}
		fmt.Fprintf(os.Stderr, "review queue: %d distinct names, %d items, by category %v\n", len(rows), items, byCat)
	default:
		fmt.Fprintln(os.Stderr, "usage: ft video-links rebuild | review-queue [--out file.csv]")
		os.Exit(2)
	}
}

// runCashBackfill: FT-142. Dry run unless --apply. A fresh backup is the caller's job.
func runCashBackfill(args []string) {
	fs := flag.NewFlagSet("cash-backfill", flag.ExitOnError)
	apply := fs.Bool("apply", false, "write the values (default: dry run)")
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := etorosync.New(st, os.Getenv("FT_ETORO_API_BASE"), os.Getenv("FT_ETORO_API_KEY"), os.Getenv("FT_ETORO_USER_KEY"))
	now := time.Now().UTC()
	from := now.AddDate(0, 0, -364).Format("2006-01-02")
	to := now.Format("2006-01-02")
	cash, err := svc.FetchCashHistory(context.Background(), from, to)
	must("fetch balances history", err)
	plan, err := st.PlanCashBackfill(context.Background(), cash)
	must("plan", err)
	var lo, hi string
	for d := range cash {
		if lo == "" || d < lo {
			lo = d
		}
		if d > hi {
			hi = d
		}
	}
	fmt.Printf("eToro days %d (%s .. %s) | history rows %d | matched %d (%s .. %s) | unmatched %d | rows that change %d | apply=%v\n",
		len(cash), lo, hi, plan.HistoryRows, plan.Matched, plan.FirstDate, plan.LastDate, plan.Unmatched, plan.Changes, *apply)
	if hi != "" {
		fmt.Printf("latest eToro day %s: cash $%.2f\n", hi, cash[hi])
	}
	if *apply {
		must("apply", st.ApplyCashBackfill(context.Background(), plan, "etoro_api:balances/history"))
		fmt.Printf("applied %d row(s), source etoro_api:balances/history\n", len(plan.Updates))
	}
}

// runVideoItemsRegate: SC-69 (FT-125). Dry run unless --apply.
func runVideoItemsRegate(args []string) {
	fs := flag.NewFlagSet("video-items-regate", flag.ExitOnError)
	apply := fs.Bool("apply", false, "write the new classes (default: dry run)")
	list := fs.Bool("list", false, "list the items still wrong_place")
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, nil, os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	r, err := svc.RegateItems(context.Background(), *apply)
	must("regate", err)
	fmt.Printf("items %d | changed %d | applied=%v\nbefore %v\nafter  %v\nmoved  %v\n", r.Items, r.Changed, *apply, r.Before, r.After, r.Moved)
	if *list {
		for _, x := range r.Remaining {
			is, _ := json.Marshal(x.Issues)
			fmt.Printf("%d\t%s\t%s\t%s\t%s\t%d-%d\t%s\t%s\n", x.ItemID, x.Source, x.VideoID, x.Published, x.Block, x.Start, x.End, x.Fields, is)
		}
	}
}

// runVideoDigestStored: SC-68. Digests the named 22v transcripts from video_transcripts.
func runVideoDigestStored(args []string) {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "usage: ft video-digest-stored 22v-N [22v-N ...]")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")), os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	var cost float64
	for _, id := range args {
		r := svc.IngestStored(context.Background(), id, false)
		cost += r.CostUSD
		fmt.Printf("%-10s %-9s mentions=%d cost=$%.4f %s\n", id, r.Status, r.Mentions, r.CostUSD, r.Error)
	}
	fmt.Printf("total cost $%.4f\n", cost)
}

// runVideoDigestExtract: SC-52 P3. Digests stored packages that have no digest yet, with a hard
// spend ceiling. --daily-cap lifts llm_budget_daily_usd for the run and ALWAYS puts the previous
// value back when the run ends (also on Ctrl-C or SIGTERM); the monthly cap is never touched.
func runVideoDigestExtract(args []string) {
	fs := flag.NewFlagSet("video-digest-extract", flag.ExitOnError)
	src := fs.String("source", "", "jordi | cowen")
	flagship := fs.Bool("flagship-only", false, "Cowen: only the weekly flagship video")
	newest := fs.Bool("newest-first", false, "newest first (default oldest first)")
	from := fs.String("from", "", "published on/after YYYY-MM-DD")
	to := fs.String("to", "", "published on/before YYYY-MM-DD")
	maxV := fs.Int("max-videos", 0, "stop after this many videos (0 = no limit)")
	maxCost := fs.Float64("max-cost", 3.40, "spend ceiling for this run in USD")
	dailyCap := fs.Float64("daily-cap", 0, "lift the daily LLM cap to this for the run (0 = leave it)")
	dry := fs.Bool("dry-run", false, "list what would be digested and exit")
	_ = fs.Parse(args)
	if *src != "jordi" && *src != "cowen" {
		fmt.Fprintln(os.Stderr, "usage: ft video-digest-extract --source jordi|cowen [--flagship-only] [--newest-first] [--from D] [--to D] [--max-videos N] [--max-cost USD] [--daily-cap USD] [--dry-run]")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	svc := videodigest.New(st.DB, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")), os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	opt := videodigest.ExtractOptions{Source: *src, FlagshipOnly: *flagship, NewestFirst: *newest, From: *from, To: *to, MaxVideos: *maxV, MaxCostUSD: *maxCost}
	if *dry {
		todo, err := svc.Eligible(ctx, opt)
		must("eligible", err)
		fmt.Printf("%d package(s) would be digested\n", len(todo))
		return
	}
	if *dailyCap > 0 {
		prev, _ := st.GetPreference(context.Background(), "llm_budget_daily_usd")
		must("lift daily cap", st.SetPreference(context.Background(), "llm_budget_daily_usd", fmt.Sprintf("%.2f", *dailyCap)))
		fmt.Printf("daily cap lifted to $%.2f (was %s); it is restored when this run ends\n", *dailyCap, prev)
		defer func() {
			if prev == "" {
				prev = "0.50"
			}
			if err := st.SetPreference(context.Background(), "llm_budget_daily_usd", prev); err != nil {
				fmt.Fprintln(os.Stderr, "WARNING: could not restore the daily cap:", err)
				return
			}
			fmt.Printf("daily cap restored to $%s\n", prev)
		}()
	}
	run, err := svc.Extract(ctx, opt, func(r videodigest.Result, spent float64) {
		fmt.Printf("%s %-5s %s -> %s cost=$%.4f cumulative=$%.4f %s\n", r.PublishedAt, r.Source, r.VideoID, r.Status, r.CostUSD, spent, r.Error)
	})
	must("extract", err)
	ok, failed := 0, 0
	for _, r := range run.Results {
		if r.Status == "ingested" {
			ok++
		} else {
			failed++
		}
	}
	fmt.Printf("DONE: %d digested, %d failed, spent $%.4f of $%.2f ceiling, %d eligible left, stopped by: %q\n", ok, failed, run.SpentUSD, *maxCost, run.Remaining, run.StoppedBy)
}

// runRegimeHistory: SC-52 P6. `ft regime-history list [--framework jordi|cowen] [--from D] [--to D]`
// shows rows with their ids and the seed flag; `flag --ids 1,2,3 [--clear]` sets or clears the flag
// that keeps a row out of the weekly snapshot's seeded history. Rows are never deleted.
func runRegimeHistory(args []string) {
	sub := "list"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet("regime-history", flag.ExitOnError)
	fw := fs.String("framework", "", "jordi | cowen")
	from := fs.String("from", "", "on/after YYYY-MM-DD")
	to := fs.String("to", "", "on/before YYYY-MM-DD")
	ids := fs.String("ids", "", "comma-separated row ids (flag)")
	clear := fs.Bool("clear", false, "clear the flag instead of setting it")
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	switch sub {
	case "flag":
		var n int64
		for _, part := range strings.Split(*ids, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			v := 1
			if *clear {
				v = 0
			}
			r, err := st.DB.Exec(`UPDATE regime_history SET seed_excluded = ? WHERE id = ?`, v, part)
			must("flag "+part, err)
			c, _ := r.RowsAffected()
			n += c
		}
		fmt.Printf("%d row(s) updated\n", n)
	default:
		q := `SELECT id, datetime(ts,'unixepoch'), framework_id, regime, source, COALESCE(note,''), seed_excluded FROM regime_history WHERE 1=1`
		var a []any
		if *fw != "" {
			q += " AND framework_id = ?"
			a = append(a, *fw)
		}
		if *from != "" {
			q += " AND date(ts,'unixepoch') >= ?"
			a = append(a, *from)
		}
		if *to != "" {
			q += " AND date(ts,'unixepoch') <= ?"
			a = append(a, *to)
		}
		rows, err := st.DB.Query(q+" ORDER BY ts, id", a...)
		must("list", err)
		defer rows.Close()
		for rows.Next() {
			var id, ex int
			var ts, f, r, src, note string
			must("scan", rows.Scan(&id, &ts, &f, &r, &src, &note, &ex))
			mark := " "
			if ex == 1 {
				mark = "x"
			}
			fmt.Printf("%4d [%s] %s  %-5s %-12s %-16s %s\n", id, mark, ts, f, r, src, note)
		}
	}
}

// runTranscripts: SC-52 P2. `ft transcripts sync` stores every on-disk package's transcript;
// `ft transcripts search [--source jordi|cowen] [--from D] [--to D] [--limit N] QUERY`; `stats`.
func runTranscripts(args []string) {
	sub := "stats"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	fs := flag.NewFlagSet("transcripts", flag.ExitOnError)
	src := fs.String("source", "", "jordi | cowen")
	from := fs.String("from", "", "published on/after YYYY-MM-DD")
	to := fs.String("to", "", "published on/before YYYY-MM-DD")
	limit := fs.Int("limit", 10, "max videos")
	onlyIDs := fs.String("only", "", "import: comma-separated 22v video numbers (default: every file)")
	query := parseInterleaved(fs, args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, nil, os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	ctx := context.Background()
	switch sub {
	case "sync":
		r, err := svc.SyncTranscripts(ctx)
		must("sync", err)
		fmt.Printf("packages %d | written %d | unchanged %d | failed %d\n", r.Packages, r.Written, r.Unchanged, r.Failed)
	case "import":
		// SC-67: plain-text Whisper transcripts from the 22v library. `ft transcripts import --source jordi --only 2538,2504 DIR`
		if len(query) != 1 {
			fmt.Fprintln(os.Stderr, "usage: ft transcripts import --source jordi [--only N,N,...] DIR")
			os.Exit(2)
		}
		if *src == "" {
			*src = "jordi"
		}
		only := map[string]bool{}
		for _, n := range strings.Split(*onlyIDs, ",") {
			if n = strings.TrimSpace(n); n != "" {
				only[n] = true
			}
		}
		r, err := svc.ImportTextTranscripts(ctx, query[0], *src, only)
		must("import", err)
		fmt.Printf("selected %d | written %d | unchanged %d | failed %d\n", r.Packages, r.Written, r.Unchanged, r.Failed)
	case "search":
		hits, err := svc.SearchTranscripts(ctx, strings.Join(query, " "), videodigest.SearchOptions{Source: *src, From: *from, To: *to, Limit: *limit})
		must("search", err)
		for _, h := range hits {
			fmt.Printf("%s  %-5s  %s\n    %s\n    %s\n", h.PublishedAt, h.Source, h.Title, h.Snippet, h.Link)
		}
		fmt.Printf("%d video(s)\n", len(hits))
	default:
		c, err := svc.TranscriptStats(ctx)
		must("stats", err)
		fmt.Printf("transcripts %d (%v) | %d KB | %s .. %s\n", c.Total, c.BySource, c.Bytes/1024, c.Oldest, c.Newest)
	}
}

// parseInterleaved parses flags that may come before or after positional words (Go's flag package
// stops at the first non-flag, which turned `search halving --source cowen` into a query).
func parseInterleaved(fs *flag.FlagSet, args []string) []string {
	var words []string
	for {
		_ = fs.Parse(args)
		rest := fs.Args()
		if len(rest) == 0 {
			return words
		}
		words = append(words, rest[0])
		args = rest[1:]
	}
}

func rawField(raw, key string) any {
	i, j := strings.Index(raw, "{"), strings.LastIndex(raw, "}")
	if i < 0 || j <= i {
		return nil
	}
	var m map[string]any
	if json.Unmarshal([]byte(raw[i:j+1]), &m) != nil {
		return nil
	}
	return m[key]
}

func runVideoDigestReground() {
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	res, err := videodigest.New(st.DB, nil, os.Getenv("FT_VIDEO_DIGEST_ROOT")).Reground(context.Background())
	must("reground", err)
	fmt.Printf("digests %d | mentions %d (moved %d, no timestamp %d) | quotes %d (moved %d)\n",
		res.Digests, res.Mentions, res.MentionsMoved, res.MentionsUngrounded, res.Quotes, res.QuotesMoved)
}

// runOAuth manages the SC-41b OAuth state (the claude.ai connector).
func runOAuth(args []string) {
	sub := "status"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		sub, args = args[0], args[1:]
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	base := strings.TrimRight(cfg.BaseURL, "/")
	svc := oauth.New(st.DB, oauth.Config{Issuer: base, Resource: base + "/mcp"}, nil, nil)
	ctx := context.Background()

	switch sub {
	case "status":
		s := svc.Status(ctx)
		fmt.Printf("clients: %d   active sign-ins: %d\n", s.Clients, s.ActiveTokens)
		if s.LastUsedUnix != nil {
			fmt.Printf("last used: %s\n", time.Unix(*s.LastUsedUnix, 0).UTC().Format(time.RFC3339))
		}
	case "revoke-all":
		n, err := svc.RevokeAll(ctx)
		must("revoke", err)
		fmt.Printf("revoked %d OAuth token(s) at %s\n", n, time.Now().UTC().Format(time.RFC3339))
	case "revoke-client":
		fs := flag.NewFlagSet("oauth revoke-client", flag.ExitOnError)
		id := fs.String("id", "", "client id")
		_ = fs.Parse(args)
		if *id == "" {
			fmt.Fprintln(os.Stderr, "--id is required")
			os.Exit(2)
		}
		must("revoke client", svc.RevokeClient(ctx, *id))
		fmt.Printf("revoked client %s and its tokens at %s\n", *id, time.Now().UTC().Format(time.RFC3339))
	case "create-client":
		fs := flag.NewFlagSet("oauth create-client", flag.ExitOnError)
		name := fs.String("name", "claude.ai", "client name shown on the consent page")
		redirect := fs.String("redirect", oauth.ClaudeCallback, "redirect URI")
		withSecret := fs.Bool("secret", false, "also generate a client secret (for the connector dialog's optional field)")
		_ = fs.Parse(args)
		secret := ""
		if *withSecret {
			b := make([]byte, 24)
			_, _ = rand.Read(b)
			secret = hex.EncodeToString(b)
		}
		id, err := svc.RegisterClient(ctx, *name, []string{*redirect}, secret, "manual")
		must("create client", err)
		fmt.Println("client id    :", id)
		if secret != "" {
			fmt.Println("client secret:", secret, "(shown once; only the hash is stored)")
		}
	default:
		fmt.Fprintln(os.Stderr, "usage: ft oauth status | revoke-all | revoke-client --id ID | create-client [--name N] [--redirect URI] [--secret]")
		os.Exit(2)
	}
}

// runLLMAlertTest sends one TEST message through the 9c.1 budget-alert delivery path (SC-48).
func runLLMAlertTest() {
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	svc := llm.NewService(st, "")
	if err := svc.SendTestAlert(context.Background()); err != nil {
		fmt.Fprintln(os.Stderr, "NOT delivered:", err)
		os.Exit(1)
	}
	fmt.Println("delivered: check Telegram for the \"TEST - FT LLM budget alert path\" message")
}

// runEtoroImport imports eToro statement .xlsx files in the order given (SC-50): the same merge the
// Performance tab's Upload statement uses. --dry-run only parses and prints.
// runSnapshot builds the weekly snapshot now (SC-46). --dry-run prints the file and saves nothing.
func runSnapshot(args []string) {
	fs := flag.NewFlagSet("snapshot", flag.ExitOnError)
	_ = fs.Bool("now", false, "take the snapshot now (the default; the scheduled run does the same on Sunday evening)")
	dry := fs.Bool("dry-run", false, "print the Markdown and save nothing")
	week := fs.String("week-start", "", "override the week (a Monday, YYYY-MM-DD)")
	_ = fs.Parse(args)
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	must("frameworks", frameworks.Load())
	must("holidays", marketdata.LoadHolidays())
	must("macro", macro.Load())
	health.Init(st)
	health.InitEndpoint(st) // Jordi-46 Part B: per-endpoint CoinGecko call counters
	srv := server.New(cfg, st, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")))
	opt := server.SnapshotOptions{DryRun: *dry, WeekOverride: *week}
	if !*dry {
		opt.Notify = &monitor.Telegram{}
	}
	res, err := srv.RunWeeklySnapshot(context.Background(), time.Now(), opt)
	must("snapshot", err)
	if *dry {
		fmt.Print(res.Markdown)
		fmt.Fprintf(os.Stderr, "\n[dry run] week %s, %d lines, %d changes, seeded keys: %d\n", res.Payload.WeekStart, strings.Count(res.Markdown, "\n"), res.Report.ChangeCount, len(res.Seeded))
		return
	}
	fmt.Printf("snapshot saved for week %s: %d lines, %d changes (first=%v), seeded keys: %d\n", res.Payload.WeekStart, strings.Count(res.Markdown, "\n"), res.Report.ChangeCount, res.Report.First, len(res.Seeded))
}

func runEtoroImport(args []string) {
	fs := flag.NewFlagSet("etoro-import", flag.ExitOnError)
	userID := fs.Int64("user-id", 1, "user id")
	dry := fs.Bool("dry-run", false, "parse and print only; write nothing")
	_ = fs.Parse(args)
	if fs.NArg() == 0 {
		fmt.Fprintln(os.Stderr, "usage: ft etoro-import [--user-id N] [--dry-run] FILE.xlsx...")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	ctx := context.Background()
	for _, path := range fs.Args() {
		f, err := os.Open(path)
		must("open "+path, err)
		stmt, err := etoro.Parse(f, filepath.Base(path), time.Now())
		f.Close()
		must("parse "+path, err)
		p := stmt.Period
		fmt.Printf("\n== %s  (%s to %s)\n", stmt.FileName, p.RangeStart, p.RangeEnd)
		fmt.Printf("   %d closed positions, %d dividend rows; reconciliation: P&L delta $%.2f / EUR %.2f, net-vs-classified delta $%.2f / EUR %.2f, unclassified $%.2f\n",
			len(stmt.Positions), len(stmt.Dividends), p.ReconPnLDeltaUSD, p.ReconPnLDeltaEUR, p.ReconNetDeltaUSD, p.ReconNetDeltaEUR, p.UnclassifiedUSD)
		if fsum := stmt.FlowSum; len(stmt.Flows) > 0 || fsum.Present {
			fmt.Printf("   %d capital-flow rows; Account Summary vs Activity rows: inflows %.2f vs %.2f | withdrawals %.2f vs %.2f | transfers out %.2f vs %.2f | FX fees %.2f vs %.2f | reconciled=%v\n",
				len(stmt.Flows), fsum.SumDeposits+fsum.SumTransferToTrading, fsum.RowDeposits+fsum.RowTransfersIn, fsum.SumWithdrawals, fsum.RowWithdrawals,
				fsum.SumTransferOut, fsum.RowTransfersOut+fsum.RowReversals, fsum.SumFXFees, fsum.RowFXFees, fsum.Reconciled)
		}
		for _, w := range stmt.Warnings {
			fmt.Println("   WARNING:", w)
		}
		if *dry {
			continue
		}
		res, err := st.ApplyEtoroStatement(ctx, *userID, server.EtoroStatementToStore(stmt))
		must("apply "+path, err)
		fmt.Printf("   applied: positions new %d / known %d, dividends new %d / known %d, flows new %d / known %d, period %s\n",
			res.PositionsNew, res.PositionsKnown, res.DividendsNew, res.DividendsKnown, res.FlowsNew, res.FlowsKnown, res.PeriodAction)
		for _, y := range res.Years {
			fmt.Printf("   %d: %s - %s\n", y.Year, y.Action, y.Note)
		}
		for _, w := range res.Warnings {
			fmt.Println("   WARNING:", w)
		}
	}
}

// runVideoDigestFrames: ft video-digest-frames --video-id ID[,ID] [--force] [--dry-run] [--assume-public] [--max N] [--show] (SC-54).
func runVideoDigestFrames(args []string) {
	fs := flag.NewFlagSet("video-digest-frames", flag.ExitOnError)
	ids := fs.String("video-id", "", "YouTube video id of a stored digest (comma-separated for several)")
	force := fs.Bool("force", false, "read again (adds rows)")
	dry := fs.Bool("dry-run", false, "do the work but store nothing")
	pub := fs.Bool("assume-public", false, "skip the availability check for a package built before SC-54, for a video you know is public")
	max := fs.Int("max", 0, "read at most this many frames")
	show := fs.Bool("show", false, "print every read")
	_ = fs.Parse(args)
	if *ids == "" {
		fmt.Fprintln(os.Stderr, "usage: ft video-digest-frames --video-id ID[,ID…] [--force] [--dry-run] [--assume-public] [--max N] [--show]")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	svc := videodigest.New(st.DB, llm.NewService(st, os.Getenv("FT_ANTHROPIC_API_KEY")), os.Getenv("FT_VIDEO_DIGEST_ROOT"))
	for _, id := range strings.Split(*ids, ",") {
		id = strings.TrimSpace(id)
		if id == "" {
			continue
		}
		r := svc.ReadFrames(context.Background(), id, videodigest.FrameReadOptions{Force: *force, DryRun: *dry, AssumePublic: *pub, Max: *max})
		fmt.Printf("%s | %s | frames %d | calls %d | reads %d | cost $%.4f | %s\n", r.VideoID, r.Status, r.Frames, r.Calls, r.Reads, r.CostUSD, r.Reason)
		if *show {
			for _, v := range r.Preview {
				fmt.Printf("  %5ds %-6s %-40.40s %.120s\n", v.TsSec, v.Confidence, v.Series, v.Values)
			}
		}
	}
}
