"""Expected values for web_test/price-cycles.test.mjs, worked out a different way (each turning point is searched for
from the last one; runs come from itertools.groupby).
Run: python3 web_test/expected/price_cycles.py > web_test/expected/price_cycles.json"""
import datetime as dt, itertools, json, random
random.seed(11)
D, V, d, p = [], [], dt.date(2014, 1, 1), 100.0
while len(D) < 2600:
    if d.weekday() < 5: p = round(p * (1 + random.gauss(0.0003, 0.018)), 6); D.append(d); V.append(p)
    d += dt.timedelta(1)
def turn(i, up):  # from turning point i: index of the extreme and of the 20% move away from it
    for j in range(i + 1, len(V)):
        w = V[i:j + 1]; e = max(w) if up else min(w)
        if (V[j] <= 0.8 * e) if up else (V[j] >= 1.2 * e): return i + w.index(e), j
    return None
M, i, up = [], 0, True
while (t := turn(i, up)): M.append(["bull" if up else "bear", D[i].isoformat(), D[t[0]].isoformat(), V[t[0]] / V[i] - 1]); i, up = t[0], not up
M.append(["bull" if up else "bear", D[i].isoformat(), D[-1].isoformat(), V[-1] / V[i] - 1])
C = [round(random.gauss(0.15, 0.1), 3) for _ in D]
for a, n in ((300, 30), (340, 12), (700, 9), (900, 15), (2000, 40)): C[a - 1] = 0.1; C[a:a + n] = [-0.2] * n; C[a + n] = 0.1
runs, k = [], 0
for neg, g in itertools.groupby(C, lambda x: x < 0):
    n = len(list(g))
    if neg and n >= 10 and (not runs or (D[k] - runs[-1]).days > 365): runs.append(D[k])
    k += n
S = dt.date(2017, 3, 4)  # a Saturday: the path starts on the Monday
j0 = next(i for i, x in enumerate(D) if x >= S)
def after(n): return V[max(i for i, x in enumerate(D) if (x - D[j0]).days <= n)] / V[j0]
w = [i for i, x in enumerate(D) if 0 <= (x - D[j0]).days <= 730]; lo = min(w, key=lambda i: V[i])
near = [i for i, x in enumerate(D) if abs((x - S).days) <= 180]
print(json.dumps({"dates": [x.isoformat() for x in D], "values": V, "markets": M, "curve": C, "inversions": [x.isoformat() for x in runs],
  "start": S.isoformat(), "path_start": D[j0].isoformat(), "after": [[n, after(n)] for n in (90, 365, 730)],
  "low": [(D[lo] - D[j0]).days, V[lo] / V[j0]], "near_high": D[max(near, key=lambda i: V[i])].isoformat(), "near_low": D[min(near, key=lambda i: V[i])].isoformat()}))
