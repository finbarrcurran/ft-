package series

import (
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"
)

// ITC Wave 6, W6-03: averages weighted by GDP, and the newest figures of every country.

// ProviderWorld works out the weighted averages. provider_key is "policy", "cpi" or "unemployment", with "/coverage" for the
// share of world GDP behind each figure.
const ProviderWorld = "world"

//go:embed world_members.json
var worldMembersJSON []byte

// World reads BIS, World Bank and ILO files through the same downloads as the other International series.
type World struct {
	bis     *BIS
	wb      *WorldBank
	ilo     *ILO
	members map[string]map[string]string // average -> BIS code -> World Bank code
	now     func() time.Time
}

func NewWorld(b *BIS, w *WorldBank, l *ILO) *World {
	var f struct {
		Policy map[string]string `json:"policy"`
		CPI    map[string]string `json:"cpi"`
	}
	if err := json.Unmarshal(worldMembersJSON, &f); err != nil {
		panic("world_members.json: " + err.Error()) // embedded, so a test catches it
	}
	return &World{bis: b, wb: w, ilo: l, now: time.Now, members: map[string]map[string]string{"policy": f.Policy, "cpi": f.CPI}}
}

func (t *tables) all(key string, load func() (map[string][]Obs, error)) (map[string][]Obs, error) {
	if _, err := t.get(key, "", load); err != nil {
		t.mu.Lock()
		defer t.mu.Unlock()
		if e := t.m[key]; e.err != nil {
			return nil, e.err
		}
		return t.m[key].rows, nil
	}
	return nil, errors.New("layout changed") // no table has a nameless row
}

func (p *BIS) table(ctx context.Context, file string) (map[string][]Obs, error) {
	return p.t.all(file, func() (map[string][]Obs, error) {
		body, err := p.g.get(ctx, p.BaseURL+"/"+file+"_csv_col.zip")
		if err != nil {
			return nil, err
		}
		return parseBIS(body)
	})
}

// world is an indicator for every country and group of countries since 1995.
func (p *WorldBank) world(ctx context.Context, ind string) (map[string][]Obs, error) {
	return p.t.all("all/"+ind, func() (map[string][]Obs, error) {
		body, err := p.g.get(ctx, p.BaseURL+"/country/all/indicator/"+ind+"?format=json&per_page=20000&date=1995:2100")
		if err != nil {
			return nil, err
		}
		return parseWorldBank(body)
	})
}

// Country is one economy of the World Bank's list, groups left out.
type Country struct{ ISO2, ISO3, Name, Region string }

func (p *WorldBank) countries(ctx context.Context) ([]Country, error) {
	body, err := p.g.get(ctx, p.BaseURL+"/country?format=json&per_page=1000")
	if err != nil {
		return nil, err
	}
	var env []json.RawMessage
	var data []struct {
		ID     string `json:"id"`
		ISO2   string `json:"iso2Code"`
		Name   string `json:"name"`
		Region struct {
			ID    string `json:"id"`
			Value string `json:"value"`
		} `json:"region"`
	}
	if json.Unmarshal(body, &env) != nil || len(env) != 2 || json.Unmarshal(env[1], &data) != nil {
		return nil, errors.New("country list: layout changed")
	}
	var out []Country
	for _, c := range data {
		if c.Region.ID != "NA" { // "Aggregates"
			out = append(out, Country{c.ISO2, c.ID, c.Name, strings.TrimSpace(c.Region.Value)})
		}
	}
	if len(out) < 150 {
		return nil, fmt.Errorf("country list: only %d countries", len(out))
	}
	return out, nil
}

// An average needs this share of its members' GDP. The policy rate allows for Japan, which had none in 2013-16; prices do
// not allow for the few that report late, because the late ones have the high inflation.
var worldShare = map[string]float64{"policy": 0.90, "cpi": 0.95, "unemployment": 0.95}

// The policy rate starts in 2006: before that too few members had one for most months.
var worldStart = map[string]string{"policy": "2006", "cpi": "2000", "unemployment": "2000"}

type weighted struct {
	Date            string
	Value, Coverage float64 // Coverage: percent of world GDP
}

