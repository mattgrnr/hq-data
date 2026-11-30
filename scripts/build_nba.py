#!/usr/bin/env python3
"""Builds nba/board.json for Slam HQ from public sportsdataverse NBA data, topped up from ESPN."""
import datetime as dt
import io
import json
import os
import re
import time
import urllib.error
import urllib.request
from collections import defaultdict
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent / "history"))
import pcal  # noqa: E402
from zoneinfo import ZoneInfo

import pyarrow.parquet as pq

REL = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba"
ROOT = Path(__file__).resolve().parent.parent / "nba"
OUT = ROOT / "board.json"
LOCAL = os.environ.get("HQ_LOCAL")  # read files from a folder instead of downloading
NO_ESPN = os.environ.get("HQ_NO_ESPN")
REPLAY = os.environ.get("REPLAY") and os.environ.get("TODAY")  # rebuild a past day from games before it
ET = ZoneInfo("America/New_York")

K_ROOKIE = 6    # small samples lean on the league average for the position group; the pull fades fast
K_TEAM = 8      # teams lean on the league average early on
MIN_MPG = 10    # below this a player isn't in the rotation
HIST_SEASONS = 3  # head-to-head history: this many past seasons plus the current one
STATS = ("pts", "reb", "ast", "fg3m", "stl", "blk")
LOGCOLS = ["min", "pts", "reb", "ast", "fg3m", "stl", "blk"]
GROUPS = ("G", "F", "C")


def fetch(path, tries=3):
    if LOCAL:
        p = Path(LOCAL) / path.rsplit("/", 1)[-1]
        return p.read_bytes() if p.exists() else b""
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(f"{REL}/{path}", headers={"User-Agent": "hq-data"})
            with urllib.request.urlopen(req, timeout=300) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return b""
            last = e
        except Exception as e:
            last = e
        time.sleep(10 * (i + 1))
    raise last


def espn(path, tries=2):
    if NO_ESPN:
        return None
    for i in range(tries):
        try:
            req = urllib.request.Request(f"{ESPN}/{path}", headers={"User-Agent": "hq-data"})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read())
        except Exception:
            time.sleep(3 * (i + 1))
    return None


def parquet(path, columns=None):
    data = fetch(path)
    if not data:
        return []
    return pq.read_table(io.BytesIO(data), columns=columns).to_pylist()


def num(v):
    try:
        return float(v) if v not in ("", None) else 0.0
    except (TypeError, ValueError):
        return 0.0


def group(pos):
    pos = (pos or "").upper()
    if pos in ("G", "PG", "SG"):
        return "G"
    if pos == "C":
        return "C"
    return "F"


# ---------- player-game rows ----------

BOX_COLS = ["game_id", "season_type", "game_date", "athlete_id", "athlete_display_name", "athlete_position_abbreviation",
            "team_abbreviation", "minutes", "points", "rebounds", "assists", "three_point_field_goals_made", "steals", "blocks",
            "field_goals_attempted", "free_throws_attempted", "offensive_rebounds", "turnovers", "did_not_play"]


def box_rows(season, teams, types=(2,)):
    out = []
    for r in parquet(f"espn_nba_player_boxscores/player_box_{season}.parquet", BOX_COLS):
        if r["season_type"] not in types or r["did_not_play"] or num(r["minutes"]) <= 0 or r["team_abbreviation"] not in teams:
            continue
        out.append({
            "gid": int(r["game_id"]), "date": str(r["game_date"])[:10], "pid": int(r["athlete_id"]),
            "name": r["athlete_display_name"], "pos": r["athlete_position_abbreviation"], "team": r["team_abbreviation"],
            "min": num(r["minutes"]), "pts": num(r["points"]), "reb": num(r["rebounds"]), "ast": num(r["assists"]),
            "fg3m": num(r["three_point_field_goals_made"]), "stl": num(r["steals"]), "blk": num(r["blocks"]),
            "fga": num(r["field_goals_attempted"]),
            "fta": num(r["free_throws_attempted"]), "oreb": num(r["offensive_rebounds"]), "tov": num(r["turnovers"]),
        })
    return out


