package visser46

import (
	"context"
	"fmt"
	"ft/internal/store"
	"time"
)

// CatchUpDays is how many completed UTC days the catch-up looks back over. It also bounds the cost of a day
// CoinGecko never returns: that coin is asked for at most once a day until the day leaves the window.
const CatchUpDays = 14

// CatchUpResult is one catch-up run.
type CatchUpResult struct {
	Calls     int      // tokens asked for (one market_chart call each; a retried 429 is counted by the call counters)
	Filled    []string // "SYMBOL date"
	Unfilled  []string // "SYMBOL date": CoinGecko returned no close for the day; left empty
	Failed    []string // "SYMBOL: error"
	StoppedBy error    // the gate refused partway (kill switch / soft stop / no key)
}

// CatchUp fills days the daily close missed (FT down at 00:35 UTC, a stale snapshot, the switch off, or the day a
// backfill ran on) in the last CatchUpDays completed UTC days: one keyed market_chart call per token with a gap,
// none when there is no gap. It is gated like every other call, inserts only, and fills nothing that CoinGecko
// does not return. Today is never filled (its last point is an intraday price), so a day missed by the close is
// filled by the next night's run. A token's days before its first stored close belong to the backfill. Held coins
// are left to the 04:00 job (FT-165); stocks heal themselves, as DailyClose re-reads their last week.
func (s *Service) CatchUp(ctx context.Context) (*CatchUpResult, error) {
	res := &CatchUpResult{}
	tokens, _, err := s.members(ctx)
	if err != nil {
		return nil, err
	}
	now := s.now()
	for _, m := range tokens {
		if heldToken(m.Symbol) {
			continue
		}
		stored, err := s.Store.ListPriceHistory(ctx, m.Symbol, "crypto") // oldest first
		if err != nil {
			return res, err
		}
		if len(stored) == 0 {
			continue
		}
		have := make(map[string]bool, len(stored))
		for _, p := range stored {
			have[p.Date] = true
		}
		var missing []string
		oldest := 0 // days back of the oldest gap
		for back := CatchUpDays; back >= 1; back-- {
			d := now.AddDate(0, 0, -back).Format("2006-01-02")
			if d > stored[0].Date && !have[d] {
				missing = append(missing, d)
				oldest = max(oldest, back)
			}
		}
		if len(missing) == 0 {
			continue
		}
		if res.Calls > 0 {
			select {
			case <-ctx.Done():
				return res, ctx.Err()
			case <-time.After(s.gap()):
			}
		}
		closes, err := s.C.marketChart(ctx, FeatureCatchUp, *m.CoinGeckoID, oldest+1)
		if isGateErr(err) {
			res.StoppedBy = err
			return res, nil
		}
		res.Calls++
		if err != nil {
			res.Failed = append(res.Failed, fmt.Sprintf("%s: %v", m.Symbol, err))
			continue
		}
		got := make(map[string]float64, len(closes))
		for _, c := range closes {
			got[c.Date] = c.Close
		}
		var pts []store.PricePoint
		for _, d := range missing {
			if got[d] > 0 {
				pts = append(pts, store.PricePoint{Date: d, Close: got[d]})
			} else {
				res.Unfilled = append(res.Unfilled, m.Symbol+" "+d)
			}
		}
		if err := s.Store.InsertPriceHistoryIfAbsent(ctx, m.Symbol, "crypto", pts); err != nil {
			res.Failed = append(res.Failed, fmt.Sprintf("%s: write: %v", m.Symbol, err))
			continue
		}
		for _, p := range pts {
			res.Filled = append(res.Filled, m.Symbol+" "+p.Date)
		}
	}
	return res, nil
}
