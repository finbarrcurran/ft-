package signals

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"

	"ft/internal/store"
)

// A second refresh updates the existing rows; committee seats must stay with
// the member who holds them.
func TestIngestLegislators(t *testing.T) {
	for _, u := range []string{rosterURL, committeesURL} {
		p, err := url.Parse(u)
		if err != nil || p.Host != "unitedstates.github.io" {
			t.Fatalf("feed URL %q: want host unitedstates.github.io", u)
		}
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/roster" {
			io.WriteString(w, `[
				{"id":{"bioguide":"A000001"},"name":{"official_full":"Ann One"},"terms":[{"type":"rep","state":"OH","district":3}]},
				{"id":{"bioguide":"B000002"},"name":{"first":"Bob","last":"Two"},"terms":[{"type":"sen","state":"TX"}]}]`)
			return
		}
		io.WriteString(w, `{"HSAS":[{"bioguide":"A000001","title":"Chair"}],"SSBK":[{"bioguide":"B000002"}]}`)
	}))
	defer srv.Close()
	oldR, oldC := rosterURL, committeesURL
	rosterURL, committeesURL = srv.URL+"/roster", srv.URL+"/committees"
	defer func() { rosterURL, committeesURL = oldR, oldC }()

	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "ft.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	s := New(st.DB)

	for run := 1; run <= 2; run++ {
		leg, com, err := s.IngestLegislators(ctx)
		if err != nil || leg != 2 || com != 2 {
			t.Fatalf("run %d: leg=%d com=%d err=%v, want 2/2", run, leg, com, err)
		}
		for bio, want := range map[string]string{"A000001": "hsas", "B000002": "ssbk"} {
			var got string
			if err := st.DB.QueryRowContext(ctx, `
				SELECT group_concat(ca.committee_code) FROM committee_assignments ca
				  JOIN legislators l ON l.id = ca.legislator_id
				 WHERE l.bioguide_id = ?`, bio).Scan(&got); err != nil {
				t.Fatalf("run %d %s: %v", run, bio, err)
			}
			if got != want {
				t.Errorf("run %d %s: committees %q, want %q", run, bio, got, want)
			}
		}
	}
}