def summary_rows(gid, date):
    """Box score for one finished game straight from ESPN, for nights the parquet hasn't caught up on."""
    d = espn(f"summary?event={gid}")
    if not d:
        return []
    try:
        if not d["header"]["competitions"][0]["status"]["type"]["completed"]:
            return []
    except (KeyError, IndexError, TypeError):
        return []
    out = []
    for t in (d.get("boxscore") or {}).get("players") or []:
        tm = t["team"]["abbreviation"]
        st = (t.get("statistics") or [{}])[0]
        keys = st.get("keys") or []
        for a in st.get("athletes") or []:
            if a.get("didNotPlay") or not a.get("stats"):
                continue
            v = dict(zip(keys, a["stats"]))
            mins = num(v.get("minutes"))
            if mins <= 0:
                continue
            fg = str(v.get("fieldGoalsMade-fieldGoalsAttempted", "0-0")).split("-")
            ft = str(v.get("freeThrowsMade-freeThrowsAttempted", "0-0")).split("-")
            tp = str(v.get("threePointFieldGoalsMade-threePointFieldGoalsAttempted", "0-0")).split("-")
            ath = a["athlete"]
            out.append({
                "gid": int(gid), "date": date, "pid": int(ath["id"]), "name": ath["displayName"],
                "pos": (ath.get("position") or {}).get("abbreviation", ""), "team": tm,
                "min": mins, "pts": num(v.get("points")), "reb": num(v.get("rebounds")), "ast": num(v.get("assists")),
                "fg3m": num(tp[0]), "stl": num(v.get("steals")), "blk": num(v.get("blocks")),
                "fga": num(fg[-1]), "fta": num(ft[-1]),
                "oreb": num(v.get("offensiveRebounds")), "tov": num(v.get("turnovers")),
            })
    return out


# ---------- one season of raw totals ----------

def season_totals(rows):
    pl = defaultdict(lambda: {"gp": 0, "min": 0.0, **{s: 0.0 for s in STATS}})
    info, games_of = {}, defaultdict(list)
    tg = defaultdict(lambda: {"poss": 0.0, "min": 0.0, "grp": defaultdict(lambda: defaultdict(float))})
    game_teams = defaultdict(set)

    for r in sorted(rows, key=lambda r: (r["date"], r["gid"])):
        pid, tm, gid = r["pid"], r["team"], r["gid"]
        s = pl[pid]
        s["gp"] += 1
        s["min"] += r["min"]
        for k in STATS:
            s[k] += r[k]
        info[pid] = {"name": r["name"], "pos": group(r["pos"]) if r["pos"] else info.get(pid, {}).get("pos", "F"), "team": tm}
        games_of[pid].append((r["date"], gid, tm, r["min"], r["pts"], r["reb"], r["ast"], r["fg3m"], r["stl"], r["blk"]))
        t = tg[(gid, tm)]
        t["poss"] += r["fga"] + 0.44 * r["fta"] - r["oreb"] + r["tov"]
        t["min"] += r["min"]
        g = t["grp"][group(r["pos"])]
        for k in STATS:
            g[k] += r[k]
        game_teams[gid].add(tm)

    team = defaultdict(lambda: {"gp": 0, "pace": 0.0, "pf": 0.0, "pa": 0.0, "allow": {g: {k: 0.0 for k in STATS} for g in GROUPS}})
    for gid, tms in game_teams.items():
        if len(tms) != 2:
            continue
        a, b = sorted(tms)
        ta, tb = tg[(gid, a)], tg[(gid, b)]
        if ta["min"] <= 0 or tb["min"] <= 0:
            continue
        pace = (ta["poss"] * 240 / ta["min"] + tb["poss"] * 240 / tb["min"]) / 2
        for me, op in ((a, b), (b, a)):
            t = team[me]
            t["gp"] += 1
            t["pace"] += pace
            t["pf"] += sum(tg[(gid, me)]["grp"][g]["pts"] for g in GROUPS)
            t["pa"] += sum(tg[(gid, op)]["grp"][g]["pts"] for g in GROUPS)
            for g in GROUPS:
                for k in STATS:
                    t["allow"][g][k] += tg[(gid, op)]["grp"][g][k]
    return {"pl": pl, "info": info, "games_of": games_of, "team": team}


