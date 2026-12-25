package server

// ITC Wave 5, W5-03 — company figures as first filed with the SEC, for the stock detail page. Context only.

import (
	"net/http"
	"strings"
	"time"

	"ft/internal/stockfacts"
)

func (s *Server) handleStockFactsList(w http.ResponseWriter, r *http.Request) {
	l, err := stockfacts.List(r.Context(), s.store.DB)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "stock facts list failed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tickers": l})
}

func (s *Server) handleStockFacts(w http.ResponseWriter, r *http.Request) {
	c, err := stockfacts.Get(r.Context(), s.store.DB, strings.ToUpper(r.PathValue("ticker")), time.Now())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "stock facts failed")
		return
	}
	writeJSON(w, http.StatusOK, c)
}
