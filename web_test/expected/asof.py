"""Expected values for internal/series/asof_test.go: for each Friday, everything known by then is looked up and worked
out from scratch.
Run: python3 web_test/expected/asof.py > internal/series/testdata/asof.json"""
import calendar, datetime as dt, json, random, statistics as st
random.seed(33)
D = dt.date; one = dt.timedelta(1)
def add(d, m): y, k = divmod(d.year * 12 + d.month - 1 + m, 12); return D(y, k + 1, d.day)
end = lambda d: D(d.year, d.month, calendar.monthrange(d.year, d.month)[1])
daily, x, v = [], D(2018, 1, 2), 0.3
while x <= D(2022, 6, 30):
    v = v * 0.99 + random.gauss(0, 0.12)
    if x.weekday() < 5: daily.append((x, round(v, 4)))
    x += one
monthly = [(add(D(2017, 1, 1), i), round(1000 + 12 * i + random.gauss(0, 60), 2)) for i in range(66) if i != 40]
weekly = [(D(2018, 1, 6) + dt.timedelta(7 * i), round(220 + random.gauss(0, 25), 1)) for i in range(230)]
quarterly = [(add(D(2018, 1, 1), 3 * i), round(random.gauss(5, 20), 1)) for i in range(17)]
known = {"day": lambda d: d + one, "week": lambda d: d + 7 * one, "month_end": lambda d: end(d) + one,
         "month": lambda d: end(add(d.replace(day=1), 1)), "quarter": lambda d: add(d, 3)}
def newest(rows, T, delay):
    k = [r for r in rows if known[delay](r[0]) <= T]
    return k[-1] if k else None
def level(rows, T, delay, age):
    r = newest(rows, T, delay); return r[1] if r and (T - r[0]).days <= age else None
def yoy(T):
    r = newest(monthly, T, "month")
    m = dict(monthly); p = m.get(add(r[0], -12)) if r else None
    return None if not r or p is None or (T - r[0]).days > 100 else (r[1] / p - 1) * 100
def avg3(T):
    r = newest(monthly, T, "month"); m = dict(monthly); p = m.get(add(r[0], -3)) if r else None
    return None if not r or p is None or (T - r[0]).days > 100 else (r[1] - p) / 3
def claims(T):
    r = [w for w in weekly if known["week"](w[0]) <= T]
    return (st.fmean(w[1] for w in r[-4:]) / st.fmean(w[1] for w in r[-56:-52]) - 1) * 100
def below(T):
    first = D(T.year, T.month, 1); ms = [add(first, -k) for k in range(1, 19)]
    return sum(st.fmean(v for d, v in daily if (d.year, d.month) == (m.year, m.month)) < 0 for m in ms)
def ch13(rows, T, delay, pct):
    r = newest(rows, T, delay); p = [v for d, v in rows if d <= r[0] - 91 * one][-1]
    return (r[1] / p - 1) * 100 if pct else r[1] - p
def lin(T):  # ln(price) = daily value; gap from a line on time, everything up to T
    r = [(d, v) for d, v in daily if d <= T]; o = D(2018, 1, 1); m = st.linear_regression([(d - o).days for d, _ in r], [v for _, v in r])
    return r[-1][1] - (m.slope * (r[-1][0] - o).days + m.intercept)
def ends(T):
    out, m = [], D(2017, 1, 1)
    while end(m) <= T: out.append(end(m)); m = add(m, 1)
    return out
def comparable(T):  # yoy of the newest known month that HAS a year-earlier month, unless over 100 days old
    m = dict(monthly); k = [(d, v / m[add(d, -12)]) for d, v in monthly if known["month"](d) <= T and add(d, -12) in m]
    return (k[-1][1] - 1) * 100 if k and (T - k[-1][0]).days <= 100 else None
def zed(T):  # flipped z of that figure at each month end
    v = [x for x in (comparable(e) for e in ends(T)) if x is not None]
    return max(-1.2, min(1.2, -(v[-1] - st.fmean(v)) / st.stdev(v)))
def lv(rows, T, age, wait=None):  # newest figure held on T: only the wait for a period to finish still counts
    r = [x for x in rows if x[0] < T and (wait is None or known[wait](x[0]) <= T)]
    return r[-1] if r and (T - r[-1][0]).days <= age else None
def live(T):
    m = dict(monthly); out = {}
    r = lv(monthly, T, 100); p = m.get(add(r[0], -12)) if r else None
    out["yoy"] = (r[1] / p - 1) * 100 if p else None
    out["quarterly"] = lv(quarterly, T, 220)[1]
    w = [x[1] for x in weekly if x[0] < T]; out["yoy_4w"] = (st.fmean(w[-4:]) / st.fmean(w[-56:-52]) - 1) * 100
    out["below_zero_18m"] = below(T)
    prev = [e for e in ends(T) if e < T]; v = [comparable(e) for e in prev]; v = [x for x in v if x is not None]
    if known["month"](r[0]) <= prev[-1]: v.pop()  # the last month end already used this figure
    v.append(out["yoy"]); out["z"] = max(-1.2, min(1.2, -(v[-1] - st.fmean(v)) / st.stdev(v)))
    return out
F = [D(2020, 3, 27), D(2021, 1, 1), D(2022, 5, 27)]
s = lambda rows: [[d.isoformat(), v] for d, v in rows]
L = [D(2020, 4, 20), D(2021, 3, 1), D(2022, 5, 27)]
print(json.dumps({"live_at": [d.isoformat() for d in L], "live": [live(d) for d in L], "daily": s(daily), "monthly": s(monthly), "weekly": s(weekly), "quarterly": s(quarterly), "at": [f.isoformat() for f in F],
  "below_zero_18m": [below(f) for f in F], "yoy": [yoy(f) for f in F], "avg_change_3m": [avg3(f) for f in F], "yoy_4w": [claims(f) for f in F],
  "change_13w": [ch13(daily, f, "day", 0) for f in F], "change_13w_pct": [ch13(weekly, f, "week", 1) for f in F],
  "linear_gap": [lin(f) for f in F], "monthly_level": [level(monthly, f, "month", 100) for f in F],
  "z_at": ["2020-04-30", "2021-02-28", "2022-05-31"], "z": [zed(D(2020, 4, 30)), zed(D(2021, 2, 28)), zed(D(2022, 5, 31))],
  "change_12m": [(lambda r: None if not r or (f - r[0]).days > 100 or add(r[0], -12) not in dict(monthly) else r[1] - dict(monthly)[add(r[0], -12)])(newest(monthly, f, "month")) for f in F],
  "weekly_level": [level(weekly, f, "week", 14) for f in F], "quarterly_level": [level(quarterly, f, "quarter", 220) for f in F]}))
