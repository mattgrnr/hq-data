"""Projection calibration: how our projections have lined up with what players actually did, per stat.

Fitted on recent graded nights as actual = a + b * projected (least squares), so it fixes both a board that runs
high or low overall and one whose top projections run too hot and bottom ones too cold. It is measured on the
projection before any earlier correction (each saved game keeps the correction it used), so it can't chase its own
tail; it leans toward no change when there's little to go on. Every board applies it as max(0, a + b * proj).
"""
import json
from pathlib import Path

PRIOR = 1500   # rows' worth of "no change" it is blended with


def fit(hist, stats, before, files=21, lo=0.5, hi=1.1):
    """hist: <sport>/history; stats: {stat on file: key in the board}; before: only files named before this."""
    hist = Path(hist)
    pts = {k: [] for k in stats.values()}
    for f in sorted(p for p in (hist / "graded").glob("*.json") if p.stem < before)[-files:]:
        day = json.loads(f.read_text())
        pf = hist / "picks" / f.name
        games = json.loads(pf.read_text()).get("games", {}) if pf.exists() else {}
        for r in day["rows"]:
            used = (games.get(r["g"]) or {}).get("pcal") or {}
            for s, k in stats.items():
                pj, a = r["pj"].get(s), r["act"].get(s)
                if pj is None or a is None:
                    continue
                c = used.get(k)
                if isinstance(c, (int, float)):
                    pj = pj / c
                elif c:
                    pj = (pj - c[0]) / c[1] if c[1] else pj
                pts[k].append((pj, a))
    out = {}
    for k, xy in pts.items():
        n = len(xy)
        if n < 30:
            continue
        mx = sum(x for x, _ in xy) / n
        my = sum(y for _, y in xy) / n
        vx = sum((x - mx) ** 2 for x, _ in xy)
        if vx <= 0:
            continue
        b = sum((x - mx) * (y - my) for x, y in xy) / vx
        a = my - b * mx
        # blend the fitted line with "no change" by how much data there is, then keep the slope in bounds
        w = n / (n + PRIOR)
        a, b = w * a, w * b + (1 - w)
        if b < lo or b > hi:
            nb = min(hi, max(lo, b))
            a, b = a + (b - nb) * mx, nb   # same answer at the average projection
        out[k] = [round(a, 4), round(b, 4)]
    return out
