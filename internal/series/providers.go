package series

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Fetcher gets history for one fetched series. since is a hint: a provider may return older rows, never fewer
// than those on or after since. The zero time means "everything the provider has".
type Fetcher interface {
	Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error)
}

// ---------------------------------------------------------------- FRED

// FRED reads https://api.stlouisfed.org/fred/series/observations. Limit: 120 requests a minute per key (FRED's
// published ceiling), enforced here with a shared sliding window.
type FRED struct {
	Key     string
	BaseURL string // default https://api.stlouisfed.org/fred
	g       *getter
}

func NewFRED(key string) *FRED {
	return newFRED(key, "https://api.stlouisfed.org/fred", newWindowLimiter(120, time.Minute))
}

func newFRED(key, base string, lim *windowLimiter) *FRED {
	return &FRED{Key: key, BaseURL: base, g: &getter{
		name: "series_fred", client: &http.Client{Timeout: 30 * time.Second}, lim: lim,
		secrets: []string{key}, retries: 2, backoff: 2 * time.Second,
	}}
}

func (f *FRED) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	if f.Key == "" {
		return nil, fmt.Errorf("FRED_API_KEY not set")
	}
	q := url.Values{}
	q.Set("series_id", def.ProviderKey)
	q.Set("api_key", f.Key)
	q.Set("file_type", "json")
	q.Set("sort_order", "asc")
	q.Set("limit", "100000")
	if !since.IsZero() {
		q.Set("observation_start", since.Format("2006-01-02"))
	}
	body, err := f.g.get(ctx, f.BaseURL+"/series/observations?"+q.Encode())
	if err != nil {
		return nil, fmt.Errorf("FRED %s: %w", def.ProviderKey, err)
	}
	var resp struct {
		Observations []struct {
			Date  string `json:"date"`
			Value string `json:"value"`
		} `json:"observations"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("FRED %s: decode: %v", def.ProviderKey, err)
	}
	out := make([]Obs, 0, len(resp.Observations))
	for _, o := range resp.Observations {
		if o.Value == "" || o.Value == "." {
			continue
		}
		v, err := strconv.ParseFloat(o.Value, 64)
		if err != nil {
			continue
		}
		out = append(out, Obs{Date: o.Date, Value: v})
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("FRED %s: no observations", def.ProviderKey)
	}
	return out, nil
}

// ---------------------------------------------------------------- Coin Metrics Community

// CoinMetrics reads the keyless Community API (CC BY-NC 4.0: personal, non-commercial use; attribution kept in
// series_def.attribution). Observed limit 2026-12-06: 6000 requests per 20 s sliding window (x-ratelimit-limit).
// provider_key is "asset:Metric", for example "btc:CapMVRVCur".
type CoinMetrics struct {
	BaseURL string // default https://community-api.coinmetrics.io/v4
	g       *getter
}

func NewCoinMetrics() *CoinMetrics {
	return newCoinMetrics("https://community-api.coinmetrics.io/v4", newWindowLimiter(5000, 20*time.Second))
}

func newCoinMetrics(base string, lim *windowLimiter) *CoinMetrics {
	return &CoinMetrics{BaseURL: base, g: &getter{
		name: "series_coinmetrics", client: &http.Client{Timeout: 90 * time.Second}, lim: lim,
		retries: 2, backoff: 3 * time.Second,
	}}
}

func (c *CoinMetrics) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	asset, metric, ok := strings.Cut(def.ProviderKey, ":")
	if !ok || asset == "" || metric == "" {
		return nil, fmt.Errorf("coinmetrics: provider_key must be asset:Metric, got %q", def.ProviderKey)
	}
	q := url.Values{}
	q.Set("assets", asset)
	q.Set("metrics", metric)
	q.Set("frequency", "1d")
	q.Set("page_size", "10000")
	if !since.IsZero() {
		q.Set("start_time", since.Format("2006-01-02"))
	}
	next := c.BaseURL + "/timeseries/asset-metrics?" + q.Encode()
	var out []Obs
	for page := 0; next != "" && page < 20; page++ {
		body, err := c.g.get(ctx, next)
		if err != nil {
			return nil, fmt.Errorf("coinmetrics %s: %w", def.ProviderKey, err)
		}
		var resp struct {
			Data        []map[string]any `json:"data"`
			NextPageURL string           `json:"next_page_url"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return nil, fmt.Errorf("coinmetrics %s: decode: %v", def.ProviderKey, err)
		}
		for _, row := range resp.Data {
			t, _ := row["time"].(string)
			s, _ := row[metric].(string)
			if len(t) < 10 || s == "" {
				continue
			}
			v, err := strconv.ParseFloat(s, 64)
			if err != nil {
				continue
			}
			out = append(out, Obs{Date: t[:10], Value: v})
		}
		next = resp.NextPageURL
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("coinmetrics %s: no observations", def.ProviderKey)
	}
	return out, nil
}

