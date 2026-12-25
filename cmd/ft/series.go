package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"strings"
	"time"

	"ft/internal/config"
	"ft/internal/cryptoindicators"
	"ft/internal/health"
	"ft/internal/series"
	"ft/internal/stockfacts"
	"ft/internal/store"
)

func openSeries(name string) (*store.Store, *series.Runner) {
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	must("migrate", st.Migrate())
	health.Init(st)
	r := series.NewRunner(st.DB, cfg.FREDApiKey)
	defs, err := series.ParseSeed(cryptoindicators.SeriesSeedJSON, cryptoindicators.MacroSeedJSON, cryptoindicators.CryptoSeedJSON)
	must("seed file", err)
	must("sync definitions", r.SyncDefs(context.Background(), defs))
	return st, r
}

// runSeriesBackfill fetches the full history of the shared series. Resumable: a series that already has rows is skipped
// unless --refetch. Each series is one provider call (FRED and Coin Metrics return the whole history in one response),
// written in 500-row transactions so the 00:30 job is never held up. Needs series_shadow_enabled = on (--dry-run does not).
func runSeriesBackfill(args []string) {
	fs := flag.NewFlagSet("series-backfill", flag.ExitOnError)
	only := fs.String("only", "", "comma-separated series ids (default: every enabled series)")
	dry := fs.Bool("dry-run", false, "print the plan; make no call and write nothing")
	refetch := fs.Bool("refetch", false, "fetch full history again even for series that already have rows")
	_ = fs.Parse(args)

	st, r := openSeries("series-backfill")
	defer st.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Minute)
	defer cancel()
	if !*dry && !r.Enabled(ctx) {
		fmt.Fprintln(os.Stderr, "series_shadow_enabled is off: turn it on first (PUT the preference), or use --dry-run")
		os.Exit(2)
	}
	defs, err := r.LoadDefs(ctx)
	must("load definitions", err)
	want := map[string]bool{}
	for _, id := range strings.Split(*only, ",") {
		if id = strings.TrimSpace(id); id != "" {
			want[id] = true
		}
	}
	var ids []string
	for _, d := range defs {
		if !d.Enabled || (len(want) > 0 && !want[d.ID]) {
			continue
		}
		var n int
		_ = st.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM series_obs WHERE series_id = ?`, d.ID).Scan(&n)
		if n > 0 && !*refetch && d.Provider != series.ProviderDerived {
			fmt.Printf("skip   %-26s %d rows already (use --refetch)\n", d.ID, n)
			continue
		}
		ids = append(ids, d.ID)
	}
	if len(ids) == 0 {
		fmt.Println("nothing to do")
		return
	}
	res, err := r.Refresh(ctx, series.Options{Only: ids, Full: true, DryRun: *dry})
	if err != nil {
		fmt.Fprintln(os.Stderr, "stopped:", err)
	}
	failed := 0
	for _, x := range res {
		switch {
		case x.Skipped != "":
			fmt.Println(x.ID, x.Skipped)
		case x.Err != "":
			failed++
			fmt.Printf("FAIL   %-26s %s\n", x.ID, x.Err)
		default:
			fmt.Printf("ok     %-26s written %6d  total %6d  %s .. %s\n", x.ID, x.Rows, x.Count, x.First, x.Last)
		}
	}
	if failed > 0 || err != nil {
		os.Exit(1)
	}
}

// runSeriesReport prints every series with its rows, first and last date, state and last error. Reads the store only.
func runSeriesReport(args []string) {
	_ = args
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	must("migrate", st.Migrate())
	rows, err := series.Statuses(context.Background(), st.DB, time.Now())
	must("statuses", err)
	var snaps int
	var lastSnap string
	_ = st.DB.QueryRow(`SELECT COUNT(DISTINCT snapshot_date), COALESCE(MAX(snapshot_date),'') FROM shadow_snapshots`).Scan(&snaps, &lastSnap)
	fmt.Printf("shadow switch: %v · snapshot days: %d · latest: %s\n", onOffStr(series.NewRunner(st.DB, "").Enabled(context.Background())), snaps, lastSnap)
	fmt.Printf("%-26s %-11s %-3s %7s %-10s %-10s %-6s %s\n", "series", "provider", "on", "rows", "first", "last", "state", "last error")
	for _, s := range rows {
		on := "no"
		if s.Enabled {
			on = "yes"
		}
		fmt.Printf("%-26s %-11s %-3s %7d %-10s %-10s %-6s %s\n", s.ID, s.Provider, on, s.Rows, s.FirstObs, s.LastObs, s.State, s.LastError)
	}
}

// runStockFacts runs the Saturday company-figures job now.
func runWorldFigures() {
	st, r := openSeries("world-figures")
	defer st.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	if !r.Enabled(ctx) {
		fmt.Fprintln(os.Stderr, "series_shadow_enabled is off")
		os.Exit(2)
	}
	must("world figures", r.RunWorld(ctx))
}

func runStockFacts() {
	st, r := openSeries("stock-facts")
	defer st.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	if !r.Enabled(ctx) {
		fmt.Fprintln(os.Stderr, "series_shadow_enabled is off")
		os.Exit(2)
	}
	must("stock facts", stockfacts.NewLoader(st.DB).Run(ctx))
}
