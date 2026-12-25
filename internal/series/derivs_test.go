package series

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"testing"
	"time"
)

type derivsFixture struct {
	Now    time.Time
	Feeds  map[string][][2]float64
	Days   map[string][][2]any
	Median [][2]any
}

func derivsData(t *testing.T) derivsFixture {
	t.Helper()
	b, err := os.ReadFile("testdata/derivs.json")
	var f derivsFixture
	if err == nil {
		err = json.Unmarshal(b, &f)
	}
	if err != nil || len(f.Median) == 0 {
		t.Fatalf("fixture: %v", err)
	}
	return f
}

func closeTo(t *testing.T, what string, got, want []Obs) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: %d values, want %d", what, len(got), len(want))
	}
	for i := range got {
		if got[i].Date != want[i].Date || math.Abs(got[i].Value-want[i].Value) > 1e-9*math.Max(1, math.Abs(want[i].Value)) {
			t.Fatalf("%s: %v, want %v", what, got[i], want[i])
		}
	}
}

// Funding per day and the median across exchanges against a separate calculation, then the same on a cut history.
func TestFundingAndMedian(t *testing.T) {
	f := derivsData(t)
	days := func(now time.Time) map[string][]Obs {
		out := map[string][]Obs{}
		for k, feed := range f.Feeds {
			var xs []stamped
			for _, x := range feed {
				if int64(x[0]) <= now.UnixMilli() {
					xs = append(xs, stamped{int64(x[0]), x[1]})
				}
			}
			out[k] = fundingDays(xs, now)
		}
		return out
	}
	spec := DeriveSpec{Op: "median", Inputs: []string{"A", "B", "C"}, MinIn: 2}
	if err := spec.Validate("m"); err != nil {
		t.Fatal(err)
	}
	full := days(f.Now)
	for k, want := range f.Days {
		closeTo(t, k, full[k], toObs(want))
	}
	med, err := Derive(spec, full)
	if err != nil {
		t.Fatal(err)
	}
	closeTo(t, "median", med, toObs(f.Median))
	for _, back := range []int{3, 11, 25} { // nothing later is used
		cut := f.Now.AddDate(0, 0, -back)
		part, err := Derive(spec, days(cut))
		if err != nil {
			t.Fatal(err)
		}
		closeTo(t, "prefix", part, med[:len(part)])
	}
}

// exchange answers from h and hands back its address.
func exchange(t *testing.T, h func(path string, q map[string]string) string) string {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := map[string]string{}
		for k, v := range r.URL.Query() {
			q[k] = v[0]
		}
		fmt.Fprint(w, h(r.URL.Path, q))
	}))
	t.Cleanup(s.Close)
	return s.URL
}

func ms(d string) int64 { return dayT(d).UnixMilli() }

