"""Expected values for web_test/recession.test.mjs: made-up counts and recessions, worked out with datetime.
Run: python3 web_test/expected/recession.py > web_test/expected/recession.json"""
import datetime as dt, json, random
random.seed(5)
D = dt.date
F = [D(1980, 1, 4) + dt.timedelta(7 * i) for i in range(1500)]
def blocks(p, n):
    out = []
    while len(out) < n: out += [random.choices([0, 1, 2, 3], p)[0]] * random.randint(4, 60)
    return out[:n]
E, N = blocks([5, 4, 2, 1], 1500), blocks([6, 2, 1, 1], 1500)
R = [(D(1979, 1, 1), D(1979, 7, 1)), (D(1982, 8, 1), D(1983, 3, 1)), (D(1990, 6, 1), D(1991, 1, 1)), (D(2001, 12, 1), D(2002, 6, 1))]
months = [D(1978 + i // 12, i % 12 + 1, 1) for i in range(12 * 31)]
def sh(d, n): k = d.year * 12 + d.month - 1 + n; return D(k // 12, k % 12 + 1, min(d.day, 28) if d.day > 28 else d.day)
firsts = [D(1980, 1, 4), D(1980, 1, 4), D(1985, 1, 4), D(1990, 1, 5)]
def top(v, a, b):
    xs = [(x, d) for d, x in zip(F, v) if a <= d < b]
    if not xs: return None
    m = max(x for x, _ in xs); d = min(d for x, d in xs if x == m); return [m, sum(f <= d for f in firsts)]
tests = [[r[0].isoformat(), top(E, sh(r[0], -12), r[0]), top(N, r[0], sh(r[0], 6))] for r in R]
on = [d for d, x in zip(F, E) if x >= 2]; eps = []
for d in on:
    if eps and (d - eps[-1][1]).days < 182: eps[-1][1] = d
    else: eps.append([d, d])
def res(s):
    m = s.year * 12 + s.month - 1 + 18; y, mo = divmod(m, 12); day = s.day
    while True:
        try: u = D(y, mo + 1, day); break
        except ValueError: day -= 1
    for a, b in R:
        if s <= a <= u or a < s < b: return a.isoformat()
    return "open" if u > D(2008, 10, 1) else "none"
print(json.dumps({"dates": [d.isoformat() for d in F], "early": E, "now": N, "firsts": [f.isoformat() for f in firsts], "today": "2008-10-01",
  "months": [m.isoformat() for m in months], "usrec": [int(any(a <= m < b for a, b in R)) for m in months],
  "tests": [t for t in tests if t[1] or t[2]], "alarms": [[a.isoformat(), b.isoformat(), max(x for d, x in zip(F, E) if a <= d <= b), res(a)] for a, b in eps]}))
