// Package series is the shared data layer of the ITC indicator expansion (Phase 0): a registry of series
// (series_def), one narrow observation table (series_obs), providers that fetch history (FRED, Coin Metrics
// Community, Yahoo), a JSON-defined derived-series engine, per-series freshness (series_state) and a daily
// SHADOW snapshot (shadow_snapshots).
//
// Isolation is the point of the design: nothing here writes crypto_indicators, crypto_indicator_snapshots or
// crypto_composite_snapshots, and nothing in the composite or the scoring code reads these tables. A source-level
// test (isolation_test.go) holds that line.
package series

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// Provider names as stored in series_def.provider.
const (
	ProviderFRED        = "fred"
	ProviderCoinMetrics = "coinmetrics"
	ProviderYahoo       = "yahoo"
	ProviderShiller     = "shiller"
	ProviderDerived     = "derived"
)

// PrefKey is the kill switch in user_preferences ("on" | "off").
const PrefKey = "series_shadow_enabled"

// Def is one series definition. For a fetched series ProviderKey names the thing to ask the provider for;
// for a derived series Derive says how to compute it from other series.
type Def struct {
	ID             string      `json:"id"`
	Name           string      `json:"name"`
	Family         string      `json:"family"` // scope-doc id: C12, M03, T05, ...
	Provider       string      `json:"provider"`
	ProviderKey    string      `json:"provider_key,omitempty"`
	Frequency      string      `json:"frequency"`
	Unit           string      `json:"unit,omitempty"`
	Class          string      `json:"class,omitempty"` // "A" (default) or "A?"
	Enabled        bool        `json:"enabled"`
	Derive         *DeriveSpec `json:"derive,omitempty"`
	StaleAfterDays int         `json:"stale_after_days,omitempty"`
	Attribution    string      `json:"attribution,omitempty"`
	Note           string      `json:"note,omitempty"`

	Schedule string `json:"schedule,omitempty"` // which job fetches it: "daily" (00:45 UTC, the default), "national" (01:30), "states" and "weekly" (Saturdays, after national) or "crypto" (02:00)
	Snapshot *bool  `json:"snapshot,omitempty"` // a daily shadow snapshot row; default: only for "daily" series
}

// The jobs a series can belong to.
const (
	ScheduleDaily    = "daily"
	ScheduleNational = "national"
	ScheduleStates   = "states"
	ScheduleWeekly   = "weekly" // Saturdays, after the states (ITC Wave 5)
	ScheduleCrypto   = "crypto" // 02:00 UTC: derivatives and the extra on-chain series (ITC Wave 4)
)

// snapshotOn is the snapshot setting with its default applied.
func (d *Def) snapshotOn() bool {
	if d.Snapshot != nil {
		return *d.Snapshot
	}
	return d.Schedule == "" || d.Schedule == ScheduleDaily
}

// DeriveSpec is a JSON transform. Op is one of ratio, difference, product, yoy, change, rolling_mean,
// expanding_percentile, expanding_std, expanding_zscore, linear_combination, running_sum, drawdown, log_trend_gap, mean, median, asof, asof_on, count. Every op uses only observations dated on or before the output date.
type DeriveSpec struct {
	Op     string    `json:"op"`
	Inputs []string  `json:"inputs"`
	N      int       `json:"n,omitempty"`       // change: calendar days; rolling_mean: observations
	Mode   string    `json:"mode,omitempty"`    // yoy, change: "pct" (default) or "abs"; log_trend_gap: "linear" = against days, not log days
	MinObs int       `json:"min_obs,omitempty"` // expanding_percentile and log_trend_gap: observations needed first (default 30)
	Const  *float64  `json:"const,omitempty"`   // product: multiply by a constant instead of a second input; mean: scale (default 1)
	Origin string    `json:"origin,omitempty"`  // log_trend_gap: day zero of the log-days axis (YYYY-MM-DD)
	Coeffs []float64 `json:"coeffs,omitempty"`  // linear_combination: one coefficient per input (the scale constants)

	Invert bool    `json:"invert,omitempty"`     // expanding_percentile: 1 - percentile, for an input where low means risk; expanding_zscore: sign flipped
	Clip   float64 `json:"clip,omitempty"`       // expanding_zscore: limit to -Clip..+Clip
	MinIn  int     `json:"min_inputs,omitempty"` // mean, median: no value while fewer inputs than this have started

	// The risk dashboards (asof.go). asof: the input shaped by Form, sampled every Friday as it was known then (Delay), with
	// nothing once it is more than MaxAge days old. asof_on: the same, on the dates of a second input. count: how many inputs pass their rule.
	Form   string    `json:"form,omitempty"`
	Delay  string    `json:"delay,omitempty"`
	MaxAge int       `json:"max_age,omitempty"`
	Grid   string    `json:"grid,omitempty"` // asof: "month_end" samples each month's last day instead of every Friday
	Rules  []string  `json:"rules,omitempty"`
	Today  time.Time `json:"-"` // run date, set by the runner
	Live   bool      `json:"-"` // asof, asof_on: end with a reading of the newest figures (live.go); never set for stored values

	// BlankWhenStale: once the newest value is older than the series' stale limit, the API and the nightly snapshot give
	// no current value instead of the last one. Stored history is untouched. Risk v2, its two groups and the risk dashboards use it.
	BlankWhenStale bool `json:"blank_when_stale,omitempty"`
}

