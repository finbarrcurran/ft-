"""Expected values for web_test/politics.test.mjs. Party control is written here as plain year ranges, separately from
web/politics-data.js, and every figure is worked out month by month.
Run: python3 web_test/expected/politics.py > web_test/expected/politics.json"""
import json, math, random, statistics as st
random.seed(77)
M = [(y, m) for y in range(1927, 2027) for m in range(1, 13)][11:-1]  # Dec 1927 .. Nov 2026
v, p = {}, 20.0
for k in M: p *= math.exp(random.gauss(0.004, 0.045)); v[k] = round(p, 5)
cash = {k: round(3 + 2 * math.sin(i / 50), 4) for i, k in enumerate(M) if k >= (1954, 7)}
DEM = [((1933, 4), (1953, 1)), ((1961, 2), (1969, 1)), ((1977, 2), (1981, 1)), ((1993, 2), (2001, 1)), ((2009, 2), (2017, 1)), ((2021, 2), (2025, 1))]  # months whose first day had a Democratic president
HD = [((1932, 1), (1947, 1)), ((1949, 2), (1953, 1)), ((1955, 2), (1995, 1)), ((2007, 2), (2011, 1)), ((2019, 2), (2023, 1))]
SD = [((1933, 4), (1947, 1)), ((1949, 2), (1953, 1)), ((1955, 2), (1981, 1)), ((1987, 2), (1995, 1)), ((2001, 7), (2003, 1)), ((2007, 2), (2015, 1)), ((2021, 2), (2025, 1))]
def isin(k, R): return any(a <= k <= b for a, b in R)
def party(k): return "Democrat" if isin(k, DEM) else "Republican"
def control(k):
    s = {isin(k, DEM), isin(k, HD), isin(k, SD)}
    return "Divided" if len(s) == 2 else "All Democrat" if True in s else "All Republican"
def step(k, n): t = k[0] * 12 + k[1] - 1 + n; return (t // 12, t % 12 + 1)
ret = {k: v[k] / v[step(k, -1)] - 1 for k in M[1:]}
def card(of, g):
    a = [100 * r for k, r in ret.items() if of(k) == g]; b = [100 * r for k, r in ret.items() if of(k) != g]
    o = [100 * r - cash[k] / 12 for k, r in ret.items() if of(k) == g and k in cash]; ks = list(ret)
    return dict(group=g, months=len(a), spells=sum(of(k) == g and (i == 0 or of(ks[i - 1]) != g) for i, k in enumerate(ks)), yearly=(math.prod(1 + x / 100 for x in a) ** (12 / len(a)) - 1) * 100,
                vol=st.stdev(a) * 12 ** .5, sharpe=st.fmean(o) / st.stdev(o) * 12 ** .5, z=(st.fmean(a) - st.fmean(b)) / (st.variance(a) / len(a) + st.variance(b) / len(b)) ** .5)
def fwd(of, g, h): x = [100 * (v[step(k, h)] / v[k] - 1) for k in M if step(k, h) in v and of(step(k, 1)) == g]; return dict(group=g, n=len(x), mean=st.fmean(x), median=st.median(x), up=100 * sum(q > 0 for q in x) / len(x))
def year(y):
    r = [100 * ret[(y, m)] - cash[(y, m)] / 12 for m in range(1, 13)]
    return dict(year=y, r=100 * (v[(y, 12)] / v[(y - 1, 12)] - 1), sharpe=st.fmean(r) / st.stdev(r) * 12 ** .5, party=party((y, 7)), term=(y - 1) % 4 + 1)
def term(y): b = (y, 2) if y <= 1933 else (y - 1, 12); return dict(year=y, first=100 * v[step(b, 12)] / v[b], full=100 * v[step(b, 48)] / v[b], before=100 * v[step(b, -12)] / v[b])
flag = {k: 0 for k in M}
for a, b in (((1937, 6), (1938, 6)), ((1980, 2), (1980, 7)), ((2008, 1), (2009, 6))):
    for k in M: flag[k] |= a <= k <= b
def rec(a, b):
    hi = max(v[step(a, -i)] for i in range(1, 13)); x = [k for k in M if a <= k <= b]; back = next((i for i, k in enumerate(q for q in M if q >= b) if v[k] >= hi), None)
    return dict(start="%d-%02d" % a, months=len(x), fall=min(0, 100 * (min(v[k] for k in x) / hi - 1)), back=back)
s = lambda k: "%d-%02d" % k
print(json.dumps(dict(ms=[[s(k), v[k]] for k in M], cash=[[s(k), x] for k, x in cash.items()], flag=[[s(k), x] for k, x in flag.items()],
    party=[card(party, g) for g in ("Democrat", "Republican")], control=[card(control, g) for g in ("All Democrat", "Divided", "All Republican")],
    fwd=[fwd(control, g, 12) for g in ("All Democrat", "Divided", "All Republican")], years=[year(y) for y in (1955, 1977, 2001, 2025)], terms=[term(y) for y in (1933, 1937, 1981, 2021)],
    after=100 * (v[(1995, 12)] / v[(1994, 12)] - 1), recs=[rec((1937, 6), (1938, 6)), rec((1980, 2), (1980, 7)), rec((2008, 1), (2009, 6))])))
