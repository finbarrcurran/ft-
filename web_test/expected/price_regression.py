"""Expected values for web_test/price-regression.test.mjs and internal/series/wave1_test.go: each date is refitted from
scratch with Python's statistics module.
Run: python3 web_test/expected/price_regression.py > web_test/expected/price_regression.json"""
import datetime as dt, json, math, random, statistics as st
random.seed(3)
d0, o = dt.date(2012, 1, 1), dt.date(2009, 1, 3)
v = [5.0]
for _ in range(999): v.append(round(v[-1] * math.exp(random.gauss(0.002, 0.04)), 8))
ds = [d0 + dt.timedelta(i) for i in range(1000)]
X = [math.log((d - o).days) for d in ds]; Y = [math.log(x) for x in v]
def fit(idx, i):
    m = st.linear_regression([X[k] for k in idx], [Y[k] for k in idx]); return m.slope * X[i] + m.intercept
F = [None if i < 364 else fit(range(i + 1), i) for i in range(1000)]
G = [None if f is None else y - f for f, y in zip(F, Y)]
def cool(i):
    idx = [k for k in range(i) if F[k] is None or Y[k] <= F[k]]
    return math.exp(fit(idx, i)) if len(idx) >= 365 else None
q = lambda xs, p: st.quantiles(xs, n=20, method="inclusive")[p]
AT = [800, 900, 999]
R = [None if i < 139 else v[i] / st.fmean(v[i - 139:i + 1]) for i in range(1000)]
print(json.dumps({"dates": [d.isoformat() for d in ds], "origin": o.isoformat(), "values": v, "at": AT,
  "line": [math.exp(F[i]) for i in AT], "cool": [cool(i) for i in AT],
  "band05": [math.exp(F[i] + q(G[364:i + 1], 0)) for i in AT], "band75": [math.exp(F[i] + q(G[364:i + 1], 14)) for i in AT],
  "ratio140": [R[i] for i in AT], "ratio200": [v[i] / st.fmean(v[i - 199:i + 1]) for i in AT],
  "low": [q(R[139:i + 1], 0) * st.fmean(v[i - 139:i + 1]) for i in AT], "high": [q(R[139:i + 1], 18) * st.fmean(v[i - 139:i + 1]) for i in AT],
  "position": [sum(r <= R[i] for r in R[139:i + 1]) / (i - 138) for i in AT]}))