// ---------------------------------------------------------------- Yahoo (index, ETF, futures, FX history)

// Yahoo reads the unauthenticated chart endpoint. Yahoo answers 429 to bursts (seen from Jarvis after about seven
// calls in a row), so calls are spaced 6 s apart and a 429 backs off and retries. Personal use only.
type Yahoo struct {
	BaseURL string // default https://query1.finance.yahoo.com/v8/finance/chart
	g       *getter
}

func NewYahoo() *Yahoo {
	return newYahoo("https://query1.finance.yahoo.com/v8/finance/chart", newWindowLimiter(1, 6*time.Second), 10*time.Second)
}

func newYahoo(base string, lim *windowLimiter, backoff time.Duration) *Yahoo {
	return &Yahoo{BaseURL: base, g: &getter{
		name: "series_yahoo", client: &http.Client{Timeout: 60 * time.Second}, lim: lim, retries: 3, backoff: backoff,
	}}
}

func (y *Yahoo) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	p1 := int64(86400) // Yahoo 404s on a period1 before 1970; this reaches S&P 500, Nasdaq-100 and the 10Y yield back to 1970
	if !since.IsZero() && since.Unix() > p1 {
		p1 = since.Unix()
	}
	p2 := time.Now().UTC().Add(48 * time.Hour).Unix()
	u := fmt.Sprintf("%s/%s?period1=%d&period2=%d&interval=1d", y.BaseURL, url.PathEscape(def.ProviderKey), p1, p2)
	body, err := y.g.get(ctx, u)
	if err != nil {
		return nil, fmt.Errorf("yahoo %s: %w", def.ProviderKey, err)
	}
	return parseYahoo(def.ProviderKey, body)
}

func parseYahoo(sym string, body []byte) ([]Obs, error) {
	var env struct {
		Chart struct {
			Result []struct {
				Meta struct {
					GMTOffset int64 `json:"gmtoffset"`
				} `json:"meta"`
				Timestamp  []int64 `json:"timestamp"`
				Indicators struct {
					Quote []struct {
						Close []*float64 `json:"close"`
					} `json:"quote"`
				} `json:"indicators"`
			} `json:"result"`
			Error *struct {
				Description string `json:"description"`
			} `json:"error"`
		} `json:"chart"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return nil, fmt.Errorf("yahoo %s: decode: %v", sym, err)
	}
	if env.Chart.Error != nil {
		return nil, fmt.Errorf("yahoo %s: %s", sym, env.Chart.Error.Description)
	}
	if len(env.Chart.Result) == 0 || len(env.Chart.Result[0].Indicators.Quote) == 0 {
		return nil, fmt.Errorf("yahoo %s: empty chart", sym)
	}
	r := env.Chart.Result[0]
	cl := r.Indicators.Quote[0].Close
	byDate := map[string]float64{}
	for i, ts := range r.Timestamp {
		if i >= len(cl) || cl[i] == nil {
			continue
		}
		// Trading date of the bar. Yahoo stamps futures and FX bars with the START of the session: in older history that is
		// 23:00 local the evening before (a Sunday 23:00 stamp is Monday's bar), so a stamp after noon local counts as the
		// next day. A bar that still lands on a weekend is a part-formed one (DX-Y.NYB shows one on Sundays) and is dropped.
		d := time.Unix(ts+r.Meta.GMTOffset, 0).UTC()
		if d.Hour() >= 12 {
			d = d.Add(24 * time.Hour)
		}
		if d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
			continue
		}
		byDate[d.Format("2006-01-02")] = *cl[i]
	}
	out := make([]Obs, 0, len(byDate))
	for d, v := range byDate {
		out = append(out, Obs{Date: d, Value: v})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date < out[j].Date })
	if len(out) == 0 {
		return nil, fmt.Errorf("yahoo %s: no observations", sym)
	}
	return out, nil
}
