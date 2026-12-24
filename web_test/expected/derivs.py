# Separate calculation for internal/series/derivs_test.go: funding per UTC day and the median across exchanges.
# Run: python3 web_test/expected/derivs.py > internal/series/testdata/derivs.json
import json, random, statistics as st
from datetime import datetime as T, timedelta as D, timezone as Z
random.seed(4)
t0 = T(2026, 3, 1, 8, tzinfo=Z.utc)  # the first day is short of one payment
def feed(start, days, step, drop=()):
    out = []
    for i in range(int(days * 24 / step)):
        t = start + D(hours=i * step)
        if t.strftime("%m-%d %H") in drop: continue
        out.append([int(t.timestamp() * 1000) + random.randint(0, 40), round(random.gauss(5e-5, 1e-4), 8)])
    return out
A = feed(t0, 40, 8, ("03-10 16",))             # one payment missing on 10 March
B = feed(T(2026, 3, 11, tzinfo=Z.utc), 30, 4)  # four-hourly from 11 March
C = feed(T(2026, 3, 21, tzinfo=Z.utc), 20, 1)  # hourly from 21 March
now = T(2026, 4, 9, 12, tzinfo=Z.utc)
def days(f):
    g = {}
    for ms, r in f:
        if ms <= now.timestamp() * 1000: g.setdefault(T.fromtimestamp(ms // 1000, Z.utc).date().isoformat(), []).append(r)
    return g
per = {"A": 3, "B": 6, "C": 24}; D3 = {}
for k, f in (("A", A), ("B", B), ("C", C)):
    D3[k] = {d: st.fmean(v) * per[k] * 365 * 100 for d, v in days(f).items() if len(v) == per[k] and d != "2026-04-09"}
med = {}
for d in sorted(set().union(*D3.values())):
    begun = [k for k in D3 if d >= min(D3[k])]
    if len(begun) >= 2 and all(d in D3[k] for k in begun): med[d] = st.median(D3[k][d] for k in begun)
print(json.dumps({"now": now.isoformat().replace("+00:00", "Z"), "feeds": {"A": A, "B": B, "C": C}, "days": {k: sorted(v.items()) for k, v in D3.items()}, "median": sorted(med.items())}))
