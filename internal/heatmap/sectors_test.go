package heatmap

import (
	"context"
	"errors"
	"math"
	"path/filepath"
	"strings"
	"testing"

	"ft/internal/market"
	"ft/internal/store"
)

func TestChange(t *testing.T) {
	c := []DayClose{{"2025-12-31", 80}, {"2026-02-27", 90}, {"2026-03-24", 95}, {"2026-03-30", 98}, {"2026-03-31", 100}}
	for _, x := range []struct {
		p, from string
		want    float64
	}{{"1d", "2026-03-30", 100/0.98 - 100}, {"1w", "2026-03-24", 100/0.95 - 100}, {"1m", "2026-02-27", 100/0.9 - 100}, {"ytd", "2025-12-31", 25}} {
		got, from, ok := Change(c, x.p)
		if !ok || from != x.from || math.Abs(got-x.want) > 1e-9 {
			t.Fatalf("%s: %v from %s %v", x.p, got, from, ok)
		}
	}
	// a stock listed in March has no year to date, and a hole near the start gives nothing
	if _, _, ok := Change(c[2:], "ytd"); ok {
		t.Fatal("year to date without a start")
	}
	if _, _, ok := Change([]DayClose{{"2026-01-05", 1}, {"2026-03-31", 2}}, "1w"); ok {
		t.Fatal("start too old")
	}
	// later closes never change an earlier answer
	a, _, _ := Change(c[:4], "ytd")
	if math.Abs(a-22.5) > 1e-9 {
		t.Fatal(a)
	}
}

func TestSectorOf(t *testing.T) {
	for _, x := range [][]string{{"X", "Information Technology", "", "Technology"}, {"X", "", "Basic Materials", "Materials"}, {"X", "Utilities", "Technology", "Utilities"}, {"JNJ", "", "", "Healthcare"}, {"X", "", "", NoSector}} {
		if got := SectorOf(x[0], x[1], x[2]); got != x[3] {
			t.Fatalf("%v: %s", x, got)
		}
	}
}

func TestSectorTiles(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	exec := func(q string, a ...any) {
		t.Helper()
		if _, err := st.DB.Exec(q, a...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO users (id, email, password_hash, created_at) VALUES (1,'a','b',0), (2,'c','d',0)`)
	exec(`INSERT INTO stock_holdings (user_id, name, ticker, sector, updated_at) VALUES (1,'Held Co','HLD','Technology',0), (2,'Other user','OTH','Technology',0)`)
	exec(`INSERT INTO watchlist (user_id, ticker, kind, sector, added_at, updated_at) VALUES (1,'HLD','stock','Energy',0,0), (1,'NEWCO','stock','Energy',0,0), (1,'GONE','stock','Energy',0,0), (1,'BTC','crypto','',0,0)`)
	fetch := func(_ context.Context, tk, _ string) ([]market.DailyClose, error) {
		switch tk {
		case "HLD":
			return []market.DailyClose{{Date: "2026-12-21", Close: 50}, {Date: "2026-12-22", Close: 100}, {Date: "2026-12-23", Close: 103}}, nil
		case "NEWCO":
			return []market.DailyClose{{Date: "2026-12-23", Close: 5}}, nil
		}
		return nil, errors.New("no chart")
	}
	if err := RefreshCloses(ctx, st.DB, fetch, 0); err != nil {
		t.Fatal(err)
	}
	var id int64
	if err := st.DB.QueryRow(`SELECT id FROM sector_universe WHERE etf_ticker_primary = 'XLE' AND code = 'gics_energy'`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO sector_snapshots (sector_universe_id, snapshot_date, close_primary, benchmark_spy_close, source) VALUES (?, '2026-12-22', 40, 1, 't'), (?, '2026-12-23', 39, 1, 't')`, id, id)
	m, err := SectorTiles(ctx, st.DB, 1, "1d")
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Tiles) != 2 || m.AsOf != "2026-12-23" || !strings.Contains(strings.Join(m.Missing, ","), "GONE,NEWCO") {
		t.Fatalf("%+v", m)
	}
	h, e := m.Tiles[0], m.Tiles[1]
	if h.Ticker != "HLD" || !h.Held || h.Sector != "Technology" || math.Abs(h.ChangePct-3) > 1e-9 || math.Abs(h.Shade-3) > 1e-9 {
		t.Fatalf("%+v", h)
	}
	if e.Ticker != "XLE" || e.Held || e.Sector != "Energy" || math.Abs(e.ChangePct+2.5) > 1e-9 || e.MarketCapB != 2*h.MarketCapB {
		t.Fatalf("%+v", e)
	}
	svg := Render(RenderOptions{Source: m.Tiles})
	if !strings.Contains(svg, "1 day, 2026-12-22 to 2026-12-23") || strings.Contains(svg, "Mkt cap") || strings.Contains(svg, "OTH") {
		t.Fatal(svg)
	}
}
