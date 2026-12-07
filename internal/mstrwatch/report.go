package mstrwatch

import (
	"fmt"
	"strings"
)

func srcList(ss []Source) string {
	var out []string
	seen := map[string]bool{}
	for _, s := range ss {
		if s.Label == "" || seen[s.Label+s.URL] {
			continue
		}
		seen[s.Label+s.URL] = true
		switch {
		case strings.HasPrefix(s.URL, "http") && !strings.Contains(s.URL, " "):
			out = append(out, fmt.Sprintf("[%s](%s)", s.Label, s.URL))
		case s.URL != "":
			out = append(out, fmt.Sprintf("%s (%s)", s.Label, s.URL))
		default:
			out = append(out, s.Label)
		}
	}
	return strings.Join(out, "; ")
}

// Markdown renders the status table for Fin's review.
func (r Result) Markdown() string {
	var b strings.Builder
	fmt.Fprintf(&b, "# MSTR watch status as of %s (latest 8-K filed %s)\n\n", r.AsOf, r.LatestFiling)
	for _, w := range r.Warnings {
		fmt.Fprintf(&b, "> **WARNING: %s**\n\n", w)
	}
	for _, g := range []struct{ id, title string }{{"gate", "Solvency gate (any red = no buy, whatever the cycle says)"}, {"stress", "Market stress and valuation (red can be the opportunity, only while the gate has no reds)"}} {
		fmt.Fprintf(&b, "## %s\n\n| # | Metric | Value | Status | Rule | Sources |\n|---|---|---|---|---|---|\n", g.title)
		for _, m := range r.Metrics {
			if m.Group != g.id {
				continue
			}
			val := m.Display
			if len(m.NotFound) > 0 {
				val += " [not found: " + strings.Join(m.NotFound, "; ") + "]"
			}
			fmt.Fprintf(&b, "| %d | %s | %s | **%s** | %s | %s |\n", m.ID, m.Name, val, strings.ToUpper(m.Status), m.Rule, srcList(m.Sources))
		}
		b.WriteString("\n")
	}
	fmt.Fprintf(&b, "Roll-up: **%s**\n\n### What each metric means\n\n", r.Rollup)
	for _, m := range r.Metrics {
		fmt.Fprintf(&b, "%d. **%s** (%s). %s\n   Inputs: %s\n", m.ID, m.Name, m.Group, m.Description, orNF(m.Inputs))
	}
	b.WriteString("\n### Information only (no colour)\n\n")
	for _, i := range r.Info {
		fmt.Fprintf(&b, "- **%s**: %s. %s Sources: %s\n", i.Name, i.Display, i.Description, srcList(i.Sources))
	}
	if len(r.Events) > 0 {
		b.WriteString("\n### Reserve and USD Cash events\n\n")
		for _, ev := range r.Events {
			fmt.Fprintf(&b, "- %s: %s. Source: %s\n", ev.Date, ev.Text, srcList([]Source{ev.Source}))
		}
	}
	b.WriteString("\n### Notes\n\n")
	for _, n := range r.Notes {
		fmt.Fprintf(&b, "- %s\n", n)
	}
	return b.String()
}

func orNF(s string) string {
	if s == "" {
		return "not found"
	}
	return s
}
