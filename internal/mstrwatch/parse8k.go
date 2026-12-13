package mstrwatch

import (
	"html"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Val is a parsed number that remembers whether it was found. Anything not
// found stays Found=false and is reported as "not found", never estimated.
type Val struct {
	V     float64
	Found bool
}

func found(v float64) Val { return Val{V: v, Found: true} }

// RateNotice is a STRC dividend-rate announcement in an 8-K.
type RateNotice struct {
	Verb      string // maintain | increase | decrease
	Effective time.Time
	Through   time.Time // zero when the notice gives no end date
	RatePct   float64
}

// Weekly holds what one weekly 8-K says. Fields are Found=false when the
// filing does not carry them.
type Weekly struct {
	Accession   string
	URL         string
	Filed       time.Time
	PeriodStart time.Time
	PeriodEnd   time.Time

	HasBTCTable   bool
	BTCHeld       Val
	AvgCost       Val
	AggCostUSDB   Val
	BTCBought     Val
	BTCBoughtUSDM Val
	BTCSold       Val
	BTCSoldUSDM   Val

	Reserve        Val // USD
	USDCash        Val // USD
	ReserveUsed    Val // USD, used for preferred dividends in the week
	ReserveRealloc Val // USD, authorised cap moved from the USD Reserve to USD Cash

	ATMFound bool
	// ATM sales in the week, by security: shares and face value (USD m).
	ATMShares   map[string]Val
	ATMNotional map[string]Val
	ATMNetUSDM  map[string]Val

	RepoFound  bool
	RepoShares map[string]Val
	RepoUSDM   map[string]Val

	Rates        []RateNotice
	DividendFlag string // raw sentence if the text mentions a skipped/deferred/suspended dividend
}

var (
	tagRe    = regexp.MustCompile(`(?s)<(script|style)[^>]*>.*?</(script|style)>`)
	anyTagRe = regexp.MustCompile(`(?s)<[^>]*>`)
	wsRe     = regexp.MustCompile(`[\s\p{Zs}\x{200b}]+`) // Zs: non-breaking, en and em spaces
	markerRe = regexp.MustCompile(`\s*\((?:\d{1,2}|\*)\)`)
	dateRe   = `([A-Z][a-z]+ \d{1,2}, \d{4})`
	periodRe = regexp.MustCompile(`During Period ` + dateRe + ` to ` + dateRe)
	// The dates at the start of a block, after "During Period".
	blockDatesRe = regexp.MustCompile(`^ ` + dateRe + ` to ` + dateRe)
	numTok       = `(-|\(?[\d,]*\d(?:\.\d+)?\)?)`
	secRe        = `(STRF|STRC|STRK|STRD|MSTR)`
)

// HTMLToText turns a filing's HTML into one whitespace-collapsed line.
func HTMLToText(b []byte) string {
	s := tagRe.ReplaceAllString(string(b), " ")
	s = anyTagRe.ReplaceAllString(s, " ")
	s = html.UnescapeString(s)
	s = strings.NewReplacer("’", "'", "‘", "'", "“", "\"", "”", "\"", "—", "-", "–", "-").Replace(s)
	return strings.TrimSpace(wsRe.ReplaceAllString(s, " "))
}

func pnum(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if s == "-" {
		return 0, true
	}
	neg := strings.HasPrefix(s, "(")
	s = strings.Trim(s, "()")
	s = strings.ReplaceAll(s, ",", "")
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return 0, false
	}
	if neg {
		v = -v
	}
	return v, true
}

func pdate(s string) time.Time {
	t, err := time.Parse("January 2, 2006", s)
	if err != nil {
		return time.Time{}
	}
	return t
}

func scale(v float64, unit string) float64 {
	switch strings.ToLower(unit) {
	case "billion":
		return v * 1e9
	case "million":
		return v * 1e6
	}
	return v
}

