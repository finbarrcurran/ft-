package series

import (
	"context"
	"database/sql"
	"fmt"
	"sync"
	"time"
)

// The live reading of the risk dashboards. Stored history samples each input as it was known on past dates, which holds a
// month's figure back until a month after it ended. That is right for a backtest and wrong for today: a figure FT already
// holds has been published. livePoints runs the same stored definitions once more in memory with the newest figures.
// Nothing is written: history, nightly snapshots and tests keep the delayed rule.

// asOfLive is asOf plus one reading on date at (today, or the last date of an asof_on grid) that uses the newest
// observation held. When that is the observation the last grid date already used, the reading takes that date's place, so
// it is not counted twice in a percentile or z-score. Waits for a period to finish ("day", "month_end") still apply.
func asOfLive(a []Obs, grid []string, at string, spec DeriveSpec) ([]Obs, error) {
	hist, err := asOf(a, grid, spec.Delay, spec.MaxAge)
	if err != nil {
		return nil, err
	}
	n := len(a)
	for ; n > 0; n-- {
		k := a[n-1].Date
		if spec.Delay == "day" || spec.Delay == "month_end" {
			if k, err = knownOn(k, spec.Delay); err != nil {
				return nil, err
			}
		}
		if k <= at {
			break
		}
	}
	if n == 0 {
		return hist, nil
	}
	newest := a[n-1]
	t, err := day(at)
	if err != nil {
		return nil, err
	}
	nt, err := day(newest.Date)
	if err != nil {
		return nil, err
	}
	if int(t.Sub(nt).Hours()/24) > spec.MaxAge {
		return hist, nil // too old: no live reading
	}
	if len(hist) > 0 {
		last := hist[len(hist)-1].Date
		k, err := knownOn(newest.Date, spec.Delay)
		if err != nil {
			return nil, err
		}
		if last == at || k <= last {
			hist = hist[:len(hist)-1]
		}
	}
	return append(hist, Obs{at, newest.Value}), nil
}

// livePoints gives the live reading of every enabled series built on an as-known-then input, by id.
func livePoints(ctx context.Context, db *sql.DB, now time.Time) (map[string]Point, error) {
	r := &Runner{DB: db}
	defs, err := r.LoadDefs(ctx)
	if err != nil {
		return nil, err
	}
	var derived []Def
	for _, d := range defs {
		if d.Provider == ProviderDerived && d.Enabled && d.Derive != nil {
			derived = append(derived, d)
		}
	}
	if derived, err = orderDerived(derived); err != nil {
		return nil, err
	}
	obs := map[string][]Obs{}   // inputs: stored history, or the live version once worked out
	date := map[string]string{} // the live date of each series worked out here
	out := map[string]Point{}
	today := now.UTC().Format("2006-01-02")
	for _, d := range derived {
		sampled := d.Derive.Op == "asof" || d.Derive.Op == "asof_on"
		at := today
		if !sampled {
			at = ""
			for _, id := range d.Derive.Inputs {
				if date[id] > at {
					at = date[id]
				}
			}
			if at == "" {
				continue // nothing upstream is sampled: the stored value is already the newest
			}
		}
		in := map[string][]Obs{}
		for _, id := range d.Derive.Inputs {
			if _, ok := obs[id]; !ok {
				if obs[id], err = r.loadObs(ctx, id); err != nil {
					return nil, err
				}
			}
			in[id] = obs[id]
		}
		if d.Derive.Op == "asof_on" {
			grid := in[d.Derive.Inputs[1]]
			if len(grid) == 0 {
				continue
			}
			at = grid[len(grid)-1].Date
		}
		spec := *d.Derive
		spec.Today, spec.Live = now.UTC(), true
		res, err := Derive(spec, in)
		if err != nil {
			return nil, fmt.Errorf("live %s: %w", d.ID, err)
		}
		obs[d.ID], date[d.ID] = res, at
		if n := len(res); n > 0 && res[n-1].Date == at && !spec.blankNow(at, d.StaleAfterDays, now) {
			out[d.ID] = Point{at, res[n-1].Value}
		}
	}
	return out, nil
}

// The live readings change only when a fetch has run or the day has turned, so they are kept until then.
var liveCache struct {
	sync.Mutex
	db     *sql.DB
	key    string
	points map[string]Point
}

func cachedLivePoints(ctx context.Context, db *sql.DB, now time.Time) (map[string]Point, error) {
	var last, n int64
	if err := db.QueryRowContext(ctx, `SELECT COALESCE(MAX(last_fetch_at),0), COALESCE(SUM(last_fetch_at),0) FROM series_state`).Scan(&last, &n); err != nil {
		return nil, err
	}
	key := fmt.Sprintf("%s/%d/%d", now.UTC().Format("2006-01-02"), last, n)
	liveCache.Lock()
	defer liveCache.Unlock()
	if liveCache.db == db && liveCache.key == key {
		return liveCache.points, nil
	}
	p, err := livePoints(ctx, db, now)
	if err != nil {
		return nil, err
	}
	liveCache.db, liveCache.key, liveCache.points = db, key, p
	return p, nil
}
