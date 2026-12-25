package series

import (
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"
	"time"
)

type asofFixture struct {
	Daily, Monthly, Weekly, Quarterly [][2]any
	At                                []string
	Below                             []*float64 `json:"below_zero_18m"`
	Yoy                               []*float64 `json:"yoy"`
	Avg                               []*float64 `json:"avg_change_3m"`
	Claims                            []*float64 `json:"yoy_4w"`
	Chg                               []*float64 `json:"change_13w"`
	ChgPct                            []*float64 `json:"change_13w_pct"`
	WeeklyLevel                       []*float64 `json:"weekly_level"`
	Chg12                             []*float64 `json:"change_12m"`
	ZAt                               []string   `json:"z_at"`
	Z                                 []float64  `json:"z"`
	LinearGap                         []float64  `json:"linear_gap"`
	MonthlyLevel                      []*float64 `json:"monthly_level"`
	QuarterlyLevel                    []*float64 `json:"quarterly_level"`
}

func toObs(rows [][2]any) []Obs {
	out := make([]Obs, len(rows))
	for i, r := range rows {
		out[i] = Obs{r[0].(string), r[1].(float64)}
	}
	return out
}

func dayT(s string) time.Time { t, _ := day(s); return t }

// Every dashboard input on three Fridays against a separate calculation, then the prefix test: what a Friday shows never
// changes when later data arrives.
func TestAsOfInputs(t *testing.T) {
	b, err := os.ReadFile("testdata/asof.json")
	if err != nil {
		t.Fatal(err)
	}
	var e asofFixture
	if err := json.Unmarshal(b, &e); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		form, delay string
		age         int
		in          [][2]any
		want        []*float64
	}{
		{"below_zero_18m", "month_end", 100, e.Daily, e.Below}, {"yoy", "month", 100, e.Monthly, e.Yoy},
		{"avg_change_3m", "month", 100, e.Monthly, e.Avg}, {"yoy_4w", "week", 14, e.Weekly, e.Claims},
		{"change_13w", "day", 6, e.Daily, e.Chg}, {"change_13w_pct", "week", 14, e.Weekly, e.ChgPct},
		{"level", "week", 14, e.Weekly, e.WeeklyLevel}, {"change_12m", "month", 100, e.Monthly, e.Chg12}, {"level", "quarter", 220, e.Quarterly, e.QuarterlyLevel},
	} {
		in := toObs(c.in)
		spec := DeriveSpec{Op: "asof", Inputs: []string{"x"}, Form: c.form, Delay: c.delay, MaxAge: c.age, Today: dayT("2022-07-01")}
		if err := spec.Validate("x"); err != nil {
			t.Fatal(err)
		}
		full, err := Derive(spec, map[string][]Obs{"x": in})
		if err != nil {
			t.Fatal(err)
		}
		got := map[string]float64{}
		for _, o := range full {
			if dayT(o.Date).Weekday() != time.Friday {
				t.Fatalf("%s: %s is not a Friday", c.form, o.Date)
			}
			got[o.Date] = o.Value
		}
		for i, d := range e.At {
			v, ok := got[d]
			if ok != (c.want[i] != nil) || (ok && math.Abs(v-*c.want[i]) > 1e-9) {
				t.Errorf("%s/%s on %s: %v (%v), want %v", c.form, c.delay, d, v, ok, c.want[i])
			}
		}
		for _, cut := range []string{"2020-05-09", "2021-02-18", "2021-11-06"} {
			var part []Obs
			for _, o := range in {
				if o.Date < cut { // a run on that day has at most the observations dated before it
					part = append(part, o)
				}
			}
			spec.Today = dayT(cut)
			p, err := Derive(spec, map[string][]Obs{"x": part})
			if err != nil || len(p) == 0 || !reflect.DeepEqual(p, full[:len(p)]) {
				t.Errorf("%s: history before %s changed when later data arrived (%v)", c.form, cut, err)
			}
		}
	}
}

func TestKnownOn(t *testing.T) {
	for _, c := range [][3]string{{"2026-10-01", "month", "2026-11-30"}, {"2026-11-02", "month", "2026-12-31"}, {"2026-01-01", "month", "2026-02-28"},
		{"2026-10-01", "month_end", "2026-11-01"}, {"2026-10-01", "quarter", "2027-01-01"}, {"2026-12-11", "week", "2026-12-18"}, {"2026-12-21", "day", "2026-12-22"}, {"2026-12-21", "none", "2026-12-21"}} {
		if got, err := knownOn(c[0], c[1]); err != nil || got != c[2] {
			t.Errorf("%s %s: %s, %v, want %s", c[0], c[1], got, err, c[2])
		}
	}
}

func TestCountRules(t *testing.T) {
	a := []Obs{{"1", 3}, {"2", 2}, {"3", 4}, {"4", 4}, {"5", 4}}
	b := []Obs{{"2", -10}, {"3", -9.9}, {"5", -20}} // joins on day 2, missing on day 4
	got, err := countRules([][]Obs{a, b}, []string{">=3", "<=-10"})
	if want := []Obs{{"1", 1}, {"2", 1}, {"3", 1}, {"5", 2}}; err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("%v, %v", got, err)
	}
	for _, r := range []string{"3", ">x", "=3"} {
		if _, err := passes(1, r); err == nil {
			t.Errorf("rule %q accepted", r)
		}
	}
	for v, want := range map[float64]bool{0: false, 0.01: true} {
		if ok, _ := passes(v, ">0"); ok != want {
			t.Errorf("%v >0: %v", v, ok)
		}
	}
}