// blankNow reports whether a series' current value must be withheld at now because its newest observation is too old.
func (s *DeriveSpec) blankNow(lastObs string, staleAfterDays int, now time.Time) bool {
	return s != nil && s.BlankWhenStale && StateOf(lastObs, "", staleAfterDays, now) != "ok"
}

// Obs is one observation.
type Obs struct {
	Date  string // YYYY-MM-DD
	Value float64
}

// SeedFile is the JSON definitions file (internal/cryptoindicators/definitions/series_seed.json).
type SeedFile struct {
	Version int   `json:"version"`
	Series  []Def `json:"series"`
}

// ParseSeed reads and validates definitions files. Several files are read as one list. A "daily" derived series may read
// only daily series: the other jobs run later in the night.
func ParseSeed(files ...[]byte) ([]Def, error) {
	var f SeedFile
	for _, b := range files {
		var one SeedFile
		if err := json.Unmarshal(b, &one); err != nil {
			return nil, fmt.Errorf("series seed: %w", err)
		}
		f.Series = append(f.Series, one.Series...)
	}
	seen := map[string]bool{}
	later := map[string]bool{}
	for i := range f.Series {
		d := &f.Series[i]
		if err := d.Validate(); err != nil {
			return nil, err
		}
		if seen[d.ID] {
			return nil, fmt.Errorf("series seed: duplicate id %q", d.ID)
		}
		seen[d.ID] = true
		later[d.ID] = d.Schedule != ScheduleDaily
	}
	for _, d := range f.Series {
		if d.Derive == nil || d.Schedule != ScheduleDaily {
			continue
		}
		for _, in := range d.Derive.Inputs {
			if later[in] {
				return nil, fmt.Errorf("series %s: a daily series cannot read %s, which a later job fetches", d.ID, in)
			}
		}
	}
	return f.Series, nil
}

// Validate checks one definition (the same checks the database enforces, with clearer messages).
func (d *Def) Validate() error {
	if d.ID == "" || strings.ContainsAny(d.ID, " \t,;'\"") {
		return fmt.Errorf("series %q: bad id", d.ID)
	}
	if d.Name == "" {
		return fmt.Errorf("series %s: name required", d.ID)
	}
	if d.Family == "" || !strings.ContainsAny(d.Family[:1], "CMTX") {
		return fmt.Errorf("series %s: family must start with C, M, T or X", d.ID)
	}
	switch d.Frequency {
	case "daily", "weekly", "monthly", "quarterly":
	default:
		return fmt.Errorf("series %s: bad frequency %q", d.ID, d.Frequency)
	}
	switch d.Schedule {
	case "":
		d.Schedule = ScheduleDaily
	case ScheduleDaily, ScheduleNational, ScheduleStates, ScheduleWeekly, ScheduleCrypto:
	default:
		return fmt.Errorf("series %s: unknown schedule %q", d.ID, d.Schedule)
	}
	if d.Class == "" {
		d.Class = "A"
	}
	if d.Class != "A" && d.Class != "A?" {
		return fmt.Errorf("series %s: class must be A or A?", d.ID)
	}
	if d.StaleAfterDays <= 0 {
		d.StaleAfterDays = DefaultStaleDays(d.Frequency)
	}
	switch d.Provider {
	case ProviderFRED, ProviderCoinMetrics, ProviderYahoo, ProviderShiller, ProviderAlternativeMe, ProviderDefiLlama, ProviderBasket,
		ProviderBinance, ProviderBybit, ProviderOKX, ProviderDeribit, ProviderMempool, ProviderBreadth, ProviderBlockchain, ProviderHyperliquid, ProviderDBnomics, ProviderGasStorage,
		ProviderOECD, ProviderBIS, ProviderWorldBank, ProviderEurostat, ProviderBOJ, ProviderONS, ProviderWorld, ProviderILO:
		if d.ProviderKey == "" {
			return fmt.Errorf("series %s: provider_key required for %s", d.ID, d.Provider)
		}
		if d.Derive != nil {
			return fmt.Errorf("series %s: a fetched series cannot carry derive", d.ID)
		}
	case ProviderDerived:
		if d.Derive == nil {
			return fmt.Errorf("series %s: derived series needs derive", d.ID)
		}
		return d.Derive.Validate(d.ID)
	default:
		return fmt.Errorf("series %s: unknown provider %q", d.ID, d.Provider)
	}
	return nil
}

// DefaultStaleDays is the age (days since the newest observation) beyond which a series is stale, by frequency.
// Daily covers a long weekend plus a one-day provider lag; monthly series are dated the 1st and published weeks later.
func DefaultStaleDays(freq string) int {
	switch freq {
	case "weekly":
		return 12
	case "monthly":
		return 100
	case "quarterly":
		return 130
	}
	return 6
}

// day parses YYYY-MM-DD.
func day(s string) (time.Time, error) { return time.Parse("2006-01-02", s) }
