package server

import (
	"net/http"

	"ft/internal/series"
)

// handleWorld serves the world table of the International tab (ITC W6-03): public figures only, so demo mode has it too.
func (s *Server) handleWorld(w http.ResponseWriter, r *http.Request) {
	l, err := series.ListWorld(r.Context(), s.store.DB)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "world table failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"countries": l, "attribution": "Data: World Bank, BIS, ILO"})
}
