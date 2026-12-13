package mstrwatch

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var statusLetters = map[byte]string{'g': "green", 'a': "amber", 'r': "red", '-': "not_found"}

// hist builds a weekly history from one letter per week for each metric; metrics
// not named are green throughout.
func hist(n int, set map[int]string) []Series {
	start := time.Date(2026, 10, 4, 0, 0, 0, 0, time.UTC)
	var out []Series
	for id := 1; id <= 8; id++ {
		s := Series{ID: id}
		for i := 0; i < n; i++ {
			st := "green"
			if v, ok := set[id]; ok {
				st = statusLetters[v[i]]
			}
			s.Points = append(s.Points, Point{Date: isoDay(start.AddDate(0, 0, 7*i)), Status: st})
		}
		out = append(out, s)
	}
	return out
}

func alertsText(as []Alert) string {
	var out []string
	for _, a := range as {
		out = append(out, a.key())
	}
	return strings.Join(out, "\n")
}

func TestFundingLabel(t *testing.T) {
	for _, c := range []struct {
		set     map[int]string
		label   string
		checked int
	}{
		{nil, LabelHealthy, 5},
		{map[int]string{2: "r", 3: "r", 8: "r"}, LabelHealthy, 5}, // market metrics do not count
		{map[int]string{4: "a"}, LabelOnWatch, 5},
		{map[int]string{1: "a", 7: "r"}, LabelStressed, 5},
		{map[int]string{1: "-", 4: "-"}, LabelHealthy, 3},
		{map[int]string{1: "-", 4: "-", 5: "-", 6: "-", 7: "-"}, LabelUnknown, 0},
	} {
		f := FundingHistory(hist(1, c.set))[0]
		if f.Label != c.label || f.Checked != c.checked {
			t.Errorf("%v: got %s %d/5, want %s %d/5", c.set, f.Label, f.Checked, c.label, c.checked)
		}
	}
}

func TestFlickerRule(t *testing.T) {
	for name, c := range map[string]struct {
		set  map[int]string
		want string
	}{
		"single week flicker":     {map[int]string{1: "gagg", 2: "ggrg"}, ""},
		"holds two weeks":         {map[int]string{2: "gaag"}, "2026-10-18|2|green|amber"},
		"recovery also needs two": {map[int]string{2: "rrgg"}, "2026-10-25|2|red|green"},
		"gap restarts the count":  {map[int]string{2: "ga-a"}, ""},
		"gate metric moves the label": {map[int]string{1: "gaag"},
			"2026-10-18|1|green|amber\n2026-10-18|0|healthy|on watch"},
		"#5 at once": {map[int]string{5: "gagg"},
			"2026-10-11|5|green|amber\n2026-10-11|0|healthy|on watch\n" +
				"2026-10-18|5|amber|green\n2026-10-18|0|on watch|healthy"},
		"#6 at once": {map[int]string{6: "gggr"},
			"2026-10-25|6|green|red\n2026-10-25|0|healthy|stressed"},
		"missing check is not a recovery": {map[int]string{1: "aa--"}, ""},
	} {
		if got := alertsText(Replay(hist(4, c.set))); got != c.want {
			t.Errorf("%s:\n got %q\nwant %q", name, got, c.want)
		}
	}
}

type fakeSender struct {
	texts []string
	err   error
}

func (f *fakeSender) Send(_ context.Context, text string) error {
	if f.err != nil {
		return f.err
	}
	f.texts = append(f.texts, text)
	return nil
}

func writeStatus(t *testing.T, dir string, h []Series) {
	t.Helper()
	weeks, _ := weekStatuses(h)
	b, _ := json.Marshal(StatusFile{Schema: 1, History: h, Result: Result{AsOf: weeks[len(weeks)-1]}})
	if err := os.WriteFile(filepath.Join(dir, "status.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestSendAlertsOnlyInWindow(t *testing.T) {
	dir, n, ctx := t.TempDir(), &fakeSender{}, context.Background()
	at := func(day, h, m int) time.Time { return time.Date(2026, 11, day, h, m, 0, 0, time.UTC) }
	send := func(when time.Time, want int) {
		t.Helper()
		got, err := SendAlerts(ctx, dir, n, when)
		if err != nil || got != want {
			t.Fatalf("at %s: sent %d (err %v), want %d", when.Format("15:04"), got, err, want)
		}
	}
	// First call takes the history as read: the old #5 change is not sent.
	writeStatus(t, dir, hist(2, map[int]string{5: "ga"}))
	send(at(1, 9, 0), 0)
	send(at(1, 9, 5), 0)

	writeStatus(t, dir, hist(3, map[int]string{5: "gaa", 6: "ggr"}))
	send(at(2, 3, 0), 0) // refresh at 03:00 queues
	send(at(2, 8, 59), 0)
	send(at(2, 10, 0), 0)
	send(at(2, 14, 0), 0)
	send(at(2, 23, 0), 0)
	n.err = errors.New("down")
	if got, err := SendAlerts(ctx, dir, n, at(3, 9, 0)); err == nil || got != 0 {
		t.Fatalf("a failed send must report: %d %v", got, err)
	}
	n.err = nil
	send(at(3, 9, 5), 2) // #6 and the label
	send(at(3, 9, 10), 0)
	send(at(4, 9, 0), 0)
	if len(n.texts) != 1 {
		t.Fatalf("want one message, got %d", len(n.texts))
	}
	for _, s := range []string{"#6 Preferred dividend events: green -> red", "Funding health: on watch -> stressed",
		"Driven by #6.", gateRedAction, "week ending 2026-10-18"} {
		if !strings.Contains(n.texts[0], s) {
			t.Errorf("message lacks %q:\n%s", s, n.texts[0])
		}
	}
}

func TestNoStopAddingOnMarketRed(t *testing.T) {
	cfg, err := DefaultConfig()
	if err != nil {
		t.Fatal(err)
	}
	msg := message(cfg, &StatusFile{}, []Alert{{Week: "2026-10-18", Metric: 2, From: "amber", To: "red"}})
	if strings.Contains(msg, gateRedAction) {
		t.Errorf("a market red must not say %q:\n%s", gateRedAction, msg)
	}
	if cfg.Rollup.ActionOnRed != "" {
		t.Errorf("action_on_red must stay blank")
	}
}
