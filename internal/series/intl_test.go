package series

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func obsText(o []Obs) string {
	var s []string
	for _, x := range o {
		s = append(s, fmt.Sprintf("%s=%g", x.Date, x.Value))
	}
	return strings.Join(s, " ")
}

func TestPeriodStart(t *testing.T) {
	for in, want := range map[string]string{"2026": "2026-01-01", "2026-Q3": "2026-07-01", "2026-S2": "2026-07-01", "2026-10": "2026-10-01", "2026-Q5": "", "2026-13": "", "2026-10-01": "", "Q3": ""} {
		if got, err := periodStart(in); got != want || (err == nil) != (want != "") {
			t.Fatalf("%s: %q %v", in, got, err)
		}
	}
}

// one server for every provider; it counts the downloads
func intlServer(t *testing.T, reply func(path string) (int, []byte)) (*httptest.Server, *int) {
	n := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		code, b := reply(r.URL.Path + "?" + r.URL.RawQuery)
		w.WriteHeader(code)
		w.Write(b)
	}))
	t.Cleanup(s.Close)
	return s, &n
}

func fetchText(t *testing.T, f Fetcher, key string) string {
	t.Helper()
	o, err := f.Fetch(context.Background(), Def{ProviderKey: key}, time.Time{})
	if err != nil {
		return "error: " + err.Error()
	}
	return obsText(o)
}

func TestOECD(t *testing.T) {
	csv := "DATAFLOW,REF_AREA,FREQ,TIME_PERIOD,OBS_VALUE,OBS_STATUS\nx,GBR,Q,2026-Q3,1.3,A\nx,GBR,Q,2026-Q2,1.1,A\nx,USA,Q,2026-Q3,,M\nx,USA,Q,2026-Q2,2.5,A\n"
	s, n := intlServer(t, func(p string) (int, []byte) {
		if !strings.HasPrefix(p, "/A,D@F,1.0/USA+EA20+EA+GBR+JPN+CHN.Q.X?startPeriod=1960") {
			t.Errorf("asked for %s", p)
		}
		return 200, []byte(csv)
	})
	p := newOECD(s.URL, nil, time.Millisecond)
	if got := fetchText(t, p, "A,D@F,1.0/@.Q.X|GBR"); got != "2026-04-01=1.1 2026-07-01=1.3" {
		t.Fatal(got)
	}
	if got := fetchText(t, p, "A,D@F,1.0/@.Q.X|USA"); got != "2026-04-01=2.5" {
		t.Fatal(got)
	}
	if got := fetchText(t, p, "A,D@F,1.0/@.Q.X|CHN"); !strings.Contains(got, `no figures for "CHN"`) || *n != 1 {
		t.Fatal(got, *n)
	}
	for _, bad := range []string{"<html>", "a,b\n1,2\n", csv + "x,GBR,Q,2026-Q3,9,A\n", csv + "x,GBR,Q,2026-W3,9,A\n"} {
		if o, err := parseOECD([]byte(bad)); err == nil {
			t.Fatalf("%q: %v", bad, o)
		}
	}
	if got := fetchText(t, p, "A,D@F,1.0/USA.Q.X"); !strings.Contains(got, "want FLOW/KEY|AREA") {
		t.Fatal(got)
	}
}

func TestBIS(t *testing.T) {
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	f, _ := z.Create("x.csv")
	f.Write([]byte("FREQ,Frequency,Series,1999,2026-10,2026-11,2026-11-30\nM,Monthly,M:US,,3.875,NaN,\nM,Monthly,M:CN,,3,3,\nD,Daily,D:US,,,,4\nA,Annual,A:US,5,,,\n"))
	z.Close()
	down := false
	s, n := intlServer(t, func(p string) (int, []byte) {
		if p != "/WS_X_csv_col.zip?" {
			t.Errorf("asked for %s", p)
		}
		if down {
			return 503, nil
		}
		return 200, b.Bytes()
	})
	p := newBIS(s.URL, nil, time.Millisecond)
	for key, want := range map[string]string{"WS_X/M:US": "2026-10-01=3.875", "WS_X/M:CN": "2026-10-01=3 2026-11-01=3", "WS_X/A:US": "1999-01-01=5"} {
		if got := fetchText(t, p, key); got != want {
			t.Fatal(key, got)
		}
	}
	if got := fetchText(t, p, "WS_X/D:US"); !strings.Contains(got, "not daily") || *n != 1 {
		t.Fatal(got, *n)
	}
	// a failure is not asked again for every economy: two attempts in all
	down, *n = true, 0
	p = newBIS(s.URL, nil, time.Millisecond)
	for _, k := range []string{"WS_X/M:US", "WS_X/M:CN"} {
		if got := fetchText(t, p, k); !strings.Contains(got, "HTTP 503") {
			t.Fatal(got)
		}
	}
	if *n != 2 {
		t.Fatal(*n)
	}
	if _, err := parseBIS([]byte("<html>")); err == nil {
		t.Fatal("not a zip")
	}
}

