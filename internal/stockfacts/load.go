package stockfacts

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"

	"ft/internal/health"
	"ft/internal/seccontact"
)

// ErrNotUS: no US annual or quarterly report with these figures (foreign filer, fund or trust).
var ErrNotUS = errors.New("no US annual or quarterly company report")

// BigTech is always loaded, for the capital spending chart.
var BigTech = []string{"MSFT", "GOOGL", "AMZN", "META", "ORCL", "AAPL"}

const pricesFrom = "2008-06-01" // the first tagged SEC reports are from 2009

// Loader fetches the figures and prices. Weekly job.
type Loader struct {
	DB                     *sql.DB
	SECData, SECWeb, Yahoo string // base URLs
	SECGap, YahooGap       time.Duration
	Now                    func() time.Time
	sec, yahoo             *http.Client
	lastSEC, lastYahoo     time.Time
}

// NewLoader uses the public SEC and Yahoo endpoints: one SEC call a second (the limit is ten), one Yahoo call every six.
func NewLoader(db *sql.DB) *Loader {
	return &Loader{DB: db, SECData: "https://data.sec.gov", SECWeb: "https://www.sec.gov", Yahoo: "https://query1.finance.yahoo.com/v8/finance/chart",
		SECGap: time.Second, YahooGap: 6 * time.Second, Now: time.Now,
		sec: &http.Client{Timeout: 60 * time.Second, CheckRedirect: seccontact.CheckRedirect}, yahoo: &http.Client{Timeout: 60 * time.Second}}
}

var errMissing = errors.New("HTTP 404")

func get(ctx context.Context, c *http.Client, last *time.Time, gap time.Duration, provider, u, agent string) (body []byte, err error) {
	for try := 0; try < 3; try++ {
		if err = pause(ctx, gap*time.Duration(1+4*try)-time.Since(*last)); err != nil {
			return nil, err
		}
		*last = time.Now()
		var again bool
		body, again, err = once(ctx, c, u, agent)
		if errors.Is(err, errMissing) {
			health.Record(ctx, provider, nil) // the provider answered
			return nil, err
		}
		health.Record(ctx, provider, err)
		if err == nil || !again {
			return body, err
		}
	}
	return nil, err
}

func once(ctx context.Context, c *http.Client, u, agent string) ([]byte, bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, false, errors.New("bad address")
	}
	req.Header.Set("User-Agent", agent)
	resp, err := c.Do(req)
	if err != nil {
		return nil, ctx.Err() == nil, errors.New("request failed") // no detail: it could hold the contact or the address
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotFound:
		return nil, false, errMissing
	case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
		return nil, true, fmt.Errorf("HTTP %d", resp.StatusCode)
	case resp.StatusCode != http.StatusOK:
		return nil, false, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	return b, err != nil, err
}

