package mstrwatch

// Excerpts of real 8-Ks (testdata, named by filing date), for the layouts the
// parser once read wrongly or not at all.

import (
	"math"
	"os"
	"testing"
)

func filing(t *testing.T, filed string) Weekly {
	t.Helper()
	b, err := os.ReadFile("testdata/" + filed + ".txt")
	if err != nil {
		t.Fatal(err)
	}
	w, ok := ParseWeekly(HTMLToText(b))
	if !ok {
		t.Fatalf("%s: nothing parsed", filed)
	}
	w.Filed = regDay(filed)
	return w
}

func checkVals(t *testing.T, what string, got map[string]Val, want map[string]float64) {
	t.Helper()
	for _, s := range []string{"MSTR", "STRF", "STRC", "STRK", "STRD"} {
		if math.Abs(got[s].V-want[s]) > 1e-6 {
			t.Errorf("%s %s = %v, want %v", what, s, got[s].V, want[s])
		}
	}
}

func checkWeek(t *testing.T, w Weekly, from, to string) {
	t.Helper()
	if isoDay(w.PeriodStart) != from || isoDay(w.PeriodEnd) != to {
		t.Errorf("filed %s: period %s to %s, want %s to %s", isoDay(w.Filed), isoDay(w.PeriodStart), isoDay(w.PeriodEnd), from, to)
	}
}

func TestParseATMLayouts(t *testing.T) {
	for _, c := range []struct {
		filed, from, to       string
		shares, notional, net map[string]float64
	}{
		// May 2025: no notional column; two common stock programmes on 05-05.
		{"2025-05-05", "2025-04-28", "2025-05-04",
			map[string]float64{"MSTR": 353825, "STRK": 575392}, map[string]float64{"STRK": 57.5392}, map[string]float64{"MSTR": 128.5, "STRK": 51.8}},
		{"2025-05-12", "2025-05-05", "2025-05-11",
			map[string]float64{"MSTR": 3222875, "STRK": 273987}, map[string]float64{"STRK": 27.3987}, map[string]float64{"MSTR": 1310, "STRK": 25.1}},
		{"2025-05-19", "2025-05-12", "2025-05-18",
			map[string]float64{"MSTR": 1712708, "STRK": 621555}, map[string]float64{"STRK": 62.1555}, map[string]float64{"MSTR": 705.7, "STRK": 59.7}},
		{"2025-05-27", "2025-05-19", "2025-05-25",
			map[string]float64{"MSTR": 847000, "STRK": 678970, "STRF": 104423}, map[string]float64{"STRK": 67.897, "STRF": 10.4423}, map[string]float64{"MSTR": 348.7, "STRK": 67.9, "STRF": 10.4}},
		{"2025-06-02", "2025-05-26", "2025-06-01",
			map[string]float64{"STRK": 353511, "STRF": 374968}, map[string]float64{"STRK": 35.3511, "STRF": 37.4968}, map[string]float64{"STRK": 36.2, "STRF": 38.4}},
		// Dashes with no dollar signs.
		{"2025-12-01", "2025-11-17", "2025-11-30",
			map[string]float64{"MSTR": 8214000}, nil, map[string]float64{"MSTR": 1478.1}},
		// Security description between the name and the numbers.
		{"2026-03-09", "2026-03-02", "2026-03-08",
			map[string]float64{"MSTR": 6327541, "STRC": 3776205}, map[string]float64{"STRC": 377.6}, map[string]float64{"MSTR": 899.5, "STRC": 377.1}},
		// Two blocks over a quarter end.
		{"2026-01-05", "2025-12-29", "2026-01-04",
			map[string]float64{"MSTR": 1990911}, nil, map[string]float64{"MSTR": 312.2}},
		{"2026-04-06", "2026-03-30", "2026-04-05",
			map[string]float64{"MSTR": 1175844, "STRC": 3303227}, map[string]float64{"STRC": 330.3}, map[string]float64{"MSTR": 144, "STRC": 329.9}},
	} {
		w := filing(t, c.filed)
		checkWeek(t, w, c.from, c.to)
		if !w.ATMFound {
			t.Errorf("%s: ATM table not read", c.filed)
		}
		checkVals(t, c.filed+" shares", w.ATMShares, c.shares)
		checkVals(t, c.filed+" notional", w.ATMNotional, c.notional)
		checkVals(t, c.filed+" net", w.ATMNetUSDM, c.net)
	}
}

func TestParseSplitWeekActivity(t *testing.T) {
	w := filing(t, "2026-10-05")
	checkWeek(t, w, "2026-09-28", "2026-10-04")
	checkVals(t, "repurchased", w.RepoShares, map[string]float64{"STRC": 1773802})
	checkVals(t, "repurchase USD m", w.RepoUSDM, map[string]float64{"STRC": 176.3})
	checkVals(t, "shares", w.ATMShares, map[string]float64{"MSTR": 92894})
	if w.BTCBought.V != 334 || w.BTCHeld.V != 848000 {
		t.Errorf("BTC bought %v held %v", w.BTCBought.V, w.BTCHeld.V)
	}
	if w = filing(t, "2026-01-05"); w.BTCBought.V != 1286 || w.BTCHeld.V != 673783 {
		t.Errorf("BTC bought %v held %v", w.BTCBought.V, w.BTCHeld.V)
	}
}

// The July and October 2025 filings also carry the quarter's own "During
// Period" table, which is not part of the week.
func TestQuarterlyTableIsNotAReportingWeek(t *testing.T) {
	w := filing(t, "2025-07-07")
	checkWeek(t, w, "2025-06-30", "2025-07-06")
	if w.BTCBought.V != 0 || w.BTCHeld.V != 597325 {
		t.Errorf("BTC bought %v held %v", w.BTCBought.V, w.BTCHeld.V)
	}
	w = filing(t, "2025-10-06")
	checkWeek(t, w, "2025-09-29", "2025-10-05")
	if !w.ATMFound || w.BTCBought.V != 0 || w.BTCHeld.V != 640031 {
		t.Errorf("ATM %v BTC bought %v held %v", w.ATMFound, w.BTCBought.V, w.BTCHeld.V)
	}
}
