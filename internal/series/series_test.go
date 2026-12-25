package series

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ft/internal/cryptoindicators"
	"ft/internal/store"
)

func testDB(t *testing.T) *sql.DB {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "ft.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	return st.DB
}

func fastLim() *windowLimiter { return newWindowLimiter(1000, time.Second) }

// providers wires the three real providers at test servers. fredKey is what the FRED server accepts.
func testRunner(t *testing.T, db *sql.DB, fredKey, fredSrv, cmSrv, yhSrv string) *Runner {
	r := &Runner{DB: db, Now: func() time.Time { return time.Date(2026, 12, 7, 0, 45, 0, 0, time.UTC) }, Overlap: 7 * 24 * time.Hour}
	r.Providers = map[string]Fetcher{
		ProviderFRED:        newFRED(fredKey, fredSrv, fastLim()),
		ProviderCoinMetrics: newCoinMetrics(cmSrv, fastLim()),
		ProviderYahoo:       newYahoo(yhSrv, fastLim(), time.Millisecond),
	}
	return r
}

// servers returns fake FRED / Coin Metrics / Yahoo servers. FRED answers 400 when api_key is not "goodkey".
func servers(t *testing.T) (fred, cm, yh string) {
	f := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("api_key") != "goodkey" {
			http.Error(w, `{"error_message":"Bad Request. The value for variable api_key is not registered."}`, 400)
			return
		}
		fmt.Fprint(w, `{"observations":[{"date":"2026-10-01","value":"100.0"},{"date":"2026-11-01","value":"."},{"date":"2026-12-01","value":"103.0"}]}`)
	}))
	c := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		m := r.URL.Query().Get("metrics")
		fmt.Fprintf(w, `{"data":[{"asset":"btc","time":"2026-12-03T00:00:00.000000000Z","%[1]s":"2.0"},{"asset":"btc","time":"2026-12-04T00:00:00.000000000Z","%[1]s":"4.0"}]}`, m)
	}))
	y := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Thu 3 Dec, Fri 4 Dec, Sun 6 Dec 2026 (a weekend bar must be dropped); gmtoffset -18000 (New York)
		fmt.Fprint(w, `{"chart":{"result":[{"meta":{"gmtoffset":-18000},"timestamp":[1796308200,1796394600,1796567400],"indicators":{"quote":[{"close":[5000.5,5010.25,5020]}]}}],"error":null}}`)
	}))
	t.Cleanup(func() { f.Close(); c.Close(); y.Close() })
	return f.URL, c.URL, y.URL
}

func def(id, prov, key string) Def {
	return Def{ID: id, Name: id, Family: "C12", Provider: prov, ProviderKey: key, Frequency: "daily", Enabled: true}
}

// Acceptance 1: a new series is a definition, not Go code, for FRED, Coin Metrics and Yahoo (and a derived one).
func TestDefinitionOnlySeries(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	derived := Def{ID: "d_ratio", Name: "d", Family: "C12", Provider: ProviderDerived, Frequency: "daily", Enabled: true,
		Derive: &DeriveSpec{Op: "ratio", Inputs: []string{"cm_b", "cm_a"}}}
	defs := []Def{def("fred_x", ProviderFRED, "ANYTHING"), def("cm_a", ProviderCoinMetrics, "btc:MetricA"), def("cm_b", ProviderCoinMetrics, "btc:MetricB"), def("yh_x", ProviderYahoo, "^FAKE"), derived}
	if err := r.SyncDefs(context.Background(), defs); err != nil {
		t.Fatal(err)
	}
	res, err := r.Refresh(context.Background(), Options{})
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range res {
		if x.Err != "" {
			t.Fatalf("%s: %s", x.ID, x.Err)
		}
	}
	want := map[string]int{"fred_x": 2, "cm_a": 2, "cm_b": 2, "yh_x": 2, "d_ratio": 2}
	for id, n := range want {
		var got int
		db.QueryRow(`SELECT COUNT(*) FROM series_obs WHERE series_id=?`, id).Scan(&got)
		if got != n {
			t.Errorf("%s: %d obs, want %d", id, got, n)
		}
	}
	// A definition inserted directly into the table (no JSON, no Go) is picked up too.
	db.Exec(`INSERT INTO series_def (id,name,family,provider,provider_key,frequency,enabled,updated_at) VALUES ('hand_added','h','M01','fred','T',  'daily',1,1)`)
	res, _ = r.Refresh(context.Background(), Options{Only: []string{"hand_added"}})
	if len(res) != 1 || res[0].Err != "" || res[0].Count != 2 {
		t.Fatalf("hand-added series: %+v", res)
	}
	// Yahoo: Sunday bar dropped; dates are exchange-local trading days.
	var first, last string
	db.QueryRow(`SELECT MIN(obs_date), MAX(obs_date) FROM series_obs WHERE series_id='yh_x'`).Scan(&first, &last)
	if first != "2026-12-03" || last != "2026-12-04" {
		t.Errorf("yahoo dates %s..%s", first, last)
	}
}

