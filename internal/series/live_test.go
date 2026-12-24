package series

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"
	"time"
)

// The live reading of each kind of input, and a z-score on top, against a separate calculation. The rest of the history
// must be the stored one.
func TestLiveReading(t *testing.T) {
	b, err := os.ReadFile("testdata/asof.json")
	if err != nil {
		t.Fatal(err)
	}
	var e asofFixture
	var l struct {
		At   []string              `json:"live_at"`
		Live []map[string]*float64 `json:"live"`
	}
	if json.Unmarshal(b, &e) != nil || json.Unmarshal(b, &l) != nil || len(l.At) != 3 {
		t.Fatal("bad fixture")
	}
	for i, today := range l.At {
		run := func(spec DeriveSpec, rows [][2]any, live bool) []Obs {
			var in []Obs
			for _, o := range toObs(rows) {
				if o.Date < today {
					in = append(in, o)
				}
			}
			spec.Op, spec.Inputs, spec.Today, spec.Live = "asof", []string{"x"}, dayT(today), live
			out, err := Derive(spec, map[string][]Obs{"x": in})
			if err != nil || len(out) == 0 {
				t.Fatal(err)
			}
			return out
		}
		zOf := func(m []Obs) []Obs {
			z, err := Derive(DeriveSpec{Op: "expanding_zscore", Inputs: []string{"m"}, MinObs: 24, Clip: 1.2, Invert: true}, map[string][]Obs{"m": m})
			if err != nil {
				t.Fatal(err)
			}
			return z
		}
		check := func(key string, got []Obs) {
			last, want := got[len(got)-1], l.Live[i][key]
			if want == nil {
				if last.Date == today {
					t.Errorf("%s on %s: %v, want none", key, today, last)
				}
				return
			}
			if last.Date != today || math.Abs(last.Value-*want) > 1e-9 {
				t.Errorf("%s on %s: %v, want %v", key, today, last, *want)
			}
		}
		for _, c := range []struct {
			key  string
			spec DeriveSpec
			rows [][2]any
		}{
			{"yoy", DeriveSpec{Form: "yoy", Delay: "month", MaxAge: 100}, e.Monthly},
			{"quarterly", DeriveSpec{Form: "level", Delay: "quarter", MaxAge: 220}, e.Quarterly},
			{"yoy_4w", DeriveSpec{Form: "yoy_4w", Delay: "week", MaxAge: 14}, e.Weekly},
			{"below_zero_18m", DeriveSpec{Form: "below_zero_18m", Delay: "month_end", MaxAge: 100}, e.Daily},
		} {
			got, stored := run(c.spec, c.rows, true), run(c.spec, c.rows, false)
			check(c.key, got)
			if n := len(got) - 1; n < len(stored)-1 || !reflect.DeepEqual(got[:n], stored[:n]) {
				t.Errorf("%s on %s: history differs", c.key, today)
			}
		}
		m := DeriveSpec{Form: "yoy", Delay: "month", MaxAge: 100, Grid: "month_end"}
		check("z", zOf(run(m, e.Monthly, true)))
	}
}

func TestLiveEdges(t *testing.T) {
	spec := DeriveSpec{Op: "asof", Inputs: []string{"x"}, Form: "level", Delay: "month", MaxAge: 100, Grid: "month_end", Live: true}
	in := map[string][]Obs{"x": {{"2026-08-01", 8}, {"2026-09-01", 9}, {"2026-10-01", 10}, {"2026-11-01", 11}}}
	for today, want := range map[string][]Obs{
		"2026-12-24": {{"2026-09-30", 8}, {"2026-10-31", 9}, {"2026-11-30", 10}, {"2026-12-24", 11}},                     // November is in, early
		"2027-01-05": {{"2026-09-30", 8}, {"2026-10-31", 9}, {"2026-11-30", 10}, {"2027-01-05", 11}},                     // 31 December already used it: moved, not counted twice
		"2027-03-20": {{"2026-09-30", 8}, {"2026-10-31", 9}, {"2026-11-30", 10}, {"2026-12-31", 11}, {"2027-01-31", 11}}, // over 100 days old: no live reading
	} {
		spec.Today = dayT(today)
		if got, err := Derive(spec, in); err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %v, %v", today, got, err)
		}
	}
	on := DeriveSpec{Op: "asof_on", Inputs: []string{"x", "p"}, Delay: "month", MaxAge: 100, Live: true}
	in["p"] = []Obs{{"2026-12-21", 1}, {"2026-12-22", 1}, {"2026-12-23", 1}}
	if got, err := Derive(on, in); err != nil || !reflect.DeepEqual(got, []Obs{{"2026-12-21", 10}, {"2026-12-22", 10}, {"2026-12-23", 11}}) {
		t.Errorf("asof_on: %v, %v", got, err)
	}
}

// Through the database: the list carries the live reading beside the stored one, stores nothing, and has none for a plain series.
func TestListLive(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	now := time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC)
	r := &Runner{DB: db, Now: func() time.Time { return now }}
	mk := func(id, provider, freq string, d *DeriveSpec) Def {
		return Def{ID: id, Name: id, Family: "M01", Provider: provider, ProviderKey: "X", Frequency: freq, Unit: "%", Enabled: true, Derive: d}
	}
	defs := []Def{
		mk("raw", "fred", "monthly", nil), mk("plain", ProviderDerived, "monthly", &DeriveSpec{Op: "product", Inputs: []string{"raw"}, Const: ptr(2)}),
		mk("known", ProviderDerived, "weekly", &DeriveSpec{Op: "asof", Inputs: []string{"raw"}, Form: "level", Delay: "month", MaxAge: 100}),
		mk("count", ProviderDerived, "weekly", &DeriveSpec{Op: "count", Inputs: []string{"known"}, Rules: []string{">=11"}, BlankWhenStale: true}),
	}
	if err := r.SyncDefs(ctx, defs); err != nil {
		t.Fatal(err)
	}
	for d, v := range map[string]float64{"2026-09-01": 9, "2026-10-01": 10, "2026-11-01": 11} {
		if _, err := db.Exec(`INSERT INTO series_obs (series_id,obs_date,value,fetched_at) VALUES ('raw',?,?,0)`, d, v); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := r.Refresh(ctx, Options{Only: []string{"plain", "known", "count"}}); err != nil {
		t.Fatal(err)
	}
	rows := func() (n int) { db.QueryRow(`SELECT COUNT(*) FROM series_obs`).Scan(&n); return }
	before := rows()
	items, err := List(ctx, db, now)
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]Item{}
	for _, it := range items {
		by[it.ID] = it
	}
	if by["raw"].Live != nil || by["plain"].Live != nil {
		t.Error("a series without an as-known-then input has a live reading")
	}
	for id, want := range map[string][2]float64{"known": {10, 11}, "count": {0, 1}} {
		it := by[id]
		if it.Latest == nil || it.Live == nil || it.Latest.Date != "2026-12-18" || it.Latest.Value != want[0] || *it.Live != (Point{"2026-12-24", want[1]}) {
			t.Errorf("%s: stored %v, live %v", id, it.Latest, it.Live)
		}
	}
	if rows() != before {
		t.Error("the live reading was stored")
	}
}

func ptr(v float64) *float64 { return &v }
