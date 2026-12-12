package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ft/internal/cryptoindicators"
)

// Demo mode hides the per-sector holdings count (metrics and weekly digest text); the stablecoin unit comes from the
// definitions file even though its database row was seeded with "%".
func TestDemoHidesSectorHoldingsCount(t *testing.T) {
	s, st := snapServer(t)
	ctx := context.Background()
	mustExec(t, st, `INSERT INTO stock_holdings (id, user_id, name, ticker, invested_usd, avg_open_price, current_price, sector_universe_id, updated_at)
		SELECT 7, 1, 'XOM', 'XOM', 100, 1, 1, MIN(id), 0 FROM sector_universe`)
	mustExec(t, st, `INSERT INTO sector_rotation_digests (week_ending, markdown, created_at) VALUES ('2026-12-04', '- **Energy** — RS 1.10× · 3M +4% · holdings 3', 0)`)
	call := func(h func(http.ResponseWriter, *http.Request), path string) string {
		rec := httptest.NewRecorder()
		h(rec, httptest.NewRequest("GET", path, nil).WithContext(context.WithValue(ctx, ctxUserID, int64(1))))
		return rec.Body.String()
	}

	if b := call(s.handleSectorMetrics, "/api/sector-rotation/metrics"); !strings.Contains(b, `"holdingsCount":1`) {
		t.Fatalf("demo off must count the holding: %s", b)
	}
	if b := call(s.handleSectorDigests, "/api/sector-rotation/digests"); !strings.Contains(b, "holdings 3") {
		t.Fatalf("demo off must serve the digest as written: %s", b)
	}
	if err := st.SetPreference(ctx, "demo_mode", "on"); err != nil {
		t.Fatal(err)
	}
	if b := call(s.handleSectorMetrics, "/api/sector-rotation/metrics"); strings.Contains(b, `"holdingsCount":1`) || !strings.Contains(b, `"demo":true`) {
		t.Fatalf("demo on leaks the holdings count: %s", b)
	}
	if b := call(s.handleSectorDigests, "/api/sector-rotation/digests"); strings.Contains(b, "holdings") || !strings.Contains(b, "3M +4%") {
		t.Fatalf("demo on leaks the digest count: %s", b)
	}

	rows, err := cryptoindicators.New(st.DB).ListIndicators(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range rows {
		if r.ID == "universal_stablecoin_supply" {
			if r.Unit != "USD bn" {
				t.Fatalf("stablecoin unit = %q", r.Unit)
			}
			return
		}
	}
	t.Fatal("no stablecoin indicator")
}
