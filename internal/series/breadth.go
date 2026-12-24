package series

import (
	"context"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"
)

// ProviderBreadth counts how many of the tracked coins (basket_coins.json) move together (ITC Wave 4, W4-04). Only the
// daily counts are stored, never a series per coin. The highest close needs every coin's whole history, so each run
// downloads it all.
const ProviderBreadth = "coinmetrics_breadth"

const (
	breadthMin  = 30  // a date with fewer coins to count has no value
	breadthATH  = 200 // days of prices a coin needs before its fall from the high counts
	breadthSlip = 10  // a coin's n-day average may span this many days more than n
	breadthLate = 0.9 // a date with under this share of the coins priced the day before is a late feed: left out
)

// breadthDay is one date's counts. A nil value had too few coins.
type breadthDay struct {
	date                                             string
	coins, above50, above200, ratio, net, abs, below *float64
}

// breadthDays works the counts out from coin -> date -> values. Each date uses prices up to that date only.
func breadthDays(data map[string]map[string]coinDay, until map[string]string) []breadthDay {
	type tally struct{ priced, n50, up50, n200, up200, adv, dec, flat int }
	at := map[string]*tally{}
	falls := map[string][]float64{}
	for c, m := range data {
		ds := make([]string, 0, len(m))
		for d, v := range m {
			if v.price > 0 && (until[c] == "" || d <= until[c]) {
				ds = append(ds, d)
			}
		}
		sort.Strings(ds)
		px := make([]float64, len(ds))
		dn := make([]int, len(ds)) // day number
		cum := make([]float64, len(ds)+1)
		high := 0.0
		for i, d := range ds {
			px[i] = m[d].price
			t, _ := day(d)
			dn[i] = int(t.Unix() / 86400)
			cum[i+1] = cum[i] + px[i]
			high = math.Max(high, px[i])
			a := at[d]
			if a == nil {
				a = &tally{}
				at[d] = a
			}
			a.priced++
			mean := func(n int) (float64, bool) {
				if i+1 < n || dn[i]-dn[i+1-n] > n-1+breadthSlip {
					return 0, false
				}
				return (cum[i+1] - cum[i+1-n]) / float64(n), true
			}
			if v, ok := mean(50); ok {
				a.n50++
				if px[i] > v {
					a.up50++
				}
			}
			if v, ok := mean(200); ok {
				a.n200++
				if px[i] > v {
					a.up200++
				}
			}
			if i > 0 && dn[i] == dn[i-1]+1 {
				switch {
				case px[i] > px[i-1]:
					a.adv++
				case px[i] < px[i-1]:
					a.dec++
				default:
					a.flat++
				}
			}
			if i+1 >= breadthATH {
				falls[d] = append(falls[d], (px[i]/high-1)*100)
			}
		}
	}
	dates := make([]string, 0, len(at))
	for d := range at {
		dates = append(dates, d)
	}
	sort.Strings(dates)
	val := func(v float64) *float64 { return &v }
	var out []breadthDay
	before := 0
	for _, d := range dates {
		a := at[d]
		late := float64(a.priced) < breadthLate*float64(before)
		before = a.priced
		if late {
			continue
		}
		r := breadthDay{date: d}
		if a.priced >= breadthMin {
			r.coins = val(float64(a.priced))
		}
		if a.n50 >= breadthMin {
			r.above50 = val(100 * float64(a.up50) / float64(a.n50))
		}
		if a.n200 >= breadthMin {
			r.above200 = val(100 * float64(a.up200) / float64(a.n200))
		}
		if n := a.adv + a.dec + a.flat; n >= breadthMin {
			net := float64(a.adv - a.dec)
			r.net, r.abs = val(net), val(100*math.Abs(net)/float64(n))
			if a.dec > 0 {
				r.ratio = val(float64(a.adv) / float64(a.dec))
			}
		}
		if f := falls[d]; len(f) >= breadthMin {
			r.below = val(middle("median", 1)(f))
		}
		out = append(out, r)
	}
	return out
}

// Breadth is the fetcher behind the bd_* series. All of them come from one download, kept for a few minutes.
type Breadth struct {
	cm   *CoinMetrics
	mu   sync.Mutex
	at   time.Time
	days []breadthDay
}

func NewBreadth(cm *CoinMetrics) *Breadth { return &Breadth{cm: cm} }

func (b *Breadth) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	pick := map[string]func(breadthDay) *float64{
		"coins":    func(d breadthDay) *float64 { return d.coins },
		"above50":  func(d breadthDay) *float64 { return d.above50 },
		"above200": func(d breadthDay) *float64 { return d.above200 },
		"ratio":    func(d breadthDay) *float64 { return d.ratio },
		"net":      func(d breadthDay) *float64 { return d.net },
		"abs":      func(d breadthDay) *float64 { return d.abs },
		"below":    func(d breadthDay) *float64 { return d.below },
	}[def.ProviderKey]
	if pick == nil {
		return nil, fmt.Errorf("breadth: unknown provider_key %q", def.ProviderKey)
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.days == nil || time.Since(b.at) > 10*time.Minute {
		list, err := loadBasket()
		if err != nil {
			return nil, fmt.Errorf("breadth: coin list: %v", err)
		}
		data, err := b.cm.coinDays(ctx, list.Coins, time.Time{})
		if err != nil {
			return nil, fmt.Errorf("breadth: %w", err)
		}
		b.days, b.at = breadthDays(data, list.Until), time.Now()
	}
	var out []Obs
	for _, d := range b.days {
		if v := pick(d); v != nil {
			out = append(out, Obs{d.date, *v})
		}
	}
	return result("breadth", def.ProviderKey, out, since)
}
