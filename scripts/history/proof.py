"""Yesterday's biggest edges, graded: what the signed-out home page shows as proof. Writes proof/yesterday.json."""
import json, re, subprocess, sys, unicodedata, datetime as dt
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CT = dt.timezone(dt.timedelta(hours=-6))
SITE = {"nba": "Slam", "nhl": "Slapshot", "soccer": "Futbol"}
STAT = {"nba": [("pts+reb+ast", "PRA"), ("pts+reb", "PR"), ("pts+ast", "PA"), ("reb+ast", "RA"), ("pts", "PTS"), ("reb", "REB"), ("ast", "AST"), ("threes", "3PM"), ("steals", "STL"), ("blocks", "BLK")],
        "nhl": [("shots on goal", "S"), ("point", "P"), ("to assist", "A"), ("to score", "G"), ("goal", "G")],
        "soccer": [("goal or assist", "GA"), ("to score", "G"), ("shots on target", "T"), ("to assist", "A"), ("shots", "S")]}


def norm(s):
    return unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower().replace(".", "").strip()


def git(*a):
    return subprocess.run(["git", "-C", str(ROOT), *a], capture_output=True, text=True).stdout


def legs_shown(sp, day):
    """every best bet the board showed for that day, as it last stood before its game started"""
    t0 = dt.datetime.fromisoformat(day + "T06:00:00-06:00")
    out = {}
    for line in reversed([x for x in git("log", "--format=%H %ct", "--since", (t0 - dt.timedelta(days=1)).isoformat(),
                                         "--until", (t0 + dt.timedelta(days=1)).isoformat(), "--", f"{sp}/best.json").split("\n") if x]):
        h, ct = line.split()
        try:
            d = json.loads(git("show", f"{h}:{sp}/best.json"))
        except ValueError:
            continue
        for b in d.get("bets", []):
            l = b["leg"]
            if dt.datetime.fromtimestamp(l["t"] / 1000, CT).date().isoformat() == day and int(ct) * 1000 <= l["t"]:
                out[l["i"]] = l
    return out.values()


def grade(sp, day):
    f = ROOT / sp / "history" / "graded" / f"{day}.json"
    if not f.exists():
        return []
    rows = json.loads(f.read_text())["rows"]
    if sp == "soccer":
        rows = [r for r in rows if r.get("st") != 0]      # only starters count, as the books grade them
    res = []
    for l in legs_shown(sp, day):
        m = re.match(r"(.+?) (Over [\d.]+ .+|\d+\+ .+|to score|to assist|goal or assist)$", l["l"])
        if not m:
            continue
        who, what = m.groups()
        st = next((c for k, c in STAT[sp] if k in what), None)
        x, y = re.search(r"Over ([\d.]+)", what), re.match(r"(\d+)\+", what)
        need = float(x.group(1)) + 0.5 if x else int(y.group(1)) if y else 1
        p = norm(who).split()
        cand = [r for r in rows if norm(r["n"]).split()[-1] == p[-1] and norm(r["n"])[0] == p[0][0]]
        if st is None or not cand or (cand[0].get("act") or {}).get(st) is None:
            continue
        res.append({"l": l["l"], "s": SITE[sp], "g": l.get("g", ""), "p": l["p"], "b": l["b"], "o": l.get("o"), "k": l.get("k"),
                    "hit": cand[0]["act"][st] >= need})
    return res


def main():
    day = sys.argv[1] if len(sys.argv) > 1 else (dt.datetime.now(CT).date() - dt.timedelta(days=1)).isoformat()
    legs = [x for sp in SITE for x in grade(sp, day)]
    if not legs:
        print(f"proof: nothing graded for {day}; keeping the last file")
        return
    # longest prices first, dealt out a sport at a time so every board shows
    by = {}
    seen = set()
    for x in sorted([x for x in legs if x["hit"]], key=lambda x: -x["p"]):
        who = re.match(r"(.+?) (Over |\d+\+ |to |goal )", x["l"])
        who = who.group(1) if who else x["l"]
        if who not in seen:      # one line per player
            seen.add(who)
            by.setdefault(x["s"], []).append(x)
    hits = [q[i] for i in range(max(map(len, by.values()), default=0)) for q in by.values() if i < len(q)]
    out = {"day": day, "n": len(legs), "hit": sum(x["hit"] for x in legs), "hits": [{k: v for k, v in x.items() if k != "hit"} for x in hits]}
    (ROOT / "proof").mkdir(exist_ok=True)
    (ROOT / "proof" / "yesterday.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"proof {day}: {out['hit']} of {len(legs)} hit")


if __name__ == "__main__":
    main()
