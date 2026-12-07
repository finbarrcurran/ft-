package mstrwatch

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Text of the 8-K filed 2026-12-07 (week 11-30 to 12-06), sections as filed.
const fx1207 = `Item 8.01 Other Events. ATM Update On December 7, 2026, Strategy Inc ("Strategy") announced an update with respect to sales made under its at-the-market offering program ("ATM") of the following securities: During Period November 30, 2026 to December 6, 2026 (1) As of December 6, 2026 Security Shares Sold (2) Notional Value (in millions) (3) Net Proceeds (in millions) (4) Available for Issuance and Sale (in millions) STRF Stock - $ - $ - $ 1,619.3 10.00% Series A Perpetual Strife Preferred Stock STRC Stock - $ - $ - $ 17,510.8 Variable Rate Series A Perpetual Stretch Preferred Stock STRK Stock - $ - $ - $ 2,100.0 8.00% Series A Perpetual Strike Preferred Stock STRD Stock - $ - $ - $ 4,014.8 10.00% Series A Perpetual Stride Preferred Stock MSTR Stock 4,371,371 $ - $ 319.7 (5) $ 17,572.7 Class A Common Stock Total $ 319.7 BTC Update On December 7, 2026, Strategy announced updates with respect to its bitcoin holdings: During Period November 30, 2026 to December 6, 2026 As of December 6, 2026 BTC Purchased (1) Aggregate Purchase Price (in millions) (2) Average Purchase Price (2) Aggregate BTC Holdings Aggregate Purchase Price (in billions) (2) Average Purchase Price (2) 500 $ 24.1 $ 48,270 853,000 $ 64.32 $ 75,409 (1) The bitcoin purchases were made using net proceeds from MSTR Stock sales. Repurchase Program Updates On December 7, 2026, Strategy announced the following update with respect to its share repurchase programs of the following securities: During Period November 30, 2026 to December 6, 2026 (1) Security Shares Repurchased Aggregate Purchase Price (in millions) STRF Stock (2) - $ - 10.00% Series A Perpetual Strife Preferred Stock STRC Stock (2) 3,033,157 $ 292.7 Variable Rate Series A Perpetual Stretch Preferred Stock STRK Stock (2) - $ - 8.00% Series A Perpetual Strike Preferred Stock STRD Stock (2) - $ - 10.00% Series A Perpetual Stride Preferred Stock MSTR Stock (3) - $ - Class A Common Stock Total 3,033,157 $ 292.7 USD Reserve and USD Cash Updates During the period from November 30, 2026 to December 6, 2026, Strategy used $17.2 million of the USD Reserve to fund the payment of dividends on its preferred stock. As of December 6, 2026, the balances of the USD Reserve and USD Cash were $3.70 billion and $813.5 million, respectively. Item 7.01 Regulation FD Disclosure.`

// Two-block layout used in the 8-K filed 2026-07-06 (BTC sold).
const fxSale = `BTC Updates On July 6, 2026, Strategy announced the following updates with respect to its bitcoin holdings: During Period June 29, 2026 to June 30, 2026 BTC Sold Aggregate Sale Price (in millions)(2) Average Sale Price(2) 1,363(1) $80.8 $59,256 As of June 30, 2026 Aggregate BTC Holdings Aggregate Purchase Price (in billions)(2) Average Purchase Price(2) 846,000 $63.94 $75,578 During Period July 1, 2026 to July 5, 2026* BTC Sold Aggregate Sale Price (in millions)(2) Average Sale Price(2) 2,225(1) $135.2 $60,773 As of July 5, 2026* Aggregate BTC Holdings Aggregate Purchase Price (in billions)(2) Average Purchase Price(2) 843,775 $63.69 $75,476 *Bitcoin activity and holdings information is presented as of 4:00 p.m. USD Reserve Update Strategy`

