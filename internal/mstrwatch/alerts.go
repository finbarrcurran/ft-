package mstrwatch

// Weekly state-change alerts (Phase 4C).
//
// The alerts are a pure replay of the weekly history in status.json, so there is
// no queue to keep: alerts.json only records what has been sent. A change that is
// not yet sent goes out at the next tick inside the send window.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	// SendFromHour..SendToHour (UTC) is the only window in which a message goes out.
	SendFromHour = 9
	SendToHour   = 10

	// alertMaxAge drops changes this much older than the newest week, so a later
	// correction to old history cannot raise an alert.
	alertMaxAge = 21 * 24 * time.Hour

	// gateRedAction is Fin's decision of 2026-12-13 for a red in the funding
	// gate. Message text only; rollup.action_on_red in config.json stays blank.
	gateRedAction = "Stop adding and review within a week."

	fundingID = 0 // Alert.Metric for the funding health label
)

// eventMetric marks metrics that record events, not levels: they alert on the
// first reading.
var eventMetric = map[int]bool{5: true, 6: true}

// Alert is one confirmed change of state.
type Alert struct {
	Week    string `json:"week"`
	Metric  int    `json:"metric"` // 0 = funding health label
	From    string `json:"from"`
	To      string `json:"to"`
	Display string `json:"display,omitempty"`
}

func (a Alert) key() string { return fmt.Sprintf("%s|%d|%s|%s", a.Week, a.Metric, a.From, a.To) }

type track struct{ confirmed, pending string }

// see takes one weekly reading ("" = no reading) and reports a confirmed change.
func (t *track) see(v string, immediate bool) (from string, changed bool) {
	switch {
	case v == "": // no figure: nothing to confirm, and "two in a row" starts again
		t.pending = ""
	case t.confirmed == "" || v == t.confirmed:
		t.confirmed, t.pending = v, ""
	case immediate || t.pending == v:
		from, t.confirmed, t.pending = t.confirmed, v, ""
		return from, true
	default:
		t.pending = v
	}
	return "", false
}

func reading(status string) string {
	switch status {
	case "green", "amber", "red":
		return status
	}
	return ""
}

// labelReading is the label as an alert input: "healthy" with a check missing is
// no reading, so a gap in the figures is never announced as a recovery.
func labelReading(f Funding) string {
	if f.Label == LabelUnknown || (f.Label == LabelHealthy && len(f.Missing) > 0) {
		return ""
	}
	return f.Label
}

// Replay returns every alert the weekly history produces, oldest first. The
// first reading of anything only sets its starting state.
//
// A metric changes after the new state holds for two weekly readings; #5 and #6
// change at once. The label follows the same rule, except that it changes at once
// when a change in #5 or #6 is what moved it.
func Replay(history []Series) []Alert {
	weeks, by := weekStatuses(history)
	tracks := map[int]*track{}
	var label track
	var prev map[int]string
	var out []Alert
	for _, w := range weeks {
		cur := by[w]
		for _, s := range history {
			if tracks[s.ID] == nil {
				tracks[s.ID] = &track{}
			}
			if from, ok := tracks[s.ID].see(reading(cur[s.ID]), eventMetric[s.ID]); ok {
				out = append(out, Alert{Week: w, Metric: s.ID, From: from, To: cur[s.ID]})
			}
		}
		f := fundingFrom(w, cur)
		without := map[int]string{}
		for id, st := range cur {
			if eventMetric[id] && prev != nil && reading(prev[id]) != "" {
				st = prev[id]
			}
			without[id] = st
		}
		now := labelReading(f)
		if from, ok := label.see(now, fundingFrom(w, without).Label != f.Label); ok {
			out = append(out, Alert{Week: w, Metric: fundingID, From: from, To: now})
		}
		prev = cur
	}
	return out
}

func firstSentence(s string) string {
	if i := strings.Index(s, ". "); i >= 0 {
		return s[:i+1]
	}
	return s
}

// message renders the changes as one plain-text Telegram message.
func message(cfg *Config, st *StatusFile, alerts []Alert) string {
	var b strings.Builder
	b.WriteString("MSTR watch: funding and market changes\n")
	for _, a := range alerts {
		b.WriteString("\n")
		if a.Metric == fundingID {
			fmt.Fprintf(&b, "Funding health: %s -> %s (week ending %s)\n", a.From, a.To, a.Week)
			var why []string
			for _, f := range FundingHistory(st.History) {
				if f.AsOf != a.Week {
					continue
				}
				for _, id := range f.Drivers {
					why = append(why, fmt.Sprintf("#%d", id))
				}
			}
			if len(why) > 0 {
				fmt.Fprintf(&b, "Driven by %s.\n", strings.Join(why, ", "))
			} else {
				b.WriteString("All five funding checks are green.\n")
			}
			if a.To == LabelStressed {
				b.WriteString(gateRedAction + "\n")
			}
			continue
		}
		var m MetricCfg
		for _, c := range cfg.Metrics {
			if c.ID == a.Metric {
				m = c
			}
		}
		fmt.Fprintf(&b, "#%d %s: %s -> %s (week ending %s)\n", m.ID, m.Name, a.From, a.To, a.Week)
		if a.Display != "" {
			fmt.Fprintf(&b, "Now: %s\n", a.Display)
		}
		b.WriteString(firstSentence(m.Description) + "\n")
		if a.To == "red" && m.Group == "gate" {
			b.WriteString(gateRedAction + "\n")
		}
	}
	b.WriteString("\nDetails: FT > Crypto Indicators > MSTR watch. Not investment advice.")
	return b.String()
}

