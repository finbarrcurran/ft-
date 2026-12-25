package series

import (
	"context"
	"database/sql"
	"math"
	"testing"
	"time"

	"ft/internal/cryptoindicators"
)

// Risk v2 ops: a value at date D is identical when computed on data up to D and on the whole series.
func TestRiskV2OpsNeverChangeWhenLaterDataArrives(t *testing.T) {
	a := mkObs(900, func(i int) float64 { return 100 + 40*math.Sin(float64(i)/31) + float64(i)*0.4 })
	b := mkObs(900, func(i int) float64 { return 50 + float64(i%17) })
	in := map[string][]Obs{"a": a, "b": b[200:]} // b starts later
	for _, sp := range []DeriveSpec{
		{Op: "drawdown", Inputs: []string{"a"}},
		{Op: "log_trend_gap", Inputs: []string{"a"}, Origin: "2019-01-03", MinObs: 365},
		{Op: "mean", Inputs: []string{"a", "b"}},
	} {
		full, err := Derive(sp, in)
		if err != nil || len(full) == 0 {
			t.Fatalf("%s: %v (%d rows)", sp.Op, err, len(full))
		}
		for _, cut := range []int{150, 400, 733, 899} {
			last := a[cut-1].Date
			part, err := Derive(sp, map[string][]Obs{"a": upTo(a, last), "b": upTo(b[200:], last)})
			if err != nil {
				t.Fatal(err)
			}
			want := upTo(full, last)
			if len(part) != len(want) {
				t.Fatalf("%s: %d values up to %s, %d in the full run", sp.Op, len(part), last, len(want))
			}
			for i := range part {
				if part[i] != want[i] {
					t.Fatalf("%s: value at %s changed from %v to %v", sp.Op, part[i].Date, part[i].Value, want[i].Value)
				}
			}
		}
	}
}

func upTo(o []Obs, last string) []Obs {
	n := 0
	for n < len(o) && o[n].Date <= last {
		n++
	}
	return o[:n]
}

func TestDrawdownValues(t *testing.T) {
	a := mkObs(5, func(i int) float64 { return []float64{100, 200, 50, 200, 210}[i] })
	out, _ := Derive(DeriveSpec{Op: "drawdown", Inputs: []string{"a"}}, map[string][]Obs{"a": a})
	for i, w := range []float64{0, 0, -75, 0, 0} {
		if out[i].Value != w {
			t.Fatalf("day %d: %v want %v", i, out[i].Value, w)
		}
	}
}

// The gap equals the residual of a least-squares fit done the long way on the same prefix, and starts at min_obs.
func TestLogTrendGapMatchesDirectFit(t *testing.T) {
	a := mkObs(500, func(i int) float64 { return math.Exp(2+math.Sin(float64(i)/20)) * (1 + float64(i)) })
	out, err := Derive(DeriveSpec{Op: "log_trend_gap", Inputs: []string{"a"}, Origin: "2009-01-03", MinObs: 365}, map[string][]Obs{"a": a})
	if err != nil || len(out) != 500-364 || out[0].Date != a[364].Date {
		t.Fatalf("err %v rows %d", err, len(out))
	}
	o0, _ := day("2009-01-03")
	for _, k := range []int{364, 430, 499} {
		var n, sx, sy, sxx, sxy, x, y float64
		for i := 0; i <= k; i++ {
			d, _ := day(a[i].Date)
			x, y = math.Log(d.Sub(o0).Hours()/24), math.Log(a[i].Value)
			n, sx, sy, sxx, sxy = n+1, sx+x, sy+y, sxx+x*x, sxy+x*y
		}
		slope := (n*sxy - sx*sy) / (n*sxx - sx*sx)
		want := y - ((sy-slope*sx)/n + slope*x)
		if got := out[k-364].Value; math.Abs(got-want) > 1e-6 {
			t.Fatalf("obs %d: %v want %v", k, got, want)
		}
	}
}

