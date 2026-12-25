package stockfacts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ft/internal/seccontact"
	"ft/internal/store"
)

type row struct {
	Start string  `json:"start,omitempty"`
	End   string  `json:"end"`
	Val   float64 `json:"val"`
	Form  string  `json:"form"`
	Filed string  `json:"filed"`
}

func doc(tags map[string][]row) []byte {
	unit := func(t string) string {
		if strings.Contains(t, "PerShare") {
			return "USD/shares"
		}
		if strings.Contains(t, "Shares") {
			return "shares"
		}
		return "USD"
	}
	g := map[string]any{}
	for t, r := range tags {
		g[t] = map[string]any{"units": map[string]any{unit(t): r}}
	}
	b, _ := json.Marshal(map[string]any{"entityName": "Test Co", "facts": map[string]any{"us-gaap": g}})
	return b
}

// Two years of a company with calendar quarters: quarters of 10, 20, 30, 40 then 50, 60, 70, 80; the reports give the year to
// date for revenue, single quarters for earnings per share, and never the fourth quarter on its own.
func sample() map[string][]row {
	q := []row{
		{"2023-01-01", "2023-03-31", 10, "10-Q", "2023-05-01"}, {"2023-01-01", "2023-06-30", 30, "10-Q", "2023-08-01"},
		{"2023-01-01", "2023-09-30", 60, "10-Q", "2023-11-01"}, {"2023-01-01", "2023-12-31", 100, "10-K", "2024-02-15"},
		{"2024-01-01", "2024-03-31", 50, "10-Q", "2024-05-01"}, {"2024-01-01", "2024-06-30", 110, "10-Q", "2024-08-01"},
		{"2024-01-01", "2024-09-30", 180, "10-Q", "2024-11-01"}, {"2024-01-01", "2024-12-31", 260, "10-K", "2025-02-15"},
		{"2023-01-01", "2023-12-31", 999, "10-K", "2025-02-15"}, // restated a year later: ignored
		{"2024-01-01", "2024-12-31", 777, "8-K", "2025-01-20"},  // not a report
	}
	eps := []row{
		{"2023-01-01", "2023-03-31", 1, "10-Q", "2023-05-01"}, {"2023-04-01", "2023-06-30", 1, "10-Q", "2023-08-01"},
		{"2023-07-01", "2023-09-30", 1, "10-Q", "2023-11-01"}, {"2023-01-01", "2023-09-30", 3, "10-Q", "2023-11-01"},
		{"2023-01-01", "2023-12-31", 5, "10-K", "2024-02-15"}, // fourth quarter 2
	}
	bal := func(a, b float64) []row {
		return []row{{"", "2023-09-30", a, "10-Q", "2023-11-01"}, {"", "2023-12-31", b, "10-K", "2024-02-15"}}
	}
	return map[string][]row{"Revenues": q, "EarningsPerShareDiluted": eps, "Assets": bal(150, 200), "Liabilities": bal(90, 120), "StockholdersEquity": bal(60, 80),
		"AssetsCurrent": bal(40, 60), "LiabilitiesCurrent": bal(20, 40), "InventoryNet": {{"", "2023-12-31", 20, "10-K", "2024-02-15"}},
		"LongTermDebtNoncurrent": bal(30, 40), "LongTermDebtCurrent": bal(5, 6), "CommercialPaper": bal(1, 4), "NetIncomeLoss": q[:4],
		"CommonStockSharesOutstanding": append(bal(10, 10), row{"", "2024-12-31", 10, "10-K", "2025-02-15"})}
}

