package series

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Acceptance 4 (code side): nothing in the composite / scoring code reads or writes the shadow tables, and nothing in this
// package writes the composite's tables. A source scan, comment lines skipped.
func codeLines(t *testing.T, dir string, skip func(name string) bool) map[string][]string {
	out := map[string][]string{}
	err := filepath.Walk(dir, func(p string, fi os.FileInfo, err error) error {
		if err != nil || fi.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") || skip(filepath.Base(p)) {
			return err
		}
		b, _ := os.ReadFile(p)
		for _, l := range strings.Split(string(b), "\n") {
			if tl := strings.TrimSpace(l); tl != "" && !strings.HasPrefix(tl, "//") {
				out[p] = append(out[p], l)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCompositeCodeNeverReadsShadowTables(t *testing.T) {
	forbidden := []string{"series_obs", "series_def", "series_state", "shadow_snapshots", "internal/series"}
	for _, dir := range []string{"../cryptoindicators"} {
		for p, ls := range codeLines(t, dir, func(n string) bool { return n == "series_seed.go" }) {
			for _, l := range ls {
				for _, f := range forbidden {
					if strings.Contains(l, f) {
						t.Errorf("%s reads/writes %q: %s", p, f, strings.TrimSpace(l))
					}
				}
			}
		}
	}
}

func TestSeriesPackageNeverWritesCompositeTables(t *testing.T) {
	for p, ls := range codeLines(t, ".", func(string) bool { return false }) {
		for _, l := range ls {
			for _, f := range []string{"crypto_indicators", "crypto_indicator_snapshots", "crypto_composite_snapshots", "crypto_indicator_weights"} {
				if strings.Contains(l, f) {
					t.Errorf("%s mentions %q in code: %s", p, f, strings.TrimSpace(l))
				}
			}
		}
	}
}