func TestSeedFileParses(t *testing.T) {
	defs, err := ParseSeed(cryptoindicators.SeriesSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	ids := map[string]bool{}
	for _, d := range defs {
		ids[d.ID] = true
	}
	for _, d := range defs {
		if d.Derive != nil {
			for _, in := range d.Derive.Inputs {
				if !ids[in] {
					t.Errorf("%s reads unknown series %s", d.ID, in)
				}
			}
		}
		if d.Provider == ProviderCoinMetrics && !strings.Contains(d.Attribution, "Coin Metrics") {
			t.Errorf("%s: Coin Metrics series must carry its attribution", d.ID)
		}
	}
	var dd []Def
	for _, d := range defs {
		if d.Derive != nil {
			dd = append(dd, d)
		}
	}
	if _, err := orderDerived(dd); err != nil {
		t.Fatal(err)
	}
	if len(defs) < 15 {
		t.Fatalf("only %d seed series", len(defs))
	}
}

// Acceptance 6: a derived value at date D never changes when later data is added.
func TestDeriveHasNoLookAhead(t *testing.T) {
	var a, b []Obs
	d := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 900; i++ {
		date := d.AddDate(0, 0, i).Format("2006-01-02")
		a = append(a, Obs{date, 100 + float64((i*37)%101) + float64(i)/10})
		b = append(b, Obs{date, 2 + float64((i*13)%7)})
	}
	two := float64(2)
	specs := []DeriveSpec{
		{Op: "ratio", Inputs: []string{"a", "b"}}, {Op: "difference", Inputs: []string{"a", "b"}}, {Op: "product", Inputs: []string{"a", "b"}},
		{Op: "product", Inputs: []string{"a"}, Const: &two},
		{Op: "yoy", Inputs: []string{"a"}}, {Op: "yoy", Inputs: []string{"a"}, Mode: "abs"},
		{Op: "change", Inputs: []string{"a"}, N: 30}, {Op: "change", Inputs: []string{"a"}, N: 7, Mode: "abs"},
		{Op: "rolling_mean", Inputs: []string{"a"}, N: 20}, {Op: "expanding_percentile", Inputs: []string{"a"}, MinObs: 50},
		{Op: "running_sum", Inputs: []string{"a"}},
	}
	for _, sp := range specs {
		sp := sp
		full, err := Derive(sp, map[string][]Obs{"a": a, "b": b})
		if err != nil || len(full) == 0 {
			t.Fatalf("%s: %v (%d rows)", sp.Op, err, len(full))
		}
		for _, cut := range []int{120, 400, 700} {
			part, err := Derive(sp, map[string][]Obs{"a": a[:cut], "b": b[:cut]})
			if err != nil {
				t.Fatal(err)
			}
			fm := map[string]float64{}
			for _, o := range full {
				fm[o.Date] = o.Value
			}
			for _, o := range part {
				if fv, ok := fm[o.Date]; !ok || fv != o.Value {
					t.Fatalf("%s: value at %s changed when later data was added (%v vs %v)", sp.Op, o.Date, o.Value, fv)
				}
			}
		}
	}
	// expanding percentile: a new all-time high is 1.0, and a later crash does not rewrite it
	pct, _ := Derive(DeriveSpec{Op: "expanding_percentile", Inputs: []string{"a"}, MinObs: 2}, map[string][]Obs{"a": {{"2020-01-01", 1}, {"2020-01-02", 5}, {"2020-01-03", 3}}})
	if len(pct) != 2 || pct[0].Value != 1 || pct[1].Value != 2.0/3.0 {
		t.Fatalf("percentile %+v", pct)
	}
}

// Acceptance 5: a broken series (bad key) is an error in series_state; nothing else is affected.
func TestBrokenSeriesIsIsolated(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "WRONGKEY-123456", f, c, y)
	r.SyncDefs(context.Background(), []Def{def("fred_bad", ProviderFRED, "X"), def("cm_ok", ProviderCoinMetrics, "btc:M"), def("yh_ok", ProviderYahoo, "^F")})
	res, _ := r.Refresh(context.Background(), Options{})
	by := map[string]Result{}
	for _, x := range res {
		by[x.ID] = x
	}
	if by["fred_bad"].Err == "" || by["cm_ok"].Err != "" || by["yh_ok"].Err != "" {
		t.Fatalf("results: %+v", by)
	}
	if strings.Contains(by["fred_bad"].Err, "WRONGKEY") {
		t.Fatal("key leaked into error")
	}
	st, _ := Statuses(context.Background(), db, r.now())
	got := map[string]string{}
	for _, s := range st {
		got[s.ID] = s.State
		if strings.Contains(s.LastError, "WRONGKEY") {
			t.Fatal("key leaked into series_state")
		}
	}
	if got["fred_bad"] != "error" || got["cm_ok"] != "ok" || got["yh_ok"] != "ok" {
		t.Fatalf("states %v", got)
	}
}

