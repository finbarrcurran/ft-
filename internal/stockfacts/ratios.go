package stockfacts

import (
	"math"
	"sort"
)

// Point is one figure: the period it covers up to, the day it was first known, and the value.
type Point struct {
	End   string  `json:"end"`
	Filed string  `json:"filed"`
	Value float64 `json:"value"`
}

// Metric is one line on the page.
type Metric struct {
	Unit   string  `json:"unit"`
	Points []Point `json:"points"`
}

// Weekly is a price-based line: blank (nil) where a figure is missing, negative earnings make no sense, or the last report
// is too old.
type Weekly struct {
	Dates  []string              `json:"dates"`
	Values map[string][]*float64 `json:"values"`
}

// Sheet is everything the page shows for one company.
type Sheet struct {
	Filed        map[string]Metric `json:"filed"`
	Weekly       Weekly            `json:"weekly"`
	SharesSource string            `json:"sharesSource"`
	LastReport   string            `json:"lastReport"` // newest period end
	LastFiled    string            `json:"lastFiled"`
}

// staleDays: a company files every quarter, so a report older than this is no longer the latest one.
const staleDays = 200

func div(a, b float64) *float64 {
	if b == 0 {
		return nil
	}
	v := a / b
	return &v
}

// Build works out every line from the stored figures. closes are weekly, in today's share count.
func Build(facts []Fact, splits []Split, closes []Close) Sheet {
	counted, _ := shareCount(adjust(facts, realSplits(splits)))
	facts = adjust(facts, splits)
	assets := balances(facts, tagAssets)
	liab := liabilities(facts, assets)
	equity := balances(facts, tagEquity)
	curA, curL, inv := balances(facts, tagCurAssets), balances(facts, tagCurLiab), balances(facts, tagInventory)
	debt := debts(facts)
	rev, inc := trailing(facts, tagRevenue), trailing(facts, incomeTags(facts))
	epsQ := quarters(facts, tagEPS)
	eps := trailing(facts, tagEPS)
	divQ, capQ := quarters(facts, tagDividend), quarters(facts, tagCapex)
	shares, src := shareCount(facts)

	sh := Sheet{Filed: map[string]Metric{}, SharesSource: src}
	put := func(key, unit string, m map[string]span) { sh.Filed[key] = Metric{unit, known(m)} }
	put("assets", "usd", assets)
	put("liabilities", "usd", liab)
	put("debt", "usd", debt)
	put("equity", "usd", equity)
	put("shares", "shares", counted)
	put("eps", "usd_share", eps)
	put("eps_q", "usd_share", byEnd(epsQ))
	put("dividends", "usd_share", trailing(facts, tagDividend))
	put("dividends_q", "usd_share", byEnd(divQ))
	put("capex", "usd", trailing(facts, tagCapex))
	put("capex_q", "usd", byEnd(capQ))
	put("revenue", "usd", rev)
	put("net_income", "usd", inc)
	put("current_ratio", "ratio", ratio(curA, curL, 1))
	put("quick_ratio", "ratio", ratio(less(curA, inv), curL, 1))
	put("debt_to_assets", "%", ratio(debt, assets, 100))
	put("roe", "%", positive(ratio(inc, equity, 100), equity))
	put("roa", "%", ratio(inc, assets, 100))

	ends := known(assets)
	if n := len(ends); n > 0 {
		sh.LastReport, sh.LastFiled = ends[n-1].End, ends[n-1].Filed
	}
	counts := known(shares)
	sh.Weekly = Weekly{Values: map[string][]*float64{}}
	for _, c := range closes {
		sh.Weekly.Dates = append(sh.Weekly.Dates, c.Date)
		var mcap, pe, pb, ps, ey *float64
		if s := asOf(counts, c.Date); s != nil && days(s.End, c.Date) <= staleDays {
			v := s.Value * c.Value
			mcap = &v
		}
		if r := asOf(ends, c.Date); r != nil && days(r.End, c.Date) <= staleDays {
			// the figure for that same period, and only once it had been filed
			at := func(m map[string]span) *float64 {
				if s, ok := m[r.End]; ok && s.filed <= c.Date {
					return &s.v
				}
				return nil
			}
			if e := at(eps); e != nil {
				ey = div(100**e, c.Value)
				if *e > 0 {
					pe = div(c.Value, *e)
				}
			}
			if e := at(equity); e != nil && *e > 0 && mcap != nil {
				pb = div(*mcap, *e)
			}
			if e := at(rev); e != nil && *e > 0 && mcap != nil {
				ps = div(*mcap, *e)
			}
		}
		for k, v := range map[string]*float64{"market_cap": mcap, "pe": pe, "pb": pb, "ps": ps, "earnings_yield": ey} {
			sh.Weekly.Values[k] = append(sh.Weekly.Values[k], v)
		}
	}
	return sh
}

