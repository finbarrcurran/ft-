package series

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestHyperliquid(t *testing.T) {
	ctx := context.Background()
	h := NewHyperliquid()
	h.g.lim, h.now = nil, func() time.Time { return dayT("2026-12-24").Add(2 * time.Hour) }
	coins := `{"universe":[{"name":"SOL"},{"name":"BTC"}]}`
	asked := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var q struct {
			Type, Coin string
			StartTime  int64
		}
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" || json.NewDecoder(r.Body).Decode(&q) != nil {
			t.Errorf("bad request: %s", r.Method)
		}
		if q.Type == "metaAndAssetCtxs" {
			fmt.Fprintf(w, `[%s,[{"openInterest":"1","markPx":"1","dayNtlVlm":"1"},{"openInterest":"20","markPx":"50000","dayNtlVlm":"123.5"}]]`, coins)
			return
		}
		asked++
		out, n := "", 0
		for at := ms("2026-12-20"); at <= ms("2026-12-24")+2*3600000 && n < 50; at += 3600000 { // 50 a page
			if at >= q.StartTime {
				out += fmt.Sprintf(`,{"coin":"BTC","fundingRate":"0.0000125","time":%d}`, at+40)
				n++
			}
		}
		if out != "" {
			out = out[1:]
		}
		fmt.Fprint(w, "["+out+"]")
	}))
	defer s.Close()
	h.BaseURL = s.URL
	for key, want := range map[string][]Obs{
		"oi:BTC":   {{"2026-12-24", 1e6}},
		"vol:BTC":  {{"2026-12-24", 123.5}},
		"fund:BTC": {{"2026-12-20", 10.95}, {"2026-12-21", 10.95}, {"2026-12-22", 10.95}, {"2026-12-23", 10.95}},
	} {
		got, err := h.Fetch(ctx, Def{ProviderKey: key}, time.Time{})
		if err != nil {
			t.Fatalf("%s: %v", key, err)
		}
		closeTo(t, key, got, want)
	}
	if asked != 2 {
		t.Errorf("%d funding pages, want 2", asked)
	}
	if _, err := h.Fetch(ctx, Def{ProviderKey: "oi:ETH"}, time.Time{}); err == nil {
		t.Error("a coin that is not listed gave a value")
	}
	coins = `{"universe":[{"name":"BTC"}]}` // lists of different length: never read the wrong coin
	if _, err := h.Fetch(ctx, Def{ProviderKey: "oi:BTC"}, time.Time{}); err == nil {
		t.Error("a mismatched answer was accepted")
	}
}
