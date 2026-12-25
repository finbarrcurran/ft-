package server

// ITC Phase 1B — read-only shadow series API. Cookie auth. No broker or portfolio data, so demo mode needs nothing
// special. Everything here is labelled shadow: it is not in the composite and never enters crypto_indicators,
// crypto_indicator_snapshots or crypto_composite_snapshots.
//
//   GET /api/series                         every enabled series: latest value, 4-week change (absolute), expanding-window
//                                           percentile, freshness; ?group=crypto|macro|tradfi, ?family=M01
//   GET /api/series/{id}/history            observations in columns; ?from=YYYY-MM-DD&to=YYYY-MM-DD

import (
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"ft/internal/series"
)

var seriesDate = regexp.MustCompile(`^\d{4}-\d\d-\d\d$`)

func (s *Server) handleSeriesList(w http.ResponseWriter, r *http.Request) {
	// ?ids=a,b gives just those series; without it, the series of the 00:45 job (the "More charts" series load on demand).
	var ids []string
	if q := r.URL.Query().Get("ids"); q != "" {
		if ids = strings.Split(q, ","); len(ids) > 200 {
			writeError(w, http.StatusBadRequest, "too many ids")
			return
		}
	}
	items, err := series.List(r.Context(), s.store.DB, time.Now(), ids...)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "series list failed")
		return
	}
	group, family := r.URL.Query().Get("group"), strings.ToUpper(r.URL.Query().Get("family"))
	out := items[:0]
	for _, it := range items {
		if group != "" && it.Group != group {
			continue
		}
		if family != "" && !strings.HasPrefix(strings.ToUpper(it.Family), family) {
			continue
		}
		out = append(out, it)
	}
	writeJSON(w, http.StatusOK, map[string]any{"label": series.ShadowLabel, "n": len(out), "series": out})
}

func (s *Server) handleSeriesHistory(w http.ResponseWriter, r *http.Request) {
	from, to := r.URL.Query().Get("from"), r.URL.Query().Get("to")
	for _, d := range []string{from, to} {
		if d != "" && !seriesDate.MatchString(d) {
			writeError(w, http.StatusBadRequest, "from and to must be YYYY-MM-DD")
			return
		}
	}
	h, err := series.HistoryOf(r.Context(), s.store.DB, r.PathValue("id"), from, to)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "no such series")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "series history failed")
		return
	}
	writeJSON(w, http.StatusOK, h)
}
