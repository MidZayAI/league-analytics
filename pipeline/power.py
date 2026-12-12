"""Power rankings (site/data/power.json): who wins from here, who is built for the playoffs,
how much of the roster's worth each manager is getting, and where each roster leaks points.

All scores are fantasy points per week at the average remaining games cap, so they compare directly.

  power         expected points per week over the next 4 weeks, built from ingredients (each vs the
                league average, weighted by how well it predicted the next 4 weeks in league history):
    talent      the current roster at full strength: rest-of-season FP/g x games, best games filling
                the cap (rosters.json weekly_full)
    health      what current injuries take off that (weekly_fill - weekly_full)
    scoring     points per game actually counted this season x the cap
    form        the same over the last 3 finished weeks
    manager     Decisions vs typical, pts/wk (ranks.json; pipeline/difficulty.py)
    schedule    the season simulation's next 4 weeks vs the team's average week left (games, caps,
                injury returns); mechanical, so it counts in full
                Weights come from fit_weights() (league history, every regular-season team-week from
                week 3). Before week 3 talent counts more, fading to the fitted weights.
  results       points per game actually counted this season x the cap
  optimal       points per game the best possible lineups would have counted x the cap
  playoff push  expected points per week in the playoff weeks (season simulation: playoff-week
                games and caps, injured players returning, rest-of-season projections), plus an
                upside case at each player's realistic good-case FP/g
  grade / tier  from the all-play win chance the score implies: the chance of beating each other
                team's score in a week, with the season simulation's week-to-week spread

Management (how well each team plays its hand), each ranked within the league:
  lineup efficiency  actual vs optimal points this season (hindsight)
  bad starts         a counted game while a benched teammate who played that day, eligible for the
                     slot, was projected 8+ FP better that morning (no hindsight; same day, so the
                     cap doesn't excuse it)
  waiver work        waiver points above replacement per week (draft.json)
  dead spots         non-IR players 3+ FP/g (rest of season) below the best free agent available now
"""
import json
import math
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import projections  # noqa: E402
from espn_client import ROOT  # noqa: E402
from normalize import cached_seasons, load_season  # noqa: E402
from rosters import fill  # noqa: E402

CURRENT = int(os.environ.get("SEASON", 2027))
DATA = ROOT / "site" / "data"
OUT = DATA / "power.json"
HIST = ROOT / "data" / "history" / f"power_{CURRENT}.json"
IR_SLOT, BENCH_SLOT = 13, 12
BAD_GAP = 8.0
DEAD_GAP = 3.0
MIN_GAIN = 5.0            # dead spot: the swap must add 5+ points a week under the cap
TIERS = [(0.62, "Contender"), (0.52, "Playoff team"), (0.45, "Bubble"), (0.36, "Long shot"), (0.0, "Rebuild")]


def _load(name):
    p = DATA / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def grade(p):
    """Letter from an all-play win chance: A .68+, B .56+, C .44+, D .32+, else F, with +/- in thirds."""
    for lo, hi, g in ((0.68, 0.80, "A"), (0.56, 0.68, "B"), (0.44, 0.56, "C"), (0.32, 0.44, "D")):
        if p >= lo:
            third = (hi - lo) / 3
            return g + ("+" if p >= hi - third else "-" if p < lo + third else "")
    return "F"


def pct_grade(pct):
    for cut, g, hi in ((0.85, "A", 1.0), (0.60, "B", 0.85), (0.35, "C", 0.60), (0.15, "D", 0.35)):
        if pct >= cut:
            third = (hi - cut) / 3
            return g + ("+" if pct >= hi - third else "-" if pct < cut + third else "")
    return "F"


def allplay(scores, cv):
    """Chance each team's weekly score beats each other team's, averaged (normal, sd = cv x mean)."""
    out = {}
    for t, a in scores.items():
        ps = []
        for o, b in scores.items():
            if o != t:
                sd = math.hypot(cv * a, cv * b) or 1.0
                ps.append(0.5 * (1 + math.erf((a - b) / sd / math.sqrt(2))))
        out[t] = float(np.mean(ps)) if ps else 0.5
    return out


def tier(p):
    return next(name for cut, name in TIERS if p >= cut)


