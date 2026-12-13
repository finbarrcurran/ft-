package mstrwatch

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// HistorySince is the first week shown in the charts.
const HistorySince = "2025-06-01"

// FetchState is kept in fetch.json so a block is remembered between runs.
type FetchState struct {
	LastAttempt string `json:"last_attempt,omitempty"`
	LastSuccess string `json:"last_success,omitempty"`
	OK          bool   `json:"ok"`
	Blocked     bool   `json:"blocked"`
	Message     string `json:"message,omitempty"`
	NewFilings  int    `json:"new_filings"`
}

type Point struct {
	Date   string   `json:"date"`
	Value  *float64 `json:"value"` // nil = not found
	Status string   `json:"status"`
}

// Zone is a threshold band for a chart, taken from the config.
type Zone struct {
	From   float64 `json:"from"`
	To     float64 `json:"to"`
	Status string  `json:"status"`
}

// zoneLimit stands in for "no upper or lower bound"; charts clip to the plot.
const zoneLimit = 1e9

// zones turns ordered threshold bands into amber and red ranges. The bands are
// tested in order, so each one starts where the previous one stopped.
func zones(bands []Band) []Zone {
	if len(bands) != 3 {
		return nil
	}
	green, amber := bands[0].Value, bands[1].Value
	if bands[0].Op == ">=" || bands[0].Op == ">" { // higher is better
		return []Zone{{From: amber, To: green, Status: bands[1].Status}, {From: -zoneLimit, To: amber, Status: bands[2].Status}}
	}
	return []Zone{{From: green, To: amber, Status: bands[1].Status}, {From: amber, To: zoneLimit, Status: bands[2].Status}}
}

type Series struct {
	ID     int     `json:"id"`
	Key    string  `json:"key"`
	From   string  `json:"from,omitempty"` // first week with a value
	Note   string  `json:"note,omitempty"`
	Points []Point `json:"points"`
	Zones  []Zone  `json:"zones,omitempty"`
}

// StatusFile is status.json: everything the card shows. It can be rebuilt from
// the cached filings plus public price history.
type StatusFile struct {
	Schema       int      `json:"schema"`
	GeneratedAt  string   `json:"generated_at"`
	Result       Result   `json:"result"`
	HistorySince string   `json:"history_since"`
	History      []Series `json:"history"`
	// Funding health for the as-of week and for every week of the history.
	Funding        *Funding   `json:"funding,omitempty"`
	FundingHistory []Funding  `json:"funding_history,omitempty"`
	Fetch          FetchState `json:"fetch"`
}

type Options struct {
	Dir     string // data directory: status.json, fetch.json, submissions.json, filings/
	Contact string // value of ContactEnv; never logged
	Fetch   bool   // call SEC
	Manual  bool   // a manual run may call SEC again after a block
	Now     time.Time
	// Prices loads the price history; nil uses the public APIs.
	Prices func(context.Context, time.Time) (PriceBook, []string)

	fetcher *secFetcher // tests
}

func readFetchState(dir string) (s FetchState) {
	if b, err := os.ReadFile(filepath.Join(dir, "fetch.json")); err == nil {
		_ = json.Unmarshal(b, &s)
	}
	return s
}

func fetchFilings(ctx context.Context, o Options) (FetchState, error) {
	st := readFetchState(o.Dir)
	st.NewFilings = 0
	if !o.Fetch {
		return st, nil
	}
	if st.Blocked && !o.Manual {
		st.Message = "automatic SEC fetch paused after a block; run ft mstr-watch-refresh by hand"
		return st, nil
	}
	st.LastAttempt = o.Now.UTC().Format(time.RFC3339)
	f := o.fetcher
	var err error
	if f == nil {
		f, err = newSECFetcher(o.Contact)
	}
	if err == nil {
		st.NewFilings, err = f.fetch(ctx, o.Dir)
	}
	switch {
	case err == nil:
		st.OK, st.Blocked, st.Message, st.LastSuccess = true, false, "", st.LastAttempt
	case errors.Is(err, ErrBlocked):
		st.OK, st.Blocked, st.Message = false, true, "SEC blocked the fetch; automatic fetching is paused until a manual run succeeds"
	default:
		st.OK, st.Message = false, err.Error()
	}
	b, _ := json.MarshalIndent(st, "", " ")
	return st, writeAtomic(filepath.Join(o.Dir, "fetch.json"), b)
}

// Refresh fetches new 8-Ks (if asked), recomputes the table and history and
// rewrites status.json. A failed fetch still recomputes from the cache; with no
// parsed filing the old status.json is left alone.
func Refresh(ctx context.Context, o Options) (*StatusFile, error) {
	if o.Now.IsZero() {
		o.Now = time.Now()
	}
	if err := os.MkdirAll(filepath.Join(o.Dir, "filings"), 0o750); err != nil {
		return nil, err
	}
	fst, err := fetchFilings(ctx, o)
	if err != nil {
		return nil, err
	}
	cfg, err := DefaultConfig()
	if err != nil {
		return nil, err
	}
	anc, err := DefaultAnchors()
	if err != nil {
		return nil, err
	}
	ws, files, err := LoadWeeklies(filepath.Join(o.Dir, "filings"), filepath.Join(o.Dir, "submissions.json"))
	if err != nil {
		return nil, err
	}
	var weeks []time.Time
	seen := map[string]bool{}
	for _, w := range ws {
		if !w.PeriodEnd.IsZero() && !seen[isoDay(w.PeriodEnd)] {
			seen[isoDay(w.PeriodEnd)] = true
			weeks = append(weeks, w.PeriodEnd)
		}
	}
	if len(weeks) == 0 {
		return nil, fmt.Errorf("no weekly 8-K in the cache (fetch: %s)", fst.Message)
	}
	sort.Slice(weeks, func(i, j int) bool { return weeks[i].Before(weeks[j]) })
	asof := weeks[len(weeks)-1]

	load := o.Prices
	if load == nil {
		load = FetchPriceBook
	}
	book, perrs := load(ctx, o.Now)

	res := Compute(cfg, anc, ws, book.At(asof), asof)
	for _, e := range perrs {
		res.Notes = append(res.Notes, "price not found: "+e)
	}
	res.Notes = append(res.Notes, fmt.Sprintf("%d 8-K files read, %d with a weekly section", files, len(ws)))
	out := &StatusFile{
		Schema: 1, GeneratedAt: o.Now.UTC().Format(time.RFC3339),
		Result: res, HistorySince: HistorySince,
		History: BuildHistory(cfg, anc, ws, book, weeks), Fetch: fst,
	}
	out.Funding, out.FundingHistory = currentFunding(res), FundingHistory(out.History)
	b, err := json.Marshal(out)
	if err != nil {
		return nil, err
	}
	return out, writeAtomic(filepath.Join(o.Dir, "status.json"), b)
}

