package series

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Providers of ITC Wave 6, the International tab. None needs a key. Dates are the first day of the period, as FRED gives them.
// OECD, BIS and the World Bank answer for all economies at once, so one download serves every series that reads it.
const (
	ProviderOECD      = "oecd"
	ProviderBIS       = "bis"
	ProviderWorldBank = "worldbank"
	ProviderEurostat  = "eurostat"
)

// tables keeps a download for the length of a run: economy (or series code) -> observations.
type tables struct {
	mu sync.Mutex
	m  map[string]tableEntry
}

type tableEntry struct {
	at   time.Time
	rows map[string][]Obs
	err  error
}

const tableLife = 20 * time.Minute

func (t *tables) get(key, row string, load func() (map[string][]Obs, error)) ([]Obs, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	e, ok := t.m[key]
	if !ok || time.Since(e.at) > tableLife {
		for k, x := range t.m {
			if time.Since(x.at) > tableLife {
				delete(t.m, k)
			}
		}
		rows, err := load()
		if t.m == nil {
			t.m = map[string]tableEntry{}
		}
		e = tableEntry{time.Now(), rows, err} // a failure is kept too: five economies are not five retries
		t.m[key] = e
	}
	if e.err != nil {
		return nil, e.err
	}
	o := e.rows[row]
	if len(o) == 0 {
		return nil, fmt.Errorf("no figures for %q", row)
	}
	return append([]Obs(nil), o...), nil
}

var periodForm = regexp.MustCompile(`^(\d{4})(?:-(?:Q([1-4])|S([12])|(\d{2})))?$`)

// periodStart turns 2026, 2026-Q3, 2026-S1 or 2026-10 into the first day of the period.
func periodStart(p string) (string, error) {
	m := periodForm.FindStringSubmatch(p)
	if m == nil {
		return "", fmt.Errorf("period %q", p)
	}
	month := 1
	switch {
	case m[2] != "":
		month = 3*int(m[2][0]-'1') + 1
	case m[3] != "":
		month = 6*int(m[3][0]-'1') + 1
	case m[4] != "":
		month, _ = strconv.Atoi(m[4])
	}
	if month < 1 || month > 12 {
		return "", fmt.Errorf("period %q", p)
	}
	return fmt.Sprintf("%s-%02d-01", m[1], month), nil
}

func addObs(rows map[string][]Obs, row, period, value string) error {
	if value == "" || value == "NaN" {
		return nil
	}
	v, err := strconv.ParseFloat(value, 64)
	if err != nil || math.IsInf(v, 0) || math.IsNaN(v) {
		return fmt.Errorf("value %q", value)
	}
	d, err := periodStart(period)
	if err != nil {
		return err
	}
	rows[row] = append(rows[row], Obs{Date: d, Value: v})
	return nil
}

// inOrder sorts every row by date and refuses two different values for one day: the question then matched two series.
func inOrder(rows map[string][]Obs) (map[string][]Obs, error) {
	if len(rows) == 0 {
		return nil, errors.New("no figures")
	}
	for k, o := range rows {
		sort.SliceStable(o, func(i, j int) bool { return o[i].Date < o[j].Date })
		for i := 1; i < len(o); i++ {
			if o[i].Date == o[i-1].Date {
				return nil, fmt.Errorf("%s: two figures for %s", k, o[i].Date)
			}
		}
	}
	return rows, nil
}

func columns(head []string, want ...string) ([]int, error) {
	out := make([]int, len(want))
	for i, w := range want {
		out[i] = -1
		for j, h := range head {
			if strings.TrimPrefix(h, "\ufeff") == w {
				out[i] = j
			}
		}
		if out[i] < 0 {
			return nil, fmt.Errorf("layout changed: no %s", w)
		}
	}
	return out, nil
}

// OECD reads the OECD Data Explorer's service. provider_key is "FLOW/KEY|AREA" with @ in KEY where the economies go.
type OECD struct {
	BaseURL string
	g       *getter
	t       tables
}

const oecdAreas = "USA+EA20+EA+GBR+JPN+CHN"

// NewOECD asks at most once in 5 seconds; OECD blocks an address that sends more than 60 questions an hour.
func NewOECD() *OECD {
	return newOECD("https://sdmx.oecd.org/public/rest/data", newWindowLimiter(1, 5*time.Second), 20*time.Second)
}

func newOECD(base string, lim *windowLimiter, backoff time.Duration) *OECD {
	return &OECD{BaseURL: base, g: &getter{name: "series_oecd", client: &http.Client{Timeout: 90 * time.Second}, lim: lim, retries: 1, backoff: backoff,
		headers: map[string]string{"Accept": "application/vnd.sdmx.data+csv; version=1.0.0"}}}
}

