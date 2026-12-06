#!/usr/bin/env python3
"""Pull sportsbook odds from PropLine for one of our sports and save them next to its board.

Writes <sport>/odds.json: every event with its game lines (moneyline, spread, total) and the
player props we score, per book. The API key comes from the PROPLINE_KEY environment variable
(a GitHub secret) and is never written anywhere.
usage: odds.py <nhl|nba|nfl|soccer>
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = "https://api.prop-line.com/v1"

GAME = ["h2h", "spreads", "totals"]
# licensed US books and regulated prediction markets only: no offshore books, shown or behind the scenes
SLIP = {"DK", "FD", "FAN", "MGM", "HR"}   # books whose bet slip can be loaded by link; DK/FD/FAN keep PropLine's outcome id, BetMGM and Hard Rock their own
BOOKS = {"draftkings": "DK", "fanduel": "FD", "betmgm": "MGM", "williamhill_us": "CZR", "caesars": "CZR", "bet365": "B365", "circa": "CIR", "fanatics": "FAN",
         "espnbet": "ESPN", "thescorebet": "TSB", "betrivers": "BR", "hardrock": "HR",
         # prediction markets and exchanges: legal in states without sportsbooks, priced in the same odds format
         "kalshi": "KAL", "polymarket_us": "POLY", "polymarket": "POLY", "novig": "NOV", "prophetx": "PX"}
# every other player market PropLine carries: saved to history for grading before any of them has a projection or a tab
EXTRA = {
    "nhl": ["player_first_goal", "goalie_saves", "player_blocked_shots", "player_power_play_points"],
    "nba": ["player_turnovers", "player_double_double", "player_triple_double", "player_first_basket"],
    "nfl": ["player_1st_td", "player_pass_attempts", "player_pass_completions", "player_pass_interceptions",
            "player_rush_attempts", "player_kicking_points", "player_tackles_assists"],
    "soccer": ["first_goal_scorer", "player_2plus_assists", "player_cards", "player_tackles", "player_fouls"],
}
SPORTS = {
    "nhl": (["hockey_nhl"], GAME + ["player_goals", "player_goals_2plus", "player_points", "player_points_1plus", "player_points_2plus", "player_points_3plus",
                                     "player_goals_3plus", "player_assists", "player_shots_on_goal"]),
    "nba": (["basketball_nba"], GAME + ["player_points", "player_rebounds", "player_assists", "player_points_rebounds_assists",
                                       "player_threes", "player_blocks", "player_steals",
                                       "player_points_rebounds", "player_points_assists", "player_rebounds_assists"]),
    "nfl": (["football_nfl"], GAME + ["player_anytime_td", "player_pass_yds", "player_pass_tds", "player_rush_yds",
                                     "player_reception_yds", "player_receptions", "player_2plus_td"]),
    "soccer": (["soccer_epl", "soccer_la_liga", "soccer_serie_a", "soccer_bundesliga", "soccer_ligue_1",
                "soccer_uefa_champions_league", "soccer_uefa_europa_league", "soccer_uefa_conference_league",
                "soccer_mls", "soccer_liga_mx", "soccer_saudi_pro",
                "soccer_championship", "soccer_eredivisie", "soccer_primeira_liga", "soccer_turkey_super_lig", "soccer_scottish_premiership", "soccer_belgium_pro_league", "soccer_a_league", "soccer_fa_cup", "soccer_england_efl_cup", "soccer_spain_copa_del_rey", "soccer_italy_coppa_italia", "soccer_germany_dfb_pokal", "soccer_france_coupe_de_france"],
               ["h2h", "totals", "both_teams_to_score", "draw_no_bet", "double_chance", "spreads",
                "anytime_goal_scorer", "2plus_goals", "player_assists", "goal_or_assist", "player_shots_on_target", "player_shots"]),
}


# each PropLine league -> its FotMob league id on our soccer board
SOCCER_LID = {"soccer_epl": 47, "soccer_la_liga": 87, "soccer_serie_a": 55, "soccer_bundesliga": 54, "soccer_ligue_1": 53,
              "soccer_uefa_champions_league": 42, "soccer_uefa_europa_league": 73, "soccer_uefa_conference_league": 10216,
              "soccer_mls": 130, "soccer_liga_mx": 230, "soccer_saudi_pro": 536,
              "soccer_championship": 48, "soccer_eredivisie": 57, "soccer_primeira_liga": 61, "soccer_turkey_super_lig": 71, "soccer_scottish_premiership": 64, "soccer_belgium_pro_league": 40, "soccer_a_league": 113, "soccer_fa_cup": 132, "soccer_england_efl_cup": 133, "soccer_spain_copa_del_rey": 138, "soccer_italy_coppa_italia": 141, "soccer_germany_dfb_pokal": 209, "soccer_france_coupe_de_france": 134}
CAPPED = False   # set once PropLine says today's request allowance is used up


def get(path, **params):
    global CAPPED
    if CAPPED:
        return None
    params["apiKey"] = os.environ["PROPLINE_KEY"]
    url = f"{API}/{path}?{urllib.parse.urlencode(params)}"
    for i in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "hq-data"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except Exception as e:
            # never echo the url: it carries the key
            print(f"{path}: try {i + 1} failed ({type(e).__name__}: {getattr(e, 'code', '')})", flush=True)
            if getattr(e, "code", None) == 429:
                # out of requests: retrying only spends more, so stop here (and for the rest of this run if it's the daily cap)
                try:
                    CAPPED = "daily" in e.read().decode("utf-8", "replace")
                except Exception:
                    pass
                return None
            time.sleep(3 * (i + 1))
    return None


def implied(a):
    return 100 / (a + 100) if a > 0 else -a / (100 - a)


def drop_outliers(prices, ids):
    """Placeholders, not prices: -25000 or +100000 posted where every other book is nowhere near. With four or more
    books, a price of 10000 or more either way whose chance is under a third, or over three times, the other books'
    middle is dropped. A real price that's just far from the pack stays (it may be a cracked line worth showing); a book
    that's off across a whole market is caught when the board is built."""
    if len(prices) < 4:
        return
    seen = dict(prices)          # judge every price against the same set of books
    for bk, pr in seen.items():
        if abs(pr) < 10000:
            continue
        others = sorted(implied(p) for b, p in seen.items() if b != bk)
        n = len(others)
        mid = others[n // 2] if n % 2 else (others[n // 2 - 1] + others[n // 2]) / 2
        me = implied(pr)
        if me < mid / 3 or me > min(0.99, mid * 3):
            prices.pop(bk, None)
            ids.pop(bk, None)


def slim(ev, key):
    """One event, kept to the books above: market -> [[name, player, point, {book: price}]]."""
    rows, links = {}, {}
    keys = {b.get("key") for b in ev.get("bookmakers") or []}
    for b in ev.get("bookmakers") or []:
        bk = BOOKS.get(b.get("key"))
        # Polymarket US is the app US players use and the one with player props; the global feed only fills in when it's missing
        if not bk:
            continue
        # the app link where a book sends one (ProphetX), else its game page
        if b.get("app_link") or b.get("link"):
            links.setdefault(bk, b.get("app_link") or b.get("link"))
        if b.get("key") == "polymarket" and "polymarket_us" in keys:
            continue
        for m in b.get("markets") or []:
            if m.get("period") not in (None, "", "full_game", "ft") or m.get("team"):
                continue
            for o in m.get("outcomes") or []:
                if o.get("price") is None:
                    continue
                name = o.get("name")
                # prediction markets name a side "Chicago" or "Blackhawks": file it under the full team name like every book
                if m["key"] in ("h2h", "spreads", "draw_no_bet") and o.get("side") in ("home", "away"):
                    name = ev.get("home_team" if o["side"] == "home" else "away_team") or name
                k = (m["key"], name, o.get("description") or "", o.get("point"))
                # even money is +100: some markets send it as -100
                rows.setdefault(k, [{}, {}])[0][bk] = 100 if o["price"] == -100 else o["price"]
                oid = o.get("book_outcome_id") if bk in ("MGM", "HR") else o.get("outcome_id")
                if bk in SLIP and oid:
                    if bk == "MGM":       # BetMGM's slip wants fixture-market-option
                        fx = o.get("book_fixture_id") or b.get("book_event_id")
                        oid = f"{fx}-" + str(oid).replace(":", "-") if fx else None
                    if oid:
                        rows[k][1][bk] = str(oid)
    for prices, ids in rows.values():
        drop_outliers(prices, ids)
    mk = {}
    for (m, name, desc, point), (prices, ids) in rows.items():
        mk.setdefault(m, []).append([name, desc, point, prices, ids])
    def abbr(url):
        m = re.search(r"/([a-z]+)\.png", url or "")
        return m.group(1).upper() if m else None
    return {"id": ev.get("id"), "sk": key, "h": ev.get("home_team"), "a": ev.get("away_team"),
            "hk": abbr(ev.get("home_team_logo_url")), "ak": abbr(ev.get("away_team_logo_url")),
            "t": ev.get("commence_time"), "lk": links, "m": mk}


def main():
    sport = sys.argv[1]
    if not os.environ.get("PROPLINE_KEY"):
        print("PROPLINE_KEY is not set; skipped")
        return
    keys, markets = SPORTS[sport]
    markets = markets + EXTRA[sport]
    if sport == "soccer":
        # only the leagues on today's slate: the rest would spend requests on games we don't show
        board = ROOT / "soccer" / "board.json"
        lids = {g.get("lid") for g in json.loads(board.read_text()).get("games", [])} if board.exists() else None
        if lids:
            keys = [k for k in keys if SOCCER_LID.get(k) in lids]
    events, failed = [], []
    for key in keys:
        data = get(f"sports/{key}/odds", markets=",".join(markets), includeLinks="true", includeBookIds="true")
        if data is None:
            failed.append(key)
            continue
        evs = data if isinstance(data, list) else data.get("events") or data.get("data") or [data]
        for ev in evs:
            if isinstance(ev, dict) and not ev.get("live"):
                events.append(slim(ev, key))
    out = {"fetched": datetime.now(timezone.utc).isoformat(timespec="seconds"), "events": events, "failed": failed}
    (ROOT / sport / "odds.json").write_text(json.dumps(out, separators=(",", ":"), ensure_ascii=False))
    if failed:
        print(f"{sport}: no odds from {', '.join(failed)}; the board keeps its last lines")
    print(f"{sport}: {len(events)} events with odds")
    per = {}
    for ev in events:
        for m, rows in ev["m"].items():
            per[m] = per.get(m, 0) + len(rows)
    print("  outcomes per market:", ", ".join(f"{m} {n}" for m, n in sorted(per.items())))


if __name__ == "__main__":
    main()
