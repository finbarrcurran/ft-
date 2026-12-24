package series

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"time"
)

// Free on-chain sources beside Coin Metrics (ITC Wave 4). Bitcoin only.
const ProviderMempool = "mempool"

// Mempool reads mempool.space (no key). provider_key: "difficulty" (the value in force at the end of each UTC day) or
// "block_size" (mean size of a day's blocks, in MB).
type Mempool struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewMempool() *Mempool {
	return &Mempool{"https://mempool.space", newExchangeGetter("mempool", newWindowLimiter(1, 2*time.Second)), time.Now}
}

func (m *Mempool) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	path := map[string]string{"difficulty": "difficulty-adjustments/all", "block_size": "blocks/sizes-weights/all"}[def.ProviderKey]
	if path == "" {
		return nil, fmt.Errorf("mempool: unknown provider_key %q", def.ProviderKey)
	}
	body, err := m.g.get(ctx, m.BaseURL+"/api/v1/mining/"+path)
	if err != nil {
		return nil, fmt.Errorf("mempool: %w", err)
	}
	var xs []stamped
	if def.ProviderKey == "difficulty" {
		var rows [][]float64 // newest first: [time, height, difficulty, change]
		if err := json.Unmarshal(body, &rows); err != nil {
			return nil, fmt.Errorf("mempool: decode: %v", err)
		}
		for i := len(rows) - 1; i >= 0; i-- {
			if len(rows[i]) < 3 || rows[i][2] <= 0 {
				return nil, fmt.Errorf("mempool: bad difficulty row")
			}
			xs = append(xs, stamped{int64(rows[i][0]) * 1000, rows[i][2]})
		}
		steps, err := endOfDaySteps(xs, m.now())
		if err != nil {
			return nil, fmt.Errorf("mempool: %w", err)
		}
		return result(ProviderMempool, def.ProviderKey, steps, since)
	}
	var resp struct {
		Sizes []struct {
			Time int64   `json:"timestamp"` // mean time of the day's blocks
			Size float64 `json:"avgSize"`
		} `json:"sizes"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("mempool: decode: %v", err)
	}
	for _, r := range resp.Sizes {
		xs = append(xs, stamped{r.Time * 1000, r.Size / 1e6})
	}
	return result(ProviderMempool, def.ProviderKey, closedDays(xs, m.now()), since)
}

// endOfDaySteps repeats the value in force at the end of each finished UTC day, from the first change on. Difficulty moves
// about every two weeks, so a newest change over 45 days old means the feed has stopped.
func endOfDaySteps(xs []stamped, now time.Time) ([]Obs, error) {
	if len(xs) == 0 {
		return nil, nil
	}
	if age := now.UnixMilli() - xs[len(xs)-1].ms; age > 45*dayMS {
		return nil, fmt.Errorf("newest change is %.0f days old", math.Floor(float64(age)/dayMS))
	}
	var out []Obs
	i := 0
	for end := (xs[0].ms/dayMS + 1) * dayMS; end <= now.UnixMilli(); end += dayMS {
		for i+1 < len(xs) && xs[i+1].ms < end {
			if xs[i+1].ms < xs[i].ms {
				return nil, fmt.Errorf("changes out of order")
			}
			i++
		}
		out = append(out, Obs{msDate(end - dayMS), xs[i].v})
	}
	return out, nil
}

// ProviderBlockchain is Blockchain.com's charts API (no key). provider_key is the chart's name.
const ProviderBlockchain = "blockchaincom"

type BlockchainCom struct {
	BaseURL string
	g       *getter
	now     func() time.Time
}

func NewBlockchainCom() *BlockchainCom {
	return &BlockchainCom{"https://api.blockchain.info", newExchangeGetter("blockchaincom", newWindowLimiter(1, 10*time.Second)), time.Now}
}

func (b *BlockchainCom) Fetch(ctx context.Context, def Def, since time.Time) ([]Obs, error) {
	if def.ProviderKey != "estimated-transaction-volume-usd" {
		return nil, fmt.Errorf("blockchaincom: unknown provider_key %q", def.ProviderKey)
	}
	body, err := b.g.get(ctx, b.BaseURL+"/charts/"+def.ProviderKey+"?timespan=all&format=json&sampled=false")
	if err != nil {
		return nil, fmt.Errorf("blockchaincom: %w", err)
	}
	var resp struct {
		Status string `json:"status"`
		Values []struct {
			X int64   `json:"x"`
			Y float64 `json:"y"`
		} `json:"values"`
	}
	if err := json.Unmarshal(body, &resp); err != nil {
		return nil, fmt.Errorf("blockchaincom: decode: %v", err)
	}
	if resp.Status != "ok" {
		return nil, fmt.Errorf("blockchaincom: status %q", truncate(resp.Status, 40))
	}
	var xs []stamped
	for _, v := range resp.Values {
		if v.Y > 0 { // zero is a day without a figure
			xs = append(xs, stamped{v.X * 1000, v.Y})
		}
	}
	return result(ProviderBlockchain, def.ProviderKey, closedDays(xs, b.now()), since)
}
