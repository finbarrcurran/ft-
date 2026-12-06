package cryptotracking

import (
	"bytes"
	"testing"

	"github.com/xuri/excelize/v2"
)

func workbook(t *testing.T) *bytes.Reader {
	t.Helper()
	f := excelize.NewFile()
	f.SetSheetName("Sheet1", "Register")
	hdr := []any{"Entry rank", "Date", "Asset", "Vertical", "Pair", "Price (USD)", "Timeframe", "Trend", "RSI (14)", "Support", "Resistance", "Downside to support", "Verdict", "Entry trigger", "Stop / invalidation", "Fundamentals", "Notes", "Comments", "", "Holdings"}
	f.SetSheetRow("Register", "A1", &hdr)
	row := func(n int, asset, pair, trend string, sup, res any, verdict, trig, stop string, held string) {
		r := []any{n, "2026-11-01", asset, "V", pair, 1.0, "Daily", trend, 50, sup, res, 0.03, verdict, trig, stop, "Not yet checked", "note", "", "", held}
		cell, _ := excelize.CoordinatesToCellName(1, n+1)
		f.SetSheetRow("Register", cell, &r)
	}
	row(1, "BTC", "BTC/USD", "up", 76200.0, 82000.0, "Wait", "Held 76,000", "Daily close below 75,000", "BTC")
	row(2, "HASH", "HASH (no reliable USD pair)", "No reliable chart", nil, nil, "n/a", "Not checked", "n/a", "Link")
	row(3, "OP", "OP/USD", "up", 0.07, 0.09, "Wait", "x", "Daily close below 0.065", "XLM")
	row(4, "NOPE", "NOPE/USD", "up", 1.0, 2.0, "Wait", "x", "Daily close below 0.5", "")
	f.NewSheet("Levels 13 Nov")
	lh := []any{"Asset", "Price", "RSI (14)", "Support 1", "Support 2", "Support 3", "Resistance 1", "Resistance 2", "Resistance 3", "DCA zone 1", "DCA zone 2", "Invalidation (daily close below)", "Add trigger (daily close above)", "Note"}
	f.SetSheetRow("Levels 13 Nov", "A1", &lh)
	l1 := []any{"BTC", 69339.0, 26.2, 67560.0, 62340.0, nil, 74500.0, 81330.0, 84560.0, "67,500-69,300", "62,300-63,000", 62000.0, 75000.0, "lost the range"}
	f.SetSheetRow("Levels 13 Nov", "A2", &l1)
	l2 := []any{"Method", "text about how levels were read"}
	f.SetSheetRow("Levels 13 Nov", "A3", &l2)
	var buf bytes.Buffer
	if err := f.Write(&buf); err != nil {
		t.Fatal(err)
	}
	return bytes.NewReader(buf.Bytes())
}

func TestParseRegisterAndLevels(t *testing.T) {
	p, err := Parse(workbook(t), 1, []string{"BTC", "HASH"}, []string{"BTC", "OP", "XVM"})
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]int{}
	for _, r := range p.Rows {
		got[r.Source+"/"+r.Symbol]++
	}
	for _, k := range []string{"Fin register 2026-11-01/BTC", "Fin register 2026-11-01/HASH", "Fin register 2026-11-01/OP", "Fin levels 2026-11-13/BTC"} {
		if got[k] != 1 {
			t.Errorf("missing row %s (rows: %v)", k, got)
		}
	}
	if len(p.Unmatched) != 1 || p.Unmatched[0] != "NOPE" {
		t.Errorf("unmatched = %v", p.Unmatched)
	}
	for _, r := range p.Rows {
		switch r.Source + "/" + r.Symbol {
		case "Fin register 2026-11-01/BTC":
			if r.SetKey != "visser46" || *r.Support1 != 76200 || r.StopPrice == nil || *r.StopPrice != 75000 || r.Verdict != "Wait" {
				t.Errorf("BTC register row = %+v", r)
			}
		case "Fin register 2026-11-01/HASH":
			if r.Flags != "no_usd_pair" || r.Verdict != "" || r.EntryTrigger != "" || r.StopPrice != nil {
				t.Errorf("HASH row = %+v", r)
			}
		case "Fin register 2026-11-01/OP":
			if r.SetKey != "extra" {
				t.Errorf("OP set = %s", r.SetKey)
			}
		case "Fin levels 2026-11-13/BTC":
			if *r.Support2 != 62340 || r.Support3 != nil || *r.StopPrice != 62000 || r.EntryTrigger != "Add: daily close above 75000" || r.DCAZone1 != "67,500-69,300" {
				t.Errorf("BTC levels row = %+v", r)
			}
			if r.Note != "lost the range · Method: text about how levels were read" {
				t.Errorf("BTC levels note = %q (its own note, then the sheet's Method text)", r.Note)
			}
		}
	}
	// the sheet's holdings column is cross-checked, never imported
	if len(p.NotInFT) != 2 || len(p.NotOnSheet) != 2 || p.NotOnSheet[1] != "XVM" { // LINK and XLM are on the sheet but not in FT; OP and XVM are in FT but not on the sheet
		t.Errorf("cross-check: notInFT %v notOnSheet %v", p.NotInFT, p.NotOnSheet)
	}
	if len(p.Warnings) != 1 {
		t.Errorf("warnings = %v (the Method row is reported once, as attached to the sheet's rows)", p.Warnings)
	}
}
