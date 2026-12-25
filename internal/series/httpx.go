package series

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"ft/internal/health"
)

const userAgent = "Mozilla/5.0 (compatible; FT/1.0; personal use)"

var keyParam = regexp.MustCompile(`(?i)(api_key|apikey|key|token)=[^&\s"']+`)

// redact removes provider keys from an error text: any known secret value, and any api_key=... query parameter.
// Go's http client puts the full request URL (query string included) into its errors, so every transport error goes
// through here before it can reach a log line, series_state.last_error or provider_health.last_error.
func redact(s string, secrets ...string) string {
	for _, sec := range secrets {
		if len(sec) >= 4 {
			s = strings.ReplaceAll(s, sec, "***")
		}
	}
	return keyParam.ReplaceAllString(s, "$1=***")
}

// cleanErr turns a transport error into a short, key-free message.
func cleanErr(err error, secrets ...string) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return errors.New(redact(fmt.Sprintf("%s: %v", ue.Op, ue.Err), secrets...))
	}
	return errors.New(redact(err.Error(), secrets...))
}

// getter fetches URLs for one provider: rate-limited, retried on 429/5xx, every attempt recorded through
// health.Record (which also counts it in provider_daily), errors scrubbed of keys.
type getter struct {
	name    string // provider name for health.Record
	client  *http.Client
	lim     *windowLimiter
	secrets []string
	retries int           // extra attempts after the first on 429 / 5xx
	backoff time.Duration // first back-off; doubles
	headers map[string]string
}

func (g *getter) get(ctx context.Context, u string) ([]byte, error) {
	return g.do(ctx, http.MethodGet, u, nil)
}

// post sends a JSON question, for an API that reads that way. It must be safe to repeat.
func (g *getter) post(ctx context.Context, u string, payload []byte) ([]byte, error) {
	return g.do(ctx, http.MethodPost, u, payload)
}

func (g *getter) do(ctx context.Context, method, u string, payload []byte) ([]byte, error) {
	attempts := g.retries + 1
	back := g.backoff
	var last error
	for a := 0; a < attempts; a++ {
		if g.lim != nil {
			if err := g.lim.Wait(ctx); err != nil {
				return nil, err
			}
		}
		req, err := http.NewRequestWithContext(ctx, method, u, bytes.NewReader(payload))
		if err != nil {
			return nil, cleanErr(err, g.secrets...)
		}
		req.Header.Set("User-Agent", userAgent)
		req.Header.Set("Accept", "application/json")
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range g.headers {
			req.Header.Set(k, v)
		}
		resp, err := g.client.Do(req)
		if err != nil {
			last = cleanErr(err, g.secrets...)
			health.Record(ctx, g.name, last)
			if ctx.Err() != nil {
				return nil, last
			}
		} else {
			body, rerr := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
			resp.Body.Close()
			switch {
			case rerr != nil:
				last = cleanErr(rerr, g.secrets...)
				health.Record(ctx, g.name, last)
			case resp.StatusCode == 200:
				health.Record(ctx, g.name, nil)
				return body, nil
			default:
				last = fmt.Errorf("HTTP %d", resp.StatusCode)
				health.Record(ctx, g.name, last)
				if resp.StatusCode != 429 && resp.StatusCode < 500 {
					return nil, last // 4xx other than 429: retrying will not help
				}
			}
		}
		if a < attempts-1 {
			if err := sleepCtx(ctx, back); err != nil {
				return nil, err
			}
			back *= 2
		}
	}
	return nil, last
}
