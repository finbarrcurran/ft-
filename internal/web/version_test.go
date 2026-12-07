package web

import (
	"testing"
	"testing/fstest"
)

func TestVersionOfCoversEveryScriptAndStylesheet(t *testing.T) {
	base := fstest.MapFS{
		"index.html": {Data: []byte("<html>")},
		"app.js":     {Data: []byte("a")},
		"app.css":    {Data: []byte("c")},
	}
	v0 := versionOf(base)
	if len(v0) != 8 || v0 != versionOf(base) {
		t.Fatalf("version %q is not stable or not 8 characters", v0)
	}
	with := func(extra map[string]string) string {
		m := fstest.MapFS{}
		for k, v := range base {
			m[k] = v
		}
		for k, v := range extra {
			m[k] = &fstest.MapFile{Data: []byte(v)}
		}
		return versionOf(m)
	}
	if with(map[string]string{"chart.js": "x"}) == v0 {
		t.Error("a new module file must change the version")
	}
	if with(map[string]string{"vendor/uplot.min.js": "x"}) == v0 {
		t.Error("a vendored library must change the version")
	}
	if a, b := with(map[string]string{"chart.js": "x"}), with(map[string]string{"chart.js": "y"}); a == b {
		t.Error("editing a module must change the version")
	}
	if a, b := with(map[string]string{"a.js": "x"}), with(map[string]string{"b.js": "x"}); a == b {
		t.Error("renaming a module must change the version")
	}
	if with(map[string]string{"logo.png": "x", "index.html": "<html>changed"}) != v0 {
		t.Error("non-script files must not change the version")
	}
}
