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

// Public derivatives data, no key (ITC Wave 4, W4-01): Binance, Bybit and OKX perpetual futures, and Deribit options.
// provider_key is "kind:COIN". The futures figures are for one contract per exchange, the USDT perpetual (BTCUSDT).
//
//	fund  funding paid over a UTC day, as a yearly rate in %
//	oi    open interest at the end of the UTC day, each position counted once: US dollars, or coins on Bybit
//	long  share of accounts that are net long at the end of the UTC day, in %
//	optoi, optpcr   (Deribit) option open interest in US dollars, and puts over calls, when the job runs: no history
const (
	ProviderBinance = "binance"
	ProviderBybit   = "bybit"
	ProviderOKX     = "okx"
	ProviderDeribit = "deribit"
)

const dayMS = 86400000

func newExchangeGetter(name string, lim *windowLimiter) *getter {
	return &getter{name: "series_" + name, client: &http.Client{Timeout: 30 * time.Second}, lim: lim, retries: 2, backoff: 3 * time.Second}
}

type stamped struct {
	ms int64
	v  float64
}

func msDate(ms int64) string { return time.UnixMilli(ms).UTC().Format("2006-01-02") }

// fundingDays turns settlements into one value per UTC day: the mean rate times the payments in a year, in %. A day counts
// only when it is over and every payment is there, so a part day never shows as a low one.
func fundingDays(xs []stamped, now time.Time) []Obs {
	byDay := map[string]map[int64]float64{} // day -> hour -> rate
	for _, x := range xs {
		h := (x.ms + 1800000) / 3600000 // settlements carry a few ms of delay
		d := msDate(h * 3600000)
		if byDay[d] == nil {
			byDay[d] = map[int64]float64{}
		}
		byDay[d][h] = x.v
	}
	today := now.UTC().Format("2006-01-02")
	var out []Obs
	for d, m := range byDay {
		if d >= today || len(m) < 2 {
			continue
		}
		hs := make([]int64, 0, len(m))
		sum := 0.0
		for h, v := range m {
			hs = append(hs, h)
			sum += v
		}
		sort.Slice(hs, func(i, j int) bool { return hs[i] < hs[j] })
		gap := int64(24)
		for i := 1; i < len(hs); i++ {
			gap = min(gap, hs[i]-hs[i-1])
		}
		if int64(len(hs))*gap != 24 {
			continue
		}
		out = append(out, Obs{d, sum * 365 * 100})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Date < out[j].Date })
	return out
}

// endOfDay dates readings taken at midnight UTC with the day that just ended. Other readings are left out.
func endOfDay(xs []stamped) []Obs {
	var out []Obs
	for _, x := range xs {
		if x.ms%dayMS == 0 {
			out = append(out, Obs{msDate(x.ms - dayMS), x.v})
		}
	}
	return sortedDays(out)
}

// closedDays dates readings already labelled with the day they close; the day still running is left out.
func closedDays(xs []stamped, now time.Time) []Obs {
	today := now.UTC().Format("2006-01-02")
	var out []Obs
	for _, x := range xs {
		if d := msDate(x.ms); d < today {
			out = append(out, Obs{d, x.v})
		}
	}
	return sortedDays(out)
}

func sortedDays(xs []Obs) []Obs {
	sort.SliceStable(xs, func(i, j int) bool { return xs[i].Date < xs[j].Date })
	out := xs[:0]
	for _, o := range xs {
		if n := len(out); n > 0 && out[n-1].Date == o.Date {
			out[n-1] = o
			continue
		}
		out = append(out, o)
	}
	return out
}

func parseAll(ss ...string) ([]float64, error) {
	out := make([]float64, len(ss))
	for i, s := range ss {
		v, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return nil, fmt.Errorf("bad number %q", s)
		}
		out[i] = v
	}
	return out, nil
}