func TestInvertedPercentile(t *testing.T) {
	in := map[string][]Obs{"x": {{"1", 5}, {"2", 1}, {"3", 9}, {"4", 1}}}
	got, err := Derive(DeriveSpec{Op: "expanding_percentile", Inputs: []string{"x"}, MinObs: 2, Invert: true}, in)
	if want := []Obs{{"2", 0.5}, {"3", 0}, {"4", 0.5}}; err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("%v, %v", got, err)
	}
}

// The constant-growth gap, and a monthly figure read on each trading day.
func TestLinearGapAndAsOfOn(t *testing.T) {
	b, err := os.ReadFile("testdata/asof.json")
	if err != nil {
		t.Fatal(err)
	}
	var e asofFixture
	if err := json.Unmarshal(b, &e); err != nil {
		t.Fatal(err)
	}
	daily := toObs(e.Daily)
	price := make([]Obs, len(daily))
	for i, o := range daily {
		price[i] = Obs{o.Date, math.Exp(o.Value)}
	}
	gapSpec := DeriveSpec{Op: "log_trend_gap", Inputs: []string{"p"}, Origin: "2018-01-01", MinObs: 100, Mode: "linear"}
	onSpec := DeriveSpec{Op: "asof_on", Inputs: []string{"m", "p"}, Delay: "month", MaxAge: 100}
	run := func(spec DeriveSpec, n int) []Obs {
		if err := spec.Validate("x"); err != nil {
			t.Fatal(err)
		}
		last := price[n-1].Date
		var m []Obs
		for _, o := range toObs(e.Monthly) {
			if o.Date <= last {
				m = append(m, o)
			}
		}
		out, err := Derive(spec, map[string][]Obs{"p": price[:n], "m": m})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	at := func(xs []Obs, d string) (float64, bool) {
		for _, o := range xs {
			if o.Date == d {
				return o.Value, true
			}
		}
		return 0, false
	}
	gap, on := run(gapSpec, len(price)), run(onSpec, len(price))
	for i, d := range e.At {
		if v, ok := at(gap, d); !ok || math.Abs(v-e.LinearGap[i]) > 1e-9 {
			t.Errorf("gap on %s: %v, want %v", d, v, e.LinearGap[i])
		}
		if v, ok := at(on, d); ok != (e.MonthlyLevel[i] != nil) || (ok && v != *e.MonthlyLevel[i]) {
			t.Errorf("monthly on %s: %v %v, want %v", d, v, ok, e.MonthlyLevel[i])
		}
	}
	for _, n := range []int{300, 700, 1000} {
		if g := run(gapSpec, n); !reflect.DeepEqual(g, gap[:len(g)]) {
			t.Errorf("gap: first %d days changed later", n)
		}
		if g := run(onSpec, n); !reflect.DeepEqual(g, on[:len(g)]) {
			t.Errorf("as-of: first %d days changed later", n)
		}
	}
}

// Month-end sampling and the flipped, limited z-score behind the business cycle; then the prefix test.
func TestMonthEndZscore(t *testing.T) {
	b, err := os.ReadFile("testdata/asof.json")
	if err != nil {
		t.Fatal(err)
	}
	var e asofFixture
	if err := json.Unmarshal(b, &e); err != nil {
		t.Fatal(err)
	}
	run := func(today string) []Obs {
		var in []Obs
		for _, o := range toObs(e.Monthly) {
			if o.Date < today {
				in = append(in, o)
			}
		}
		m, err := Derive(DeriveSpec{Op: "asof", Inputs: []string{"x"}, Form: "yoy", Delay: "month", MaxAge: 100, Grid: "month_end", Today: dayT(today)}, map[string][]Obs{"x": in})
		if err != nil {
			t.Fatal(err)
		}
		z, err := Derive(DeriveSpec{Op: "expanding_zscore", Inputs: []string{"m"}, MinObs: 24, Clip: 1.2, Invert: true}, map[string][]Obs{"m": m})
		if err != nil {
			t.Fatal(err)
		}
		return z
	}
	full := run("2022-06-15")
	for i, d := range e.ZAt {
		ok := false
		for _, o := range full {
			if o.Date == d {
				ok = math.Abs(o.Value-e.Z[i]) < 1e-9
			}
		}
		if !ok {
			t.Errorf("%s: want %v in %v", d, e.Z[i], full)
		}
	}
	for _, cut := range []string{"2020-08-31", "2021-03-01", "2022-01-20"} {
		if p := run(cut); len(p) == 0 || !reflect.DeepEqual(p, full[:len(p)]) {
			t.Errorf("before %s changed later", cut)
		}
	}
	if got := monthEnds("2026-01-15", dayT("2026-03-31")); !reflect.DeepEqual(got, []string{"2026-01-31", "2026-02-28"}) {
		t.Error(got)
	}
}

func TestMeanMinInputs(t *testing.T) {
	in := map[string][]Obs{"a": {{"1", 1}, {"2", 2}, {"3", 3}}, "b": {{"2", 4}, {"3", 5}}, "c": {{"3", 7}}}
	for n, want := range map[int][]Obs{2: {{"2", 3}, {"3", 5}}, 3: {{"3", 5}}, 4: nil} {
		got, err := Derive(DeriveSpec{Op: "mean", Inputs: []string{"a", "b", "c"}, MinIn: n}, in)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%d: %v, %v", n, got, err)
		}
	}
}
