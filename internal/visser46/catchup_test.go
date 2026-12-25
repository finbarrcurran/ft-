package visser46

import (
	"context"
	"errors"
	"ft/internal/store"
	"net/http"
	"testing"
	"time"
)

func ago(n int) string { return time.Now().UTC().AddDate(0, 0, -n).Format("2006-01-02") }

// seedCloses stores days 20..1 back for every non-held token at 7, leaving out the days `skip` names for a symbol.
func seedCloses(t *testing.T, svc *Service, st *store.Store, skip map[string][]int) {
	t.Helper()
	ctx := context.Background()
	tokens, _, err := svc.members(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range tokens {
		if heldToken(m.Symbol) {
			continue
		}
		out := map[int]bool{}
		for _, n := range skip[m.Symbol] {
			out[n] = true
		}
		var pts []store.PricePoint
		for n := 20; n >= 1; n-- {
			if !out[n] {
				pts = append(pts, store.PricePoint{Date: ago(n), Close: 7})
			}
		}
		if err := st.InsertPriceHistoryIfAbsent(ctx, m.Symbol, "crypto", pts); err != nil {
			t.Fatal(err)
		}
	}
}

func closesOf(t *testing.T, st *store.Store, sym string) map[string]float64 {
	t.Helper()
	pts, err := st.ListPriceHistory(context.Background(), sym, "crypto")
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]float64{}
	for _, p := range pts {
		out[p.Date] = p.Close
	}
	return out
}

func TestCatchUpNoGapMakesNoCall(t *testing.T) {
	svc, f, st := setup(t)
	turnOn(t, st)
	seedCloses(t, svc, st, nil)
	// today is missing everywhere, and held coins have nothing stored: neither is a gap
	res, err := svc.CatchUp(context.Background())
	if err != nil || f.count() != 0 || len(res.Filled) != 0 {
		t.Fatalf("err=%v calls=%d res=%+v", err, f.count(), res)
	}
}

func TestCatchUpFillsOnlyTheGaps(t *testing.T) {
	svc, f, st := setup(t)
	turnOn(t, st)
	ctx := context.Background()
	seedCloses(t, svc, st, map[string][]int{"TAO": {1}, "ZEC": {2, 5}, "UNI": {CatchUpDays + 1}})
	// a held coin with a gap stays the 04:00 job's
	_ = st.InsertPriceHistoryIfAbsent(ctx, "BTC", "crypto", []store.PricePoint{{Date: ago(3), Close: 7}})
	// AAVE's history starts 3 days ago: the days before that are the backfill's
	if _, err := st.DB.Exec(`DELETE FROM price_history WHERE ticker='AAVE' AND date < ?`, ago(3)); err != nil {
		t.Fatal(err)
	}
	res, err := svc.CatchUp(ctx)
	if err != nil || res.StoppedBy != nil || len(res.Failed) != 0 || len(res.Unfilled) != 0 {
		t.Fatalf("err=%v res=%+v", err, res)
	}
	if f.count() != 2 || f.hits["market_chart"] != 2 || res.Calls != 2 || len(res.Filled) != 3 {
		t.Fatalf("calls=%d res=%+v, want 2 calls and 3 days", f.count(), res)
	}
	tao, zec := closesOf(t, st, "TAO"), closesOf(t, st, "ZEC")
	// the fake's close n days back is 100+n; every row already there keeps its 7
	if tao[ago(1)] != 101 || tao[ago(2)] != 7 || zec[ago(2)] != 102 || zec[ago(5)] != 105 || zec[ago(3)] != 7 {
		t.Fatalf("TAO=%v ZEC=%v", tao, zec)
	}
	if _, ok := tao[ago(0)]; ok {
		t.Fatal("today was filled from an intraday price")
	}
	if n := len(closesOf(t, st, "BTC")); n != 1 {
		t.Fatalf("held coin has %d rows, want 1", n)
	}
	if n := len(closesOf(t, st, "AAVE")); n != 3 {
		t.Fatalf("AAVE has %d rows, want 3", n)
	}
	if n, _ := st.CoinGeckoFeatureCallsOn(ctx, ago(0), FeatureCatchUp); n != 2 {
		t.Fatalf("calls under the catch-up tag = %d, want 2", n)
	}
	// nothing left: the next run is free
	if _, err := svc.CatchUp(ctx); err != nil || f.count() != 2 {
		t.Fatalf("second run: err=%v calls=%d", err, f.count())
	}
}

func TestCatchUpGateFailureAndMissingDay(t *testing.T) {
	svc, f, st := setup(t)
	ctx := context.Background()
	seedCloses(t, svc, st, map[string][]int{"TAO": {1}, "ZEC": {1}})
	if res, err := svc.CatchUp(ctx); err != nil || !errors.Is(res.StoppedBy, ErrKillSwitchOff) || f.count() != 0 {
		t.Fatalf("switch off: err=%v calls=%d res=%+v", err, f.count(), res)
	}
	turnOn(t, st)
	_ = st.SetPreference(ctx, store.PrefPartBSoftStop, "100")
	if _, err := st.DB.Exec(`INSERT INTO provider_daily (provider, day, calls, ok) VALUES ('coingecko_key', ?, 150, 150)`, ago(0)); err != nil {
		t.Fatal(err)
	}
	if res, err := svc.CatchUp(ctx); err != nil || !errors.Is(res.StoppedBy, ErrSoftStop) || f.count() != 0 {
		t.Fatalf("soft stop: err=%v calls=%d res=%+v", err, f.count(), res)
	}
	_ = st.SetPreference(ctx, store.PrefPartBSoftStop, "7000")
	// first token fails, the second answers without the day: neither writes, and the run goes on
	f.hook = func(n int, w http.ResponseWriter, r *http.Request) bool {
		if n == 1 {
			http.Error(w, "boom", 500)
		} else {
			w.Write([]byte(`{"prices":[]}`))
		}
		return true
	}
	res, err := svc.CatchUp(ctx)
	if err != nil || res.Calls != 2 || len(res.Failed) != 1 || len(res.Unfilled) != 1 || len(res.Filled) != 0 {
		t.Fatalf("err=%v res=%+v", err, res)
	}
}
