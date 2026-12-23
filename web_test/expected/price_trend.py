"""Expected values for web_test/price-math.test.mjs, worked out separately from the JavaScript (closed forms, not the
running updates the browser code uses). Run: python3 web_test/expected/price_trend.py > web_test/expected/price_trend.json"""
import datetime as dt, json, random, statistics as st
random.seed(7)
d0 = dt.date(2020, 1, 1)
v = [100.0]
for _ in range(899):
    v.append(round(v[-1] * (1 + random.gauss(0.0005, 0.03)), 6))
dates = [(d0 + dt.timedelta(i)).isoformat() for i in range(900)]
AT = [250, 500, 899]
mean = lambda x: sum(x) / len(x)
def sma(x, n, i): return mean(x[i - n + 1:i + 1])
def ema(x, n, i):
    a, k = 2 / (n + 1), i - n + 1
    return (1 - a) ** k * mean(x[:n]) + sum(a * (1 - a) ** j * x[i - j] for j in range(k))
def rsi(x, n, i):
    def w(m):
        k = i - n
        return ((n - 1) / n) ** k * mean(m[:n]) + sum((1 / n) * ((n - 1) / n) ** j * m[i - 1 - j] for j in range(k))
    ch = [b - a for a, b in zip(x, x[1:])]
    u, d = w([max(c, 0) for c in ch]), w([max(-c, 0) for c in ch])
    return 100 - 100 / (1 + u / d)
wk = {}
for d, x in zip(dates, v): wk[dt.date.fromisoformat(d).isocalendar()[:2]] = (d, x)
W = [wk[k] for k in sorted(wk)]
wv = [x for _, x in W]
WAT = [40, 80, len(wv) - 1]
print(json.dumps({"dates": dates, "values": v, "at": AT, "weeks": len(W), "wat": WAT, "wdates": [W[i][0] for i in WAT],
  "sma200": [sma(v, 200, i) for i in AT], "ema21": [ema(v, 21, i) for i in AT], "rsi14": [rsi(v, 14, i) for i in AT],
  "drawdown": [(v[i] / max(v[:i + 1]) - 1) * 100 for i in AT], "mayer": [v[i] / sma(v, 200, i) for i in AT],
  "w_sma20": [sma(wv, 20, i) for i in WAT], "w_ema21": [ema(wv, 21, i) for i in WAT], "w_rsi14": [rsi(wv, 14, i) for i in WAT],
  "pctile": [sum(x <= v[i] for x in v[:i + 1]) / (i + 1) for i in AT],
  "q05": [st.quantiles(v[:i + 1], n=20, method="inclusive")[0] for i in AT],
  "q95": [st.quantiles(v[:i + 1], n=20, method="inclusive")[-1] for i in AT],
  "crosses": [dates[i] for i in range(200, 900) if (sma(v, 50, i) > sma(v, 200, i)) != (sma(v, 50, i - 1) > sma(v, 200, i - 1))]}))
