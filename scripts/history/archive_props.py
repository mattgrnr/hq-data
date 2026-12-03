"""Every player-prop line the books post, saved before each game starts, so any market can be graded later.

usage: archive_props.py <nhl|nba|nfl|soccer>
Reads <sport>/odds.json and saves each game once, in the last hours before it starts, to
<sport>/history/props/<day>/<game>.json.gz: {"h", "a", "t", "m": {market: [[name, player, point, {book: price}]]}}.
A game is written again only if a later run sees more lines for it, so the history grows by about one file per game.
Game lines are saved separately (history/lines), so only player markets go here.
"""
import gzip
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent.parent
GAME = {"h2h", "spreads", "totals", "both_teams_to_score", "draw_no_bet", "double_chance"}
CT = ZoneInfo("America/Chicago")
WINDOW = timedelta(hours=6)     # close enough to kickoff that the prices are near their closing ones


def main():
    sport = sys.argv[1]
    f = ROOT / sport / "odds.json"
    if not f.exists():
        return
    now = datetime.now(timezone.utc)
    for ev in json.loads(f.read_text()).get("events", []):
        try:
            t = datetime.fromisoformat(str(ev.get("t")).replace("Z", "+00:00"))
        except ValueError:
            continue
        if not now < t <= now + WINDOW:
            continue
        m = {k: [r[:4] for r in rows] for k, rows in ev.get("m", {}).items() if k not in GAME}
        n = sum(len(r) for r in m.values())
        if not n:
            continue
        p = ROOT / sport / "history" / "props" / t.astimezone(CT).date().isoformat() / f"{ev['id']}.json.gz"
        if p.exists() and json.loads(gzip.decompress(p.read_bytes())).get("n", 0) >= n:
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        doc = {"h": ev.get("h"), "a": ev.get("a"), "t": ev.get("t"), "saved": now.isoformat(timespec="seconds"), "n": n, "m": m}
        p.write_bytes(gzip.compress(json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode(), mtime=0))
        print(f"{sport}: {ev.get('a')} at {ev.get('h')}: {n} lines saved ({p.stat().st_size // 1024} KB)")

if __name__ == "__main__":
    main()