func TestParseWeekly1207(t *testing.T) {
	w, ok := ParseWeekly(fx1207)
	if !ok {
		t.Fatal("not parsed")
	}
	check := func(name string, v Val, want float64) {
		t.Helper()
		if !v.Found || v.V != want {
			t.Errorf("%s = %+v, want %v", name, v, want)
		}
	}
	check("held", w.BTCHeld, 853000)
	check("avg cost", w.AvgCost, 75409)
	check("agg cost $B", w.AggCostUSDB, 64.32)
	check("bought", w.BTCBought, 500)
	check("reserve", w.Reserve, 3.70e9)
	check("cash", w.USDCash, 813.5e6)
	check("reserve used", w.ReserveUsed, 17.2e6)
	check("MSTR ATM shares", w.ATMShares["MSTR"], 4371371)
	check("STRC ATM shares", w.ATMShares["STRC"], 0)
	check("STRC repurchased", w.RepoShares["STRC"], 3033157)
	check("STRC repurchase $M", w.RepoUSDM["STRC"], 292.7)
	if w.BTCSold.Found {
		t.Errorf("no BTC was sold, got %+v", w.BTCSold)
	}
	if got := w.PeriodEnd.Format("2006-01-02"); got != "2026-12-06" {
		t.Errorf("period end %s", got)
	}
}

func TestParseWeeklySaleLayout(t *testing.T) {
	w, ok := ParseWeekly(fxSale)
	if !ok || !w.BTCSold.Found || w.BTCSold.V != 1363+2225 {
		t.Fatalf("sold = %+v ok=%v", w.BTCSold, ok)
	}
	if !w.BTCHeld.Found || w.BTCHeld.V != 843775 {
		t.Errorf("held = %+v (want the last block, 843,775)", w.BTCHeld)
	}
}

func TestParseRateNotices(t *testing.T) {
	txt := `Dividend Rate on Variable Rate Series A Perpetual Stretch Preferred Stock On November 15, 2026, the Company announced that it will maintain the regular dividend rate per annum on STRC Stock for dividends with record dates from December 1, 2026 through December 31, 2026 at 12.00%. The Company announced this rate via its website.`
	w, _ := ParseWeekly(txt)
	if len(w.Rates) != 1 || w.Rates[0].RatePct != 12 || w.Rates[0].Effective.Format("2006-01-02") != "2026-12-01" || w.Rates[0].Through.Format("2006-01-02") != "2026-12-31" {
		t.Fatalf("rates = %+v", w.Rates)
	}
}

func TestConfigEveryMetricHasDescription(t *testing.T) {
	c, err := DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Metrics) != 8 {
		t.Fatalf("%d metrics", len(c.Metrics))
	}
	for _, m := range c.Metrics {
		if strings.TrimSpace(m.Description) == "" {
			t.Errorf("metric %d has no description", m.ID)
		}
	}
	for _, i := range c.Info {
		if strings.TrimSpace(i.Description) == "" {
			t.Errorf("info %s has no description", i.Key)
		}
	}
	groups := map[int]string{1: "gate", 4: "gate", 5: "gate", 6: "gate", 7: "gate", 2: "stress", 3: "stress", 8: "stress"}
	for _, m := range c.Metrics {
		if groups[m.ID] != m.Group {
			t.Errorf("metric %d group %s, want %s", m.ID, m.Group, groups[m.ID])
		}
	}
}

func TestConfigMissingDescriptionFailsLoad(t *testing.T) {
	b := strings.Replace(string(defaultConfigJSON), `"How long Strategy can keep paying`, `"`, 1)
	// blank out the whole first description
	i := strings.Index(string(defaultConfigJSON), `"description": "How long Strategy`)
	j := strings.Index(string(defaultConfigJSON)[i+20:], `"}`) + i + 20
	b = string(defaultConfigJSON)[:i] + `"description": ""` + string(defaultConfigJSON)[j+1:]
	if _, err := LoadConfig([]byte(b)); err == nil || !strings.Contains(err.Error(), "no description") {
		t.Fatalf("want a no-description error, got %v", err)
	}
}

