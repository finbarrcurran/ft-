package heatmap

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strings"
	"time"

	"ft/internal/market"
)

// The sector view (ITC Wave 5, W5-05): stocks held and watched beside the sector ETFs, over a day, a week, a month or the year
// so far. Free index member lists with prices do not exist, so it is not a map of a whole index.

// Period is one choice of the sector view. Full is the change that gets the strongest colour.
type Period struct {
	Key, Label string
	Full       float64
}

var Periods = []Period{{"1d", "1 day", 3}, {"1w", "1 week", 6}, {"1m", "1 month", 12}, {"ytd", "Year to date", 30}}

// PeriodOf returns the named period, else one day.
func PeriodOf(key string) Period {
	for _, p := range Periods {
		if p.Key == key {
			return p
		}
	}
	return Periods[0]
}

// DayClose is one daily close.
type DayClose struct {
	Date  string
	Close float64
}

const maxBaseGap = 10 // days: a start further back than this is not the start of the period

// Change is the percent change over the period up to the last close, and the day it starts from. Nothing without a close near
// the start.
func Change(c []DayClose, period string) (pct float64, from string, ok bool) {
	if len(c) < 2 {
		return 0, "", false
	}
	last := c[len(c)-1]
	d, err := time.Parse("2006-01-02", last.Date)
	if err != nil {
		return 0, "", false
	}
	var want time.Time
	switch period {
	case "1w":
		want = d.AddDate(0, 0, -7)
	case "1m":
		want = d.AddDate(0, -1, 0)
		if want.Day() != d.Day() { // 31 March: the last day of February
			want = want.AddDate(0, 0, -want.Day())
		}
	case "ytd":
		want = time.Date(d.Year()-1, 12, 31, 0, 0, 0, 0, time.UTC)
	default:
		want = d.AddDate(0, 0, -1)
	}
	w := want.Format("2006-01-02")
	i := sort.Search(len(c), func(i int) bool { return c[i].Date > w }) - 1
	if i < 0 || c[i].Close <= 0 {
		return 0, "", false
	}
	if b, err := time.Parse("2006-01-02", c[i].Date); err != nil || want.Sub(b) > maxBaseGap*24*time.Hour {
		return 0, "", false
	}
	return (last.Close/c[i].Close - 1) * 100, c[i].Date, true
}

// NoSector is the group of stocks without a sector in FT.
const NoSector = "No sector set"

var sectorWords = map[string]string{
	"information technology": "Technology", "semiconductors": "Technology", "software": "Technology",
	"health care": "Healthcare", "basic materials": "Materials", "precious metals": "Materials", "metals & mining": "Materials",
	"industrial goods": "Industrials", "aerospace & defense": "Industrials", "consumer cyclical": "Consumer Discretionary",
	"consumer defensive": "Consumer Staples", "financial services": "Financials", "financial": "Financials", "communications": "Communication Services",
}

// SectorOf maps FT's sector names to the eleven standard ones: the sector tag first, then the free text, then the sample list.
func SectorOf(ticker string, names ...string) string {
	for _, n := range names {
		n = strings.TrimSpace(n)
		for _, s := range Sectors {
			if strings.EqualFold(s, n) {
				return s
			}
		}
		if s, ok := sectorWords[strings.ToLower(n)]; ok {
			return s
		}
	}
	for _, t := range Tiles {
		if t.Ticker == ticker {
			return t.Sector
		}
	}
	return NoSector
}

// SectorMap is the sector view's tiles, the newest close among them, and what had to be left out.
type SectorMap struct {
	Tiles   []MarketTile
	AsOf    string
	Missing []string
}

const staleClose = 7 // days behind the newest close before a tile is left out

