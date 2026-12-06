// Package cryptotracking reads Fin's Crypto Register workbook (his own chart-read levels, not Jordi's data) into
// store.CryptoTracking rows. Parsing is separate from writing so the dry run and the live import share every rule.
package cryptotracking

import (
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/xuri/excelize/v2"

	"ft/internal/store"
)

// Plan is the parsed file: the rows to write plus everything the dry run reports.
type Plan struct {
	Rows      []store.CryptoTracking
	Unmatched []string // tickers in the file that are neither index members nor holdings
	Warnings  []string
	// Column T of the Register sheet is Fin's holdings list: cross-checked against FT's crypto holdings, never imported.
	SheetHoldings []string
	NotInFT       []string // on the sheet's list, not in FT crypto_holdings
	NotOnSheet    []string // in FT crypto_holdings, not on the sheet's list
}

var numRe = regexp.MustCompile(`[0-9][0-9,]*\.?[0-9]*`)

func num(s string) *float64 {
	s = strings.TrimSpace(strings.ReplaceAll(s, ",", ""))
	if s == "" {
		return nil
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nil
	}
	return &f
}

func fmtNum(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// firstNumber pulls the number out of "Daily close below 75,000".
func firstNumber(s string) *float64 {
	m := numRe.FindString(s)
	if m == "" {
		return nil
	}
	return num(m)
}

func parseDate(s string) (string, bool) {
	s = strings.TrimSpace(s)
	if f, err := strconv.ParseFloat(s, 64); err == nil && f > 20000 && f < 80000 {
		if t, err := excelize.ExcelDateToTime(f, false); err == nil {
			return t.Format("2006-01-02"), true
		}
	}
	for _, l := range []string{"2006-01-02", "2006-01-02 15:04:05", "02/01/2006", "1/2/06", "01-02-06", "2 Jan 2006"} {
		if t, err := time.Parse(l, s); err == nil {
			return t.Format("2006-01-02"), true
		}
	}
	return "", false
}

type sheet struct {
	hdr  map[string]int
	rows [][]string
}

func readSheet(f *excelize.File, name string) (*sheet, error) {
	rows, err := f.GetRows(name, excelize.Options{RawCellValue: true})
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("sheet %q is empty", name)
	}
	h := map[string]int{}
	for i, c := range rows[0] {
		if c = strings.ToLower(strings.TrimSpace(c)); c != "" {
			h[c] = i
		}
	}
	return &sheet{hdr: h, rows: rows[1:]}, nil
}

func (s *sheet) get(row []string, col string) string {
	i, ok := s.hdr[strings.ToLower(col)]
	if !ok || i >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[i])
}

func (s *sheet) has(col string) bool { _, ok := s.hdr[strings.ToLower(col)]; return ok }

