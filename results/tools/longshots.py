"""Grade every player-prop price above +1000 from one slate, so long shots that land aren't written off as flukes.

usage: python3 longshots.py <repo> <day> [out.json]
Reads <sport>/history/props/<day>/*.json.gz (every book's price before kickoff) and <sport>/history/graded/<day>.json
(box scores and HQ projections). Each long shot gets: best sportsbook price, best prediction-market price, the
sportsbook's implied chance, HQ's chance (Poisson from HQ's projection, for count stats only) and the result.
Soccer counts starters only. Markets with no box-score stat (first scorer, cards, fouls, saves...) are skipped.
"""
import gzip, json, math, re, sys, unicodedata
from collections import defaultdict
from pathlib import Path

PM = {"POLY", "KAL", "NOV"}
COUNT = {"soccer": {"G", "A", "S", "T", "GA"}, "nhl": {"G", "A", "P", "S"}, "nba": {"3PM", "BLK", "STL"}}
MK = {
    "soccer": {"anytime_goal_scorer": ("G", 1), "2plus_goals": ("G", 2), "player_goals_2plus": ("G", 2),
               "player_shots": ("S", None), "player_shots_on_target": ("T", None), "player_assists": ("A", 1),
               "goal_or_assist": ("GA", 1)},
    "nhl": {"player_goals": ("G", 1), "player_goals_2plus": ("G", 2), "player_goals_3plus": ("G", 3),
            "player_assists": ("A", 1), "player_points": ("P", None), "player_points_1plus": ("P", 1),
            "player_points_2plus": ("P", 2), "player_points_3plus": ("P", 3), "player_shots_on_goal": ("S", None)},
    "nba": {"player_points": ("PTS", None), "player_rebounds": ("REB", None), "player_assists": ("AST", None),
            "player_threes": ("3PM", None), "player_steals": ("STL", None), "player_blocks": ("BLK", None),
            "player_points_rebounds_assists": ("PRA", None), "player_points_rebounds": ("PR", None),
            "player_points_assists": ("PA", None), "player_rebounds_assists": ("RA", None)},
}
LABEL = {"G": "goals", "A": "assists", "S": "shots", "T": "shots on target", "GA": "goals + assists", "P": "points",
         "PTS": "points", "REB": "rebounds", "AST": "assists", "3PM": "threes", "STL": "steals", "BLK": "blocks",
         "PRA": "pts+reb+ast", "PR": "pts+reb", "PA": "pts+ast", "RA": "reb+ast"}


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z ]", "", s.replace("-", " ")).split()


def won(p):
    return p / 100 if p > 0 else 100 / -p


def implied(p):
    return 100 / (p + 100) if p > 0 else -p / (-p + 100)


def pois_atleast(mu, k):
    return 1 - sum(math.exp(-mu) * mu ** i / math.factorial(i) for i in range(k))


def grade(repo, sport, day):
    gf = repo / sport / "history" / "graded" / f"{day}.json"
    pdir = repo / sport / "history" / "props" / day
    if not gf.exists() or not pdir.exists():
        return None
    rows = json.loads(gf.read_text())["rows"]
    full, short = {}, defaultdict(list)
    for r in rows:
        w = norm(r["n"])
        if not w:
            continue
        full[" ".join(w)] = r
        short[(w[0][0], w[-1])].append(r)
    out, seen = [], set()
    for f in sorted(pdir.glob("*.json.gz")):
        g = json.load(gzip.open(f))
        for mk, lst in g["m"].items():
            spec = MK[sport].get(mk)
            if not spec:
                continue
            stat, k = spec
            for name, player, point, books in lst:
                books = {b: p for b, p in books.items() if p is not None}
                if not books or max(books.values()) <= 1000 or name in ("Under", "No"):
                    continue
                m = re.match(r"(\d+)\+", name or "")
                need = int(m.group(1)) if m else (math.floor(point) + 1 if name == "Over" and point is not None else k)
                if need is None:
                    continue
                w = norm(player or "")
                r = full.get(" ".join(w)) or (short[(w[0][0], w[-1])][0] if w and len(short[(w[0][0], w[-1])]) == 1 else None)
                key = (player, stat, need)
                if key in seen:
                    continue
                seen.add(key)
                if r is None or (r.get("act") or {}).get(stat) is None:
                    continue
                if sport == "soccer" and r.get("st") == 0:
                    continue
                sb = {b: p for b, p in books.items() if b not in PM}
                pm = {b: p for b, p in books.items() if b in PM}
                bsb = max(sb.items(), key=lambda x: x[1]) if sb else None
                bpm = max(pm.items(), key=lambda x: x[1]) if pm else None
                mu = (r.get("pj") or {}).get(stat)
                hq = round(pois_atleast(mu, need), 4) if stat in COUNT[sport] and mu is not None else None
                out.append({"who": r["n"], "mk": f"{need}+ {LABEL[stat]}", "stat": stat, "need": need,
                            "act": r["act"][stat], "hit": r["act"][stat] >= need,
                            "sb": list(bsb) if bsb else None, "pm": list(bpm) if bpm else None,
                            "book": round(implied(bsb[1]), 4) if bsb else None, "hq": hq, "all": books})
    return out


def summary(L):
    def tally(sub, side):
        n = len(sub); h = sum(x["hit"] for x in sub)
        u = sum((won(x[side][1]) if x["hit"] else -1) for x in sub)
        return [n, h, round(u, 2)]
    sbl = [x for x in L if x["sb"] and x["sb"][1] > 1000]
    green = [x for x in sbl if x["hq"] is not None and x["hq"] > x["book"]]
    pmo = [x for x in L if x["pm"] and x["pm"][1] > 1000 and not (x["sb"] and x["sb"][1] > 1000)]
    exp_b = sum(x["book"] for x in sbl)
    exp_h = sum(x["hq"] for x in sbl if x["hq"] is not None)
    nh = sum(1 for x in sbl if x["hq"] is not None)
    hhit = sum(x["hit"] for x in sbl if x["hq"] is not None)
    return {"sportsbook": tally(sbl, "sb"), "book_expected": round(exp_b, 1),
            "hq_rated": [nh, hhit, round(exp_h, 1)], "hq_green": tally(green, "sb"),
            "pm_only": tally(pmo, "pm"),
            "hits": sorted([[x["who"], x["mk"], x["sb"], x["pm"], x["hq"]] for x in L if x["hit"]],
                           key=lambda z: -(z[2] or z[3])[1])}


if __name__ == "__main__":
    repo, day = Path(sys.argv[1]), sys.argv[2]
    res = {}
    for sp in ("nba", "nhl", "soccer"):
        L = grade(repo, sp, day)
        if L:
            res[sp] = {"summary": summary(L), "rows": L}
            print(sp, json.dumps(res[sp]["summary"]["sportsbook"]), "expected", res[sp]["summary"]["book_expected"],
                  "hq", res[sp]["summary"]["hq_rated"], "green", res[sp]["summary"]["hq_green"],
                  "pm-only", res[sp]["summary"]["pm_only"])
            for h in res[sp]["summary"]["hits"][:12]:
                print("   hit", h)
    if len(sys.argv) > 3:
        Path(sys.argv[3]).write_text(json.dumps({"date": day, "sports": res}, separators=(",", ":"), ensure_ascii=False))
