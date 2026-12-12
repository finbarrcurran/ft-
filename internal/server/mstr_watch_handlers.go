package server

import (
	"log/slog"
	"net/http"
	"path/filepath"
	"time"

	"ft/internal/mstrwatch"
)

// handleMstrWatch serves the MSTR watch status file. Read-only: it never
// fetches or computes anything.
func (s *Server) handleMstrWatch(w http.ResponseWriter, r *http.Request) {
	v, err := mstrwatch.ReadView(filepath.Join(filepath.Dir(s.cfg.DBPath), "mstr_watch"), time.Now())
	if err != nil {
		slog.Info("mstr watch: status unreadable", "err", err)
		writeError(w, http.StatusInternalServerError, "MSTR watch status unreadable")
		return
	}
	writeJSON(w, http.StatusOK, v)
}
