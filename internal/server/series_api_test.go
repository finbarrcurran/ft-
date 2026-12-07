package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSeriesAPIRequiresLoginAndServesShadowData(t *testing.T) {
	s, st := snapServer(t)
	mustExec(t, st, `INSERT INTO series_def (id,name,family,provider,provider_key,frequency,unit,class,enabled,stale_after_days,updated_at) VALUES ('t1','Test','M01','fred','X','daily','index','A',1,6,0)`)
	for _, d := range []string{"2026-12-01", "2026-12-02"} {
		mustExec(t, st, `INSERT INTO series_obs (series_id,obs_date,value,fetched_at) VALUES ('t1',?,5,0)`, d)
	}
	// no cookie: refused
	for _, path := range []string{"/api/series", "/api/series/t1/history"} {
		rec := httptest.NewRecorder()
		s.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("%s without login = %d", path, rec.Code)
		}
	}
	ctx := context.WithValue(context.Background(), ctxUserID, int64(1))
	rec := httptest.NewRecorder()
	s.handleSeriesList(rec, httptest.NewRequest(http.MethodGet, "/api/series?group=macro", nil).WithContext(ctx))
	if rec.Code != 200 {
		t.Fatalf("list status %d: %s", rec.Code, rec.Body.String())
	}
	var list struct {
		Label  string `json:"label"`
		N      int    `json:"n"`
		Series []struct {
			ID     string `json:"id"`
			Shadow bool   `json:"shadow"`
			Group  string `json:"group"`
		} `json:"series"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	if list.Label != "shadow: not in the composite" || list.N != 1 || list.Series[0].ID != "t1" || !list.Series[0].Shadow || list.Series[0].Group != "macro" {
		t.Fatalf("list = %+v", list)
	}
	// filter that excludes it
	rec = httptest.NewRecorder()
	s.handleSeriesList(rec, httptest.NewRequest(http.MethodGet, "/api/series?group=crypto", nil).WithContext(ctx))
	json.Unmarshal(rec.Body.Bytes(), &list)
	if list.N != 0 {
		t.Fatalf("crypto filter returned %d", list.N)
	}
	// history
	req := httptest.NewRequest(http.MethodGet, "/api/series/t1/history?from=2026-12-02", nil).WithContext(ctx)
	req.SetPathValue("id", "t1")
	rec = httptest.NewRecorder()
	s.handleSeriesHistory(rec, req)
	var h struct {
		N      int      `json:"n"`
		Dates  []string `json:"dates"`
		Shadow bool     `json:"shadow"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &h); err != nil || rec.Code != 200 || h.N != 1 || h.Dates[0] != "2026-12-02" || !h.Shadow {
		t.Fatalf("history %d %s", rec.Code, rec.Body.String())
	}
	req = httptest.NewRequest(http.MethodGet, "/api/series/zzz/history", nil).WithContext(ctx)
	req.SetPathValue("id", "zzz")
	rec = httptest.NewRecorder()
	s.handleSeriesHistory(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("unknown series = %d", rec.Code)
	}
	req = httptest.NewRequest(http.MethodGet, "/api/series/t1/history?from=nonsense", nil).WithContext(ctx)
	req.SetPathValue("id", "t1")
	rec = httptest.NewRecorder()
	s.handleSeriesHistory(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad date = %d", rec.Code)
	}
}
