"""Every player-prop line the books post, saved before each game starts, so any market can be graded later.

usage: archive_props.py <nhl|nba|nfl|soccer>
Reads <sport>/odds.json and keeps the latest pre-game prices in <sport>/history/props/<day>.json.gz,
one entry per game: {"h", "a", "t", "m": {market: [[name, player, point, {book: price}]]}}.
Game lines are saved separately (history/lines), so only player markets go here.
"""
import gzip
import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent.parent
GAME = {"h2h", "spreads", "totals", "both_teams_to_score", "draw_no_bet", "double_chance"}
CT = ZoneInfo("America/Chicago")


def main():
    sport = sys.argv[1]
    f = ROOT / sport / "odds.json"
    if not f.exists():
        return
    now = datetime.now(timezone.utc)
    days = {}
    for ev in json.loads(f.read_text()).get("events", []):
        try:
            t = datetime.fromisoformat(str(ev.get("t")).replace("Z", "+00:00"))
        except ValueError:
            continue
        if t <= now:
            continue      # once a game starts its saved lines are the closing ones
        m = {k: [r[:4] for r in rows] for k, rows in ev.get("m", {}).items() if k not in GAME}
        if m:
            days.setdefault(t.astimezone(CT).date().isoformat(), {})[str(ev["id"])] = {"h": ev.get("h"), "a": ev.get("a"), "t": ev.get("t"), "m": m}
    out = ROOT / sport / "history" / "props"
    out.mkdir(parents=True, exist_ok=True)
    for day, evs in days.items():
        p = out / f"{day}.json.gz"
        old = json.loads(gzip.decompress(p.read_bytes())) if p.exists() else {}
        new = {**old, **evs}
        if new == old:
            continue
        p.write_bytes(gzip.compress(json.dumps(new, separators=(",", ":"), ensure_ascii=False, sort_keys=True).encode(), mtime=0))
        n = sum(len(r) for e in evs.values() for r in e["m"].values())
        print(f"{sport} {day}: {len(evs)} games, {n} lines saved, {p.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