// kindCoin splits a provider_key and checks both halves.
func kindCoin(provider, key string, kinds ...string) (kind, coin string, err error) {
	kind, coin, _ = strings.Cut(key, ":")
	for _, k := range kinds {
		if k == kind && (coin == "BTC" || coin == "ETH") {
			return kind, coin, nil
		}
	}
	return "", "", fmt.Errorf("%s: unknown provider_key %q", provider, key)
}

// result applies since and turns an empty answer into an error.
func result(provider, key string, obs []Obs, since time.Time) ([]Obs, error) {
	from := ""
	if !since.IsZero() {
		from = since.UTC().Format("2006-01-02")
	}
	for len(obs) > 0 && obs[0].Date < from {
		obs = obs[1:]
	}
	if len(obs) == 0 {
		return nil, fmt.Errorf("%s %s: no observations", provider, key)
	}
	return obs, nil
}

// floorMS is where a fetch starts: since at midnight, or a date before any of these contracts existed.
func floorMS(since time.Time) int64 {
	if since.IsZero() {
		return time.Date(2019, 9, 1, 0, 0, 0, 0, time.UTC).UnixMilli()
	}
	return since.UTC().Truncate(24 * time.Hour).UnixMilli()
}

const maxPages = 400 // stops a loop on an answer that never ends

// ---------------------------------------------------------------- Binance

type Binance struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewBinance() *Binance {
	return &Binance{"https://fapi.binance.com", newExchangeGetter("binance", newWindowLimiter(5, 2*time.Second)), time.Now}
}

func (b *Binance) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	kind, coin, err := kindCoin(ProviderBinance, def.ProviderKey, "fund", "oi", "long")
	if err != nil {
		return nil, err
	}
	if kind == "fund" {
		var xs []stamped
		for start, page := floorMS(since), 0; page < maxPages; page++ {
			var rows []struct {
				Time int64  `json:"fundingTime"`
				Rate string `json:"fundingRate"`
			}
			if err := b.get(ctx, fmt.Sprintf("/fapi/v1/fundingRate?symbol=%sUSDT&startTime=%d&limit=1000", coin, start), &rows); err != nil {
				return nil, err
			}
			for _, r := range rows {
				v, err := parseAll(r.Rate)
				if err != nil {
					return nil, fmt.Errorf("binance: %w", err)
				}
				xs = append(xs, stamped{r.Time, v[0]})
			}
			if len(rows) < 1000 {
				break
			}
			start = rows[len(rows)-1].Time + 1
		}
		return result(ProviderBinance, def.ProviderKey, fundingDays(xs, b.now()), since)
	}
	// Binance keeps only the last 30 days of these two.
	path := map[string]string{"oi": "openInterestHist", "long": "globalLongShortAccountRatio"}[kind]
	var rows []struct {
		Time int64  `json:"timestamp"`
		USD  string `json:"sumOpenInterestValue"`
		Long string `json:"longAccount"`
	}
	if err := b.get(ctx, fmt.Sprintf("/futures/data/%s?symbol=%sUSDT&period=1d&limit=30", path, coin), &rows); err != nil {
		return nil, err
	}
	var xs []stamped
	for _, r := range rows {
		s, scale := r.USD, 1.0
		if kind == "long" {
			s, scale = r.Long, 100
		}
		v, err := parseAll(s)
		if err != nil {
			return nil, fmt.Errorf("binance: %w", err)
		}
		xs = append(xs, stamped{r.Time, v[0] * scale})
	}
	return result(ProviderBinance, def.ProviderKey, endOfDay(xs), since)
}

func (b *Binance) get(ctx context.Context, path string, into any) error {
	body, err := b.g.get(ctx, b.BaseURL+path)
	if err != nil {
		return fmt.Errorf("binance: %w", err)
	}
	if err := json.Unmarshal(body, into); err != nil {
		return fmt.Errorf("binance: decode: %v", err)
	}
	return nil
}

// ---------------------------------------------------------------- Bybit

type Bybit struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewBybit() *Bybit {
	return &Bybit{"https://api.bybit.com", newExchangeGetter("bybit", newWindowLimiter(5, time.Second)), time.Now}
}

