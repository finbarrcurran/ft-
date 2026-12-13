package mstrwatch

import "sort"

// Funding health (Phase 4C): one label from the solvency gate alone
// (#1, #4, #5, #6, #7). Definitions: Phase 4D addendum 1.

const (
	LabelHealthy  = "healthy"
	LabelOnWatch  = "on watch"
	LabelStressed = "stressed"
	LabelUnknown  = "not known"
)

var gateIDs = []int{1, 4, 5, 6, 7}

const fundingDescription = "One word for how Strategy's funding looks, from five checks only: cash cover (#1), " +
	"bitcoin cover over lenders and preferred holders (#4), bitcoin sold (#5), preferred dividend events (#6) and " +
	"the weekly change in the cash reserve (#7). Healthy = all green. On watch = at least one amber, no red. " +
	"Stressed = at least one red. Share price measures (#2, #3, #8) do not count. If a check has no figure, the " +
	"label rests on the others and says how many were checked."

// Funding is the label for one week.
type Funding struct {
	AsOf        string `json:"as_of"`
	Label       string `json:"label"`
	Checked     int    `json:"checked"` // gate metrics with a reading, out of 5
	Drivers     []int  `json:"drivers,omitempty"`
	Missing     []int  `json:"missing,omitempty"`
	Description string `json:"description,omitempty"`
}

// fundingFrom labels a week from metric statuses keyed by metric id.
func fundingFrom(asOf string, status map[int]string) Funding {
	f := Funding{AsOf: asOf, Label: LabelUnknown}
	var red, amber []int
	for _, id := range gateIDs {
		switch status[id] {
		case "red":
			red = append(red, id)
		case "amber":
			amber = append(amber, id)
		case "green":
		default:
			f.Missing = append(f.Missing, id)
			continue
		}
		f.Checked++
	}
	switch {
	case len(red) > 0:
		f.Label, f.Drivers = LabelStressed, red
	case len(amber) > 0:
		f.Label, f.Drivers = LabelOnWatch, amber
	case f.Checked > 0:
		f.Label = LabelHealthy
	}
	return f
}

// weekStatuses turns the chart history into statuses per week, oldest first.
// A metric with no point that week is absent from the map.
func weekStatuses(history []Series) (weeks []string, byWeek map[string]map[int]string) {
	byWeek = map[string]map[int]string{}
	for _, s := range history {
		for _, p := range s.Points {
			if byWeek[p.Date] == nil {
				byWeek[p.Date] = map[int]string{}
				weeks = append(weeks, p.Date)
			}
			byWeek[p.Date][s.ID] = p.Status
		}
	}
	sort.Strings(weeks)
	return weeks, byWeek
}

// FundingHistory is the label for every week in the chart history.
func FundingHistory(history []Series) []Funding {
	weeks, by := weekStatuses(history)
	out := make([]Funding, 0, len(weeks))
	for _, w := range weeks {
		out = append(out, fundingFrom(w, by[w]))
	}
	return out
}

// currentFunding labels the week in the status table.
func currentFunding(r Result) *Funding {
	st := map[int]string{}
	for _, m := range r.Metrics {
		st[m.ID] = m.Status
	}
	f := fundingFrom(r.AsOf, st)
	f.Description = fundingDescription
	return &f
}
