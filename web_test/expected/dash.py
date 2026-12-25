"""Expected values for web_test/dash.test.mjs: each reading is looked up and tested on its own.
Run: python3 web_test/expected/dash.py > web_test/expected/dash.json"""
import datetime as dt, itertools, json, random, statistics as st
random.seed(8)
D = dt.date; day = dt.timedelta(1)
P, x, p = {}, D(2015, 1, 1), 100.0
while x < D(2019, 1, 1):
    p *= 1 + random.gauss(0.0003, 0.012)
    if x.weekday() < 5 and not D(2016, 5, 2) <= x <= D(2016, 5, 13): P[x] = round(p, 6)  # a two-week hole
    x += day
S = [(D(2014, 12, 5) + 7 * i * day, 0) for i in range(212)]; v = 50.0
S = [(d, v := min(100, max(0, v + random.gauss(0, 9)))) for d, _ in S]
def at(d):
    if d > max(P): return None
    for k in range(8):
        if d - k * day in P: return P[d - k * day]
zone = lambda s: "Loose" if round(s) <= 30 else "Tight" if round(s) >= 70 else "Neutral"
A, S = S, [(d, s) for d, s in S if at(d)]  # only readings with a price count
out = []
for z in ("Loose", "Neutral", "Tight", "All"):
    ds = [d for d, s in S if z == "All" or zone(s) == z]
    row = [z, len(ds), None if z == "All" else sum(k == z for k, _ in itertools.groupby(zone(s) for _, s in S))]
    for n in (91, 182):
        m = [(at(d + n * day) / at(d) - 1) * 100 for d in ds if at(d) and at(d + n * day)]
        row.append([len(m), st.median(m), min(m)])
    out.append(row)
print(json.dumps({"score": {"dates": [d.isoformat() for d, _ in A], "values": [s for _, s in A]}, "price": {"dates": [d.isoformat() for d in P], "values": list(P.values())}, "rows": out}))
