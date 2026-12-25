package series

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"
	"time"
)

func TestBreadth(t *testing.T) {
	b, err := os.ReadFile("testdata/breadth.json")
	if err != nil {
		t.Fatal(err)
	}
	var e struct {
		Coins map[string]map[string]float64
		Until map[string]string
		Want  map[string]map[string]*float64
	}
	if err := json.Unmarshal(b, &e); err != nil || len(e.Want) < 5 {
		t.Fatal(err)
	}
	upTo := func(last string) map[string]map[string]coinDay {
		out := map[string]map[string]coinDay{}
		for c, m := range e.Coins {
			out[c] = map[string]coinDay{}
			for d, p := range m {
				if d <= last {
					out[c][d] = coinDay{price: p}
				}
			}
		}
		return out
	}
	full := breadthDays(upTo("9"), e.Until)
	got := map[string]breadthDay{}
	for _, d := range full {
		got[d.date] = d
	}
	for d, want := range e.Want {
		g := got[d]
		for k, v := range map[string]*float64{"coins": g.coins, "above50": g.above50, "above200": g.above200, "ratio": g.ratio, "net": g.net, "abs": g.abs, "below": g.below} {
			w := want[k]
			if (v == nil) != (w == nil) || (v != nil && math.Abs(*v-*w) > 1e-9) {
				t.Errorf("%s %s: %v, want %v", d, k, v, w)
			}
		}
	}
	part := breadthDays(upTo("2025-10-15"), e.Until) // nothing later is used
	if !reflect.DeepEqual(part, full[:len(part)]) {
		t.Error("a later day changed an earlier one")
	}
	if _, err := NewBreadth(nil).Fetch(context.Background(), Def{ProviderKey: "x"}, time.Time{}); err == nil {
		t.Error("an unknown key was accepted")
	}
}
