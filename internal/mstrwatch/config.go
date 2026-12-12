// Package mstrwatch is the Phase 4A data and status engine for the MSTR
// watch: it parses Strategy's weekly 8-Ks and computes eight funding-health
// metrics against thresholds held in config.json. No DB and no alerts; the
// result is kept in a status file (refresh.go).
package mstrwatch

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"strings"
)

//go:embed config.json
var defaultConfigJSON []byte

//go:embed anchors.json
var defaultAnchorsJSON []byte

type Band struct {
	Status string  `json:"status"`
	Op     string  `json:"op,omitempty"`
	Value  float64 `json:"value,omitempty"`
}

type MetricCfg struct {
	ID                  int    `json:"id"`
	Key                 string `json:"key"`
	Name                string `json:"name"`
	Group               string `json:"group"` // gate | stress
	Unit                string `json:"unit"`
	Bands               []Band `json:"bands"`
	RuleText            string `json:"rule_text"`
	Description         string `json:"description"`
	RateRaiseWindowDays int    `json:"rate_raise_window_days,omitempty"`
}

type InfoCfg struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

type Config struct {
	Version int `json:"version"`
	Rollup  struct {
		GateRed         string `json:"gate_red"`
		TwoOrMoreAmbers string `json:"two_or_more_ambers"`
		ActionOnRed     string `json:"action_on_red"`
	} `json:"rollup"`
	Metrics []MetricCfg `json:"metrics"`
	Info    []InfoCfg   `json:"info"`
}

// LoadConfig parses and validates a config. A metric (or info item) with an
// empty description, an unknown group or a malformed band list is an error.
func LoadConfig(b []byte) (*Config, error) {
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return nil, fmt.Errorf("mstrwatch config: %w", err)
	}
	if len(c.Metrics) != 8 {
		return nil, fmt.Errorf("mstrwatch config: want 8 metrics, have %d", len(c.Metrics))
	}
	seen := map[int]bool{}
	for _, m := range c.Metrics {
		if strings.TrimSpace(m.Description) == "" {
			return nil, fmt.Errorf("mstrwatch config: metric %d (%s) has no description", m.ID, m.Key)
		}
		if m.Group != "gate" && m.Group != "stress" {
			return nil, fmt.Errorf("mstrwatch config: metric %d group %q (want gate or stress)", m.ID, m.Group)
		}
		if seen[m.ID] || m.ID < 1 || m.ID > 8 {
			return nil, fmt.Errorf("mstrwatch config: bad or duplicate metric id %d", m.ID)
		}
		seen[m.ID] = true
		if m.ID != 6 {
			if len(m.Bands) != 3 || m.Bands[2].Op != "" {
				return nil, fmt.Errorf("mstrwatch config: metric %d needs 3 bands, the last without a test", m.ID)
			}
			for _, b := range m.Bands[:2] {
				switch b.Op {
				case ">", ">=", "<", "<=":
				default:
					return nil, fmt.Errorf("mstrwatch config: metric %d bad op %q", m.ID, b.Op)
				}
			}
		}
	}
	for _, i := range c.Info {
		if strings.TrimSpace(i.Description) == "" {
			return nil, fmt.Errorf("mstrwatch config: info item %s has no description", i.Key)
		}
	}
	return &c, nil
}

func DefaultConfig() (*Config, error) { return LoadConfig(defaultConfigJSON) }

// Classify applies a metric's bands to a value.
func (m MetricCfg) Classify(v float64) string {
	for _, b := range m.Bands {
		if b.Op == "" {
			return b.Status
		}
		ok := false
		switch b.Op {
		case ">":
			ok = v > b.Value
		case ">=":
			ok = v >= b.Value
		case "<":
			ok = v < b.Value
		case "<=":
			ok = v <= b.Value
		}
		if ok {
			return b.Status
		}
	}
	return ""
}
