package series

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func mkObs(n int, f func(i int) float64) []Obs {
	t0 := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	out := make([]Obs, n)
	for i := range out {
		out[i] = Obs{t0.AddDate(0, 0, i).Format("2006-01-02"), f(i)}
	}
	return out
}

// A value at date D must never change when later data arrives: run each new op on a prefix and on the whole series
// and compare every date the prefix has.
func TestNewOpsNeverChangeWhenLaterDataArrives(t *testing.T) {
	a := mkObs(400, func(i int) float64 { return 100 + 7*math.Sin(float64(i)/9) + float64(i)*0.3 })
	b := mkObs(400, func(i int) float64 { return 50 + float64(i%17) })
	specs := []DeriveSpec{
		{Op: "expanding_std", Inputs: []string{"a"}, MinObs: 30},
		{Op: "expanding_zscore", Inputs: []string{"a"}, MinObs: 30},
		{Op: "linear_combination", Inputs: []string{"a", "b"}, Coeffs: []float64{1, -1000}},
	}
	for _, sp := range specs {
		full, err := Derive(sp, map[string][]Obs{"a": a, "b": b})
		if err != nil || len(full) == 0 {
			t.Fatalf("%s: %v (%d rows)", sp.Op, err, len(full))
		}
		fm := map[string]float64{}
		for _, o := range full {
			fm[o.Date] = o.Value
		}
		for _, cut := range []int{40, 123, 399} {
			part, err := Derive(sp, map[string][]Obs{"a": a[:cut], "b": b[:cut]})
			if err != nil {
				t.Fatal(err)
			}
			for _, o := range part {
				if fm[o.Date] != o.Value {
					t.Fatalf("%s: value at %s changed from %v to %v when later data arrived", sp.Op, o.Date, o.Value, fm[o.Date])
				}
			}
		}
	}
}

func TestExpandingStdAndZscoreValues(t *testing.T) {
	a := mkObs(5, func(i int) float64 { return []float64{2, 4, 4, 4, 5}[i] })
	std, _ := Derive(DeriveSpec{Op: "expanding_std", Inputs: []string{"a"}, MinObs: 2}, map[string][]Obs{"a": a})
	// sample std of {2,4} = sqrt(2); of {2,4,4,4,5}: mean 3.8, sum sq dev 5.2, /4 -> sqrt(1.2)
	if len(std) != 4 || math.Abs(std[0].Value-math.Sqrt(2)) > 1e-12 || math.Abs(std[3].Value-math.Sqrt(1.2)) > 1e-12 {
		t.Fatalf("std = %+v", std)
	}
	z, _ := Derive(DeriveSpec{Op: "expanding_zscore", Inputs: []string{"a"}, MinObs: 2}, map[string][]Obs{"a": a})
	want := (5 - 3.8) / math.Sqrt(1.2)
	if len(z) != 4 || math.Abs(z[3].Value-want) > 1e-12 {
		t.Fatalf("z = %+v want %v", z, want)
	}
	// no spread -> no value (never a division by zero)
	flat := mkObs(10, func(int) float64 { return 3 })
	if o, _ := Derive(DeriveSpec{Op: "expanding_zscore", Inputs: []string{"a"}, MinObs: 2}, map[string][]Obs{"a": flat}); len(o) != 0 {
		t.Fatalf("flat series gave %v", o)
	}
}

func TestLinearCombinationJoinsOnSharedDates(t *testing.T) {
	a := []Obs{{"2026-01-07", 100}, {"2026-01-14", 110}, {"2026-01-21", 120}}
	b := []Obs{{"2026-01-07", 10}, {"2026-01-21", 30}}
	c := []Obs{{"2026-01-07", 1}, {"2026-01-14", 2}, {"2026-01-21", 3}}
	out, err := Derive(DeriveSpec{Op: "linear_combination", Inputs: []string{"a", "b", "c"}, Coeffs: []float64{1, -1, -1000}}, map[string][]Obs{"a": a, "b": b, "c": c})
	if err != nil || len(out) != 2 || out[0].Value != 100-10-1000 || out[1].Date != "2026-01-21" || out[1].Value != 120-30-3000 {
		t.Fatalf("out=%+v err=%v", out, err)
	}
	for _, bad := range []DeriveSpec{
		{Op: "linear_combination", Inputs: []string{"a"}, Coeffs: []float64{1}},
		{Op: "linear_combination", Inputs: []string{"a", "b"}, Coeffs: []float64{1}},
	} {
		if bad.Validate("x") == nil {
			t.Fatalf("%+v should not validate", bad)
		}
	}
}

