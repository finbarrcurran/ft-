package mstrwatch

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var fileRe = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})_8-K_(\d{10}-\d{2}-\d{6})`)

// docURLs maps accession (with dashes) to the primary document URL, from a
// data.sec.gov submissions JSON.
func docURLs(submissionsPath string) map[string]string {
	out := map[string]string{}
	b, err := os.ReadFile(submissionsPath)
	if err != nil {
		return out
	}
	var s struct {
		Filings struct {
			Recent struct {
				Acc []string `json:"accessionNumber"`
				Doc []string `json:"primaryDocument"`
			} `json:"recent"`
		} `json:"filings"`
	}
	if json.Unmarshal(b, &s) != nil {
		return out
	}
	for i, a := range s.Filings.Recent.Acc {
		if i < len(s.Filings.Recent.Doc) {
			out[a] = "https://www.sec.gov/Archives/edgar/data/1050446/" + strings.ReplaceAll(a, "-", "") + "/" + s.Filings.Recent.Doc[i]
		}
	}
	return out
}

// LoadWeeklies parses every <date>_8-K_<accession>.htm in dir. submissions is
// an optional data.sec.gov submissions JSON used to build source links.
// It returns the weeklies that had any weekly section, and the number of 8-K
// files seen.
func LoadWeeklies(dir, submissionsPath string) (ws []Weekly, files int, err error) {
	urls := docURLs(submissionsPath)
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, 0, err
	}
	for _, e := range ents {
		m := fileRe.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		files++
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return nil, files, err
		}
		w, ok := ParseWeekly(HTMLToText(b))
		if !ok {
			continue
		}
		w.Filed, _ = time.Parse("2006-01-02", m[1])
		w.Accession = m[2]
		w.URL = urls[m[2]]
		if w.URL == "" {
			w.URL = "https://www.sec.gov/Archives/edgar/data/1050446/" + strings.ReplaceAll(m[2], "-", "") + "/ (document name not in the submissions file)"
		}
		ws = append(ws, w)
	}
	SortWeeklies(ws)
	return ws, files, nil
}

// ParsePricesJSON reads {"BTC":..,"MSTR":..,"STRC":..,"EURUSD":..,"dates":{...},"source":"..."}.
func ParsePricesJSON(b []byte) (Prices, error) {
	var in struct {
		BTC, MSTR, STRC, EURUSD float64
		Dates                   map[string]string `json:"dates"`
		Source                  string            `json:"source"`
	}
	if err := json.Unmarshal(b, &in); err != nil {
		return Prices{}, err
	}
	return Prices{BTC: in.BTC, MSTR: in.MSTR, STRC: in.STRC, EURUSD: in.EURUSD,
		BTCDate: in.Dates["BTC"], MSTRDate: in.Dates["MSTR"], STRCDate: in.Dates["STRC"], EURUSDDate: in.Dates["EURUSD"], Source: in.Source}, nil
}

// closes is a daily close series keyed by date (YYYY-MM-DD).
type closes map[string]float64

// at returns the last close on or before d, no older than 10 days.
func (c closes) at(d time.Time) (string, float64) {
	for i := 0; i <= 10; i++ {
		k := d.AddDate(0, 0, -i).Format("2006-01-02")
		if v := c[k]; v > 0 {
			return k, v
		}
	}
	return "", 0
}

// PriceBook is the price history behind the current table and the charts.
type PriceBook struct {
	CoinMetrics, YahooBTC, MSTR, STRC, EURUSD closes
}

// At returns the prices for one as-of date. BTC is Coin Metrics' UTC daily
// close, with Yahoo only as a fallback.
func (b PriceBook) At(asof time.Time) Prices {
	p := Prices{Source: "Yahoo chart API"}
	if d, v := b.CoinMetrics.at(asof); v > 0 {
		p.BTC, p.BTCDate, p.BTCSource = v, d, "Coin Metrics Community PriceUSD, UTC daily close"
	} else if d, v := b.YahooBTC.at(asof); v > 0 {
		p.BTC, p.BTCDate, p.BTCSource = v, d, "Yahoo chart BTC-USD daily close (fallback)"
	}
	p.MSTRDate, p.MSTR = b.MSTR.at(asof)
	p.STRCDate, p.STRC = b.STRC.at(asof)
	p.EURUSDDate, p.EURUSD = b.EURUSD.at(asof)
	return p
}

const priceStart = "2025-05-01"

func getJSON(ctx context.Context, u string, out any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "ft-mstr-watch/1.0")
	client := &http.Client{Timeout: 30 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(out)
}

func yahooCloses(ctx context.Context, sym string, now time.Time) (closes, error) {
	start, _ := time.Parse("2006-01-02", priceStart)
	u := fmt.Sprintf("https://query1.finance.yahoo.com/v8/finance/chart/%s?period1=%d&period2=%d&interval=1d", sym, start.Unix(), now.Unix())
	var j struct {
		Chart struct {
			Result []struct {
				Timestamp  []int64 `json:"timestamp"`
				Indicators struct {
					Quote []struct {
						Close []*float64 `json:"close"`
					} `json:"quote"`
				} `json:"indicators"`
			} `json:"result"`
		} `json:"chart"`
	}
	if err := getJSON(ctx, u, &j); err != nil {
		return nil, fmt.Errorf("yahoo %s: %w", sym, err)
	}
	if len(j.Chart.Result) == 0 || len(j.Chart.Result[0].Indicators.Quote) == 0 {
		return nil, fmt.Errorf("yahoo %s: bad response", sym)
	}
	r, out := j.Chart.Result[0], closes{}
	cl := r.Indicators.Quote[0].Close
	for i, ts := range r.Timestamp {
		if i < len(cl) && cl[i] != nil {
			out[time.Unix(ts, 0).UTC().Format("2006-01-02")] = *cl[i]
		}
	}
	return out, nil
}

// coinMetricsCloses is the BTC source of record for the MSTR watch because the
// BTC cycle score (series layer, cm_btc_price_usd) uses the same series.
func coinMetricsCloses(ctx context.Context, now time.Time) (closes, error) {
	u := fmt.Sprintf("https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=PriceUSD&frequency=1d&page_size=10000&start_time=%s&end_time=%s",
		priceStart, now.UTC().Format("2006-01-02"))
	var j struct {
		Data []struct {
			Time     string `json:"time"`
			PriceUSD string `json:"PriceUSD"`
		} `json:"data"`
	}
	if err := getJSON(ctx, u, &j); err != nil {
		return nil, fmt.Errorf("coinmetrics: %w", err)
	}
	out := closes{}
	for _, d := range j.Data {
		if v, err := strconv.ParseFloat(d.PriceUSD, 64); err == nil && v > 0 && len(d.Time) >= 10 {
			out[d.Time[:10]] = v
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("coinmetrics: no values")
	}
	return out, nil
}

// FetchPriceBook loads daily closes since priceStart. A failed series stays
// empty (not found).
func FetchPriceBook(ctx context.Context, now time.Time) (PriceBook, []string) {
	var b PriceBook
	var errs []string
	var err error
	if b.CoinMetrics, err = coinMetricsCloses(ctx, now); err != nil {
		errs = append(errs, err.Error()+" (falling back to Yahoo BTC-USD)")
	}
	for _, x := range []struct {
		sym string
		dst *closes
	}{{"BTC-USD", &b.YahooBTC}, {"MSTR", &b.MSTR}, {"STRC", &b.STRC}, {"EURUSD=X", &b.EURUSD}} {
		if *x.dst, err = yahooCloses(ctx, x.sym, now); err != nil {
			errs = append(errs, err.Error())
		}
	}
	return b, errs
}

// FetchPrices gets the prices for one as-of date.
func FetchPrices(ctx context.Context, asof time.Time) (Prices, []string) {
	b, errs := FetchPriceBook(ctx, time.Now())
	return b.At(asof), errs
}
