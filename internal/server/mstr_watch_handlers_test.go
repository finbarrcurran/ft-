package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ft/internal/config"
)

func TestMstrWatchHandlerServesStatusFile(t *testing.T) {
	dir := t.TempDir()
	s := &Server{cfg: &config.Config{DBPath: filepath.Join(dir, "ft.db")}}
	get := func() (int, string) {
		w := httptest.NewRecorder()
		s.handleMstrWatch(w, httptest.NewRequest(http.MethodGet, "/api/mstr-watch", nil))
		return w.Code, w.Body.String()
	}
	if code, body := get(); code != 200 || !strings.Contains(body, `"available":false`) {
		t.Fatalf("no file: %d %s", code, body)
	}
	if err := os.MkdirAll(filepath.Join(dir, "mstr_watch"), 0o750); err != nil {
		t.Fatal(err)
	}
	status := `{"schema":1,"generated_at":"2026-12-07T14:00:00Z","result":{"as_of":"2026-12-06","latest_filing":"2026-12-07"}}`
	if err := os.WriteFile(filepath.Join(dir, "mstr_watch", "status.json"), []byte(status), 0o640); err != nil {
		t.Fatal(err)
	}
	if code, body := get(); code != 200 || !strings.Contains(body, `"available":true`) || !strings.Contains(body, `"as_of":"2026-12-06"`) {
		t.Fatalf("with file: %d %s", code, body)
	}
}