func TestShillerParserReadsFixtureAndValidatesLayout(t *testing.T) {
	good, err := os.ReadFile("testdata/shiller_fixture.xls")
	if err != nil {
		t.Fatal(err)
	}
	all, err := parseShiller(good)
	if err != nil {
		t.Fatal(err)
	}
	p := all["P"]
	if len(p) != 250 || p[0].Date != "1871-01-01" || p[0].Value != 4.44 || p[249].Date != "1891-10-01" {
		t.Fatalf("P: n=%d first=%v last=%v", len(p), p[0], p[len(p)-1])
	}
	// October is written 1871.1 in the file: it must still be month 10, not month 1
	for _, o := range p {
		if o.Date == "1871-10-01" {
			goto okOct
		}
	}
	t.Fatal("October row missing")
okOct:
	if c := all["CAPE"]; len(c) != 130 || c[0].Date != "1881-01-01" {
		t.Fatalf("CAPE (NA rows skipped): n=%d first=%v", len(c), c[0])
	}
	if e := all["ECY"]; math.Abs(e[0].Value-2) > 1e-9 { // 0.02 stored, shown as 2 %
		t.Fatalf("ECY first = %v", e[0])
	}
	if d := all["D"]; len(d) != 247 { // the last three months have no dividend yet
		t.Fatalf("D n=%d", len(d))
	}
	bad, err := os.ReadFile("testdata/shiller_bad_layout.xls")
	if err != nil {
		t.Fatal(err)
	}
	if out, err := parseShiller(bad); err == nil || out != nil {
		t.Fatalf("a moved column must fail loudly, got %v", err)
	}
	if _, err := parseShiller([]byte("not a spreadsheet")); err == nil {
		t.Fatal("garbage must fail")
	}
}

// With a real download, SHILLER_XLS=/path/ie_data.xls go test -run RealFile
func TestShillerParserRealFile(t *testing.T) {
	path := os.Getenv("SHILLER_XLS")
	if path == "" {
		t.Skip("SHILLER_XLS not set")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	all, err := parseShiller(b)
	if err != nil {
		t.Fatal(err)
	}
	for k, v := range all {
		t.Logf("%-7s n=%5d first=%s last=%s %v", k, len(v), v[0].Date, v[len(v)-1].Date, v[len(v)-1].Value)
	}
}

func TestShillerProviderReadsLinkFromPageAndCachesTheFile(t *testing.T) {
	file, err := os.ReadFile("testdata/shiller_fixture.xls")
	if err != nil {
		t.Fatal(err)
	}
	var fileHits, pageHits int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/":
			atomic.AddInt32(&pageHits, 1)
			fmt.Fprintf(w, `<html><a href="%s/dl/ie_data.xls?ver=123&amp;x=1">file</a></html>`, srv.URL)
		case "/dl/ie_data.xls":
			atomic.AddInt32(&fileHits, 1)
			if r.URL.Query().Get("x") != "1" { // the &amp; in the page must have been unescaped
				http.Error(w, "bad query", 400)
				return
			}
			w.Write(file)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	s := newShiller(srv.URL+"/", fastLim())
	s.g.backoff = time.Millisecond
	ctx := context.Background()
	for _, k := range []string{"CAPE", "P", "ECY"} {
		got, err := s.Fetch(ctx, Def{ID: "x", ProviderKey: k}, time.Time{})
		if err != nil || len(got) == 0 {
			t.Fatalf("%s: %v", k, err)
		}
	}
	if fileHits != 1 || pageHits != 1 {
		t.Fatalf("one download for three series expected, got page=%d file=%d", pageHits, fileHits)
	}
	if _, err := s.Fetch(ctx, Def{ID: "x", ProviderKey: "NOPE"}, time.Time{}); err == nil {
		t.Fatal("unknown column must fail")
	}
}

func TestShillerFailureWritesNothingAndGoesStale(t *testing.T) {
	bad, _ := os.ReadFile("testdata/shiller_bad_layout.xls")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" {
			fmt.Fprintf(w, `<a href="http://%s/f/ie_data.xls">x</a>`, r.Host)
			return
		}
		w.Write(bad)
	}))
	defer srv.Close()
	db := testDB(t)
	ctx := context.Background()
	run := &Runner{DB: db, Now: time.Now, Overlap: 24 * time.Hour, Providers: map[string]Fetcher{ProviderShiller: newShiller(srv.URL+"/", fastLim())}}
	d := Def{ID: "shiller_cape", Name: "CAPE", Family: "T08", Provider: ProviderShiller, ProviderKey: "CAPE", Frequency: "monthly", Enabled: true}
	if err := d.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := run.SyncDefs(ctx, []Def{d}); err != nil {
		t.Fatal(err)
	}
	res, err := run.Refresh(ctx, Options{})
	if err != nil || len(res) != 1 || res[0].Err == "" {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	var n int
	db.QueryRow(`SELECT COUNT(*) FROM series_obs WHERE series_id='shiller_cape'`).Scan(&n)
	if n != 0 {
		t.Fatalf("%d rows written on a failed parse", n)
	}
}

