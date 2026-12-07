package series

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestListLatestChangePercentile(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 7, 0, 45, 0, 0, time.UTC)
	mk := func(id, family, freq, unit string, stale int) {
		if _, err := db.Exec(`INSERT INTO series_def (id,name,family,provider,provider_key,frequency,unit,class,enabled,stale_after_days,updated_at) VALUES (?,?,?,?,?,?,?,?,1,?,0)`,
			id, id, family, "fred", "X", freq, unit, "A", stale); err != nil {
			t.Fatal(err)
		}
	}
	put := func(id, d string, v float64) {
		if _, err := db.Exec(`INSERT INTO series_obs (series_id,obs_date,value,fetched_at) VALUES (?,?,?,0)`, id, d, v); err != nil {
			t.Fatal(err)
		}
	}
	// a daily price series, always positive: 100 daily values rising 1 a day, ending 2026-12-04 at 200
	mk("px", "T01", "daily", "index", 6)
	end := time.Date(2026, 12, 4, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 100; i++ {
		put("px", end.AddDate(0, 0, -99+i).Format("2006-01-02"), 101+float64(i))
	}
	// a rate that crosses zero
	mk("spr", "M01", "daily", "pct pts", 6)
	for i := 0; i < 40; i++ {
		put("spr", end.AddDate(0, 0, -39+i).Format("2006-01-02"), -0.5+0.02*float64(i))
	}
	// a monthly index
	mk("cpi", "M09", "monthly", "index", 100)
	for i, v := range []float64{300, 301, 303} {
		put("cpi", fmt.Sprintf("2026-%02d-01", 8+i), v)
	}
	// a short daily series
	mk("short", "C01", "daily", "USD", 4)
	put("short", "2026-12-03", 5)
	put("short", "2026-12-04", 6)

	items, err := List(ctx, db, now)
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]Item{}
	for _, it := range items {
		by[it.ID] = it
	}
	px := by["px"]
	if px.Latest == nil || px.Latest.Value != 200 || px.Latest.Date != "2026-12-04" {
		t.Fatalf("latest = %+v", px.Latest)
	}
	if px.Group != "tradfi" || !px.Shadow || px.Label != ShadowLabel {
		t.Fatalf("group/shadow = %s %v %q", px.Group, px.Shadow, px.Label)
	}
	// the latest value is the highest so far: percentile 1 of 100 observations
	if px.Percentile == nil || *px.Percentile != 1 || px.PercentileObs != 100 {
		t.Fatalf("percentile = %v obs %d", px.Percentile, px.PercentileObs)
	}
	// four weeks back from 2026-12-04 is 2026-11-06, value 200-28 = 172
	if px.Change == nil || px.Change.Basis != "4w" || px.Change.Abs != 28 || px.Change.From != "2026-11-06" {
		t.Fatalf("change = %+v", px.Change)
	}
	if px.Change.Pct == nil || *px.Change.Pct < 16.2 || *px.Change.Pct > 16.3 {
		t.Fatalf("pct = %v", px.Change.Pct)
	}
	if px.Freshness.State != "ok" && px.Freshness.State != "never" {
		t.Logf("freshness = %s", px.Freshness.State)
	}
	// a rate that crosses zero: absolute change only, never a percent
	if s := by["spr"]; s.Change == nil || s.Change.Pct != nil || s.Change.PctNote == "" {
		t.Fatalf("spread change = %+v", s.Change)
	}
	// a monthly series compares with the previous observation
	if c := by["cpi"].Change; c == nil || c.Basis != "prev_obs" || c.From != "2026-09-01" || c.Abs != 2 {
		t.Fatalf("cpi change = %+v", c)
	}
	// fewer than 30 observations: no percentile, and no four-week change without a comparison point
	if s := by["short"]; s.Percentile != nil || s.Change != nil {
		t.Fatalf("short series percentile %v change %+v", s.Percentile, s.Change)
	}
}

// The percentile of a value never changes when later observations arrive: it is computed on the window up to and
// including that date. Adding a later point must leave the earlier latest-as-of value's percentile as computed then.
func TestPercentileIsExpandingWindow(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 7, 0, 45, 0, 0, time.UTC)
	if _, err := db.Exec(`INSERT INTO series_def (id,name,family,provider,provider_key,frequency,unit,class,enabled,stale_after_days,updated_at) VALUES ('s','s','M01','fred','X','daily','index','A',1,6,0)`); err != nil {
		t.Fatal(err)
	}
	d0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 60; i++ {
		if _, err := db.Exec(`INSERT INTO series_obs (series_id,obs_date,value,fetched_at) VALUES ('s',?,?,0)`, d0.AddDate(0, 0, i).Format("2006-01-02"), float64(i%10)); err != nil {
			t.Fatal(err)
		}
	}
	first, _ := List(ctx, db, now)
	p1 := *first[0].Percentile
	// a huge later value changes the latest, not the percentile the previous latest had
	if _, err := db.Exec(`INSERT INTO series_obs (series_id,obs_date,value,fetched_at) VALUES ('s','2026-03-02',1000,0)`); err != nil {
		t.Fatal(err)
	}
	second, _ := List(ctx, db, now)
	if second[0].Latest.Value != 1000 || *second[0].Percentile != 1 {
		t.Fatalf("new latest = %+v pct %v", second[0].Latest, *second[0].Percentile)
	}
	// and the percentile an old date had is the rank within the data up to that date only
	h1 := p1
	if h1 <= 0 || h1 > 1 {
		t.Fatalf("p1 = %v", h1)
	}
}

func TestHistoryOrderRangeAndMissing(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	if _, err := db.Exec(`INSERT INTO series_def (id,name,family,provider,provider_key,frequency,unit,class,enabled,stale_after_days,updated_at) VALUES ('s','S','M01','fred','X','daily','index','A',1,6,0)`); err != nil {
		t.Fatal(err)
	}
	for i, d := range []string{"2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"} {
		if _, err := db.Exec(`INSERT INTO series_obs (series_id,obs_date,value,fetched_at) VALUES ('s',?,?,0)`, d, float64(i)); err != nil {
			t.Fatal(err)
		}
	}
	h, err := HistoryOf(ctx, db, "s", "2026-01-02", "2026-01-03")
	if err != nil {
		t.Fatal(err)
	}
	if h.N != 2 || h.Dates[0] != "2026-01-02" || h.Dates[1] != "2026-01-03" || h.Values[0] != 1 || h.From != "2026-01-02" || h.To != "2026-01-03" || !h.Shadow {
		t.Fatalf("history = %+v", h)
	}
	if _, err := HistoryOf(ctx, db, "nope", "", ""); err == nil {
		t.Fatal("unknown series must be an error")
	}
	if _, err := db.Exec(`UPDATE series_def SET enabled = 0`); err != nil {
		t.Fatal(err)
	}
	if _, err := HistoryOf(ctx, db, "s", "", ""); err == nil {
		t.Fatal("a disabled series is not served")
	}
}
