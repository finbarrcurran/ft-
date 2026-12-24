package series

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

// Two keyless providers for ITC Wave 1 (W1-05). They fill the shadow series only: the composite keeps its own Fear &
// Greed and stablecoin fetchers (internal/cryptoindicators/providers), which this does not touch.
const (
	ProviderAlternativeMe = "alternativeme"
	ProviderDefiLlama     = "defillama"
)

// AlternativeMe reads the Crypto Fear & Greed Index: the whole daily history in one call. provider_key must be "fng".
type AlternativeMe struct {
	BaseURL string // default https://api.alternative.me
	g       *getter
}

func NewAlternativeMe() *AlternativeMe {
	return newAlternativeMe("https://api.alternative.me", newWindowLimiter(10, time.Minute))
}

func newAlternativeMe(base string, lim *windowLimiter) *AlternativeMe {
	return &AlternativeMe{BaseURL: base, g: &getter{name: "series_alternativeme", client: &http.Client{Timeout: 40 * time.Second}, lim: lim, retries: 2, backoff: 3 * time.Second}}
}

func (a *AlternativeMe) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	if def.ProviderKey != "fng" {
		return nil, fmt.Errorf("alternativeme: unknown provider_key %q", def.ProviderKey)
	}
	body, err := a.g.get(ctx, a.BaseURL+"/fng/?limit=0")
	if err != nil {
		return nil, fmt.Errorf("alternativeme: %w", err)
	}
	var resp struct {
		Data []struct{ Value, Timestamp string } `json:"data"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("alternativeme: decode: %v", err)
	}
	var out []Obs
	for i := len(resp.Data) - 1; i >= 0; i-- { // newest first in the feed
		v, err := strconv.ParseFloat(resp.Data[i].Value, 64)
		if err != nil || v < 0 || v > 100 {
			return nil, fmt.Errorf("alternativeme: value %q is not 0 to 100", resp.Data[i].Value)
		}
		if out, err = addUnixDay(out, resp.Data[i].Timestamp, v, since); err != nil {
			return nil, fmt.Errorf("alternativeme: %w", err)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("alternativeme: no observations")
	}
	return out, nil
}

// DefiLlama reads daily stablecoin supply in US dollars. provider_key is "all" (every dollar-pegged coin) or a DefiLlama
// stablecoin id ("1" = USDT).
type DefiLlama struct {
	BaseURL string // default https://stablecoins.llama.fi
	g       *getter
}

func NewDefiLlama() *DefiLlama {
	return newDefiLlama("https://stablecoins.llama.fi", newWindowLimiter(20, time.Minute))
}

func newDefiLlama(base string, lim *windowLimiter) *DefiLlama {
	return &DefiLlama{BaseURL: base, g: &getter{name: "series_defillama", client: &http.Client{Timeout: 40 * time.Second}, lim: lim, retries: 2, backoff: 3 * time.Second}}
}

func (d *DefiLlama) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	u := d.BaseURL + "/stablecoincharts/all"
	if def.ProviderKey != "all" {
		if _, err := strconv.Atoi(def.ProviderKey); err != nil {
			return nil, fmt.Errorf("defillama: provider_key must be all or a stablecoin id, got %q", def.ProviderKey)
		}
		u += "?stablecoin=" + url.QueryEscape(def.ProviderKey)
	}
	body, err := d.g.get(ctx, u)
	if err != nil {
		return nil, fmt.Errorf("defillama %s: %w", def.ProviderKey, err)
	}
	var rows []struct {
		Date                string `json:"date"`
		TotalCirculatingUSD struct {
			PeggedUSD float64 `json:"peggedUSD"`
		} `json:"totalCirculatingUSD"`
	}
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, fmt.Errorf("defillama %s: decode: %v", def.ProviderKey, err)
	}
	var out []Obs
	for _, r := range rows {
		if r.TotalCirculatingUSD.PeggedUSD <= 0 {
			continue // not a supply: the day stays a gap
		}
		if out, err = addUnixDay(out, r.Date, r.TotalCirculatingUSD.PeggedUSD, since); err != nil {
			return nil, fmt.Errorf("defillama %s: %w", def.ProviderKey, err)
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("defillama %s: no observations", def.ProviderKey)
	}
	return out, nil
}

// addUnixDay appends a value stamped in unix seconds under its UTC date; a second value for the same date replaces the
// first, and dates before since are left out. The feed must run forward in time.
func addUnixDay(out []Obs, stamp string, v float64, since time.Time) ([]Obs, error) {
	sec, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil {
		return nil, fmt.Errorf("bad timestamp %q", stamp)
	}
	t := time.Unix(sec, 0).UTC()
	if !since.IsZero() && t.Before(since) {
		return out, nil
	}
	d := t.Format("2006-01-02")
	if n := len(out); n > 0 {
		if d < out[n-1].Date {
			return nil, fmt.Errorf("dates out of order at %s", d)
		}
		if d == out[n-1].Date {
			out[n-1].Value = v
			return out, nil
		}
	}
	return append(out, Obs{Date: d, Value: v}), nil
}
