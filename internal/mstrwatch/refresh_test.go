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

func TestHistoryAnchoredMetricsStartAtAnchor(t *testing.T) {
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
	if h[3].From != "2026-11-01" || h[1].From != "2026-10-18" {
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

// Text condensed from Exhibit 99.1 filed for the week to 2026-10-11 (a US
// holiday week: the 8-K body was only a cover note).
const holidayExhibit = `<p>ATM Update On October 12, 2026, Strategy announced an update: During Period October 5, 2026 to October 11, 2026 As of October 11, 2026 Security Shares Sold Notional Value (in millions) Net Proceeds (in millions) Available for Issuance and Sale (in millions) STRF Stock - $ - $ - $ 1,619.3 STRC Stock - $ - $ - $ 17,510.8 STRK Stock - $ - $ - $ 2,100.0 STRD Stock - $ - $ - $ 4,014.8 MSTR Stock 125,183 $ - $ 21.0 (3) $ 18,807.6 Class A Common Stock Total $ 21.0</p>
<p>BTC Update On October 12, 2026, Strategy announced updates: During Period October 5, 2026 to October 11, 2026 As of October 11, 2026 BTC Purchased (1) Aggregate Purchase Price (in millions) (2) Average Purchase Price (2) Aggregate BTC Holdings Aggregate Purchase Price (in billions) (2) Average Purchase Price (2) 250 $ 21.5 $ 86,194 848,250 $ 64.00 $ 75,444</p>
<p>Repurchase Program Updates During Period October 5, 2026 to October 11, 2026 Security Shares Repurchased Aggregate Purchase Price (in millions) STRF Stock (1) - $ - 10.00% Series A STRC Stock (1) 1,932,145 $ 192.4 Variable Rate STRK Stock (1) - $ - 8.00% Series A STRD Stock (1) - $ - 10.00% Series A MSTR Stock (2) - $ - Class A Common Stock Total 1,932,145 $ 192.4</p>
<p>As of October 11, 2026, the balances of the USD Reserve and USD Cash were $4.88 billion and $640.5 million, respectively.</p>`

const holidayCover = `<html><p>Item 8.01 Other Events. On October 12, 2026, Strategy Inc issued a press release announcing certain capital markets and capital management updates. A copy is filed as <a href="mstr-ex99_1.htm">Exhibit 99.1</a>.</p></html>`

func TestHolidayWeekExhibitIsFetchedOnce(t *testing.T) {
	t.Run("linked", func(t *testing.T) { holidayWeek(t, holidayCover) })
	t.Run("not linked", func(t *testing.T) {
		holidayWeek(t, strings.Replace(holidayCover, ` href="mstr-ex99_1.htm"`, "", 1))
	})
}

func holidayWeek(t *testing.T, cover string) {
	var exhibits int32
	f := testFetcher(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == submissionsPath:
			w.Write([]byte(`{"filings":{"recent":{"accessionNumber":["0001193125-26-419726"],"filingDate":["2026-10-13"],"form":["8-K"],"primaryDocument":["cover.htm"]}}}`))
		case strings.HasSuffix(r.URL.Path, "mstr-ex99_1.htm"):
			atomic.AddInt32(&exhibits, 1)
			w.Write([]byte(holidayExhibit))
		case strings.HasSuffix(r.URL.Path, "index.json"):
			w.Write([]byte(`{"directory":{"item":[{"name":"cover.htm"},{"name":"mstr-ex99_1.htm"}]}}`))
		default:
			w.Write([]byte(cover))
		}
	})
	dir := t.TempDir()
	for i := 0; i < 2; i++ {
		if _, err := f.fetch(context.Background(), dir); err != nil {
			t.Fatal(err)
		}
	}
	if exhibits != 1 {
		t.Fatalf("exhibit fetched %d times", exhibits)
	}
	ws, _, err := LoadWeeklies(filepath.Join(dir, "filings"), filepath.Join(dir, "submissions.json"))
	if err != nil || len(ws) != 1 {
		t.Fatalf("%d weeklies, %v", len(ws), err)
	}
	w := ws[0]
	if w.BTCHeld.V != 848250 || w.BTCBought.V != 250 || w.ATMShares["MSTR"].V != 125183 || w.RepoShares["STRC"].V != 1932145 || w.Reserve.V != 4.88e9 || w.USDCash.V != 640.5e6 {
		t.Fatalf("parsed %+v", w)
	}
}
