"""Waiver wire: the best free agents for the games still to come, in the league's scoring.

Every upcoming NBA game (not yet started) in the rest of this matchup week and next week is valued
with the shared per-game projection (gameproj.py: our model, Sleeper's game projection and DraftKings
player props when posted), times the chance he plays.
Ranked by projected points per game played (the weekly games cap makes per-game quality what matters).
Writes site/data/waivers.json; the first run of each week also stores a snapshot in
data/history/waivers_{season}.json so the rankings can be checked against what happened.
"""
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import longterm  # noqa: E402
from espn_client import ROOT  # noqa: E402

CURRENT = int(os.environ.get("SEASON", 2027))
OUT = ROOT / "site" / "data" / "waivers.json"
SNAP = ROOT / "data" / "history" / f"waivers_{CURRENT}.json"
CANDIDATES = 200   # free agents scored (by projection / season average)
SHOWN = 60
SNAP_ROWS = 120    # kept in the weekly snapshot: deep enough for every source to have its own top 10
SRC_SHOWN = 30     # best by each single source, for the page's source switch
STASH_SHOWN = 10
LONG_SHOWN = 60
MIN_PLAYS = 1.0   # expected games played in the window to be ranked normally
AVAILABLE_SHARE = 0.7  # expected to play this share of the games a healthy player would, or he's listed as a stash
IR_SLOT = 13


def windows(t, mp, sp_now):
    caps = t["caps"].set_index("mp")
    weeks = {"this": list(range(sp_now, int(caps.loc[mp].sp_end) + 1))}
    if mp + 1 in caps.index:
        weeks["next"] = list(range(int(caps.loc[mp + 1].sp_start), int(caps.loc[mp + 1].sp_end) + 1))
    return weeks


SOURCES = ("model", "sleeper", "market")  # the per-game sources behind the blend


def _mean(v):
    return round(sum(v) / len(v), 1) if v else None


def score(proj, aid, p, weeks, t, sp_now, starts, now, record=False):
    """One player's games still to come: per window (today / this / next week / both) the blend's
    {games, plays, pts, fpg} and each source's own average per game (src), plus the overall numbers.
    "lines" = how many of those games have a betting line (books post about a day ahead)."""
    pro = p.get("pro")
    rows = []  # (week, scoring period, projection)
    for wk, sps in weeks.items():
        for sp in sps:
            if pro not in t["pro_games"].get(sp, ()) or (sp == sp_now and starts.get((pro, sp), 0) <= now):
                continue
            rows.append((wk, sp, proj.game(aid, pro, sp, record=record)))

    def window(games):
        # with a weekly games cap, a pickup's value is points per game played, not total volume
        pts, plays = sum(g["p"] * g["fp"] for g in games), sum(g["p"] for g in games)
        vals = {k: [g["parts"][k] for g in games if g["parts"][k] is not None] for k in SOURCES}
        return {"games": len(games), "plays": round(plays, 1), "pts": round(pts, 1),
                "fpg": round(pts / plays, 1) if plays > 0.05 else None,
                "src": {k: _mean(v) for k, v in vals.items()}, "lines": len(vals["market"])}

    out = {"mu": round(proj.model(aid), 1)}
    for wk in weeks:
        out[wk] = window([g for w, _, g in rows if w == wk])
    out["today"] = window([g for _, sp, g in rows if sp == sp_now])
    out["both"] = window([g for _, _, g in rows])
    out["fpg"], out["plays"] = out["both"]["fpg"], out["both"]["plays"]
    healthy = sum(g["healthy"] for _, _, g in rows)
    out["share"] = round(sum(g["p"] for _, _, g in rows) / healthy, 2) if healthy else 0.0  # of the games he'd play if healthy
    out["sleeper"], out["market"] = out["both"]["src"]["sleeper"], out["both"]["src"]["market"]
    best = max((g for _, _, g in rows), key=lambda g: g["boost"], default=None)
    big = best is not None and best["boost"] >= 0.5
    out["boost"], out["why"] = (round(best["boost"], 1), best["why"]) if big else (None, None)
    return out


def shown(rows):
    """The players the page needs: the best by our blend, plus the best by each single source in each
    window, so switching the source re-ranks a full list."""
    ok = [r for r in rows if not r["stash"]]
    keep = {r["id"] for r in ok[:SHOWN]}
    for wk in ("today", "this", "next", "both"):
        for get in [lambda r: r[wk]["fpg"]] + [lambda r, k=k: r[wk]["src"][k] for k in SOURCES]:
            have = [r for r in ok if wk in r and r[wk]["games"] and get(r) is not None]
            keep |= {r["id"] for r in sorted(have, key=get, reverse=True)[:SRC_SHOWN]}
    for k in ("espn", "avg"):
        keep |= {r["id"] for r in sorted((r for r in ok if r[k] is not None), key=lambda r: -r[k])[:SRC_SHOWN]}
    return [r for r in ok if r["id"] in keep] + [r for r in rows if r["stash"]][:STASH_SHOWN]


