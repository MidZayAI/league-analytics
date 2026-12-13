"""Report card for the projection sources on the waiver wire (site/data/source_card.json).

Every graded game comes from the pre-game log (gameproj_{season}.json: the last numbers before tip-off)
and is compared with what the player scored. All sources are judged on the same games, or the one that
only covers easy games would look best.
  closest   average miss per game, with each source's gap to the best and a 95% range for that gap
            (resampling players, not games: one player's games aren't independent)
  picks     each day, the top 3 free agents by each source out of the same candidates: what they scored
  weeks     average miss by matchup week

Our formula changed on Dec 13, 2026 (log rows with more than 3 numbers hold the new one). Earlier games are re-run
through today's formula with only the games played before that day, so the card grades the model in
use; those re-runs leave out the injured-teammate boost, which wasn't logged.
Games he didn't play don't count: projections are points if he plays.
"""
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gameproj  # noqa: E402
import nba_logs  # noqa: E402
from espn_client import ROOT  # noqa: E402

CURRENT = int(os.environ.get("SEASON", 2027))
OUT = ROOT / "site" / "data" / "source_card.json"
SOURCES = ["blend", "market", "sleeper", "model", "espn", "avg"]
TOP, MIN_POOL = 3, 8   # picks per day, from days with at least this many graded free agents
MIN_GAMES = 100        # fewer graded games than this: not shown
BOOT = 2000


def games(t, pool, today):
    """One row per graded player-game: every source's pre-game number and the actual points."""
    logs = nba_logs.load(CURRENT)
    prev = gameproj.prev_rates(gameproj.CURRENT)
    log = json.loads(gameproj.LOG.read_text(encoding="utf-8")) if gameproj.LOG.exists() else {}
    date_of = {int(s): d.isoformat() for s, d in zip(t["calendar"].sp, t["calendar"].date)}
    owned = {(int(p), date_of.get(int(s))) for p, s in zip(t["daily"].player_id, t["daily"].sp)}
    rostered_to = max((d for _, d in owned if d), default="")  # later days have no rosters yet: can't tell who was free
    week_of = {date_of[sp]: int(c.mp) for c in t["caps"].itertuples() for sp in range(int(c.sp_start), int(c.sp_end) + 1) if sp in date_of}
    rows = []
    for aid, a in logs.items():
        before = []
        for _, day, _, mins, fp in sorted(a["games"], key=lambda g: g[1]):
            if not mins or mins <= 0:
                continue
            row = (log.get(day) or {}).get(str(aid)) if day < today and day <= rostered_to else None
            if row is not None and row[1] is not None and before and gameproj.fresh(row, day):
                free = (int(aid), day) not in owned
                sleeper, mk = row[1], row[2]
                if len(row) > 3:
                    model, blend = row[0], row[3]
                else:
                    model = gameproj.form_fp(before, prev.get(int(aid)))
                    blend = gameproj.blend(gameproj.DEFAULT, model, sleeper, mk)
                    if free and mk is None:
                        blend = gameproj.FA_LINE[0] + gameproj.FA_LINE[1] * blend
                rows.append({"aid": int(aid), "day": day, "mp": week_of.get(day), "free": free, "fp": fp, "blend": blend,
                             "market": mk, "sleeper": sleeper, "model": model,
                             "espn": (pool.get(int(aid)) or {}).get("proj"), "avg": float(np.mean([g[1] for g in before]))})
            before.append((mins, fp))
    d = pd.DataFrame(rows, columns=["aid", "day", "mp", "free", "fp", *SOURCES])
    return d.astype({s: float for s in SOURCES})


def _boot(values, groups, rng):
    """95% range of a mean, resampling whole groups (players or days)."""
    _, ix = np.unique(groups, return_inverse=True)
    s, n = np.bincount(ix, weights=values), np.bincount(ix)
    pick = rng.integers(0, len(s), (BOOT, len(s)))
    return [round(float(x), 2) for x in np.percentile(s[pick].sum(1) / n[pick].sum(1), [2.5, 97.5])]


def closest(d, sources, rng):
    """Average miss per source on the games every one of them covers."""
    d = d.dropna(subset=sources)
    if len(d) < MIN_GAMES:
        return None
    miss = {s: (d.fp - d[s]).abs().to_numpy() for s in sources}
    best = min(sources, key=lambda s: miss[s].mean())
    out = []
    for s in sorted(sources, key=lambda s: (miss[s].mean(), s != best)):  # ranked before rounding: best first
        gap = miss[s] - miss[best]
        ci = [0.0, 0.0] if s == best else _boot(gap, d.aid.to_numpy(), rng)
        out.append({"k": s, "miss": round(float(miss[s].mean()), 2), "rmse": round(float(np.sqrt(((d.fp - d[s]) ** 2).mean())), 2),
                    "tilt": round(float((d.fp - d[s]).mean()), 2), "gap": round(float(gap.mean()), 2), "ci": ci,
                    "tied": s != best and ci[0] <= 0})
    weeks = []
    for mp, g in d.dropna(subset=["mp"]).groupby("mp"):
        if len(g) >= MIN_GAMES:
            weeks.append({"mp": int(mp), "n": len(g), **{s: round(float((g.fp - g[s]).abs().mean()), 2) for s in sources}})
    return {"n": len(d), "players": int(d.aid.nunique()), "rows": out, "weeks": weeks}


def picks(d, sources, rng):
    """Each day's top free agents by each source, from the same candidates: projected vs scored."""
    d = d[d.free].dropna(subset=sources)
    d = d[d.groupby("day").fp.transform("size") >= MIN_POOL]
    if d.day.nunique() < 10:
        return None
    base = float(d.groupby("day").fp.mean().mean())
    got = {s: d.sort_values(s, ascending=False).groupby("day").head(TOP) for s in sources}
    daily = {s: g.groupby("day").fp.mean() for s, g in got.items()}
    best = max(sources, key=lambda s: daily[s].mean())
    out = []
    for s in sorted(sources, key=lambda s: (-daily[s].mean(), s != best)):
        gap = (daily[best] - daily[s]).to_numpy()
        ci = [0.0, 0.0] if s == best else _boot(gap, np.arange(len(gap)), rng)
        out.append({"k": s, "got": round(float(daily[s].mean()), 1), "said": round(float(got[s].groupby("day")[s].mean().mean()), 1),
                    "gap": round(float(gap.mean()), 2), "ci": ci, "tied": s != best and ci[0] <= 0})
    return {"days": int(d.day.nunique()), "top": TOP, "pool": round(len(d) / d.day.nunique(), 1), "base": round(base, 1),
            "rows": out}


def build(t, pool, today):
    d = games(t, pool, today)
    rng = np.random.default_rng(7)  # fixed, so the ranges don't flicker between refreshes
    no_line = [s for s in SOURCES if s != "market"]
    out = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "rebuilt": "2026-12-13",
           "from": d.day.min() if len(d) else None, "to": d.day.max() if len(d) else None}
    for who, g in (("free", d[d.free]), ("all", d)):
        out[who] = {"line": closest(g, SOURCES, rng), "none": closest(g[g.market.isna()], no_line, rng)}
    out["picks"] = picks(d, SOURCES, rng)
    OUT.write_text(json.dumps(out, default=float, separators=(",", ":")), encoding="utf-8")
    c = out["free"]["line"]
    print("source card: " + (f"{c['n']} free-agent games with a line; " + ", ".join(f"{r['k']} {r['miss']}" for r in c["rows"]) if c else "not enough games"))
    return out