func (p *OECD) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	q, area, ok := strings.Cut(def.ProviderKey, "|")
	if !ok || strings.Count(q, "@") != 2 { // one in the flow's name
		return nil, fmt.Errorf("oecd %q: want FLOW/KEY|AREA", def.ProviderKey)
	}
	at := strings.LastIndex(q, "@")
	o, err := p.t.get(q, area, func() (map[string][]Obs, error) {
		body, err := p.g.get(ctx, p.BaseURL+"/"+q[:at]+oecdAreas+q[at+1:]+"?startPeriod=1960&dimensionAtObservation=AllDimensions")
		if err != nil {
			return nil, err
		}
		return parseOECD(body)
	})
	if err != nil {
		return nil, fmt.Errorf("oecd %s: %w", def.ProviderKey, err)
	}
	return o, nil
}

func parseOECD(body []byte) (map[string][]Obs, error) {
	r := csv.NewReader(bytes.NewReader(body))
	head, err := r.Read()
	if err != nil {
		return nil, errors.New("layout changed")
	}
	c, err := columns(head, "REF_AREA", "TIME_PERIOD", "OBS_VALUE")
	if err != nil {
		return nil, err
	}
	rows := map[string][]Obs{}
	for {
		x, err := r.Read()
		if err == io.EOF {
			return inOrder(rows)
		}
		if err != nil {
			return nil, errors.New("layout changed")
		}
		if err := addObs(rows, x[c[0]], x[c[1]], x[c[2]]); err != nil {
			return nil, err
		}
	}
}

// BIS reads the Bank for International Settlements' bulk files (its query service is often down). provider_key is
// "FILE/SERIES", for example "WS_CBPOL/M:US".
type BIS struct {
	BaseURL string
	g       *getter
	t       tables
}

func NewBIS() *BIS {
	return newBIS("https://data.bis.org/static/bulk", newWindowLimiter(1, 3*time.Second), 20*time.Second)
}

func newBIS(base string, lim *windowLimiter, backoff time.Duration) *BIS {
	return &BIS{BaseURL: base, g: &getter{name: "series_bis", client: &http.Client{Timeout: 100 * time.Second}, lim: lim, retries: 1, backoff: backoff}}
}

func (p *BIS) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	file, code, ok := strings.Cut(def.ProviderKey, "/")
	if !ok || strings.HasPrefix(code, "D:") {
		return nil, fmt.Errorf("bis %q: want FILE/SERIES, not daily", def.ProviderKey)
	}
	o, err := p.t.get(file, code, func() (map[string][]Obs, error) {
		body, err := p.g.get(ctx, p.BaseURL+"/"+file+"_csv_col.zip")
		if err != nil {
			return nil, err
		}
		return parseBIS(body)
	})
	if err != nil {
		return nil, fmt.Errorf("bis %s: %w", def.ProviderKey, err)
	}
	return o, nil
}

// parseBIS reads the wide file: one line a series, one column a period. Daily lines are left out.
func parseBIS(file []byte) (map[string][]Obs, error) {
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil || len(z.File) != 1 {
		return nil, errors.New("not the expected zip file")
	}
	f, err := z.File[0].Open()
	if err != nil {
		return nil, errors.New("not the expected zip file")
	}
	defer f.Close()
	r := csv.NewReader(io.LimitReader(f, 200<<20))
	r.ReuseRecord = true
	first, err := r.Read()
	if err != nil {
		return nil, errors.New("layout changed")
	}
	head := append([]string(nil), first...)
	c, err := columns(head, "FREQ", "Series")
	if err != nil {
		return nil, err
	}
	rows := map[string][]Obs{}
	for {
		x, err := r.Read()
		if err == io.EOF {
			return inOrder(rows)
		}
		if err != nil {
			return nil, errors.New("layout changed")
		}
		if x[c[0]] == "D" {
			continue
		}
		code := strings.Clone(x[c[1]])
		for i, v := range x {
			if v != "" && periodForm.MatchString(head[i]) {
				if err := addObs(rows, code, head[i], v); err != nil {
					return nil, fmt.Errorf("%s: %w", code, err)
				}
			}
		}
	}
}

// WorldBank reads the World Bank's yearly indicators. provider_key is "INDICATOR/ISO3".
type WorldBank struct {
	BaseURL string
	g       *getter
	t       tables
}

func NewWorldBank() *WorldBank {
	return newWorldBank("https://api.worldbank.org/v2", newWindowLimiter(1, 2*time.Second), 20*time.Second)
}