func TestClassifyBoundaries(t *testing.T) {
	c, _ := DefaultConfig()
	cases := []struct {
		id   int
		v    float64
		want string
	}{
		{1, 24, "green"}, {1, 23.99, "amber"}, {1, 12, "amber"}, {1, 11.99, "red"},
		{2, 98, "green"}, {2, 97.99, "amber"}, {2, 92, "amber"}, {2, 91.99, "red"},
		{3, 1.2, "amber"}, {3, 1.2001, "green"}, {3, 1.0, "amber"}, {3, 0.99, "red"},
		{4, 2.0, "green"}, {4, 1.99, "amber"}, {4, 1.5, "amber"}, {4, 1.49, "red"},
		{5, 0, "green"}, {5, 0.01, "amber"}, {5, 0.5, "amber"}, {5, 0.51, "red"},
		{7, -9.99, "green"}, {7, -10, "amber"}, {7, -20, "amber"}, {7, -20.01, "red"},
		{8, 4, "green"}, {8, 5, "amber"}, {8, 8, "amber"}, {8, 9, "red"},
	}
	for _, tc := range cases {
		if got := c.Metrics[tc.id-1].Classify(tc.v); got != tc.want {
			t.Errorf("metric %d at %v = %s, want %s", tc.id, tc.v, got, tc.want)
		}
	}
}

func d(s string) time.Time { t, _ := time.Parse("2006-01-02", s); return t }

func week(end string, reserve, used float64, mstrSold float64) Weekly {
	e := d(end)
	return Weekly{
		Filed: e.AddDate(0, 0, 1), PeriodStart: e.AddDate(0, 0, -6), PeriodEnd: e, URL: "https://example.test/" + end,
		HasBTCTable: true, BTCHeld: found(853000), AvgCost: found(75409), AggCostUSDB: found(64.32),
		Reserve: found(reserve), USDCash: found(813.5e6), ReserveUsed: found(used),
		ATMFound: true, ATMShares: map[string]Val{"MSTR": found(mstrSold)}, ATMNotional: map[string]Val{}, ATMNetUSDM: map[string]Val{},
		RepoShares: map[string]Val{}, RepoUSDM: map[string]Val{},
	}
}

func TestComputeStatuses(t *testing.T) {
	cfg, _ := DefaultConfig()
	anc, _ := DefaultAnchors()
	ws := []Weekly{week("2026-11-29", 3.71e9, 0, 254144), week("2026-12-06", 3.70e9, 17.2e6, 4371371)}
	px := Prices{BTC: 47936, MSTR: 64.40, STRC: 87.06, EURUSD: 1.0813, Source: "test"}
	r := Compute(cfg, anc, ws, px, d("2026-12-06"))
	st := map[int]string{}
	for _, m := range r.Metrics {
		st[m.ID] = m.Status
	}
	want := map[int]string{1: "green", 2: "red", 3: "amber", 4: "green", 5: "green", 6: "green", 7: "green", 8: "green"}
	for id, w := range want {
		if st[id] != w {
			t.Errorf("metric %d = %s, want %s", id, st[id], w)
		}
	}
	// A reserve drop of more than 20% excluding dividends is a gate red.
	ws2 := []Weekly{week("2026-11-22", 4.75e9, 0, 1), week("2026-11-29", 3.73e9, 17e6, 1)}
	r2 := Compute(cfg, anc, ws2, px, d("2026-11-29"))
	if r2.Metrics[6].Status != "red" || r2.Rollup != cfg.Rollup.GateRed {
		t.Errorf("metric 7 = %s, rollup %q", r2.Metrics[6].Status, r2.Rollup)
	}
	// BTC sold inside 90 days is amber at 0.3% and red at 1%.
	ws3 := []Weekly{week("2026-11-22", 3.7e9, 0, 1), week("2026-11-29", 3.7e9, 0, 1)}
	ws3[0].BTCSold = found(2559) // 0.3%
	if m := Compute(cfg, anc, ws3, px, d("2026-11-29")).Metrics[4]; m.Status != "amber" {
		t.Errorf("0.3%% sold = %s", m.Status)
	}
	ws3[0].BTCSold = found(8530) // 1%
	if m := Compute(cfg, anc, ws3, px, d("2026-11-29")).Metrics[4]; m.Status != "red" {
		t.Errorf("1%% sold = %s", m.Status)
	}
}

