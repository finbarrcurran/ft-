package series

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"
)

// Runner owns the series tables. It is safe to build one per call; it holds no state beyond its providers.
type Runner struct {
	DB        *sql.DB
	Providers map[string]Fetcher // by series_def.provider; a provider with no entry marks its series as errored
	Now       func() time.Time

	// Overlap is how far back an incremental fetch re-reads, so a provider revision or a part-formed bar is corrected.
	Overlap time.Duration
}

// NewRunner builds the production runner. fredKey may be empty (FRED series then show an error, nothing else breaks).
func NewRunner(db *sql.DB, fredKey string) *Runner {
	bis, wb, ilo := NewBIS(), NewWorldBank(), NewILO() // shared, so the weighted averages use the same downloads
	return &Runner{
		DB: db,
		Providers: map[string]Fetcher{
			ProviderFRED:        NewFRED(fredKey),
			ProviderCoinMetrics: NewCoinMetrics(),
			ProviderYahoo:       NewYahoo(),
			ProviderShiller:     NewShiller(),

			ProviderAlternativeMe: NewAlternativeMe(),
			ProviderDefiLlama:     NewDefiLlama(),
			ProviderBasket:        NewBasket(NewCoinMetrics()),

			ProviderBinance: NewBinance(),
			ProviderBybit:   NewBybit(),
			ProviderOKX:     NewOKX(),
			ProviderDeribit: NewDeribit(),
			ProviderMempool: NewMempool(),
			ProviderBreadth: NewBreadth(NewCoinMetrics()),

			ProviderBlockchain:  NewBlockchainCom(),
			ProviderHyperliquid: NewHyperliquid(),

			ProviderDBnomics:   NewDBnomics(),
			ProviderGasStorage: NewGasStorage(),

			ProviderOECD:      NewOECD(),
			ProviderBIS:       bis,
			ProviderWorldBank: wb,
			ProviderWorld:     NewWorld(bis, wb, ilo),
			ProviderILO:       ilo,
			ProviderEurostat:  NewEurostat(),
			ProviderBOJ:       NewBOJ(),
			ProviderONS:       NewONS(),
		},
		Now:     time.Now,
		Overlap: 7 * 24 * time.Hour,
	}
}

func (r *Runner) now() time.Time {
	if r.Now != nil {
		return r.Now().UTC()
	}
	return time.Now().UTC()
}

// Enabled reports the kill switch. Absent or anything but "on" means off.
func (r *Runner) Enabled(ctx context.Context) bool {
	var v string
	err := r.DB.QueryRowContext(ctx, `SELECT value FROM user_preferences WHERE key = ?`, PrefKey).Scan(&v)
	return err == nil && v == "on"
}

