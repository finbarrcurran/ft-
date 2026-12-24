package series

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ProviderBasket adds up the market caps of the coins in basket_coins.json (ITC Wave 1, W1-08). It has its own nightly
// slot (01:20 UTC, RunBasket); the 00:45 job leaves it out. Only the daily totals are stored, never a series per coin.
const ProviderBasket = "coinmetrics_basket"

//go:embed basket_coins.json
var basketJSON []byte

type basketList struct {
	Coins []string          `json:"coins"`
	Until map[string]string `json:"until"`
}

func loadBasket() (basketList, error) {
	var b basketList
	err := json.Unmarshal(basketJSON, &b)
	if err == nil && len(b.Coins) == 0 {
		err = fmt.Errorf("no coins")
	}
	return b, err
}

const (
	altTop      = 50 // the altcoin index looks at this many coins by market cap, BTC aside
	altMin      = 30 // and needs this many with a 90-day return
	altDays     = 90
	holdDays    = 7    // a large coin with no data holds the day back this long, then the basket goes on without it
	holdShare   = 0.01 // large = over 1% of the last total
	basketReach = altDays + holdDays + 3
)

type coinDay struct{ cap, price float64 }

// basketDay is one day's results. alt is nil when too few coins have a 90-day return.
type basketDay struct {
	date                  string
	total, btcPct, ethPct float64
	alt                   *float64
	coins                 int
}

// basketDays works the totals out from coin -> date -> values. A day needs BTC, and is left out while any coin that made
// up over 1% of the last total has been missing for 7 days or less, so a late or broken feed never looks like a fall.
// Each day uses data up to that day only.
func basketDays(data map[string]map[string]coinDay, until map[string]string) []basketDay {
	dates := make([]string, 0, len(data["btc"]))
	for d := range data["btc"] {
		dates = append(dates, d)
	}
	sort.Strings(dates)
	coins := make([]string, 0, len(data)) // a fixed order, so a rerun gives the same sum to the last digit
	for c := range data {
		coins = append(coins, c)
	}
	sort.Strings(coins)
	seen := map[string]string{} // coin -> last day it had a market cap
	last := map[string]float64{}
	lastTotal := 0.0
	back := func(d string, n int) string {
		t, _ := day(d)
		return t.AddDate(0, 0, -n).Format("2006-01-02")
	}
	var out []basketDay
	for _, d := range dates {
		caps := map[string]float64{}
		total := 0.0
		for _, c := range coins {
			if v := data[c][d].cap; v > 0 && (until[c] == "" || d <= until[c]) {
				caps[c] = v
				total += v
				seen[c] = d
			}
		}
		if caps["btc"] == 0 {
			continue
		}
		hold := false
		for c, v := range last {
			if caps[c] == 0 && v > holdShare*lastTotal && (until[c] == "" || d <= until[c]) && seen[c] >= back(d, holdDays) {
				hold = true
			}
		}
		if hold {
			continue
		}
		last, lastTotal = caps, total
		r := basketDay{date: d, total: total, btcPct: 100 * caps["btc"] / total, ethPct: 100 * caps["eth"] / total, coins: len(caps)}
		r.alt = altIndex(data, caps, d, back(d, altDays))
		out = append(out, r)
	}
	return out
}

// altIndex: percent of the 50 largest coins that day (BTC aside) whose price gain since from beats BTC's.
func altIndex(data map[string]map[string]coinDay, caps map[string]float64, d, from string) *float64 {
	ret := func(c string) (float64, bool) {
		a, b := data[c][from].price, data[c][d].price
		return b / a, a > 0 && b > 0
	}
	btc, ok := ret("btc")
	if !ok {
		return nil
	}
	alts := make([]string, 0, len(caps))
	for c := range caps {
		if c != "btc" {
			alts = append(alts, c)
		}
	}
	sort.Slice(alts, func(i, j int) bool {
		if caps[alts[i]] != caps[alts[j]] {
			return caps[alts[i]] > caps[alts[j]]
		}
		return alts[i] < alts[j]
	})
	if len(alts) > altTop {
		alts = alts[:altTop]
	}
	n, beat := 0, 0
	for _, c := range alts {
		if r, ok := ret(c); ok {
			n++
			if r > btc {
				beat++
			}
		}
	}
	if n < altMin {
		return nil
	}
	v := 100 * float64(beat) / float64(n)
	return &v
}

// Basket is the fetcher behind the bk_* series. All of them come from one download, kept for a few minutes.
type Basket struct {
	cm    *CoinMetrics
	mu    sync.Mutex
	since string
	at    time.Time
	days  []basketDay
}