// Parse reads the workbook. indexSymbols are the current crypto_index_members; holdingSymbols are FT's crypto
// holdings (upper case). userID is stamped on every row.
func Parse(r io.Reader, userID int64, indexSymbols, holdingSymbols []string) (*Plan, error) {
	f, err := excelize.OpenReader(r)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	idx := map[string]bool{}
	for _, s := range indexSymbols {
		idx[strings.ToUpper(s)] = true
	}
	hold := map[string]bool{}
	for _, s := range holdingSymbols {
		hold[strings.ToUpper(s)] = true
	}
	setOf := func(sym string) string {
		if idx[sym] {
			return "visser46"
		}
		if hold[sym] {
			return "extra"
		}
		return ""
	}
	p := &Plan{}
	unmatched := map[string]bool{}

	reg, err := readSheet(f, "Register")
	if err != nil {
		return nil, fmt.Errorf("Register sheet: %w", err)
	}
	for _, c := range []string{"asset", "date", "support", "resistance", "verdict", "entry trigger", "stop / invalidation"} {
		if !reg.has(c) {
			return nil, fmt.Errorf("Register sheet: column %q not found", c)
		}
	}
	regYear := time.Now().Year()
	for i, row := range reg.rows {
		sym := strings.ToUpper(reg.get(row, "Asset"))
		if sym == "" {
			continue
		}
		set := setOf(sym)
		if set == "" {
			unmatched[sym] = true
			continue
		}
		asOf, ok := parseDate(reg.get(row, "Date"))
		if !ok {
			p.Warnings = append(p.Warnings, fmt.Sprintf("Register row %d (%s): date %q not understood, row skipped", i+2, sym, reg.get(row, "Date")))
			continue
		}
		if y, err := strconv.Atoi(asOf[:4]); err == nil {
			regYear = y
		}
		t := store.CryptoTracking{UserID: userID, SetKey: set, Symbol: sym, Source: "Fin register " + asOf, AsOf: asOf,
			Support1: num(reg.get(row, "Support")), Resistance1: num(reg.get(row, "Resistance")),
			Verdict: reg.get(row, "Verdict"), EntryTrigger: reg.get(row, "Entry trigger"), StopText: reg.get(row, "Stop / invalidation"),
			Note: reg.get(row, "Notes"), RegisterRef: fmt.Sprintf("Register!R%d", i+2)}
		if strings.EqualFold(t.Verdict, "n/a") {
			t.Verdict = ""
		}
		if strings.EqualFold(t.EntryTrigger, "n/a") || strings.EqualFold(t.EntryTrigger, "not checked") {
			t.EntryTrigger = ""
		}
		if strings.EqualFold(t.StopText, "n/a") {
			t.StopText = ""
		}
		t.StopPrice = firstNumber(t.StopText)
		if t.Support1 == nil && t.Resistance1 == nil {
			t.Flags = "no_levels"
			if strings.Contains(strings.ToLower(reg.get(row, "Pair")+reg.get(row, "Trend")), "no reliable") {
				t.Flags = "no_usd_pair"
			}
		}
		p.Rows = append(p.Rows, t)
	}

	// Column T of the Register sheet: Fin's holdings list, cross-checked only.
	if raw, err := f.GetRows("Register", excelize.Options{RawCellValue: true}); err == nil {
		seen := map[string]bool{}
		for i, row := range raw {
			if i > 0 && len(row) > 19 { // row 0 is the header
				if s := strings.ToUpper(strings.TrimSpace(row[19])); s != "" && !seen[s] {
					seen[s] = true
					p.SheetHoldings = append(p.SheetHoldings, s)
				}
			}
		}
		for _, s := range p.SheetHoldings {
			if !hold[s] {
				p.NotInFT = append(p.NotInFT, s)
			}
		}
		for _, s := range holdingSymbols {
			s = strings.ToUpper(s)
			if !seen[s] {
				p.NotOnSheet = append(p.NotOnSheet, s)
			}
		}
	}

	// "Levels <d> <Mon>" sheet(s): a newer, fuller read of some names (three supports, three resistances, DCA zones).
	levelRe := regexp.MustCompile(`^Levels (\d{1,2}) ([A-Za-z]{3})`)
	for _, name := range f.GetSheetList() {
		m := levelRe.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		d, err := time.Parse("2 Jan 2006", fmt.Sprintf("%s %s %d", m[1], m[2], regYear))
		if err != nil {
			p.Warnings = append(p.Warnings, fmt.Sprintf("sheet %q: date not understood, sheet skipped", name))
			continue
		}
		asOf := d.Format("2006-01-02")
		ls, err := readSheet(f, name)
		if err != nil {
			return nil, err
		}
		// The sheet's "Method" row says how the levels were read (data, swing rule, clustering); it rides on every row of this sheet.
		method := ""
		for _, row := range ls.rows {
			if strings.EqualFold(ls.get(row, "Asset"), "method") {
				var parts []string
				for _, c := range row[1:] {
					if c = strings.TrimSpace(c); c != "" {
						parts = append(parts, c)
					}
				}
				method = strings.Join(parts, " ")
			}
		}
		firstRow := len(p.Rows)
		for i, row := range ls.rows {
			sym := strings.ToUpper(ls.get(row, "Asset"))
			if sym == "" {
				continue
			}
			set := setOf(sym)
			if set == "" {
				if strings.EqualFold(sym, "method") {
					p.Warnings = append(p.Warnings, fmt.Sprintf("sheet %q row %d: the \"Method\" note is attached to every row read from this sheet", name, i+2))
				} else if len(sym) > 8 || strings.Contains(sym, " ") {
					p.Warnings = append(p.Warnings, fmt.Sprintf("sheet %q row %d: %q is a note row, not a ticker, skipped", name, i+2, ls.get(row, "Asset")))
				} else {
					unmatched[sym] = true
				}
				continue
			}
			t := store.CryptoTracking{UserID: userID, SetKey: set, Symbol: sym, Source: "Fin levels " + asOf, AsOf: asOf,
				Support1: num(ls.get(row, "Support 1")), Support2: num(ls.get(row, "Support 2")), Support3: num(ls.get(row, "Support 3")),
				Resistance1: num(ls.get(row, "Resistance 1")), Resistance2: num(ls.get(row, "Resistance 2")), Resistance3: num(ls.get(row, "Resistance 3")),
				DCAZone1: ls.get(row, "DCA zone 1"), DCAZone2: ls.get(row, "DCA zone 2"), Note: ls.get(row, "Note"),
				RegisterRef: fmt.Sprintf("%s!R%d", name, i+2)}
			if inv := num(ls.get(row, "Invalidation (daily close below)")); inv != nil {
				t.StopPrice = inv
				t.StopText = "Daily close below " + fmtNum(*inv)
			}
			if add := num(ls.get(row, "Add trigger (daily close above)")); add != nil {
				t.EntryTrigger = "Add: daily close above " + fmtNum(*add)
			}
			p.Rows = append(p.Rows, t)
		}
		if method != "" {
			for k := firstRow; k < len(p.Rows); k++ {
				if p.Rows[k].Note != "" {
					p.Rows[k].Note += " · "
				}
				p.Rows[k].Note += "Method: " + method
			}
		}
	}
	// The History sheet repeats the 1 Nov levels against later prices; it carries no new level, so it is not imported.
	for s := range unmatched {
		p.Unmatched = append(p.Unmatched, s)
	}
	return p, nil
}
