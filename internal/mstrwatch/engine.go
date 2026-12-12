package mstrwatch

import (
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"time"
)

// Anchors is the hand-extracted 10-Q baseline that weekly 8-K flows roll
// forward from.
type Anchors struct {
	AnchorDate       string  `json:"anchor_date"`
	SourceURL        string  `json:"source_url"`
	SourceFiled      string  `json:"source_filed"`
	QuarterEnd       string  `json:"quarter_end"`
	BasicShares      float64 `json:"basic_shares"`
	DebtPrincipalM   float64 `json:"debt_principal_usd_m"`
	DebtInterestM    float64 `json:"debt_annual_interest_usd_m"`
	SecuredInterestM float64 `json:"secured_debt_annual_interest_usd_m"`
	Preferred        map[string]struct {
		NotionalM float64 `json:"notional_usd_m"`
		RatePct   float64 `json:"rate_pct"`
	} `json:"preferred"`
	STREEURM    float64 `json:"stre_eur_m"`
	STRERatePct float64 `json:"stre_rate_pct"`
	// Form names the filing in source labels; empty means the current anchor.
	Form    string   `json:"form,omitempty"`
	History *History `json:"history,omitempty"`

	past *History // set by At on an earlier anchor
}

func DefaultAnchors() (*Anchors, error) {
	var a Anchors
	if err := json.Unmarshal(defaultAnchorsJSON, &a); err != nil {
		return nil, err
	}
	return &a, nil
}

// History holds what the weekly history of the anchored metrics needs for
// weeks before the current anchor. The current table never uses it.
type History struct {
	ReserveEstablished string                `json:"usd_reserve_established"`
	CashEstablished    string                `json:"usd_cash_established"`
	Anchors            []Anchors             `json:"anchors"` // oldest first
	Events             []CapEvent            `json:"events"`
	Weeks              map[string]ManualWeek `json:"weeks"` // by period end
}

// CapEvent is a change to the capital structure that no weekly ATM or
// repurchase table carries, such as an underwritten offering.
type CapEvent struct {
	Date      string             `json:"date"`
	What      string             `json:"what"`
	SourceURL string             `json:"source_url"`
	Preferred map[string]float64 `json:"preferred_usd_m"`
	STREEURM  float64            `json:"stre_eur_m"`
	DebtM     float64            `json:"debt_usd_m"`
}

// ManualWeek replaces one week's ATM sales, and if given its repurchases, with
// figures read by hand from the filing, where the parser reads none or only
// part of them.
type ManualWeek struct {
	SourceURL  string             `json:"source_url"`
	Why        string             `json:"why"`
	MSTRShares float64            `json:"mstr_shares"`
	Preferred  map[string]float64 `json:"preferred_usd_m"`
	ReserveM   float64            `json:"reserve_usd_m"`
	// Repurchased, when given, replaces the week's repurchases too (shares).
	Repurchased map[string]float64 `json:"repurchased_shares"`
}

// At returns the anchor in force on d: the latest one dated on or before d,
// which is a itself from its own anchor date on. It returns nil before the
// oldest anchor.
func (a *Anchors) At(d time.Time) *Anchors {
	day := isoDay(d)
	if day >= a.AnchorDate {
		return a
	}
	if a.History == nil {
		return nil
	}
	for i := len(a.History.Anchors) - 1; i >= 0; i-- {
		if old := a.History.Anchors[i]; day >= old.AnchorDate {
			old.past = a.History
			return &old
		}
	}
	return nil
}

// Prices are the market inputs for one run. A zero value means not found.
type Prices struct {
	BTC, MSTR, STRC, EURUSD                 float64
	BTCDate, MSTRDate, STRCDate, EURUSDDate string
	BTCSource                               string // source and timestamp convention for the BTC price
	Source                                  string
}

type Source struct {
	Label string `json:"label"`
	URL   string `json:"url"`
	Filed string `json:"filed,omitempty"`
}

type Metric struct {
	ID          int      `json:"id"`
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Group       string   `json:"group"`
	Unit        string   `json:"unit"`
	Value       *float64 `json:"value"` // nil = not found
	Display     string   `json:"display"`
	Status      string   `json:"status"` // green | amber | red | not_found
	Rule        string   `json:"rule"`
	Description string   `json:"description"`
	Inputs      string   `json:"inputs"`
	NotFound    []string `json:"not_found,omitempty"`
	Sources     []Source `json:"sources"`
}

