"""Expected values for web_test/states.test.mjs: made-up states, each figure looked up by month or week.
Run: python3 web_test/expected/states.py > web_test/expected/states.json"""
import datetime as dt, json, random, statistics as st
random.seed(50)
D = dt.date; wk = dt.timedelta(7)
M = [D(2018 + i // 12, i % 12 + 1, 1) for i in range(80)]
def ur():
    x, o = 5.0, {}
    for i, m in enumerate(M):
        x = max(2, x + random.gauss(0, 0.18) + (1.2 if i == 26 else 0))
        if i != 50: o[m] = round(x, 1)  # one month missing
    return o
back = lambda m, k: D((m.year * 12 + m.month - 1 - k) // 12, (m.month - 1 - k) % 12 + 1, 1)
def a3(u, m): v = [u.get(back(m, k)) for k in range(3)]; return None if None in v else st.fmean(v)
def sahm(u):
    o = []
    for m in u:
        b = [x for x in (a3(u, back(m, k)) for k in range(1, 13)) if x is not None]
        if a3(u, m) is not None and len(b) >= 6: o.append([m.isoformat(), a3(u, m) - min(b)])
    return o
U = [ur() for _ in range(5)]
yc = lambda u: [[m.isoformat(), u[m] - u[back(m, 12)]] for m in u if back(m, 12) in u]
W = {D(2019, 1, 5) + i * wk: round(random.uniform(2000, 9000)) for i in range(200) if i != 90}
a4 = lambda d: st.fmean(W[d - k * wk] for k in range(4)) if all(d - k * wk in W for k in range(4)) else None
A = {d: a4(d) for d in W if a4(d) is not None}
P = {D(y, 1, 1): 4000 + 37.5 * (y - 2018) for y in range(2018, 2023)}
h = lambda o: {"dates": [d.isoformat() for d in o], "values": list(o.values())}
cnt = {}
for u in U:
    for d, v in yc(u): c = cnt.setdefault(d, [0, 0]); c[1] += 1; c[0] += v > 1e-9
print(json.dumps({"ur": [h(u) for u in U], "sahm": [sahm(u) for u in U], "change": [yc(u) for u in U], "claims": h(W), "pop": h(P),
  "claimsChange": [[d.isoformat(), (A[d] / A[d - 52 * wk] - 1) * 100] for d in A if d - 52 * wk in A],
  "perHead": [[d.isoformat(), A[d] / (1000 * P[D(min(d.year - 1, 2022), 1, 1)]) * 100] for d in A], "count": [[d, *cnt[d]] for d in sorted(cnt)]}))
