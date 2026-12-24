package series

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func serve(t *testing.T, want, body string) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != want {
			t.Errorf("asked for %s, want %s", r.URL.RequestURI(), want)
		}
		w.Write([]byte(body))
	}))
	t.Cleanup(s.Close)
	return s
}

// 2018-02-04 is missing from the feed: it must stay missing.
const fngBody = `{"data":[{"value":"24","timestamp":"1517875200"},{"value":"11","timestamp":"1517788800"},{"value":"40","timestamp":"1517616000"}]}`

func TestAlternativeMe(t *testing.T) {
	s := serve(t, "/fng/?limit=0", fngBody)
	a := newAlternativeMe(s.URL, nil)
	got, err := a.Fetch(context.Background(), Def{ProviderKey: "fng"}, time.Time{})
	if want := []Obs{{"2018-02-03", 40}, {"2018-02-05", 11}, {"2018-02-06", 24}}; err != nil || !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, %v", got, err)
	}
	got, err = a.Fetch(context.Background(), Def{ProviderKey: "fng"}, time.Date(2018, 2, 6, 0, 0, 0, 0, time.UTC))
	if err != nil || len(got) != 1 {
		t.Fatalf("since: %v, %v", got, err)
	}
	bad := newAlternativeMe(serve(t, "/fng/?limit=0", `{"data":[{"value":"140","timestamp":"1517875200"}]}`).URL, nil)
	if _, err := bad.Fetch(context.Background(), Def{ProviderKey: "fng"}, time.Time{}); err == nil {
		t.Error("a value over 100 was accepted")
	}
}

func TestDefiLlama(t *testing.T) {
	body := `[{"date":"1511913600","totalCirculatingUSD":{"peggedUSD":100}},{"date":"1512000000","totalCirculatingUSD":{}},{"date":"1512086400","totalCirculatingUSD":{"peggedUSD":120,"peggedEUR":5}}]`
	want := []Obs{{"2017-11-29", 100}, {"2017-12-01", 120}}
	for key, path := range map[string]string{"all": "/stablecoincharts/all", "1": "/stablecoincharts/all?stablecoin=1"} {
		got, err := newDefiLlama(serve(t, path, body).URL, nil).Fetch(context.Background(), Def{ProviderKey: key}, time.Time{})
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %v, %v", key, got, err)
		}
	}
	if _, err := newDefiLlama("http://unused", nil).Fetch(context.Background(), Def{ProviderKey: "../x"}, time.Time{}); err == nil {
		t.Error("a bad key was accepted")
	}
}
