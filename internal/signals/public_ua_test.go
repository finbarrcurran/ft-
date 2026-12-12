package signals

import "testing"

func TestPublicUserAgent(t *testing.T) {
	for in, want := range map[string]string{
		"":                   "FT-Dashboard/1.0",
		"  ":                 "FT-Dashboard/1.0",
		"a\r\nX-Injected: 1": "FT-Dashboard/1.0",
		"ops@example.org":    "FT-Dashboard/1.0 ops@example.org",
	} {
		t.Setenv(publicContactEnv, in)
		if got := publicUserAgent(); got != want {
			t.Errorf("publicUserAgent(%q) = %q, want %q", in, got, want)
		}
	}
}