// Condition 3: an input is left out only before its first ever value; afterwards a day missing any input has no value.
func TestMeanLeavesOutOnlyUnstartedInputs(t *testing.T) {
	price := []Obs{{"2026-01-01", 10}, {"2026-01-02", 20}, {"2026-01-03", 30}, {"2026-01-04", 40}, {"2026-01-05", 50}, {"2026-01-06", 60}}
	chain := []Obs{{"2026-01-03", 2}, {"2026-01-05", 4}} // starts on the 3rd, gap on the 4th, a day behind price
	out, err := Derive(DeriveSpec{Op: "mean", Inputs: []string{"p", "c"}}, map[string][]Obs{"p": price, "c": chain})
	want := []Obs{{"2026-01-01", 10}, {"2026-01-02", 20}, {"2026-01-03", 16}, {"2026-01-05", 27}}
	if err != nil || len(out) != len(want) {
		t.Fatalf("out %+v err %v", out, err)
	}
	for i := range want {
		if out[i] != want[i] {
			t.Fatalf("row %d: %+v want %+v", i, out[i], want[i])
		}
	}
	for _, bad := range []DeriveSpec{
		{Op: "mean", Inputs: []string{"p"}},
		{Op: "log_trend_gap", Inputs: []string{"p"}, MinObs: 365},
		{Op: "log_trend_gap", Inputs: []string{"p"}, Origin: "2009-01-03"},
	} {
		if bad.Validate("x") == nil {
			t.Fatalf("%+v should not validate", bad)
		}
	}
}

// riskV2DB runs the real seed definitions end to end over synthetic Coin Metrics data: price through priceLast, on-chain
// through chainLast. The clock is 2026-12-07 00:45 UTC.
func riskV2DB(t *testing.T, priceLast, chainLast string) (*sql.DB, *Runner) {
	t.Helper()
	db := testDB(t)
	r := &Runner{DB: db, Now: func() time.Time { return time.Date(2026, 12, 7, 0, 45, 0, 0, time.UTC) }, Overlap: 7 * 24 * time.Hour}
	defs, err := ParseSeed(cryptoindicators.SeriesSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	if err := r.SyncDefs(context.Background(), defs); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2020, 6, 1, 0, 0, 0, 0, time.UTC)
	gen := func(last string, f func(i float64) float64) []Obs {
		var out []Obs
		for d, i := start, 0.0; d.Format("2006-01-02") <= last; d, i = d.AddDate(0, 0, 1), i+1 {
			out = append(out, Obs{d.Format("2006-01-02"), f(i)})
		}
		return out
	}
	for id, o := range map[string][]Obs{
		"cm_btc_price_usd":    gen(priceLast, func(i float64) float64 { return 20000 + 9000*math.Sin(i/200) + i*5 }),
		"cm_btc_mvrv":         gen(chainLast, func(i float64) float64 { return 1.8 + math.Sin(i/200) }),
		"cm_btc_issuance_usd": gen(chainLast, func(i float64) float64 { return 3e7 + 1e7*math.Sin(i/90) }),
	} {
		if _, err := r.upsert(context.Background(), id, o); err != nil {
			t.Fatal(err)
		}
		r.finish(context.Background(), Def{ID: id, StaleAfterDays: 4}, &Result{})
	}
	var dd []Def
	for _, d := range defs {
		if d.Derive != nil {
			dd = append(dd, d)
		}
	}
	ordered, err := orderDerived(dd)
	if err != nil {
		t.Fatal(err)
	}
	for _, d := range ordered {
		if d.Family == "C26" || d.ID == "d_btc_price_1400dma" || d.ID == "d_btc_mvrv_pctile" || d.ID == "d_btc_puell" || d.ID == "d_btc_issuance_365dma" {
			if res := r.deriveOne(context.Background(), d, Options{}); res.Err != "" {
				t.Fatalf("%s: %s", d.ID, res.Err)
			}
		}
	}
	return db, r
}

func snap(t *testing.T, db *sql.DB, id string) (v sql.NullFloat64, od sql.NullString) {
	t.Helper()
	if err := db.QueryRow(`SELECT value, obs_date FROM shadow_snapshots WHERE series_id=? AND snapshot_date='2026-12-07'`, id).Scan(&v, &od); err != nil {
		t.Fatal(err)
	}
	return
}

