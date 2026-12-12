package mstrwatch

// Regression tests for the parser and engine faults found on 2026-12-07 while
// building the weekly history. Each one produced a wrong or missing status on
// real filings. Keep them.

import (
	"context"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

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

// Text condensed from Exhibit 99.1 filed for the week to 2026-10-11 (a US
// holiday week: the 8-K body was only a cover note).
const holidayExhibit = `<p>ATM Update On October 12, 2026, Strategy announced an update: During Period October 5, 2026 to October 11, 2026 As of October 11, 2026 Security Shares Sold Notional Value (in millions) Net Proceeds (in millions) Available for Issuance and Sale (in millions) STRF Stock - $ - $ - $ 1,619.3 STRC Stock - $ - $ - $ 17,510.8 STRK Stock - $ - $ - $ 2,100.0 STRD Stock - $ - $ - $ 4,014.8 MSTR Stock 125,183 $ - $ 21.0 (3) $ 18,807.6 Class A Common Stock Total $ 21.0</p>
<p>BTC Update On October 12, 2026, Strategy announced updates: During Period October 5, 2026 to October 11, 2026 As of October 11, 2026 BTC Purchased (1) Aggregate Purchase Price (in millions) (2) Average Purchase Price (2) Aggregate BTC Holdings Aggregate Purchase Price (in billions) (2) Average Purchase Price (2) 250 $ 21.5 $ 86,194 848,250 $ 64.00 $ 75,444</p>
<p>Repurchase Program Updates During Period October 5, 2026 to October 11, 2026 Security Shares Repurchased Aggregate Purchase Price (in millions) STRF Stock (1) - $ - 10.00% Series A STRC Stock (1) 1,932,145 $ 192.4 Variable Rate STRK Stock (1) - $ - 8.00% Series A STRD Stock (1) - $ - 10.00% Series A MSTR Stock (2) - $ - Class A Common Stock Total 1,932,145 $ 192.4</p>
<p>As of October 11, 2026, the balances of the USD Reserve and USD Cash were $4.88 billion and $640.5 million, respectively.</p>`

const holidayCover = `<html><p>Item 8.01 Other Events. On October 12, 2026, Strategy Inc issued a press release announcing certain capital markets and capital management updates. A copy is filed as <a href="mstr-ex99_1.htm">Exhibit 99.1</a>.</p></html>`

func TestHolidayWeekExhibitIsFetchedOnce(t *testing.T) {
	t.Run("linked", func(t *testing.T) { holidayWeek(t, holidayCover) })
	t.Run("not linked", func(t *testing.T) {
		holidayWeek(t, strings.Replace(holidayCover, ` href="mstr-ex99_1.htm"`, "", 1))
	})
}

func holidayWeek(t *testing.T, cover string) {
	var exhibits int32
	f := testFetcher(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == submissionsPath:
			w.Write([]byte(`{"filings":{"recent":{"accessionNumber":["0001193125-26-419726"],"filingDate":["2026-10-13"],"form":["8-K"],"primaryDocument":["cover.htm"]}}}`))
		case strings.HasSuffix(r.URL.Path, "mstr-ex99_1.htm"):
			atomic.AddInt32(&exhibits, 1)
			w.Write([]byte(holidayExhibit))
		case strings.HasSuffix(r.URL.Path, "index.json"):
			w.Write([]byte(`{"directory":{"item":[{"name":"cover.htm"},{"name":"mstr-ex99_1.htm"}]}}`))
		default:
			w.Write([]byte(cover))
		}
	})
	dir := t.TempDir()
	for i := 0; i < 2; i++ {
		if _, err := f.fetch(context.Background(), dir); err != nil {
			t.Fatal(err)
		}
	}
	if exhibits != 1 {
		t.Fatalf("exhibit fetched %d times", exhibits)
	}
	ws, _, err := LoadWeeklies(filepath.Join(dir, "filings"), filepath.Join(dir, "submissions.json"))
	if err != nil || len(ws) != 1 {
		t.Fatalf("%d weeklies, %v", len(ws), err)
	}
	w := ws[0]
	if w.BTCHeld.V != 848250 || w.BTCBought.V != 250 || w.ATMShares["MSTR"].V != 125183 || w.RepoShares["STRC"].V != 1932145 || w.Reserve.V != 4.88e9 || w.USDCash.V != 640.5e6 {
		t.Fatalf("parsed %+v", w)
	}
}