def bad_starts(t, model):
    """Counted games where a benched, slot-eligible teammate who played that day was projected 8+ better."""
    d = t["daily"]
    today = int(d.sp.max()) if len(d) else 0
    out = {}
    for sp, day in d[d.sp < today].groupby("sp"):
        raw = model.raw_state(CURRENT, sp)
        est = model.finish(raw, day.player_id.unique().tolist())
        mu = est.mu.to_dict()
        for tid, g in day.groupby("team_id"):
            bench = g[(g.slot == BENCH_SLOT) & (g.gp > 0)]
            if bench.empty:
                continue
            for s in g[g.counted & (g.gp > 0) & (g.slot != BENCH_SLOT) & (g.slot != IR_SLOT)].itertuples():
                elig = bench[[s.slot in (e or ()) for e in bench.elig]]
                if elig.empty:
                    continue
                b = max(elig.itertuples(), key=lambda r: mu.get(r.player_id, 0))
                gap = mu.get(b.player_id, 0) - mu.get(s.player_id, 0)
                if gap >= BAD_GAP:
                    out.setdefault(int(tid), []).append({
                        "sp": int(sp), "date": t["calendar"].set_index("sp").date.get(sp).isoformat(),
                        "start": s.name, "start_proj": round(mu.get(s.player_id, 0), 1), "start_pts": float(s.pts),
                        "bench": b.name, "bench_proj": round(mu.get(b.player_id, 0), 1), "bench_pts": float(b.pts),
                        "gap": round(gap, 1)})
    return out


def dead_spots(players, free_agents, cap):
    """Non-IR players whose rest-of-season FP/g is 3+ below the best free agent still unclaimed."""
    fas = sorted([f for f in free_agents if not f.get("stash") and (f.get("lt") or {}).get("ros")],
                 key=lambda f: -f["lt"]["ros"])
    out, used = [], set()
    base = fill(players, cap)
    for pl in sorted([p for p in players if p.get("slot") != IR_SLOT], key=lambda p: p["ros"]):
        fa = next((f for f in fas if f["id"] not in used), None)
        if not fa or fa["lt"]["ros"] - pl["ros"] < DEAD_GAP:
            break
        used.add(fa["id"])
        swap = [p for p in players if p["id"] != pl["id"]] + [{"id": fa["id"], "ros": fa["lt"]["ros"], "gpw": pl["gpw"], "avail": 0.92}]
        gain = fill(swap, cap) - base
        if gain < MIN_GAIN:  # wouldn't crack the capped lineup often enough to matter
            used.discard(fa["id"])
            continue
        out.append({"drop": pl["name"], "drop_id": pl["id"], "drop_ros": pl["ros"], "drop_upside": pl.get("upside"),
                    "drop_note": (pl.get("tags") or [None])[0], "add": fa["name"], "add_id": fa["id"],
                    "add_ros": fa["lt"]["ros"], "add_team": fa.get("team"), "add_note": (fa["lt"].get("tags") or [None])[0],
                    "gain": round(gain, 1)})
    # injured, not on IR, not expected back soon: clogging a spot
    clog = [{"name": p["name"], "id": p["id"], "avail": p["avail"]} for p in players
            if p.get("slot") != IR_SLOT and p.get("inj") and p.get("avail", 1) < 0.35]
    return out, clog


PARTS = ("talent", "health", "scoring", "form", "manager", "schedule")
TALENT_FLOOR = 0.25  # a safety net only: the fit gives talent about 0.28 on its own. Live projections (model +
                     # Sleeper + lines) beat the week-start ones it is fitted on, so it never counts for less
W_BEFORE_FIX = {"talent": 0.25, "health": 0.25, "scoring": 0.331, "form": 0.121, "manager": 0.391, "schedule": 1.0}
#                    the weights behind history snapshots saved before they stored their own (to 2026-12-12)