func newWorldBank(base string, lim *windowLimiter, backoff time.Duration) *WorldBank {
	return &WorldBank{BaseURL: base, g: &getter{name: "series_worldbank", client: &http.Client{Timeout: 100 * time.Second}, lim: lim, retries: 1, backoff: backoff}}
}

func (p *WorldBank) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	ind, area, ok := strings.Cut(def.ProviderKey, "/")
	if !ok || len(area) != 3 {
		return nil, fmt.Errorf("world bank %q: want INDICATOR/ISO3", def.ProviderKey)
	}
	o, err := p.t.get(ind, area, func() (map[string][]Obs, error) {
		body, err := p.g.get(ctx, p.BaseURL+"/country/USA;EMU;GBR;JPN;CHN;WLD/indicator/"+ind+"?format=json&per_page=2000&date=1960:2100")
		if err != nil {
			return nil, err
		}
		return parseWorldBank(body)
	})
	if err != nil {
		return nil, fmt.Errorf("world bank %s: %w", def.ProviderKey, err)
	}
	if strings.HasPrefix(ind, "SL.") {
		// its labour figures are the ILO's modelled ones without the marks: the newest years may be projections
		for i, x := range o {
			if x.Date >= iloRealFrom {
				return o[:i], nil
			}
		}
	}
	return o, nil
}

func parseWorldBank(body []byte) (map[string][]Obs, error) {
	var env []json.RawMessage
	var page struct {
		Pages int `json:"pages"`
	}
	var data []struct {
		Area  string   `json:"countryiso3code"`
		Date  string   `json:"date"`
		Value *float64 `json:"value"`
	}
	if json.Unmarshal(body, &env) != nil || len(env) != 2 || json.Unmarshal(env[0], &page) != nil || page.Pages != 1 || json.Unmarshal(env[1], &data) != nil {
		return nil, errors.New("layout changed")
	}
	rows := map[string][]Obs{}
	for _, x := range data {
		if x.Value == nil || x.Area == "" { // some groups of countries have no code
			continue
		}
		d, err := periodStart(x.Date)
		if err != nil {
			return nil, err
		}
		rows[x.Area] = append(rows[x.Area], Obs{Date: d, Value: *x.Value})
	}
	return inOrder(rows)
}

// Eurostat reads one series of Eurostat's service. provider_key is "DATASET?dimension=code&…", every dimension but time fixed.
type Eurostat struct {
	BaseURL string
	g       *getter
}

func NewEurostat() *Eurostat {
	return newEurostat("https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data", newWindowLimiter(1, 2*time.Second), 20*time.Second)
}

func newEurostat(base string, lim *windowLimiter, backoff time.Duration) *Eurostat {
	return &Eurostat{BaseURL: base, g: &getter{name: "series_eurostat", client: &http.Client{Timeout: 90 * time.Second}, lim: lim, retries: 1, backoff: backoff}}
}

func (p *Eurostat) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	if !strings.Contains(def.ProviderKey, "?") {
		return nil, fmt.Errorf("eurostat %q: want DATASET?dimension=code", def.ProviderKey)
	}
	body, err := p.g.get(ctx, p.BaseURL+"/"+def.ProviderKey+"&format=JSON")
	if err == nil {
		var o []Obs
		if o, err = parseEurostat(body); err == nil {
			return o, nil
		}
	}
	return nil, fmt.Errorf("eurostat %s: %w", def.ProviderKey, err)
}

func parseEurostat(body []byte) ([]Obs, error) {
	var d struct {
		ID    []string           `json:"id"`
		Size  []int              `json:"size"`
		Value map[string]float64 `json:"value"`
		Dim   map[string]struct {
			Category struct {
				Index map[string]int `json:"index"`
			} `json:"category"`
		} `json:"dimension"`
	}
	if json.Unmarshal(body, &d) != nil || len(d.ID) == 0 || len(d.ID) != len(d.Size) || d.ID[len(d.ID)-1] != "time" {
		return nil, errors.New("layout changed")
	}
	for i, n := range d.Size[:len(d.Size)-1] {
		if n != 1 {
			return nil, fmt.Errorf("%d values of %s", n, d.ID[i])
		}
	}
	rows := map[string][]Obs{}
	for period, i := range d.Dim["time"].Category.Index {
		if v, ok := d.Value[strconv.Itoa(i)]; ok {
			s, err := periodStart(period)
			if err != nil {
				return nil, err
			}
			rows[""] = append(rows[""], Obs{Date: s, Value: v})
		}
	}
	rows, err := inOrder(rows)
	return rows[""], err
}

