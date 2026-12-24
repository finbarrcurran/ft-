package series

import (
	"context"
	"fmt"
	"html"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

// Shiller reads Robert Shiller's U.S. stock-market data file (ie_data.xls: monthly S&P Composite price, dividends,
// earnings, CPI, long rate, CAPE, TR CAPE and excess CAPE yield since 1871).
//
// Source and terms (checked 2026-12-07): the file is offered for download on shillerdata.com (the Yale copy has not been
// updated since Oct 2023). Neither site states a licence or use restriction; the workbook's Disclaimer sheet says the
// data "were developed by Robert J. Shiller using various public sources" and gives no accuracy guarantee. FT uses it
// for personal use only and attributes Shiller in every series' metadata.
//
// The download link on shillerdata.com changes whenever the file is replaced, so the page is read each time and the
// link taken from it. The parser validates the sheet layout and fails loudly (an error, nothing written, the series goes
// stale) if the columns are not where this code expects them.
type Shiller struct {
	PageURL string // default https://shillerdata.com/
	g       *getter

	mu      sync.Mutex
	cached  map[string][]Obs // by provider key
	cacheAt time.Time
	ttl     time.Duration
	now     func() time.Time
}

// ShillerKeys maps provider_key to the Data-sheet column (0-based) and a multiplier.
var shillerCols = map[string]struct {
	col   int
	scale float64
}{
	"P":      {1, 1},    // S&P Composite price
	"D":      {2, 1},    // dividend (annualised, per index unit)
	"E":      {3, 1},    // earnings
	"CPI":    {4, 1},    // consumer price index (the file's own, back to 1871)
	"GS10":   {6, 1},    // 10-year Treasury yield, % (as the file gives it)
	"CAPE":   {12, 1},   // cyclically adjusted P/E
	"TRCAPE": {14, 1},   // total-return CAPE
	"ECY":    {16, 100}, // excess CAPE yield; the file stores a fraction, shown as % in the sheet
}

// shillerHeader is the layout the parser requires: column index -> exact header text on the "Date" row.
var shillerHeader = map[int]string{0: "Date", 1: "P", 2: "D", 3: "E", 4: "CPI", 6: "Rate GS10", 12: "CAPE", 14: "TR CAPE", 16: "Yield"}

func NewShiller() *Shiller {
	return newShiller("https://shillerdata.com/", newWindowLimiter(10, time.Minute))
}

func newShiller(page string, lim *windowLimiter) *Shiller {
	return &Shiller{PageURL: page, ttl: 15 * time.Minute, now: time.Now, g: &getter{
		name: "series_shiller", client: &http.Client{Timeout: 120 * time.Second}, lim: lim,
		retries: 1, backoff: 5 * time.Second, headers: map[string]string{"Accept": "*/*"},
	}}
}

var shillerLink = regexp.MustCompile(`href="((?:https?:)?//[^"]*ie_data\.xls[^"]*)"`)

// workbookURL finds the current download link on the page.
func (s *Shiller) workbookURL(ctx context.Context) (string, error) {
	body, err := s.g.get(ctx, s.PageURL)
	if err != nil {
		return "", fmt.Errorf("shiller page: %w", err)
	}
	m := shillerLink.FindSubmatch(body)
	if m == nil {
		return "", fmt.Errorf("shiller: no ie_data.xls link on %s", s.PageURL)
	}
	link := html.UnescapeString(string(m[1]))
	if strings.HasPrefix(link, "//") {
		link = "https:" + link
	}
	u, err := url.Parse(link)
	if err != nil {
		return "", fmt.Errorf("shiller: unusable link")
	}
	if s.PageURL == "https://shillerdata.com/" { // production: https, and the file must come from the site's own CDN
		if u.Scheme != "https" {
			return "", fmt.Errorf("shiller: unusable link")
		}
		h := strings.ToLower(u.Hostname())
		if !(strings.HasSuffix(h, ".wsimg.com") || h == "shillerdata.com" || strings.HasSuffix(h, ".shillerdata.com")) {
			return "", fmt.Errorf("shiller: unexpected download host %q", h)
		}
	}
	return link, nil
}

// Fetch returns every monthly observation for the series (the whole file; it is small and past months are revised).
func (s *Shiller) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	if _, ok := shillerCols[def.ProviderKey]; !ok {
		return nil, fmt.Errorf("shiller: unknown provider_key %q", def.ProviderKey)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cached == nil || s.now().Sub(s.cacheAt) > s.ttl {
		link, err := s.workbookURL(ctx)
		if err != nil {
			return nil, err
		}
		file, err := s.g.get(ctx, link)
		if err != nil {
			return nil, fmt.Errorf("shiller file: %w", err)
		}
		all, err := parseShiller(file)
		if err != nil {
			return nil, err
		}
		s.cached, s.cacheAt = all, s.now()
	}
	return s.cached[def.ProviderKey], nil
}

// parseShiller validates the Data sheet and returns the observations of every known column, by provider key.
func parseShiller(file []byte) (map[string][]Obs, error) {
	sh, err := readXLSSheet(file, "Data")
	if err != nil {
		return nil, fmt.Errorf("shiller: %w", err)
	}
	str := func(r, c int) string {
		if r < len(sh) && c < len(sh[r]) && sh[r][c].IsStr {
			return strings.TrimSpace(sh[r][c].Str)
		}
		return ""
	}
	hdr := -1
	for r := 0; r < len(sh) && r < 30; r++ {
		if str(r, 0) == "Date" {
			hdr = r
			break
		}
	}
	if hdr < 0 {
		return nil, fmt.Errorf("shiller: layout changed: no 'Date' header row in the Data sheet")
	}
	for c, want := range shillerHeader {
		if got := str(hdr, c); got != want {
			return nil, fmt.Errorf("shiller: layout changed: column %d header is %q, expected %q", c, got, want)
		}
	}
	out := map[string][]Obs{}
	prev := ""
	rows := 0
	for r := hdr + 1; r < len(sh); r++ {
		if len(sh[r]) == 0 || !sh[r][0].IsNum {
			continue // notes under the table, blank rows
		}
		x := sh[r][0].Num
		year := int(math.Floor(x + 1e-9))
		month := int(math.Round((x - float64(year)) * 100))
		if year < 1871 || year > 2200 || month < 1 || month > 12 {
			return nil, fmt.Errorf("shiller: layout changed: row %d has date %v", r+1, x)
		}
		date := fmt.Sprintf("%04d-%02d-01", year, month)
		if date <= prev {
			return nil, fmt.Errorf("shiller: layout changed: dates out of order at row %d (%s after %s)", r+1, date, prev)
		}
		prev = date
		rows++
		for key, col := range shillerCols {
			if col.col < len(sh[r]) && sh[r][col.col].IsNum {
				v := sh[r][col.col].Num * col.scale
				if math.IsNaN(v) || math.IsInf(v, 0) {
					continue
				}
				out[key] = append(out[key], Obs{Date: date, Value: v})
			}
		}
	}
	if rows < 100 {
		return nil, fmt.Errorf("shiller: layout changed: only %d data rows", rows)
	}
	// Sanity: the first row of the file is Jan 1871 with an index near 4.4 and the CAPE column is a plausible ratio.
	if p := out["P"]; len(p) == 0 || p[0].Date != "1871-01-01" || p[0].Value < 3 || p[0].Value > 6 {
		return nil, fmt.Errorf("shiller: layout changed: the price column does not start at Jan 1871")
	}
	if c := out["CAPE"]; len(c) < 100 || c[len(c)-1].Value < 3 || c[len(c)-1].Value > 120 {
		return nil, fmt.Errorf("shiller: layout changed: CAPE column implausible")
	}
	return out, nil
}