// weightedAverage weighs each member by its GDP of the year before, or of two years before while last year's is not out yet.
// data and gdp are by World Bank code; gdp also has WLD, the world. A member without a figure for the period is left out of
// it, never carried forward.
func weightedAverage(data, gdp map[string][]Obs, minShare float64) []weighted {
	g := map[string]map[string]float64{}
	for c, o := range gdp {
		g[c] = map[string]float64{}
		for _, x := range o {
			g[c][x.Date[:4]] = x.Value
		}
	}
	type sum struct{ v, w float64 }
	dates := map[string]*sum{}
	weightYear := func(date string) string {
		t, err := time.Parse("2006-01-02", date)
		if err != nil {
			return ""
		}
		y := fmt.Sprint(t.Year() - 1)
		if g["WLD"][y] == 0 {
			y = fmt.Sprint(t.Year() - 2)
		}
		return y
	}
	total := map[string]float64{} // GDP of all members by weight year
	for c := range data {
		for y, v := range g[c] {
			total[y] += v
		}
	}
	for c, o := range data {
		for _, x := range o {
			w := g[c][weightYear(x.Date)]
			if w <= 0 {
				continue
			}
			s := dates[x.Date]
			if s == nil {
				s = &sum{}
				dates[x.Date] = s
			}
			s.v += w * x.Value
			s.w += w
		}
	}
	var out []weighted
	for d, s := range dates {
		y := weightYear(d)
		if world := g["WLD"][y]; world > 0 && s.w >= minShare*total[y] {
			out = append(out, weighted{d, s.v / s.w, s.w / world * 100})
		}
	}
	return out
}

// sameMembers gives the unemployment of the countries that have a figure and a weight in every year from worldStart to the
// last year before iloRealFrom. The average ends there: later years have real figures only, which China and about 90
// others do not have for 2025, so it would be an average of other countries.
func sameMembers(cs []Country, rates, gdp map[string][]Obs) map[string][]Obs {
	from, _ := strconv.Atoi(worldStart["unemployment"])
	to, _ := strconv.Atoi(iloRealFrom)
	out := map[string][]Obs{}
	for _, c := range cs {
		r, g := byDate(rates["une/"+c.ISO3]), byDate(gdp[c.ISO3])
		var o []Obs
		for y := from; y < to; y++ {
			d := fmt.Sprintf("%d-01-01", y)
			if v, ok := r[d]; ok && g[fmt.Sprintf("%d-01-01", y-1)] > 0 {
				o = append(o, Obs{Date: d, Value: v})
			}
		}
		if len(o) == to-from {
			out[c.ISO3] = o
		}
	}
	return out
}

func (p *World) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	kind, part, _ := strings.Cut(def.ProviderKey, "/")
	if worldShare[kind] == 0 || (part != "" && part != "coverage") {
		return nil, fmt.Errorf("world %q: unknown key", def.ProviderKey)
	}
	gdp, err := p.wb.world(ctx, "NY.GDP.MKTP.CD")
	if err != nil {
		return nil, fmt.Errorf("world %s: weights: %w", kind, err)
	}
	data := map[string][]Obs{}
	if kind == "unemployment" {
		all, err := p.ilo.rates(ctx)
		if err != nil {
			return nil, fmt.Errorf("world %s: %w", kind, err)
		}
		cs, err := p.wb.countries(ctx)
		if err != nil {
			return nil, fmt.Errorf("world %s: %w", kind, err)
		}
		data = sameMembers(cs, all, gdp)
	} else {
		file, code := "WS_CBPOL", "M:%s"
		if kind == "cpi" {
			file, code = "WS_LONG_CPI", "M:%s:771"
		}
		t, err := p.bis.table(ctx, file)
		if err != nil {
			return nil, fmt.Errorf("world %s: %w", kind, err)
		}
		for b, w := range p.members[kind] {
			data[w] = t[fmt.Sprintf(code, b)]
		}
	}
	rows := map[string][]Obs{}
	for _, a := range weightedAverage(data, gdp, worldShare[kind]) {
		v := a.Value
		if part != "" {
			v = a.Coverage
		}
		if a.Date >= worldStart[kind] {
			rows[""] = append(rows[""], Obs{Date: a.Date, Value: v})
		}
	}
	if rows, err = inOrder(rows); err != nil {
		return nil, fmt.Errorf("world %s: %w", kind, err)
	}
	return rows[""], nil
}