func parsed(t *testing.T, tags map[string][]row) []Fact {
	t.Helper()
	_, f, err := Parse(doc(tags))
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func last(m Metric) Point { return m.Points[len(m.Points)-1] }

func TestQuartersAndSums(t *testing.T) {
	f := parsed(t, sample())
	q := quarters(f, tagRevenue)
	if len(q) != 8 {
		t.Fatalf("quarters: %+v", q)
	}
	for i, x := range q {
		if x.v != float64(10*(i+1)) {
			t.Fatalf("quarter %d = %v", i, x.v)
		}
	}
	tr := trailing(f, tagRevenue)
	// 40+50+60+70 to September 2024, known on 1 November
	if s := tr["2024-09-30"]; s.v != 220 || s.filed != "2024-11-01" {
		t.Fatalf("four quarters: %+v", s)
	}
	if s := tr["2023-12-31"]; s.v != 100 || s.filed != "2024-02-15" { // the first figure, not the restated 999
		t.Fatalf("as first filed: %+v", s)
	}
	if len(tr) != 5 {
		t.Fatalf("%d sums", len(tr))
	}
	// one missing quarter blanks every sum that needs it
	tags := sample()
	tags["Revenues"] = append(append([]row{}, tags["Revenues"][:5]...), tags["Revenues"][6:]...) // no half year 2024
	tr = trailing(parsed(t, tags), tagRevenue)
	if _, ok := tr["2024-06-30"]; ok || len(tr) != 3 || tr["2024-12-31"].v != 260 {
		t.Fatalf("missing quarter: %+v", tr)
	}
	// a second tag that counts only part of the revenue is never mixed in
	tags = sample()
	for _, r := range tags["Revenues"][:8] {
		r.Val /= 2
		tags["RevenueFromContractWithCustomerExcludingAssessedTax"] = append(tags["RevenueFromContractWithCustomerExcludingAssessedTax"], r)
	}
	if tr = trailing(parsed(t, tags), tagRevenue); tr["2024-09-30"].v != 220 || tr["2024-12-31"].v != 260 {
		t.Fatalf("mixed tags: %+v", tr)
	}
}

func TestRatiosAndNoLookAhead(t *testing.T) {
	closes := []Close{{"2023-11-03", 20}, {"2024-02-09", 25}, {"2024-02-16", 30}, {"2024-08-30", 40}}
	sh := Build(parsed(t, sample()), nil, closes)
	for k, want := range map[string]float64{"assets": 200, "liabilities": 120, "debt": 50, "current_ratio": 1.5, "quick_ratio": 1, "debt_to_assets": 25, "roe": 125, "roa": 50, "eps": 5, "eps_q": 2} {
		if p := last(sh.Filed[k]); math.Abs(p.Value-want) > 1e-9 || p.End != "2023-12-31" || p.Filed != "2024-02-15" {
			t.Fatalf("%s = %+v, want %v", k, p, want)
		}
	}
	w := sh.Weekly.Values
	// before 15 February there are not four quarters yet: blank, although the year had ended
	if w["pe"][0] != nil || w["pe"][1] != nil || w["pe"][2] == nil || *w["pe"][2] != 6 || math.Abs(*w["earnings_yield"][2]-100.0/6) > 1e-9 {
		t.Fatalf("P/E %v", w["pe"])
	}
	if *w["market_cap"][1] != 250 || *w["pb"][1] != 250.0/60 || *w["pb"][2] != 300.0/80 || *w["ps"][2] != 3 {
		t.Fatal("market value, P/B or P/S")
	}
	// by August the last balance sheet is too old
	if w["market_cap"][3] != nil || w["pb"][3] != nil || w["pe"][3] != nil {
		t.Fatal("an old report was carried")
	}
	// prefix: closes and reports after a day never change what was shown on it
	var early []Fact
	for _, f := range parsed(t, sample()) {
		if f.Filed <= "2024-02-16" {
			early = append(early, f)
		}
	}
	short := Build(early, nil, closes[:3])
	for k, v := range short.Weekly.Values {
		for i := range v {
			if (v[i] == nil) != (w[k][i] == nil) || (v[i] != nil && *v[i] != *w[k][i]) {
				t.Fatalf("%s changed at %d", k, i)
			}
		}
	}
}

func TestLossAndSplits(t *testing.T) {
	tags := sample()
	tags["EarningsPerShareDiluted"][4].Val = -5
	sh := Build(parsed(t, tags), nil, []Close{{"2024-02-16", 30}})
	if sh.Weekly.Values["pe"][0] != nil || *sh.Weekly.Values["earnings_yield"][0] >= 0 {
		t.Fatal("a loss has no P/E and a negative yield")
	}
	// a 2 for 1 split after the reports: the price is already halved, so P/E, P/B and market value stay the same
	a, b := Build(parsed(t, sample()), nil, []Close{{"2024-02-16", 30}}), Build(parsed(t, sample()), []Split{{"2024-03-01", 2}}, []Close{{"2024-02-16", 15}})
	for k := range a.Weekly.Values {
		if *a.Weekly.Values[k][0] != *b.Weekly.Values[k][0] {
			t.Fatalf("%s changed with the split", k)
		}
	}
	if b.Filed["shares"].Points[0].Value != 20 || last(b.Filed["eps"]).Value != 2.5 {
		t.Fatal("not in today's share count")
	}
	// a spin-off entry restates the price but not the share count
	c := Build(parsed(t, sample()), []Split{{"2024-03-01", 1.086}}, []Close{{"2024-02-16", 30 / 1.086}})
	if c.Filed["shares"].Points[0].Value != 10 || math.Abs(*c.Weekly.Values["market_cap"][0]-300) > 1e-9 {
		t.Fatal("spin-off")
	}
}

func TestLiabilitiesAndSharesFallBack(t *testing.T) {
	tags := sample()
	delete(tags, "Liabilities")
	delete(tags, "CommonStockSharesOutstanding")
	tags["StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"] = []row{{"", "2023-12-31", 85, "10-K", "2024-02-15"}}
	tags["WeightedAverageNumberOfSharesOutstandingBasic"] = []row{{"2024-10-01", "2024-12-31", 9, "10-K", "2025-02-15"}, {"2024-01-01", "2024-12-31", 8, "10-K", "2025-02-15"}}
	sh := Build(parsed(t, tags), nil, nil)
	if last(sh.Filed["liabilities"]).Value != 115 || last(sh.Filed["shares"]).Value != 9 || sh.SharesSource != "average for the quarter" {
		t.Fatalf("%+v %q", sh.Filed["liabilities"], sh.SharesSource)
	}
}

func TestMinorityShareStaysOut(t *testing.T) {
	tags := sample()
	tags["ProfitLoss"], tags["NetIncomeLoss"] = tags["Revenues"][:8], append([]row{}, tags["Revenues"][4:7]...) // own profit has no full year
	if p := Build(parsed(t, tags), nil, nil).Filed["net_income"].Points; len(p) != 0 {
		t.Fatalf("%+v", p)
	}
	delete(tags, "NetIncomeLoss")
	if p := Build(parsed(t, tags), nil, nil).Filed["net_income"]; last(p).Value != 260 {
		t.Fatalf("%+v", p)
	}
}

func TestNotACompany(t *testing.T) {
	for _, drop := range []string{"Revenues", "EarningsPerShareDiluted"} { // a gold trust has neither
		tags := sample()
		delete(tags, drop)
		if _, _, err := Parse(doc(tags)); !errors.Is(err, ErrNotUS) {
			t.Fatalf("without %s: %v", drop, err)
		}
	}
	tags := sample()
	for k := range tags {
		for i := range tags[k] {
			tags[k][i].Form = "20-F"
		}
	}
	if _, _, err := Parse(doc(tags)); !errors.Is(err, ErrNotUS) {
		t.Fatalf("foreign filer: %v", err)
	}
	ciks := map[string]string{"DJT": "1", "DJTWW": "1", "NOW": "2", "NO": "3"}
	if !warrant("DJTWW", ciks) || warrant("NOW", ciks) || warrant("DJT", ciks) {
		t.Fatal("warrant")
	}
}

func TestLoader(t *testing.T) {
	t.Setenv(seccontact.Env, "Test test@example.invalid")
	st, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	broken := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.Header.Get("User-Agent") == "Test test@example.invalid") != strings.HasPrefix(r.URL.Path, "/sec") {
			t.Errorf("the contact goes to the SEC only: %s", r.URL.Path)
		}
		switch p := r.URL.Path; {
		case strings.HasSuffix(p, "company_tickers.json"):
			fmt.Fprint(w, `{"0":{"cik_str":1,"ticker":"AAPL"},"1":{"cik_str":2,"ticker":"MSFT"}}`)
		case strings.Contains(p, "CIK0000000001") && !broken:
			w.Write(doc(sample()))
		case strings.Contains(p, "/yahoo/AAPL"):
			fmt.Fprint(w, `{"chart":{"result":[{"meta":{"gmtoffset":-18000,"currency":"USD"},"timestamp":[1708007400,1708093800,1708439400],"events":{"splits":{"x":{"date":1709303400,"numerator":2,"denominator":1}}},"indicators":{"quote":[{"close":[29,30,31]}]}}]}}`)
		case broken && strings.Contains(p, "CIK"):
			w.WriteHeader(http.StatusForbidden)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()
	l := NewLoader(st.DB)
	l.SECData, l.SECWeb, l.Yahoo, l.SECGap, l.YahooGap = srv.URL+"/sec", srv.URL+"/sec", srv.URL+"/yahoo", 0, 0
	l.sec = srv.Client()
	ctx := context.Background()
	if err := l.Run(ctx); err != nil {
		t.Fatal(err)
	}
	c, err := Get(ctx, st.DB, "AAPL", time.Now())
	if err != nil || c.Status != "ok" || c.Sheet == nil || strings.Join(c.Sheet.Weekly.Dates, " ") != "2024-02-16 2024-02-20" || c.Sheet.Filed["shares"].Points[0].Value != 20 {
		t.Fatalf("%+v %v", c, err)
	}
	if c, _ := Get(ctx, st.DB, "MSFT", time.Now()); c.Status != "not_available" || c.Sheet != nil {
		t.Fatalf("no SEC file: %+v", c)
	}
	if c, _ := Get(ctx, st.DB, "NOPE", time.Now()); c.Status != "not_available" {
		t.Fatalf("never looked up: %+v", c)
	}
	broken = true // a refusal keeps the last good figures
	if err := l.Run(ctx); err != nil {
		t.Fatal(err)
	}
	c, _ = Get(ctx, st.DB, "AAPL", time.Now().AddDate(0, 0, 16))
	if c.Status != "error" || c.Sheet == nil || !c.Stale {
		t.Fatalf("after a refusal: %+v", c)
	}
	var n int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM series_def`).Scan(&n); err != nil && !errors.Is(err, sql.ErrNoRows) || n != 0 {
		t.Fatalf("touched the shared series: %d %v", n, err)
	}
}