// display is the figure behind an alert: the card's text for the newest week,
// otherwise the number from the history.
func display(st *StatusFile, a Alert) string {
	if a.Week == st.Result.AsOf {
		for _, m := range st.Result.Metrics {
			if m.ID == a.Metric {
				return m.Display
			}
		}
	}
	for _, s := range st.History {
		if s.ID != a.Metric || a.Metric == 6 { // #6's chart value is a code, not a figure
			continue
		}
		for _, p := range s.Points {
			if p.Date == a.Week && p.Value != nil {
				return fmt.Sprintf("%.2f", *p.Value)
			}
		}
	}
	return ""
}

type alertState struct {
	Since string            `json:"since"` // weeks up to and including this are never alerted
	Sent  map[string]string `json:"sent"`  // alert key -> when
}

// Sender delivers one message.
type Sender interface {
	Send(ctx context.Context, text string) error
}

// SendAlerts sends the unsent changes, only between 09:00 and 10:00 UTC. The
// first call records the newest week as the starting point and sends nothing.
// It returns how many changes were sent.
func SendAlerts(ctx context.Context, dir string, n Sender, now time.Time) (int, error) {
	b, err := os.ReadFile(filepath.Join(dir, "status.json"))
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	var st StatusFile
	if err := json.Unmarshal(b, &st); err != nil {
		return 0, fmt.Errorf("status.json: %w", err)
	}
	weeks, _ := weekStatuses(st.History)
	if len(weeks) == 0 {
		return 0, nil
	}
	newest := weeks[len(weeks)-1]

	path := filepath.Join(dir, "alerts.json")
	var state alertState
	sb, err := os.ReadFile(path)
	switch {
	case errors.Is(err, os.ErrNotExist):
		state = alertState{Since: newest, Sent: map[string]string{}}
		return 0, writeState(path, state)
	case err != nil:
		return 0, err
	}
	// An unreadable state file stops the sends: guessing would repeat old alerts.
	if err := json.Unmarshal(sb, &state); err != nil {
		return 0, fmt.Errorf("alerts.json: %w", err)
	}
	if h := now.UTC().Hour(); h < SendFromHour || h >= SendToHour {
		return 0, nil
	}
	end, err := time.Parse("2006-01-02", newest)
	if err != nil {
		return 0, err
	}
	oldest := isoDay(end.Add(-alertMaxAge))
	var due []Alert
	for _, a := range Replay(st.History) {
		if a.Week > state.Since && a.Week >= oldest && state.Sent[a.key()] == "" {
			a.Display = display(&st, a)
			due = append(due, a)
		}
	}
	if len(due) == 0 {
		return 0, nil
	}
	cfg, err := DefaultConfig()
	if err != nil {
		return 0, err
	}
	if err := n.Send(ctx, message(cfg, &st, due)); err != nil {
		return 0, err
	}
	if state.Sent == nil {
		state.Sent = map[string]string{}
	}
	for _, a := range due {
		state.Sent[a.key()] = now.UTC().Format(time.RFC3339)
	}
	return len(due), writeState(path, state)
}

func writeState(path string, s alertState) error {
	b, err := json.MarshalIndent(s, "", " ")
	if err != nil {
		return err
	}
	return writeAtomic(path, b)
}

// ReplayReport is the dry run behind `ft mstr-watch-alerts`: the label for every
// week and every alert the history would have produced. It sends nothing.
func ReplayReport(dir string) (string, error) {
	v, err := ReadView(dir, time.Now())
	if err != nil {
		return "", err
	}
	if !v.Available {
		return "", errors.New("no status.json in " + dir)
	}
	var b strings.Builder
	b.WriteString("Funding health by week\n")
	for _, f := range v.FundingHistory {
		fmt.Fprintf(&b, "  %s  %-9s checked %d/5", f.AsOf, f.Label, f.Checked)
		if len(f.Drivers) > 0 {
			fmt.Fprintf(&b, "  drivers %v", f.Drivers)
		}
		b.WriteString("\n")
	}
	alerts := Replay(v.History)
	fmt.Fprintf(&b, "\nAlerts the history would have produced: %d\n", len(alerts))
	for _, a := range alerts {
		what := "funding health"
		if a.Metric != fundingID {
			what = fmt.Sprintf("#%d", a.Metric)
		}
		fmt.Fprintf(&b, "  %s  %-14s %s -> %s\n", a.Week, what, a.From, a.To)
	}
	return b.String(), nil
}