func TestMissingInputsAreNotFoundNotEstimated(t *testing.T) {
	cfg, _ := DefaultConfig()
	anc, _ := DefaultAnchors()
	ws := []Weekly{week("2026-12-06", 3.70e9, 0, 1)}
	r := Compute(cfg, anc, ws, Prices{}, d("2026-12-06")) // no prices at all
	for _, id := range []int{1, 2, 3, 4} {
		m := r.Metrics[id-1]
		if m.Status != "not_found" || m.Value != nil || m.Display != "not found" {
			t.Errorf("metric %d without prices: %+v", id, m)
		}
	}
}

// TestParseRateOverFilings reports parse coverage over a directory of real
// 8-K files (<date>_8-K_<accession>.htm). Skipped unless MSTR_8K_DIR is set.
func TestParseRateOverFilings(t *testing.T) {
	dir := os.Getenv("MSTR_8K_DIR")
	if dir == "" {
		t.Skip("MSTR_8K_DIR not set")
	}
	files, _ := filepath.Glob(filepath.Join(dir, "*8-K*"))
	var weekly, hold, resv, atm, repo, rates int
	var miss []string
	for _, f := range files {
		b, _ := os.ReadFile(f)
		txt := HTMLToText(b)
		w, _ := ParseWeekly(txt)
		if strings.Contains(txt, "Aggregate BTC Holdings") {
			weekly++
			if w.BTCHeld.Found && w.AvgCost.Found {
				hold++
			} else {
				miss = append(miss, filepath.Base(f))
			}
		}
		if w.Reserve.Found {
			resv++
		}
		if w.ATMFound {
			atm++
		}
		if w.RepoFound {
			repo++
		}
		rates += len(w.Rates)
	}
	t.Logf("8-K files %d; weekly updates %d; holdings+cost parsed %d (%.1f%%); reserve %d; ATM table %d; repurchase table %d; rate notices %d; not parsed: %v",
		len(files), weekly, hold, 100*float64(hold)/float64(weekly), resv, atm, repo, rates, miss)
	if weekly > 0 && float64(hold)/float64(weekly) < 0.95 {
		t.Errorf("holdings parse rate %d/%d below 95%%", hold, weekly)
	}
}

func TestDividendFlagIgnoresBoilerplate(t *testing.T) {
	w, _ := ParseWeekly("These statements include statements regarding the tax-deferred return of capital treatment of dividends on our preferred stock.")
	if w.DividendFlag != "" {
		t.Errorf("boilerplate flagged: %q", w.DividendFlag)
	}
	w, _ = ParseWeekly("The board has decided to suspend the dividend on STRD Stock for the quarter.")
	if w.DividendFlag == "" {
		t.Error("a real suspension was not flagged")
	}
}

func TestParseRateIncreaseWording(t *testing.T) {
	w, _ := ParseWeekly("On June 29, 2026, Strategy announced that it will increase the regular dividend rate per annum on the Company's Variable Rate Series A Perpetual Stretch Preferred Stock (STRC) effective for semi-monthly periods with record dates on or after July 1, 2026, to 12.00%.")
	if len(w.Rates) != 1 || w.Rates[0].Verb != "increase" || w.Rates[0].RatePct != 12 || w.Rates[0].Effective.Format("2006-01-02") != "2026-07-01" {
		t.Fatalf("rates = %+v", w.Rates)
	}
}