def fit_weights():
    """Regress each team's next-4-week points per game (x cap) on talent, scoring to date, last 3 weeks and
    Decisions vs typical to date, all as deviations from that week's league average, over every finished
    regular-season team-week from week 3 (season_{year}.json). r2 is measured on held-out seasons (each season
    predicted with weights fitted on the others, talent floor included), for this model and the old blend."""
    import pandas as pd
    A = []
    for f in sorted(DATA.glob("season_*.json")):
        w = pd.DataFrame(json.loads(f.read_text(encoding="utf-8"))["weeks"])
        if w.empty or "e0" not in w or "dvt" not in w:
            continue
        w = w[~w.playoff.astype(bool) & w.result.notna()].copy()
        A.append(w.assign(season=int(f.stem.split("_")[1])))
    if not A:
        return None
    w = pd.concat(A).sort_values(["season", "team_id", "mp"])
    C = 38.0
    g = w.groupby(["season", "team_id"])
    w["scoring"] = g.pts.cumsum() / g.gp.cumsum().clip(lower=1) * C
    r3 = lambda c: g[c].transform(lambda x: x.rolling(3, min_periods=1).sum())
    w["form"] = r3("pts") / r3("gp").clip(lower=1) * C
    w["manager"] = g.dvt.transform(lambda x: x.expanding().mean())
    # next week's pregame expectation (known before it starts). Not e0x: that adds back the games the team went on
    # to leave empty that week, which is hindsight and made teams that waste games look more talented
    w["talent"] = (w.e0 / w.cap.clip(lower=1) * C).groupby([w.season, w.team_id]).shift(-1)
    nx = lambda c: g[c].transform(lambda x: x[::-1].rolling(4, min_periods=2).sum()[::-1].shift(-1))
    w["fut"] = nx("pts") / nx("gp").clip(lower=1) * C
    w["n"] = g.cumcount() + 1
    K = ["talent", "scoring", "form", "manager"]
    d = w.dropna(subset=K + ["fut"])
    d = d[d.n >= 3].copy()
    if len(d) < 100:
        return None
    for c in K + ["fut"]:
        d[c] = d[c] - d.groupby(["season", "mp"])[c].transform("mean")
    y, season = d.fut.values.astype(float), d.season.values
    X = d[K].values.astype(float)
    wo = (0.5 * d.n / (d.n + 4)).values
    old = ((1 - wo) * d.talent + wo * d.scoring).values[:, None]  # the old blend, at its best scale
    lsq = lambda A_, y_: np.linalg.lstsq(A_, y_, rcond=None)[0]

    def held_out(A_, floor=False):
        pred = np.zeros(len(y))
        for s_ in np.unique(season):
            te = season == s_
            c = lsq(A_[~te], y[~te])
            if floor:  # score the weights the page really uses
                c = np.maximum(c, 0.0)
                c[0] = max(c[0], TALENT_FLOOR)
            pred[te] = A_[te] @ c
        return round(float(1 - ((y - pred) ** 2).mean() / y.var()), 3)
    b = lsq(X, y)
    out = {"weights": {c: round(float(x), 3) for c, x in zip(K, b)}, "r2": held_out(X, floor=True),
           "r2_old": held_out(old), "n": int(len(d))}
    print(f"power weights (league history, {out['n']} team-weeks): " + ", ".join(f"{c} {v:+.2f}" for c, v in out["weights"].items())
          + f"; explains {out['r2']:.0%} of the next 4 weeks in held-out seasons vs {out['r2_old']:.0%} for the old blend")
    return out


def weights_now(fit, n_weeks):
    """Fitted weights with the talent floor; before week 3 talent carries more, fading in the rest."""
    f = dict((fit or {}).get("weights") or {"talent": 0.3, "scoring": 0.35, "form": 0.1, "manager": 0.3})
    f = {k: max(v, 0.0) for k, v in f.items()}
    f["talent"] = max(f["talent"], TALENT_FLOOR)
    a = min(n_weeks / 3.0, 1.0)
    return {"talent": 1 - a * (1 - f["talent"]), "scoring": a * f["scoring"], "form": a * f["form"], "manager": a * f["manager"]}


