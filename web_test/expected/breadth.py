# Separate calculation for internal/series/breadth_test.go: every count worked out date by date from the price table.
# Run: python3 web_test/expected/breadth.py > internal/series/testdata/breadth.json
import json, random, statistics as st
from datetime import date, timedelta as D
random.seed(8)
d0 = date(2025, 1, 1); N = 420
coins = {}
for c in range(44):
    p = 10.0 + c; row = {}
    for t in range(N):
        p *= 1 + random.gauss(0.0005, 0.03)
        if c < 12 and t < 150: continue           # 12 coins join late, so early dates have 32
        if c in (13, 14) and t in (200, 201, 202): continue  # a short gap
        if c == 15 and 210 <= t < 240: continue   # a long gap
        if t == 300 and c % 2: continue           # half the feed is late
        row[(d0 + D(t)).isoformat()] = round(p, 3) if (c, t) != (20, 260) else row[(d0 + D(t - 1)).isoformat()]
    coins["c%d" % c] = row
until = {"c21": (d0 + D(330)).isoformat()}
def px(c, d):
    k = d.isoformat()
    return coins[c].get(k) if k <= until.get(c, "9") else None
def hist(c, d): return [(k, v) for k, v in sorted(coins[c].items()) if k <= min(d.isoformat(), until.get(c, "9"))]
out = {}
for t in (0, 60, 210, 260, 300, 345, 419):
    d = d0 + D(t); live = [c for c in coins if px(c, d) is not None]; prev = sum(px(c, d - D(1)) is not None for c in coins)
    r = dict.fromkeys(("coins", "above50", "above200", "ratio", "net", "abs", "below"))
    if len(live) >= 0.9 * prev:
        if len(live) >= 30: r["coins"] = len(live)
        for n in (50, 200):
            e = []
            for c in live:
                h = hist(c, d)[-n:]
                if len(h) == n and (d - date.fromisoformat(h[0][0])).days <= n + 9: e.append(px(c, d) > st.fmean(v for _, v in h))
            if len(e) >= 30: r["above%d" % n] = 100 * sum(e) / len(e)
        m = [px(c, d) - px(c, d - D(1)) for c in live if px(c, d - D(1)) is not None]
        if len(m) >= 30:
            a, b = sum(x > 0 for x in m), sum(x < 0 for x in m)
            r["net"], r["abs"], r["ratio"] = a - b, 100 * abs(a - b) / len(m), a / b
        f = [(px(c, d) / max(v for _, v in hist(c, d)) - 1) * 100 for c in live if len(hist(c, d)) >= 200]
        if len(f) >= 30: r["below"] = st.median(f)
    out[d.isoformat()] = r
print(json.dumps({"coins": coins, "until": until, "want": out}))