// anchored metrics need the debt, preferred and share figures of an anchor, so
// each week uses the anchor in force then, and weeks before the oldest have none.
var anchored = map[int]bool{1: true, 3: true, 4: true}

// BuildHistory computes each metric for every reporting week since HistorySince.
func BuildHistory(cfg *Config, a *Anchors, ws []Weekly, book PriceBook, weeks []time.Time) []Series {
	out := make([]Series, len(cfg.Metrics))
	for i, m := range cfg.Metrics {
		out[i] = Series{ID: m.ID, Key: m.Key, Points: []Point{}, Zones: zones(m.Bands)}
		if anchored[m.ID] {
			out[i].Note = anchorNote(a, m.ID)
		}
	}
	since, _ := time.Parse("2006-01-02", HistorySince)
	for _, d := range weeks {
		if d.Before(since) {
			continue
		}
		r := Compute(cfg, a, ws, book.At(d), d)
		old := a.At(d)
		var past Result
		if old != nil && old != a {
			past = Compute(cfg, old, ws, book.At(d), d)
		}
		for i, m := range r.Metrics {
			if anchored[m.ID] {
				if old == nil {
					continue
				}
				if old != a {
					m = past.Metrics[i]
				}
			}
			p := Point{Date: isoDay(d), Value: m.Value, Status: m.Status}
			if m.ID == 6 { // categorical: 0 none, 1 rate raised, 2 skipped, deferred or cut
				p.Value = fp(map[string]float64{"green": 0, "amber": 1, "red": 2}[m.Status])
			}
			if p.Value != nil && out[i].From == "" {
				out[i].From = p.Date
			}
			if p.Value != nil || out[i].From != "" {
				out[i].Points = append(out[i].Points, p)
			}
		}
	}
	return out
}

// anchorNote says where an anchored series' history comes from.
func anchorNote(a *Anchors, id int) string {
	if a.History == nil || len(a.History.Anchors) == 0 {
		return "starts at the " + a.AnchorDate + " anchor; no older 10-Q/10-K anchors are loaded"
	}
	n := "uses the 10-Q/10-K anchor in force each week, back to the " + a.History.Anchors[0].Form
	switch id {
	case 1:
		n += "; there was no USD Reserve before " + a.History.ReserveEstablished
	case 3:
		n += "; USD Cash counts as zero before it was set up on " + a.History.CashEstablished +
			", and the USD Reserve before " + a.History.ReserveEstablished
	}
	return n
}

// View is what GET /api/mstr-watch returns: the file plus staleness judged at
// read time, so a dead job still shows up.
type View struct {
	Available    bool     `json:"available"`
	Stale        bool     `json:"stale"`
	StaleReasons []string `json:"stale_reasons"`
	*StatusFile
}

// ReadView reads status.json; it never writes.
func ReadView(dir string, now time.Time) (View, error) {
	v := View{StaleReasons: []string{}}
	b, err := os.ReadFile(filepath.Join(dir, "status.json"))
	if errors.Is(err, os.ErrNotExist) {
		v.Stale = true
		v.StaleReasons = append(v.StaleReasons, "no status file yet: run ft mstr-watch-refresh")
		if m := readFetchState(dir).Message; m != "" {
			v.StaleReasons = append(v.StaleReasons, m)
		}
		return v, nil
	}
	if err != nil {
		return v, err
	}
	var s StatusFile
	if err := json.Unmarshal(b, &s); err != nil {
		return v, fmt.Errorf("status.json: %w", err)
	}
	// The newest fetch outcome wins over the copy inside the status file.
	if f := readFetchState(dir); f.LastAttempt != "" {
		s.Fetch = f
	}
	if s.Funding == nil { // a status file written before the label existed
		s.Funding, s.FundingHistory = currentFunding(s.Result), FundingHistory(s.History)
	}
	v.Available, v.StatusFile = true, &s
	add := func(m string) { v.Stale, v.StaleReasons = true, append(v.StaleReasons, m) }
	if t, err := time.Parse(time.RFC3339, s.GeneratedAt); err != nil || now.Sub(t) > 8*24*time.Hour {
		add("status not rebuilt in the last 8 days")
	}
	if t, err := time.Parse("2006-01-02", s.Result.LatestFiling); err != nil || now.Sub(t) > 9*24*time.Hour {
		add("no weekly 8-K filed in the last 9 days has been read")
	}
	switch {
	case s.Fetch.Blocked:
		add("SEC blocked the last fetch: manual run needed")
	case s.Fetch.LastAttempt != "" && !s.Fetch.OK:
		add("last SEC fetch failed: " + s.Fetch.Message)
	}
	return v, nil
}