func NewBasket(cm *CoinMetrics) *Basket { return &Basket{cm: cm} }

func (b *Basket) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	pick := map[string]func(basketDay) (float64, bool){
		"total":     func(d basketDay) (float64, bool) { return d.total, true },
		"btc_share": func(d basketDay) (float64, bool) { return d.btcPct, true },
		"eth_share": func(d basketDay) (float64, bool) { return d.ethPct, true },
		"coins":     func(d basketDay) (float64, bool) { return float64(d.coins), true },
		"alt_index": func(d basketDay) (float64, bool) {
			if d.alt == nil {
				return 0, false
			}
			return *d.alt, true
		},
	}[def.ProviderKey]
	if pick == nil {
		return nil, fmt.Errorf("basket: unknown provider_key %q", def.ProviderKey)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	from := ""
	if !since.IsZero() {
		from = since.Format("2006-01-02")
	}
	if b.days == nil || b.since != from || time.Since(b.at) > 10*time.Minute {
		list, err := loadBasket()
		if err != nil {
			return nil, fmt.Errorf("basket: coin list: %v", err)
		}
		start := since
		if !since.IsZero() {
			start = since.AddDate(0, 0, -basketReach)
		}
		data, err := b.cm.coinDays(ctx, list.Coins, start)
		if err != nil {
			return nil, fmt.Errorf("basket: %w", err)
		}
		b.days, b.since, b.at = basketDays(data, list.Until), from, time.Now()
	}
	var out []Obs
	for _, d := range b.days {
		if v, ok := pick(d); ok && d.date >= from {
			out = append(out, Obs{Date: d.date, Value: v})
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("basket %s: no observations", def.ProviderKey)
	}
	return out, nil
}

// coinDays reads market cap and price for many coins at once.
func (c *CoinMetrics) coinDays(ctx context.Context, coins []string, since time.Time) (map[string]map[string]coinDay, error) {
	q := url.Values{}
	q.Set("assets", strings.Join(coins, ","))
	q.Set("metrics", "CapMrktCurUSD,PriceUSD")
	q.Set("frequency", "1d")
	q.Set("page_size", "10000")
	if !since.IsZero() {
		q.Set("start_time", since.Format("2006-01-02"))
	}
	out := map[string]map[string]coinDay{}
	next := c.BaseURL + "/timeseries/asset-metrics?" + q.Encode()
	for page := 0; next != ""; page++ {
		if page == 60 { // a full history is about 20 pages; half a history would be wrong totals
			return nil, fmt.Errorf("coinmetrics: more than %d pages", page)
		}
		body, err := c.g.get(ctx, next)
		if err != nil {
			return nil, err
		}
		var resp struct {
			Data []struct {
				Asset string `json:"asset"`
				Time  string `json:"time"`
				Cap   string `json:"CapMrktCurUSD"`
				Price string `json:"PriceUSD"`
			} `json:"data"`
			NextPageURL string `json:"next_page_url"`
		}
		if err := json.Unmarshal(body, &resp); err != nil {
			return nil, fmt.Errorf("coinmetrics: decode: %v", err)
		}
		for _, r := range resp.Data {
			if len(r.Time) < 10 {
				continue
			}
			if out[r.Asset] == nil {
				out[r.Asset] = map[string]coinDay{}
			}
			mc, _ := strconv.ParseFloat(r.Cap, 64) // absent = 0 = no value
			px, _ := strconv.ParseFloat(r.Price, 64)
			out[r.Asset][r.Time[:10]] = coinDay{mc, px}
		}
		next = resp.NextPageURL
	}
	return out, nil
}

// RunBasket is the 01:20 UTC job: the tracked-coin totals and what is derived from them. Does nothing while the shadow
// switch is off, and never touches the composite's tables.
func (r *Runner) RunBasket(ctx context.Context) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("basket job panic: %v", p)
		}
	}()
	if !r.Enabled(ctx) {
		return nil
	}
	defs, err := r.LoadDefs(ctx)
	if err != nil {
		return err
	}
	var ids []string
	for _, d := range defs {
		if d.Provider == ProviderBasket && d.Enabled {
			ids = append(ids, d.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	t := time.Now()
	res, err := r.Refresh(ctx, Options{Only: ids})
	failed := 0
	for _, x := range res {
		if x.Err != "" {
			failed++
		}
	}
	slog.Info("series: tracked-coin job", "series", len(res), "failed", failed, "seconds", int(time.Since(t).Seconds()))
	return err
}
