package series

import (
	"fmt"
	"math"
	"sort"
	"time"
)

// Derive runs a transform over date-sorted input series. Every op is causal: the output at date D uses only input
// observations dated on or before D, and nothing is normalised against the whole series. (The expanding percentile
// ranks a value against the observations up to and including its own date, never against later ones.)
// in maps series id to observations sorted by date ascending.
func Derive(spec DeriveSpec, in map[string][]Obs) ([]Obs, error) {
	get := func(i int) ([]Obs, error) {
		if i >= len(spec.Inputs) {
			return nil, fmt.Errorf("%s needs %d input(s)", spec.Op, i+1)
		}
		return in[spec.Inputs[i]], nil
	}
	a, err := get(0)
	if err != nil {
		return nil, err
	}
	switch spec.Op {
	case "ratio", "difference", "product":
		if spec.Op == "product" && spec.Const != nil {
			out := make([]Obs, len(a))
			for i, o := range a {
				out[i] = Obs{o.Date, o.Value * *spec.Const}
			}
			return out, nil
		}
		b, err := get(1)
		if err != nil {
			return nil, err
		}
		return join(a, b, spec.Op), nil
	case "yoy":
		return lookback(a, spec.Mode, func(d time.Time) time.Time { return d.AddDate(-1, 0, 0) }, 45), nil
	case "change":
		if spec.N <= 0 {
			return nil, fmt.Errorf("change needs n > 0 (days)")
		}
		n := spec.N
		return lookback(a, spec.Mode, func(d time.Time) time.Time { return d.AddDate(0, 0, -n) }, 0), nil
	case "rolling_mean":
		if spec.N <= 0 {
			return nil, fmt.Errorf("rolling_mean needs n > 0 (observations)")
		}
		var out []Obs
		sum := 0.0
		for i, o := range a {
			sum += o.Value
			if i >= spec.N {
				sum -= a[i-spec.N].Value
			}
			if i >= spec.N-1 {
				out = append(out, Obs{o.Date, sum / float64(spec.N)})
			}
		}
		return out, nil
	case "vs_rolling_mean":
		// Each value over the mean of the last N observations, itself included.
		var out []Obs
		sum := 0.0
		for i, o := range a {
			sum += o.Value
			if i >= spec.N {
				sum -= a[i-spec.N].Value
			}
			if i >= spec.N-1 && sum != 0 {
				out = append(out, Obs{o.Date, o.Value / (sum / float64(spec.N))})
			}
		}
		return out, nil
	case "expanding_percentile":
		min := spec.MinObs
		if min <= 0 {
			min = 30
		}
		var sorted []float64
		var out []Obs
		for i, o := range a {
			j := sort.SearchFloat64s(sorted, o.Value)
			sorted = append(sorted, 0)
			copy(sorted[j+1:], sorted[j:])
			sorted[j] = o.Value
			if i+1 < min {
				continue
			}
			// fraction of observations up to and including this date that are <= the value
			le := sort.Search(len(sorted), func(k int) bool { return sorted[k] > o.Value })
			p := float64(le) / float64(len(sorted))
			if spec.Invert {
				p = 1 - p
			}
			out = append(out, Obs{o.Date, p})
		}
		return out, nil
	case "expanding_std", "expanding_zscore":
		min := spec.MinObs
		if min <= 0 {
			min = 30
		}
		// Welford running mean and variance over observations dated on or before each date: causal, no look-ahead.
		// Sample standard deviation (n-1). A zero spread gives no value (a z-score would divide by zero).
		var out []Obs
		var n, mean, m2 float64
		for i, o := range a {
			n++
			d := o.Value - mean
			mean += d / n
			m2 += d * (o.Value - mean)
			if i+1 < min || n < 2 {
				continue
			}
			sd := math.Sqrt(m2 / (n - 1))
			if sd == 0 {
				continue
			}
			if spec.Op == "expanding_std" {
				out = append(out, Obs{o.Date, sd})
			} else {
				z := (o.Value - mean) / sd
				if spec.Invert {
					z = -z
				}
				if spec.Clip > 0 {
					z = math.Max(-spec.Clip, math.Min(spec.Clip, z))
				}
				out = append(out, Obs{o.Date, z})
			}
		}
		return out, nil
	case "linear_combination":
		if len(spec.Coeffs) != len(spec.Inputs) {
			return nil, fmt.Errorf("linear_combination needs one coefficient per input")
		}
		ins := make([][]Obs, len(spec.Inputs))
		for i := range spec.Inputs {
			ins[i] = in[spec.Inputs[i]]
		}
		return combine(ins, spec.Coeffs), nil
	case "drawdown":
		// Percent below the highest value so far (0 at a new high, negative otherwise).
		var out []Obs
		hi := math.Inf(-1)
		for _, o := range a {
			hi = math.Max(hi, o.Value)
			if hi > 0 {
				out = append(out, Obs{o.Date, (o.Value/hi - 1) * 100})
			}
		}
		return out, nil
	case "log_trend_gap":
		return logTrendGap(a, spec.Origin, spec.MinObs, spec.Mode == "linear")
	case "mean", "median":
		ins := make([][]Obs, len(spec.Inputs))
		for i, id := range spec.Inputs {
			ins[i] = in[id]
		}
		scale := 1.0
		if spec.Const != nil {
			scale = *spec.Const
		}
		if spec.MinIn > 1 { // drop the dates before enough inputs had started
			var firsts []string
			for _, x := range ins {
				if len(x) > 0 {
					firsts = append(firsts, x[0].Date)
				}
			}
			if len(firsts) < spec.MinIn {
				return nil, nil
			}
			sort.Strings(firsts)
			out := whenStarted(ins, middle(spec.Op, scale))
			return out[sort.Search(len(out), func(i int) bool { return out[i].Date >= firsts[spec.MinIn-1] }):], nil
		}
		return whenStarted(ins, middle(spec.Op, scale)), nil
	case "asof":
		return asOfWeekly(a, spec)
	case "asof_on":
		b, err := get(1)
		if err != nil {
			return nil, err
		}
		grid := make([]string, len(b))
		for i, o := range b {
			grid[i] = o.Date
		}
		if spec.Live && len(grid) > 0 {
			return asOfLive(a, grid, grid[len(grid)-1], spec)
		}
		return asOf(a, grid, spec.Delay, spec.MaxAge)
	case "count":
		ins := make([][]Obs, len(spec.Inputs))
		for i, id := range spec.Inputs {
			ins[i] = in[id]
		}
		return countRules(ins, spec.Rules)
	case "running_sum":
		out := make([]Obs, len(a))
		sum := 0.0
		for i, o := range a {
			sum += o.Value
			out[i] = Obs{o.Date, sum}
		}
		return out, nil
	}
	return nil, fmt.Errorf("unknown op %q", spec.Op)
}