func apiItem(t *testing.T, db *sql.DB, now time.Time, id string) Item {
	t.Helper()
	items, err := List(context.Background(), db, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range items {
		if it.ID == id {
			return it
		}
	}
	t.Fatalf("%s not in the API", id)
	return Item{}
}

// Price one day ahead of on-chain (the normal night): the score is dated to the on-chain day and equals the mean of the
// two groups on that same day, never mixing the newer price in.
func TestRiskV2ScoreDatesToTheOldestInput(t *testing.T) {
	db, r := riskV2DB(t, "2026-12-06", "2026-12-05")
	if _, err := r.Snapshot(context.Background(), "2026-12-07", ScheduleDaily); err != nil {
		t.Fatal(err)
	}
	score, od := snap(t, db, "d_btc_cycle_score")
	_, pd := snap(t, db, "d_btc_cycle_price_group")
	if od.String != "2026-12-05" || pd.String != "2026-12-06" {
		t.Fatalf("score dated %s, price group %s", od.String, pd.String)
	}
	at := func(id string) (v float64) {
		if err := db.QueryRow(`SELECT value FROM series_obs WHERE series_id=? AND obs_date='2026-12-05'`, id).Scan(&v); err != nil {
			t.Fatal(id, err)
		}
		return
	}
	price := (at("d_btc_price_vs_200w_pctile") + at("d_btc_drawdown_pctile") + at("d_btc_log_trend_gap_pctile")) / 3 * 100
	chain := (at("d_btc_mvrv_pctile") + at("d_btc_puell_pctile")) / 2 * 100
	if math.Abs(score.Float64-(price+chain)/2) > 1e-9 {
		t.Fatalf("score %v want %v", score.Float64, (price+chain)/2)
	}
	it := apiItem(t, db, r.now(), "d_btc_cycle_score")
	if it.Latest == nil || it.Latest.Value != score.Float64 || it.NoValue != "" || !it.Shadow || it.Label != ShadowLabel {
		t.Fatalf("api item %+v", it)
	}
}

// On-chain stops arriving: the score and the on-chain group go blank in the API and the snapshot; the price group (its own
// inputs are fresh), every ordinary series and the stored history are untouched.
func TestRiskV2StaleInputBlanksTheScore(t *testing.T) {
	db, r := riskV2DB(t, "2026-12-06", "2026-12-02") // 5 days old, limit 4
	if _, err := r.Snapshot(context.Background(), "2026-12-07", ScheduleDaily); err != nil {
		t.Fatal(err)
	}
	for id, blank := range map[string]bool{
		"d_btc_cycle_score": true, "d_btc_cycle_onchain_group": true,
		"d_btc_cycle_price_group": false, "cm_btc_mvrv": false, "d_btc_mvrv_pctile": false, "d_btc_puell_pctile": false, "d_btc_drawdown": false,
	} {
		v, od := snap(t, db, id)
		it := apiItem(t, db, r.now(), id)
		if v.Valid == blank || od.Valid == blank || (it.Latest == nil) != blank || (it.NoValue != "") != blank {
			t.Errorf("%s: blank want %v; snapshot %v %v, api latest %v noValue %q", id, blank, v, od, it.Latest, it.NoValue)
		}
		if blank && (it.Percentile != nil || it.Change != nil || it.Freshness.State != "stale") {
			t.Errorf("%s: a blanked item still carries figures: %+v", id, it)
		}
	}
	h, err := HistoryOf(context.Background(), db, "d_btc_cycle_score", "", "")
	if err != nil || h.N < 1000 || h.To != "2026-12-02" {
		t.Fatalf("history must stay: n=%d to=%s err=%v", h.N, h.To, err)
	}
	// Exactly at the limit (4 days) the score still shows.
	if it := apiItem(t, db, time.Date(2026, 12, 6, 23, 0, 0, 0, time.UTC), "d_btc_cycle_score"); it.Latest == nil {
		t.Fatal("blank one day too early")
	}
}

// The log-trend fit needs 730 prices (what the design was tested with); every Risk v2 percentile needs 365 values.
func TestRiskV2MinimumHistory(t *testing.T) {
	defs, err := ParseSeed(cryptoindicators.SeriesSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int{"d_btc_log_trend_gap": 730, "d_btc_price_vs_200w_pctile": 365, "d_btc_drawdown_pctile": 365,
		"d_btc_log_trend_gap_pctile": 365, "d_btc_mvrv_pctile": 365, "d_btc_puell_pctile": 365}
	for _, d := range defs {
		if n, ok := want[d.ID]; ok {
			if d.Derive.MinObs != n {
				t.Errorf("%s: min_obs %d, want %d", d.ID, d.Derive.MinObs, n)
			}
			delete(want, d.ID)
		}
	}
	if len(want) > 0 {
		t.Errorf("missing definitions: %v", want)
	}
}

func TestOnlyRiskV2BlanksWhenStale(t *testing.T) {
	defs, err := ParseSeed(cryptoindicators.SeriesSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"d_btc_cycle_score": true, "d_btc_cycle_price_group": true, "d_btc_cycle_onchain_group": true,
		"d_rec_early_count": true, "d_rec_now_count": true, "d_liq_score": true, "d_spx_risk_score": true, "d_spx_price_group": true, "d_spx_valuation_group": true,
		"d_cycle_score": true} // the risk dashboards
	for _, d := range defs {
		if got := d.Derive != nil && d.Derive.BlankWhenStale; got != want[d.ID] {
			t.Errorf("%s: blank_when_stale=%v", d.ID, got)
		}
	}
}
