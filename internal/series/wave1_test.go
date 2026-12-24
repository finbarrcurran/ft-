package series

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"ft/internal/cryptoindicators"
)

// The stored corridor position and Mayer multiple must equal what the price chart works out in the browser. Both sides
// are checked against one file of values worked out separately (web_test/expected/price_regression.py).
func TestStoredPriceRatiosMatchTheChart(t *testing.T) {
	b, err := os.ReadFile("../../web_test/expected/price_regression.json")
	if err != nil {
		t.Fatal(err)
	}
	var e struct {
		Dates                        []string
		Values                       []float64
		At                           []int
		Ratio140, Ratio200, Position []float64
	}
	if err := json.Unmarshal(b, &e); err != nil {
		t.Fatal(err)
	}
	defs, err := ParseSeed(cryptoindicators.SeriesSeedJSON)
	if err != nil {
		t.Fatal(err)
	}
	spec := map[string]*DeriveSpec{}
	for _, d := range defs {
		spec[d.ID] = d.Derive
	}
	for _, as := range []string{"btc", "eth"} {
		price := make([]Obs, len(e.Dates))
		for i, d := range e.Dates {
			price[i] = Obs{d, e.Values[i]}
		}
		run := func(n int) map[string][]Obs {
			in := map[string][]Obs{"cm_" + as + "_price_usd": price[:n]}
			for _, s := range []string{"price_vs_140d", "mayer", "corridor_position"} {
				id := "d_" + as + "_" + s
				if spec[id] == nil {
					t.Fatalf("%s is not defined", id)
				}
				out, err := Derive(*spec[id], in)
				if err != nil {
					t.Fatal(err)
				}
				in[id] = out
			}
			return in
		}
		full := run(len(price))
		for s, want := range map[string][]float64{"price_vs_140d": e.Ratio140, "mayer": e.Ratio200, "corridor_position": e.Position} {
			got := map[string]float64{}
			for _, o := range full["d_"+as+"_"+s] {
				got[o.Date] = o.Value
			}
			for k, i := range e.At {
				if math.Abs(got[e.Dates[i]]-want[k]) > 1e-9 {
					t.Errorf("%s %s on %s: %v, want %v", as, s, e.Dates[i], got[e.Dates[i]], want[k])
				}
			}
			for _, n := range []int{150, 520, 800} { // prefix: nothing later is used
				part := run(n)["d_"+as+"_"+s]
				for j, o := range part {
					if o != full["d_"+as+"_"+s][j] {
						t.Fatalf("%s %s: %v changed when later data arrived", as, s, o)
					}
				}
			}
		}
	}
}