// SyncDefs upserts definitions into series_def (and seeds series_state). It never deletes: a row added by hand stays.
func (r *Runner) SyncDefs(ctx context.Context, defs []Def) error {
	now := r.now().Unix()
	for _, d := range defs {
		d := d
		if err := d.Validate(); err != nil {
			return err
		}
		var dj sql.NullString
		if d.Derive != nil {
			b, _ := json.Marshal(d.Derive)
			dj = sql.NullString{String: string(b), Valid: true}
		}
		if _, err := r.DB.ExecContext(ctx, `
			INSERT INTO series_def (id, name, family, provider, provider_key, frequency, unit, class, enabled, derive_json, stale_after_days, attribution, note, schedule, snapshot, updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(id) DO UPDATE SET name=excluded.name, family=excluded.family, provider=excluded.provider,
			  provider_key=excluded.provider_key, frequency=excluded.frequency, unit=excluded.unit, class=excluded.class,
			  enabled=excluded.enabled, derive_json=excluded.derive_json, stale_after_days=excluded.stale_after_days,
			  attribution=excluded.attribution, note=excluded.note, schedule=excluded.schedule, snapshot=excluded.snapshot, updated_at=excluded.updated_at`,
			d.ID, d.Name, d.Family, d.Provider, d.ProviderKey, d.Frequency, d.Unit, d.Class, b2i(d.Enabled), dj,
			d.StaleAfterDays, d.Attribution, d.Note, d.Schedule, b2i(d.snapshotOn()), now); err != nil {
			return fmt.Errorf("sync %s: %w", d.ID, err)
		}
		if _, err := r.DB.ExecContext(ctx, `
			INSERT INTO series_state (series_id, stale_after_days) VALUES (?, ?)
			ON CONFLICT(series_id) DO UPDATE SET stale_after_days=excluded.stale_after_days`, d.ID, d.StaleAfterDays); err != nil {
			return err
		}
	}
	return nil
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// LoadDefs reads every definition from series_def (enabled or not).
func (r *Runner) LoadDefs(ctx context.Context) ([]Def, error) {
	rows, err := r.DB.QueryContext(ctx, `
		SELECT id, name, family, provider, provider_key, frequency, unit, class, enabled, derive_json, stale_after_days, attribution, note, schedule, snapshot
		  FROM series_def ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Def
	for rows.Next() {
		var d Def
		var en, snap int
		var dj sql.NullString
		if err := rows.Scan(&d.ID, &d.Name, &d.Family, &d.Provider, &d.ProviderKey, &d.Frequency, &d.Unit, &d.Class, &en, &dj, &d.StaleAfterDays, &d.Attribution, &d.Note, &d.Schedule, &snap); err != nil {
			return nil, err
		}
		d.Enabled = en == 1
		on := snap == 1
		d.Snapshot = &on
		if dj.Valid && dj.String != "" {
			var ds DeriveSpec
			if err := json.Unmarshal([]byte(dj.String), &ds); err != nil {
				return nil, fmt.Errorf("series %s: bad derive_json: %w", d.ID, err)
			}
			d.Derive = &ds
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// Options narrow a refresh.
type Options struct {
	Only     []string // series ids; empty = every enabled series
	Schedule string   // only the series of this job; empty = all
	Full     bool     // ignore stored history and fetch everything the provider has
	DryRun   bool
}

// Result is one series' outcome in a refresh.
type Result struct {
	ID      string
	Rows    int // observations written (new or changed)
	First   string
	Last    string
	Count   int // observations stored after the run
	Skipped string
	Err     string
}

// Refresh fetches every enabled fetched series (incrementally, or in full) and then recomputes every enabled
// derived series. A failure in one series is recorded in its series_state and never stops the others.
func (r *Runner) Refresh(ctx context.Context, opt Options) ([]Result, error) {
	defs, err := r.LoadDefs(ctx)
	if err != nil {
		return nil, err
	}
	only := map[string]bool{}
	for _, id := range opt.Only {
		only[id] = true
	}
	inJob := func(d Def) bool { return opt.Schedule == "" || d.Schedule == opt.Schedule }
	want := func(d Def) bool { return d.Enabled && inJob(d) && (len(only) == 0 || only[d.ID]) }

	var results []Result
	// Fetched series first, grouped by provider so each provider's limiter does its job in one run.
	fetched := make([]Def, 0, len(defs))
	var derived []Def
	for _, d := range defs {
		if d.Provider == ProviderDerived {
			derived = append(derived, d)
		} else if want(d) && (d.Provider != ProviderBasket || len(only) > 0) { // the basket has its own slot (RunBasket)
			fetched = append(fetched, d)
		}
	}
	sort.SliceStable(fetched, func(i, j int) bool { return fetched[i].Provider < fetched[j].Provider })
	for _, d := range fetched {
		if ctx.Err() != nil {
			return results, ctx.Err()
		}
		results = append(results, r.refreshOne(ctx, d, opt))
	}
	// Derived series, dependencies first. With --only, derived series whose inputs were just refreshed are recomputed too.
	ordered, err := orderDerived(derived)
	if err != nil {
		return results, err
	}
	for _, d := range ordered {
		if !d.Enabled || !inJob(d) {
			continue
		}
		if len(only) > 0 && !only[d.ID] && !touches(d, only, derived) {
			continue
		}
		if ctx.Err() != nil {
			return results, ctx.Err()
		}
		results = append(results, r.deriveOne(ctx, d, opt))
	}
	return results, nil
}

func touches(d Def, only map[string]bool, all []Def) bool {
	for _, in := range d.Derive.Inputs {
		if only[in] {
			return true
		}
	}
	return false
}

func (r *Runner) refreshOne(ctx context.Context, d Def, opt Options) Result {
	res := Result{ID: d.ID}
	f := r.Providers[d.Provider]
	if f == nil {
		res.Err = "no provider " + d.Provider
		r.setState(ctx, d, "", res.Err)
		return res
	}
	var since time.Time
	last, _, _ := r.lastObs(ctx, d.ID)
	if !opt.Full && last != "" {
		if t, err := day(last); err == nil {
			since = t.Add(-r.Overlap)
		}
	}
	if opt.DryRun {
		res.Skipped = fmt.Sprintf("dry run: would fetch %s %s since %s", d.Provider, d.ProviderKey, since.Format("2006-01-02"))
		return res
	}
	fctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	obs, err := f.Fetch(fctx, d, since)
	if err != nil {
		res.Err = truncate(err.Error(), 300)
		r.setState(ctx, d, "", res.Err)
		slog.Warn("series: fetch failed", "series", d.ID, "provider", d.Provider, "err", res.Err)
		return res
	}
	n, err := r.upsert(ctx, d.ID, obs)
	if err != nil {
		res.Err = truncate(err.Error(), 300)
		r.setState(ctx, d, "", res.Err)
		return res
	}
	res.Rows = n
	r.finish(ctx, d, &res)
	return res
}

func (r *Runner) deriveOne(ctx context.Context, d Def, opt Options) Result {
	res := Result{ID: d.ID}
	if opt.DryRun {
		res.Skipped = "dry run: would recompute " + d.Derive.Op
		return res
	}
	in := map[string][]Obs{}
	for _, id := range d.Derive.Inputs {
		obs, err := r.loadObs(ctx, id)
		if err != nil {
			res.Err = err.Error()
			r.setState(ctx, d, "", res.Err)
			return res
		}
		if len(obs) == 0 {
			res.Err = "input " + id + " has no observations"
			r.setState(ctx, d, "", res.Err)
			return res
		}
		if statisticalOp(d.Derive.Op) {
			var prov string
			if r.DB.QueryRowContext(ctx, `SELECT provider FROM series_def WHERE id = ?`, id).Scan(&prov) == nil && ProvisionalLatest(prov) && len(obs) > 0 {
				obs = obs[:len(obs)-1] // the provisional newest observation stays out of percentiles, z-scores and deviations
			}
		}
		in[id] = obs
	}
	spec := *d.Derive
	spec.Today = r.now()
	out, err := Derive(spec, in)
	if err != nil {
		res.Err = truncate(err.Error(), 300)
		r.setState(ctx, d, "", res.Err)
		return res
	}
	n, err := r.upsert(ctx, d.ID, out)
	if err != nil {
		res.Err = truncate(err.Error(), 300)
		r.setState(ctx, d, "", res.Err)
		return res
	}
	res.Rows = n
	r.finish(ctx, d, &res)
	return res
}

// statisticalOp is true for ops that rank or standardise a value against its own history.
func statisticalOp(op string) bool {
	return op == "expanding_percentile" || op == "expanding_std" || op == "expanding_zscore" || op == "log_trend_gap"
}

func (r *Runner) finish(ctx context.Context, d Def, res *Result) {
	first, last, count := "", "", 0
	_ = r.DB.QueryRowContext(ctx, `SELECT COALESCE(MIN(obs_date),''), COALESCE(MAX(obs_date),''), COUNT(*) FROM series_obs WHERE series_id = ?`, d.ID).Scan(&first, &last, &count)
	res.First, res.Last, res.Count = first, last, count
	r.setState(ctx, d, last, "")
}

// setState records the outcome of one fetch. lastObs "" leaves the stored newest-observation date alone.
func (r *Runner) setState(ctx context.Context, d Def, lastObs, errMsg string) {
	now := r.now().Unix()
	if _, err := r.DB.ExecContext(ctx, `
		INSERT INTO series_state (series_id, last_obs_date, last_fetch_at, last_error, stale_after_days)
		VALUES (?, NULLIF(?, ''), ?, ?, ?)
		ON CONFLICT(series_id) DO UPDATE SET
		  last_obs_date = COALESCE(NULLIF(excluded.last_obs_date, ''), series_state.last_obs_date),
		  last_fetch_at = excluded.last_fetch_at, last_error = excluded.last_error, stale_after_days = excluded.stale_after_days`,
		d.ID, lastObs, now, errMsg, d.StaleAfterDays); err != nil {
		slog.Warn("series: state write failed", "series", d.ID, "err", err)
	}
}

func (r *Runner) lastObs(ctx context.Context, id string) (string, int, error) {
	var last sql.NullString
	var n int
	err := r.DB.QueryRowContext(ctx, `SELECT MAX(obs_date), COUNT(*) FROM series_obs WHERE series_id = ?`, id).Scan(&last, &n)
	return last.String, n, err
}

func (r *Runner) loadObs(ctx context.Context, id string) ([]Obs, error) {
	rows, err := r.DB.QueryContext(ctx, `SELECT obs_date, value FROM series_obs WHERE series_id = ? ORDER BY obs_date`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Obs
	for rows.Next() {
		var o Obs
		if err := rows.Scan(&o.Date, &o.Value); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// upsertBatch is the rows per transaction. SQLite has one writer; small batches keep the 00:30 snapshot job and
// every other writer from waiting behind a backfill (busy_timeout is 5 s).
const upsertBatch = 500

// upsert writes observations: new rows are inserted; an existing row is updated (value and fetched_at) only when the
// value changed, so an unchanged refetch writes nothing. Returns the rows inserted or changed.
func (r *Runner) upsert(ctx context.Context, id string, obs []Obs) (int, error) {
	now := r.now().Unix()
	changed := 0
	for start := 0; start < len(obs); start += upsertBatch {
		end := start + upsertBatch
		if end > len(obs) {
			end = len(obs)
		}
		tx, err := r.DB.BeginTx(ctx, nil)
		if err != nil {
			return changed, err
		}
		stmt, err := tx.PrepareContext(ctx, `
			INSERT INTO series_obs (series_id, obs_date, value, fetched_at) VALUES (?,?,?,?)
			ON CONFLICT(series_id, obs_date) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at
			WHERE series_obs.value <> excluded.value`)
		if err != nil {
			tx.Rollback()
			return changed, err
		}
		for _, o := range obs[start:end] {
			res, err := stmt.ExecContext(ctx, id, o.Date, o.Value, now)
			if err != nil {
				stmt.Close()
				tx.Rollback()
				return changed, err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				changed++
			}
		}
		stmt.Close()
		if err := tx.Commit(); err != nil {
			return changed, err
		}
	}
	return changed, nil
}

// orderDerived sorts derived definitions so a derived series comes after any derived series it reads.
func orderDerived(defs []Def) ([]Def, error) {
	byID := map[string]Def{}
	for _, d := range defs {
		byID[d.ID] = d
	}
	var out []Def
	state := map[string]int{} // 1 visiting, 2 done
	var visit func(id string) error
	visit = func(id string) error {
		switch state[id] {
		case 2:
			return nil
		case 1:
			return fmt.Errorf("derived series cycle at %s", id)
		}
		state[id] = 1
		d := byID[id]
		for _, in := range d.Derive.Inputs {
			if _, ok := byID[in]; ok {
				if err := visit(in); err != nil {
					return err
				}
			}
		}
		state[id] = 2
		out = append(out, d)
		return nil
	}
	ids := make([]string, 0, len(byID))
	for id := range byID {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if err := visit(id); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Snapshot writes one shadow_snapshots row per enabled series of a job (whose snapshot setting is on) for date (YYYY-MM-DD): the newest observation on or
// before that date. A series with no observation gets a row with a NULL value, so every enabled series appears daily.
// So does a series marked blank_when_stale (Risk v2) whose newest value is past its stale limit. It writes nothing else.
func (r *Runner) Snapshot(ctx context.Context, date, schedule string) (int, error) {
	defs, err := r.LoadDefs(ctx)
	if err != nil {
		return 0, err
	}
	tx, err := r.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	n := 0
	for _, d := range defs {
		if !d.Enabled || d.Schedule != schedule || !d.snapshotOn() {
			continue
		}
		var od sql.NullString
		var v sql.NullFloat64
		err := tx.QueryRowContext(ctx, `SELECT obs_date, value FROM series_obs WHERE series_id = ? AND obs_date <= ? ORDER BY obs_date DESC LIMIT 1`, d.ID, date).Scan(&od, &v)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return n, err
		}
		if on, derr := day(date); derr == nil && od.Valid && d.Derive.blankNow(od.String, d.StaleAfterDays, on) {
			od, v = sql.NullString{}, sql.NullFloat64{} // stale input: no score today, never the last one carried forward
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO shadow_snapshots (snapshot_date, series_id, value, score, obs_date) VALUES (?,?,?,NULL,?)
			ON CONFLICT(snapshot_date, series_id) DO UPDATE SET value=excluded.value, obs_date=excluded.obs_date`,
			date, d.ID, nullF(v), nullS(od)); err != nil {
			return n, err
		}
		n++
	}
	return n, tx.Commit()
}

