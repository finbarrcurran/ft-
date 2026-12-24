// Package stockfacts keeps company figures as first filed with the SEC (ITC Wave 5, W5-03) and works out the ratios on the
// stock detail page. Context only: nothing here feeds a score, a thesis or the composite.
//
// No look-ahead: every figure carries the day it was first filed and is used from that day on. A figure that a later filing
// restated keeps its first value. A missing quarter leaves a blank.
package stockfacts

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Fact is one tagged value. Start is "" for a balance on one day.
type Fact struct {
	Tag, Start, End string
	Value           float64
	Filed           string
}

// Split is a share split: Ratio new shares for one old share.
type Split struct {
	Date  string
	Ratio float64
}

// Close is the last close of a week, in today's share count.
type Close struct {
	Date  string
	Value float64
}

// The tags read, in order of preference where several mean the same thing.
var (
	tagRevenue    = []string{"Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenuesNetOfInterestExpense"}
	tagIncome     = []string{"NetIncomeLoss", "NetIncomeLossAvailableToCommonStockholdersBasic", "ProfitLoss"}
	tagEPS        = []string{"EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"}
	tagDividend   = []string{"CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"}
	tagCapex      = []string{"PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets", "PaymentsToAcquireOtherPropertyPlantAndEquipment"}
	tagAssets     = []string{"Assets"}
	tagLiab       = []string{"Liabilities"}
	tagEquity     = []string{"StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"}
	tagEquityAll  = []string{"StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "StockholdersEquity"}
	tagCurAssets  = []string{"AssetsCurrent"}
	tagCurLiab    = []string{"LiabilitiesCurrent"}
	tagInventory  = []string{"InventoryNet"}
	tagLongDebt   = []string{"LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations", "LongTermNotesPayable"}
	tagDebtCur    = []string{"DebtCurrent", "NotesPayableCurrent"}
	tagLongCur    = []string{"LongTermDebtCurrent"}
	tagShortDebt  = []string{"CommercialPaper", "ShortTermBorrowings"}
	tagDebtTotal  = []string{"LongTermDebt"} // includes the part due within a year
	tagSharesList = []string{tagCover, "CommonStockSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"}
)

const tagCover = "EntityCommonStockSharesOutstanding"

func wantedTags() map[string]bool {
	m := map[string]bool{}
	for _, l := range [][]string{tagRevenue, tagIncome, tagEPS, tagDividend, tagCapex, tagAssets, tagLiab, tagEquity, tagEquityAll, tagCurAssets,
		tagCurLiab, tagInventory, tagLongDebt, tagDebtCur, tagLongCur, tagShortDebt, tagDebtTotal, tagSharesList} {
		for _, t := range l {
			m[t] = true
		}
	}
	return m
}

type companyFacts struct {
	Name  string `json:"entityName"`
	Facts map[string]map[string]struct {
		Units map[string][]struct {
			Start string   `json:"start"`
			End   string   `json:"end"`
			Val   *float64 `json:"val"`
			Form  string   `json:"form"`
			Filed string   `json:"filed"`
		} `json:"units"`
	} `json:"facts"`
}

// Parse reads the SEC company facts document: the wanted tags, US dollar and share units, annual and quarterly reports only,
// each period as first filed. ErrNotUS means the company files no US annual or quarterly report with these figures.
func Parse(body []byte) (string, []Fact, error) {
	var c companyFacts
	if err := json.Unmarshal(body, &c); err != nil {
		return "", nil, fmt.Errorf("company facts: decode: %v", err)
	}
	want := wantedTags()
	first := map[string]Fact{}
	has := map[string]bool{}
	for _, tax := range []string{"us-gaap", "dei"} {
		for tag, f := range c.Facts[tax] {
			if !want[tag] {
				continue
			}
			for _, unit := range []string{"USD", "USD/shares", "shares"} {
				for _, x := range f.Units[unit] {
					if x.Val == nil || x.End == "" || x.Filed == "" || !strings.HasPrefix(x.Form, "10-") {
						continue
					}
					has[tag] = true
					k := tag + "|" + x.Start + "|" + x.End
					if old, ok := first[k]; !ok || x.Filed < old.Filed {
						first[k] = Fact{Tag: tag, Start: x.Start, End: x.End, Value: *x.Val, Filed: x.Filed}
					}
				}
			}
		}
	}
	if !anyOf(has, tagRevenue) || !anyOf(has, tagEPS) || !has["Assets"] {
		return c.Name, nil, ErrNotUS
	}
	out := make([]Fact, 0, len(first))
	for _, f := range first {
		out = append(out, f)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		return a.Tag+a.End+a.Start < b.Tag+b.End+b.Start
	})
	return c.Name, out, nil
}

func anyOf(has map[string]bool, tags []string) bool {
	for _, t := range tags {
		if has[t] {
			return true
		}
	}
	return false
}

func day(s string) time.Time { t, _ := time.Parse("2006-01-02", s); return t }

func days(a, b string) int { return int(day(b).Sub(day(a)).Hours() / 24) }

func later(a, b string) string {
	if a > b {
		return a
	}
	return b
}

