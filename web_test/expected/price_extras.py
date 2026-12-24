"""Expected values for web_test/price-extras.test.mjs, worked out one date at a time.
Run: python3 web_test/expected/price_extras.py > web_test/expected/price_extras.json"""
import collections, datetime as dt, json, math, random, statistics as st
random.seed(21)
D, V, d, p = [], [], dt.date(2021, 3, 3), 90.0  # a Wednesday, weekdays only
while len(D) < 1000:
    if d.weekday() < 5: p = round(p * (1 + random.gauss(0.0006, 0.02)), 6); D.append(d); V.append(p)
    d += dt.timedelta(1)
AT = [520, 800, 999]
m = lambda i, n: st.fmean(V[i - n + 1:i + 1])
def ema(i, n):
    e = st.fmean(V[:n])
    for x in V[n:i + 1]: e += (x - e) * 2 / (n + 1)
    return e
wk = lambda x: x.isocalendar()[:2]
def rw(i, n):  # last close of each week up to day i, newest n
    last = {}
    for k in range(i + 1): last[wk(D[k])] = V[k]
    return st.fmean(list(last.values())[-n:])
def strength(i): return sum(V[i] > a for a in [m(i, 20), m(i, 50), m(i, 100), m(i, 200), rw(i, 20), rw(i, 50)])
def since(i, x, s):
    for k in range(i, 0, -1):
        if s * (V[k] / V[k - 1] - 1) * 100 >= x: return (D[i] - D[k]).days
today = D[-1]
def cheap(key, slot, frm):
    g = collections.defaultdict(list)
    for x, v in zip(D, V): g[key(x)].append((x, v))
    ks = [k for k in g if k not in (key(D[0]), key(today)) and (frm is None or (g[k][0][0] >= frm and k != key(frm)))]
    o = collections.defaultdict(list)
    for k in ks:
        a = st.fmean(v for _, v in g[k])
        for x, v in g[k]: o[slot(x)].append((v / a - 1) * 100)
    return {"periods": len(ks), "slots": {str(s): [st.fmean(xs), len(xs)] for s, xs in o.items()}}
F = dt.date(2023, 5, 10)
print(json.dumps({"dates": [x.isoformat() for x in D], "values": V, "at": AT, "today": today.isoformat(), "from": F.isoformat(),
  "fast": [m(i, 111) for i in AT], "slow": [2 * m(i, 350) for i in AT], "ema150": [ema(i, 150) for i in AT], "low": [0.745 * m(i, 471) for i in AT],
  "week50": [rw(i, 50) for i in AT], "strength": [strength(i) for i in AT], "fall3": [since(i, 3, -1) for i in AT], "gain4": [since(i, 4, 1) for i in AT],
  "week_all": cheap(wk, lambda x: x.weekday(), None), "week_from": cheap(wk, lambda x: x.weekday(), F), "month_from": cheap(lambda x: (x.year, x.month), lambda x: x.day - 1, F),
  "digits": [100 * sum(str(v).lstrip("0.")[0] == str(k) for v in V) / len(V) for k in range(1, 10)]}))
