"""Expected values for web_test/cycle-risk.test.mjs. Run: python3 web_test/expected/cycle-risk.py > web_test/expected/cycle-risk.json"""
import calendar, json, random
random.seed(4)
M = [(1985 + i // 12, i % 12 + 1) for i in range(300) if i not in (77, 78)]  # two months missing
x, V = 0.2, {}
for m in M: x = 0.9 * x + random.gauss(0.02, 0.25); V[m] = x
R = {(1984 + i // 12, i % 12 + 1): int(random.random() < 0.2) for i in range(300)}  # ends a year early
back = lambda y, m: (y, m - 6) if m > 6 else (y - 1, m + 6)
name = {(1, 1): "Expansion", (1, 0): "Slowdown", (0, 0): "Contraction", (0, 1): "Recovery"}
P = [(m, name[(int(V[m] >= 0), int(V[m] > V[back(*m)]))]) for m in M if back(*m) in V]
rec = [V[m] < 0 for m in M if R.get(m) == 1]; exp = [V[m] >= 0 for m in M if R.get(m) == 0]
dec = {}
for i, (m, p) in enumerate(P):
    d = dec.setdefault(f"{m[0] // 10}0s", [0, 0]); d[0] += 1; d[1] += i > 0 and P[i - 1][1] != p
iso = lambda m, d=None: f"{m[0]}-{m[1]:02d}-{d or calendar.monthrange(*m)[1]:02d}"
print(json.dumps({"score": {"dates": [iso(m) for m in M], "values": [V[m] for m in M]}, "usrec": {"dates": [iso(m, 1) for m in R], "values": list(R.values())},
  "phases": [[iso(m), p] for m, p in P], "recession": [len(rec), 100 * sum(rec) / len(rec)], "expansion": [len(exp), 100 * sum(exp) / len(exp)], "decades": [[k, *v] for k, v in dec.items()]}))