func TestExchangeFetchers(t *testing.T) {
	ctx := context.Background()
	now := func() time.Time { return dayT("2026-12-24").Add(2 * time.Hour) }
	all := time.Time{}
	fetch := func(f Fetcher, key string, since time.Time) []Obs {
		t.Helper()
		out, err := f.Fetch(ctx, Def{ProviderKey: key}, since)
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		return out
	}
	same := func(what string, got, want []Obs) {
		t.Helper()
		closeTo(t, what, got, want)
	}

	// Binance: a midnight reading belongs to the day that ended; a reading at another hour is left out.
	bn := NewBinance()
	bn.g.lim, bn.now = nil, now
	bn.BaseURL = exchange(t, func(path string, q map[string]string) string {
		if q["symbol"] != "ETHUSDT" {
			t.Errorf("symbol %s", q["symbol"])
		}
		if path == "/fapi/v1/fundingRate" {
			start, _ := strconv.ParseInt(q["startTime"], 10, 64)
			out, n := "", 0
			for at := ms("2025-12-20"); at <= now().UnixMilli() && n < 1000; at += 8 * 3600000 {
				if at >= start {
					out += fmt.Sprintf(`,{"fundingTime":%d,"fundingRate":"0.0001"}`, at)
					n++
				}
			}
			return "[" + out[1:] + "]"
		}
		return fmt.Sprintf(`[{"timestamp":%d,"sumOpenInterestValue":"100.5","longAccount":"0.61"},{"timestamp":%d,"sumOpenInterestValue":"90","longAccount":"0.62"},{"timestamp":%d,"sumOpenInterestValue":"1","longAccount":"0.1"}]`, ms("2026-12-22"), ms("2026-12-23"), ms("2026-12-23")+3600000)
	})
	same("binance oi", fetch(bn, "oi:ETH", all), []Obs{{"2026-12-21", 100.5}, {"2026-12-22", 90}})
	same("binance long", fetch(bn, "long:ETH", dayT("2026-12-22")), []Obs{{"2026-12-22", 62}})
	got := fetch(bn, "fund:ETH", all) // 1,108 payments: two pages
	if len(got) != 369 || got[0].Date != "2025-12-20" || got[368].Date != "2026-12-23" || math.Abs(got[200].Value-10.95) > 1e-9 {
		t.Fatalf("binance fund: %d values, %v .. %v", len(got), got[0], got[len(got)-1])
	}

	// Bybit: newest first, walking back; open interest halved.
	by := NewBybit()
	by.g.lim, by.now = nil, now
	by.BaseURL = exchange(t, func(path string, q map[string]string) string {
		start, _ := strconv.ParseInt(q["startTime"], 10, 64)
		end, _ := strconv.ParseInt(q["endTime"], 10, 64)
		out, n := "", 0
		for at := ms("2026-12-24"); at >= max(start, ms("2026-12-01")) && n < 10; at -= dayMS {
			if at <= end {
				out += fmt.Sprintf(`,{"timestamp":"%d","openInterest":"%d","buyRatio":"0.7"}`, at, 2*(at-ms("2026-11-30"))/dayMS)
				n++
			}
		}
		if out != "" {
			out = out[1:]
		}
		return `{"retCode":0,"result":{"list":[` + out + `]}}`
	})
	got = fetch(by, "oi:BTC", all)
	if len(got) != 24 || got[0] != (Obs{"2026-11-30", 1}) || got[23] != (Obs{"2026-12-23", 24}) {
		t.Fatalf("bybit oi: %v", got)
	}
	same("bybit long", fetch(by, "long:BTC", dayT("2026-12-23")), []Obs{{"2026-12-23", 70}})

	// OKX: rows carry the day they close; the running day is dropped; the ratio becomes a share.
	ok := NewOKX()
	ok.g.lim, ok.now = nil, now
	ok.BaseURL = exchange(t, func(path string, q map[string]string) string {
		end := now().UnixMilli()
		if q["end"] != "" {
			end, _ = strconv.ParseInt(q["end"], 10, 64)
		}
		out, n := "", 0
		for at := ms("2026-12-24"); at >= ms("2026-12-10") && n < 5; at -= dayMS {
			if at < end {
				out += fmt.Sprintf(`,["%d","3","7","%d"]`, at, at/dayMS)
				n++
			}
		}
		if out != "" {
			out = out[1:]
		}
		return `{"code":"0","data":[` + out + `]}`
	})
	got = fetch(ok, "oi:BTC", all)
	if len(got) != 14 || got[0].Date != "2026-12-10" || got[13] != (Obs{"2026-12-23", float64(ms("2026-12-23") / dayMS)}) {
		t.Fatalf("okx oi: %v", got)
	}
	same("okx long", fetch(ok, "long:BTC", dayT("2026-12-22")), []Obs{{"2026-12-22", 75}, {"2026-12-23", 75}})

	// Deribit: both settlement kinds, other coins left out.
	de := NewDeribit()
	de.g.lim, de.now = nil, now
	de.BaseURL = exchange(t, func(path string, q map[string]string) string {
		if q["currency"] == "BTC" {
			return `{"result":[{"instrument_name":"BTC-1JAN27-50000-C","open_interest":10,"estimated_delivery_price":100},{"instrument_name":"BTC-1JAN27-50000-P","open_interest":4,"estimated_delivery_price":100}]}`
		}
		return `{"result":[{"instrument_name":"BTC_USDC-1JAN27-50000-P","open_interest":2,"estimated_delivery_price":100},{"instrument_name":"ETH_USDC-1JAN27-2000-P","open_interest":900,"estimated_delivery_price":5}]}`
	})
	same("deribit oi", fetch(de, "optoi:BTC", all), []Obs{{"2026-12-24", 1600}})
	same("deribit pcr", fetch(de, "optpcr:BTC", all), []Obs{{"2026-12-24", 0.6}})

	// An exchange error or a key we do not know is an error, never a value.
	by.BaseURL = exchange(t, func(string, map[string]string) string { return `{"retCode":10006,"retMsg":"Too many visits!"}` })
	ok.BaseURL = exchange(t, func(string, map[string]string) string { return `{"code":"50011","msg":"Too Many Requests","data":[]}` })
	for _, c := range []struct {
		f   Fetcher
		key string
	}{{by, "oi:BTC"}, {ok, "oi:BTC"}, {ok, "fund:BTC"}, {de, "optoi:ETH"}, {bn, "oi:SOL"}, {by, "optoi:BTC"}, {ok, "x"}} {
		if out, err := c.f.Fetch(ctx, Def{ProviderKey: c.key}, all); err == nil {
			t.Errorf("%T %s: no error, %v", c.f, c.key, out)
		}
	}
	if reflect.DeepEqual(NewRunner(nil, "").Providers[ProviderDeribit], nil) {
		t.Error("deribit is not registered")
	}
}
