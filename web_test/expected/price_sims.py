"""Expected values for web_test/price-sims.test.mjs, worked out another way (running totals day by day).
Run: python3 web_test/expected/price_sims.py > web_test/expected/price_sims.json"""
import calendar, json, math, random
from datetime import date, timedelta as D
random.seed(51)
ds, v, d, p = [], [], date(2022, 1, 3), 50.0
while len(ds) < 700:
    if d.weekday() < 5:
        p *= math.exp(random.gauss(0.0006, 0.02)); ds.append(d); v.append(round(p, 4))
    d += D(1)
P = dict(zip(ds, v))
def plan(a, b, every):
    out, k = [], 0
    while True:
        if every == "week": x = a + D(7 * k)
        else:
            y, m = divmod(a.year * 12 + a.month - 1 + k, 12); x = date(y, m + 1, min(a.day, calendar.monthrange(y, m + 1)[1]))
        if x > b: return out
        while x not in P and x <= b: x += D(1)
        if x <= b: out.append(x)
        k += 1
def dca(a, b, every, amt):
    n = plan(a, b, every); days = [x for x in ds if n[0] <= x <= b]; tot = amt * len(n)
    val = [sum(amt / P[q] for q in n if q <= x) * P[x] for x in days]; paid = [amt * sum(q <= x for q in n) for x in days]
    def fall(r): return min((r[i] / max(r[:i + 1]) - 1) * 100 for i in range(len(r)))
    return dict(buys=len(n), first=str(n[0]), units=sum(amt / P[q] for q in n), value=val[-1], lump=tot / P[n[0]] * P[days[-1]], mid=val[len(val) // 2], worst=fall([a / b for a, b in zip(val, paid)]), lumpWorst=fall([P[x] for x in days]))
def exits(a, stop, every, b, amt, lv, mult, pct):
    n = [plan(a, b, "week")[0]] if every == "once" else plan(a, stop, every)
    u = sum(amt / P[q] for q in n); avg = amt * len(n) / u; cash, hit = 0, {}
    for x in ds:
        if n[-1] < x <= b:
            for l in lv:
                if l not in hit and P[x] >= (l * avg if mult else l): hit[l] = str(x); cash += u * pct / 100 * P[x]; u *= 1 - pct / 100
    e = max(x for x in ds if x <= b)
    return dict(average=avg, cash=cash, left=u, plan=u * P[e] + cash, hold=sum(amt / P[q] for q in n) * P[e], hits=[hit.get(l) for l in lv])
a, b = date(2022, 1, 29), date(2024, 7, 14)
yr = (max(x for x in ds if x <= b) - min(x for x in ds if x >= a)).days / 365.25
i0, i1 = P[min(x for x in ds if x >= a)], P[max(x for x in ds if x <= b)]
lo = [round(max(v) * k, 2) for k in (0.6, 0.8, 1.5)]
print(json.dumps(dict(dates=[str(x) for x in ds], values=v, month=dca(a, b, "month", 100), week=dca(a, b, "week", 25), prices=lo,
    once=exits(a, None, "once", b, 1000, lo, False, 40), steps=exits(a, date(2022, 9, 1), "month", b, 100, [1.02, 1.1, 9], True, 25), total=(i1 / i0 - 1) * 100, yearly=((i1 / i0) ** (1 / yr) - 1) * 100)))
