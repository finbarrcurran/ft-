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
		{"level", "week", 14, e.Weekly, e.WeeklyLevel}, {"level", "quarter", 220, e.Quarterly, e.QuarterlyLevel},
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
		{"2026-10-01", "month_end", "2026-11-01"}, {"2026-10-01", "quarter", "2027-01-01"}, {"2026-12-11", "week", "2026-12-18"}, {"2026-12-21", "day", "2026-12-22"}} {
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
