package series

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"ft/internal/monitor"
)

// Status is one series' freshness for Diagnostics.
type Status struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Provider    string `json:"provider"`
	Enabled     bool   `json:"enabled"`
	Rows        int    `json:"rows"`
	FirstObs    string `json:"firstObs,omitempty"`
	LastObs     string `json:"lastObs,omitempty"`
	AgeDays     *int   `json:"ageDays,omitempty"`
	StaleAfter  int    `json:"staleAfterDays"`
	LastFetchAt *int64 `json:"lastFetchAt,omitempty"`
	LastError   string `json:"lastError,omitempty"`
	State       string `json:"state"` // ok | stale | error | never
}

// Statuses reads every series' freshness. State: "error" when the last fetch failed, "never" with no observation,
// "stale" when the newest observation is older than stale_after_days, else "ok". (An error wins over stale.)
func Statuses(ctx context.Context, db *sql.DB, now time.Time) ([]Status, error) {
	return statuses(ctx, db, now, "")
}

// statuses reads the series matching where, a condition on series_def d (empty = all).
func statuses(ctx context.Context, db *sql.DB, now time.Time, where string, args ...any) ([]Status, error) {
	if where != "" {
		where = " WHERE " + where
	}
	rows, err := db.QueryContext(ctx, `
		SELECT d.id, d.name, d.provider, d.enabled, d.stale_after_days,
		       (SELECT COUNT(*) FROM series_obs o WHERE o.series_id = d.id),
		       COALESCE((SELECT MIN(obs_date) FROM series_obs o WHERE o.series_id = d.id), ''),
		       COALESCE(s.last_obs_date, ''), s.last_fetch_at, COALESCE(s.last_error, '')
		  FROM series_def d LEFT JOIN series_state s ON s.series_id = d.id`+where+` ORDER BY d.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Status
	for rows.Next() {
		var s Status
		var en int
		var lf sql.NullInt64
		if err := rows.Scan(&s.ID, &s.Name, &s.Provider, &en, &s.StaleAfter, &s.Rows, &s.FirstObs, &s.LastObs, &lf, &s.LastError); err != nil {
			return nil, err
		}
		s.Enabled = en == 1
		if lf.Valid {
			v := lf.Int64
			s.LastFetchAt = &v
		}
		s.State = StateOf(s.LastObs, s.LastError, s.StaleAfter, now)
		if s.LastObs != "" {
			if t, err := day(s.LastObs); err == nil {
				a := int(now.UTC().Sub(t).Hours() / 24)
				s.AgeDays = &a
			}
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

// StateOf is the freshness rule: error, never, stale or ok.
func StateOf(lastObs, lastErr string, staleAfterDays int, now time.Time) string {
	if lastErr != "" {
		return "error"
	}
	if lastObs == "" {
		return "never"
	}
	t, err := day(lastObs)
	if err != nil {
		return "error"
	}
	if int(now.UTC().Sub(t).Hours()/24) > staleAfterDays {
		return "stale"
	}
	return "ok"
}

// Checks returns one monitor.Check per enabled series, all Optional: they appear in the connectivity monitor's
// Diagnostics rows and never raise a Telegram alert (Phase 0 adds no alert type). The check judges the DATE of the
// newest observation against the series' own stale_after_days, as SC-49b does for the crypto indicators.
func Checks(db *sql.DB) []monitor.Check {
	rows, err := db.Query(`SELECT id, name, stale_after_days FROM series_def WHERE enabled = 1 AND schedule = 'daily' ORDER BY id`) // display-only series show their state on their chart
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []monitor.Check
	for rows.Next() {
		var id, name string
		var stale int
		if rows.Scan(&id, &name, &stale) != nil {
			continue
		}
		id2 := id
		out = append(out, monitor.Check{
			Source: "series_" + id2, Label: "Shadow series: " + name, Optional: true,
			MaxAge: time.Duration(stale) * 24 * time.Hour,
			Eval: func(ctx context.Context, now time.Time) (bool, time.Time, bool, string, error) {
				var lo, le sql.NullString
				if err := db.QueryRowContext(ctx, `SELECT last_obs_date, last_error FROM series_state WHERE series_id = ?`, id2).Scan(&lo, &le); err != nil {
					return false, time.Time{}, false, "no state yet", nil
				}
				st := StateOf(lo.String, le.String, stale, now)
				var t time.Time
				if lo.String != "" {
					t, _ = day(lo.String)
				}
				switch st {
				case "ok":
					return false, t, true, "newest observation " + lo.String, nil
				case "never":
					return true, time.Time{}, false, "no observation yet", nil
				case "error":
					return true, t, lo.String != "", "last fetch failed: " + truncate(le.String, 120), nil
				}
				return true, t, true, fmt.Sprintf("newest observation %s is past %d days", lo.String, stale), nil
			},
		})
	}
	return out
}