func TestProvisionalLatestIsExcludedFromPercentileAndStats(t *testing.T) {
	db := testDB(t)
	ctx := context.Background()
	if _, err := db.Exec(`INSERT INTO series_def (id,name,family,provider,provider_key,frequency,unit,class,enabled,stale_after_days,updated_at) VALUES ('sh','sh','T08','shiller','CAPE','monthly','ratio','A',1,75,0)`); err != nil {
		t.Fatal(err)
	}
	// 40 monthly values 1..40, then a provisional newest value far above all of them
	for i := 0; i < 40; i++ {
		db.Exec(`INSERT INTO series_obs VALUES ('sh', ?, ?, 0)`, fmt.Sprintf("%04d-%02d-01", 2020+i/12, 1+i%12), float64(i+1))
	}
	db.Exec(`INSERT INTO series_obs VALUES ('sh','2026-01-01',1000,0)`)
	items, err := List(ctx, db, time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	it := items[0]
	if !it.Provisional || it.Latest.Value != 1000 || it.PercentileAsOf != "2023-04-01" || it.Percentile == nil || *it.Percentile != 1 || it.PercentileObs != 40 {
		t.Fatalf("%+v pct=%v", it, it.Percentile)
	}
	h, err := HistoryOf(ctx, db, "sh", "", "")
	if err != nil || !h.ProvisionalLast {
		t.Fatalf("history provisionalLast = %v err=%v", h != nil && h.ProvisionalLast, err)
	}
	// a derived percentile over a Shiller input must not see the provisional newest observation
	if _, err := db.Exec(`INSERT INTO series_def (id,name,family,provider,provider_key,frequency,unit,class,enabled,derive_json,stale_after_days,updated_at) VALUES ('shp','shp','T08','derived','','monthly','','A',1,'{"op":"expanding_percentile","inputs":["sh"],"min_obs":30}',75,0)`); err != nil {
		t.Fatal(err)
	}
	run := &Runner{DB: db, Now: time.Now, Providers: map[string]Fetcher{}}
	res, err := run.Refresh(ctx, Options{Only: []string{"shp"}})
	if err != nil || len(res) != 1 || res[0].Err != "" {
		t.Fatalf("res=%+v err=%v", res, err)
	}
	var last string
	db.QueryRow(`SELECT MAX(obs_date) FROM series_obs WHERE series_id='shp'`).Scan(&last)
	if last != "2023-04-01" {
		t.Fatalf("derived percentile reached %s, want it to stop at the last finalised month 2023-04-01", last)
	}
}
