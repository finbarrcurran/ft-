package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"

	"ft/internal/config"
	"ft/internal/cryptotracking"
	"ft/internal/store"
)

// runCryptoTrackingImport: ft crypto-tracking-import [--user-id N] [--dry-run] FILE.xlsx
// Imports Fin's Crypto Register (levels, verdict, entry trigger, stop) into crypto_tracking. Idempotent: a re-run of
// the same file reports "unchanged" for every row and writes nothing. --dry-run writes nothing at all. No LLM, no
// price call, no alert.
func runCryptoTrackingImport(args []string) {
	fs := flag.NewFlagSet("crypto-tracking-import", flag.ExitOnError)
	userID := fs.Int64("user-id", 1, "user id")
	dry := fs.Bool("dry-run", false, "parse and report only; write nothing")
	_ = fs.Parse(args)
	if fs.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: ft crypto-tracking-import [--user-id N] [--dry-run] FILE.xlsx")
		os.Exit(2)
	}
	cfg, err := config.Load()
	must("load config", err)
	st, err := store.Open(cfg.DBPath)
	must("open store", err)
	defer st.Close()
	ctx := context.Background()
	// A dry run changes nothing, migrations included: it needs the table (migration 0078) to compare against,
	// and without it reports every row as new. A live import migrates first, as every other import does.
	hasTable := true
	if *dry {
		var n int
		must("check table", st.DB.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name='crypto_tracking'`).Scan(&n))
		hasTable = n == 1
		if !hasTable {
			fmt.Println("note: table crypto_tracking does not exist yet (migration 0078 not applied); every row is reported as new")
		}
	} else {
		must("migrate", st.Migrate())
	}

	members, err := st.ListCryptoIndexMembers(ctx, "visser46")
	must("index members", err)
	var idx, hold []string
	for _, m := range members {
		idx = append(idx, m.Symbol)
	}
	hs, err := st.ListCryptoHoldings(ctx, *userID)
	must("crypto holdings", err)
	inIdx := map[string]bool{}
	for _, s := range idx {
		inIdx[strings.ToUpper(s)] = true
	}
	var extras []string
	for _, h := range hs {
		sym := strings.ToUpper(h.Symbol)
		hold = append(hold, sym)
		if !inIdx[sym] {
			extras = append(extras, sym)
		}
	}
	f, err := os.Open(fs.Arg(0))
	must("open file", err)
	plan, err := cryptotracking.Parse(f, *userID, idx, hold)
	f.Close()
	must("parse", err)

	mode := "LIVE"
	if *dry {
		mode = "DRY RUN (nothing written)"
	}
	fmt.Printf("crypto-tracking-import %s | %s\n", mode, fs.Arg(0))
	counts := map[string]int{}
	covered := map[string]bool{}
	for _, t := range plan.Rows {
		var act string
		if *dry && !hasTable {
			act = "new"
		} else if *dry {
			act, err = st.PreviewCryptoTracking(ctx, t)
		} else {
			act, err = st.UpsertCryptoTracking(ctx, t)
		}
		must("write "+t.Symbol, err)
		counts[act]++
		covered[t.Symbol] = true
		flag := ""
		if t.Flags != "" {
			flag = "  [" + t.Flags + "]"
		}
		fmt.Printf("  %-9s %-9s %-26s %-8s S1=%-10v R1=%-10v stop=%-10v%s\n", act, t.SetKey, t.Source, t.Symbol, ptr(t.Support1), ptr(t.Resistance1), ptr(t.StopPrice), flag)
	}
	fmt.Printf("\nrows: %d new, %d updated, %d unchanged\n", counts["new"], counts["updated"], counts["unchanged"])
	var noRead []string
	for _, m := range members {
		if !covered[strings.ToUpper(m.Symbol)] {
			noRead = append(noRead, m.Symbol)
		}
	}
	sort.Strings(noRead)
	fmt.Printf("index members matched by the file: %d of %d; with no row: %s\n", len(members)-len(noRead), len(members), orNone(noRead))
	sort.Strings(extras)
	var extrasNoRead []string
	for _, e := range extras {
		if !covered[e] {
			extrasNoRead = append(extrasNoRead, e)
		}
	}
	fmt.Printf("extra holdings (not in the 46): %s | no levels in the file for: %s\n", strings.Join(extras, " "), orNone(extrasNoRead))
	sort.Strings(plan.Unmatched)
	fmt.Printf("tickers in the file matching neither the 46 nor a holding (skipped): %s\n", orNone(plan.Unmatched))
	for _, t := range plan.Rows {
		if t.Flags == "no_usd_pair" || t.Flags == "no_levels" {
			fmt.Printf("FLAG %s: %s (no levels imported; tracked for fundamentals only)\n", t.Symbol, t.Flags)
		}
	}
	fmt.Printf("holdings list on the Register sheet (column T, cross-check only, not imported): %s\n", strings.Join(plan.SheetHoldings, " "))
	fmt.Printf("  on the sheet but not in FT crypto holdings: %s\n  in FT crypto holdings but not on the sheet: %s\n", orNone(plan.NotInFT), orNone(plan.NotOnSheet))
	for _, w := range plan.Warnings {
		fmt.Println("WARNING:", w)
	}
	fmt.Println("no alert is wired to these rows; prices are not stored here (distances are computed from the live price when read)")
}

func ptr(p *float64) any {
	if p == nil {
		return "-"
	}
	return *p
}

func orNone(s []string) string {
	if len(s) == 0 {
		return "none"
	}
	return strings.Join(s, " ")
}
