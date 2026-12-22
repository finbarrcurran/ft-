"""Expected values for web_test/macro-charts.test.mjs (year on year and trailing sums), looked up date by date.
Run: python3 web_test/expected/transforms.py > web_test/expected/transforms.json"""
import datetime as dt, json, random
random.seed(12)
D = dt.date
daily = [(D(2019, 1, 1) + dt.timedelta(i), round(100 + random.random() * 50, 3)) for i in range(1600)]
daily = [r for r in daily if r[0].weekday() < 5 and not D(2020, 6, 1) <= r[0] <= D(2020, 6, 25)]
month = [(D(2015 + i // 12, i % 12 + 1, 1), round(random.uniform(-3, 9), 3)) for i in range(90) if i != 41]
def yoy(rows):
    out = []
    for d, v in rows:
        w = D(d.year - 1, 3, 1) if (d.month, d.day) == (2, 29) else D(d.year - 1, d.month, d.day)
        b = [r for r in rows if r[0] <= w]
        if b and (w - b[-1][0]).days <= 10 and b[-1][1] > 0: out.append([d.isoformat(), (v / b[-1][1] - 1) * 100])
    return out
h = lambda rows: {"dates": [d.isoformat() for d, _ in rows], "values": [v for _, v in rows]}
print(json.dumps({"daily": h(daily), "month": h(month), "yoyDaily": yoy(daily), "yoyMonth": yoy(month),
  "sum": [[month[i][0].isoformat(), sum(v for _, v in month[i - 11:i + 1])] for i in range(11, len(month))]}))
