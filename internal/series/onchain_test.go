package series

import (
	"context"
	"testing"
	"time"
)

func TestMempool(t *testing.T) {
	ctx := context.Background()
	m := NewMempool()
	m.g.lim, m.now = nil, func() time.Time { return dayT("2026-12-24").Add(2 * time.Hour) }
	// changes at 23:30 on 19 December and noon on 22 December
	m.BaseURL = exchange(t, func(path string, _ map[string]string) string {
		if path == "/api/v1/mining/difficulty-adjustments/all" {
			return `[[1797940800,3,7,1.4],[1797723000,2,5,1.25],[1797508800,1,4,1]]`
		}
		return `{"sizes":[{"timestamp":1797900000,"avgSize":1500000},{"timestamp":1798000000,"avgSize":1250000},{"timestamp":1798090000,"avgSize":9}],"weights":[]}`
	})
	got, err := m.Fetch(ctx, Def{ProviderKey: "difficulty"}, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	closeTo(t, "difficulty", got, []Obs{{"2026-12-17", 4}, {"2026-12-18", 4}, {"2026-12-19", 5}, {"2026-12-20", 5}, {"2026-12-21", 5}, {"2026-12-22", 7}, {"2026-12-23", 7}})
	if got, err = m.Fetch(ctx, Def{ProviderKey: "block_size"}, time.Time{}); err != nil {
		t.Fatal(err)
	}
	closeTo(t, "block size", got, []Obs{{"2026-12-22", 1.5}, {"2026-12-23", 1.25}}) // today's part day is left out
	m.now = func() time.Time { return dayT("2027-03-01") }
	if _, err := m.Fetch(ctx, Def{ProviderKey: "difficulty"}, time.Time{}); err == nil {
		t.Error("a feed that stopped was carried forward")
	}
	if _, err := m.Fetch(ctx, Def{ProviderKey: "x"}, time.Time{}); err == nil {
		t.Error("an unknown key was accepted")
	}
}

func TestBlockchainCom(t *testing.T) {
	ctx := context.Background()
	b := NewBlockchainCom()
	b.g.lim, b.now = nil, func() time.Time { return dayT("2026-12-24").Add(2 * time.Hour) }
	b.BaseURL = exchange(t, func(path string, q map[string]string) string {
		if path != "/charts/estimated-transaction-volume-usd" || q["sampled"] != "false" || q["timespan"] != "all" {
			t.Errorf("asked for %s %v", path, q)
		}
		return `{"status":"ok","values":[{"x":1797897600,"y":5},{"x":1797984000,"y":0},{"x":1798070400,"y":9}]}`
	})
	key := Def{ProviderKey: "estimated-transaction-volume-usd"}
	got, err := b.Fetch(ctx, key, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	closeTo(t, "volume", got, []Obs{{"2026-12-22", 5}}) // a zero is no figure; today is not over
	b.BaseURL = exchange(t, func(string, map[string]string) string { return `{"status":"not-found","values":[]}` })
	if _, err := b.Fetch(ctx, key, time.Time{}); err == nil {
		t.Error("an error answer was accepted")
	}
	if _, err := b.Fetch(ctx, Def{ProviderKey: "../x"}, time.Time{}); err == nil {
		t.Error("an unknown key was accepted")
	}
}