def build():
    R, O, W, S, D = _load("rosters.json"), _load("odds.json"), _load("waivers.json"), _load(f"season_{CURRENT}.json"), _load("draft.json")
    if not (R and S):
        return None
    cap = R["cap_avg"] or 38.0
    cv = (O or {}).get("params", {}).get("week_cv", 0.15)
    team_rows = {str(t["team_id"]): t for t in S["teams"]}
    odds = {str(t["team_id"]): t for t in (O or {}).get("teams", [])}
    waiver = {str(w["team_id"]): w for w in ((D or {}).get("seasons", {}).get(str(CURRENT), {}) or {}).get("waivers", [])}
    weeks = [w for w in S["weeks"] if not w["playoff"] and w.get("result")]
    n_weeks = len({w["mp"] for w in weeks})
    w_res = 0.5 * n_weeks / (n_weeks + 4)
    try:
        fit = fit_weights()
    except Exception as e:
        print(f"power: weight fit skipped ({e})")
        fit = None
    wt = weights_now(fit, n_weeks)
    RK = _load("ranks.json") or {}
    dvt = {str(r["team_id"]): r["dvt"] / r["dvt_weeks"] for r in RK.get("seasons", [])
           if r.get("season") == CURRENT and r.get("dvt_weeks")}
    last3 = sorted({w["mp"] for w in weeks})[-3:]

    # bad starts need each morning's projections
    try:
        tables = {s: load_season(s) for s in cached_seasons() if s >= CURRENT - 1}
        bad = bad_starts(tables[CURRENT], projections.HistoryModel(tables))
    except Exception as e:  # never fail the page over this
        print(f"power: bad starts skipped ({e})")
        bad = {}

    teams = {}
    for tid, r in R["teams"].items():
        mine = [w for w in weeks if str(w["team_id"]) == tid]
        gp = sum(w["gp"] or 0 for w in mine)
        res = sum(w["pts"] for w in mine) / gp * cap if gp else None
        ogp = sum(w["opt_gp"] or 0 for w in mine)
        opt = sum(w["opt_pts"] for w in mine) / ogp * cap if ogp else None
        talent = r["weekly_fill"]
        up_ratio = (fill([{**p, "ros": p.get("upside") or p["ros"]} for p in r["players"]], cap) / talent) if talent else 1.0
        po = r.get("playoff_weekly") or r["weekly_sim"]
        dead, clog = dead_spots(r["players"], (W or {}).get("longterm", []), cap)
        f3 = [w for w in mine if w["mp"] in last3]
        f3gp = sum(w["gp"] or 0 for w in f3)
        full = r.get("weekly_full") or talent
        raw = {"talent": full, "health": talent - full, "scoring": res, "form": sum(w["pts"] for w in f3) / f3gp * cap if f3gp else None,
               "manager": dvt.get(tid), "schedule": (r["next_weekly"] - r["weekly_sim"]) if r.get("next_weekly") is not None else None}
        b = sorted(bad.get(int(tid), []), key=lambda x: -x["gap"])
        teams[tid] = {
            "team_id": int(tid), "name": r["name"],
            "w": team_rows.get(tid, {}).get("w"), "l": team_rows.get(tid, {}).get("l"), "t": team_rows.get(tid, {}).get("t"),
            "talent": round(talent, 1), "results": round(res, 1) if res else None, "optimal": round(opt, 1) if opt else None,
            "left_on_table": round(opt - res, 1) if res and opt else None,
            "power": round((1 - w_res) * talent + w_res * (res if res else talent), 1),
            "playoff": round(po, 1), "playoff_upside": round(po * up_ratio, 1),
            "raw": {k: (round(v, 1) if v is not None else None) for k, v in raw.items()},
            "title": odds.get(tid, {}).get("title"), "playoff_odds": odds.get(tid, {}).get("playoff"),
            "proj_w": odds.get(tid, {}).get("proj_w"),
            "mgmt": {"efficiency": team_rows.get(tid, {}).get("efficiency"),
                     "bad_starts": {"n": len(b), "cost": round(sum(x["gap"] for x in b), 1), "top": b[:3]},
                     "waiver_par": waiver.get(tid, {}).get("par_per_week"),
                     "dead_spots": dead, "clogged": clog},
        }

    # power: league average + each ingredient's weighted gap to the league average (pts/wk, next 4 weeks)
    wpart = {"talent": wt["talent"], "health": wt["talent"], "scoring": wt["scoring"], "form": wt["form"],
             "manager": wt["manager"], "schedule": 1.0}
    mean = {}
    for k in PARTS:
        vals = [v["raw"][k] for v in teams.values() if v["raw"][k] is not None]
        mean[k] = float(np.mean(vals)) if vals else 0.0
    sc = [v["raw"]["scoring"] for v in teams.values() if v["raw"]["scoring"] is not None]
    base = float(np.mean(sc)) if sc and n_weeks else float(np.mean([v["talent"] for v in teams.values()]))
    for v in teams.values():
        v["parts"] = {k: round(wpart[k] * ((v["raw"][k] if v["raw"][k] is not None else mean[k]) - mean[k]), 1) for k in PARTS}
        v["vs_avg"] = round(sum(v["parts"].values()), 1)
        v["power"] = round(base + v["vs_avg"], 1)

    # grades and tiers from the all-play win chance each score implies
    for key in ("power", "talent", "playoff"):
        ap = allplay({t: v[key] for t, v in teams.items()}, cv)
        for t, v in teams.items():
            v.setdefault("ap", {})[key] = round(ap[t], 3)
            v.setdefault("grades", {})[key] = grade(ap[t])
        for i, t in enumerate(sorted(teams, key=lambda t: -teams[t][key])):
            teams[t].setdefault("ranks", {})[key] = i + 1
    for v in teams.values():
        v["tier"] = tier(v["ap"]["power"])
        v["tier_playoff"] = tier(v["ap"]["playoff"])

    # management grade: average league percentile of the four components (higher = better)
    comps = {
        "efficiency": lambda v: v["mgmt"]["efficiency"],
        "bad_starts": lambda v: -v["mgmt"]["bad_starts"]["cost"] / max(n_weeks, 1),
        "waivers": lambda v: v["mgmt"]["waiver_par"],
        "dead_spots": lambda v: -sum(d["gain"] for d in v["mgmt"]["dead_spots"]),
    }
    for name, f in comps.items():
        vals = {t: f(v) for t, v in teams.items() if f(v) is not None}
        for t, x in vals.items():
            below = sum(y < x for y in vals.values())
            same = sum(y == x for y in vals.values()) - 1
            teams[t]["mgmt"].setdefault("pct", {})[name] = round((below + 0.5 * same) / max(len(vals) - 1, 1), 3)
    for v in teams.values():
        ps = list(v["mgmt"].get("pct", {}).values())
        v["mgmt"]["score"] = round(float(np.mean(ps)), 3) if ps else None
    order = sorted(teams.values(), key=lambda v: v["mgmt"]["score"] or 0)
    for i, v in enumerate(order):
        v["mgmt"]["grade"] = pct_grade(i / max(len(order) - 1, 1)) if v["mgmt"]["score"] is not None else None
        v["mgmt"]["rank"] = len(order) - i

    notes(teams, n_weeks)
    history(teams, wpart)
    out = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "season": CURRENT,
           "cap_avg": cap, "weeks_played": n_weeks, "results_weight": round(w_res, 3), "week_cv": cv,
           "model": {**(fit or {}), "now": {k: round(v, 3) for k, v in wpart.items()}, "base": round(base, 1)},
           "tiers": [n for _, n in TIERS], "teams": sorted(teams.values(), key=lambda v: v["ranks"]["power"])}
    OUT.write_text(json.dumps(out, default=float, separators=(",", ":")), encoding="utf-8")
    print("power: " + ", ".join(f"{v['ranks']['power']}. {v['name']} {v['grades']['power']} {v['vs_avg']:+.0f}" for v in out["teams"]))
    return out