type InfoItem struct {
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Display     string   `json:"display"`
	Description string   `json:"description"`
	Sources     []Source `json:"sources"`
}

type Result struct {
	AsOf         string     `json:"as_of"`
	LatestFiling string     `json:"latest_filing"`
	Metrics      []Metric   `json:"metrics"`
	Info         []InfoItem `json:"info"`
	Rollup       string     `json:"rollup"`
	Notes        []string   `json:"notes,omitempty"`
	Warnings     []string   `json:"warnings,omitempty"`
	Events       []Event    `json:"events,omitempty"`
}

func fp(v float64) *float64 { return &v }

type state struct {
	pref     map[string]float64 // USD m by series, rolled forward
	prefRate map[string]float64
	shares   float64
	lastWeek *Weekly
	prevWeek *Weekly
	used     []Weekly // 8-Ks after the anchor, up to asof
	notes    []string
}

func isoDay(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.Format("2006-01-02")
}

// Compute evaluates the eight metrics as of the given date (the last day of
// the reporting week, e.g. 2026-12-06). All weekly 8-Ks with PeriodEnd <= asof
// are used.
func Compute(cfg *Config, a *Anchors, ws []Weekly, px Prices, asof time.Time) Result {
	SortWeeklies(ws)
	anchor, _ := time.Parse("2006-01-02", a.AnchorDate)
	res := Result{AsOf: isoDay(asof)}

	if qe, err := time.Parse("2006-01-02", a.QuarterEnd); err != nil {
		res.Warnings = append(res.Warnings, "ANCHOR: quarter_end missing or unreadable in anchors.json; cannot tell whether the 10-Q/10-K anchor is current")
	} else if latestQ := latestQuarterEnd(asof); qe.Before(latestQ) {
		res.Warnings = append(res.Warnings, fmt.Sprintf("STALE ANCHOR: debt, preferred and share anchors are from the quarter ended %s (%s); the latest quarter-end on or before %s is %s. Update anchors.json from the new 10-Q/10-K (or use the figures with care: flows since the anchor are rolled forward, but anything the 8-Ks miss accumulates).",
			a.QuarterEnd, a.SourceFiled, isoDay(asof), isoDay(latestQ)))
	}

	var hist []Weekly // weeks up to asof
	for _, w := range ws {
		if !w.PeriodEnd.IsZero() && !w.PeriodEnd.After(asof) {
			hist = append(hist, w)
		}
	}
	// Dedupe: when two 8-Ks cover the same period end, keep the one that has a BTC table.
	byEnd := map[string]Weekly{}
	var order []string
	for _, w := range hist {
		k := isoDay(w.PeriodEnd)
		if old, ok := byEnd[k]; ok && (old.HasBTCTable || !w.HasBTCTable) {
			continue
		} else if !ok {
			order = append(order, k)
		}
		byEnd[k] = w
	}
	sort.Strings(order)
	hist = hist[:0]
	for _, k := range order {
		hist = append(hist, byEnd[k])
	}
	if len(hist) == 0 {
		res.Notes = append(res.Notes, "no weekly 8-K at or before the as-of date: not found")
		return res
	}
	for i := 1; i < len(hist); i++ {
		from, to := hist[i-1].PeriodEnd, hist[i].PeriodStart
		if to.Sub(from) > 3*24*time.Hour && to.After(asof.AddDate(0, 0, -90)) {
			res.Warnings = append(res.Warnings, fmt.Sprintf("MISSING WEEK: no weekly figures between %s and %s; issuance, repurchases and sales in that gap are not counted",
				isoDay(from), isoDay(to)))
		}
	}
	if a.past != nil {
		for i := range hist { // hist is a copy, so ws keeps the parsed values
			if m, ok := a.past.Weeks[isoDay(hist[i].PeriodEnd)]; ok && m.ReserveM > 0 {
				hist[i].Reserve = found(m.ReserveM * 1e6)
			}
		}
	}
	latest := hist[len(hist)-1]
	res.LatestFiling = isoDay(latest.Filed)
	var prev *Weekly
	if len(hist) > 1 {
		prev = &hist[len(hist)-2]
	}
	srcLatest := Source{Label: "8-K " + isoDay(latest.Filed), URL: latest.URL, Filed: isoDay(latest.Filed)}
	form := a.Form
	if form == "" {
		form = "10-Q Q3 2026"
	}
	srcAnchor := Source{Label: form + " (anchor " + a.AnchorDate + ")", URL: a.SourceURL, Filed: a.SourceFiled}

	// ---- latest-known holdings, reserve, cash: take the newest week that has the field.
	var held, avgCost, reserve, cash Val
	var heldSrc, reserveSrc Source
	for i := len(hist) - 1; i >= 0; i-- {
		w := hist[i]
		if !held.Found && w.BTCHeld.Found {
			held, avgCost = w.BTCHeld, w.AvgCost
			heldSrc = Source{Label: "8-K " + isoDay(w.Filed) + " (as of " + isoDay(w.PeriodEnd) + ")", URL: w.URL, Filed: isoDay(w.Filed)}
		}
		if !reserve.Found && w.Reserve.Found {
			reserve, cash = w.Reserve, w.USDCash
			reserveSrc = Source{Label: "8-K " + isoDay(w.Filed) + " (as of " + isoDay(w.PeriodEnd) + ")", URL: w.URL, Filed: isoDay(w.Filed)}
		}
	}

	// ---- roll the capital structure forward from the anchor.
	st := state{pref: map[string]float64{}, prefRate: map[string]float64{}, shares: a.BasicShares}
	for k, v := range a.Preferred {
		st.pref[k], st.prefRate[k] = v.NotionalM, v.RatePct
	}
	rolled := 0
	for _, w := range hist {
		if !w.PeriodStart.After(anchor) { // week starts on or before the anchor: already in the 10-Q
			continue
		}
		rolled++
		if a.past != nil {
			if m, ok := a.past.Weeks[isoDay(w.PeriodEnd)]; ok {
				st.shares += m.MSTRShares
				for s, v := range m.Preferred {
					st.pref[s] += v
				}
				w.ATMNotional, w.ATMShares, w.ATMFound = nil, nil, true
				if m.Repurchased != nil {
					w.RepoShares = map[string]Val{}
					for s, v := range m.Repurchased {
						w.RepoShares[s] = found(v)
					}
				}
			}
		}
		for _, s := range []string{"STRF", "STRC", "STRK", "STRD"} {
			if v, ok := w.ATMNotional[s]; ok && v.Found {
				st.pref[s] += v.V
			}
			if v, ok := w.RepoShares[s]; ok && v.Found {
				st.pref[s] -= v.V * 100 / 1e6
			}
		}
		if v, ok := w.ATMShares["MSTR"]; ok && v.Found {
			st.shares += v.V
		}
		if v, ok := w.RepoShares["MSTR"]; ok && v.Found {
			st.shares -= v.V
		}
		if !w.ATMFound {
			st.notes = append(st.notes, "week ending "+isoDay(w.PeriodEnd)+": ATM table not parsed, flows for this week not rolled")
		}
	}
	res.Notes = append(res.Notes, st.notes...)
	res.Notes = append(res.Notes, fmt.Sprintf("capital structure = 10-Q anchor at %s rolled forward through %d weekly 8-Ks", a.AnchorDate, rolled))

	debt, streEUR := a.DebtPrincipalM, a.STREEURM
	if a.past != nil {
		for _, e := range a.past.Events {
			if e.Date > a.AnchorDate && e.Date <= isoDay(asof) {
				for s, v := range e.Preferred {
					st.pref[s] += v
				}
				debt, streEUR = debt+e.DebtM, streEUR+e.STREEURM
			}
		}
	}

	// STRE in USD needs a live EURUSD.
	var streUSDm float64
	streOK := px.EURUSD > 0
	if streOK {
		streUSDm = streEUR * px.EURUSD
	}
	prefTotal := st.pref["STRF"] + st.pref["STRC"] + st.pref["STRK"] + st.pref["STRD"] + streUSDm
	annualObl := a.DebtInterestM + a.SecuredInterestM + streUSDm*a.STRERatePct/100
	for _, s := range []string{"STRF", "STRC", "STRK", "STRD"} {
		annualObl += st.pref[s] * st.prefRate[s] / 100
	}
	// STRC rate: use the latest rate notice if any, else the anchor rate.
	var lastRate *RateNotice
	for _, w := range hist {
		for i := range w.Rates {
			r := w.Rates[i]
			if lastRate == nil || r.Effective.After(lastRate.Effective) {
				rr := r
				lastRate = &rr
			}
		}
	}
	if lastRate != nil && lastRate.Effective.After(anchor) {
		annualObl += st.pref["STRC"] * (lastRate.RatePct - st.prefRate["STRC"]) / 100
		st.prefRate["STRC"] = lastRate.RatePct
	}
	senior := debt + prefTotal

	mk := func(id int) Metric {
		c := cfg.Metrics[id-1]
		return Metric{ID: c.ID, Key: c.Key, Name: c.Name, Group: c.Group, Unit: c.Unit, Rule: c.RuleText, Description: c.Description, Status: "not_found"}
	}
	setVal := func(m *Metric, v float64, disp string) {
		m.Value = fp(v)
		m.Display = disp
		m.Status = cfg.Metrics[m.ID-1].Classify(v)
	}
	nf := func(m *Metric, why string) {
		m.NotFound = append(m.NotFound, why)
		if m.Value == nil {
			m.Display = "not found"
		}
	}

	// ---- 1 reserve coverage months
	m1 := mk(1)
	switch {
	case !reserve.Found:
		nf(&m1, "USD Reserve balance")
	case !streOK:
		nf(&m1, "EUR/USD for STRE dividends")
	default:
		months := reserve.V / 1e6 / annualObl * 12
		setVal(&m1, months, fmt.Sprintf("%.1f months", months))
		m1.Inputs = fmt.Sprintf("reserve $%.0fM / annual obligations $%.0fM x 12", reserve.V/1e6, annualObl)
		m1.Sources = []Source{reserveSrc, srcAnchor, srcLatest}
	}

	// ---- 2 STRC vs par
	m2 := mk(2)
	if px.STRC > 0 {
		setVal(&m2, px.STRC, fmt.Sprintf("$%.2f (%.1f%% vs $100)", px.STRC, (px.STRC/100-1)*100))
		m2.Inputs = "STRC close " + px.STRCDate
		m2.Sources = []Source{{Label: "STRC close " + px.STRCDate + ", " + px.Source, URL: "https://finance.yahoo.com/quote/STRC/history"}}
	} else {
		nf(&m2, "STRC price")
	}

	// ---- 3 mNAV EV basis, 4 BTC / senior, info items
	m3, m4 := mk(3), mk(4)
	usdAssets := reserve.V/1e6 + cash.V/1e6
	haveReserve, haveCash := reserve.Found, cash.Found
	if a.past != nil {
		haveReserve = haveReserve || isoDay(asof) < a.past.ReserveEstablished
		haveCash = haveCash || isoDay(asof) < a.past.CashEstablished
	}
	switch {
	case !held.Found:
		nf(&m3, "BTC holdings")
		nf(&m4, "BTC holdings")
	case px.BTC <= 0:
		nf(&m3, "BTC price")
		nf(&m4, "BTC price")
	default:
		nav := held.V * px.BTC / 1e6
		if !streOK {
			nf(&m4, "EUR/USD for STRE notional")
		} else {
			r := nav / senior
			setVal(&m4, r, fmt.Sprintf("%.2fx", r))
			m4.Inputs = fmt.Sprintf("BTC %.0f x $%.0f = $%.0fM; senior stack = debt $%.0fM + preferred $%.0fM", held.V, px.BTC, nav, debt, prefTotal)
			m4.Sources = []Source{heldSrc, srcAnchor, srcLatest, {Label: "BTC price " + px.BTCDate + ", " + btcSrc(px), URL: "https://docs.coinmetrics.io/info/metrics/PriceUSD"}}
		}
		switch {
		case px.MSTR <= 0:
			nf(&m3, "MSTR price")
		case !streOK:
			nf(&m3, "EUR/USD for STRE notional")
		case !haveReserve || !haveCash:
			nf(&m3, "USD Reserve and USD Cash")
		default:
			mcap := st.shares * px.MSTR / 1e6
			ev := mcap + debt + prefTotal - usdAssets
			v := ev / nav
			setVal(&m3, v, fmt.Sprintf("%.3fx", v))
			m3.Inputs = fmt.Sprintf("EV $%.0fM (mcap $%.0fM on %.2fM basic shares + debt + preferred - USD assets $%.0fM) / BTC value $%.0fM", ev, mcap, st.shares/1e6, usdAssets, nav)
			m3.Sources = []Source{heldSrc, reserveSrc, srcAnchor, {Label: "MSTR close " + px.MSTRDate + ", " + px.Source, URL: "https://finance.yahoo.com/quote/MSTR/history"}}
			res.Info = append(res.Info, InfoItem{Key: "mnav_other_bases", Name: infoName(cfg, "mnav_other_bases"), Display: fmt.Sprintf("market-cap basis %.2fx; Net-BTC basis: not found", mcap/nav), Description: infoDesc(cfg, "mnav_other_bases"), Sources: m3.Sources})
		}
	}
	if held.Found && px.BTC > 0 {
		res.Info = append(res.Info, InfoItem{Key: "btc_spot_vs_cost", Name: infoName(cfg, "btc_spot_vs_cost"), Display: fmt.Sprintf("spot $%.0f vs average cost $%.0f", px.BTC, avgCost.V), Description: infoDesc(cfg, "btc_spot_vs_cost"), Sources: []Source{heldSrc}})
		if streOK {
			res.Info = append(res.Info, InfoItem{Key: "breakeven_btc_price", Name: infoName(cfg, "breakeven_btc_price"), Display: fmt.Sprintf("$%.0f", senior*1e6/held.V), Description: infoDesc(cfg, "breakeven_btc_price"), Sources: []Source{heldSrc, srcAnchor}})
			if reserve.Found && cash.Found {
				netBTC := held.V - (senior-usdAssets)*1e6/px.BTC
				res.Info = append(res.Info, InfoItem{Key: "cebe_sats_per_share", Name: infoName(cfg, "cebe_sats_per_share"), Display: fmt.Sprintf("%.0f sats (%.0f BTC on %.2fM basic shares)", netBTC/st.shares*1e8, netBTC, st.shares/1e6), Description: infoDesc(cfg, "cebe_sats_per_share"), Sources: []Source{heldSrc, reserveSrc, srcAnchor}})
			}
		}
	}
	if held.Found {
		res.Info = append(res.Info, InfoItem{Key: "btc_held", Name: infoName(cfg, "btc_held"), Display: fmt.Sprintf("%.0f", held.V), Description: infoDesc(cfg, "btc_held"), Sources: []Source{heldSrc}})
	}

	// ---- 5 BTC sold in the last 90 days
	m5 := mk(5)
	cut := asof.AddDate(0, 0, -90)
	var sold float64
	var soldWeeks, gaps int
	for _, w := range hist {
		if w.PeriodEnd.After(cut) {
			if w.BTCSold.Found {
				sold += w.BTCSold.V
				soldWeeks++
			}
			if w.ATMFound && !w.HasBTCTable {
				gaps++
			}
		}
	}
	if !held.Found || held.V <= 0 {
		nf(&m5, "BTC holdings")
	} else {
		setVal(&m5, sold/held.V*100, fmt.Sprintf("%.0f BTC = %.2f%% of holdings", sold, sold/held.V*100))
		m5.Inputs = fmt.Sprintf("sum of BTC sold in weekly 8-Ks with period end after %s", isoDay(cut))
		m5.Sources = []Source{heldSrc, {Label: "weekly 8-Ks " + isoDay(cut) + " to " + isoDay(asof)}}
		if gaps > 0 {
			m5.NotFound = append(m5.NotFound, fmt.Sprintf("%d weekly 8-Ks in the window had no parsed BTC table (sales could be missed)", gaps))
		}
	}

	// ---- 6 dividend events
	m6 := mk(6)
	m6.Sources = []Source{{Label: "weekly 8-K Item 8.01 rate notices"}}
	raiseCut := asof.AddDate(0, 0, -cfg.Metrics[5].RateRaiseWindowDays)
	status, why := "green", "no skipped, deferred or cut dividend and no rate increase found"
	type rn struct {
		RateNotice
		src Source
	}
	var notices []rn
	for _, w := range ws {
		known := w.Filed
		if !w.PeriodEnd.IsZero() {
			known = w.PeriodEnd
		}
		if known.After(asof) {
			continue
		}
		for _, r := range w.Rates {
			notices = append(notices, rn{r, Source{Label: "8-K " + isoDay(w.Filed) + " STRC rate notice", URL: w.URL, Filed: isoDay(w.Filed)}})
		}
		if w.DividendFlag != "" && w.PeriodEnd.After(raiseCut) {
			status, why = "red", "8-K "+isoDay(w.Filed)+" mentions a skipped, deferred or suspended dividend: "+w.DividendFlag
		}
	}
	sort.SliceStable(notices, func(i, j int) bool { return notices[i].Effective.Before(notices[j].Effective) })
	prevRate := a.Preferred["STRC"].RatePct // anchor rate is the 10-Q rate at the anchor
	for i, n := range notices {
		if i > 0 {
			prevRate = notices[i-1].RatePct
		} else if n.Effective.Before(anchor) {
			prevRate = n.RatePct
		}
		// The oldest notice has no predecessor, so its own wording counts.
		if (n.RatePct > prevRate+1e-9 || (i == 0 && n.Verb == "increase")) && n.Effective.After(raiseCut) && status == "green" {
			status, why = "amber", fmt.Sprintf("STRC rate raised to %.2f%% effective %s", n.RatePct, isoDay(n.Effective))
		}
		if n.RatePct < prevRate-1e-9 && n.Effective.After(raiseCut) && status != "red" {
			status, why = "red", fmt.Sprintf("STRC rate cut to %.2f%% effective %s", n.RatePct, isoDay(n.Effective))
		}
	}
	m6.Status, m6.Display = status, why
	m6.Inputs = fmt.Sprintf("rate notices and dividend text in weekly 8-Ks, window %d days", cfg.Metrics[5].RateRaiseWindowDays)
	var cover *rn // the notice that covers the as-of date
	for i := range notices {
		n := notices[i]
		if n.Effective.After(asof) {
			continue
		}
		if !n.Through.IsZero() && n.Through.Before(asof) {
			continue
		}
		cover = &notices[i]
	}
	if cover != nil {
		m6.Sources = append(m6.Sources, cover.src)
		through := ""
		if !cover.Through.IsZero() {
			through = " to " + isoDay(cover.Through)
		}
		m6.Inputs += fmt.Sprintf("; STRC rate covering %s: %s %.2f%% (record dates %s%s)", isoDay(asof), cover.Verb, cover.RatePct, isoDay(cover.Effective), through)
	} else {
		m6.NotFound = append(m6.NotFound, fmt.Sprintf("STRC dividend rate covering %s (no notice in the 8-Ks)", isoDay(asof)))
	}

	// ---- 7 reserve change, week on week, excluding scheduled dividends
	m7 := mk(7)
	if prev == nil || !latest.Reserve.Found || !prev.Reserve.Found {
		nf(&m7, "USD Reserve in two consecutive weeks")
	} else {
		d := latest.Reserve.V - prev.Reserve.V
		adj := 0.0
		if latest.ReserveUsed.Found {
			adj = latest.ReserveUsed.V
		} else {
			m7.NotFound = append(m7.NotFound, "reserve used for dividends not stated in this 8-K; raw change shown (dividend payments not added back)")
		}
		// A board reallocation from the reserve to USD Cash is a reclassification,
		// not cash leaving. Add back the part of the drop it explains, up to its cap.
		realloc := 0.0
		realNote := ""
		if latest.ReserveRealloc.Found {
			realloc = math.Min(latest.ReserveRealloc.V, math.Max(0, -(d+adj)))
		}
		pct := (d + adj + realloc) / prev.Reserve.V * 100
		disp := fmt.Sprintf("%+.1f%% (reserve $%.2fB vs $%.2fB; %.0fM added back for dividends", pct, latest.Reserve.V/1e9, prev.Reserve.V/1e9, adj/1e6)
		if realloc > 0 {
			disp += fmt.Sprintf("; $%.2fB reallocated to USD Cash added back", realloc/1e9)
			realNote = fmt.Sprintf("; without the add-back this week reads %+.1f%%", (d+adj)/prev.Reserve.V*100)
		}
		setVal(&m7, pct, disp+")")
		m7.Inputs = fmt.Sprintf("(reserve %s - reserve %s + reserve used for dividends + reserve-to-USD-Cash reallocation) / prior reserve", isoDay(latest.PeriodEnd), isoDay(prev.PeriodEnd))
		m7.Inputs += realNote
		m7.Sources = []Source{{Label: "8-K " + isoDay(latest.Filed), URL: latest.URL, Filed: isoDay(latest.Filed)}, {Label: "8-K " + isoDay(prev.Filed), URL: prev.URL, Filed: isoDay(prev.Filed)}}
	}

	// ---- 8 weeks since last MSTR or preferred issuance
	m8 := mk(8)
	lastIssue := time.Time{}
	var issueSrc Source
	for _, w := range hist {
		sold := false
		for _, s := range []string{"MSTR", "STRF", "STRC", "STRK", "STRD"} {
			if v, ok := w.ATMShares[s]; ok && v.Found && v.V > 0 {
				sold = true
			}
		}
		if sold {
			lastIssue = w.PeriodEnd
			issueSrc = Source{Label: "8-K " + isoDay(w.Filed), URL: w.URL, Filed: isoDay(w.Filed)}
		}
	}
	if lastIssue.IsZero() {
		nf(&m8, "no issuance in the parsed weekly 8-Ks")
	} else {
		weeks := math.Floor(asof.Sub(lastIssue).Hours()/24/7 + 0.0001)
		setVal(&m8, weeks, fmt.Sprintf("%.0f weeks (last issuance week ended %s)", weeks, isoDay(lastIssue)))
		m8.Inputs = "ATM shares sold > 0 for MSTR or any preferred"
		m8.Sources = []Source{issueSrc}
	}

	if reserve.Found && cash.Found && streOK {
		cov := (reserve.V + cash.V) / 1e6 / annualObl * 12
		res.Info = append(res.Info, InfoItem{Key: "coverage_incl_cash_months", Name: infoName(cfg, "coverage_incl_cash_months"),
			Display:     fmt.Sprintf("%.1f months (reserve $%.2fB + USD Cash $%.2fB; reserve-only %.1f)", cov, reserve.V/1e9, cash.V/1e9, reserve.V/1e6/annualObl*12),
			Description: infoDesc(cfg, "coverage_incl_cash_months"), Sources: []Source{reserveSrc, srcAnchor}})
	}
	for i, w := range hist {
		if !w.ReserveRealloc.Found {
			continue
		}
		txt := fmt.Sprintf("Board authorised up to $%.2fB moved from the USD Reserve to USD Cash", w.ReserveRealloc.V/1e9)
		if w.Reserve.Found && w.USDCash.Found {
			txt += fmt.Sprintf("; balances after: reserve $%.2fB, USD Cash $%.2fB", w.Reserve.V/1e9, w.USDCash.V/1e9)
		}
		_ = i
		res.Events = append(res.Events, Event{Date: isoDay(w.Filed), Text: txt, Source: Source{Label: "8-K " + isoDay(w.Filed), URL: w.URL, Filed: isoDay(w.Filed)}})
	}
	res.Metrics = []Metric{m1, m2, m3, m4, m5, m6, m7, m8}
	var gateRed, ambers int
	for _, m := range res.Metrics {
		if m.Group == "gate" && m.Status == "red" {
			gateRed++
		}
		if m.Status == "amber" {
			ambers++
		}
	}
	switch {
	case gateRed > 0:
		res.Rollup = cfg.Rollup.GateRed
	case ambers >= 2:
		res.Rollup = cfg.Rollup.TwoOrMoreAmbers
	default:
		res.Rollup = "no roll-up trigger"
	}
	res.Notes = append(res.Notes, fmt.Sprintf("annual obligations used: $%.0fM (preferred at their rates + converts interest + secured interest); preferred $%.0fM; basic shares %.2fM", annualObl, prefTotal, st.shares/1e6))
	return res
}

func infoName(c *Config, key string) string {
	for _, i := range c.Info {
		if i.Key == key {
			return i.Name
		}
	}
	return key
}
func infoDesc(c *Config, key string) string {
	for _, i := range c.Info {
		if i.Key == key {
			return i.Description
		}
	}
	return ""
}

func btcSrc(px Prices) string {
	if px.BTCSource != "" {
		return px.BTCSource
	}
	return px.Source
}

// latestQuarterEnd is the last calendar quarter-end on or before d.
func latestQuarterEnd(d time.Time) time.Time {
	for _, md := range [][2]int{{12, 31}, {9, 30}, {6, 30}, {3, 31}} {
		q := time.Date(d.Year(), time.Month(md[0]), md[1], 0, 0, 0, 0, time.UTC)
		if !q.After(d) {
			return q
		}
	}
	return time.Date(d.Year()-1, 12, 31, 0, 0, 0, 0, time.UTC)
}

// Event is a dated filing event worth showing beside the table, e.g. a
// reallocation between the USD Reserve and USD Cash.
type Event struct {
	Date   string `json:"date"`
	Text   string `json:"text"`
	Source Source `json:"source"`
}
