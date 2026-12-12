package mstrwatch

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
	"time"
)

func pastAnchor(t *testing.T, day string) (*Config, *Anchors, *Anchors) {
	t.Helper()
	cfg, err := DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	a, err := DefaultAnchors()
	if err != nil {
		t.Fatal(err)
	}
	return cfg, a, a.At(regDay(day))
}

func histWeek(end string) Weekly {
	w := regWeek(end)
	w.BTCHeld = found(600000)
	return w
}

var histPx = Prices{BTC: 100000, MSTR: 300, STRC: 98, EURUSD: 1.1}

func TestAnchorInForceByDate(t *testing.T) {
	_, a, _ := pastAnchor(t, "2026-01-01")
	for day, want := range map[string]string{
		"2025-05-02": "2025-05-02", "2025-07-27": "2025-05-02", "2025-08-03": "2025-07-31",
		"2025-11-02": "2025-10-30", "2026-03-01": "2026-02-13", "2026-05-03": "2026-04-26",
		"2026-10-18": "2026-07-24", "2026-10-25": "2026-10-25", "2026-12-06": "2026-10-25",
	} {
		if got := a.At(regDay(day)); got == nil || got.AnchorDate != want {
			t.Errorf("%s: got %+v, want %s", day, got, want)
		}
	}
	if a.At(regDay("2025-05-01")) != nil {
		t.Error("anchor before the oldest one")
	}
	if a.At(regDay("2026-12-06")) != a {
		t.Error("current weeks must use the current anchor itself")
	}
}

func TestAnchorDataIsSourced(t *testing.T) {
	_, a, _ := pastAnchor(t, "2026-01-01")
	sec := func(u string) {
		if !strings.HasPrefix(u, "https://www.sec.gov/Archives/edgar/data/1050446/") {
			t.Errorf("not a filing link: %q", u)
		}
	}
	// A key in the wrong place would otherwise be dropped without a word.
	var top struct {
		History map[string]json.RawMessage `json:"history"`
	}
	if err := json.Unmarshal(defaultAnchorsJSON, &top); err != nil {
		t.Fatal(err)
	}
	known := map[string]bool{"note": true, "usd_reserve_established": true, "usd_reserve_source_url": true,
		"usd_cash_established": true, "usd_cash_source_url": true, "anchors": true, "events": true, "weeks": true}
	for k := range top.History {
		if !known[k] {
			t.Errorf("unexpected history key %q", k)
		}
	}
	if n := len(a.History.Weeks); n != 9 {
		t.Errorf("%d manual weeks, want 9", n)
	}
	prev := ""
	for _, o := range a.History.Anchors {
		sec(o.SourceURL)
		if o.AnchorDate <= prev || o.AnchorDate >= a.AnchorDate || o.Form == "" || o.SourceFiled == "" {
			t.Errorf("anchor %s: out of order or unlabelled", o.AnchorDate)
		}
		prev = o.AnchorDate
		if len(o.Preferred) != 4 || o.BasicShares <= 0 || o.DebtPrincipalM <= 0 || o.STRERatePct != 10 {
			t.Errorf("anchor %s: incomplete", o.AnchorDate)
		}
	}
	// When a new quarter replaces the top-level anchor, the old one must move
	// into the history list, or its weeks silently fall back a quarter.
	cur, err := time.Parse("2006-01-02", a.QuarterEnd)
	if err != nil {
		t.Fatal(err)
	}
	want := isoDay(latestQuarterEnd(cur.AddDate(0, 0, -1)))
	if got := a.History.Anchors[len(a.History.Anchors)-1].QuarterEnd; got != want {
		t.Errorf("newest history anchor is %s, want %s", got, want)
	}
	for _, e := range a.History.Events {
		sec(e.SourceURL)
	}
	for d, w := range a.History.Weeks {
		sec(w.SourceURL)
		if d >= a.AnchorDate {
			t.Errorf("manual week %s reaches the current table", d)
		}
	}
}

// The current table must not change because history data was added.
func TestCurrentTableIgnoresHistory(t *testing.T) {
	cfg, a, _ := pastAnchor(t, "2026-01-01")
	ws := []Weekly{histWeek("2025-11-30"), histWeek("2026-03-08"), week("2026-12-06", 3.7e9, 0, 4000000)}
	ws[2].BTCHeld = found(853000)
	bare := *a
	bare.History = nil
	if with, without := Compute(cfg, a, ws, histPx, regDay("2026-12-06")), Compute(cfg, &bare, ws, histPx, regDay("2026-12-06")); !reflect.DeepEqual(with, without) {
		t.Fatalf("differs:\n%+v\n%+v", with, without)
	}
}

func lastNote(r Result) string { return r.Notes[len(r.Notes)-1] }

