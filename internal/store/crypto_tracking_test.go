package store

import (
	"context"
	"path/filepath"
	"testing"
)

func TestCryptoTrackingUpsertIdempotentAndViews(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "ft.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO users (id, email, password_hash, created_at) VALUES (1, 'a@example.test', 'x', 0)`); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	old := CryptoTracking{UserID: 1, SetKey: "visser46", Symbol: "btc", Source: "Fin register 2026-11-01", AsOf: "2026-11-01",
		Support1: fptr(76200), Resistance1: fptr(82000), Verdict: "Wait", EntryTrigger: "Held 76,000-77,000", StopText: "Daily close below 75,000", StopPrice: fptr(75000)}
	newer := CryptoTracking{UserID: 1, SetKey: "visser46", Symbol: "BTC", Source: "Fin levels 2026-11-13", AsOf: "2026-11-13",
		Support1: fptr(67560), Support2: fptr(62340), Resistance1: fptr(74500), StopText: "Daily close below 62000", StopPrice: fptr(62000)}
	for i, want := range []string{"new", "unchanged"} {
		got, err := st.UpsertCryptoTracking(ctx, old)
		if err != nil || got != want {
			t.Fatalf("upsert #%d = %q, %v; want %q", i, got, err, want)
		}
	}
	if got, _ := st.UpsertCryptoTracking(ctx, newer); got != "new" {
		t.Fatalf("newer read = %q", got)
	}
	// a changed value is an update; a dry-run preview says so and writes nothing
	old.Support1 = fptr(76000)
	if got, _ := st.PreviewCryptoTracking(ctx, old); got != "updated" {
		t.Fatalf("preview = %q", got)
	}
	if got, _ := st.PreviewCryptoTracking(ctx, old); got != "updated" {
		t.Fatalf("preview not repeatable: %q", got)
	}
	if got, _ := st.UpsertCryptoTracking(ctx, old); got != "updated" {
		t.Fatalf("upsert changed = %q", got)
	}
	reads, err := st.ListCryptoTracking(ctx, 1)
	if err != nil || len(reads) != 2 {
		t.Fatalf("reads = %d, %v", len(reads), err)
	}
	v := BuildTrackingViews(reads)["BTC"]
	if v == nil || v.Reads != 2 {
		t.Fatalf("view = %+v", v)
	}
	// levels and stop from the NEWER read, verdict and trigger from the older one, each with its own source/date
	if v.Levels.AsOf != "2026-11-13" || v.Levels.Support[0] != 67560 || len(v.Levels.Support) != 2 {
		t.Errorf("levels = %+v", v.Levels)
	}
	if v.Stop.AsOf != "2026-11-13" || *v.Stop.Price != 62000 {
		t.Errorf("stop = %+v", v.Stop)
	}
	if v.Verdict == nil || v.Verdict.Verdict != "Wait" || v.Verdict.AsOf != "2026-11-01" || v.Verdict.Source != "Fin register 2026-11-01" {
		t.Errorf("verdict = %+v", v.Verdict)
	}
	// the newer read has an add-trigger of its own: the trigger comes from it, the verdict still from the older read
	newer.EntryTrigger = "Add: daily close above 75000"
	if _, err := st.UpsertCryptoTracking(ctx, newer); err != nil {
		t.Fatal(err)
	}
	reads, _ = st.ListCryptoTracking(ctx, 1)
	v = BuildTrackingViews(reads)["BTC"]
	if v.Trigger == nil || v.Trigger.AsOf != "2026-11-13" || v.Verdict == nil || v.Verdict.AsOf != "2026-11-01" {
		t.Errorf("trigger %+v verdict %+v", v.Trigger, v.Verdict)
	}
}
