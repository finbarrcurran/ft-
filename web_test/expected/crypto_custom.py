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
print(json.dumps({"hash": {"dates": days, "values": hash_}, "spells": sp}))