// worldIndicators are the columns of the world table: yearly ones from the World Bank and the ILO, then two from BIS.
var worldIndicators = []struct {
	Key, Source string
	MaxAge      int // days from the start of the period; an older figure is left out
}{
	{"gdp", "NY.GDP.MKTP.CD", 1100}, {"gdp_pc", "NY.GDP.PCAP.CD", 1100}, {"growth", "NY.GDP.MKTP.KD.ZG", 1100},
	{"cpi", "FP.CPI.TOTL.ZG", 1100}, {"unemployment", "ILO", 1100},
	{"policy", "WS_CBPOL/M:%s", 145}, {"debt", "WS_TC/Q:%s:G:A:N:770:A", 350},
}

// Refresh replaces the world table. It writes nothing unless every source answered.
func (p *World) Refresh(ctx context.Context, db *sql.DB) error {
	cs, err := p.wb.countries(ctx)
	if err != nil {
		return err
	}
	cs = append(cs, Country{"XM", "EMU", "Euro area", "Group"})
	now := p.now().UTC()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	type row struct {
		c   Country
		key string
		o   Obs

		modelled bool
	}
	var rows []row
	for _, ind := range worldIndicators {
		var data map[string][]Obs
		file, code, bis := strings.Cut(ind.Source, "/")
		ilo := ind.Source == "ILO"
		if bis {
			data, err = p.bis.table(ctx, file)
		} else if ilo {
			data, err = p.ilo.rates(ctx)
		} else {
			data, err = p.wb.world(ctx, ind.Source)
		}
		if err != nil {
			return fmt.Errorf("world table, %s: %w", ind.Key, err)
		}
		n := 0
		for _, c := range cs {
			o := data[c.ISO3]
			if bis {
				o = data[fmt.Sprintf(code, c.ISO2)]
			} else if ilo {
				o = data["une/"+c.ISO3]
			}
			if len(o) == 0 {
				continue
			}
			last := o[len(o)-1]
			if d, err := day(last.Date); err != nil || now.Sub(d) > time.Duration(ind.MaxAge)*24*time.Hour {
				continue
			}
			modelled := false
			if ilo {
				_, real := byDate(data["real/une/"+c.ISO3])[last.Date]
				modelled = !real
			}
			rows = append(rows, row{c, ind.Key, last, modelled})
			n++
		}
		if n < 20 {
			return fmt.Errorf("world table, %s: only %d countries", ind.Key, n)
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM world_figures`); err != nil {
		return err
	}
	for _, r := range rows {
		if _, err := tx.ExecContext(ctx, `INSERT INTO world_figures (country, name, region, indicator, period, value, fetched_at, modelled) VALUES (?,?,?,?,?,?,?,?)`,
			r.c.ISO3, r.c.Name, r.c.Region, r.key, r.o.Date, r.o.Value, now.Unix(), r.modelled); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RunWorld refreshes the world table: Saturdays after the weekly series, or on command. Same switch.
func (r *Runner) RunWorld(ctx context.Context) error {
	w, ok := r.Providers[ProviderWorld].(*World)
	if !ok || !r.Enabled(ctx) {
		return nil
	}
	if err := w.Refresh(ctx, r.DB); err != nil {
		slog.Error("world table", "err", err)
		return err
	}
	slog.Info("world table: refreshed")
	return nil
}

// WorldCountry is one line of the world table.
type WorldCountry struct {
	Code    string              `json:"code"`
	Name    string              `json:"name"`
	Region  string              `json:"region"`
	Figures map[string]WorldFig `json:"figures"`
}

type WorldFig struct {
	Period   string  `json:"period"`
	Value    float64 `json:"value"`
	Modelled bool    `json:"modelled,omitempty"` // an estimate of the ILO, not the country's own figure
}

// ListWorld reads the world table, by country name.
func ListWorld(ctx context.Context, db *sql.DB) ([]WorldCountry, error) {
	rows, err := db.QueryContext(ctx, `SELECT country, name, region, indicator, period, value, modelled FROM world_figures ORDER BY name, country`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []WorldCountry{}
	for rows.Next() {
		var c WorldCountry
		var key string
		var f WorldFig
		if err := rows.Scan(&c.Code, &c.Name, &c.Region, &key, &f.Period, &f.Value, &f.Modelled); err != nil {
			return nil, err
		}
		if n := len(out); n == 0 || out[n-1].Code != c.Code {
			c.Figures = map[string]WorldFig{}
			out = append(out, c)
		}
		out[len(out)-1].Figures[key] = f
	}
	return out, rows.Err()
}
