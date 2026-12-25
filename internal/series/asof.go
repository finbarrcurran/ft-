package series

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Building blocks of the risk dashboards (ITC Wave 3). A dashboard input is first put on one weekly calendar as it would
// have been KNOWN each Friday, so a month's figure is not used before it was published. FT stores today's revised data,
// not the first print, so the history still flatters the record; the cards say so.

// knownOn is the first day an observation dated d may be used. delay: "none" (the same day), "day" (the next day), "week" (7 days on), "month"
// (one month after the month d falls in has ended), "month_end" (the day after that month ended), "quarter" (3 months on).
func knownOn(d, delay string) (string, error) {
	t, err := day(d)
	if err != nil {
		return "", err
	}
	first := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
	switch delay {
	case "none":
	case "day":
		t = t.AddDate(0, 0, 1)
	case "week":
		t = t.AddDate(0, 0, 7)
	case "month":
		t = first.AddDate(0, 2, -1)
	case "month_end":
		t = first.AddDate(0, 1, 0)
	case "quarter":
		t = t.AddDate(0, 3, 0)
	default:
		return "", fmt.Errorf("unknown delay %q", delay)
	}
	return t.Format("2006-01-02"), nil
}

// asOf gives, for each date in grid, the newest observation known by then. A date where that observation is more than
// maxAge days old gives nothing: the input counts as missing.
func asOf(a []Obs, grid []string, delay string, maxAge int) ([]Obs, error) {
	known := make([]string, len(a))
	for i, o := range a {
		k, err := knownOn(o.Date, delay)
		if err != nil {
			return nil, err
		}
		known[i] = k
	}
	var out []Obs
	j := -1
	for _, g := range grid {
		for j+1 < len(a) && known[j+1] <= g {
			j++
		}
		if j < 0 {
			continue
		}
		gt, err := day(g)
		if err != nil {
			return nil, err
		}
		at, _ := day(a[j].Date)
		if int(gt.Sub(at).Hours()/24) <= maxAge {
			out = append(out, Obs{g, a[j].Value})
		}
	}
	return out, nil
}

// fridays lists every Friday from the first date to the day before today.
func fridays(first string, today time.Time) []string {
	t, err := day(first)
	if err != nil {
		return nil
	}
	for t.Weekday() != time.Friday {
		t = t.AddDate(0, 0, 1)
	}
	var out []string
	for ; t.Format("2006-01-02") < today.Format("2006-01-02"); t = t.AddDate(0, 0, 7) {
		out = append(out, t.Format("2006-01-02"))
	}
	return out
}

// monthEnds lists every last day of a month from the first date to the day before today.
func monthEnds(first string, today time.Time) []string {
	t, err := day(first)
	if err != nil {
		return nil
	}
	var out []string
	for m := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC); ; {
		m = m.AddDate(0, 1, 0)
		e := m.AddDate(0, 0, -1).Format("2006-01-02")
		if e >= today.Format("2006-01-02") {
			return out
		}
		out = append(out, e)
	}
}

// monthMeans averages each month's observations, dated the 1st.
func monthMeans(a []Obs) []Obs {
	var out []Obs
	n := 0.0
	for _, o := range a {
		m := o.Date[:7] + "-01"
		if len(out) == 0 || out[len(out)-1].Date != m {
			out = append(out, Obs{m, 0})
			n = 0
		}
		n++
		l := &out[len(out)-1]
		l.Value += (o.Value - l.Value) / n
	}
	return out
}