// join combines two series on identical dates.
func join(a, b []Obs, op string) []Obs {
	bm := make(map[string]float64, len(b))
	for _, o := range b {
		bm[o.Date] = o.Value
	}
	var out []Obs
	for _, o := range a {
		bv, ok := bm[o.Date]
		if !ok {
			continue
		}
		switch op {
		case "ratio":
			if bv == 0 {
				continue
			}
			out = append(out, Obs{o.Date, o.Value / bv})
		case "difference":
			out = append(out, Obs{o.Date, o.Value - bv})
		case "product":
			out = append(out, Obs{o.Date, o.Value * bv})
		}
	}
	return out
}

// combine returns sum(coeffs[i] * input[i]) on the dates every input has an observation for. Each output uses only
// observations dated on that same day, so it can never change when later data arrives.
func combine(ins [][]Obs, coeffs []float64) []Obs {
	if len(ins) == 0 {
		return nil
	}
	vals := make([]map[string]float64, len(ins))
	for i := 1; i < len(ins); i++ {
		vals[i] = make(map[string]float64, len(ins[i]))
		for _, o := range ins[i] {
			vals[i][o.Date] = o.Value
		}
	}
	var out []Obs
next:
	for _, o := range ins[0] {
		sum := coeffs[0] * o.Value
		for i := 1; i < len(ins); i++ {
			v, ok := vals[i][o.Date]
			if !ok {
				continue next
			}
			sum += coeffs[i] * v
		}
		out = append(out, Obs{o.Date, sum})
	}
	return out
}

// logTrendGap is ln(value) minus a straight-line fit of ln(value) on ln(days since origin). The line is refitted at every
// date by least squares on the observations dated on or before it, so nothing later is used. min is how many
// observations the fit needs before the first gap is given.
//
// linear fits against the days themselves instead of their logarithm (a constant growth rate).
func logTrendGap(a []Obs, origin string, min int, linear bool) ([]Obs, error) {
	o0, err := day(origin)
	if err != nil {
		return nil, fmt.Errorf("log_trend_gap: bad origin %q", origin)
	}
	var out []Obs
	var n, mx, my, sxx, sxy float64 // running means and centred sums (numerically stable)
	for _, o := range a {
		t, err := day(o.Date)
		if err != nil {
			return nil, err
		}
		days := t.Sub(o0).Hours() / 24
		if days <= 0 || o.Value <= 0 {
			continue // no logarithm
		}
		x, y := math.Log(days), math.Log(o.Value)
		if linear {
			x = days
		}
		n++
		dx := x - mx
		mx += dx / n
		my += (y - my) / n
		sxx += dx * (x - mx)
		sxy += dx * (y - my)
		if int(n) < min || sxx == 0 {
			continue
		}
		out = append(out, Obs{o.Date, y - (my + sxy/sxx*(x-mx))})
	}
	return out, nil
}

// middle is the mean or the median of a day's values, times scale.
func middle(op string, scale float64) func([]float64) float64 {
	return func(vs []float64) float64 {
		if op == "median" {
			sort.Float64s(vs)
			n := len(vs)
			return scale * (vs[(n-1)/2] + vs[n/2]) / 2
		}
		sum := 0.0
		for _, v := range vs {
			sum += v
		}
		return scale * sum / float64(len(vs))
	}
}

