package mstrwatch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ContactEnv names the variable holding the declared SEC contact ("Name
// email@domain"). Its value is sent as the User-Agent to sec.gov only and is
// never logged, stored or put in an error message.
const ContactEnv = "FT_SEC_CONTACT"

const (
	filingsSince    = "2025-05-01"
	submissionsPath = "/submissions/CIK0001050446.json"
	secRequestGap   = time.Second // 1 request per second; SEC's ceiling is 10
	secBlockWait    = 30 * time.Second
	maxBlockPages   = 2
)

// ErrBlocked means SEC returned block pages and the run stopped.
var ErrBlocked = errors.New("SEC returned two block pages; stopped")

// ErrNoContact means the contact variable is unset or not "Name email".
var ErrNoContact = errors.New(ContactEnv + " is not set, or is not in the form 'Name email@domain'")

func validContact(c string) bool {
	if strings.ContainsAny(c, "\r\n\t") {
		return false
	}
	f := strings.Fields(c)
	if len(f) < 2 {
		return false
	}
	for _, w := range f {
		if at := strings.Index(w, "@"); at > 0 && strings.Contains(w[at+1:], ".") {
			return true
		}
	}
	return false
}

type secFetcher struct {
	http             *http.Client
	contact          string
	dataURL, wwwURL  string
	gap, blockWait   time.Duration
	last             time.Time
	blocks, requests int
}

func newSECFetcher(contact string) (*secFetcher, error) {
	contact = strings.TrimSpace(contact)
	if !validContact(contact) {
		return nil, ErrNoContact
	}
	return &secFetcher{
		http: &http.Client{
			Timeout: 60 * time.Second,
			// The contact must not follow a redirect off sec.gov.
			CheckRedirect: func(req *http.Request, via []*http.Request) error {
				h := req.URL.Hostname()
				if len(via) > 3 || (h != "sec.gov" && !strings.HasSuffix(h, ".sec.gov")) {
					return errors.New("redirect refused")
				}
				return nil
			},
		},
		contact: contact,
		dataURL: "https://data.sec.gov",
		wwwURL:  "https://www.sec.gov",
		gap:     secRequestGap, blockWait: secBlockWait,
	}, nil
}

func sleepCtx(ctx context.Context, d time.Duration) error {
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

func isBlockPage(status int, body []byte) bool {
	if status == http.StatusForbidden || status == http.StatusTooManyRequests {
		return true
	}
	head := body
	if len(head) > 4096 {
		head = head[:4096]
	}
	s := string(head)
	return strings.Contains(s, "Undeclared Automated Tool") || strings.Contains(s, "Request Rate Threshold Exceeded")
}

func (f *secFetcher) get(ctx context.Context, url string) ([]byte, error) {
	for {
		if f.blocks >= maxBlockPages {
			return nil, ErrBlocked
		}
		if !f.last.IsZero() {
			if err := sleepCtx(ctx, f.gap-time.Since(f.last)); err != nil {
				return nil, err
			}
		}
		f.last = time.Now()
		f.requests++
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("User-Agent", f.contact)
		resp, err := f.http.Do(req)
		if err != nil {
			return nil, fmt.Errorf("SEC request failed: %w", err)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
		resp.Body.Close()
		if isBlockPage(resp.StatusCode, body) {
			f.blocks++
			if f.blocks >= maxBlockPages {
				return nil, ErrBlocked
			}
			if err := sleepCtx(ctx, f.blockWait); err != nil {
				return nil, err
			}
			continue
		}
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("SEC request: HTTP %d", resp.StatusCode)
		}
		if err != nil {
			return nil, fmt.Errorf("SEC response: %w", err)
		}
		return body, nil
	}
}

// fetch updates submissions.json and downloads any 8-K not already cached.
func (f *secFetcher) fetch(ctx context.Context, dir string) (added int, err error) {
	filings := filepath.Join(dir, "filings")
	if err := os.MkdirAll(filings, 0o750); err != nil {
		return 0, err
	}
	b, err := f.get(ctx, f.dataURL+submissionsPath)
	if err != nil {
		return 0, err
	}
	var s struct {
		Filings struct {
			Recent struct {
				Acc  []string `json:"accessionNumber"`
				Date []string `json:"filingDate"`
				Form []string `json:"form"`
				Doc  []string `json:"primaryDocument"`
			} `json:"recent"`
		} `json:"filings"`
	}
	if err := json.Unmarshal(b, &s); err != nil {
		return 0, fmt.Errorf("SEC filing index: %w", err)
	}
	r := s.Filings.Recent
	if len(r.Acc) == 0 || len(r.Date) != len(r.Acc) || len(r.Form) != len(r.Acc) || len(r.Doc) != len(r.Acc) {
		return 0, errors.New("SEC filing index: unexpected shape")
	}
	if err := writeAtomic(filepath.Join(dir, "submissions.json"), b); err != nil {
		return 0, err
	}
	for i, acc := range r.Acc {
		if r.Form[i] != "8-K" || r.Date[i] < filingsSince {
			continue
		}
		name := r.Date[i] + "_8-K_" + acc + ".htm"
		if !fileRe.MatchString(name) || r.Doc[i] == "" || strings.ContainsAny(r.Doc[i], "/\\?#") {
			continue
		}
		path := filepath.Join(filings, name)
		folder := f.wwwURL + "/Archives/edgar/data/1050446/" + strings.ReplaceAll(acc, "-", "") + "/"
		doc, err := os.ReadFile(path)
		cached := err == nil && len(doc) > 0
		if !cached {
			if doc, err = f.get(ctx, folder+r.Doc[i]); err != nil {
				return added, err
			}
		}
		// In US holiday weeks the 8-K is a cover note and the tables are in
		// Exhibit 99.1, so append it to the cached filing.
		ex, cover := coverExhibit(doc)
		if cover && ex == "" { // some covers do not link the exhibit
			if ex, err = f.listedExhibit(ctx, folder); err != nil {
				return added, err
			}
		}
		if ex != "" {
			body, err := f.get(ctx, folder+ex)
			if err != nil {
				return added, err
			}
			doc = append(append(doc, []byte("\n"+exhibitMarker+"\n")...), body...)
		}
		if cached && ex == "" {
			continue
		}
		if err := writeAtomic(path, doc); err != nil {
			return added, err
		}
		added++
	}
	return added, nil
}

const exhibitMarker = "<!-- ft: exhibit 99.1 appended -->"

var (
	coverRe       = regexp.MustCompile(`press release announcing (?:updates with respect to its at-the-market|certain capital markets and capital management updates)`)
	exhibitNameRe = regexp.MustCompile(`(?i)^[A-Za-z0-9_.-]*ex[_-]?99[_.-]?1[A-Za-z0-9_-]*\.htm$`)
	exhibitRe     = regexp.MustCompile(`(?i)href="([A-Za-z0-9_.-]*ex[_-]?99[_.-]?1[A-Za-z0-9_-]*\.htm)"`)
)

// coverExhibit reports whether doc is a weekly cover note whose figures have
// not been appended yet, and the Exhibit 99.1 file name if the note links it.
func coverExhibit(doc []byte) (name string, cover bool) {
	if bytes.Contains(doc, []byte(exhibitMarker)) {
		return "", false
	}
	text := HTMLToText(doc)
	if strings.Contains(text, "During Period") || !coverRe.MatchString(text) {
		return "", false
	}
	if m := exhibitRe.FindSubmatch(doc); m != nil {
		name = string(m[1])
	}
	return name, true
}

// listedExhibit finds Exhibit 99.1 in the filing's folder listing.
func (f *secFetcher) listedExhibit(ctx context.Context, folder string) (string, error) {
	b, err := f.get(ctx, folder+"index.json")
	if err != nil {
		return "", err
	}
	var idx struct {
		Directory struct {
			Item []struct {
				Name string `json:"name"`
			} `json:"item"`
		} `json:"directory"`
	}
	if err := json.Unmarshal(b, &idx); err != nil {
		return "", fmt.Errorf("SEC folder listing: %w", err)
	}
	for _, it := range idx.Directory.Item {
		if exhibitNameRe.MatchString(it.Name) {
			return it.Name, nil
		}
	}
	return "", nil
}

// writeAtomic writes to a temp file in the same directory and renames it, so a
// reader sees either the old file or the new one.
func writeAtomic(path string, b []byte) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(b)
	if err == nil {
		err = tmp.Chmod(0o640)
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
