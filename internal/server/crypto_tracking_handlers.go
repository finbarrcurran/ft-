// Crypto-46 tracking, step 1: Fin's own chart-read levels per coin, shown next to FT's live price.
//
// GET /api/crypto-tracking — the 46 index names plus the crypto holdings outside the 46 (the "extra" set), each with the
// levels, stop and verdict from crypto_tracking (every value with its own source and as-of date) and distances computed
// from the live price at read time. The levels are hand-read, not live. Nothing here raises an alert, writes a watchlist
// level or changes the index list. Demo mode returns nothing (these are personal chart reads).

package server

import (
	"net/http"
	"sort"
	"strings"

	"ft/internal/cryptoscreener"
	"ft/internal/store"
)

// trackingOnRow is a TrackingView plus distances from the live price: (price - level) / price, so a coin 3% above its
// support reads +0.03 and one below it reads negative. Resistance reads (level - price) / price (room above).
type trackingOnRow struct {
	*store.TrackingView
	ToSupport1    *float64 `json:"toSupport1,omitempty"`
	ToStop        *float64 `json:"toStop,omitempty"`
	ToResistance1 *float64 `json:"toResistance1,omitempty"`
}

func distBelow(price, level float64) *float64 {
	if price <= 0 {
		return nil
	}
	v := (price - level) / price
	return &v
}

func distAbove(price, level float64) *float64 {
	if price <= 0 {
		return nil
	}
	v := (level - price) / price
	return &v
}

// withTrackingDistances computes the three distances from a live price (0 or less = no live price, no distances).
func withTrackingDistances(v *store.TrackingView, price float64) *trackingOnRow {
	if v == nil {
		return nil
	}
	t := &trackingOnRow{TrackingView: v}
	if price > 0 {
		if v.Levels != nil && len(v.Levels.Support) > 0 {
			t.ToSupport1 = distBelow(price, v.Levels.Support[0])
		}
		if v.Levels != nil && len(v.Levels.Resistance) > 0 {
			t.ToResistance1 = distAbove(price, v.Levels.Resistance[0])
		}
		if v.Stop != nil && v.Stop.Price != nil {
			t.ToStop = distBelow(price, *v.Stop.Price)
		}
	}
	return t
}

// attachTracking sets the tracking block on screener rows: index members by symbol, extra holdings on their best-ranked row.
func attachTracking(out []cryptoScreenerRow, views map[string]*store.TrackingView, extras map[string]bool) {
	bestExtra := map[string]int{} // symbol -> index of the lowest-ranked-number row
	for i, r := range out {
		if extras[r.Symbol] && r.Rank > 0 {
			if j, ok := bestExtra[r.Symbol]; !ok || r.Rank < out[j].Rank {
				bestExtra[r.Symbol] = i
			}
		}
	}
	for i := range out {
		r := out[i]
		v := views[r.Symbol]
		if v == nil {
			continue
		}
		if r.Visser46 || (extras[r.Symbol] && bestExtra[r.Symbol] == i) {
			out[i].Tracking = withTrackingDistances(v, r.PriceUSD)
		}
	}
}

type trackingListRow struct {
	Symbol      string         `json:"symbol"`
	Name        string         `json:"name"`
	Set         string         `json:"set"`
	Vertical    string         `json:"vertical,omitempty"`
	AssetKind   string         `json:"assetKind"`
	PriceUSD    *float64       `json:"priceUsd,omitempty"`
	PriceSource string         `json:"priceSource,omitempty"` // screener | holdings | none
	Tracking    *trackingOnRow `json:"tracking,omitempty"`
}

func (s *Server) handleCryptoTracking(w http.ResponseWriter, r *http.Request) {
	if s.demoModeOn(r.Context()) {
		writeJSON(w, http.StatusOK, map[string]any{"rows": []trackingListRow{}, "count": 0, "hidden": "demo mode"})
		return
	}
	userID, _ := userIDFromContext(r.Context())
	members, err := s.store.ListCryptoIndexMembers(r.Context(), "visser46")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	reads, err := s.store.ListCryptoTracking(r.Context(), userID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	views := store.BuildTrackingViews(reads)
	holdings, _ := s.store.ListCryptoHoldings(r.Context(), userID)

	// Live prices: the screener snapshot (cached 10 min) by gecko id for index tokens, by best-ranked symbol for extras.
	byID := map[string]cryptoscreener.Row{}
	bySym := map[string]cryptoscreener.Row{}
	if s.cryptoScreener != nil {
		if rows, _, _, err := s.cryptoScreener.Markets(r.Context()); err == nil {
			for _, row := range rows {
				byID[row.ID] = row
				if cur, ok := bySym[row.Symbol]; !ok || (row.Rank > 0 && row.Rank < cur.Rank) {
					bySym[row.Symbol] = row
				}
			}
		}
	}
	out := []trackingListRow{}
	inIdx := map[string]bool{}
	for _, m := range members {
		sym := strings.ToUpper(m.Symbol)
		inIdx[sym] = true
		lr := trackingListRow{Symbol: sym, Name: m.Name, Set: "visser46", Vertical: m.Vertical, AssetKind: m.AssetKind, PriceSource: "none"}
		if m.CoinGeckoID != nil {
			if row, ok := byID[*m.CoinGeckoID]; ok && row.PriceUSD > 0 {
				p := row.PriceUSD
				lr.PriceUSD, lr.PriceSource = &p, "screener"
			}
		}
		out = append(out, lr)
	}
	for _, h := range holdings {
		sym := strings.ToUpper(strings.TrimSpace(h.Symbol))
		if inIdx[sym] {
			continue
		}
		lr := trackingListRow{Symbol: sym, Name: h.Name, Set: "extra", AssetKind: "token", PriceSource: "none"}
		if row, ok := bySym[sym]; ok && row.PriceUSD > 0 {
			p := row.PriceUSD
			lr.PriceUSD, lr.PriceSource = &p, "screener"
		} else if h.CurrentPriceUSD != nil && *h.CurrentPriceUSD > 0 {
			p := *h.CurrentPriceUSD
			lr.PriceUSD, lr.PriceSource = &p, "holdings"
		}
		out = append(out, lr)
	}
	for i := range out {
		price := 0.0
		if out[i].PriceUSD != nil {
			price = *out[i].PriceUSD
		}
		out[i].Tracking = withTrackingDistances(views[out[i].Symbol], price)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Set != out[j].Set {
			return out[i].Set == "visser46"
		}
		return out[i].Symbol < out[j].Symbol
	})
	withLevels := 0
	for _, r := range out {
		if r.Tracking != nil && r.Tracking.Levels != nil {
			withLevels++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"rows": out, "count": len(out), "withLevels": withLevels,
		"note": "Levels, stops and verdicts are Fin's own dated chart reads, not live and not a recommendation. Prices are FT's feed; distances are computed when read. No alert uses these rows.",
	})
}