def notes(teams, n_weeks):
    """Two strengths and two weaknesses per team, in plain words."""
    rk = lambda key, v: sorted(teams.values(), key=lambda x: -(x[key] or 0)).index(v) + 1
    n = len(teams)
    for v in teams.values():
        good, bad = [], []
        if rk("talent", v) == 1:
            good.append("Most talented roster in the league")
        elif rk("talent", v) <= 3:
            good.append(f"Top-3 roster talent ({v['talent']:.0f}/wk)")
        if rk("playoff", v) <= 2:
            good.append("Built for the playoffs")
        lot = [x["left_on_table"] for x in teams.values() if x["left_on_table"] is not None]
        avg_lot = float(np.mean(lot)) if lot else 0.0
        if v["left_on_table"] is not None and v["left_on_table"] <= avg_lot - 12:
            good.append(f"Sharp lineups: {v['left_on_table']:.0f} pts/wk left on the bench (league {avg_lot:.0f})")
        elif v["left_on_table"] is not None and v["left_on_table"] >= avg_lot + 12:
            bad.append(f"Leaving {v['left_on_table']:.0f} pts/wk on the bench (league {avg_lot:.0f})")
        if (v["mgmt"]["waiver_par"] or 0) > 40:
            good.append("Strong waiver pickups")
        ds = v["mgmt"]["dead_spots"]
        if ds:
            bad.append(f"{len(ds)} droppable player{'s' if len(ds) > 1 else ''} ({ds[0]['drop']} → {ds[0]['add']}, +{ds[0]['gain']:.0f}/wk)")
        bs = v["mgmt"]["bad_starts"]
        if bs["n"] >= 3:
            bad.append(f"{bs['n']} bad starts ({bs['cost']:.0f} projected pts)")
        if v["mgmt"]["clogged"]:
            bad.append(f"{v['mgmt']['clogged'][0]['name']} injured and not on IR")
        if rk("talent", v) >= n - 1:
            bad.append("Thin roster talent")
        if rk("playoff", v) >= n - 1:
            bad.append("Weak playoff-week outlook")
        v["strengths"], v["weaknesses"] = good[:2], bad[:2]


