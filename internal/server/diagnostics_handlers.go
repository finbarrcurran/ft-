// Spec 7 — Diagnostics & provider health.
//
// One endpoint, one big payload:
//   GET /api/diagnostics
//
// Returns everything Settings → Diagnostics needs to render in one round-trip:
//   - providers[]      — provider_health rows
//   - apiKeys[]        — which FT_*_API_KEY env vars are set / missing
//   - system           — last refresh, last daily job, DB size, schema version
//   - backups          — latest backup file + age + size (best-effort filesystem read)
//   - frameworks[]     — loaded framework IDs + question counts
//   - holidays[]       — exchange × year coverage flags
//
// Cookie OR token auth — bot doesn't need it but consistency.
package server

import (
	"ft/internal/series"
	"context"
	"database/sql"
	"ft/internal/monitor"
	"ft/internal/frameworks"
	"ft/internal/market"
	"ft/internal/marketdata"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// GET /api/diagnostics
func (s *Server) handleDiagnostics(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{}

	// Provider health rows.
	providers, _ := s.store.ListProviderHealth(r.Context())
	out["providers"] = providers

	// SC-47 — connectivity monitor: live freshness per external source, recent
	// transitions, and whether Telegram delivery is configured.
	mon := &monitor.Monitor{DB: s.store.DB, Checks: append(monitor.DefaultChecks(s.store.DB), series.Checks(s.store.DB)...)}
	snap := mon.Snapshot(r.Context())
	events := recentMonitorEvents(r.Context(), s.store.DB)
	if s.demoModeOn(r.Context()) {
		// SC-56: the report-date checks name real holdings and watchlist tickers in their detail text.
		for i := range snap {
			if strings.HasPrefix(snap[i].Source, "report_dates") && snap[i].Detail != "" {
				snap[i].Detail = "(hidden in demo mode)"
			}
		}
		for _, e := range events {
			if src, _ := e["source"].(string); strings.HasPrefix(src, "report_dates") {
				e["detail"] = "(hidden in demo mode)"
			}
		}
	}
	out["monitor"] = snap
	out["monitorEvents"] = events
	out["monitorAlertsConfigured"] = os.Getenv("FT_TELEGRAM_BOT_TOKEN") != "" && os.Getenv("FT_TELEGRAM_CHAT_ID") != ""

	if s.oauth != nil {
		out["oauth"] = s.oauth.Status(r.Context())
	}

	// SC-49 — ETF-flow data freshness (newest row date in US trading days, scraper last success).
	if st, err := monitor.ReadETFFlowState(monitor.FarsideFile, time.Now()); err == nil {
		out["etfFlow"] = st
	}

	// SC-49b — data date, age in its own unit, level and last fetch result per ruled indicator.
	if s.cryptoIndicators != nil {
		if fr, err := s.cryptoIndicators.FreshnessRows(r.Context()); err == nil {
			out["indicatorFreshness"] = fr
		}
	}

	// SC-48 — provider usage: today's calls against each limit, plus a 7-day view.
	out["providerDaily"], _ = s.store.ProviderDaily(r.Context(), 7)
	out["usage"] = s.providerUsage(r.Context())
	out["coingecko"] = s.coinGeckoUsage(r.Context()) // Jordi-46 Part B: per-endpoint counters, monthly keyed total, projection

	// API key presence — no values, just bools.
	keys := []string{
		"FT_FINNHUB_API_KEY",
		"NEWSAPI_API_KEY", "CRYPTOPANIC_API_KEY",
		"FT_ANTHROPIC_API_KEY", "FT_COINGECKO_API_KEY", "FT_BARGO_API_KEY",
		"FT_TELEGRAM_BOT_TOKEN", "FT_TELEGRAM_CHAT_ID",
	}
	apiKeys := make([]map[string]any, 0, len(keys))
	for _, k := range keys {
		apiKeys = append(apiKeys, map[string]any{
			"key":    k,
			"set":    os.Getenv(k) != "",
		})
	}
	out["apiKeys"] = apiKeys

	// System / meta.
	system := map[string]any{}
	if v, _ := s.store.GetMeta(r.Context(), "last_refreshed_at"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			t := time.Unix(n, 0).UTC()
			system["lastRefreshAt"] = t
			system["lastRefreshAgoSec"] = int64(time.Since(t).Seconds())
		}
	}
	if v, _ := s.store.GetMeta(r.Context(), "last_partial_failure_at"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			system["lastPartialFailureAt"] = time.Unix(n, 0).UTC()
		}
	}
	if v, _ := s.store.GetMeta(r.Context(), "last_daily_job_at"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			t := time.Unix(n, 0).UTC()
			system["lastDailyJobAt"] = t
			system["lastDailyJobAgoSec"] = int64(time.Since(t).Seconds())
		}
	}
	// DB file size — read from filesystem.
	dbPath := s.cfg.DBPath
	if dbPath != "" {
		if fi, err := os.Stat(dbPath); err == nil {
			system["dbSizeBytes"] = fi.Size()
			system["dbModifiedAt"] = fi.ModTime().UTC()
		}
		system["dbPath"] = dbPath
	}
	// Latest applied migration.
	row := s.store.DB.QueryRowContext(r.Context(),
		`SELECT version, applied_at FROM schema_migrations ORDER BY version DESC LIMIT 1`)
	var ver string
	var applied int64
	if err := row.Scan(&ver, &applied); err == nil {
		system["latestMigration"] = ver
		system["latestMigrationAt"] = time.Unix(applied, 0).UTC()
	}
	out["system"] = system

	// Backups — scan /var/backups/ft for the latest .db file.
	out["backups"] = scanBackups("/var/backups/ft")

	// ITC Phase 0 — shared series: rows, newest observation, state (ok / stale / error / never) per series. Shadow only.
	if sts, err := series.Statuses(r.Context(), s.store.DB, time.Now()); err == nil {
		out["series"] = sts
	}

	// Frameworks.
	fws := frameworks.All()
	fwOut := make([]map[string]any, 0, len(fws))
	for _, f := range fws {
		fwOut = append(fwOut, map[string]any{
			"id":            f.ID,
			"name":          f.Name,
			"appliesTo":     f.AppliesTo,
			"questions":     len(f.Questions),
			"passThreshold": f.Scoring.PassThreshold,
		})
	}
	out["frameworks"] = fwOut

	// Holidays — current year coverage per exchange.
	currentYear := time.Now().UTC().Year()
	out["holidays"] = holidayCoverage(currentYear)

	writeJSON(w, http.StatusOK, out)
}

