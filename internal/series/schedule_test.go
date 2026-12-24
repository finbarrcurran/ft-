package series

import (
	"context"
	"strings"
	"testing"
	"time"

	"ft/internal/cryptoindicators"
)

func seriesRows(t *testing.T, r *Runner, table, id string) (n int) {
	t.Helper()
	if err := r.DB.QueryRow(`SELECT COUNT(*) FROM `+table+` WHERE series_id = ?`, id).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

// Each job fetches only its own series; display series get no snapshot; states run on Saturdays only.
func TestSchedules(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	ctx := context.Background()
	mk := func(id, schedule string) Def {
		d := def(id, ProviderFRED, strings.ToUpper(id))
		d.Schedule = schedule
		return d
	}
	on := true
	kept := mk("nat_kept", ScheduleNational)
	kept.Snapshot = &on
	dv := Def{ID: "nat_d", Name: "d", Family: "M01", Provider: ProviderDerived, Frequency: "daily", Enabled: true, Schedule: ScheduleNational, Derive: &DeriveSpec{Op: "difference", Inputs: []string{"nat", "day"}}}
	if err := r.SyncDefs(ctx, []Def{mk("day", ""), mk("nat", ScheduleNational), kept, dv, mk("st", ScheduleStates)}); err != nil {
		t.Fatal(err)
	}
	db.Exec(`UPDATE user_preferences SET value='on' WHERE key=?`, PrefKey)
	check := func(when string, want map[string][2]bool) {
		t.Helper()
		for id, w := range want {
			if o, s := seriesRows(t, r, "series_obs", id) > 0, seriesRows(t, r, "shadow_snapshots", id) > 0; o != w[0] || s != w[1] {
				t.Errorf("%s: %s data %v snapshot %v, want %v", when, id, o, s, w)
			}
		}
	}
	if err := r.RunDaily(ctx); err != nil {
		t.Fatal(err)
	}
	check("after 00:45", map[string][2]bool{"day": {true, true}, "nat": {false, false}, "nat_kept": {false, false}, "nat_d": {false, false}, "st": {false, false}})
	now := time.Date(2026, 12, 25, 1, 30, 0, 0, time.UTC) // a Friday
	r.Now = func() time.Time { return now }
	if err := r.RunMacro(ctx); err != nil {
		t.Fatal(err)
	}
	check("Friday 01:30", map[string][2]bool{"nat": {true, false}, "nat_kept": {true, true}, "nat_d": {true, false}, "st": {false, false}})
	now = now.AddDate(0, 0, 1)
	if err := r.RunMacro(ctx); err != nil {
		t.Fatal(err)
	}
	check("Saturday 01:30", map[string][2]bool{"st": {true, false}})

	items, err := List(ctx, db, now)
	if err != nil || len(items) != 1 || items[0].ID != "day" {
		t.Errorf("the default list must hold only the 00:45 series: %v %v", items, err)
	}
	items, err = List(ctx, db, now, "nat", "st", "nope")
	if err != nil || len(items) != 2 || items[0].Latest == nil || items[0].Freshness.LastObs == "" {
		t.Errorf("named list: %+v %v", items, err)
	}
	if n := len(Checks(db)); n != 1 {
		t.Errorf("%d monitor checks, want 1", n)
	}
}

func TestSeedFilesTogether(t *testing.T) {
	defs, err := ParseSeed(cryptoindicators.SeriesSeedJSON, cryptoindicators.MacroSeedJSON, cryptoindicators.CryptoSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	keys := map[string]string{}
	for _, d := range defs {
		if d.Schedule != ScheduleDaily && d.snapshotOn() {
			t.Errorf("%s: a display series with a snapshot", d.ID)
		}
		if d.ProviderKey != "" {
			k := d.Provider + ":" + d.ProviderKey
			if keys[k] != "" {
				t.Errorf("%s and %s both fetch %s", d.ID, keys[k], k)
			}
			keys[k] = d.ID
		}
	}
	for _, bad := range []string{
		`{"series":[{"id":"a","name":"a","family":"M01","provider":"fred","provider_key":"A","frequency":"daily","schedule":"hourly"}]}`,
		`{"series":[{"id":"a","name":"a","family":"M01","provider":"fred","provider_key":"A","frequency":"daily","schedule":"national"},{"id":"b","name":"b","family":"M01","provider":"derived","frequency":"daily","derive":{"op":"ratio","inputs":["a","a"]}}]}`,
	} {
		if _, err := ParseSeed([]byte(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

// The 02:00 job fetches the crypto display series only, and its derived series may read what the 00:45 job stored.
func TestCryptoJob(t *testing.T) {
	db := testDB(t)
	f, c, y := servers(t)
	r := testRunner(t, db, "goodkey", f, c, y)
	ctx := context.Background()
	cr := def("cr", ProviderCoinMetrics, "btc:A")
	cr.Schedule = ScheduleCrypto
	dv := Def{ID: "cr_d", Name: "d", Family: "C21", Provider: ProviderDerived, Frequency: "daily", Enabled: true, Schedule: ScheduleCrypto, Derive: &DeriveSpec{Op: "product", Inputs: []string{"cr", "day"}}}
	if err := r.SyncDefs(ctx, []Def{def("day", ProviderCoinMetrics, "btc:B"), cr, dv}); err != nil {
		t.Fatal(err)
	}
	db.Exec(`UPDATE user_preferences SET value='on' WHERE key=?`, PrefKey)
	if err := r.RunDaily(ctx); err != nil {
		t.Fatal(err)
	}
	if seriesRows(t, r, "series_obs", "cr") != 0 {
		t.Error("the 00:45 job fetched a crypto display series")
	}
	if err := r.RunCrypto(ctx); err != nil {
		t.Fatal(err)
	}
	if seriesRows(t, r, "series_obs", "cr_d") != 2 || seriesRows(t, r, "shadow_snapshots", "cr") != 0 || seriesRows(t, r, "shadow_snapshots", "day") != 1 {
		t.Error("the 02:00 job: wrong rows")
	}
}
