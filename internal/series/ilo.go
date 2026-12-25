package series

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// ProviderILO is the ILO's yearly unemployment file (ILOSTAT bulk service, no key). It runs years into the future and marks
// each figure that rests on a country's own data; the World Bank republishes it without the marks and up to a year late.
const ProviderILO = "ilo"

// iloRealFrom: from this year on only marked ("real") figures are stored. Older years keep ILO's modelled estimates.
const iloRealFrom = "2025"

// ILO's own total for the euro area does not exist: it is worked out from the members, weighted by labour force.
const euroArea = "AUT BEL BGR HRV CYP EST FIN FRA DEU GRC IRL ITA LVA LTU LUX MLT NLD PRT SVK SVN ESP"

// ILO reads the file. provider_key is "une/ISO3" (15 and over) or "youth/ISO3" (15 to 24); EMU is the euro area.
type ILO struct {
	BaseURL string
	g       *getter
	t       tables
}

func NewILO() *ILO {
	return newILO("https://rplumber.ilo.org/data/indicator/", newWindowLimiter(1, 5*time.Second), 20*time.Second)
}

func newILO(base string, lim *windowLimiter, backoff time.Duration) *ILO {
	return &ILO{BaseURL: base, g: &getter{name: "series_ilo", client: &http.Client{Timeout: 100 * time.Second}, lim: lim, retries: 1, backoff: backoff,
		headers: map[string]string{"Accept": "*/*"}}}
}

func (p *ILO) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	age, area, ok := strings.Cut(def.ProviderKey, "/")
	if !ok || len(area) != 3 || (age != "une" && age != "youth") {
		return nil, fmt.Errorf("ilo %q: want une/ISO3 or youth/ISO3", def.ProviderKey)
	}
	rows, err := p.rates(ctx)
	if err != nil {
		return nil, fmt.Errorf("ilo %s: %w", def.ProviderKey, err)
	}
	if len(rows[def.ProviderKey]) == 0 {
		return nil, fmt.Errorf("ilo %s: no figures", def.ProviderKey)
	}
	return append([]Obs(nil), rows[def.ProviderKey]...), nil
}

// rates holds "une/ISO3" and "youth/ISO3", and under "real/" + the same key the figures that are not modelled.
func (p *ILO) rates(ctx context.Context) (map[string][]Obs, error) {
	return p.t.all("rates", func() (map[string][]Obs, error) {
		q := "?sex=SEX_T&type=code&format=.csv&id="
		body, err := p.g.get(ctx, p.BaseURL+q+"UNE_2EAP_SEX_AGE_RT_A&classif1=AGE_YTHADULT_YGE15+AGE_YTHADULT_Y15-24")
		if err != nil {
			return nil, err
		}
		rows, err := parseILO(body, true)
		if err != nil {
			return nil, err
		}
		if body, err = p.g.get(ctx, p.BaseURL+q+"EAP_2EAP_SEX_AGE_NB_A&classif1=AGE_YTHADULT_YGE15"); err != nil {
			return nil, err
		}
		force, err := parseILO(body, false)
		if err != nil {
			return nil, err
		}
		rows["une/EMU"], rows["real/une/EMU"] = iloEuroArea(rows, force)
		return inOrder(rows)
	})
}

var iloAges = map[string]string{"AGE_YTHADULT_YGE15": "une", "AGE_YTHADULT_Y15-24": "youth"}

// parseILO keeps countries only. With flagged, a figure of iloRealFrom or later needs the mark; without any mark in the
// file nothing can be told apart, and that is an error. The labour force has no marks: it only serves as a weight.
func parseILO(body []byte, flagged bool) (map[string][]Obs, error) {
	r := csv.NewReader(bytes.NewReader(body))
	head, err := r.Read()
	if err != nil {
		return nil, errors.New("layout changed")
	}
	c, err := columns(head, "ref_area", "classif1", "time", "obs_value", "obs_status", "sex")
	if err != nil {
		return nil, err
	}
	rows := map[string][]Obs{}
	marks := 0
	for {
		x, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("layout changed")
		}
		area, age, year, status := x[c[0]], iloAges[x[c[1]]], x[c[2]], x[c[4]]
		if age == "" || x[c[5]] != "SEX_T" || (status != "" && status != "R") {
			return nil, fmt.Errorf("layout changed: %s %s %q", x[c[1]], x[c[5]], status)
		}
		if len(area) != 3 || (area[0] == 'X' && area[1] >= '0' && area[1] <= '9') || x[c[3]] == "" { // X01 and so on are groups
			continue
		}
		real := status == "R"
		if real {
			marks++
		}
		if flagged && !real && year >= iloRealFrom {
			continue
		}
		d, err := periodStart(year)
		if err != nil {
			return nil, err
		}
		v, err := strconv.ParseFloat(x[c[3]], 64)
		if err != nil {
			return nil, fmt.Errorf("value %q", x[c[3]])
		}
		k := age + "/" + area
		rows[k] = append(rows[k], Obs{Date: d, Value: v})
		if real {
			rows["real/"+k] = append(rows["real/"+k], Obs{Date: d, Value: v})
		}
	}
	if len(rows) == 0 || (flagged && marks == 0) {
		return nil, errors.New("layout changed: no figure is marked as real")
	}
	return rows, nil
}

func byDate(o []Obs) map[string]float64 {
	m := map[string]float64{}
	for _, x := range o {
		m[x.Date] = x.Value
	}
	return m
}

// iloEuroArea gives the years in which every member has a figure, and those in which every member's is real.
func iloEuroArea(rate, force map[string][]Obs) (all, real []Obs) {
	type sum struct {
		v, w    float64
		n, real int
	}
	members := strings.Fields(euroArea)
	years := map[string]*sum{}
	for _, m := range members {
		w, r := byDate(force["une/"+m]), byDate(rate["real/une/"+m])
		for _, x := range rate["une/"+m] {
			if w[x.Date] <= 0 {
				continue
			}
			s := years[x.Date]
			if s == nil {
				s = &sum{}
				years[x.Date] = s
			}
			s.v += x.Value * w[x.Date]
			s.w += w[x.Date]
			s.n++
			if _, ok := r[x.Date]; ok {
				s.real++
			}
		}
	}
	for d, s := range years {
		if s.n == len(members) {
			o := Obs{Date: d, Value: s.v / s.w}
			all = append(all, o)
			if s.real == len(members) {
				real = append(real, o)
			}
		}
	}
	return all, real
}