// scanBackups walks dir for *.db files and returns up to 5 newest, with size + age.
func scanBackups(dir string) []map[string]any {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []map[string]any{}
	}
	type info struct {
		name    string
		modTime time.Time
		size    int64
	}
	var rows []info
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if filepath.Ext(name) != ".db" {
			continue
		}
		fi, err := e.Info()
		if err != nil {
			continue
		}
		rows = append(rows, info{name: name, modTime: fi.ModTime(), size: fi.Size()})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].modTime.After(rows[j].modTime) })
	if len(rows) > 5 {
		rows = rows[:5]
	}
	out := make([]map[string]any, 0, len(rows))
	for _, r := range rows {
		out = append(out, map[string]any{
			"name":      r.name,
			"sizeBytes": r.size,
			"modTime":   r.modTime.UTC(),
			"ageHours":  int64(time.Since(r.modTime).Hours()),
		})
	}
	return out
}

// holidayCoverage reports whether each exchange has any holidays defined for
// the given year. Surfaces the "December rollover" issue Spec 5 flagged.
func holidayCoverage(year int) []map[string]any {
	exchanges := []string{"US", "LSE", "EURONEXT", "XETRA", "TSE", "HKEX", "B3"}
	out := make([]map[string]any, 0, len(exchanges))
	for _, ex := range exchanges {
		count := marketdata.HolidayCountForYear(ex, year)
		out = append(out, map[string]any{
			"exchange": ex,
			"year":     year,
			"count":    count,
		})
	}
	return out
}

// recentMonitorEvents returns the last 15 connectivity transitions/alerts.
func recentMonitorEvents(ctx context.Context, db *sql.DB) []map[string]any {
	out := []map[string]any{}
	rows, err := db.QueryContext(ctx, `
		SELECT ts, source, kind, COALESCE(detail,''), delivered
		  FROM monitor_events ORDER BY id DESC LIMIT 15`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var ts int64
		var src, kind, detail string
		var delivered int
		if rows.Scan(&ts, &src, &kind, &detail, &delivered) == nil {
			out = append(out, map[string]any{"ts": ts, "source": src, "kind": kind, "detail": detail, "delivered": delivered == 1, "held": delivered == 2})
		}
	}
	return out
}

// providerUsage is the per-provider "calls vs limit" lines for Diagnostics (SC-48).
func (s *Server) providerUsage(ctx context.Context) map[string]any {
	today := time.Now().UTC().Format("2006-01-02")
	day := func(provider string) map[string]any {
		var calls, ok, fail, f429 int
		_ = s.store.DB.QueryRowContext(ctx,
			`SELECT calls, ok, fail, fail_429 FROM provider_daily WHERE provider = ? AND day = ?`, provider, today).
			Scan(&calls, &ok, &fail, &f429)
		return map[string]any{"calls": calls, "ok": ok, "fail": fail, "fail429": f429}
	}
	fh := day("finnhub")
	if hr := market.FinnhubHeadroom(); hr != nil {
		fh["limitPerMin"], fh["remaining"], fh["seenAt"] = hr.Limit, hr.Remaining, hr.SeenAt
	} else {
		fh["limitPerMin"] = 60
	}
	yh := day("yahoo")
	if c, _ := yh["calls"].(int); c > 0 {
		yh["failRatePct"] = float64(yh["fail"].(int)) * 100 / float64(c)
	}
	var rows int
	_ = s.store.DB.QueryRowContext(ctx,
		`SELECT COALESCE(SUM(rows_fetched), 0) FROM bargo_sync_runs WHERE date(started_at, 'unixepoch') = ?`, today).Scan(&rows)
	return map[string]any{
		"finnhub": fh,
		"yahoo":   yh,
		"bargo":   map[string]any{"rowsToday": rows, "rowsLimitPerDay": 1000},
	}
}
