package series

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// Provider ids of ITC Wave 5.
const (
	ProviderDBnomics   = "dbnomics"
	ProviderGasStorage = "eia_gas"
)

// DBnomics (db.nomics.world, no key) republishes official statistics in one format: here EIA's monthly outlook tables and,
// from Wave 6, series of official bodies that have no simple download of their own. provider_key is "PROVIDER/DATASET/SERIES".
// Dates are the first day of the period, as FRED gives them.
type DBnomics struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewDBnomics() *DBnomics {
	return newDBnomics("https://api.db.nomics.world/v22", newWindowLimiter(1, time.Second), 5*time.Second)
}

func newDBnomics(base string, lim *windowLimiter, backoff time.Duration) *DBnomics {
	return &DBnomics{BaseURL: base, now: time.Now, g: &getter{name: "series_dbnomics", client: &http.Client{Timeout: 60 * time.Second}, lim: lim, retries: 2, backoff: backoff}}
}

var dbnomicsKey = regexp.MustCompile(`^[\w-]+/[\w.@$-]+/[^/\s]+$`)

func (d *DBnomics) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	if !dbnomicsKey.MatchString(def.ProviderKey) {
		return nil, fmt.Errorf("dbnomics %q: want PROVIDER/DATASET/SERIES", def.ProviderKey)
	}
	body, err := d.g.get(ctx, d.BaseURL+"/series?observations=1&series_ids="+url.QueryEscape(def.ProviderKey))
	if err != nil {
		return nil, fmt.Errorf("dbnomics %s: %w", def.ProviderKey, err)
	}
	o, err := parseDBnomics(body, d.now())
	if err != nil {
		return nil, fmt.Errorf("dbnomics %s: %w", def.ProviderKey, err)
	}
	return o, nil
}

const eiaOutlook = "EIA/STEO"

// parseDBnomics drops forecasts: a period counts only if it had ended before the month in which DBnomics last read the
// source (EIA's outlook and the IMF's run years ahead in the same series). For EIA's outlook it must have ended before the
// month of the edition: DBnomics can re-read an old edition for months, and what that calls the future is still a forecast.
func parseDBnomics(body []byte, now time.Time) ([]Obs, error) {
	var env struct {
		Datasets map[string]struct {
			Updated time.Time `json:"updated_at"`
		} `json:"datasets"`
		Series struct {
			Docs []struct {
				Frequency string            `json:"@frequency"`
				Indexed   time.Time         `json:"indexed_at"`
				Start     []string          `json:"period_start_day"`
				Value     []json.RawMessage `json:"value"`
			} `json:"docs"`
		} `json:"series"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, errors.New("layout changed")
	}
	if len(env.Series.Docs) != 1 {
		return nil, fmt.Errorf("%d series found", len(env.Series.Docs))
	}
	s := env.Series.Docs[0]
	if len(s.Start) != len(s.Value) {
		return nil, errors.New("layout changed")
	}
	read := now.UTC()
	if !s.Indexed.IsZero() && s.Indexed.Before(read) {
		read = s.Indexed.UTC()
	}
	if ed, ok := env.Datasets[eiaOutlook]; ok {
		if ed.Updated.IsZero() {
			return nil, errors.New("no edition date: forecasts cannot be told from data")
		}
		if ed.Updated.Before(read) {
			read = ed.Updated.UTC()
		}
	}
	limit := time.Date(read.Year(), read.Month(), 1, 0, 0, 0, 0, time.UTC)
	step := map[string][2]int{"annual": {12, 0}, "bi-annual": {6, 0}, "quarterly": {3, 0}, "monthly": {1, 0}, "weekly": {0, 7}, "daily": {0, 1}}[s.Frequency]
	if step == [2]int{} {
		return nil, fmt.Errorf("frequency %q", s.Frequency)
	}
	if step[0] == 0 {
		limit = read
	}
	var out []Obs
	for i, day := range s.Start {
		var v float64
		if json.Unmarshal(s.Value[i], &v) != nil || math.IsNaN(v) || string(s.Value[i]) == "null" { // "NA"
			continue
		}
		t, err := time.Parse("2006-01-02", day)
		if err != nil {
			return nil, fmt.Errorf("date %q", day)
		}
		if t.AddDate(0, step[0], step[1]).After(limit) {
			continue
		}
		out = append(out, Obs{Date: day, Value: v})
	}
	if len(out) == 0 {
		return nil, errors.New("no observations")
	}
	return out, nil
}

// GasStorage is EIA's weekly natural gas storage history, an open workbook on ir.eia.gov (the rest of eia.gov refuses
// automated requests, and its API needs a key). Dated by the end of the storage week.
type GasStorage struct {
	URL string
	g   *getter
}

func NewGasStorage() *GasStorage {
	return &GasStorage{URL: "https://ir.eia.gov/ngs/ngshistory.xls", g: &getter{name: "series_eia_gas", client: &http.Client{Timeout: 60 * time.Second}, retries: 2, backoff: 10 * time.Second}}
}

func (e *GasStorage) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	body, err := e.g.get(ctx, e.URL)
	if err != nil {
		return nil, fmt.Errorf("gas storage: %w", err)
	}
	return parseGasStorage(body)
}

func parseGasStorage(file []byte) ([]Obs, error) {
	rows, err := readXLSSheet(file, "html_report_history")
	if err != nil {
		return nil, fmt.Errorf("gas storage: %w", err)
	}
	return gasRows(rows)
}

func gasRows(rows xlsSheet) ([]Obs, error) {
	col, from := -1, 0
	for r, row := range rows {
		if len(row) > 0 && strings.TrimSpace(row[0].Str) == "Week ending" {
			for c, x := range row {
				if strings.TrimSpace(x.Str) == "Total Lower 48" {
					col, from = c, r+1
				}
			}
		}
	}
	if col < 0 {
		return nil, errors.New("gas storage: layout changed")
	}
	var out []Obs
	for _, row := range rows[from:] {
		if len(row) <= col || !row[0].IsNum || !row[col].IsNum {
			continue
		}
		d := time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC).AddDate(0, 0, int(row[0].Num))
		if v := row[col].Num; v < 100 || v > 6000 || d.Year() < 2009 {
			return nil, fmt.Errorf("gas storage: %s = %v is not a storage figure", d.Format("2006-01-02"), v)
		}
		out = append(out, Obs{Date: d.Format("2006-01-02"), Value: row[col].Num})
	}
	if len(out) < 500 {
		return nil, fmt.Errorf("gas storage: only %d weeks", len(out))
	}
	return out, nil
}