func nullF(v sql.NullFloat64) any {
	if v.Valid {
		return v.Float64
	}
	return nil
}
func nullS(v sql.NullString) any {
	if v.Valid {
		return v.String
	}
	return nil
}

// RunDaily is the 00:45 UTC job.
func (r *Runner) RunDaily(ctx context.Context) error { return r.RunJob(ctx, ScheduleDaily) }

// RunMacro is the 01:30 UTC job for display series: the national ones every night, then the states and the weekly ones on Saturdays.
func (r *Runner) RunMacro(ctx context.Context) error {
	err := r.RunJob(ctx, ScheduleNational)
	if r.now().Weekday() == time.Saturday {
		err = errors.Join(err, r.RunJob(ctx, ScheduleStates), r.RunJob(ctx, ScheduleWeekly), r.RunWorld(ctx))
	}
	return err
}

// RunCrypto is the 02:00 UTC job: exchange derivatives and the extra on-chain series.
func (r *Runner) RunCrypto(ctx context.Context) error { return r.RunJob(ctx, ScheduleCrypto) }

// RunJob runs one schedule: a switch check, an incremental refresh, then the snapshot. It never panics and never
// touches the composite's tables. Returns nil with no work when the switch is off.
func (r *Runner) RunJob(ctx context.Context, schedule string) (err error) {
	began := time.Now()
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("series daily job panic: %v", p)
		}
	}()
	if !r.Enabled(ctx) {
		slog.Info("series: shadow job off (series_shadow_enabled)")
		return nil
	}
	res, err := r.Refresh(ctx, Options{Schedule: schedule})
	failed := 0
	for _, x := range res {
		if x.Err != "" {
			failed++
		}
	}
	if err != nil {
		slog.Warn("series: refresh stopped", "err", err)
	}
	n, serr := r.Snapshot(ctx, r.now().Format("2006-01-02"), schedule)
	slog.Info("series: "+schedule+" shadow job", "series", len(res), "failed", failed, "snapshotRows", n, "seconds", int(time.Since(began).Seconds()))
	if serr != nil {
		return serr
	}
	return err
}

func truncate(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n]
	}
	return s
}