// whenStarted gives one value per date from the inputs. An input is left out only on dates before its first ever
// observation (it has too little history to exist yet). From that date on it is required: a date where any started input
// is missing gives no value, so the result is never reweighted over a gap or a late input.
func whenStarted(ins [][]Obs, of func([]float64) float64) []Obs {
	dates := map[string]bool{}
	vals := make([]map[string]float64, len(ins))
	for i, in := range ins {
		vals[i] = make(map[string]float64, len(in))
		for _, o := range in {
			vals[i][o.Date] = o.Value
			dates[o.Date] = true
		}
	}
	ds := make([]string, 0, len(dates))
	for d := range dates {
		ds = append(ds, d)
	}
	sort.Strings(ds)
	var out []Obs
next:
	for _, d := range ds {
		vs := make([]float64, 0, len(ins))
		for i, in := range ins {
			if len(in) == 0 || d < in[0].Date {
				continue // not started
			}
			v, ok := vals[i][d]
			if !ok {
				continue next
			}
			vs = append(vs, v)
		}
		out = append(out, Obs{d, of(vs)})
	}
	return out
}

// lookback compares each value with the latest observation dated on or before target(date). maxGap (days) limits
// how stale that earlier observation may be (0 = any); mode "abs" gives the difference, otherwise percent change.
func lookback(a []Obs, mode string, target func(time.Time) time.Time, maxGap int) []Obs {
	var out []Obs
	j := 0
	for i, o := range a {
		d, err := day(o.Date)
		if err != nil {
			continue
		}
		t := target(d).Format("2006-01-02")
		for j+1 <= i && a[j+1].Date <= t {
			j++
		}
		if a[j].Date > t {
			continue // nothing old enough
		}
		if maxGap > 0 {
			pd, _ := day(a[j].Date)
			if target(d).Sub(pd) > time.Duration(maxGap)*24*time.Hour {
				continue
			}
		}
		prev := a[j].Value
		if mode == "abs" {
			out = append(out, Obs{o.Date, o.Value - prev})
		} else if prev != 0 {
			out = append(out, Obs{o.Date, (o.Value/prev - 1) * 100})
		}
	}
	return out
}

// Validate checks a transform spec without running it.
func (s *DeriveSpec) Validate(id string) error {
	need := 1
	switch s.Op {
	case "ratio", "difference":
		need = 2
	case "product":
		if s.Const == nil {
			need = 2
		}
	case "asof":
		if s.Grid != "" && s.Grid != "month_end" {
			return fmt.Errorf("series %s: asof grid must be month_end", id)
		}
		if _, err := shape(nil, s.Form); err != nil {
			return fmt.Errorf("series %s: %w", id, err)
		}
		if _, err := knownOn("2000-01-01", s.Delay); err != nil {
			return fmt.Errorf("series %s: %w", id, err)
		}
		if s.MaxAge <= 0 {
			return fmt.Errorf("series %s: asof needs max_age", id)
		}
	case "asof_on":
		need = 2
		if _, err := knownOn("2000-01-01", s.Delay); err != nil {
			return fmt.Errorf("series %s: %w", id, err)
		}
		if s.MaxAge <= 0 {
			return fmt.Errorf("series %s: asof_on needs max_age", id)
		}
	case "count":
		if len(s.Inputs) == 0 || len(s.Rules) != len(s.Inputs) {
			return fmt.Errorf("series %s: count needs one rule per input", id)
		}
		for _, r := range s.Rules {
			if _, err := passes(0, r); err != nil {
				return fmt.Errorf("series %s: %w", id, err)
			}
		}
		return nil
	case "yoy", "running_sum", "drawdown":
	case "log_trend_gap":
		if _, err := day(s.Origin); err != nil {
			return fmt.Errorf("series %s: log_trend_gap needs origin (YYYY-MM-DD)", id)
		}
		if s.MinObs < 2 {
			return fmt.Errorf("series %s: log_trend_gap needs min_obs of at least 2", id)
		}
	case "mean", "median":
		if len(s.Inputs) < 2 {
			return fmt.Errorf("series %s: %s needs at least 2 inputs", id, s.Op)
		}
		return nil
	case "change", "rolling_mean", "vs_rolling_mean":
		if s.N <= 0 {
			return fmt.Errorf("series %s: %s needs n > 0", id, s.Op)
		}
	case "expanding_percentile", "expanding_std", "expanding_zscore":
	case "linear_combination":
		if len(s.Inputs) < 2 {
			return fmt.Errorf("series %s: linear_combination needs at least 2 inputs", id)
		}
		if len(s.Coeffs) != len(s.Inputs) {
			return fmt.Errorf("series %s: linear_combination needs one coeff per input", id)
		}
		return nil
	default:
		return fmt.Errorf("series %s: unknown derive op %q", id, s.Op)
	}
	if len(s.Inputs) != need {
		return fmt.Errorf("series %s: %s needs %d input(s), has %d", id, s.Op, need, len(s.Inputs))
	}
	if s.Mode != "" && s.Mode != "pct" && s.Mode != "abs" && !(s.Mode == "linear" && s.Op == "log_trend_gap") {
		return fmt.Errorf("series %s: mode must be pct or abs", id)
	}
	return nil
}
