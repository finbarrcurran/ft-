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
	"strings"
	"testing"
	"time"

	"ft/internal/cryptoindicators"
)

// madeUp builds the same coins as web_test/expected/basket.py: c5 joins on day 60, the large c3 stops on day 100.
func madeUp(days int) map[string]map[string]coinDay {
	data := map[string]map[string]coinDay{}
	for c := 0; c < 45; c++ {
		name := fmt.Sprintf("c%d", c)
		if c < 2 {
			name = []string{"btc", "eth"}[c]
		}
		data[name] = map[string]coinDay{}
		for t := 0; t < days; t++ {
			if (c == 5 && t < 60) || (c == 3 && t >= 100) {
				continue
			}
			p := float64(10+c) * math.Exp(0.001*float64((c*7)%11-5)*float64(t)+0.05*math.Sin(float64(c)+float64(t)/9))
			data[name][dayN(t)] = coinDay{cap: p * 1e6 * 200 / float64(c+1), price: p}
		}
	}
	return data
}

func dayN(t int) string {
	return time.Date(2026, 1, 1+t, 0, 0, 0, 0, time.UTC).Format("2006-01-02")
}

func TestBasketMatchesAnIndependentSum(t *testing.T) {
	b, err := os.ReadFile("testdata/basket.json")
	if err != nil {
		t.Fatal(err)
	}
	var want map[string]struct {
		Total, Btc, Eth, Alt float64
		Coins                int
	}
	if err := json.Unmarshal(b, &want); err != nil || len(want) != 3 {
		t.Fatal(err, len(want))
	}
	got := map[string]basketDay{}
	for _, d := range basketDays(madeUp(130), nil) {
		got[d.date] = d
	}
	for d, w := range want {
		g, ok := got[d]
		if !ok || g.alt == nil {
			t.Fatalf("%s missing: %+v", d, g)
		}
		for _, p := range [][2]float64{{g.total, w.Total}, {g.btcPct, w.Btc}, {g.ethPct, w.Eth}, {*g.alt, w.Alt}, {float64(g.coins), float64(w.Coins)}} {
			if math.Abs(p[0]-p[1]) > 1e-9*math.Abs(p[1]) {
				t.Errorf("%s: %v, want %v", d, p[0], p[1])
			}
		}
	}
}

func TestBasketHoldsBackWhileALargeCoinIsMissing(t *testing.T) {
	got := map[string]basketDay{}
	for _, d := range basketDays(madeUp(130), nil) {
		got[d.date] = d
	}
	for n := 95; n < 115; n++ { // last seen on day 99: held back up to 7 days later, then the basket goes on
		if _, ok := got[dayN(n)]; ok != (n < 100 || n > 106) {
			t.Errorf("day %d present=%v", n, ok)
		}
	}
	if _, ok := basketFirstAlt(got); !ok {
		t.Error("no altcoin index at all")
	}
	for n := 0; n < 90; n++ {
		if got[dayN(n)].alt != nil {
			t.Fatalf("day %d has an index without 90 days behind it", n)
		}
	}
	// A coin that was exchanged for another stops on its last day without holding anything back.
	for _, d := range basketDays(madeUp(130), map[string]string{"c3": dayN(99)}) {
		if d.date == dayN(100) {
			return
		}
	}
	t.Error("day 100 was held back for a coin that had ended")
}

func basketFirstAlt(m map[string]basketDay) (string, bool) {
	for d, v := range m {
		if v.alt != nil {
			return d, true
		}
	}
	return "", false
}

func TestBasketPrefix(t *testing.T) {
	full := basketDays(madeUp(130), nil)
	for _, n := range []int{50, 99, 104, 120} {
		if part := basketDays(madeUp(n), nil); !reflect.DeepEqual(part, full[:len(part)]) {
			t.Fatalf("the first %d days changed when later data arrived", n)
		}
	}
}

func TestBasketList(t *testing.T) {
	b, err := loadBasket()
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, c := range b.Coins {
		if seen[c] || strings.Contains(c, "_") || strings.Contains(c, "usd") || c == "dai" || c == "wbtc" || c == "weth" {
			t.Errorf("%s should not be in the list", c)
		}
		seen[c] = true
	}
	if !seen["btc"] || !seen["eth"] {
		t.Error("BTC and ETH must be in the list")
	}
}

// The two jobs do not overlap: 00:45 leaves the basket alone; 01:20 runs only the basket and what is derived from it.
func TestBasketRunsInItsOwnSlot(t *testing.T) {
	calls := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var rows []map[string]string
		for c, h := range madeUp(130) {
			for d, v := range h {
				rows = append(rows, map[string]string{"asset": c, "time": d + "T00:00:00Z", "CapMrktCurUSD": fmt.Sprint(v.cap), "PriceUSD": fmt.Sprint(v.price)})
			}
		}
		json.NewEncoder(w).Encode(map[string]any{"data": rows})
	}))
	defer s.Close()
	db := testDB(t)
	r := testRunner(t, db, "", "", s.URL, "")
	r.Providers[ProviderBasket] = NewBasket(newCoinMetrics(s.URL, nil))
	all, err := ParseSeed(cryptoindicators.SeriesSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	var defs []Def
	for _, d := range all {
		if d.Provider == ProviderBasket || d.ID == "d_bk_log_trend_gap" {
			defs = append(defs, d)
		}
	}
	if len(defs) != 6 {
		t.Fatalf("%d basket definitions, want 6", len(defs))
	}
	ctx := context.Background()
	if err := r.SyncDefs(ctx, defs); err != nil {
		t.Fatal(err)
	}
	if err := r.RunBasket(ctx); err != nil || calls != 0 {
		t.Fatalf("ran with the switch off: %d calls, %v", calls, err)
	}
	db.Exec(`INSERT INTO user_preferences (key, value, updated_at) VALUES (?, 'on', 1) ON CONFLICT(key) DO UPDATE SET value='on'`, PrefKey)
	if !r.Enabled(ctx) {
		t.Fatal("switch not on")
	}
	if _, err := r.Refresh(ctx, Options{}); err != nil || calls != 0 {
		t.Fatalf("the 00:45 refresh fetched the basket: %d calls, %v", calls, err)
	}
	if err := r.RunBasket(ctx); err != nil || calls != 1 {
		t.Fatalf("%d downloads for five series, %v", calls, err)
	}
	var n int
	db.QueryRow(`SELECT COUNT(*) FROM series_obs WHERE series_id = 'bk_total_usd'`).Scan(&n)
	if n != 123 { // 130 days less the 7 held back
		t.Errorf("stored %d totals", n)
	}
}
