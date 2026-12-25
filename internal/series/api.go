package series

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"
)

// ShadowLabel is shown with every shadow value, in every view.
const ShadowLabel = "shadow: not in the composite"

// Item is one series as the read-only API shows it: definition, latest value, change, percentile and freshness.
type Item struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Family      string  `json:"family"`
	Group       string  `json:"group"` // crypto | macro | tradfi | other
	Provider    string  `json:"provider"`
	Derived     bool    `json:"derived"`
	Frequency   string  `json:"frequency"`
	Unit        string  `json:"unit"`
	Class       string  `json:"class"`
	Note        string  `json:"note,omitempty"`
	Attribution string  `json:"attribution,omitempty"`
	Shadow      bool    `json:"shadow"`
	Label       string  `json:"label"`
	Latest      *Point  `json:"latest,omitempty"`
	Change      *Change `json:"change,omitempty"`
	// Live is the risk dashboards' reading of today with the newest figures held. Latest is the last stored one, which
	// holds monthly figures back as the backtest does.
	Live *Point `json:"live,omitempty"`
	// Percentile is the share of observations dated on or before the latest one that are at or below it
	// (an expanding window: nothing after the latest date is used). Nil with fewer than MinPercentileObs observations.
	Percentile    *float64 `json:"percentile,omitempty"`
	PercentileObs int      `json:"percentileObs"`
	// Provisional is true for a series whose newest observation is still being revised (Shiller's current month).
	// Its percentile is taken at the last finalised observation (PercentileAsOf), not at the provisional one.
	Provisional    bool   `json:"provisional,omitempty"`
	PercentileAsOf string `json:"percentileAsOf,omitempty"`
	// NoValue says why Latest is withheld (Risk v2 and its groups only: an input is stale). Empty otherwise.
	NoValue   string `json:"noValue,omitempty"`
	Freshness Status `json:"freshness"`

	derive *DeriveSpec
}

// ProvisionalLatest reports whether a provider's newest observation is still being revised. Shiller's file holds the
// current month part-formed (the index is a few days' close, CPI and earnings are estimates) and replaces it as the
// month completes. Such an observation is stored and shown, but never counted in a percentile or z-score.
func ProvisionalLatest(provider string) bool { return provider == ProviderShiller }

// Point is a dated value.
type Point struct {
	Date  string  `json:"date"`
	Value float64 `json:"value"`
}

// Change is the move over the last four weeks: always absolute, in the series' own unit. A percent change is
// given only when it means something: the series has never been zero or negative and is not itself a rate.
type Change struct {
	Abs      float64  `json:"abs"`
	From     string   `json:"from"`  // date of the value compared against
	Basis    string   `json:"basis"` // "4w" (value on or before latest - 28 days) or "prev_obs" (monthly and quarterly series)
	Pct      *float64 `json:"pct,omitempty"`
	PctNote  string   `json:"pctNote,omitempty"`
	FromDate string   `json:"-"`
}

// MinPercentileObs is how many observations a series needs before a percentile is shown.
const MinPercentileObs = 30

func groupOf(family string) string {
	switch strings.ToUpper(family[:1]) {
	case "C":
		return "crypto"
	case "M":
		return "macro"
	case "T":
		return "tradfi"
	}
	return "other"
}

// rateUnits are units where a percent change of the value itself is meaningless (it is already a rate, a level
// that crosses zero, or a flag).
func rateUnit(u string) bool {
	switch strings.ToLower(strings.TrimSpace(u)) {
	case "%", "pct pts", "0/1", "0-1", "0-100", "ratio", "pct", "percentage points":
		return true
	}
	return false
}

