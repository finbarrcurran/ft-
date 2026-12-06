package series

import (
	"context"
	"sync"
	"time"
)

// windowLimiter allows at most n calls in any sliding window of length win. Wait blocks until a slot is free.
// FRED: 120 per minute. Coin Metrics Community: 6000 per 20 s. Yahoo: 1 per few seconds (it answers 429 to bursts).
type windowLimiter struct {
	mu     sync.Mutex
	n      int
	win    time.Duration
	stamps []time.Time
	now    func() time.Time
	sleep  func(ctx context.Context, d time.Duration) error
}

func newWindowLimiter(n int, win time.Duration) *windowLimiter {
	return &windowLimiter{n: n, win: win, now: time.Now, sleep: sleepCtx}
}

func sleepCtx(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// Wait reserves one call slot, sleeping until the oldest call in the window has aged out when the window is full.
func (l *windowLimiter) Wait(ctx context.Context) error {
	for {
		l.mu.Lock()
		now := l.now()
		cut := now.Add(-l.win)
		i := 0
		for i < len(l.stamps) && !l.stamps[i].After(cut) {
			i++
		}
		l.stamps = l.stamps[i:]
		if len(l.stamps) < l.n {
			l.stamps = append(l.stamps, now)
			l.mu.Unlock()
			return nil
		}
		wait := l.stamps[0].Add(l.win).Sub(now)
		l.mu.Unlock()
		if wait <= 0 {
			wait = time.Millisecond
		}
		if err := l.sleep(ctx, wait); err != nil {
			return err
		}
	}
}
