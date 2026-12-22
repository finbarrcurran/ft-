"""Expected values for web_test/macro-custom.test.mjs. Run: python3 web_test/expected/macro_custom.py > web_test/expected/macro_custom.json"""
import datetime as dt, itertools, json, random
random.seed(21)
D = dt.date; one = dt.timedelta(1)
x, d, H = 0.4, D(1996, 1, 1), []
while d < D(2012, 1, 1):
    x = 0.995 * x + random.gauss(0.001, 0.05)
    if d.weekday() < 5: H.append((d, round(x, 3)))
    d += one
runs = []  # maximal runs of one sign
for neg, g in itertools.groupby(range(len(H)), key=lambda i: H[i][1] < 0):
    g = list(g); runs.append((neg, H[g[0]][0], len(g)))
eps = []
for k, (neg, s, n) in enumerate(runs):
    if neg and n >= 10 and (not eps or (s - eps[-1][0]).days > 365):
        eps.append([s, next((q[1] for q in runs[k + 1:] if not q[0] and q[2] >= 10), None)])
at = dict(H)
def on(d):
    for k in range(8):
        if d - k * one in at: return at[d - k * one]
qs = [D(1995, 12, 31), D(1998, 3, 1), D(2005, 7, 4), D(2012, 1, 5), D(2012, 2, 1)]
S = eps[1][0]
print(json.dumps({"dates": [d.isoformat() for d, _ in H], "values": [v for _, v in H], "episodes": [[a.isoformat(), b and b.isoformat()] for a, b in eps],
  "on": [[q.isoformat(), on(q)] for q in qs], "path": [[(d - S).days, v] for d, v in H if 0 <= (d - S).days <= 200]}))
