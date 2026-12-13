package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"ft/internal/config"
	"ft/internal/mstrwatch"
)

// runMstrWatch: ft mstr-watch-report --filings DIR [--submissions FILE] [--asof YYYY-MM-DD]
// [--prices FILE.json] [--format md|json]
// Read-only: no DB, no network except Yahoo prices (skipped with --prices).
func runMstrWatch(args []string) {
	fs := flag.NewFlagSet("mstr-watch-report", flag.ExitOnError)
	dir := fs.String("filings", "", "directory of <date>_8-K_<accession>.htm files")
	subs := fs.String("submissions", "", "data.sec.gov submissions JSON (for source links)")
	asofS := fs.String("asof", "", "last day of the reporting week (default: newest 8-K period end)")
	pricesF := fs.String("prices", "", "prices JSON (BTC, MSTR, STRC, EURUSD); default: fetch from Yahoo")
	format := fs.String("format", "md", "md or json")
	fs.Parse(args)
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "usage: ft mstr-watch-report --filings DIR [--submissions FILE] [--asof DATE] [--prices FILE] [--format md|json]")
		os.Exit(2)
	}
	cfg, err := mstrwatch.DefaultConfig()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	anc, err := mstrwatch.DefaultAnchors()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	ws, files, err := mstrwatch.LoadWeeklies(*dir, *subs)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if len(ws) == 0 {
		fmt.Fprintln(os.Stderr, "no weekly 8-K parsed")
		os.Exit(1)
	}
	asof := ws[len(ws)-1].PeriodEnd
	if *asofS != "" {
		if asof, err = time.Parse("2006-01-02", *asofS); err != nil {
			fmt.Fprintln(os.Stderr, "bad --asof:", err)
			os.Exit(2)
		}
	}
	var px mstrwatch.Prices
	var perrs []string
	if *pricesF != "" {
		b, err := os.ReadFile(*pricesF)
		if err == nil {
			px, err = mstrwatch.ParsePricesJSON(b)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		px, perrs = mstrwatch.FetchPrices(ctx, asof)
	}
	res := mstrwatch.Compute(cfg, anc, ws, px, asof)
	for _, e := range perrs {
		res.Notes = append(res.Notes, "price not found: "+e)
	}
	res.Notes = append(res.Notes, fmt.Sprintf("%d 8-K files read, %d with a weekly section", files, len(ws)))
	if *format == "json" {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", " ")
		enc.Encode(res)
		return
	}
	fmt.Print(res.Markdown())
}

func mstrWatchDir(dbPath string) string { return filepath.Join(filepath.Dir(dbPath), "mstr_watch") }

func runMstrWatchScheduled(parent context.Context, dbPath string) {
	ctx, cancel := context.WithTimeout(parent, 10*time.Minute)
	defer cancel()
	st, err := mstrwatch.Refresh(ctx, mstrwatch.Options{Dir: mstrWatchDir(dbPath), Contact: os.Getenv(mstrwatch.ContactEnv), Fetch: true})
	if err != nil {
		slog.Info("mstr watch refresh failed", "err", err)
		return
	}
	slog.Info("mstr watch refresh", "asOf", st.Result.AsOf, "newFilings", st.Fetch.NewFilings, "fetchOK", st.Fetch.OK, "blocked", st.Fetch.Blocked)
}

// runMstrWatchRefresh: ft mstr-watch-refresh [--no-fetch] [--dir DIR]
// The manual run. With --no-fetch it rebuilds status.json from the cached
// filings without calling SEC.
func runMstrWatchRefresh(args []string) {
	fs := flag.NewFlagSet("mstr-watch-refresh", flag.ExitOnError)
	dir := fs.String("dir", "", "data directory (default: mstr_watch beside the database)")
	noFetch := fs.Bool("no-fetch", false, "rebuild from cached filings; do not call SEC")
	fs.Parse(args)
	if *dir == "" {
		cfg, err := config.Load()
		must("load config", err)
		*dir = mstrWatchDir(cfg.DBPath)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	st, err := mstrwatch.Refresh(ctx, mstrwatch.Options{Dir: *dir, Contact: os.Getenv(mstrwatch.ContactEnv), Fetch: !*noFetch, Manual: true})
	must("mstr watch refresh", err)
	fmt.Printf("as of %s; latest filing %s; new filings %d; roll-up: %s\n", st.Result.AsOf, st.Result.LatestFiling, st.Fetch.NewFilings, st.Result.Rollup)
	for _, m := range st.Result.Metrics {
		fmt.Printf("  #%d %-9s %s: %s\n", m.ID, m.Status, m.Name, m.Display)
	}
	if !*noFetch && !st.Fetch.OK {
		fmt.Fprintln(os.Stderr, "SEC fetch failed:", st.Fetch.Message)
		os.Exit(1)
	}
}

// runMstrWatchAlerts: ft mstr-watch-alerts [--dir DIR]
// Dry run: the funding health label by week and the alerts the history would have
// produced. Sends nothing and writes nothing.
func runMstrWatchAlerts(args []string) {
	fs := flag.NewFlagSet("mstr-watch-alerts", flag.ExitOnError)
	dir := fs.String("dir", "", "data directory (default: mstr_watch beside the database)")
	fs.Parse(args)
	if *dir == "" {
		cfg, err := config.Load()
		must("load config", err)
		*dir = mstrWatchDir(cfg.DBPath)
	}
	out, err := mstrwatch.ReplayReport(*dir)
	must("mstr watch alerts", err)
	fmt.Print(out)
}

// sendMstrWatchAlerts checks every five minutes; SendAlerts itself only sends
// between 09:00 and 10:00 UTC.
func sendMstrWatchAlerts(ctx context.Context, dbPath string, n mstrwatch.Sender) {
	t := time.NewTicker(5 * time.Minute)
	defer t.Stop()
	for {
		sent, err := mstrwatch.SendAlerts(ctx, mstrWatchDir(dbPath), n, time.Now())
		switch {
		case err != nil:
			slog.Warn("mstr watch alerts not sent", "err", err)
		case sent > 0:
			slog.Info("mstr watch alerts sent", "changes", sent)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