var (
	// BTC table: header phrase then numbers. Two shapes: six numbers on one row
	// (activity then holdings), or an activity triple and a holdings triple
	// separated by an "As of" header.
	btcWide = regexp.MustCompile(`Average (?:Purchase|Sale|Purchase / \(Sale\)) Price Aggregate BTC Holdings Aggregate Purchase Price ?\(in ?(millions|billions)\) Average Purchase Price ` +
		numTok + ` \$ ?` + numTok + ` \$ ?` + numTok + ` ` + numTok + ` \$ ?` + numTok + ` \$ ?` + numTok)
	btcSplitA = regexp.MustCompile(`Average (?:Purchase|Sale) Price ` + numTok + ` \$ ?` + numTok + ` \$ ?` + numTok + ` \*? ?As of`)
	btcSplitH = regexp.MustCompile(`Aggregate BTC Holdings Aggregate Purchase Price ?\(in ?(millions|billions)\) Average Purchase Price ` +
		numTok + ` \$ ?` + numTok + ` \$ ?` + numTok)
	// Early-2025 layout: no unit in the header, units written after the amounts.
	btcWords = regexp.MustCompile(`Average Purchase Price Aggregate BTC Holdings Aggregate Purchase Price Average Purchase Price ` +
		numTok + ` \$ ?` + numTok + ` (million|billion) \$ ?` + numTok + ` ` + numTok + ` \$ ?` + numTok + ` (million|billion) \$ ?` + numTok)
	hdrKind = regexp.MustCompile(`BTC (Acquired|Purchased|Sold)`)

	reserveIs      = regexp.MustCompile(`balance of the USD Reserve (?:was|is) \$([\d.,]+) (?i:(billion|million))`)
	reserveBoth    = regexp.MustCompile(`balances of the USD Reserve and USD Cash were \$([\d.,]+) (?i:(billion|million)) and \$([\d.,]+) (?i:(billion|million))`)
	reserveAlt     = regexp.MustCompile(`USD Reserve (?:totaled|was|of) \$([\d.,]+) (?i:(billion|million))`)
	reserveRealloc = regexp.MustCompile(`reallocate up to \$([\d.,]+) (billion|million) from the USD Reserve to USD Cash`)
	// Variants: a bulleted balance list (Aug 2026), the pre-Nov-2025 "STRK
	// ATM" table, and past-tense rate notices (to May 2026).
	reserveBullet = regexp.MustCompile(`USD Reserve: \$([\d.,]+) (billion|million) ?(?:•|·)? ?USD Cash: \$([\d.,]+) (billion|million)`)
	atmRowOld     = regexp.MustCompile(`(STRF|STRC|STRK|STRD|MSTR|Common) ATM (-|[\d,]+)(?: (?:STRF|STRC|STRK|STRD|MSTR) Shares)? (-|\$ ?[\d,.]+) (-|\$ ?[\d,.]+) \$ ?[\d,.]+`)
	ratePastRe    = regexp.MustCompile(`(increased|raised|decreased|reduced|lowered) the (?:monthly )?regular dividend rate per annum.{0,260}?from (\d+\.\d+)% to (\d+\.\d+)%`)
	reserveUsed   = regexp.MustCompile(`used \$([\d.,]+) (million|billion) of the USD Reserve`)
	// Since late 2025 the security's description may sit between its name and
	// the numbers (March 2026), and dashes may carry no dollar sign (December
	// 2025).
	atmRow = regexp.MustCompile(secRe + ` Stock(?: (?:\d{1,2}\.\d{2}% |Variable Rate |Class A )[A-Za-z ]*?Stock)? ` + numTok + ` (?:\$ ?)?` + numTok + ` (?:\$ ?)?` + numTok + ` \$ ?` + numTok)
	// May 2025 layout: shares and net proceeds only, no notional column.
	atmRowEarly = regexp.MustCompile(`(STRF|STRC|STRK|STRD|Common) ATM (-|[\d,]+)(?: (?:STRF|STRC|STRK|STRD|MSTR) Shares)? (-|\$ ?[\d,.]+ (?:million|billion)) (?:\$ ?[\d,.]+ (?:million|billion) of|- Securities)`)
	repoRow     = regexp.MustCompile(secRe + ` Stock ` + numTok + ` \$ ?` + numTok + ` (?:[0-9]{1,2}\.[0-9]{2}% |Variable |Class |Series |Total)`)
	ratePctRe   = regexp.MustCompile(`(\d+\.\d+)%`)
	rateVerbRe  = regexp.MustCompile(`will (maintain|increase|decrease|raise|reduce|lower)`)
	rateFromRe  = regexp.MustCompile(`(?:commencing on or after|record dates from|record dates on or after) ` + dateRe + `(?: through ` + dateRe + `)?`)
	// Weeks, or parts of weeks, where the filing says in a sentence that nothing
	// happened instead of printing a table of dashes.
	quietPeriodRe = regexp.MustCompile(`during the period (?:between|from) ` + dateRe + ` (?:and|to) ` + dateRe + `, Strategy did not`)
	noATMRe       = regexp.MustCompile(`did not sell any shares under its at-the-market offering program`)
	noBTCRe       = regexp.MustCompile(`did not (?:purchase or sell|sell or purchase|purchase|acquire) any bitcoin`)
	noRepoRe      = regexp.MustCompile(`did not (?:purchase|repurchase) any shares under its share repurchase program`)
	holdsRe       = regexp.MustCompile(`holds approximately ([\d,]+) bitcoin(?: that were acquired at an aggregate purchase price of \$([\d.]+) billion and an average purchase price of approximately \$([\d,]+))?`)
	// Risk-factor wording about what could happen is not an event. Case matters:
	// "May" the month must not match.
	conditionalRe = regexp.MustCompile(`\b(?:may|might|could|if|If)\b`)
	divFlagRe     = regexp.MustCompile(`[^.]{0,200}(?:not to declare|will not declare|suspend|defer|skip)[^.]{0,80}dividend[^.]{0,200}\.|[^.]{0,200}dividend[^.]{0,80}(?:suspend|defer|skip|not be paid)[^.]{0,200}\.`)
)