// Acceptance 4 (data side): the whole job leaves the composite's tables exactly as they were.
func TestJobTouchesNoCompositeTable(t *testing.T) {
	db := testDB(t)
	db.Exec(`INSERT INTO crypto_indicators (id,bucket,display_name,source,current_value,current_score) VALUES ('x','cowen','X','t',1.5,0.5)`)
	db.Exec(`INSERT INTO crypto_indicator_snapshots (snapshot_date,indicator_id,raw_value,score) VALUES ('2026-12-06','x',1.5,0.5)`)
	db.Exec(`INSERT INTO crypto_composite_snapshots (snapshot_date,composite_score,action_band) VALUES ('2026-12-06',-11.1,'neutral')`)
	sum := func() string {
		var out string
		for _, q := range []string{
			`SELECT COALESCE(group_concat(id||current_value||current_score||COALESCE(updated_at,'')),'') FROM crypto_indicators`,
			`SELECT COALESCE(group_concat(snapshot_date||indicator_id||raw_value||score),'') FROM crypto_indicator_snapshots`,
			`SELECT COALESCE(group_concat(snapshot_date||composite_score||action_band),'') FROM crypto_composite_snapshots`,
			`SELECT cowen_weight||pal_weight||universal_weight||sentiment_weight||updated_at FROM crypto_indicator_weights`,
		} {
			var s string
			if err := db.QueryRow(q).Scan(&s); err != nil {
				t.Fatal(err)
			}
			out += s + "|"
		}
		return out
	}
	before := sum()
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	r.SyncDefs(context.Background(), []Def{def("fred_x", ProviderFRED, "X"), def("cm_a", ProviderCoinMetrics, "btc:A"), def("yh_x", ProviderYahoo, "^F")})
	db.Exec(`UPDATE user_preferences SET value='on' WHERE key=?`, PrefKey)
	if err := r.RunDaily(context.Background()); err != nil {
		t.Fatal(err)
	}
	if after := sum(); after != before {
		t.Fatalf("composite tables changed:\n%s\n%s", before, after)
	}
	var n int
	db.QueryRow(`SELECT COUNT(*) FROM shadow_snapshots`).Scan(&n)
	if n != 3 {
		t.Fatalf("shadow rows %d, want 3", n)
	}
}