// List returns the named series, or without names every enabled series of the 00:45 job, with its latest value, four-week change, expanding-window percentile and freshness.
func List(ctx context.Context, db *sql.DB, now time.Time, ids ...string) ([]Item, error) {
	where, args := "d.schedule = 'daily'", []any(nil)
	if len(ids) > 0 {
		where = "d.id IN (?" + strings.Repeat(",?", len(ids)-1) + ")"
		for _, id := range ids {
			args = append(args, id)
		}
	}
	sts, err := statuses(ctx, db, now, where, args...)
	if err != nil {
		return nil, err
	}
	state := map[string]Status{}
	for _, s := range sts {
		state[s.ID] = s
	}
	rows, err := db.QueryContext(ctx, `SELECT id, name, family, provider, frequency, unit, class, note, attribution,
	       derive_json FROM series_def d WHERE enabled = 1 AND `+where+` ORDER BY family, id`, args...)
	if err != nil {
		return nil, err
	}
	var items []Item
	for rows.Next() {
		var it Item
		var dj sql.NullString
		if err := rows.Scan(&it.ID, &it.Name, &it.Family, &it.Provider, &it.Frequency, &it.Unit, &it.Class, &it.Note, &it.Attribution, &dj); err != nil {
			rows.Close()
			return nil, err
		}
		if it.Derived = dj.Valid; it.Derived {
			it.derive = &DeriveSpec{}
			if err := json.Unmarshal([]byte(dj.String), it.derive); err != nil {
				rows.Close()
				return nil, fmt.Errorf("series %s: derive_json: %w", it.ID, err)
			}
		}
		it.Provisional = ProvisionalLatest(it.Provider)
		it.Group = groupOf(it.Family)
		it.Shadow, it.Label = true, ShadowLabel
		it.Freshness = state[it.ID]
		items = append(items, it)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	for i := range items {
		if err := fill(ctx, db, &items[i], now); err != nil {
			return nil, err
		}
	}
	live, err := cachedLivePoints(ctx, db, now)
	if err != nil {
		slog.Warn("series: live readings failed", "err", err) // the cards fall back to the stored reading
	}
	for i := range items {
		if p, ok := live[items[i].ID]; ok {
			items[i].Live = &p
		}
	}
	return items, nil
}

func fill(ctx context.Context, db *sql.DB, it *Item, now time.Time) error {
	var d string
	var v float64
	err := db.QueryRowContext(ctx, `SELECT obs_date, value FROM series_obs WHERE series_id = ? ORDER BY obs_date DESC LIMIT 1`, it.ID).Scan(&d, &v)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	if it.derive.blankNow(d, it.Freshness.StaleAfter, now) {
		it.NoValue = fmt.Sprintf("no value: an input is stale (newest complete date %s, limit %d days)", d, it.Freshness.StaleAfter)
		return nil
	}
	it.Latest = &Point{d, v}

	// Percentile: expanding window, observations up to and including the latest date. A provisional latest
	// observation is left out: the percentile is that of the last finalised one.
	pd, pv := d, v
	if it.Provisional {
		err := db.QueryRowContext(ctx, `SELECT obs_date, value FROM series_obs WHERE series_id = ? AND obs_date < ? ORDER BY obs_date DESC LIMIT 1`, it.ID, d).Scan(&pd, &pv)
		if err == sql.ErrNoRows {
			pd = ""
		} else if err != nil {
			return err
		}
		it.PercentileAsOf = pd
	}
	if pd != "" {
		var n, le int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(value <= ?), 0) FROM series_obs WHERE series_id = ? AND obs_date <= ?`, pv, it.ID, pd).Scan(&n, &le); err != nil {
			return err
		}
		it.PercentileObs = n
		if n >= MinPercentileObs {
			p := float64(le) / float64(n)
			it.Percentile = &p
		}
	}

	// Change over four weeks, or over the previous observation for monthly and quarterly series.
	var bd string
	var bv float64
	basis := "4w"
	switch it.Frequency {
	case "monthly", "quarterly":
		basis = "prev_obs"
		err = db.QueryRowContext(ctx, `SELECT obs_date, value FROM series_obs WHERE series_id = ? AND obs_date < ? ORDER BY obs_date DESC LIMIT 1`, it.ID, d).Scan(&bd, &bv)
	default:
		t, perr := day(d)
		if perr != nil {
			return nil
		}
		cut := t.AddDate(0, 0, -28).Format("2006-01-02")
		err = db.QueryRowContext(ctx, `SELECT obs_date, value FROM series_obs WHERE series_id = ? AND obs_date <= ? ORDER BY obs_date DESC LIMIT 1`, it.ID, cut).Scan(&bd, &bv)
		if err == nil {
			// the comparison point must really be about four weeks back, not the first observation of a short series
			bt, _ := day(bd)
			if t.Sub(bt) > 28*24*time.Hour+10*24*time.Hour {
				return nil
			}
		}
	}
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	ch := &Change{Abs: v - bv, From: bd, Basis: basis}
	var minV float64
	if err := db.QueryRowContext(ctx, `SELECT MIN(value) FROM series_obs WHERE series_id = ?`, it.ID).Scan(&minV); err != nil {
		return err
	}
	switch {
	case rateUnit(it.Unit):
		ch.PctNote = "no percent change: the series is a rate or ratio"
	case minV <= 0 || bv <= 0 || math.Abs(bv) < 1e-9:
		ch.PctNote = "no percent change: the series is zero or negative at times"
	default:
		p := (v - bv) / bv * 100
		ch.Pct = &p
	}
	it.Change = ch
	return nil
}

// History is one series' observations, oldest first, in columns for charting.
type History struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Unit      string `json:"unit"`
	Frequency string `json:"frequency"`
	Note      string `json:"note,omitempty"`
	Shadow    bool   `json:"shadow"`
	Label     string `json:"label"`
	From      string `json:"from"`
	To        string `json:"to"`
	N         int    `json:"n"`
	// ProvisionalLast is true when the last point is still being revised (Shiller's current month); charts mark it and
	// leave it out of any percentile or z-score they draw.
	ProvisionalLast bool      `json:"provisionalLast,omitempty"`
	Truncated       bool      `json:"truncated"` // true when the oldest points were cut to stay under MaxHistoryPoints
	Dates           []string  `json:"dates"`
	Values          []float64 `json:"values"`
}

// MaxHistoryPoints caps one history response (the longest daily series is about 26,000 points).
const MaxHistoryPoints = 30000

// HistoryOf returns the observations of one series between from and to (either may be empty), newest kept first when it must cut.
func HistoryOf(ctx context.Context, db *sql.DB, id, from, to string) (*History, error) {
	h := &History{ID: id, Shadow: true, Label: ShadowLabel}
	var enabled int
	var provider string
	err := db.QueryRowContext(ctx, `SELECT name, unit, frequency, note, enabled, provider FROM series_def WHERE id = ?`, id).Scan(&h.Name, &h.Unit, &h.Frequency, &h.Note, &enabled, &provider)
	if err != nil {
		return nil, err
	}
	if enabled != 1 {
		return nil, sql.ErrNoRows
	}
	q := `SELECT obs_date, value FROM series_obs WHERE series_id = ?`
	args := []any{id}
	if from != "" {
		q += ` AND obs_date >= ?`
		args = append(args, from)
	}
	if to != "" {
		q += ` AND obs_date <= ?`
		args = append(args, to)
	}
	q += ` ORDER BY obs_date DESC LIMIT ?`
	args = append(args, MaxHistoryPoints+1)
	rows, err := db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var d string
		var v float64
		if err := rows.Scan(&d, &v); err != nil {
			return nil, err
		}
		h.Dates = append(h.Dates, d)
		h.Values = append(h.Values, v)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(h.Dates) > MaxHistoryPoints {
		h.Truncated = true
		h.Dates, h.Values = h.Dates[:MaxHistoryPoints], h.Values[:MaxHistoryPoints]
	}
	for i, j := 0, len(h.Dates)-1; i < j; i, j = i+1, j-1 { // oldest first
		h.Dates[i], h.Dates[j] = h.Dates[j], h.Dates[i]
		h.Values[i], h.Values[j] = h.Values[j], h.Values[i]
	}
	h.N = len(h.Dates)
	if h.N > 0 {
		h.From, h.To = h.Dates[0], h.Dates[h.N-1]
		if ProvisionalLatest(provider) {
			var newest string
			if err := db.QueryRowContext(ctx, `SELECT MAX(obs_date) FROM series_obs WHERE series_id = ?`, id).Scan(&newest); err == nil && newest == h.To {
				h.ProvisionalLast = true
			}
		}
	}
	if h.Dates == nil {
		h.Dates, h.Values = []string{}, []float64{}
	}
	return h, nil
}