// reportingPeriod reads "DATE to DATE". The quarterly tables that some filings
// carry ("During Period April 1 to June 30") are not reporting periods.
func reportingPeriod(from, to string) (time.Time, time.Time, bool) {
	a, b := pdate(from), pdate(to)
	return a, b, !a.IsZero() && !b.IsZero() && b.Sub(a) <= 31*24*time.Hour
}

// sum adds v to what the filing has already given for key: a week over a
// quarter end has one table for each side of it.
func sum(m map[string]Val, key string, v float64) { m[key] = found(m[key].V + v) }

// ParseWeekly extracts a Weekly from the text of an 8-K (already run through
// HTMLToText). It never guesses: unmatched fields stay Found=false. ok is
// false when the filing has none of the weekly sections.
func ParseWeekly(text string) (w Weekly, ok bool) {
	t := markerRe.ReplaceAllString(text, "")
	t = strings.ReplaceAll(t, " *", " ")
	w.ATMShares, w.ATMNotional, w.ATMNetUSDM = map[string]Val{}, map[string]Val{}, map[string]Val{}
	w.RepoShares, w.RepoUSDM = map[string]Val{}, map[string]Val{}

	// The week runs from the earliest block to the latest.
	for _, m := range periodRe.FindAllStringSubmatch(t, -1) {
		from, to, ok := reportingPeriod(m[1], m[2])
		if !ok {
			continue
		}
		if w.PeriodStart.IsZero() || from.Before(w.PeriodStart) {
			w.PeriodStart = from
		}
		if to.After(w.PeriodEnd) {
			w.PeriodEnd = to
		}
	}

	// --- BTC table(s)
	btcStart := strings.Index(t, "BTC Update")
	if btcStart >= 0 {
		end := len(t)
		for _, stop := range []string{"USD Reserve Update", "Repurchase Program Updates", "Item 7.01"} {
			if i := strings.Index(t[btcStart:], stop); i > 0 && btcStart+i < end {
				end = btcStart + i
			}
		}
		seg := t[btcStart:end]
		for _, blk := range strings.Split(seg, "During Period")[1:] {
			if m := blockDatesRe.FindStringSubmatch(blk); m != nil {
				if _, _, ok := reportingPeriod(m[1], m[2]); !ok {
					continue
				}
			}
			kind := ""
			if m := hdrKind.FindStringSubmatch(blk); m != nil {
				kind = m[1]
			}
			var act [3]string
			var hold [3]string
			unit := "billions"
			okb := false
			if m := btcWide.FindStringSubmatch(blk); m != nil {
				copy(act[:], m[2:5])
				copy(hold[:], m[5:8])
				unit = m[1]
				okb = true
			} else if m := btcWords.FindStringSubmatch(blk); m != nil {
				amtA, _ := pnum(m[2])
				amtH, _ := pnum(m[6])
				act = [3]string{m[1], strconv.FormatFloat(scale(amtA, m[3])/1e6, 'f', 3, 64), m[4]}
				hold = [3]string{m[5], strconv.FormatFloat(scale(amtH, m[7])/1e6, 'f', 3, 64), m[8]}
				unit = "millions"
				okb = true
			} else {
				a := btcSplitA.FindStringSubmatch(blk)
				h := btcSplitH.FindStringSubmatch(blk)
				if a != nil && h != nil {
					copy(act[:], a[1:4])
					copy(hold[:], h[2:5])
					unit = h[1]
					okb = true
				} else if h != nil { // holdings only
					copy(hold[:], h[2:5])
					unit = h[1]
					okb = true
				}
			}
			if !okb {
				continue
			}
			w.HasBTCTable = true
			if v, k := pnum(hold[0]); k && v > 0 { // a dash here means a misread row
				w.BTCHeld = found(v)
			}
			if v, k := pnum(hold[1]); k {
				if unit == "millions" {
					v /= 1000
				}
				w.AggCostUSDB = found(v)
			}
			if v, k := pnum(hold[2]); k {
				w.AvgCost = found(v)
			}
			if act[0] != "" {
				n, k1 := pnum(act[0])
				amt, _ := pnum(act[1])
				if k1 {
					if n < 0 { // "Purchased / (Sold)" layout: brackets mean a sale
						kind, n, amt = "Sold", -n, math.Abs(amt)
					}
					switch kind {
					case "Sold":
						w.BTCSold = found(w.BTCSold.V + n)
						w.BTCSoldUSDM = found(w.BTCSoldUSDM.V + amt)
					default:
						w.BTCBought = found(w.BTCBought.V + n)
						w.BTCBoughtUSDM = found(w.BTCBoughtUSDM.V + amt)
					}
				}
			}
		}
	}

	// --- USD reserve
	both := reserveBoth.FindStringSubmatch(t)
	if both == nil {
		both = reserveBullet.FindStringSubmatch(t)
	}
	if m := both; m != nil {
		a, _ := pnum(m[1])
		b, _ := pnum(m[3])
		w.Reserve, w.USDCash = found(scale(a, m[2])), found(scale(b, m[4]))
	} else if m := reserveIs.FindStringSubmatch(t); m != nil {
		a, _ := pnum(m[1])
		w.Reserve = found(scale(a, m[2]))
	} else if m := reserveAlt.FindStringSubmatch(t); m != nil {
		a, _ := pnum(m[1])
		w.Reserve = found(scale(a, m[2]))
	}
	if m := reserveUsed.FindStringSubmatch(t); m != nil {
		a, _ := pnum(m[1])
		w.ReserveUsed = found(scale(a, m[2]))
	}

	if m := reserveRealloc.FindStringSubmatch(t); m != nil {
		a, _ := pnum(m[1])
		w.ReserveRealloc = found(scale(a, m[2]))
	}

	// --- ATM and repurchase tables: ATM section precedes BTC Update; the
	// repurchase section follows it.
	repoAt := strings.Index(t, "Repurchase Program Update")
	atmAt := strings.Index(t, "ATM Update")
	if atmAt >= 0 {
		endATM := len(t)
		if i := strings.Index(t[atmAt:], "BTC Update"); i > 0 {
			endATM = atmAt + i
		}
		for _, m := range atmRow.FindAllStringSubmatch(t[atmAt:endATM], -1) {
			sh, k1 := pnum(m[2])
			no, k2 := pnum(m[3])
			net, k3 := pnum(m[4])
			if k1 && k2 && k3 {
				w.ATMFound = true
				sum(w.ATMShares, m[1], sh)
				sum(w.ATMNotional, m[1], no)
				sum(w.ATMNetUSDM, m[1], net)
			}
		}
		for _, m := range atmRowOld.FindAllStringSubmatch(strings.ReplaceAll(t[atmAt:endATM], "—", "-"), -1) {
			sec := m[1]
			if sec == "Common" {
				sec = "MSTR"
			}
			money := func(s string) (float64, bool) { return pnum(strings.TrimSpace(strings.TrimPrefix(s, "$"))) }
			sh, k1 := pnum(m[2])
			no, k2 := money(m[3])
			net, k3 := money(m[4])
			if k1 && k2 && k3 {
				w.ATMFound = true
				sum(w.ATMShares, sec, sh)
				sum(w.ATMNotional, sec, no)
				sum(w.ATMNetUSDM, sec, net)
			}
		}
		for _, m := range atmRowEarly.FindAllStringSubmatch(t[atmAt:endATM], -1) {
			sec := m[1]
			if sec == "Common" {
				sec = "MSTR"
			}
			sh, k1 := pnum(m[2])
			net, k2 := 0.0, true
			if m[3] != "-" {
				amt, unit, _ := strings.Cut(strings.TrimSpace(strings.TrimPrefix(m[3], "$")), " ")
				net, k2 = pnum(amt)
				net = scale(net, unit) / 1e6
			}
			if !k1 || !k2 {
				continue
			}
			// Face value is $100 a preferred share; common stock has none.
			no := 0.0
			if sec != "MSTR" {
				no = sh * 100 / 1e6
			}
			w.ATMFound = true
			sum(w.ATMShares, sec, sh)
			sum(w.ATMNotional, sec, no)
			sum(w.ATMNetUSDM, sec, net)
		}
	}
	if repoAt >= 0 {
		for _, m := range repoRow.FindAllStringSubmatch(t[repoAt:], -1) {
			sh, k1 := pnum(m[2])
			us, k2 := pnum(m[3])
			if k1 && k2 {
				w.RepoFound = true
				sum(w.RepoShares, m[1], sh)
				sum(w.RepoUSDM, m[1], us)
			}
		}
	}

	// --- "nothing bought or sold" sentences are zero activity, not missing data.
	// A table, where there is one, wins over a sentence.
	if m := quietPeriodRe.FindStringSubmatch(t); m != nil && w.PeriodEnd.IsZero() {
		w.PeriodStart, w.PeriodEnd = pdate(m[1]), pdate(m[2])
	}
	if !w.ATMFound && noATMRe.MatchString(t) {
		w.ATMFound = true
		for _, sec := range []string{"STRF", "STRC", "STRK", "STRD", "MSTR"} {
			w.ATMShares[sec], w.ATMNotional[sec], w.ATMNetUSDM[sec] = found(0), found(0), found(0)
		}
	}
	if !w.HasBTCTable && noBTCRe.MatchString(t) {
		if m := holdsRe.FindStringSubmatch(t); m != nil {
			if v, k := pnum(m[1]); k && v > 0 {
				w.HasBTCTable = true
				w.BTCHeld, w.BTCBought, w.BTCSold = found(v), found(0), found(0)
				w.BTCBoughtUSDM, w.BTCSoldUSDM = found(0), found(0)
				if c, k := pnum(m[2]); k && m[2] != "" {
					w.AggCostUSDB = found(c)
				}
				if c, k := pnum(m[3]); k && m[3] != "" {
					w.AvgCost = found(c)
				}
			}
		}
	}
	if !w.RepoFound && noRepoRe.MatchString(t) {
		w.RepoFound = true
		for _, sec := range []string{"STRF", "STRC", "STRK", "STRD", "MSTR"} {
			w.RepoShares[sec], w.RepoUSDM[sec] = found(0), found(0)
		}
	}

	// --- STRC rate notices. Wording varies month to month ("commencing on
	// or after DATE at X%", "record dates from DATE through DATE at X%",
	// "will be X%"), so find the phrase and read the sentence around it.
	for from := 0; ; {
		i := strings.Index(t[from:], "regular dividend rate per annum")
		if i < 0 {
			break
		}
		i += from
		from = i + 30
		a := strings.LastIndex(t[:i], "announced that")
		if a < 0 || i-a > 400 {
			continue
		}
		end := i + 600
		if end > len(t) {
			end = len(t)
		}
		win := t[a:end]
		pm := ratePctRe.FindStringSubmatchIndex(win)
		if pm == nil {
			continue
		}
		win = win[:pm[1]]
		rate, _ := strconv.ParseFloat(win[pm[2]:pm[3]], 64)
		n := RateNotice{RatePct: rate, Verb: "set"}
		if v := rateVerbRe.FindStringSubmatch(win); v != nil {
			n.Verb = v[1]
			switch n.Verb {
			case "raise":
				n.Verb = "increase"
			case "reduce", "lower":
				n.Verb = "decrease"
			}
		}
		if d := rateFromRe.FindStringSubmatch(win); d != nil {
			n.Effective = pdate(d[1])
			if d[2] != "" {
				n.Through = pdate(d[2])
			}
		}
		if !n.Effective.IsZero() {
			w.Rates = append(w.Rates, n)
		}
	}
	for _, ix := range ratePastRe.FindAllStringSubmatchIndex(t, -1) {
		end := ix[1] + 250
		if end > len(t) {
			end = len(t)
		}
		d := rateFromRe.FindStringSubmatch(t[ix[0]:end])
		if d == nil {
			continue
		}
		rate, _ := strconv.ParseFloat(t[ix[6]:ix[7]], 64)
		n := RateNotice{RatePct: rate, Verb: "increase", Effective: pdate(d[1])}
		if v := t[ix[2]:ix[3]]; v != "increased" && v != "raised" {
			n.Verb = "decrease"
		}
		w.Rates = append(w.Rates, n)
	}
	// Skipped/deferred/suspended dividend wording. Boilerplate (tax-deferred
	// treatment, forward-looking statements) is not an event.
	for _, m := range divFlagRe.FindAllString(t, -1) {
		l := strings.ToLower(m)
		if strings.Contains(l, "tax-deferred") || strings.Contains(l, "forward-looking") || strings.Contains(l, "statements") ||
			strings.Contains(l, "commercially reasonable efforts") || strings.Contains(l, "would have been due") || conditionalRe.MatchString(m) { // share terms, risk factors
			continue
		}
		w.DividendFlag = strings.TrimSpace(m)
		break
	}

	ok = w.HasBTCTable || w.ATMFound || w.RepoFound || w.Reserve.Found || len(w.Rates) > 0
	return
}

// SortWeeklies orders by period end, then filing date.
func SortWeeklies(ws []Weekly) {
	sort.SliceStable(ws, func(i, j int) bool {
		if !ws[i].PeriodEnd.Equal(ws[j].PeriodEnd) {
			return ws[i].PeriodEnd.Before(ws[j].PeriodEnd)
		}
		return ws[i].Filed.Before(ws[j].Filed)
	})
}
