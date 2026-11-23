package store

import (
	"context"
	"database/sql"
	"reflect"
	"sort"
	"strings"
	"time"
)

// CryptoTracking is one dated read of a coin's levels (Crypto-46 tracking, step 1). Reference data typed in by
// Fin from his own chart reads: always shown with Source and AsOf, never as live, and nothing raises an alert from it.
type CryptoTracking struct {
	ID           int64    `json:"id"`
	UserID       int64    `json:"-"`
	SetKey       string   `json:"set"` // visser46 | extra
	Symbol       string   `json:"symbol"`
	Source       string   `json:"source"`
	AsOf         string   `json:"asOf"`
	Support1     *float64 `json:"support1,omitempty"`
	Support2     *float64 `json:"support2,omitempty"`
	Support3     *float64 `json:"support3,omitempty"`
	Resistance1  *float64 `json:"resistance1,omitempty"`
	Resistance2  *float64 `json:"resistance2,omitempty"`
	Resistance3  *float64 `json:"resistance3,omitempty"`
	Verdict      string   `json:"verdict,omitempty"`
	EntryTrigger string   `json:"entryTrigger,omitempty"`
	StopText     string   `json:"stopText,omitempty"`
	StopPrice    *float64 `json:"stopPrice,omitempty"`
	DCAZone1     string   `json:"dcaZone1,omitempty"`
	DCAZone2     string   `json:"dcaZone2,omitempty"`
	Note         string   `json:"note,omitempty"`
	RegisterRef  string   `json:"registerRef,omitempty"`
	Flags        string   `json:"flags,omitempty"`
}

const cryptoTrackingCols = `id, user_id, set_key, symbol, source, as_of, support_1, support_2, support_3, resistance_1, resistance_2, resistance_3,
	COALESCE(verdict,''), COALESCE(entry_trigger,''), COALESCE(stop_text,''), stop_price, COALESCE(dca_zone_1,''), COALESCE(dca_zone_2,''),
	COALESCE(note,''), register_ref, flags`

func scanCryptoTracking(sc interface{ Scan(...any) error }) (CryptoTracking, error) {
	var t CryptoTracking
	err := sc.Scan(&t.ID, &t.UserID, &t.SetKey, &t.Symbol, &t.Source, &t.AsOf, &t.Support1, &t.Support2, &t.Support3,
		&t.Resistance1, &t.Resistance2, &t.Resistance3, &t.Verdict, &t.EntryTrigger, &t.StopText, &t.StopPrice,
		&t.DCAZone1, &t.DCAZone2, &t.Note, &t.RegisterRef, &t.Flags)
	return t, err
}

// UpsertCryptoTracking writes one dated read, keyed by (user, symbol, source). It returns "new", "updated" or
// "unchanged", so a re-import of the same file writes nothing. Symbol is stored upper case.
func (s *Store) UpsertCryptoTracking(ctx context.Context, t CryptoTracking) (string, error) {
	return s.upsertCryptoTracking(ctx, t, true)
}

// PreviewCryptoTracking reports what UpsertCryptoTracking would do ("new", "updated", "unchanged") and writes nothing.
func (s *Store) PreviewCryptoTracking(ctx context.Context, t CryptoTracking) (string, error) {
	return s.upsertCryptoTracking(ctx, t, false)
}