// incomeTags leaves out ProfitLoss, which includes the minority owners' share, for a company that still reports its own
// shareholders' profit: a gap there stays a blank (Freeport reports no such figure for the full year).
func incomeTags(facts []Fact) []string {
	newest, own := "", ""
	for _, f := range facts {
		newest = later(newest, f.Filed)
		if f.Tag == tagIncome[0] || f.Tag == tagIncome[1] {
			own = later(own, f.Filed)
		}
	}
	if own != "" && days(own, newest) <= staleDays {
		return tagIncome[:2]
	}
	return tagIncome
}

// realSplits drops the entries Yahoo adds for a spin-off (Modine, October 2026: 1.086). They restate the price, so the ratios
// need them, but no new shares were issued. A real split is a simple ratio: 4 for 1, 3 for 2, 21 for 20.
func realSplits(splits []Split) []Split {
	var out []Split
	for _, s := range splits {
		for q := 1.0; q <= 20; q++ {
			if x := s.Ratio * q; x >= 1 && math.Abs(x-math.Round(x)) < 1e-6 {
				out = append(out, s)
				break
			}
		}
	}
	return out
}

func byEnd(q []span) map[string]span {
	m := map[string]span{}
	for _, s := range q {
		m[s.end] = s
	}
	return m
}

// known lists figures in the order they became known: one per filing day (the newest period), and never an older period
// after a newer one.
func known(m map[string]span) []Point {
	l := make([]Point, 0, len(m))
	for _, s := range m {
		l = append(l, Point{s.end, s.filed, s.v})
	}
	sort.Slice(l, func(i, j int) bool {
		return l[i].Filed < l[j].Filed || (l[i].Filed == l[j].Filed && l[i].End > l[j].End)
	})
	out := []Point{}
	for _, p := range l {
		if n := len(out); n == 0 || (p.Filed > out[n-1].Filed && p.End > out[n-1].End) {
			out = append(out, p)
		}
	}
	return out
}

func asOf(l []Point, date string) *Point {
	i := sort.Search(len(l), func(i int) bool { return l[i].Filed > date })
	if i == 0 {
		return nil
	}
	return &l[i-1]
}

func ratio(a, b map[string]span, times float64) map[string]span {
	out := map[string]span{}
	for e, x := range a {
		if y, ok := b[e]; ok && y.v != 0 {
			out[e] = span{x.start, e, later(x.filed, y.filed), times * x.v / y.v}
		}
	}
	return out
}

func positive(m, base map[string]span) map[string]span {
	for e := range m {
		if base[e].v <= 0 {
			delete(m, e)
		}
	}
	return m
}

// less takes b from a; a company that reports no b for the period has none.
func less(a, b map[string]span) map[string]span {
	out := map[string]span{}
	for e, x := range a {
		if y, ok := b[e]; ok {
			x.v, x.filed = x.v-y.v, later(x.filed, y.filed)
		}
		out[e] = x
	}
	return out
}

// liabilities: as reported, else assets less all equity (some companies print no total).
func liabilities(facts []Fact, assets map[string]span) map[string]span {
	out := balances(facts, tagLiab)
	all := balances(facts, tagEquityAll)
	for e, a := range assets {
		if _, ok := out[e]; !ok {
			if q, ok := all[e]; ok {
				out[e] = span{"", e, later(a.filed, q.filed), a.v - q.v}
			}
		}
	}
	return out
}

// debts: long-term debt plus the part due within a year and short-term borrowing. Nothing without a long-term figure.
func debts(facts []Fact) map[string]span {
	long, cur := balances(facts, tagLongDebt), balances(facts, tagDebtCur)
	longCur, short, total := balances(facts, tagLongCur), balances(facts, tagShortDebt), balances(facts, tagDebtTotal)
	out := map[string]span{}
	add := func(s, x span) span { return span{"", s.end, later(s.filed, x.filed), s.v + x.v} }
	for e, s := range long {
		if x, ok := cur[e]; ok {
			s = add(s, x)
		} else {
			for _, m := range []map[string]span{longCur, short} {
				if x, ok := m[e]; ok {
					s = add(s, x)
				}
			}
		}
		out[e] = s
	}
	for e, s := range total {
		if _, ok := out[e]; !ok {
			if x, ok := short[e]; ok {
				s = add(s, x)
			}
			out[e] = s
		}
	}
	return out
}

// shareCount uses one source for the whole history: the count on the report's cover, else the balance sheet, else the
// average for the quarter. A source that stopped more than staleDays before the newest filing is passed over.
func shareCount(facts []Fact) (map[string]span, string) {
	newest := ""
	for _, f := range facts {
		newest = later(newest, f.Filed)
	}
	for i, tag := range tagSharesList {
		m := map[string]span{}
		last := ""
		for _, s := range pick(facts, []string{tag}) {
			if s.v <= 0 || (s.start != "" && days(s.start, s.end) > maxQuarter) {
				continue
			}
			m[s.end] = s
			last = later(last, s.end)
		}
		if last != "" && days(last, newest) <= staleDays {
			return m, []string{"cover of the report", "balance sheet", "average for the quarter"}[i]
		}
	}
	return map[string]span{}, ""
}