// Providers of W6-02: two official services with a plain download each.
const (
	ProviderBOJ = "boj"
	ProviderONS = "ons"
)

// BOJ reads the Bank of Japan's time-series service. provider_key is "DB/CODE".
type BOJ struct {
	BaseURL string
	g       *getter
}

func NewBOJ() *BOJ {
	return newBOJ("https://www.stat-search.boj.or.jp/api/v1", newWindowLimiter(1, 5*time.Second), 20*time.Second)
}

func newBOJ(base string, lim *windowLimiter, backoff time.Duration) *BOJ {
	return &BOJ{BaseURL: base, g: &getter{name: "series_boj", client: &http.Client{Timeout: 60 * time.Second}, lim: lim, retries: 1, backoff: backoff}}
}

func (p *BOJ) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	db, code, ok := strings.Cut(def.ProviderKey, "/")
	if !ok {
		return nil, fmt.Errorf("boj %q: want DB/CODE", def.ProviderKey)
	}
	q := url.Values{"db": {db}, "code": {code}, "format": {"json"}, "lang": {"en"}}
	body, err := p.g.get(ctx, p.BaseURL+"/getDataCode?"+q.Encode())
	if err == nil {
		var o []Obs
		if o, err = parseBOJ(body, code); err == nil {
			return o, nil
		}
	}
	return nil, fmt.Errorf("boj %s: %w", def.ProviderKey, err)
}

func parseBOJ(body []byte, code string) ([]Obs, error) {
	var d struct {
		Next   *int `json:"NEXTPOSITION"`
		Result []struct {
			Code   string `json:"SERIES_CODE"`
			Freq   string `json:"FREQUENCY"`
			Values struct {
				Dates  []int      `json:"SURVEY_DATES"`
				Values []*float64 `json:"VALUES"`
			} `json:"VALUES"`
		} `json:"RESULTSET"`
	}
	if json.Unmarshal(body, &d) != nil || d.Next != nil || len(d.Result) != 1 || d.Result[0].Code != code || d.Result[0].Freq != "MONTHLY" ||
		len(d.Result[0].Values.Dates) != len(d.Result[0].Values.Values) {
		return nil, errors.New("layout changed")
	}
	rows := map[string][]Obs{}
	for i, v := range d.Result[0].Values.Values {
		if v == nil {
			continue
		}
		ym := d.Result[0].Values.Dates[i]
		if err := addObs(rows, "", fmt.Sprintf("%04d-%02d", ym/100, ym%100), strconv.FormatFloat(*v, 'f', -1, 64)); err != nil {
			return nil, err
		}
	}
	rows, err := inOrder(rows)
	return rows[""], err
}

// ONS reads one monthly series of the UK's Office for National Statistics. provider_key is the page's path under
// /economy, for example "inflationandpriceindices/timeseries/gb7s/ppi".
type ONS struct {
	BaseURL string
	g       *getter
}

// NewONS asks once in 15 seconds: ONS shuts out an address that sends a handful of questions at once.
func NewONS() *ONS {
	return newONS("https://www.ons.gov.uk", newWindowLimiter(1, 15*time.Second), 60*time.Second)
}

func newONS(base string, lim *windowLimiter, backoff time.Duration) *ONS {
	return &ONS{BaseURL: base, g: &getter{name: "series_ons", client: &http.Client{Timeout: 60 * time.Second}, lim: lim, retries: 1, backoff: backoff}}
}

func (p *ONS) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	body, err := p.g.get(ctx, p.BaseURL+"/generator?format=csv&uri=/economy/"+def.ProviderKey)
	if err == nil {
		var o []Obs
		if o, err = parseONS(body); err == nil {
			return o, nil
		}
	}
	return nil, fmt.Errorf("ons %s: %w", def.ProviderKey, err)
}

// parseONS takes the monthly lines, "2026 NOV","3.6"; the file has the years and quarters of the same series above them.
func parseONS(body []byte) ([]Obs, error) {
	r := csv.NewReader(bytes.NewReader(body))
	r.FieldsPerRecord = -1
	rows := map[string][]Obs{}
	for {
		x, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, errors.New("layout changed")
		}
		if len(x) != 2 || len(x[0]) != 8 {
			continue
		}
		t, err := time.Parse("2006 Jan", x[0]) // month names in any case
		if err != nil {
			continue
		}
		if err := addObs(rows, "", t.Format("2006-01"), x[1]); err != nil {
			return nil, err
		}
	}
	rows, err := inOrder(rows)
	return rows[""], err
}