// SectorTiles builds the view. Tiles have one size, sector ETFs twice that: it shows breadth, not weight.
func SectorTiles(ctx context.Context, db *sql.DB, userID int64, period string) (*SectorMap, error) {
	type item struct {
		tile   MarketTile
		closes []DayClose
	}
	var items []*item
	byTicker := map[string]*item{}
	read := func(q string, args []any, fn func(*sql.Rows) error) error {
		rows, err := db.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if err := fn(rows); err != nil {
				return err
			}
		}
		return rows.Err()
	}
	err := read(`SELECT upper(trim(h.ticker)), h.name, COALESCE(s.parent_gics,''), COALESCE(h.sector,''), 1 FROM stock_holdings h LEFT JOIN sector_universe s ON s.id = h.sector_universe_id
		WHERE h.user_id = ? AND h.deleted_at IS NULL AND COALESCE(h.ticker,'') <> ''
		UNION ALL SELECT upper(trim(w.ticker)), COALESCE(w.company_name, w.ticker), COALESCE(s.parent_gics,''), COALESCE(w.sector,''), 0 FROM watchlist w LEFT JOIN sector_universe s ON s.id = w.sector_universe_id
		WHERE w.user_id = ? AND w.deleted_at IS NULL AND w.kind = 'stock' ORDER BY 5 DESC, 1`, []any{userID, userID}, func(r *sql.Rows) error {
		var t, name, gics, text string
		var held bool
		if err := r.Scan(&t, &name, &gics, &text, &held); err != nil {
			return err
		}
		if byTicker[t] == nil {
			byTicker[t] = &item{tile: MarketTile{Ticker: t, Name: name, Sector: SectorOf(t, gics, text), MarketCapB: 1, Held: held}}
			items = append(items, byTicker[t])
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	err = read(`SELECT ticker, date, close FROM stock_day_closes ORDER BY ticker, date`, nil, func(r *sql.Rows) error {
		var t string
		var c DayClose
		if err := r.Scan(&t, &c.Date, &c.Close); err != nil {
			return err
		}
		if it := byTicker[t]; it != nil {
			it.closes = append(it.closes, c)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	// one tile for each ETF, under the sector of its first row; the plain sector funds come last in the table, so take them first
	etf := map[string]*item{}
	ids := map[int64]*item{}
	err = read(`SELECT id, etf_ticker_primary, display_name, parent_gics FROM sector_universe WHERE active = 1 ORDER BY code NOT LIKE 'gics_%', display_order_auto`, nil, func(r *sql.Rows) error {
		var id int64
		var t, name, gics string
		if err := r.Scan(&id, &t, &name, &gics); err != nil {
			return err
		}
		if it := byTicker[t]; it != nil && it.tile.Sector == NoSector {
			it.tile.Sector = SectorOf(t, gics) // a fund that is held, such as SLV
		}
		if etf[t] == nil && byTicker[t] == nil {
			etf[t] = &item{tile: MarketTile{Ticker: t, Name: "ETF: " + strings.TrimSuffix(name, " (GICS)"), Sector: SectorOf(t, gics), MarketCapB: 2}}
			ids[id] = etf[t]
			items = append(items, etf[t])
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	err = read(`SELECT sector_universe_id, snapshot_date, close_primary FROM sector_snapshots WHERE snapshot_date >= ? ORDER BY snapshot_date`, []any{time.Now().UTC().AddDate(-1, 0, -20).Format("2006-01-02")}, func(r *sql.Rows) error {
		var id int64
		var c DayClose
		if err := r.Scan(&id, &c.Date, &c.Close); err != nil {
			return err
		}
		if it := ids[id]; it != nil {
			it.closes = append(it.closes, c)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	m := &SectorMap{}
	for _, it := range items {
		if n := len(it.closes); n > 0 && it.closes[n-1].Date > m.AsOf {
			m.AsOf = it.closes[n-1].Date
		}
	}
	p := PeriodOf(period)
	newest, _ := time.Parse("2006-01-02", m.AsOf)
	for _, it := range items {
		pct, from, ok := Change(it.closes, p.Key)
		if ok {
			d, _ := time.Parse("2006-01-02", it.closes[len(it.closes)-1].Date)
			ok = newest.Sub(d) <= staleClose*24*time.Hour
		}
		if !ok {
			m.Missing = append(m.Missing, it.tile.Ticker)
			continue
		}
		last := it.closes[len(it.closes)-1]
		it.tile.Price, it.tile.ChangePct = last.Close, pct
		it.tile.Tip = fmt.Sprintf("%s, %s to %s", p.Label, from, last.Date)
		it.tile.Shade = pct * 3 / p.Full
		m.Tiles = append(m.Tiles, it.tile)
	}
	return m, nil
}

// RefreshCloses replaces the stored year of daily closes of every stock held or watched. A ticker that fails keeps its rows.
func RefreshCloses(ctx context.Context, db *sql.DB, fetch func(ctx context.Context, ticker, rng string) ([]market.DailyClose, error), gap time.Duration) error {
	rows, err := db.QueryContext(ctx, `SELECT upper(trim(ticker)) FROM stock_holdings WHERE deleted_at IS NULL AND COALESCE(ticker,'') <> ''
		UNION SELECT upper(trim(ticker)) FROM watchlist WHERE deleted_at IS NULL AND kind = 'stock'`)
	if err != nil {
		return err
	}
	var list []string
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			rows.Close()
			return err
		}
		list = append(list, t)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	failed := 0
	for i, t := range list {
		if i > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(gap):
			}
		}
		c, err := fetch(ctx, t, "2y") // two years, so the year to date has its start on any day
		if err == nil {
			err = saveCloses(ctx, db, t, c)
		}
		if err != nil {
			failed++
			slog.Warn("sector heatmap closes", "ticker", t, "err", err)
		}
	}
	slog.Info("sector heatmap: daily closes", "tickers", len(list), "failed", failed)
	if failed > 0 && failed == len(list) {
		return errors.New("no closes at all")
	}
	return nil
}

func saveCloses(ctx context.Context, db *sql.DB, t string, c []market.DailyClose) error {
	if len(c) == 0 {
		return errors.New("no closes")
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM stock_day_closes WHERE ticker = ?`, t); err != nil {
		return err
	}
	for _, x := range c {
		if x.Close <= 0 || math.IsNaN(x.Close) {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR REPLACE INTO stock_day_closes (ticker, date, close) VALUES (?,?,?)`, t, x.Date, x.Close); err != nil {
			return err
		}
	}
	return tx.Commit()
}