// shape turns raw observations into the figure a dashboard reads. Each result uses its own and earlier observations only.
//
//	level            as it is
//	yoy              percent change on a year earlier
//	change_12m       difference from a year earlier
//	avg_change_3m    average monthly change over the last 3 months
//	yoy_4w           4-week average, percent change on 52 weeks earlier
//	change_13w       difference from 91 days earlier
//	change_13w_pct   percent change on 91 days earlier
//	below_zero_18m   how many of the last 18 months had a monthly average below zero
func shape(a []Obs, form string) ([]Obs, error) {
	switch form {
	case "level":
		return a, nil
	case "yoy":
		return lookback(a, "pct", func(d time.Time) time.Time { return d.AddDate(-1, 0, 0) }, 10), nil
	case "change_12m":
		return lookback(a, "abs", func(d time.Time) time.Time { return d.AddDate(-1, 0, 0) }, 10), nil
	case "avg_change_3m":
		out := lookback(a, "abs", func(d time.Time) time.Time { return d.AddDate(0, -3, 0) }, 10)
		for i := range out {
			out[i].Value /= 3
		}
		return out, nil
	case "yoy_4w":
		m, err := Derive(DeriveSpec{Op: "rolling_mean", Inputs: []string{"x"}, N: 4}, map[string][]Obs{"x": a})
		if err != nil {
			return nil, err
		}
		return lookback(m, "pct", func(d time.Time) time.Time { return d.AddDate(0, 0, -364) }, 6), nil
	case "change_13w", "change_13w_pct":
		mode := "abs"
		if form == "change_13w_pct" {
			mode = "pct"
		}
		return lookback(a, mode, func(d time.Time) time.Time { return d.AddDate(0, 0, -91) }, 7), nil
	case "below_zero_18m":
		m := monthMeans(a)
		var out []Obs
		for i := 17; i < len(m); i++ {
			from, _ := day(m[i].Date)
			if m[i-17].Date != from.AddDate(0, -17, 0).Format("2006-01-02") {
				continue // a month is missing
			}
			n := 0.0
			for _, x := range m[i-17 : i+1] {
				if x.Value < 0 {
					n++
				}
			}
			out = append(out, Obs{m[i].Date, n})
		}
		return out, nil
	}
	return nil, fmt.Errorf("unknown form %q", form)
}

// passes checks a value against a rule such as ">=3" or "<0".
func passes(v float64, rule string) (bool, error) {
	op := strings.TrimRight(rule, "0123456789.-")
	lim, err := strconv.ParseFloat(rule[len(op):], 64)
	if err != nil {
		return false, fmt.Errorf("bad rule %q", rule)
	}
	switch op {
	case ">=":
		return v >= lim, nil
	case ">":
		return v > lim, nil
	case "<=":
		return v <= lim, nil
	case "<":
		return v < lim, nil
	}
	return false, fmt.Errorf("bad rule %q", rule)
}

// countRules counts, on each date, the inputs that pass their rule. An input is left out before its first value. From
// then on it is required: a date where it is missing gives no count.
func countRules(ins [][]Obs, rules []string) ([]Obs, error) {
	if len(ins) != len(rules) {
		return nil, fmt.Errorf("count needs one rule per input")
	}
	hits := make([][]Obs, len(ins))
	for i, in := range ins {
		hits[i] = make([]Obs, len(in))
		for k, o := range in {
			ok, err := passes(o.Value, rules[i])
			if err != nil {
				return nil, err
			}
			hits[i][k] = Obs{o.Date, 0}
			if ok {
				hits[i][k].Value = 1
			}
		}
	}
	started := func(d string) (n float64) {
		for _, in := range ins {
			if len(in) > 0 && in[0].Date <= d {
				n++
			}
		}
		return n
	}
	out := whenStarted(hits, middle("mean", 1))
	for i := range out {
		out[i].Value = math.Round(out[i].Value * started(out[i].Date))
	}
	return out, nil
}

// asOfWeekly is the "asof" op: shape the input, then sample it each Friday (or month end) as known then.
func asOfWeekly(a []Obs, spec DeriveSpec) ([]Obs, error) {
	s, err := shape(a, spec.Form)
	if err != nil || len(s) == 0 {
		return nil, err
	}
	if !sort.SliceIsSorted(s, func(i, j int) bool { return s[i].Date < s[j].Date }) {
		return nil, fmt.Errorf("asof: input not sorted")
	}
	grid := fridays
	if spec.Grid == "month_end" {
		grid = monthEnds
	}
	dates := grid(s[0].Date, spec.today())
	if spec.Live {
		return asOfLive(s, dates, spec.today().Format("2006-01-02"), spec)
	}
	return asOf(s, dates, spec.Delay, spec.MaxAge)
}

// today is the run date, set by the runner; without one the clock is used.
func (s *DeriveSpec) today() time.Time {
	if s.Today.IsZero() {
		return time.Now().UTC()
	}
	return s.Today
}