func (b *Bybit) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	kind, coin, err := kindCoin(ProviderBybit, def.ProviderKey, "fund", "oi", "long")
	if err != nil {
		return nil, err
	}
	path := map[string]string{
		"fund": "funding/history?limit=200",
		"oi":   "open-interest?intervalTime=1d&limit=200",
		"long": "account-ratio?period=1d&limit=500",
	}[kind]
	var xs []stamped
	start := floorMS(since)
	// Newest first, so the window's end walks back.
	for end, page := b.now().UnixMilli(), 0; end >= start && page < maxPages; page++ {
		body, err := b.g.get(ctx, fmt.Sprintf("%s/v5/market/%s&category=linear&symbol=%sUSDT&startTime=%d&endTime=%d", b.BaseURL, path, coin, start, end))
		if err != nil {
			return nil, fmt.Errorf("bybit: %w", err)
		}
		var resp struct {
			Code   int    `json:"retCode"`
			Msg    string `json:"retMsg"`
			Result struct {
				List []struct {
					FundingTime string `json:"fundingRateTimestamp"`
					Time        string `json:"timestamp"`
					Rate        string `json:"fundingRate"`
					Both        string `json:"openInterest"` // both sides of every contract
					Buy         string `json:"buyRatio"`
				} `json:"list"`
			} `json:"result"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return nil, fmt.Errorf("bybit: decode: %v", err)
		}
		if resp.Code != 0 {
			return nil, fmt.Errorf("bybit: %s", truncate(resp.Msg, 120))
		}
		if len(resp.Result.List) == 0 {
			break
		}
		oldest := end
		for _, r := range resp.Result.List {
			t, s, scale := r.FundingTime, r.Rate, 1.0
			switch kind {
			case "oi":
				t, s, scale = r.Time, r.Both, 0.5 // count each contract once, as the other exchanges do
			case "long":
				t, s, scale = r.Time, r.Buy, 100
			}
			v, err := parseAll(t, s)
			if err != nil {
				return nil, fmt.Errorf("bybit: %w", err)
			}
			xs = append(xs, stamped{int64(v[0]), v[1] * scale})
			oldest = min(oldest, int64(v[0]))
		}
		end = oldest - 1
	}
	if kind == "fund" {
		return result(ProviderBybit, def.ProviderKey, fundingDays(xs, b.now()), since)
	}
	return result(ProviderBybit, def.ProviderKey, endOfDay(xs), since)
}

// ---------------------------------------------------------------- OKX

type OKX struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewOKX() *OKX {
	return &OKX{"https://www.okx.com", newExchangeGetter("okx", newWindowLimiter(4, 2*time.Second)), time.Now}
}

func (o *OKX) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	kind, coin, err := kindCoin(ProviderOKX, def.ProviderKey, "fund", "oi", "long")
	if err != nil {
		return nil, err
	}
	path, cursor := "/api/v5/public/funding-rate-history?limit=400", "after"
	switch kind {
	case "oi":
		path, cursor = "/api/v5/rubik/stat/contracts/open-interest-history?period=1Dutc&limit=100", "end"
	case "long":
		path, cursor = "/api/v5/rubik/stat/contracts/long-short-account-ratio-contract?period=1Dutc&limit=100", "end"
	}
	var xs []stamped
	start, before := floorMS(since), int64(0)
	for page := 0; page < maxPages; page++ {
		u := o.BaseURL + path + "&instId=" + coin + "-USDT-SWAP"
		if before > 0 {
			u += "&" + cursor + "=" + strconv.FormatInt(before, 10)
		}
		body, err := o.g.get(ctx, u)
		if err != nil {
			return nil, fmt.Errorf("okx: %w", err)
		}
		var resp struct {
			Code string          `json:"code"`
			Msg  string          `json:"msg"`
			Data json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return nil, fmt.Errorf("okx: decode: %v", err)
		}
		if resp.Code != "0" {
			return nil, fmt.Errorf("okx: %s", truncate(resp.Msg, 120))
		}
		var pairs [][2]string // stamp, value
		if kind == "fund" {
			var rows []struct {
				Time string `json:"fundingTime"`
				Rate string `json:"realizedRate"`
			}
			err = json.Unmarshal(resp.Data, &rows)
			for _, r := range rows {
				pairs = append(pairs, [2]string{r.Time, r.Rate})
			}
		} else {
			var rows [][]string
			err = json.Unmarshal(resp.Data, &rows)
			col := map[string]int{"oi": 3, "long": 1}[kind] // [ts, contracts, coins, US dollars] and [ts, longs / shorts]
			for _, r := range rows {
				if len(r) <= col {
					return nil, fmt.Errorf("okx: short row")
				}
				pairs = append(pairs, [2]string{r[0], r[col]})
			}
		}
		if err != nil {
			return nil, fmt.Errorf("okx: decode: %v", err)
		}
		oldest := before
		for _, p := range pairs {
			v, err := parseAll(p[0], p[1])
			if err != nil {
				return nil, fmt.Errorf("okx: %w", err)
			}
			if kind == "long" {
				v[1] = 100 * v[1] / (1 + v[1])
			}
			xs = append(xs, stamped{int64(v[0]), v[1]})
			if oldest == 0 || int64(v[0]) < oldest {
				oldest = int64(v[0])
			}
		}
		if len(pairs) == 0 || oldest == before || oldest <= start {
			break
		}
		before = oldest
	}
	if kind == "fund" {
		return result(ProviderOKX, def.ProviderKey, fundingDays(xs, o.now()), since)
	}
	return result(ProviderOKX, def.ProviderKey, closedDays(xs, o.now()), since)
}

// ---------------------------------------------------------------- Deribit options

type Deribit struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewDeribit() *Deribit {
	return &Deribit{"https://www.deribit.com", newExchangeGetter("deribit", newWindowLimiter(2, time.Second)), time.Now}
}

// Fetch adds up every listed option on the coin, settled in the coin or in USDC, and dates the result with the day it ran.
func (d *Deribit) Fetch(ctx context.Context, def Def, _ time.Time) ([]Obs, error) {
	kind, coin, err := kindCoin(ProviderDeribit, def.ProviderKey, "optoi", "optpcr")
	if err != nil {
		return nil, err
	}
	var usd, puts, calls float64
	for _, currency := range []string{coin, "USDC"} {
		body, err := d.g.get(ctx, d.BaseURL+"/api/v2/public/get_book_summary_by_currency?kind=option&currency="+url.QueryEscape(currency))
		if err != nil {
			return nil, fmt.Errorf("deribit: %w", err)
		}
		var resp struct {
			Result []struct {
				Name  string  `json:"instrument_name"`
				OI    float64 `json:"open_interest"`
				Index float64 `json:"estimated_delivery_price"`
			} `json:"result"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return nil, fmt.Errorf("deribit: decode: %v", err)
		}
		if len(resp.Result) == 0 {
			return nil, fmt.Errorf("deribit: no %s options in the answer", currency)
		}
		for _, r := range resp.Result {
			if !strings.HasPrefix(r.Name, coin+"-") && !strings.HasPrefix(r.Name, coin+"_USDC-") {
				continue
			}
			if r.OI > 0 && r.Index <= 0 {
				return nil, fmt.Errorf("deribit: %s has no index price", r.Name)
			}
			usd += r.OI * r.Index
			switch r.Name[len(r.Name)-2:] {
			case "-P":
				puts += r.OI
			case "-C":
				calls += r.OI
			default:
				return nil, fmt.Errorf("deribit: %s is neither a put nor a call", r.Name)
			}
		}
	}
	if calls == 0 || puts == 0 {
		return nil, fmt.Errorf("deribit %s: no open interest", def.ProviderKey)
	}
	v := usd
	if kind == "optpcr" {
		v = puts / calls
	}
	return []Obs{{d.now().UTC().Format("2006-01-02"), v}}, nil
}
