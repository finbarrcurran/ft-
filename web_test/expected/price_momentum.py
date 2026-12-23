"""Expected values for web_test/price-momentum.test.mjs, from Python's statistics module and closed forms.
Run: python3 web_test/expected/price_momentum.py > web_test/expected/price_momentum.json"""
import json, math, random, statistics as st
random.seed(11)
def walk(n, s, v=100.0):
    out = [v]
    for _ in range(n - 1): out.append(round(out[-1] * math.exp(random.gauss(0.0003, s)), 6))
    return out
a, b = walk(600, 0.03), walk(600, 0.01)
AT = [100, 400, 599]
def ema(x, n, i):
    al, k = 2 / (n + 1), i - n + 1
    return (1 - al) ** k * st.fmean(x[:n]) + sum(al * (1 - al) ** j * x[i - j] for j in range(k))
line = [None] * 25 + [ema(a, 12, i) - ema(a, 26, i) for i in range(25, 600)]
ra = [math.log(y / x) for x, y in zip(a, a[1:])]; rb = [math.log(y / x) for x, y in zip(b, b[1:])]
print(json.dumps({"a": a, "b": b, "at": AT, "macd": [line[i] for i in AT], "signal": [ema(line[25:], 9, i - 25) for i in AT],
  "high": [st.fmean(a[i - 19:i + 1]) + 2 * st.pstdev(a[i - 19:i + 1]) for i in AT],
  "low": [st.fmean(a[i - 19:i + 1]) - 2 * st.pstdev(a[i - 19:i + 1]) for i in AT],
  "vol90": [st.stdev(ra[i - 90:i]) * math.sqrt(365) * 100 for i in AT],
  "corr90": [st.correlation(ra[i - 90:i], rb[i - 90:i]) for i in AT]}))