func TestOfferingsBuybackAndManualWeeks(t *testing.T) {
	for _, c := range []struct {
		day, note string
		senior    float64
	}{
		// Before the STRD offering: the Q1 2025 anchor alone.
		{"2025-06-08", "preferred $1970M", 0},
		{"2026-05-17", "", 0},
		{"2026-05-31", "", 0},
	} {
		cfg, a, old := pastAnchor(t, c.day)
		ws := []Weekly{histWeek(c.day)}
		if c.day == "2025-06-08" {
			// Manual weeks 05-11 to 06-01 add STRK and STRF and MSTR shares.
			ws = []Weekly{histWeek("2025-05-11"), histWeek("2025-05-18"), histWeek("2025-05-25"), histWeek("2025-06-01"), histWeek(c.day)}
			r := Compute(cfg, old, ws, histPx, regDay(c.day))
			// 850 + 875.158 + STRK 192.801 + STRF 47.939; shares + 5,782,583.
			if !strings.Contains(lastNote(r), "preferred $1966M") || !strings.Contains(lastNote(r), "basic shares 279.19M") {
				t.Errorf("manual weeks: %s", lastNote(r))
			}
			continue
		}
		r := Compute(cfg, old, ws, histPx, regDay(c.day))
		debt := 8213.75
		if c.day == "2026-05-31" {
			debt = 6713.75 // after the 2026-05-19 repurchase
		}
		senior := debt + 1283.969 + 8540 + 1402.074 + 1402.422 + 775*1.1
		if v := r.Metrics[3].Value; v == nil || math.Abs(*v-600000*100000/1e6/senior) > 1e-9 {
			t.Errorf("%s: #4 = %v, want senior %.3f (%s)", c.day, v, senior, a.AnchorDate)
		}
	}
	// STRD and STRE arrive on their offering dates.
	cfg, _, old := pastAnchor(t, "2025-06-15")
	before := Compute(cfg, old, []Weekly{histWeek("2025-06-08")}, histPx, regDay("2025-06-08"))
	after := Compute(cfg, old, []Weekly{histWeek("2025-06-15")}, histPx, regDay("2025-06-15"))
	if !strings.Contains(lastNote(before), "preferred $1725M") || !strings.Contains(lastNote(after), "preferred $2902M") {
		t.Errorf("STRD: %s / %s", lastNote(before), lastNote(after))
	}
	cfg, _, old = pastAnchor(t, "2025-11-16")
	before = Compute(cfg, old, []Weekly{histWeek("2025-11-09")}, histPx, regDay("2025-11-09"))
	after = Compute(cfg, old, []Weekly{histWeek("2025-11-16")}, histPx, regDay("2025-11-16"))
	if !strings.Contains(lastNote(before), "preferred $6690M") || !strings.Contains(lastNote(after), "preferred $7543M") {
		t.Errorf("STRE: %s / %s", lastNote(before), lastNote(after))
	}
}

// The week over the September 2026 quarter end has two blocks in one filing.
func TestSplitWeekRepurchases(t *testing.T) {
	cfg, _, old := pastAnchor(t, "2026-10-04")
	w := histWeek("2026-10-04")
	w.RepoShares = map[string]Val{"STRC": found(740634)} // what the parser reads
	r := Compute(cfg, old, []Weekly{w}, histPx, w.PeriodEnd)
	// 10460.578 - 177.380 + STRF, STRK, STRD 4088.465 + STRE 852.5.
	if !strings.Contains(lastNote(r), "preferred $15224M") {
		t.Fatalf("%s", lastNote(r))
	}
}

func TestPoolsNotYetSetUpCountAsZeroInHistoryOnly(t *testing.T) {
	cfg, a, old := pastAnchor(t, "2025-06-08")
	r := Compute(cfg, old, []Weekly{histWeek("2025-06-08")}, histPx, regDay("2025-06-08"))
	if m := r.Metrics[2]; m.Value == nil || !strings.Contains(m.Inputs, "USD assets $0M") {
		t.Fatalf("#3 before the reserve: %+v", m)
	}
	if r.Metrics[0].Value != nil {
		t.Fatalf("#1 has no reserve to measure: %+v", r.Metrics[0])
	}
	// Reserve set up, USD Cash not yet: a missing reserve is still not found.
	_, _, old = pastAnchor(t, "2025-12-28")
	if m := Compute(cfg, old, []Weekly{histWeek("2025-12-28")}, histPx, regDay("2025-12-28")).Metrics[2]; m.Value != nil {
		t.Fatalf("#3 with an unread reserve: %+v", m)
	}
	// The announced reserve covers the week that was filed with it.
	_, _, old = pastAnchor(t, "2025-11-30")
	r = Compute(cfg, old, []Weekly{histWeek("2025-11-30")}, histPx, regDay("2025-11-30"))
	if m := r.Metrics[0]; m.Value == nil || !strings.Contains(m.Inputs, "reserve $1440M") {
		t.Fatalf("#1 at the announcement: %+v", m)
	}
	// On the current anchor a missing USD Cash figure is never zero.
	w := histWeek("2026-12-06")
	w.Reserve = found(3.7e9)
	if m := Compute(cfg, a, []Weekly{w}, histPx, w.PeriodEnd).Metrics[2]; m.Value != nil {
		t.Fatalf("#3 current: %+v", m)
	}
}