func pause(ctx context.Context, d time.Duration) error {
	if d <= 0 {
		return ctx.Err()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}

// Universe is every stock held or watched, plus BigTech.
func Universe(ctx context.Context, db *sql.DB) ([]string, error) {
	rows, err := db.QueryContext(ctx, `SELECT upper(trim(ticker)) FROM stock_holdings WHERE deleted_at IS NULL AND ticker IS NOT NULL
		UNION SELECT upper(trim(ticker)) FROM watchlist WHERE deleted_at IS NULL AND kind = 'stock'`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	set := map[string]bool{}
	for _, t := range BigTech {
		set[t] = true
	}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		if t != "" {
			set[t] = true
		}
	}
	out := make([]string, 0, len(set))
	for t := range set {
		out = append(out, t)
	}
	sort.Strings(out)
	return out, rows.Err()
}

// Run refreshes every ticker. One ticker's failure leaves its last good rows and does not stop the rest.
func (l *Loader) Run(ctx context.Context) error {
	contact, err := seccontact.Get()
	if err != nil {
		return err
	}
	tickers, err := Universe(ctx, l.DB)
	if err != nil {
		return err
	}
	body, err := get(ctx, l.sec, &l.lastSEC, l.SECGap, "stockfacts_sec", l.SECWeb+"/files/company_tickers.json", contact)
	if err != nil {
		return fmt.Errorf("SEC ticker list: %w", err)
	}
	ciks, err := parseTickers(body)
	if err != nil {
		return err
	}
	ok, none, failed := 0, 0, 0
	for _, t := range tickers {
		err := l.one(ctx, t, ciks, contact)
		switch {
		case err == nil:
			ok++
		case errors.Is(err, ErrNotUS):
			none++
		default:
			failed++
			slog.Warn("stock facts", "ticker", t, "err", err)
			_, _ = l.DB.ExecContext(ctx, `INSERT INTO stock_facts_state (ticker, status, note) VALUES (?, 'error', ?)
				ON CONFLICT (ticker) DO UPDATE SET status = 'error', note = excluded.note`, t, err.Error())
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
	}
	slog.Info("stock facts: weekly run", "ok", ok, "not_available", none, "failed", failed)
	return nil
}

func parseTickers(body []byte) (map[string]string, error) {
	var m map[string]struct {
		CIK    int64  `json:"cik_str"`
		Ticker string `json:"ticker"`
	}
	if err := json.Unmarshal(body, &m); err != nil || len(m) == 0 {
		return nil, errors.New("SEC ticker list: layout changed")
	}
	out := map[string]string{}
	for _, x := range m {
		out[x.Ticker] = fmt.Sprintf("%010d", x.CIK)
	}
	return out, nil
}

// warrant reports a warrant listed beside its company's share (DJTWW beside DJT): per-share figures are not its own.
func warrant(t string, ciks map[string]string) bool {
	for _, end := range []string{"WW", "W", "WS"} {
		if base := strings.TrimSuffix(t, end); base != t && base != "" && ciks[base] != "" && ciks[base] == ciks[t] {
			return true
		}
	}
	return false
}

func (l *Loader) one(ctx context.Context, t string, ciks map[string]string, contact string) error {
	cik := ciks[strings.ReplaceAll(t, ".", "-")]
	if cik == "" || warrant(t, ciks) {
		return l.none(ctx, t, cik, "")
	}
	body, err := get(ctx, l.sec, &l.lastSEC, l.SECGap, "stockfacts_sec", l.SECData+"/api/xbrl/companyfacts/CIK"+cik+".json", contact)
	if errors.Is(err, errMissing) {
		return l.none(ctx, t, cik, "")
	}
	if err != nil {
		return fmt.Errorf("SEC: %w", err)
	}
	name, facts, err := Parse(body)
	if errors.Is(err, ErrNotUS) {
		return l.none(ctx, t, cik, name)
	}
	if err != nil {
		return err
	}
	from, to := day(pricesFrom).Unix(), l.Now().UTC().Add(48*time.Hour).Unix()
	body, err = get(ctx, l.yahoo, &l.lastYahoo, l.YahooGap, "stockfacts_yahoo", fmt.Sprintf("%s/%s?period1=%d&period2=%d&interval=1d&events=split", l.Yahoo, url.PathEscape(strings.ReplaceAll(t, ".", "-")), from, to), "Mozilla/5.0 (compatible; FT/1.0; personal use)")
	if err != nil {
		return fmt.Errorf("prices: %w", err)
	}
	closes, splits, err := parsePrices(body)
	if err != nil {
		return err
	}
	return l.save(ctx, t, cik, name, facts, closes, splits)
}

func (l *Loader) none(ctx context.Context, t, cik, name string) error {
	if _, err := l.DB.ExecContext(ctx, `INSERT INTO stock_facts_state (ticker, cik, name, status, note, fetched_at) VALUES (?,?,?,'not_available',?,?)
		ON CONFLICT (ticker) DO UPDATE SET cik = excluded.cik, name = excluded.name, status = excluded.status, note = excluded.note, fetched_at = excluded.fetched_at`,
		t, cik, name, ErrNotUS.Error(), l.Now().Unix()); err != nil {
		return err
	}
	return ErrNotUS
}

// save replaces one ticker's rows in one transaction. A first-filed value never changes, except where the SEC corrects its data.
func (l *Loader) save(ctx context.Context, t, cik, name string, facts []Fact, closes []Close, splits []Split) error {
	tx, err := l.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []string{`DELETE FROM stock_facts WHERE ticker = ?`, `DELETE FROM stock_week_closes WHERE ticker = ?`, `DELETE FROM stock_splits WHERE ticker = ?`} {
		if _, err := tx.ExecContext(ctx, q, t); err != nil {
			return err
		}
	}
	for _, f := range facts {
		if _, err := tx.ExecContext(ctx, `INSERT INTO stock_facts (ticker, tag, period_start, period_end, value, filed) VALUES (?,?,?,?,?,?)`, t, f.Tag, f.Start, f.End, f.Value, f.Filed); err != nil {
			return err
		}
	}
	for _, c := range closes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO stock_week_closes (ticker, date, close) VALUES (?,?,?)`, t, c.Date, c.Value); err != nil {
			return err
		}
	}
	for _, s := range splits {
		if _, err := tx.ExecContext(ctx, `INSERT INTO stock_splits (ticker, date, ratio) VALUES (?,?,?)`, t, s.Date, s.Ratio); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO stock_facts_state (ticker, cik, name, status, note, fetched_at) VALUES (?,?,?,'ok','',?)
		ON CONFLICT (ticker) DO UPDATE SET cik = excluded.cik, name = excluded.name, status = 'ok', note = '', fetched_at = excluded.fetched_at`, t, cik, name, l.Now().Unix()); err != nil {
		return err
	}
	return tx.Commit()
}

// parsePrices reads Yahoo's daily chart: the last close of each week and the splits.
func parsePrices(body []byte) ([]Close, []Split, error) {
	var env struct {
		Chart struct {
			Result []struct {
				Meta struct {
					Offset   int64  `json:"gmtoffset"`
					Currency string `json:"currency"`
				} `json:"meta"`
				Timestamp []int64 `json:"timestamp"`
				Events    struct {
					Splits map[string]struct {
						Date        int64   `json:"date"`
						Numerator   float64 `json:"numerator"`
						Denominator float64 `json:"denominator"`
					} `json:"splits"`
				} `json:"events"`
				Indicators struct {
					Quote []struct {
						Close []*float64 `json:"close"`
					} `json:"quote"`
				} `json:"indicators"`
			} `json:"result"`
		} `json:"chart"`
	}
	if err := json.Unmarshal(body, &env); err != nil || len(env.Chart.Result) == 0 || len(env.Chart.Result[0].Indicators.Quote) == 0 {
		return nil, nil, errors.New("prices: layout changed")
	}
	r := env.Chart.Result[0]
	if r.Meta.Currency != "USD" {
		return nil, nil, errors.New("prices: not in US dollars")
	}
	local := func(ts int64) time.Time { return time.Unix(ts+r.Meta.Offset, 0).UTC() }
	var closes []Close
	week := ""
	for i, ts := range r.Timestamp {
		q := r.Indicators.Quote[0].Close
		if i >= len(q) || q[i] == nil {
			continue
		}
		d := local(ts)
		y, w := d.ISOWeek()
		c := Close{d.Format("2006-01-02"), *q[i]}
		if k := fmt.Sprintf("%d-%d", y, w); k == week {
			closes[len(closes)-1] = c
		} else {
			closes, week = append(closes, c), k
		}
	}
	if len(closes) == 0 {
		return nil, nil, errors.New("prices: none")
	}
	var splits []Split
	for _, s := range r.Events.Splits {
		if s.Numerator > 0 && s.Denominator > 0 {
			splits = append(splits, Split{local(s.Date).Format("2006-01-02"), s.Numerator / s.Denominator})
		}
	}
	sort.Slice(splits, func(i, j int) bool { return splits[i].Date < splits[j].Date })
	return closes, splits, nil
}

// Listed is one row of the ticker picker.
type Listed struct {
	Ticker    string `json:"ticker"`
	Name      string `json:"name"`
	Status    string `json:"status"`
	FetchedAt int64  `json:"fetchedAt"`
}

// List gives every ticker looked up so far.
func List(ctx context.Context, db *sql.DB) ([]Listed, error) {
	rows, err := db.QueryContext(ctx, `SELECT ticker, name, status, fetched_at FROM stock_facts_state ORDER BY ticker`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Listed{}
	for rows.Next() {
		var x Listed
		if err := rows.Scan(&x.Ticker, &x.Name, &x.Status, &x.FetchedAt); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// Company is the answer for one ticker.
type Company struct {
	Ticker    string `json:"ticker"`
	Name      string `json:"name"`
	CIK       string `json:"cik"`
	Status    string `json:"status"`
	FetchedAt int64  `json:"fetchedAt"`
	Stale     bool   `json:"stale"` // the last good fetch is over two weekly runs old
	Sheet     *Sheet `json:"sheet,omitempty"`
}

// Get reads one ticker. A ticker never looked up is "not_available".
func Get(ctx context.Context, db *sql.DB, ticker string, now time.Time) (*Company, error) {
	c := &Company{Ticker: ticker, Status: "not_available"}
	err := db.QueryRowContext(ctx, `SELECT cik, name, status, fetched_at FROM stock_facts_state WHERE ticker = ?`, ticker).Scan(&c.CIK, &c.Name, &c.Status, &c.FetchedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return c, nil
	}
	if err != nil || c.Status == "not_available" || c.FetchedAt == 0 {
		return c, err
	}
	c.Stale = now.Unix()-c.FetchedAt > 15*86400
	var facts []Fact
	err = each(ctx, db, `SELECT tag, period_start, period_end, value, filed FROM stock_facts WHERE ticker = ?`, ticker, func(r *sql.Rows) error {
		var f Fact
		defer func() { facts = append(facts, f) }()
		return r.Scan(&f.Tag, &f.Start, &f.End, &f.Value, &f.Filed)
	})
	if err != nil {
		return nil, err
	}
	var splits []Split
	err = each(ctx, db, `SELECT date, ratio FROM stock_splits WHERE ticker = ? ORDER BY date`, ticker, func(r *sql.Rows) error {
		var s Split
		defer func() { splits = append(splits, s) }()
		return r.Scan(&s.Date, &s.Ratio)
	})
	if err != nil {
		return nil, err
	}
	var closes []Close
	err = each(ctx, db, `SELECT date, close FROM stock_week_closes WHERE ticker = ? ORDER BY date`, ticker, func(r *sql.Rows) error {
		var x Close
		defer func() { closes = append(closes, x) }()
		return r.Scan(&x.Date, &x.Value)
	})
	if err != nil {
		return nil, err
	}
	s := Build(facts, splits, closes)
	c.Sheet = &s
	return c, nil
}

func each(ctx context.Context, db *sql.DB, q, arg string, scan func(*sql.Rows) error) error {
	rows, err := db.QueryContext(ctx, q, arg)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := scan(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}
