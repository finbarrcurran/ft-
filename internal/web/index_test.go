package web

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// Every module that app.js or chart.js imports by absolute path must be in index.html's import map with the same
// ?v= stamp as app.js, or the browser keeps a stale copy of it after a deploy (a bare import is cached without ?v=).
func TestIndexImportMapCoversEveryAbsoluteModuleImport(t *testing.T) {
	idx, err := os.ReadFile("../../web/index.html")
	if err != nil {
		t.Fatal(err)
	}
	html := string(idx)
	imp := regexp.MustCompile(`from\s+'(/[^']+\.js)'`)
	seen := map[string]bool{}
	for _, f := range []string{"../../web/app.js", "../../web/chart.js", "../../web/chartmath.js", "../../web/macro.js", "../../web/subnav.js", "../../web/macro-pages.js", "../../web/mstr-watch.js", "../../web/risk-v2.js", "../../web/risk-v2-math.js"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range imp.FindAllStringSubmatch(string(b), -1) {
			seen[m[1]] = true
		}
	}
	if !seen["/vendor/uplot.esm.js"] || !seen["/chartmath.js"] || !seen["/macro.js"] || !seen["/subnav.js"] || !seen["/mstr-watch.js"] || !seen["/risk-v2.js"] || !seen["/risk-v2-math.js"] {
		t.Fatalf("expected chart.js to import uplot and chartmath, found %v", seen)
	}
	for p := range seen {
		want := `"` + p + `":"` + p + `?v=__VERSION__"`
		if !strings.Contains(html, want) {
			t.Errorf("import map in index.html lacks %s", want)
		}
	}
	for _, css := range []string{"/app.css?v=__VERSION__", "/vendor/uplot.min.css?v=__VERSION__"} {
		if !strings.Contains(html, css) {
			t.Errorf("index.html lacks stylesheet %s", css)
		}
	}
}
