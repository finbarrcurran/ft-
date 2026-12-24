"""Expected values for internal/series/basket_test.go: 45 made-up coins over 130 days, summed one day at a time.
Run: python3 web_test/expected/basket.py > internal/series/testdata/basket.json"""
import datetime as dt, json, math
d0 = dt.date(2026, 1, 1)
name = lambda c: ["btc", "eth"][c] if c < 2 else f"c{c}"
price = lambda c, t: (10 + c) * math.exp(0.001 * ((c * 7) % 11 - 5) * t + 0.05 * math.sin(c + t / 9))
cap = lambda c, t: price(c, t) * 1e6 * 200 / (c + 1)
start = lambda c: 60 if c == 5 else 0          # c5 joins on day 60
gone = lambda c, t: c == 3 and t >= 100        # c3 (large) stops on day 100
out = {}
for t in (95, 110, 129):
    cs = [c for c in range(45) if t >= start(c) and not gone(c, t)]
    tot = math.fsum(cap(c, t) for c in cs)
    top = sorted((c for c in cs if c), key=lambda c: -cap(c, t))[:50]
    el = [c for c in top if t - 90 >= start(c)]
    r = lambda c: price(c, t) / price(c, t - 90)
    out[(d0 + dt.timedelta(t)).isoformat()] = {"total": tot, "btc": 100 * cap(0, t) / tot, "eth": 100 * cap(1, t) / tot,
        "alt": 100 * sum(r(c) > r(0) for c in el) / len(el), "coins": len(cs)}
print(json.dumps(out, indent=1))