func (s *Store) upsertCryptoTracking(ctx context.Context, t CryptoTracking, write bool) (string, error) {
	t.Symbol = strings.ToUpper(strings.TrimSpace(t.Symbol))
	row := s.DB.QueryRowContext(ctx, `SELECT `+cryptoTrackingCols+` FROM crypto_tracking WHERE user_id=? AND symbol=? AND source=?`, t.UserID, t.Symbol, t.Source)
	old, err := scanCryptoTracking(row)
	now := time.Now().Unix()
	if err == sql.ErrNoRows {
		if !write {
			return "new", nil
		}
		_, err = s.DB.ExecContext(ctx, `INSERT INTO crypto_tracking (user_id,set_key,symbol,source,as_of,support_1,support_2,support_3,resistance_1,resistance_2,resistance_3,
			verdict,entry_trigger,stop_text,stop_price,dca_zone_1,dca_zone_2,note,register_ref,flags,created_at,updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			t.UserID, t.SetKey, t.Symbol, t.Source, t.AsOf, t.Support1, t.Support2, t.Support3, t.Resistance1, t.Resistance2, t.Resistance3,
			nullStr(t.Verdict), nullStr(t.EntryTrigger), nullStr(t.StopText), t.StopPrice, nullStr(t.DCAZone1), nullStr(t.DCAZone2), nullStr(t.Note),
			t.RegisterRef, t.Flags, now, now)
		return "new", err
	}
	if err != nil {
		return "", err
	}
	t.ID = old.ID
	if reflect.DeepEqual(old, t) {
		return "unchanged", nil
	}
	if !write {
		return "updated", nil
	}
	_, err = s.DB.ExecContext(ctx, `UPDATE crypto_tracking SET set_key=?, as_of=?, support_1=?, support_2=?, support_3=?, resistance_1=?, resistance_2=?, resistance_3=?,
		verdict=?, entry_trigger=?, stop_text=?, stop_price=?, dca_zone_1=?, dca_zone_2=?, note=?, register_ref=?, flags=?, updated_at=? WHERE id=?`,
		t.SetKey, t.AsOf, t.Support1, t.Support2, t.Support3, t.Resistance1, t.Resistance2, t.Resistance3,
		nullStr(t.Verdict), nullStr(t.EntryTrigger), nullStr(t.StopText), t.StopPrice, nullStr(t.DCAZone1), nullStr(t.DCAZone2), nullStr(t.Note),
		t.RegisterRef, t.Flags, now, t.ID)
	return "updated", err
}

func nullStr(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// ListCryptoTracking returns every stored read for the user, newest as-of first.
func (s *Store) ListCryptoTracking(ctx context.Context, userID int64) ([]CryptoTracking, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+cryptoTrackingCols+` FROM crypto_tracking WHERE user_id=? ORDER BY symbol, as_of DESC, id DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []CryptoTracking{}
	for rows.Next() {
		t, err := scanCryptoTracking(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// TrackingView is what one coin shows: levels, stop, verdict and entry trigger, each from the NEWEST read that has it, with that
// read's own source and date (a newer levels-only read does not hide an older verdict, and does not pretend to be one).
type TrackingView struct {
	Symbol string `json:"symbol"`
	SetKey string `json:"set"`
	Reads  int    `json:"reads"`
	Flags  string `json:"flags,omitempty"`
	Levels *struct {
		Support    []float64 `json:"support"`
		Resistance []float64 `json:"resistance"`
		DCAZone1   string    `json:"dcaZone1,omitempty"`
		DCAZone2   string    `json:"dcaZone2,omitempty"`
		Source     string    `json:"source"`
		AsOf       string    `json:"asOf"`
	} `json:"levels,omitempty"`
	Stop *struct {
		Text   string   `json:"text"`
		Price  *float64 `json:"price,omitempty"`
		Source string   `json:"source"`
		AsOf   string   `json:"asOf"`
	} `json:"stop,omitempty"`
	Verdict *struct {
		Verdict string `json:"verdict"`
		Source  string `json:"source"`
		AsOf    string `json:"asOf"`
	} `json:"verdict,omitempty"`
	Trigger *struct {
		Text   string `json:"text"`
		Source string `json:"source"`
		AsOf   string `json:"asOf"`
	} `json:"trigger,omitempty"`
	Note string `json:"note,omitempty"`
}

func levelList(a, b, c *float64) []float64 {
	out := []float64{}
	for _, p := range []*float64{a, b, c} {
		if p != nil {
			out = append(out, *p)
		}
	}
	return out
}

// BuildTrackingViews folds every read of a coin into one TrackingView, keyed by upper-case symbol.
func BuildTrackingViews(reads []CryptoTracking) map[string]*TrackingView {
	by := map[string][]CryptoTracking{}
	for _, r := range reads {
		by[r.Symbol] = append(by[r.Symbol], r)
	}
	out := map[string]*TrackingView{}
	for sym, rs := range by {
		sort.SliceStable(rs, func(i, j int) bool { return rs[i].AsOf > rs[j].AsOf })
		v := &TrackingView{Symbol: sym, SetKey: rs[0].SetKey, Reads: len(rs)}
		for _, r := range rs {
			if r.Flags != "" && !strings.Contains(v.Flags, r.Flags) {
				if v.Flags != "" {
					v.Flags += ","
				}
				v.Flags += r.Flags
			}
			if v.Levels == nil && (r.Support1 != nil || r.Resistance1 != nil) {
				v.Levels = &struct {
					Support    []float64 `json:"support"`
					Resistance []float64 `json:"resistance"`
					DCAZone1   string    `json:"dcaZone1,omitempty"`
					DCAZone2   string    `json:"dcaZone2,omitempty"`
					Source     string    `json:"source"`
					AsOf       string    `json:"asOf"`
				}{levelList(r.Support1, r.Support2, r.Support3), levelList(r.Resistance1, r.Resistance2, r.Resistance3), r.DCAZone1, r.DCAZone2, r.Source, r.AsOf}
			}
			if v.Stop == nil && (r.StopPrice != nil || r.StopText != "") {
				v.Stop = &struct {
					Text   string   `json:"text"`
					Price  *float64 `json:"price,omitempty"`
					Source string   `json:"source"`
					AsOf   string   `json:"asOf"`
				}{r.StopText, r.StopPrice, r.Source, r.AsOf}
			}
			if v.Verdict == nil && r.Verdict != "" {
				v.Verdict = &struct {
					Verdict string `json:"verdict"`
					Source  string `json:"source"`
					AsOf    string `json:"asOf"`
				}{r.Verdict, r.Source, r.AsOf}
			}
			if v.Trigger == nil && r.EntryTrigger != "" {
				v.Trigger = &struct {
					Text   string `json:"text"`
					Source string `json:"source"`
					AsOf   string `json:"asOf"`
				}{r.EntryTrigger, r.Source, r.AsOf}
			}
			if v.Note == "" && r.Note != "" {
				v.Note = r.Note
			}
		}
		out[sym] = v
	}
	return out
}