func TestStaleAnchorWarning(t *testing.T) {
	cfg, _ := DefaultConfig()
	anc, _ := DefaultAnchors()
	ws := []Weekly{week("2026-12-27", 3.7e9, 0, 1), week("2027-01-03", 3.7e9, 0, 1)}
	px := Prices{BTC: 47000, MSTR: 64, STRC: 90, EURUSD: 1.08, Source: "test"}
	if r := Compute(cfg, anc, ws[:1], px, d("2026-12-27")); len(r.Warnings) != 0 {
		t.Errorf("anchor is current for 2026-12-27, got %v", r.Warnings)
	}
	r := Compute(cfg, anc, ws, px, d("2027-01-03"))
	if len(r.Warnings) == 0 || !strings.Contains(r.Warnings[0], "STALE ANCHOR") || !strings.Contains(r.Markdown(), "WARNING") {
		t.Errorf("want a stale-anchor warning after the 2026-12-31 quarter-end, got %v", r.Warnings)
	}
}

func TestReallocationIsNotCashLeaving(t *testing.T) {
	w, _ := ParseWeekly("During the period from November 16, 2026 to November 22, 2026, Strategy used $17.6 million of the USD Reserve to fund the payment of dividends on its preferred stock. On November 23, 2026, Strategy announced that its board of directors authorized management to reallocate up to $1.0 billion from the USD Reserve to USD Cash. As of November 22, 2026, after giving effect to the reallocation, the balances of the USD Reserve and USD Cash were $3.73 billion and $1.09 billion, respectively.")
	if !w.ReserveRealloc.Found || w.ReserveRealloc.V != 1.0e9 {
		t.Fatalf("realloc = %+v", w.ReserveRealloc)
	}
	cfg, _ := DefaultConfig()
	anc, _ := DefaultAnchors()
	a, b := week("2026-11-15", 4.75e9, 0, 1), week("2026-11-22", 3.73e9, 17.6e6, 1)
	b.ReserveRealloc = w.ReserveRealloc
	r := Compute(cfg, anc, []Weekly{a, b}, Prices{BTC: 47000, MSTR: 64, STRC: 90, EURUSD: 1.08, Source: "test"}, d("2026-11-22"))
	if m := r.Metrics[6]; m.Status != "green" {
		t.Errorf("reallocation week = %s (%s)", m.Status, m.Display)
	}
	// Without the stated reallocation the same drop is a red.
	b.ReserveRealloc = Val{}
	r = Compute(cfg, anc, []Weekly{a, b}, Prices{}, d("2026-11-22"))
	if m := r.Metrics[6]; m.Status != "red" {
		t.Errorf("unexplained drop = %s", m.Status)
	}
}

func TestCoverageInclCashAndEvents(t *testing.T) {
	cfg, _ := DefaultConfig()
	anc, _ := DefaultAnchors()
	a, b := week("2026-11-15", 4.75e9, 0, 1), week("2026-11-22", 3.73e9, 17.6e6, 1)
	b.USDCash = found(1.09e9)
	b.ReserveRealloc = found(1.0e9)
	r := Compute(cfg, anc, []Weekly{a, b}, Prices{BTC: 47000, MSTR: 64, STRC: 90, EURUSD: 1.08, Source: "test"}, d("2026-11-22"))
	var got bool
	for _, i := range r.Info {
		if i.Key == "coverage_incl_cash_months" && strings.Contains(i.Display, "reserve-only") {
			got = true
		}
	}
	if !got {
		t.Error("coverage including USD Cash row missing")
	}
	if len(r.Events) != 1 || !strings.Contains(r.Events[0].Text, "$1.00B") {
		t.Errorf("events = %+v", r.Events)
	}
	if r.Metrics[0].Value == nil || r.Metrics[0].Status == "" {
		t.Error("#1 must stay reserve-only and coloured")
	}
}

