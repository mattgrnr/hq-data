"""Mark who started in soccer days graded before starts were recorded. Only adds "st" to each row; grades stay as they were."""
import json
from pathlib import Path

import grade

ROOT = Path(__file__).resolve().parents[2]
acts = grade.soccer_actuals({"games": {}})          # loads every match on file
idx = grade.soccer_actuals.__defaults__[0]["rows"]
done = 0
for f in sorted((ROOT / "soccer" / "history" / "graded").glob("*.json")):
    d = json.loads(f.read_text())
    n = 0
    for r in d["rows"]:
        a = idx.get(r["g"], {}).get(r["id"])
        if a and "st" not in r:
            r["st"] = a["start"]
            n += 1
    if n:
        f.write_text(json.dumps(d, separators=(",", ":"), ensure_ascii=False))
        done += 1
print(f"tagged {done} days")