def prior_profile(season, teams):
    """Season totals from a finished season, cached in the repo since they never change."""
    path = ROOT / f"prior_{season}.json"
    if path.exists():
        cached = json.loads(path.read_text())
        if all("stl" in t["allow"]["G"] for t in cached["team"].values()):
            return cached
    t = season_totals(box_rows(season, teams))
    if not t["pl"]:
        return {"pl": {}, "team": {}}
    out = {
        "pl": {str(pid): {**{k: round(v, 1) for k, v in s.items()}, "pos": t["info"][pid]["pos"], "team": t["info"][pid]["team"],
                               "name": t["info"][pid]["name"]}
               for pid, s in t["pl"].items() if s["gp"]},
        "team": {tm: {"gp": s["gp"], "pace": round(s["pace"], 1),
                      "allow": {g: {k: round(v, 1) for k, v in s["allow"][g].items()} for g in GROUPS}}
                 for tm, s in t["team"].items()},
    }
    ROOT.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, separators=(",", ":")))
    return out


# ---------- board ----------

CAL_STATS = {"PTS": "pts", "REB": "reb", "AST": "ast", "3PM": "fg3m", "STL": "stl", "BLK": "blk"}
CAL_DAYS, CAL_PRIOR = 21, 400


def calibration(today):
    """How far our projections have run from what players actually did, per stat, over the last three weeks of graded nights:
    actual / projected, measured on the projection before any earlier correction, so it can't chase its own tail.
    Pulled toward 1 when there's little to go on, and kept between 0.8 and 1.1."""
    hist = ROOT / "history"
    act, raw, n = defaultdict(float), defaultdict(float), defaultdict(int)
    for f in sorted((hist / "graded").glob("*.json")):
        if not f.stem[:10] < today.isoformat() or f.stem[:10] < (today - dt.timedelta(days=CAL_DAYS)).isoformat():
            continue
        day = json.loads(f.read_text())
        pf = hist / "picks" / f.name
        games = json.loads(pf.read_text()).get("games", {}) if pf.exists() else {}
        for r in day["rows"]:
            used = (games.get(r["g"]) or {}).get("pcal") or {}
            for s, k in (("STL", "stl"), ("BLK", "blk")):   # the rest are fitted as lines by pcal.fit below
                pj, a = r["pj"].get(s), r["act"].get(s)
                if pj and a is not None:
                    act[k] += a
                    raw[k] += pj / (used.get(k) or 1)
                    n[k] += 1
    out = {}
    for k in ("stl", "blk"):   # rare stats: a plain scale holds up better than a fitted line
        if raw[k] > 0:
            w = n[k] / (n[k] + CAL_PRIOR)
            out[k] = round(min(1.1, max(0.8, 1 + w * (act[k] / raw[k] - 1))), 3)
    lines = pcal.fit(hist, {s: k for s, k in CAL_STATS.items() if k not in ("stl", "blk")}, today.isoformat(), files=CAL_DAYS)
    return {**lines, **out}