func TestParseCombinedPurchasedSoldHeader(t *testing.T) {
	const head = "BTC Update During Period August 10, 2026 to August 16, 2026 As of August 16, 2026 BTC Purchased / (Sold) (1) Aggregate Purchase / (Sale) Price (in millions) (2) Average Purchase / (Sale) Price (2) Aggregate BTC Holdings Aggregate Purchase Price (in billions) (2) Average Purchase Price (2) "
	w, ok := ParseWeekly(head + "- $ - $ - 840,447 $ 63.36 $ 75,385")
	if !ok || w.BTCHeld.V != 840447 || w.BTCSold.V != 0 {
		t.Fatalf("no-activity week: held %v sold %v", w.BTCHeld, w.BTCSold)
	}
	w, _ = ParseWeekly(head + "(1,000) $ (64.0) $ 64,000 839,447 $ 63.30 $ 75,385")
	if w.BTCHeld.V != 839447 || w.BTCSold.V != 1000 || w.BTCBought.V != 0 {
		t.Fatalf("sale in brackets: held %v sold %v bought %v", w.BTCHeld, w.BTCSold, w.BTCBought)
	}
}

func TestParseOlderLayouts(t *testing.T) {
	w, _ := ParseWeekly("ATM Updates ATM Program Summary During Period June 2, 2025 to June 8, 2025 As of June 8, 2025 Shares Sold Notional Value Net Proceeds Available Common ATM - - - $18,631.2 Securities Offered STRK ATM 626,639 STRK Shares $62.7 $66.4 $20,616.8 Securities Offered MSTR ATM 591,606 MSTR Shares - $200.5 $16,105.9 BTC Update")
	if !w.ATMFound || w.ATMShares["STRK"].V != 626639 || w.ATMNotional["STRK"].V != 62.7 || w.ATMShares["MSTR"].V != 591606 {
		t.Fatalf("old ATM table: %+v", w.ATMShares)
	}
	for text, want := range map[string]float64{
		"the Company increased the regular dividend rate per annum on the Company's Variable Rate Series A Perpetual Stretch Preferred Stock from 9.00% to 10.00% effective for monthly periods commencing on or after September 1, 2025.":               10,
		"Strategy increased the regular dividend rate per annum on the STRC Stock effective for monthly periods commencing on or after December 1, 2025 from 10.50% to 10.75%. Strategy announced this new rate via its website, www.strategy.com/strc.": 10.75,
	} {
		w, _ = ParseWeekly(text)
		if len(w.Rates) != 1 || w.Rates[0].RatePct != want || w.Rates[0].Verb != "increase" || w.Rates[0].Effective.IsZero() {
			t.Fatalf("past-tense notice, want %v: %+v", want, w.Rates)
		}
	}
	w, _ = ParseWeekly("Strategy will use its commercially reasonable efforts to sell class A common stock to raise proceeds sufficient to cover any deferred dividends that would have been due, plus Compounded STRF Dividends thereon.")
	if w.DividendFlag != "" {
		t.Fatalf("share terms flagged as a dividend event: %s", w.DividendFlag)
	}
	w, _ = ParseWeekly("As of August 23, 2026, the balances of the USD Reserve and USD Cash were as follows: • USD Reserve: $5.10 billion • USD Cash: $1.59 billion")
	if w.Reserve.V != 5.1e9 || w.USDCash.V != 1.59e9 {
		t.Fatalf("bulleted balances: %v %v", w.Reserve, w.USDCash)
	}
}

func TestRiskWordingIsNotADividendEvent(t *testing.T) {
	for _, s := range []string{
		"If our board of directors does not declare a dividend on our STRK Stock, the deferred dividend may be treated as an increase in the liquidation preference.",
		"Our board of directors may choose not to declare or pay dividends on our Preferred Stock for any reason.",
	} {
		if w, _ := ParseWeekly(s); w.DividendFlag != "" {
			t.Fatalf("flagged: %s", w.DividendFlag)
		}
	}
	w, _ := ParseWeekly("On May 1, 2027, the board of directors determined not to declare the monthly dividend on STRC Stock.")
	if w.DividendFlag == "" {
		t.Fatal("a real announcement was filtered out")
	}
}
