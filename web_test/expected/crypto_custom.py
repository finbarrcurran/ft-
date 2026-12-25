"""Expected values for web_test/crypto-custom.test.mjs, each day worked out from scratch.
Run: python3 web_test/expected/crypto_custom.py > web_test/expected/crypto_custom.json"""
import datetime as dt, json, math, random, statistics as st
random.seed(41)
days = [(dt.date(2020, 1, 1) + dt.timedelta(i)).isoformat() for i in range(700)]
hash_ = [round(100 + i / 9 + 30 * math.sin(i / 40) + random.uniform(-8, 8), 3) for i in range(700)]
f = lambda i, n: st.fmean(hash_[i - n + 1:i + 1])
below = [i >= 59 and f(i, 30) < f(i, 60) for i in range(700)]
sp = []
for i in range(700):
    if below[i] and not below[i - 1]:
        j = next((k for k in range(i, 700) if not below[k]), None)
        sp.append([days[i], days[j] if j else None, (j or 699) - i, min((f(k, 30) / f(k, 60) - 1) * 100 for k in range(i, j or 700))])
a = {d: 1000 + 3 * i for i, d in enumerate(days)}
b = {d: 50 - i / 100 for i, d in enumerate(days) if i >= 20 and i != 400}  # starts later, one day missing
s0 = next(d for d in days if d >= days[400] and d in a and d in b)
ix = {"a": a, "b": b, "start": days[400], "base": s0, "out": [[[d, v / m[s0] * 100] for d, v in m.items() if d >= s0] for m in (a, b)]}
print(json.dumps({"index": ix, "hash": {"dates": days, "values": hash_}, "spells": sp}))