def main():
    now = dt.datetime.now(ET)
    today = dt.date.fromisoformat(os.environ["TODAY"]) if os.environ.get("TODAY") else now.date()
    season = today.year + 1 if today.month >= 8 else today.year

    sched = [g for g in parquet(f"espn_nba_schedules/nba_schedule_{season}.parquet") if g["season_type"] == 2]
    nba = {g["home_abbreviation"] for g in sched} | {g["away_abbreviation"] for g in sched}
    nba.discard("TBD")   # the 30 real teams; keeps All-Star and other exhibition sides out
    prior = {"pl": {}, "team": {}}   # this season only
    slate = sorted((g for g in sched if str(g["game_date"])[:10] == today.isoformat()),
                   key=lambda g: (g["start_date"], g["home_abbreviation"]))

    # this season: the parquet, plus any finished game it hasn't picked up yet
    rows = box_rows(season, nba)
    if REPLAY:
        rows = [r for r in rows if r["date"] < REPLAY]
    have = {r["gid"] for r in rows}
    for g in sched:
        d = str(g["game_date"])[:10]
        if d < today.isoformat() and int(g["game_id"]) not in have:
            rows += summary_rows(int(g["game_id"]), d)
    cur = season_totals(rows)
    pl, info, team = cur["pl"], cur["info"], cur["team"]

    # league baselines from last season and this one together
    star, nstar = defaultdict(float), 0
    by_group = {g: defaultdict(float) for g in GROUPS}
    for src in (prior["pl"].values(), [{**s, "pos": info[pid]["pos"]} for pid, s in pl.items()]):
        for s in src:
            for k in ("gp", "min", *STATS):
                by_group[s["pos"]][k] += s[k]
            if s["gp"] >= 10 and s["min"] / s["gp"] >= 30:
                nstar += s["gp"]
                for k in ("min", *STATS):
                    star[k] += s[k]
    tt = {"gp": 0, "pace": 0.0, "allow": {g: defaultdict(float) for g in GROUPS}}
    for src in (prior["team"].values(), team.values()):
        for t in src:
            tt["gp"] += t["gp"]
            tt["pace"] += t["pace"]
            for g in GROUPS:
                for k in STATS:
                    tt["allow"][g][k] += t["allow"][g][k]
    lg = {
        "pace": tt["pace"] / tt["gp"],
        "star": {k: star[k] / nstar for k in ("min", *STATS)},
        "allow": {g: {k: tt["allow"][g][k] / tt["gp"] for k in STATS} for g in GROUPS},
    }
    lg["star"]["pra"] = lg["star"]["pts"] + lg["star"]["reb"] + lg["star"]["ast"]

    # tonight's rosters, with ESPN's injury status; fall back to whoever played for the team last
    playing = {}
    for g in slate:
        playing[g["home_abbreviation"]] = g["home_id"]
        playing[g["away_abbreviation"]] = g["away_id"]
    roster = {}
    for tm, tid in playing.items():
        d = espn(f"teams/{tid}/roster")
        if not d or not d.get("athletes"):
            continue
        for a in d["athletes"]:
            inj = (a.get("injuries") or [{}])[0].get("status", "") if a.get("injuries") else ""
            roster[int(a["id"])] = {"team": tm, "name": a.get("displayName"), "pos": group((a.get("position") or {}).get("abbreviation")),
                                    "inj": inj}
    rostered = {r["team"] for r in roster.values()}
    for pid, i in info.items():
        if pid not in roster and i["team"] in playing and i["team"] not in rostered:
            roster[pid] = {"team": i["team"], "name": i["name"], "pos": i["pos"], "inj": ""}
    for spid, s in prior["pl"].items():
        pid = int(spid)
        if pid not in roster and pid not in info and s["team"] in playing and s["team"] not in rostered:
            roster[pid] = {"team": s["team"], "name": s["name"], "pos": s["pos"], "inj": ""}

    players = []
    for pid, ro in roster.items():
        c = pl.get(pid, {"gp": 0, "min": 0.0, **{s: 0.0 for s in STATS}})
        pos = info.get(pid, {}).get("pos") or ro["pos"] or "F"
        if c["gp"]:
            k = K_ROOKIE * 5 / (5 + c["gp"])   # the pull fades as his own games pile up
            b = by_group[pos]
            base = {f: b[f] / b["gp"] for f in ("min", *STATS)}
            km = 3 * 5 / (5 + c["gp"])
            mpg = (c["min"] + km * 18) / (c["gp"] + km)
        else:
            continue
        if mpg < MIN_MPG:
            continue
        rate = {f: round((c[f] + k * base[f]) / (c["min"] + k * base["min"]), 4) for f in STATS}
        played = cur["games_of"].get(pid, [])
        gl = played[-5:]
        n5 = len(gl)
        p = {
            "id": pid, "name": ro["name"] or info.get(pid, {}).get("name", ""), "pos": pos, "team": ro["team"],
            "mpg": round(mpg, 1), "r": rate, "sg": c["gp"], "w": round(c["gp"] / (c["gp"] + k), 2),
            "s": {f: round(c[f], 1) for f in ("min", *STATS)},
            "l5": {"n": n5, **{f: round(sum(x[j] for x in gl) / n5, 1) for f, j in (("min", 3), ("pts", 4), ("reb", 5), ("ast", 6), ("fg3m", 7), ("stl", 8), ("blk", 9))}} if n5 else None,
            "last5": [[x[0], x[2], round(x[3]), *[int(v) for v in x[4:]]] for x in reversed(gl)],   # team for now; swapped for the opponent below
            "last": played[-1][0] if played else "",
            "inj": ro["inj"],
        }
        if not p["name"]:
            continue
        players.append(p)

    # head to head: every game each player has logged against tonight's opponent
    opp_of = {}
    for g in slate:
        opp_of[g["home_abbreviation"]] = g["away_abbreviation"]
        opp_of[g["away_abbreviation"]] = g["home_abbreviation"]
    want = {p["id"]: opp_of.get(p["team"]) for p in players}
    hist = list(rows)
    for s in range(season - HIST_SEASONS, season):
        hist += box_rows(s, nba, types=(2, 3, 5))
    sides = defaultdict(set)
    for r in hist:
        sides[r["gid"]].add(r["team"])
    for p in players:
        for x in p["last5"]:
            gid = next((y[1] for y in cur["games_of"][p["id"]] if y[0] == x[0]), None)
            x[1] = next((o for o in sides.get(gid, ()) if o != x[1]), "")
    h2h = defaultdict(lambda: {"gp": 0, **{k: 0.0 for k in STATS}})
    vsg = defaultdict(list)
    for r in hist:
        opp = want.get(r["pid"])
        if opp and opp in sides[r["gid"]] and r["team"] != opp:
            h = h2h[r["pid"]]
            h["gp"] += 1
            for k in STATS:
                h[k] += r[k]
            vsg[r["pid"]].append([r["date"], round(r["min"]), *[int(r[k]) for k in LOGCOLS[1:]]])
    for p in players:
        h = h2h.get(p["id"])
        p["vs"] = {"opp": want[p["id"]], "gp": h["gp"], **{k: round(h[k] / h["gp"], 1) for k in STATS}} \
            if h else {"opp": want[p["id"]], "gp": 0}
        p["vs"]["g"] = sorted(vsg.get(p["id"], []), reverse=True)

    teams = {}
    tot_gp = sum(t["gp"] for t in team.values())
    lg_ppg = sum(t.get("pf", 0) for t in team.values()) / tot_gp if tot_gp else 115.0
    for tm in sorted(set(team) | set(prior["team"])):
        c, pr = team.get(tm), prior["team"].get(tm)
        cg = c["gp"] if c else 0
        pace_base = pr["pace"] / pr["gp"] if pr and pr["gp"] else lg["pace"]
        out = {"gp": cg, "pace": round(((c["pace"] if c else 0) + K_TEAM * pace_base) / (cg + K_TEAM), 2), "allow": {}}
        # points scored and allowed per game, pulled toward the league average early on (for the game projections)
        for f in ("pf", "pa"):
            out[f] = round(((c.get(f, 0) if c else 0) + K_TEAM * lg_ppg) / (cg + K_TEAM), 2)
        for g in GROUPS:
            out["allow"][g] = {}
            for k in STATS:
                base = pr["allow"][g][k] / pr["gp"] if pr and pr["gp"] else lg["allow"][g][k]
                out["allow"][g][k] = round(((c["allow"][g][k] if c else 0) + K_TEAM * base) / (cg + K_TEAM), 2)
        teams[tm] = out

    games = []
    for g in slate:
        t = dt.datetime.fromisoformat(g["start_date"].replace("Z", "+00:00"))
        games.append({
            "id": int(g["game_id"]), "away": g["away_abbreviation"], "home": g["home_abbreviation"],
            "start": t.strftime("%Y-%m-%dT%H:%MZ"), "gametime": t.astimezone(ET).strftime("%H:%M"),
            "final": bool(g["status_type_completed"]),
        })

    payload = {
        "pcal": calibration(today),
        "season": f"{season - 1}-{str(season)[2:]}",
        "date": today.isoformat(),
        "label": today.strftime("%a %b ") + str(today.day),
        "lg": {"pace": round(lg["pace"], 2), "star": {k: round(v, 3) for k, v in lg["star"].items()},
               "allow": {g: {k: round(v, 3) for k, v in lg["allow"][g].items()} for g in GROUPS}},
        "players": sorted(players, key=lambda p: (p["team"], p["pos"], p["name"])),
        "teams": teams,
        "games": games,
        "logcols": LOGCOLS,
    }

    out = ROOT / "replay" / f"{today.isoformat()}.json" if REPLAY else Path(os.environ["BOARD_OUT"]) if os.environ.get("BOARD_OUT") else OUT   # BOARD_OUT: tomorrow's board
    if out.exists():
        old = json.loads(out.read_text())
        old.pop("built", None)
        for g in old.get("games", []):
            g.pop("proj", None)   # game projections are added afterward by build_games.py
        if old == json.loads(json.dumps(payload)):
            print("no change")
            return

    payload = {"built": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), **payload}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, separators=(",", ":")))
    print(f"{payload['label']}: {len(players)} players, {len(games)} games, {out.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