func TestWorldBank(t *testing.T) {
	s, _ := intlServer(t, func(p string) (int, []byte) {
		return 200, []byte(`[{"page":1,"pages":1},[{"countryiso3code":"CHN","date":"2025","value":4.615},{"countryiso3code":"CHN","date":"2024","value":4.571},{"countryiso3code":"USA","date":"2025","value":null}]]`)
	})
	p := newWorldBank(s.URL, nil, time.Millisecond)
	if got := fetchText(t, p, "SL.X/CHN"); got != "2024-01-01=4.571" { // labour figures: projections from 2025
		t.Fatal(got)
	}
	if got := fetchText(t, p, "SL.X/USA"); !strings.Contains(got, "no figures") {
		t.Fatal(got)
	}
	if got := fetchText(t, p, "NY.X/CHN"); got != "2024-01-01=4.571 2025-01-01=4.615" {
		t.Fatal(got)
	}
	for _, bad := range []string{`[{"message":[{"id":"120"}]}]`, `[{"pages":2},[]]`, `{}`} {
		if _, err := parseWorldBank([]byte(bad)); err == nil {
			t.Fatal(bad)
		}
	}
}

func TestEurostat(t *testing.T) {
	const doc = `{"id":["geo","time"],"size":[%d,3],"value":{"0":36.3,"2":32.4},"dimension":{"geo":{"category":{"index":{"EA20":0}}},"time":{"category":{"index":{"2023":0,"2024":1,"2025":2}}}}}`
	o, err := parseEurostat([]byte(fmt.Sprintf(doc, 1)))
	if err != nil || obsText(o) != "2023-01-01=36.3 2025-01-01=32.4" {
		t.Fatal(o, err)
	}
	if _, err := parseEurostat([]byte(fmt.Sprintf(doc, 2))); err == nil {
		t.Fatal("two economies in one answer")
	}
}

func TestBOJ(t *testing.T) {
	const doc = `{"STATUS":200,"NEXTPOSITION":null,"RESULTSET":[{"SERIES_CODE":"P_1%","FREQUENCY":"MONTHLY","VALUES":{"SURVEY_DATES":[202609,202610,202611],"VALUES":[6.9,null,7.7]}}]}`
	s, _ := intlServer(t, func(p string) (int, []byte) {
		if p != "/getDataCode?code=P_1%25&db=PR01&format=json&lang=en" {
			t.Errorf("asked for %s", p)
		}
		return 200, []byte(doc)
	})
	if got := fetchText(t, newBOJ(s.URL, nil, time.Millisecond), "PR01/P_1%"); got != "2026-09-01=6.9 2026-11-01=7.7" {
		t.Fatal(got)
	}
	for _, bad := range []string{`{}`, strings.Replace(doc, "null,\"RESULTSET", "4,\"RESULTSET", 1), strings.Replace(doc, "MONTHLY", "QUARTERLY", 1), strings.Replace(doc, "202611", "202613", 1)} {
		if o, err := parseBOJ([]byte(bad), "P_1%"); err == nil {
			t.Fatal(bad, o)
		}
	}
}

func TestONS(t *testing.T) {
	doc := "\"Title\",\"PPI INDEX\"\n\"Important notes\",\n\"2025\",\"1\"\n\"2026 Q3\",\"2\"\n\"2026 OCT\",\"3.5\"\n\"2026 NOV\",\"3.6\"\n"
	s, _ := intlServer(t, func(p string) (int, []byte) {
		if p != "/generator?format=csv&uri=/economy/x/timeseries/gb7s/ppi" {
			t.Errorf("asked for %s", p)
		}
		return 200, []byte(doc)
	})
	if got := fetchText(t, newONS(s.URL, nil, time.Millisecond), "x/timeseries/gb7s/ppi"); got != "2026-10-01=3.5 2026-11-01=3.6" {
		t.Fatal(got)
	}
	if o, err := parseONS([]byte("<!DOCTYPE html>\n<html>")); err == nil {
		t.Fatal(o)
	}
}