// Acceptance 8: the kill switch stops the job without error and without rows.
func TestKillSwitch(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	r.SyncDefs(context.Background(), []Def{def("cm_a", ProviderCoinMetrics, "btc:A")})
	var v string
	db.QueryRow(`SELECT value FROM user_preferences WHERE key=?`, PrefKey).Scan(&v)
	if v != "off" {
		t.Fatalf("ships %q, want off", v)
	}
	if err := r.RunDaily(context.Background()); err != nil {
		t.Fatal(err)
	}
	var n int
	db.QueryRow(`SELECT (SELECT COUNT(*) FROM series_obs)+(SELECT COUNT(*) FROM shadow_snapshots)`).Scan(&n)
	if n != 0 {
		t.Fatalf("switch off but %d rows written", n)
	}
	db.Exec(`UPDATE user_preferences SET value='on' WHERE key=?`, PrefKey)
	r.RunDaily(context.Background())
	db.QueryRow(`SELECT COUNT(*) FROM shadow_snapshots`).Scan(&n)
	if n != 1 {
		t.Fatalf("switch on: %d snapshot rows", n)
	}
	db.Exec(`UPDATE user_preferences SET value='off' WHERE key=?`, PrefKey)
	if err := r.RunDaily(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestSnapshotOneRowPerEnabledSeries(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	off := def("cm_off", ProviderCoinMetrics, "btc:O")
	off.Enabled = false
	r.SyncDefs(context.Background(), []Def{def("cm_a", ProviderCoinMetrics, "btc:A"), def("never", ProviderCoinMetrics, "btc:N"), off})
	r.Refresh(context.Background(), Options{Only: []string{"cm_a"}})
	n, err := r.Snapshot(context.Background(), "2026-12-07", ScheduleDaily)
	if err != nil || n != 2 {
		t.Fatalf("snapshot rows %d err %v", n, err)
	}
	var v sql.NullFloat64
	db.QueryRow(`SELECT value FROM shadow_snapshots WHERE series_id='never'`).Scan(&v)
	if v.Valid {
		t.Fatal("never-fetched series should snapshot a NULL")
	}
	var od string
	db.QueryRow(`SELECT obs_date FROM shadow_snapshots WHERE series_id='cm_a'`).Scan(&od)
	if od != "2026-12-04" {
		t.Fatalf("obs_date %s", od)
	}
	// idempotent
	r.Snapshot(context.Background(), "2026-12-07", ScheduleDaily)
	var cnt int
	db.QueryRow(`SELECT COUNT(*) FROM shadow_snapshots`).Scan(&cnt)
	if cnt != 2 {
		t.Fatalf("rows %d after rerun", cnt)
	}
}

func TestUpsertRevisionKeepsFetchedAtWhenUnchanged(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	r.SyncDefs(context.Background(), []Def{def("cm_a", ProviderCoinMetrics, "btc:A")})
	ctx := context.Background()
	t0 := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	r.Now = func() time.Time { return t0 }
	r.upsert(ctx, "cm_a", []Obs{{"2026-12-01", 1}, {"2026-12-02", 2}})
	r.Now = func() time.Time { return t0.Add(24 * time.Hour) }
	n, _ := r.upsert(ctx, "cm_a", []Obs{{"2026-12-01", 1}, {"2026-12-02", 2.5}, {"2026-12-03", 3}})
	if n != 2 {
		t.Fatalf("changed rows %d, want 2 (a revision and a new row)", n)
	}
	var fa1, fa2 int64
	db.QueryRow(`SELECT fetched_at FROM series_obs WHERE obs_date='2026-12-01'`).Scan(&fa1)
	db.QueryRow(`SELECT fetched_at FROM series_obs WHERE obs_date='2026-12-02'`).Scan(&fa2)
	if fa1 != t0.Unix() || fa2 != t0.Add(24*time.Hour).Unix() {
		t.Fatalf("fetched_at %d %d", fa1, fa2)
	}
}

// Acceptance 7: the limiter never lets more than n calls into any window; keys never appear in errors.
func TestWindowLimiterNeverExceedsLimit(t *testing.T) {
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	l := newWindowLimiter(120, time.Minute)
	l.now = func() time.Time { return clock }
	l.sleep = func(ctx context.Context, d time.Duration) error { clock = clock.Add(d); return nil }
	var stamps []time.Time
	for i := 0; i < 500; i++ {
		if err := l.Wait(context.Background()); err != nil {
			t.Fatal(err)
		}
		stamps = append(stamps, clock)
	}
	for i := range stamps {
		n := 0
		for j := i; j < len(stamps) && stamps[j].Sub(stamps[i]) < time.Minute; j++ {
			n++
		}
		if n > 120 {
			t.Fatalf("%d calls inside one minute starting at call %d", n, i)
		}
	}
	if stamps[499].Sub(stamps[0]) < 3*time.Minute {
		t.Fatalf("500 calls spread over only %v", stamps[499].Sub(stamps[0]))
	}
}

func TestKeyNeverInErrors(t *testing.T) {
	const key = "SECRETKEY0123456789"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	url := srv.URL
	srv.Close() // connection refused: the transport error carries the URL, query string included
	f := newFRED(key, url, fastLim())
	f.g.retries = 0
	_, err := f.Fetch(context.Background(), def("a", ProviderFRED, "DGS2"), time.Time{})
	if err == nil || strings.Contains(err.Error(), key) || strings.Contains(err.Error(), "api_key") && !strings.Contains(err.Error(), "***") {
		t.Fatalf("error leaks key: %v", err)
	}
	if got := redact("Get \"https://x/y?series_id=A&api_key=SECRETKEY0123456789&file_type=json\": boom", key); strings.Contains(got, key) {
		t.Fatal(got)
	}
}

func TestStateOf(t *testing.T) {
	now := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		last, err string
		stale     int
		want      string
	}{{"2026-12-04", "", 6, "ok"}, {"2026-11-20", "", 6, "stale"}, {"", "", 6, "never"}, {"2026-12-06", "HTTP 400", 6, "error"}} {
		if got := StateOf(c.last, c.err, c.stale, now); got != c.want {
			t.Errorf("%+v: %s", c, got)
		}
	}
}

func TestParseYahooSessionStartStamps(t *testing.T) {
	// 2015-03-08 Sun 23:00 local (a Monday session), 2015-03-09 Mon 23:00 (Tuesday), 2015-03-14 Sat 23:00 (a Sunday bar: dropped).
	// gmtoffset 0 keeps the stamps equal to local time.
	body := []byte(`{"chart":{"result":[{"meta":{"gmtoffset":0},"timestamp":[1425855600,1425942000,1426374000],"indicators":{"quote":[{"close":[1166.4,1160.1,1150.0]}]}}],"error":null}}`)
	got, err := parseYahoo("GC=F", body)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Date != "2015-03-09" || got[1].Date != "2015-03-10" {
		t.Fatalf("%+v", got)
	}
}