// span is a value over a period, known from Filed.
type span struct {
	start, end, filed string
	v                 float64
}

// pick merges several tags: for each period the value filed first; on the same day the tag named first.
func pick(facts []Fact, tags []string) map[string]span {
	out, rank := map[string]span{}, map[string]int{}
	for r, tag := range tags {
		for _, f := range facts {
			if f.Tag != tag {
				continue
			}
			k := f.Start + "|" + f.End
			if old, ok := out[k]; !ok || f.Filed < old.filed || (f.Filed == old.filed && r < rank[k]) {
				out[k], rank[k] = span{f.Start, f.End, f.Filed, f.Value}, r
			}
		}
	}
	return out
}

// balances gives the balance on each period end.
func balances(facts []Fact, tags []string) map[string]span {
	out := map[string]span{}
	for _, s := range pick(facts, tags) {
		if s.start == "" {
			out[s.end] = s
		}
	}
	return out
}

const minQuarter, maxQuarter = 75, 120 // a quarter is 12 to 17 weeks

// quarters splits reported periods into single quarters. A quarter reported on its own is taken as it is; otherwise it is
// the year to date less the year to date one quarter earlier (the fourth quarter is the year less nine months).
func quarters(facts []Fact, tags []string) []span {
	var all []span
	for _, s := range pick(facts, tags) {
		if s.start != "" {
			all = append(all, s)
		}
	}
	sort.Slice(all, func(i, j int) bool { return all[i].start+all[i].end < all[j].start+all[j].end })
	q := map[string]span{}
	take := func(s span) { // the earliest filed wins; on the same day the one taken first
		if old, ok := q[s.end]; !ok || s.filed < old.filed {
			q[s.end] = s
		}
	}
	for _, s := range all {
		if n := days(s.start, s.end) + 1; n >= minQuarter && n <= maxQuarter {
			take(s)
		}
	}
	for i, short := range all {
		for _, long := range all[i+1:] {
			if long.start != short.start {
				break
			}
			if n := days(short.end, long.end); n >= minQuarter && n <= maxQuarter {
				take(span{day(short.end).AddDate(0, 0, 1).Format("2006-01-02"), long.end, later(long.filed, short.filed), long.v - short.v})
			}
		}
	}
	out := make([]span, 0, len(q))
	for _, s := range q {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].end < out[j].end })
	return out
}

// trailing gives the last four quarters by the end of the last one. Each tag is worked out on its own first, because two tags
// can mean different things (Oracle reports total revenue and revenue from contracts); a company that changed tag within the
// year is summed across tags. The sum filed first wins; on the same day the tag named first.
func trailing(facts []Fact, tags []string) map[string]span {
	out := map[string]span{}
	for _, tag := range tags {
		for e, s := range fourQuarters(facts, []string{tag}) {
			if old, ok := out[e]; !ok || s.filed < old.filed {
				out[e] = s
			}
		}
	}
	for e, s := range fourQuarters(facts, tags) {
		if _, ok := out[e]; !ok {
			out[e] = s
		}
	}
	return out
}

func isYear(n int) bool { return n > 350 && n < 380 }

// fourQuarters is the reported figure for the twelve months where there is one, else four quarters in a row added up. A gap
// gives nothing.
func fourQuarters(facts []Fact, tags []string) map[string]span {
	q := quarters(facts, tags)
	out := map[string]span{}
	for i := 3; i < len(q); i++ {
		s := span{start: q[i-3].start, end: q[i].end}
		ok := true
		for j := i - 3; j <= i; j++ {
			if j > i-3 {
				if gap := days(q[j-1].end, q[j].start); gap < -6 || gap > 8 {
					ok = false
				}
			}
			s.v += q[j].v
			s.filed = later(s.filed, q[j].filed)
		}
		if ok && isYear(days(s.start, s.end)) {
			out[s.end] = s
		}
	}
	for _, s := range pick(facts, tags) {
		if s.start != "" && isYear(days(s.start, s.end)) {
			if old, ok := out[s.end]; !ok || s.filed <= old.filed {
				out[s.end] = s
			}
		}
	}
	return out
}

// onToday restates per-share (times < 0) or share-count (times > 0) figures in today's share count: a split after the filing
// day had not been counted in the figure.
func onToday(v float64, filed string, splits []Split, times int) float64 {
	for _, s := range splits {
		if s.Date > filed && s.Ratio > 0 {
			if times > 0 {
				v *= s.Ratio
			} else {
				v /= s.Ratio
			}
		}
	}
	return v
}

func adjust(facts []Fact, splits []Split) []Fact {
	per, count := map[string]bool{}, map[string]bool{}
	for _, t := range append(append([]string{}, tagEPS...), tagDividend...) {
		per[t] = true
	}
	for _, t := range tagSharesList {
		count[t] = true
	}
	out := append([]Fact{}, facts...)
	for i, f := range out {
		if per[f.Tag] {
			out[i].Value = onToday(f.Value, f.Filed, splits, -1)
		} else if count[f.Tag] {
			out[i].Value = onToday(f.Value, f.Filed, splits, 1)
		}
	}
	return out
}