// The sentences that produced false "dividend skipped" reds (8-Ks filed
// 2025-07-07 and 2025-10-06).
func TestRealShareTermSentencesAreNotEvents(t *testing.T) {
	for _, s := range []string{
		"In addition, if our board of directors does not declare a dividend on our STRK Stock or STRF Stock in respect of any dividend period before the related dividend payment date, the deferred dividend may be treated as an increase in the liquidation preference of STRK Stock or STRF Stock for such purposes.",
		"Subject to limited exceptions for each of our STRF Stock and STRK Stock set forth in the applicable certificate of designations, our board of directors or any duly authorized committee thereof may choose not to declare or pay dividends, as applicable, or may pay less than the full amount of dividends, on our Preferred Stock for any reason.",
		"Strategy will use its commercially reasonable efforts over the following 60-day period to sell class A common stock to raise proceeds sufficient to cover any deferred dividends that would have been due, plus Compounded STRF Dividends thereon.",
	} {
		if w, _ := ParseWeekly(s); w.DividendFlag != "" {
			t.Errorf("flagged: %s", w.DividendFlag)
		}
	}
}

// Holiday week in the pre-Nov-2025 layout (Exhibit 99.1 for 6-12 Oct 2025).
func TestHolidayExhibitOlderLayout(t *testing.T) {
	w, _ := ParseWeekly(holidayExhibit2025)
	if w.BTCHeld.V != 640250 || w.BTCBought.V != 220 || w.ATMShares["STRF"].V != 170663 || w.ATMNotional["STRD"].V != 6.9 || w.ATMShares["MSTR"].V != 0 {
		t.Fatalf("parsed %+v", w)
	}
}

const holidayExhibit2025 = `ATM Update ATM Program Summary During Period October 6, 2025 to October 12, 2025 As of October 12, 2025 Shares Sold Notional Value (in millions) (1) Net Proceeds (in millions) (2) Available for Issuance and Sale (in millions) STRF ATM 170,663 STRF Shares $17.1 $19.8 $1,699.0 STRC ATM - - - $4,200.0 STRK ATM 16,873 STRK Shares $1.7 $1.7 $20,367.1 STRD ATM 68,775 STRD Shares $6.9 $5.8 $4,145.7 MSTR ATM - - - $15,908.8 Total $27.3 BTC Update During Period October 6, 2025 to October 12, 2025 As of October 12, 2025 BTC Acquired (1) Aggregate Purchase Price (in millions) (2) Average Purchase Price (2) Aggregate BTC Holdings Aggregate Purchase Price (in billions) (2) Average Purchase Price (2) 220 $ 27.2 $ 123,561 640,250 $ 47.38 $ 74,000`

func regDay(s string) time.Time { d, _ := time.Parse("2006-01-02", s); return d }

func regWeek(end string) Weekly {
	d := regDay(end)
	return Weekly{PeriodStart: d.AddDate(0, 0, -6), PeriodEnd: d, Filed: d.AddDate(0, 0, 1)}
}

func TestMissingWeekIsWarned(t *testing.T) {
	cfg, _ := DefaultConfig()
	a, _ := DefaultAnchors()
	has := func(ws []Weekly) bool {
		for _, s := range Compute(cfg, a, ws, Prices{}, regDay("2026-12-06")).Warnings {
			if strings.HasPrefix(s, "MISSING WEEK") {
				return true
			}
		}
		return false
	}
	if has([]Weekly{regWeek("2026-11-29"), regWeek("2026-12-06")}) {
		t.Fatal("warned with no gap")
	}
	if !has([]Weekly{regWeek("2026-11-22"), regWeek("2026-12-06")}) {
		t.Fatal("gap not warned")
	}
}

