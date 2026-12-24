"""Expected values for web_test/price-returns.test.mjs, worked out with datetime and statistics, one date at a time.
Run: python3 web_test/expected/price_returns.py > web_test/expected/price_returns.json"""
import datetime as dt, json, random, statistics as st
random.seed(6)
D, V, d, p = [], [], dt.date(2020, 11, 3), 100.0
while d <= dt.date(2026, 3, 18):
    if d.weekday() < 5 and (d.month, d.day) not in ((12, 25), (1, 1), (7, 4)):
        p = round(p * (1 + random.gauss(0.0004, 0.015)), 6); D.append(d); V.append(p)
    d += dt.timedelta(1)
C = dict(zip(D, V)); today = dt.date(2026, 3, 18)
def before(x):
    while x not in C: x -= dt.timedelta(1)
    return x
last = lambda f: V[max(i for i, x in enumerate(D) if f(x))]
pc = lambda a, b: (a / b - 1) * 100
AT = [600, 1000, len(D) - 1]
def month(y, m):
    py, pm = (y, m - 1) if m > 1 else (y - 1, 12)
    return pc(last(lambda x: (x.year, x.month) == (y, m)), last(lambda x: (x.year, x.month) == (py, pm)))
def quarter(y, q):
    k = lambda x: (x.year, (x.month - 1) // 3)
    return pc(last(lambda x: k(x) == (y, q)), last(lambda x: k(x) < (y, q)))
year = lambda y: pc(last(lambda x: x.year == y), last(lambda x: x.year == y - 1))
def fall(y):
    xs = [v for x, v in C.items() if x.year == y]
    return min(pc(xs[j], xs[i]) for i in range(len(xs)) for j in range(i, len(xs)))
wd = lambda k: [pc(V[i], V[i - 1]) for i in range(1, len(D)) if D[i].weekday() == k]
mo = lambda k: [pc(V[i], V[i - 1]) for i in range(1, len(D)) if D[i].month == k]
def ytd(y, n):  # year y at day-of-year n
    x = dt.date(y, 1, 1) + dt.timedelta(n - 1)
    x = before(x)
    return 0.0 if x.year < y else pc(C[x], last(lambda z: z.year == y - 1))
mar = [month(y, 3) for y in range(2021, 2026)]
print(json.dumps({"dates": [x.isoformat() for x in D], "values": V, "today": today.isoformat(), "at": AT,
  "roi365": [pc(V[i], C[before(D[i] - dt.timedelta(365))]) for i in AT], "roi30": [pc(V[i], C[before(D[i] - dt.timedelta(30))]) for i in AT],
  "months": [[y, m - 1, month(y, m)] for y, m in ((2020, 12), (2023, 1), (2026, 3))],
  "quarters": [[y, q, quarter(y, q)] for y, q in ((2021, 0), (2024, 2), (2026, 0))],
  "years": [[y, year(y), fall(y)] for y in (2021, 2023, 2025)],
  "march": [st.mean(mar), st.median(mar), len(mar)],
  "weekday": [[st.mean(wd(k)), len(wd(k))] for k in range(5)], "daily_in_month": [[st.mean(mo(k)), len(mo(k))] for k in (1, 7, 12)],
  "median_path": [[n, st.median([ytd(y, n) for y in range(2021, 2026)])] for n in (1, 90, 300)]}))
