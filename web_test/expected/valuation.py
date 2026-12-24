"""Expected values for web_test/valuation.test.mjs. Run: python3 web_test/expected/valuation.py > web_test/expected/valuation.json"""
import json, math, random
random.seed(5)
n = 240
dates = [f"{2000 + i // 12}-{i % 12 + 1:02d}-01" for i in range(n)]
p = [round(1000 * math.exp(0.005 * i + random.gauss(0, 0.05)), 4) for i in range(n)]
cpi = [round(100 * 1.002 ** i, 6) for i in range(n)]
d = [round(20 * 1.004 ** i, 6) for i in range(n - 3)]
e = [round(50 * 1.004 ** i, 6) for i in range(n - 3)]
AT = [60, 150, 236]
def tr(i): return p[0] * math.prod((p[k] + d[k] / 12) / p[k - 1] for k in range(1, i + 1))
print(json.dumps({"dates": dates, "p": p, "cpi": cpi, "d": d, "e": e, "pe": [[dates[i], p[i] / e[i]] for i in AT],
  "realPrice": [[dates[i], p[i] * cpi[-1] / cpi[i]] for i in AT], "realTR": [[dates[i], tr(i) * cpi[-1] / cpi[i]] for i in AT]}))