// Zero holdings once gave +Inf on #5, which broke the whole status file.
func TestZeroHoldingsNeverReachesTheStatusFile(t *testing.T) {
	cfg, _ := DefaultConfig()
	a, _ := DefaultAnchors()
	w := regWeek("2026-12-06")
	w.BTCHeld, w.BTCSold = Val{V: 0, Found: true}, Val{V: 100, Found: true}
	r := Compute(cfg, a, []Weekly{w}, Prices{}, w.PeriodEnd)
	if r.Metrics[4].Status != "not_found" {
		t.Fatalf("#5 = %s %s", r.Metrics[4].Status, r.Metrics[4].Display)
	}
	if _, err := json.Marshal(r); err != nil {
		t.Fatal(err)
	}
}

// The first STRC rise has no earlier notice to compare with.
func TestFirstRateRiseIsAmber(t *testing.T) {
	cfg, _ := DefaultConfig()
	a, _ := DefaultAnchors()
	w := regWeek("2025-09-07")
	w.Rates = []RateNotice{{Verb: "increase", RatePct: 10, Effective: regDay("2025-09-01")}}
	if m := Compute(cfg, a, []Weekly{w}, Prices{}, w.PeriodEnd).Metrics[5]; m.Status != "amber" {
		t.Fatalf("#6 = %s %s", m.Status, m.Display)
	}
}

// Weeks filed as "nothing bought or sold" (8-Ks of 2026-03-30, 2026-09-08 and
// 2026-07-06) are zero activity, not a gap.
func TestQuietWeekIsZeroActivity(t *testing.T) {
	w, ok := ParseWeekly("ATM and BTC Update for the Period March 23, 2026 to March 29, 2026 On March 30, 2026, Strategy Inc announced that, during the period between March 23, 2026 and March 29, 2026, Strategy did not sell any shares under its at-the-market offering program and did not purchase any bitcoin. As of March 29, 2026, Strategy holds approximately 762,099 bitcoin that were acquired at an aggregate purchase price of $57.69 billion and an average purchase price of approximately $75,694 per bitcoin, inclusive of fees and expenses.")
	if !ok || isoDay(w.PeriodStart) != "2026-03-23" || isoDay(w.PeriodEnd) != "2026-03-29" {
		t.Fatalf("period: ok=%v %s to %s", ok, isoDay(w.PeriodStart), isoDay(w.PeriodEnd))
	}
	if !w.ATMFound || !w.ATMShares["MSTR"].Found || w.ATMShares["MSTR"].V != 0 || !w.HasBTCTable ||
		w.BTCHeld.V != 762099 || w.AvgCost.V != 75694 || !w.BTCSold.Found || w.BTCSold.V != 0 {
		t.Fatalf("not zero activity: %+v", w)
	}

	w, _ = ParseWeekly("during the period between August 31, 2026 and September 7, 2026, Strategy did not sell any shares under its at-the-market offering program and did not purchase or sell any bitcoin. As of September 7, 2026, Strategy holds approximately 845,050 bitcoin that were acquired at an aggregate purchase price of $63.73 billion and an average purchase price of approximately $75,412 per bitcoin. Repurchase Program Updates During Period August 31, 2026 to September 7, 2026 Security Shares Repurchased Aggregate Purchase Price (in millions) STRC Stock (1) 1,810,885 $ 176.3 Variable Rate")
	if w.BTCHeld.V != 845050 || !w.ATMFound || w.RepoShares["STRC"].V != 1810885 {
		t.Fatalf("sentence plus repurchase table: %+v", w)
	}

	w, _ = ParseWeekly("announced that, during the period between June 29, 2026 and July 5, 2026, Strategy did not sell any shares under its at-the-market offering program. Repurchase Program Updates announced that, during the period between June 29, 2026 and July 5, 2026, Strategy did not purchase any shares under its share repurchase programs.")
	if !w.ATMFound || !w.RepoFound || w.HasBTCTable {
		t.Fatalf("no sales and no repurchases: %+v", w)
	}
}