def build(pool, abbrev, proj, t, mp, sp_now, starts, now, roster, lt=None):
    dates = proj.dates
    weeks = windows(t, mp, sp_now)
    sleeper_inj, match = proj.sleeper_inj, proj.match
    rostered = {e["playerId"]: (tm["id"], e.get("lineupSlotId")) for tm in roster["teams"] for e in tm["roster"]["entries"]}

    free = [(a, p) for a, p in pool.items() if p.get("on_team", 0) == 0 and a not in rostered and p.get("pro")]
    free.sort(key=lambda x: -max(proj.mu(x[0]), x[1].get("sl") or 0, x[1].get("avg") or 0, x[1].get("l15") or 0))
    # long-term: rest-of-season FP/g + upside (longterm.py), for everyone who has played this season
    if lt is None:
        try:
            lt = longterm.live(dates[sp_now].isoformat(), proj.avail.long_feed(dates[sp_now].isoformat()), proj.avail.state.evidence)
        except Exception as e:  # never lose the weekly list over the long-term view
            print(f"longterm skipped: {e}")
            lt = {}

    def row(aid, p):
        s = score(proj, aid, p, weeks, t, sp_now, starts, now)
        tot = sum(s.get(w, {}).get("pts", 0) for w in weeks)
        return {"id": aid, "name": p["name"], "team": abbrev.get(p["pro"], "").upper(), "pos": p.get("pos"),
                "inj": None if p.get("inj") in (None, "ACTIVE") else p["inj"], "sleeper_inj": sleeper_inj.get(aid),
                "status": p.get("status"), "owned": p.get("owned"), "owned_chg": p.get("owned_chg"),
                "espn": round(p["proj"], 1) if p.get("proj") else None,
                "avg": round(p["avg"], 1) if p.get("avg") else None, "n": int(p.get("n") or 0),
                "l15": round(p["l15"], 1) if p.get("l15") else None,
                "outlook": p.get("outlook"), "min": round(p["min"], 0) if p.get("min") else None, "total": round(tot, 1), "lt": lt.get(aid), **s}

    rows = [row(aid, p) for aid, p in free[:CANDIDATES]]
    # rank by projected points per game played; injured stash candidates (likely to miss many of their
    # games in the window) come after everyone who should actually be playing
    for r in rows:
        r["stash"] = r["plays"] < MIN_PLAYS or r["share"] < AVAILABLE_SHARE
    rows.sort(key=lambda r: (r["stash"], -(r["fpg"] or 0)))

    # each league team's weakest healthy players (lowest projected FP per game), for "upgrade over your worst"
    weakest, squads = {}, {}
    for aid, (tid, slot) in rostered.items():
        p = pool.get(aid)
        if not p or slot == IR_SLOT or not p.get("pro"):
            continue
        s = score(proj, aid, p, weeks, t, sp_now, starts, now)
        if s["plays"] < MIN_PLAYS or s["fpg"] is None:
            continue  # injured or no games: not who you'd drop for a per-game upgrade comparison
        squads.setdefault(tid, []).append({"id": aid, "name": p["name"], "espn": round(p["proj"], 1) if p.get("proj") else None,
                                           "avg": round(p["avg"], 1) if p.get("avg") else None,
                                           **{w: {"fpg": s[w]["fpg"], "src": s[w]["src"]} for w in ("this", "next", "both") if w in s}})
        weakest.setdefault(tid, []).append({"id": aid, "name": p["name"], "fpg": s["fpg"],
                                            "this": s.get("this", {}).get("fpg"), "next": s.get("next", {}).get("fpg")})
    for tid in weakest:
        weakest[tid] = sorted(weakest[tid], key=lambda r: r["fpg"])[:3]

    # long-term list: best rest-of-season FP/g among all free agents who have played this season
    have = {r["id"]: r for r in rows}
    lt_free = sorted((a for a, _ in free if a in lt), key=lambda a: -lt[a]["ros"])[:LONG_SHOWN]
    longlist = [have.get(a) or row(a, pool[a]) for a in lt_free]
    for r in longlist:
        r.setdefault("stash", r["plays"] < MIN_PLAYS)
        r["short_term"] = round(r["fpg"] - r["lt"]["ros"], 1) if r.get("fpg") is not None else None

    out = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "mp": int(mp),
           "weeks": {w: {"mp": int(mp) + (w == "next"), "start": dates[sps[0]].isoformat(), "end": dates[sps[-1]].isoformat()}
                     for w, sps in weeks.items()},
           "sleeper_ok": bool(proj.sleeper), "sleeper_match": round(match, 3), "weights": proj.weights,
           "lines": sum(len(v) for v in proj.props.values()),
           "players": shown(rows), "squads": squads,
           "weakest": weakest, "longterm": longlist,
           "weakest_lt": {tid: sorted(({"id": a, "name": pool[a]["name"], "ros": lt[a]["ros"]} for a, (t2, sl) in rostered.items()
                                        if t2 == tid and sl != IR_SLOT and a in lt and a in pool), key=lambda r: r["ros"])[:3]
                          for tid in {t2 for t2, _ in rostered.values()}}}
    OUT.write_text(json.dumps(out, default=float, separators=(",", ":")), encoding="utf-8")
    # log every candidate's pre-game numbers for grading the sources: today's and tomorrow's games only,
    # so nobody who drops out of the candidates is graded on days-old numbers
    soon = {w: [sp for sp in sps if sp <= sp_now + 1] for w, sps in weeks.items()}
    for aid, p in free[:CANDIDATES]:
        score(proj, aid, p, soon, t, sp_now, starts, now, record=True)
    snaps = json.loads(SNAP.read_text(encoding="utf-8")) if SNAP.exists() else {}
    if str(mp) not in snaps:  # first look at the week, before its games: the honest forecast to grade later
        snaps[str(mp)] = {"ts": now, "players": [{k: r.get(k) for k in ("id", "mu", "sleeper", "market", "espn", "avg", "fpg", "this", "next")}
                                                  for r in rows[:SNAP_ROWS]]}
        SNAP.parent.mkdir(parents=True, exist_ok=True)
        SNAP.write_text(json.dumps(snaps, separators=(",", ":")), encoding="utf-8")
    top = ", ".join(f"{r['name']} {r['fpg']}/g" for r in rows[:5])
    print(f"waivers: {len(rows)} free agents scored, Sleeper match {match:.0%}; top: {top}")
    if any(math.isnan(r["mu"]) for r in rows):
        print("waivers: warning, NaN projections")
    return out["players"]
