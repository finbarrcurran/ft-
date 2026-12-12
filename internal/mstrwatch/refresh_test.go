package mstrwatch

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testContact = "Test Person test@example.org"

func testFetcher(t *testing.T, h http.HandlerFunc) *secFetcher {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	f, err := newSECFetcher(testContact)
	if err != nil {
		t.Fatal(err)
	}
	f.dataURL, f.wwwURL, f.gap, f.blockWait = srv.URL, srv.URL, 0, 0
	return f
}

func TestContactForm(t *testing.T) {
	for _, bad := range []string{"", "me@example.org", "Just A Name", "Name x@y", "Name a@b.com\r\nX: 1"} {
		if _, err := newSECFetcher(bad); !errors.Is(err, ErrNoContact) {
			t.Errorf("contact %q accepted", bad)
		}
	}
	if _, err := newSECFetcher(testContact); err != nil {
		t.Fatal(err)
	}
}

func TestStopsAfterTwoBlockPagesAndStaysPaused(t *testing.T) {
	var hits int32
	f := testFetcher(t, func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte("Undeclared Automated Tool " + r.UserAgent()))
	})
	dir := t.TempDir()
	st, err := fetchFilings(context.Background(), Options{Dir: dir, Fetch: true, Now: time.Now(), fetcher: f})
	if err != nil || !st.Blocked || st.OK || hits != 2 {
		t.Fatalf("blocked=%v ok=%v hits=%d err=%v", st.Blocked, st.OK, hits, err)
	}
	b, _ := os.ReadFile(filepath.Join(dir, "fetch.json"))
	if strings.Contains(string(b), "example.org") {
		t.Fatal("contact written to fetch.json")
	}
	// A scheduled run must not call SEC again.
	if _, err := fetchFilings(context.Background(), Options{Dir: dir, Fetch: true, Now: time.Now(), fetcher: f}); err != nil || hits != 2 {
		t.Fatalf("scheduled run called SEC while blocked (hits=%d)", hits)
	}
}

func TestFetchCachesNewFilingsOnly(t *testing.T) {
	var docs int32
	f := testFetcher(t, func(w http.ResponseWriter, r *http.Request) {
		if r.UserAgent() != testContact {
			t.Errorf("wrong user agent")
		}
		if r.URL.Path == submissionsPath {
			w.Write([]byte(`{"filings":{"recent":{"accessionNumber":["0001193125-26-000001","0001193125-26-000002","0001193125-24-000003"],"filingDate":["2026-01-05","2026-01-06","2024-01-05"],"form":["8-K","4","8-K"],"primaryDocument":["a.htm","b.htm","c.htm"]}}}`))
			return
		}
		atomic.AddInt32(&docs, 1)
		w.Write([]byte("<html>x</html>"))
	})
	dir := t.TempDir()
	for want := range []int{0, 1} {
		n, err := f.fetch(context.Background(), dir)
		if err != nil || n != 1-want {
			t.Fatalf("run %d: added %d err %v", want, n, err)
		}
	}
	if docs != 1 {
		t.Fatalf("downloaded %d documents", docs)
	}
}

func TestHistoryAnchoredMetricsUseEarlierAnchors(t *testing.T) {
	cfg, _ := DefaultConfig()
	a, _ := DefaultAnchors()
	day := func(s string) time.Time { d, _ := time.Parse("2006-01-02", s); return d }
	var ws []Weekly
	var weeks []time.Time
	book := PriceBook{CoinMetrics: closes{}, MSTR: closes{}, STRC: closes{}, EURUSD: closes{}}
	for _, d := range []string{"2025-05-25", "2026-10-18", "2026-11-01"} {
		ws = append(ws, Weekly{PeriodEnd: day(d), PeriodStart: day(d).AddDate(0, 0, -6), Filed: day(d).AddDate(0, 0, 1),
			BTCHeld: Val{V: 800000, Found: true}, Reserve: Val{V: 3e9, Found: true}, USDCash: Val{V: 1e9, Found: true}})
		weeks = append(weeks, day(d))
		book.CoinMetrics[d], book.MSTR[d], book.STRC[d], book.EURUSD[d] = 50000, 100, 95, 1.1
	}
	h := BuildHistory(cfg, a, ws, book, weeks)
	if h[3].From != "2026-10-18" || h[1].From != "2026-10-18" {
		t.Fatalf("#4 from %q, #2 from %q", h[3].From, h[1].From)
	}
}

func TestViewStaleness(t *testing.T) {
	dir := t.TempDir()
	v, err := ReadView(dir, time.Now())
	if err != nil || v.Available || !v.Stale {
		t.Fatalf("missing file: %+v %v", v, err)
	}
	now := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	s := `{"schema":1,"generated_at":"2026-12-07T14:00:00Z","result":{"latest_filing":"2026-12-07"}}`
	if err := writeAtomic(filepath.Join(dir, "status.json"), []byte(s)); err != nil {
		t.Fatal(err)
	}
	if v, _ = ReadView(dir, now); !v.Available || v.Stale {
		t.Fatalf("fresh file marked stale: %v", v.StaleReasons)
	}
	if v, _ = ReadView(dir, now.AddDate(0, 0, 10)); !v.Stale || len(v.StaleReasons) != 2 {
		t.Fatalf("old file: %v", v.StaleReasons)
	}
	left, _ := filepath.Glob(filepath.Join(dir, ".tmp-*"))
	if len(left) != 0 {
		t.Fatal("temp file left behind")
	}
}

func TestZonesFollowTheConfig(t *testing.T) {
	cfg, _ := DefaultConfig()
	got := map[int][]Zone{}
	for _, m := range cfg.Metrics {
		got[m.ID] = zones(m.Bands)
	}
	if z := got[1]; len(z) != 2 || z[0] != (Zone{12, 24, "amber"}) || z[1].To != 12 || z[1].Status != "red" {
		t.Fatalf("#1 (higher is better): %+v", z)
	}
	if z := got[8]; len(z) != 2 || z[0] != (Zone{4, 8, "amber"}) || z[1].From != 8 || z[1].Status != "red" {
		t.Fatalf("#8 (lower is better): %+v", z)
	}
	if got[6] != nil {
		t.Fatalf("#6 is categorical: %+v", got[6])
	}
}
