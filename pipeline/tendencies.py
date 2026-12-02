"""Teams page > Manager tendencies: how each owner runs a team, every season, with league averages.

Activity: waiver/FA adds per week, share of adds kept 2+ weeks, trades per season.
Reaction: ESPN's injury status isn't stored historically, so a "player went down" event is the first of
2+ straight NBA team games a top-8 scorer (on that team) missed while rostered; reaction = days to the
team's next add (none within 14 days = no move).
Draft habits: share of own picks cut within 4 weeks of opening night, share of counted points from picks.
Reads site/data/draft.json + trade_history.json (written earlier in the refresh) and the tidy daily rows.
"""
from __future__ import annotations

import json
import statistics as st
from datetime import date, timedelta

from espn_client import ROOT
from normalize import load_season

SITE_DATA = ROOT / "site" / "data"
REACT_CAP = 14


def _d(s):
    return date.fromisoformat(s) if s else None


def _read(name):
    p = SITE_DATA / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def _events(season, adds_by_team, start, end):
    """Per team: list of reaction days (None = no move within REACT_CAP) to top-8 scorers going down."""
    t = load_season(season)
    d, pg = t["daily"], t["pro_games"]
    if d.empty:
        return {}
    cal = dict(zip(t["calendar"].sp.astype(int), t["calendar"].date.astype(str)))
    out = {}
    for tid, g in d.groupby("team_id"):
        top = g[g.counted.astype(bool)].groupby("player_id").pts.sum().sort_values(ascending=False).index[:8]
        starts = []
        for pid in top:
            r = g[g.player_id == pid].sort_values("sp")
            sched = [(int(sp), gp == 0) for sp, pro, gp in zip(r.sp, r.pro, r.gp) if int(sp) in pg.get(int(pro), ())]
            for i in range(1, len(sched)):
                prev_missed = i >= 2 and sched[i - 2][1]
                if sched[i - 1][1] and sched[i][1] and not prev_missed:
                    day = _d(cal.get(sched[i - 1][0]))
                    if day and start <= day <= end - timedelta(days=3):
                        starts.append(day)
        starts.sort()
        kept = []
        for day in starts:  # one event per team per 3 days (two stars going down together = one decision)
            if not kept or (day - kept[-1]).days > 3:
                kept.append(day)
        adds = sorted(adds_by_team.get(int(tid), []))
        res = []
        for day in kept:
            nxt = next((a for a in adds if a >= day), None)
            lag = (nxt - day).days if nxt else None
            res.append(lag if lag is not None and lag <= REACT_CAP else None)
        out[int(tid)] = res
    return out


def _summ(x):
    """Ratios from summed counts, so career rows weight every season by its size."""
    r = x["react"]
    hit = [v for v in r if v is not None]
    return {
        "seasons": x["n"], "weeks": x["weeks"], "adds": x["adds"],
        "adds_pw": round(x["adds"] / x["weeks"], 2) if x["weeks"] else None,
        "kept": round(x["kept"] / x["kept_n"], 3) if x["kept_n"] else None,
        "trades": x["trades"], "trades_ps": round(x["trades"] / x["n"], 2) if x["n"] else None,
        "react_n": len(r), "react_days": round(st.median(hit), 1) if hit else None,
        "react_fast": round(sum(1 for v in hit if v <= 3) / len(r), 3) if r else None,
        "react_none": round(sum(1 for v in r if v is None) / len(r), 3) if r else None,
        "cut": round(x["cut"] / x["picks"], 3) if x["picks"] else None,
        "draft_share": round(x["draft_pts"] / x["pts"], 3) if x["pts"] else None,
    }


def _blank():
    return {"n": 0, "weeks": 0, "adds": 0, "kept": 0, "kept_n": 0, "trades": 0, "react": [], "cut": 0, "picks": 0, "draft_pts": 0.0, "pts": 0.0}


def _merge(a, b):
    for k, v in b.items():
        a[k] = a[k] + v
    return a


def build():
    D, T = _read("draft.json"), _read("trade_history.json")
    if not D:
        print("tendencies skipped: no draft.json")
        return
    trades = {}
    for tr in (T or {}).get("trades", []):
        for side in tr.get("teams", []):
            k = (str(tr["season"]), side.get("owner_id"))
            trades[k] = trades.get(k, 0) + 1
    raw = {}  # (season, owner) -> counts
    for s, S in sorted(D["seasons"].items()):
        owners = {int(k): v for k, v in (S.get("owners") or {}).items()}
        win = S.get("window") or []
        weeks = S.get("weeks_done") or 0
        if len(win) < 2 or not weeks or not owners:
            continue
        start, end = _d(win[0]), _d(win[1])
        adds_by_team = {}
        for a in S.get("adds", []):
            if not a.get("preseason") and a.get("added"):
                adds_by_team.setdefault(int(a["team_id"]), []).append(_d(a["added"]))
        try:
            react = _events(int(s), adds_by_team, start, end)
        except Exception as e:  # missing tidy data: skip reaction for this season
            print(f"tendencies: reaction skipped for {s}: {e}")
            react = {}
        build_by = {int(b["team_id"]): b for b in (S.get("build") or [])}
        for tid, oid in owners.items():
            x = _blank()
            x["n"], x["weeks"] = 1, weeks
            mine = [a for a in S.get("adds", []) if int(a["team_id"]) == tid and not a.get("preseason")]
            x["adds"] = len(mine)
            for a in mine:
                ad, dr = _d(a["added"]), _d(a.get("dropped"))
                if dr is not None:
                    x["kept_n"] += 1
                    x["kept"] += (dr - ad).days >= 14
                elif (end - ad).days >= 14 or S.get("complete"):
                    x["kept_n"] += 1
                    x["kept"] += 1
            x["trades"] = trades.get((s, oid), 0)
            x["react"] = react.get(tid, [])
            picks = [p for p in S.get("picks", []) if int(p["team_id"]) == tid]
            x["picks"] = len(picks)
            x["cut"] = sum(1 for p in picks if p.get("status") == "dropped" and p.get("left") and (_d(p["left"]) - start).days <= 28)
            b = build_by.get(tid) or {}
            by = b.get("by") or {}
            x["draft_pts"] = float((by.get("draft") or {}).get("pts") or 0)
            x["pts"] = float(b.get("pts") or 0)
            raw[(s, oid)] = x
    seasons, career, league = {}, {}, {}
    for (s, oid), x in raw.items():
        seasons.setdefault(s, {})[oid] = _summ(x)
        career[oid] = _merge(career.get(oid) or _blank(), x)
        league[s] = _merge(league.get(s) or _blank(), x)
        league["all"] = _merge(league.get("all") or _blank(), x)
    out = {
        "seasons": seasons,
        "career": {o: _summ(x) for o, x in career.items()},
        "league": {k: _summ(x) for k, x in league.items()},
        "react_cap": REACT_CAP,
    }
    (SITE_DATA / "tendencies.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"tendencies: {len(career)} owners, {len(seasons)} seasons")


if __name__ == "__main__":
    build()
