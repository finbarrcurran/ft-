package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"ft/internal/cryptoscreener"
	"ft/internal/store"
)

func TestTrackingDistancesFromLivePrice(t *testing.T) {
	v := store.BuildTrackingViews([]store.CryptoTracking{{Symbol: "BTC", SetKey: "visser46", AsOf: "2026-11-01", Source: "s",
		Support1: fptr(90), Resistance1: fptr(120), StopPrice: fptr(80), StopText: "Daily close below 80"}})["BTC"]
	d := withTrackingDistances(v, 100)
	if *d.ToSupport1 != 0.1 || *d.ToResistance1 != 0.2 || *d.ToStop != 0.2 {
		t.Fatalf("distances = %v %v %v", *d.ToSupport1, *d.ToResistance1, *d.ToStop)
	}
	d = withTrackingDistances(v, 85) // below support: negative, above the stop
	if *d.ToSupport1 >= 0 || *d.ToStop <= 0 {
		t.Fatalf("below support = %v, stop = %v", *d.ToSupport1, *d.ToStop)
	}
	if d := withTrackingDistances(v, 0); d.ToSupport1 != nil || d.ToStop != nil {
		t.Fatal("no live price must give no distances")
	}
}

func fptr(f float64) *float64 { return &f }

func TestAttachTrackingIndexAndExtraOnly(t *testing.T) {
	views := store.BuildTrackingViews([]store.CryptoTracking{
		{Symbol: "SUI", SetKey: "visser46", AsOf: "2026-11-01", Source: "s", Support1: fptr(0.83)},
		{Symbol: "OP", SetKey: "extra", AsOf: "2026-11-01", Source: "s", Support1: fptr(0.07)},
	})
	rows := []cryptoScreenerRow{
		{Row: cryptoscreener.Row{Symbol: "SUI", Rank: 20, PriceUSD: 1, Visser46: true}},
		{Row: cryptoscreener.Row{Symbol: "OP", Rank: 120, PriceUSD: 0.1}},
		{Row: cryptoscreener.Row{Symbol: "OP", Rank: 900, PriceUSD: 5}}, // a different coin with the same symbol: no tracking
		{Row: cryptoscreener.Row{Symbol: "DOGE", Rank: 8, PriceUSD: 0.2}},
	}
	attachTracking(rows, views, map[string]bool{"OP": true})
	if rows[0].Tracking == nil || rows[1].Tracking == nil {
		t.Fatal("SUI (index) and the best-ranked OP (extra) should carry tracking")
	}
	if rows[2].Tracking != nil || rows[3].Tracking != nil {
		t.Fatal("same-symbol outlier and untracked coin must not")
	}
	if got := *rows[1].Tracking.ToSupport1; got < 0.29 || got > 0.31 {
		t.Errorf("OP distance to support = %v", got)
	}
}

func TestCryptoTrackingEndpointListsFiftyThreeShapeAndHidesInDemo(t *testing.T) {
	s, st := snapServer(t)
	s.cryptoScreener = nil // no network in a test: prices fall back to the holdings row
	ctx := context.Background()
	mustExec(t, st, `INSERT INTO crypto_holdings (user_id,name,symbol,classification,quantity_held,quantity_staked,updated_at,current_price_usd) VALUES (1,'Optimism','OP','alt',1,0,0,0.07)`)
	if _, err := st.UpsertCryptoTracking(ctx, store.CryptoTracking{UserID: 1, SetKey: "visser46", Symbol: "SUI", Source: "Fin register 2026-11-01", AsOf: "2026-11-01", Support1: fptr(0.83), Verdict: "Wait"}); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/crypto-tracking", nil)
	rec := httptest.NewRecorder()
	s.handleCryptoTracking(rec, req.WithContext(context.WithValue(ctx, ctxUserID, int64(1))))
	if rec.Code != 200 {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Count      int               `json:"count"`
		WithLevels int               `json:"withLevels"`
		Rows       []trackingListRow `json:"rows"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Count != 47 || body.WithLevels != 1 { // 46 index names + the one extra holding (OP); one has levels
		t.Fatalf("count %d withLevels %d", body.Count, body.WithLevels)
	}
	var op *trackingListRow
	for i := range body.Rows {
		if body.Rows[i].Symbol == "OP" {
			op = &body.Rows[i]
		}
	}
	if op == nil || op.Set != "extra" || op.PriceSource != "holdings" || op.Tracking != nil {
		t.Fatalf("extra row = %+v", op)
	}
}
