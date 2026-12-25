package series

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const dbDoc = `{"series":{"docs":[{"@frequency":%q,"indexed_at":%q,"period_start_day":[%s],"value":[%s]}]}}`

func TestDBnomicsDropsForecastsAndBlanks(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	for _, c := range []struct{ freq, read, days, vals, want string }{
		// read on 9 December: November had ended, December and later are forecasts
		{"monthly", "2026-12-09T02:55:18.781Z", `"2026-09-01","2026-10-01","2026-11-01","2026-12-01","2027-01-01"`, `1,"NA",3,4,5`, "2026-09-01=1 2026-11-01=3"},
		{"annual", "2026-10-20T00:00:00Z", `"2024-01-01","2025-01-01","2026-01-01","2027-01-01"`, `1,2,3,4`, "2024-01-01=1 2025-01-01=2"},
		{"quarterly", "2026-12-09T00:00:00Z", `"2026-04-01","2026-07-01","2026-10-01"`, `1,null,3`, "2026-04-01=1"},
		{"weekly", "2026-12-23T00:00:00Z", `"2026-12-14","2026-12-21"`, `1,2`, "2026-12-14=1"},
	} {
		o, err := parseDBnomics([]byte(fmt.Sprintf(dbDoc, c.freq, c.read, c.days, c.vals)), now)
		if err != nil {
			t.Fatal(c.freq, err)
		}
		var got []string
		for _, x := range o {
			got = append(got, fmt.Sprintf("%s=%g", x.Date, x.Value))
		}
		if strings.Join(got, " ") != c.want {
			t.Fatalf("%s: %v, want %s", c.freq, got, c.want)
		}
	}
	for _, bad := range []string{`<html>`, `{"series":{"docs":[]}}`, fmt.Sprintf(dbDoc, "monthly", "2026-12-09T00:00:00Z", `"2026-09-01"`, `1,2`), fmt.Sprintf(dbDoc, "hourly", "2026-12-09T00:00:00Z", `"2026-09-01"`, `1`), fmt.Sprintf(dbDoc, "monthly", "2026-12-09T00:00:00Z", `"2027-09-01"`, `1`)} {
		if o, err := parseDBnomics([]byte(bad), now); err == nil {
			t.Fatalf("%s: %v", bad, o)
		}
	}
}

func TestDBnomicsStopsAtTheEditionOfTheOutlook(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	doc := func(dataset string) []byte {
		series := fmt.Sprintf(dbDoc, "monthly", "2026-12-09T02:55:18.781Z", `"2026-04-01","2026-05-01","2026-06-01","2026-11-01"`, `1,2,3,4`)
		return []byte(`{"datasets":{` + dataset + `},` + strings.TrimPrefix(series, "{"))
	}
	// the June edition, read again in December: June and later are its forecasts
	o, err := parseDBnomics(doc(`"EIA/STEO":{"updated_at":"2026-06-09T16:02:19-04:00"}`), now)
	if err != nil || len(o) != 2 || o[1].Date != "2026-05-01" {
		t.Fatalf("%v %v", o, err)
	}
	if o, err := parseDBnomics(doc(`"EIA/STEO":{}`), now); err == nil {
		t.Fatalf("no edition date, yet %v", o)
	}
	if o, err := parseDBnomics(doc(`"ECB/MIR":{"updated_at":"2026-06-09T16:02:19-04:00"}`), now); err != nil || len(o) != 4 {
		t.Fatalf("other datasets keep the read date: %v %v", o, err)
	}
}

func TestDBnomicsFetch(t *testing.T) {
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if calls == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		if r.URL.Query().Get("series_ids") != "EIA/STEO/COSXPUS.M" || r.URL.Query().Get("observations") != "1" {
			t.Errorf("asked for %s", r.URL)
		}
		fmt.Fprintf(w, dbDoc, "monthly", "2026-12-09T00:00:00Z", `"2026-11-01"`, `424.8`)
	}))
	defer srv.Close()
	d := newDBnomics(srv.URL, nil, time.Millisecond)
	o, err := d.Fetch(context.Background(), Def{ProviderKey: "EIA/STEO/COSXPUS.M"}, time.Time{})
	if err != nil || len(o) != 1 || o[0].Value != 424.8 || calls != 2 {
		t.Fatalf("%v %v after %d calls", o, err, calls)
	}
	if _, err := d.Fetch(context.Background(), Def{ProviderKey: "COSXPUS"}, time.Time{}); err == nil || calls != 2 {
		t.Fatal("a wrong key must not be asked for")
	}
}

func TestGasRows(t *testing.T) {
	text := func(s string) xlsCell { return xlsCell{Str: s, IsStr: true} }
	num := func(v float64) xlsCell { return xlsCell{Num: v, IsNum: true} }
	rows := xlsSheet{{text("NOTE")}, {text("Week ending"), text("Source"), text("East Region"), text("Total Lower 48")}}
	for i := 0; i < 520; i++ {
		rows = append(rows, []xlsCell{num(float64(46374 - 7*(519-i))), text("EIA-912"), num(872), num(3655)})
	}
	o, err := gasRows(rows)
	if err != nil || len(o) != 520 || o[519] != (Obs{Date: "2026-12-18", Value: 3655}) {
		t.Fatalf("%v %v", o[len(o)-1:], err)
	}
	rows[5][3] = num(36550) // another column slid in
	if _, err := gasRows(rows); err == nil {
		t.Fatal("not a storage figure")
	}
	rows[1][3] = text("Total")
	if _, err := gasRows(rows); err == nil {
		t.Fatal("layout changed")
	}
}
