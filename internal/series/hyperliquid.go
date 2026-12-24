package series

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"
)

// ProviderHyperliquid is Hyperliquid's public info API (no key; ITC Wave 4, W4-07). provider_key is "kind:COIN": fund (as on
// the other exchanges, but paid hourly), oi (open interest in US dollars as published) and vol (US dollars traded in the
// 24 hours before the job ran). oi and vol have no history: they are dated with the day the job ran.
const ProviderHyperliquid = "hyperliquid"

type Hyperliquid struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewHyperliquid() *Hyperliquid {
	return &Hyperliquid{"https://api.hyperliquid.xyz", newExchangeGetter("hyperliquid", newWindowLimiter(1, 2500*time.Millisecond)), time.Now}
}

func (h *Hyperliquid) ask(ctx context.Context, q map[string]any, into any) error {
	b, _ := json.Marshal(q)
	body, err := h.g.post(ctx, h.BaseURL+"/info", b)
	if err != nil {
		return fmt.Errorf("hyperliquid: %w", err)
	}
	if err := json.Unmarshal(body, into); err != nil {
		return fmt.Errorf("hyperliquid: decode: %v", err)
	}
	return nil
}

func (h *Hyperliquid) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	kind, coin, err := kindCoin(ProviderHyperliquid, def.ProviderKey, "fund", "oi", "vol")
	if err != nil {
		return nil, err
	}
	if kind == "fund" {
		var xs []stamped
		for start, page := floorMS(since), 0; page < maxPages; page++ {
			var rows []struct {
				Time int64  `json:"time"`
				Rate string `json:"fundingRate"`
			}
			if err := h.ask(ctx, map[string]any{"type": "fundingHistory", "coin": coin, "startTime": start}, &rows); err != nil {
				return nil, err
			}
			if len(rows) == 0 {
				break
			}
			for _, r := range rows {
				v, err := parseAll(r.Rate)
				if err != nil {
					return nil, fmt.Errorf("hyperliquid: %w", err)
				}
				xs = append(xs, stamped{r.Time, v[0]})
			}
			next := rows[len(rows)-1].Time + 1
			if next <= start || h.now().UnixMilli()-next < 3600000 {
				break
			}
			start = next
		}
		return result(ProviderHyperliquid, def.ProviderKey, fundingDays(xs, h.now()), since)
	}
	var parts []json.RawMessage // [ {universe}, [one entry per coin, same order] ]
	if err := h.ask(ctx, map[string]any{"type": "metaAndAssetCtxs"}, &parts); err != nil {
		return nil, err
	}
	var meta struct {
		Universe []struct {
			Name string `json:"name"`
		} `json:"universe"`
	}
	var now []struct {
		OI     string `json:"openInterest"`
		Mark   string `json:"markPx"`
		Volume string `json:"dayNtlVlm"`
	}
	if len(parts) != 2 || json.Unmarshal(parts[0], &meta) != nil || json.Unmarshal(parts[1], &now) != nil || len(now) != len(meta.Universe) {
		return nil, fmt.Errorf("hyperliquid: unexpected answer")
	}
	for i, u := range meta.Universe {
		if u.Name != coin {
			continue
		}
		v, err := parseAll(now[i].OI, now[i].Mark, now[i].Volume)
		if err != nil {
			return nil, fmt.Errorf("hyperliquid: %w", err)
		}
		out := v[2]
		if kind == "oi" {
			out = v[0] * v[1]
		}
		if out <= 0 {
			return nil, fmt.Errorf("hyperliquid %s: value is %s", def.ProviderKey, strconv.FormatFloat(out, 'g', -1, 64))
		}
		return []Obs{{h.now().UTC().Format("2006-01-02"), out}}, nil
	}
	return nil, fmt.Errorf("hyperliquid: %s is not listed", coin)
}
