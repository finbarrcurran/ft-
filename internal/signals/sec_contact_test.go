package signals

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"ft/internal/seccontact"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func reply(code int, body, location string) *http.Response {
	h := http.Header{}
	if location != "" {
		h.Set("Location", location)
	}
	return &http.Response{StatusCode: code, Header: h, Body: io.NopCloser(strings.NewReader(body))}
}

func TestNoContactMeansNoSECRequest(t *testing.T) {
	for _, bad := range []string{"", "someone@example.org", "Just A Name"} {
		t.Setenv(seccontact.Env, bad)
		s := &Service{} // nil DB: each call must return before using it
		if _, err := s.IngestInsiders(context.Background()); !errors.Is(err, seccontact.ErrNotSet) {
			t.Fatalf("insiders with %q: %v", bad, err)
		}
		if _, err := s.IngestInsidersPerTicker(context.Background()); !errors.Is(err, seccontact.ErrNotSet) {
			t.Fatalf("per-ticker with %q: %v", bad, err)
		}
		if _, _, err := s.RefreshAllFunds(context.Background()); !errors.Is(err, seccontact.ErrNotSet) {
			t.Fatalf("13F with %q: %v", bad, err)
		}
	}
}

func TestSECClientSendsContactToSECOnly(t *testing.T) {
	const contact = "Test Person test@example.org"
	t.Setenv(seccontact.Env, contact)
	c, err := newSECClient(time.Second)
	if err != nil {
		t.Fatal(err)
	}
	var hosts []string
	c.HTTP.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		hosts = append(hosts, r.URL.Host)
		if got := r.Header.Get("User-Agent"); got != contact {
			t.Errorf("User-Agent = %q", got)
		}
		if r.URL.Path == "/away" {
			return reply(302, "", "https://example.com/x"), nil
		}
		return reply(403, "blocked: "+contact, ""), nil
	})

	_, err = c.do(context.Background(), "https://www.sec.gov/away")
	if err == nil || len(hosts) != 1 {
		t.Fatalf("redirect off sec.gov must be refused: err=%v hosts=%v", err, hosts)
	}
	_, err = c.do(context.Background(), "https://www.sec.gov/blocked")
	if err == nil || err.Error() != "HTTP 403" {
		t.Fatalf("error must carry the status only, not the page: %v", err)
	}
}
