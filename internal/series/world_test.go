package series

import (
	"context"
	"fmt"
	"math"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"ft/internal/store"
)

func yearly(v ...float64) []Obs { // from 2023
	var o []Obs
	for i, x := range v {
		o = append(o, Obs{fmt.Sprintf("%d-01-01", 2023+i), x})
	}
	return o
}

func TestWeightedAverage(t *testing.T) {
	gdp := map[string][]Obs{"A": yearly(60, 50, 40), "B": yearly(20, 30, 40), "C": yearly(10, 10, 10), "WLD": yearly(100, 100, 100)}
	data := map[string][]Obs{
		"A": {{"2025-06-01", 2}, {"2026-06-01", 2}, {"2026-07-01", 2}, {"2027-03-01", 2}},
		"B": {{"2025-06-01", 4}, {"2026-06-01", 4}, {"2027-03-01", 4}},
		"C": {{"2025-06-01", 10}, {"2026-07-01", 10}, {"2027-03-01", 10}},
	}
	got := weightedAverage(data, gdp, 0.85)
	sort.Slice(got, func(i, j int) bool { return got[i].Date < got[j].Date })
	// 2025 is weighed with 2024: (50*2+30*4+10*10)/90. June 2026 with 2025, C missing: (40*2+40*4)/80, 80 of the members' 90.
	// July 2026 has only 50 of 90: no figure. 2027 has no GDP of 2026 yet, so 2025 again.
	want := []weighted{{"2025-06-01", 320.0 / 90, 90}, {"2026-06-01", 3, 80}, {"2027-03-01", 340.0 / 90, 90}}
	if len(got) != len(want) {
		t.Fatalf("%+v", got)
	}
	for i, w := range want {
		if got[i].Date != w.Date || math.Abs(got[i].Value-w.Value) > 1e-9 || math.Abs(got[i].Coverage-w.Coverage) > 1e-9 {
			t.Fatalf("%+v, want %+v", got[i], w)
		}
	}
}

func TestWorldMembers(t *testing.T) {
	w := NewWorld(nil, nil, nil)
	if len(w.members["policy"]) != 37 || len(w.members["cpi"]) != 39 {
		t.Fatal(len(w.members["policy"]), len(w.members["cpi"]))
	}
	for k, m := range w.members {
		if m["XM"] != "EMU" || m["US"] != "USA" || m["DE"] != "" { // the euro area is one member, not also its countries
			t.Fatal(k, m)
		}
	}
}

func TestWorldTable(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	var list, vals, ilo []string
	for i := 0; i < 160; i++ {
		list = append(list, fmt.Sprintf(`{"id":"C%02X","iso2Code":"%02X","name":"Land %03d","region":{"id":"EAS","value":"East "}}`, i, i, i))
		vals = append(vals, fmt.Sprintf(`{"countryiso3code":"C%02X","date":"2025","value":%d}`, i, i))
		// even countries have a real 2025; odd ones a projection, so their 2024 estimate counts
		mark := map[int]string{0: "R"}[i%2]
		ilo = append(ilo, fmt.Sprintf("C%02X,SEX_T,AGE_YTHADULT_YGE15,2025,5.5,%s\nC%02X,SEX_T,AGE_YTHADULT_YGE15,2024,4.5,%s\n", i, mark, i, mark))
	}
	list = append(list, `{"id":"WLD","iso2Code":"1W","name":"World","region":{"id":"NA","value":"Aggregates"}}`)
	vals = append(vals, `{"countryiso3code":"WLD","date":"2025","value":9}`, `{"countryiso3code":"EMU","date":"2025","value":7}`, `{"countryiso3code":"OLD","date":"2019","value":7}`,
		`{"countryiso3code":"","date":"2025","value":1}`, `{"countryiso3code":"","date":"2025","value":2}`)
	fail := false
	s, _ := intlServer(t, func(p string) (int, []byte) {
		if strings.HasPrefix(p, "/country?") {
			return 200, []byte(`[{"pages":1},[` + strings.Join(list, ",") + `]]`)
		}
		if strings.HasPrefix(p, "/ilo") {
			if fail {
				return 404, nil
			}
			return 200, []byte(iloHead + strings.Join(ilo, ""))
		}
		return 200, []byte(`[{"pages":1},[` + strings.Join(vals, ",") + `]]`)
	})
	mk := func() *World {
		w := NewWorld(newBIS(s.URL, nil, time.Millisecond), newWorldBank(s.URL, nil, time.Millisecond), newILO(s.URL+"/ilo", nil, time.Millisecond))
		w.now = func() time.Time { return time.Date(2026, 12, 26, 0, 0, 0, 0, time.UTC) }
		rows := map[string][]Obs{}
		for i := 0; i < 30; i++ {
			rows[fmt.Sprintf("M:%02X", i)] = []Obs{{"2026-11-01", 3}}
			rows[fmt.Sprintf("Q:%02X:G:A:N:770:A", i)] = []Obs{{"2026-04-01", 80}}
		}
		rows["M:00"] = []Obs{{"2025-06-01", 29}} // stopped reporting
		w.bis.t.m = map[string]tableEntry{"WS_CBPOL": {time.Now(), rows, nil}, "WS_TC": {time.Now(), rows, nil}}
		return w
	}
	ctx := context.Background()
	if err := mk().Refresh(ctx, st.DB); err != nil {
		t.Fatal(err)
	}
	check := func() {
		t.Helper()
		l, err := ListWorld(ctx, st.DB)
		if err != nil || len(l) != 161 || l[0].Code != "EMU" || l[0].Figures["gdp"].Value != 7 {
			t.Fatal(len(l), err)
		}
		if _, ok := l[1].Figures["policy"]; ok || l[1].Code != "C00" || l[1].Region != "East" || l[1].Figures["debt"].Value != 80 {
			t.Fatalf("%+v", l[1])
		}
		if a, b := l[1].Figures["unemployment"], l[2].Figures["unemployment"]; a != (WorldFig{"2025-01-01", 5.5, false}) || b != (WorldFig{"2024-01-01", 4.5, true}) {
			t.Fatalf("%+v %+v", a, b)
		}
		if f := l[2].Figures; len(f) != 7 || f["policy"].Value != 3 || f["cpi"].Period != "2025-01-01" {
			t.Fatalf("%+v", f)
		}
	}
	check()
	fail = true // one source down: last week's table stays
	if err := mk().Refresh(ctx, st.DB); err == nil {
		t.Fatal("no error")
	}
	check()
}
