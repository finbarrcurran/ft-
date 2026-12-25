package series

import (
	"fmt"
	"math"
	"strings"
	"testing"
	"time"
)

const iloHead = "ref_area,sex,classif1,time,obs_value,obs_status\n"

func TestILO(t *testing.T) {
	une, force := strings.Builder{}, strings.Builder{}
	add := func(b *strings.Builder, area, age, year string, v float64, status string) {
		fmt.Fprintf(b, "%s,SEX_T,AGE_YTHADULT_%s,%s,%g,%s\n", area, age, year, v, status)
	}
	for _, y := range []string{"2023", "2024", "2025", "2026"} { // newest first or last: order must not matter
		s := "R"
		if y == "2026" {
			s = ""
		}
		add(&une, "USA", "YGE15", y, 4, s)
		add(&une, "USA", "Y15-24", y, 9, s)
		add(&une, "CHN", "YGE15", y, 4.6, "")
		add(&une, "X01", "YGE15", y, 5, "")
		for i, m := range strings.Fields(euroArea) {
			v, w, st := 6.0, 1.0, s
			if i == 0 {
				v, w = 12, 4 // 20 members of 1 at 6%, one of 4 at 12%: 7%
			}
			if m == "LTU" && y == "2024" {
				st = "" // one modelled member: the year stays, but is not a real one
			}
			add(&une, m, "YGE15", y, v, st)
			add(&force, m, "YGE15", y, w, "")
		}
	}
	s, calls := intlServer(t, func(p string) (int, []byte) {
		if strings.Contains(p, "id=EAP_") {
			return 200, []byte(iloHead + force.String())
		}
		return 200, []byte(iloHead + une.String())
	})
	p := newILO(s.URL, nil, time.Millisecond)
	for key, want := range map[string]string{
		"une/USA":   "2023-01-01=4 2024-01-01=4 2025-01-01=4", // 2026 is a projection
		"youth/USA": "2023-01-01=9 2024-01-01=9 2025-01-01=9",
		"une/CHN":   "2023-01-01=4.6 2024-01-01=4.6", // never real: ends before 2025
		"une/EMU":   "2023-01-01=7 2024-01-01=7 2025-01-01=7",
	} {
		if got := fetchText(t, p, key); got != want {
			t.Errorf("%s: %s", key, got)
		}
	}
	if got := fetchText(t, p, "une/FRG"); !strings.Contains(got, "no figures") {
		t.Error(got)
	}
	if got := fetchText(t, p, "CHN"); !strings.Contains(got, "want une") {
		t.Error(got)
	}
	r, _ := p.rates(t.Context())
	if obsText(r["real/une/EMU"]) != "2023-01-01=7 2025-01-01=7" || len(r["real/une/CHN"]) != 0 || len(r["une/X01"]) != 0 {
		t.Errorf("%v", r["real/une/EMU"])
	}
	_ = calls
	line := "USA,SEX_T,AGE_YTHADULT_YGE15,2024,4,"
	for _, bad := range []string{"", "<html>", iloHead, iloHead + line + "\n", iloHead + line + "Z\n", iloHead + strings.Replace(line, "SEX_T", "SEX_F", 1) + "R\n"} {
		if o, err := parseILO([]byte(bad), true); err == nil {
			t.Errorf("%q: %v", bad, o)
		}
	}
	// a euro member without its real 2025: no 2025 for the euro area
	une2 := strings.Replace(une.String(), "DEU,SEX_T,AGE_YTHADULT_YGE15,2025,6,R", "DEU,SEX_T,AGE_YTHADULT_YGE15,2025,6,", 1)
	a, err := parseILO([]byte(iloHead+une2), true)
	if err != nil {
		t.Fatal(err)
	}
	f, _ := parseILO([]byte(iloHead+force.String()), false)
	if all, _ := iloEuroArea(a, f); len(all) != 2 {
		t.Errorf("%v", all)
	}
}

func TestSameMembers(t *testing.T) {
	rates, gdp := map[string][]Obs{}, map[string][]Obs{}
	for y := 1999; y <= 2025; y++ {
		d := fmt.Sprintf("%d-01-01", y)
		for _, c := range []string{"AAA", "BBB", "CCC"} {
			if !(c == "BBB" && y == 2010) {
				rates["une/"+c] = append(rates["une/"+c], Obs{d, 5})
			}
			if !(c == "CCC" && y == 2020) {
				gdp[c] = append(gdp[c], Obs{d, 1})
			}
		}
		gdp["WLD"] = append(gdp["WLD"], Obs{d, 4})
	}
	got := sameMembers([]Country{{ISO3: "AAA"}, {ISO3: "BBB"}, {ISO3: "CCC"}}, rates, gdp)
	if len(got) != 1 || len(got["AAA"]) != 25 || got["AAA"][24].Date != "2024-01-01" {
		t.Fatalf("%v", got)
	}
	if a := weightedAverage(got, gdp, worldShare["unemployment"]); len(a) != 25 || math.Abs(a[0].Coverage-25) > 1e-9 {
		t.Fatalf("%v", a)
	}
}