def history(teams, weights):
    """One snapshot per day (a rerun the same day replaces it): rank and score for movement and trends."""
    snaps = json.loads(HIST.read_text(encoding="utf-8")) if HIST.exists() else []
    from zoneinfo import ZoneInfo
    day = datetime.now(ZoneInfo("America/New_York")).date().isoformat()
    point = {"date": day, "weights": {k: round(v, 3) for k, v in weights.items()}, "teams": {t: {"rank": v["ranks"]["power"], "power": v["power"],
                                        "rank_playoff": v["ranks"]["playoff"], "parts": v.get("parts")} for t, v in teams.items()}}
    if snaps and snaps[-1]["date"] == day:
        snaps[-1] = point
    else:
        snaps.append(point)
    HIST.parent.mkdir(parents=True, exist_ok=True)
    HIST.write_text(json.dumps(snaps, separators=(",", ":")), encoding="utf-8")
    week_ago = snaps[-8] if len(snaps) >= 8 else snaps[0]
    ref = week_ago  # for "why it moved"; ingredients began 2026-12-10, so until a week of them exists use the oldest that has them
    if not any(x.get("parts") for x in ref["teams"].values()):
        ref = next((x for x in snaps[:-1] if any(y.get("parts") for y in x["teams"].values())), ref)
    for t, v in teams.items():
        old = week_ago["teams"].get(t, {})
        v["rank_7d"] = old.get("rank")
        v["trend"] = [[s["date"], s["teams"][t]["rank"]] for s in snaps[-30:] if t in s["teams"]]
        # why it moved: the two ingredients that changed most since the snapshot a week ago
        ro = ref["teams"].get(t, {})
        op = ro.get("parts")
        v["moved"] = None
        if op and v.get("parts"):
            # put last week's ingredients on today's weights, so a refit never reads as a team moving
            was = ref.get("weights") or W_BEFORE_FIX
            new = {k: (op.get(k) or 0.0) * (weights[k] / was[k] if was.get(k) else 1.0) for k in PARTS}
            before = ro.get("power", v["power"]) + sum(new.values()) - sum((op.get(k) or 0.0) for k in PARTS)
            op = new
            ch = sorted(((k, v["parts"][k] - (op.get(k) or 0.0)) for k in PARTS), key=lambda x: -abs(x[1]))
            v["moved"] = {"since": ref["date"], "rank": ro.get("rank"), "by": [[k, round(x, 1)] for k, x in ch[:2] if abs(x) >= 1.0],
                          "pts": round(v["power"] - before, 1)}


if __name__ == "__main__":
    build()
