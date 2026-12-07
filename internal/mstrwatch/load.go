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

// yahooClose returns the last daily close on or before asof (date, close).
func yahooClose(ctx context.Context, sym string, asof time.Time) (string, float64, error) {
	u := fmt.Sprintf("https://query1.finance.yahoo.com/v8/finance/chart/%s?range=3mo&interval=1d", sym)
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	req.Header.Set("User-Agent", "ft-mstr-watch/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode != 200 {
		return "", 0, fmt.Errorf("yahoo %s: HTTP %d", sym, resp.StatusCode)
	}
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
	if err := json.Unmarshal(body, &j); err != nil || len(j.Chart.Result) == 0 || len(j.Chart.Result[0].Indicators.Quote) == 0 {
		return "", 0, fmt.Errorf("yahoo %s: bad response", sym)
	}
	r := j.Chart.Result[0]
	var bd string
	var bc float64
	for i, ts := range r.Timestamp {
		d := time.Unix(ts, 0).UTC()
		c := r.Indicators.Quote[0].Close[i]
		if c == nil || d.After(asof.Add(24*time.Hour-time.Second)) {
			continue
		}
		bd, bc = d.Format("2006-01-02"), *c
	}
	if bc == 0 {
		return "", 0, fmt.Errorf("yahoo %s: no close on or before %s", sym, asof.Format("2006-01-02"))
	}
	return bd, bc, nil
}

// coinMetricsClose returns Coin Metrics' PriceUSD for the last UTC day on or
// before asof. It is the BTC source of record for the MSTR watch because the
// BTC cycle score (series layer, cm_btc_price_usd) uses the same series.
func coinMetricsClose(ctx context.Context, asof time.Time) (string, float64, error) {
	u := fmt.Sprintf("https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc&metrics=PriceUSD&frequency=1d&start_time=%s&end_time=%s",
		asof.AddDate(0, 0, -10).Format("2006-01-02"), asof.Format("2006-01-02"))
	req, _ := http.NewRequestWithContext(ctx, "GET", u, nil)
	req.Header.Set("User-Agent", "ft-mstr-watch/1.0")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", 0, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != 200 {
		return "", 0, fmt.Errorf("coinmetrics: HTTP %d", resp.StatusCode)
	}
	var j struct {
		Data []struct {
			Time     string `json:"time"`
			PriceUSD string `json:"PriceUSD"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &j); err != nil || len(j.Data) == 0 {
		return "", 0, fmt.Errorf("coinmetrics: bad response")
	}
	last := j.Data[len(j.Data)-1]
	v, err := strconv.ParseFloat(last.PriceUSD, 64)
	if err != nil || v <= 0 || len(last.Time) < 10 {
		return "", 0, fmt.Errorf("coinmetrics: bad value")
	}
	return last.Time[:10], v, nil
}

// FetchPrices gets the last close on or before asof for BTC, MSTR, STRC and
// EURUSD from Yahoo's chart API. A failed symbol stays zero (not found).
func FetchPrices(ctx context.Context, asof time.Time) (Prices, []string) {
	var p Prices
	var errs []string
	p.Source = "Yahoo chart API"
	// BTC: Coin Metrics daily close (UTC day) first; Yahoo only as a fallback.
	if d, c, err := coinMetricsClose(ctx, asof); err == nil {
		p.BTC, p.BTCDate, p.BTCSource = c, d, "Coin Metrics Community PriceUSD, UTC daily close"
	} else {
		errs = append(errs, err.Error()+" (falling back to Yahoo BTC-USD)")
	}
	for _, x := range []struct {
		sym  string
		v    *float64
		date *string
	}{{"BTC-USD", &p.BTC, &p.BTCDate}, {"MSTR", &p.MSTR, &p.MSTRDate}, {"STRC", &p.STRC, &p.STRCDate}, {"EURUSD=X", &p.EURUSD, &p.EURUSDDate}} {
		if x.sym == "BTC-USD" && p.BTC > 0 {
			continue
		}
		d, c, err := yahooClose(ctx, x.sym, asof)
		if err != nil {
			errs = append(errs, err.Error())
			continue
		}
		*x.v, *x.date = c, d
		if x.sym == "BTC-USD" {
			p.BTCSource = "Yahoo chart BTC-USD daily close (fallback)"
		}
	}
	return p, errs
}
