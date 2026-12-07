package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"time"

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
