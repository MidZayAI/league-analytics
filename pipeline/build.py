"""Build every analytics table and write the site's JSON.

Usage:
  python pipeline/build.py           # normalize + analytics -> site/data/*.json (no ESPN calls)
  python pipeline/build.py --fetch   # pull fresh ESPN data first
"""
import json
import math
import os
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import coaching  # noqa: E402
import expected  # noqa: E402
import franchises  # noqa: E402
import logos  # noqa: E402
import luck  # noqa: E402
from espn_client import ROOT  # noqa: E402
from normalize import TIDY, cached_seasons, load_season  # noqa: E402
from projections import HistoryModel  # noqa: E402

SITE_DATA = ROOT / "site" / "data"
CURRENT = int(os.environ.get("SEASON", 2027))


def clean(o):
    """Make pandas/numpy output JSON-safe (NaN -> null)."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple, set)):
        return [clean(v) for v in o]
    if isinstance(o, (np.integer,)):
        return int(o)
    if isinstance(o, (np.floating, float)):
        return None if math.isnan(o) else round(float(o), 4)
    if isinstance(o, np.bool_):
        return bool(o)
    if isinstance(o, (date, datetime)):
        return o.isoformat()
    if o is pd.NA or o is pd.NaT:
        return None
    return o


def write_odds_history():
    """Playoff/bye/title odds week by week: past seasons from the odds backtest, the current
    season from the live snapshots (data/history/odds_{season}.json, one point per week)."""
    out = {}
    bt = SITE_DATA / "odds_backtest.json"
    if bt.exists():
        out.update(json.loads(bt.read_text(encoding="utf-8")).get("history", {}))
    live = ROOT / "data" / "history" / f"odds_{CURRENT}.json"
    if live.exists():
        cur = {}
        for mp, teams in sorted(json.loads(live.read_text(encoding="utf-8")).items(), key=lambda x: int(x[0])):
            for tid, o in teams.items():
                h = cur.setdefault(tid, {"after": [], "playoff": [], "bye": [], "title": []})
                h["after"].append(int(mp))
                for k in ("playoff", "bye", "title"):
                    h[k].append(o[k])
        out[str(CURRENT)] = cur
    write("odds_history.json", out)


def stamp_assets():
    """Add ?v=<content hash> to the page's local script tags so browsers never pair a new page
    with stale cached scripts (GitHub Pages lets browsers cache files for ~10 minutes)."""
    import hashlib
    import re
    page = ROOT / "site" / "index.html"
    html = page.read_text(encoding="utf-8")

    def tag(m):
        f = ROOT / "site" / m.group(1)
        # normalize line endings so Windows and CI checkouts produce the same stamp
        v = hashlib.sha1(f.read_bytes().replace(b"\r\n", b"\n")).hexdigest()[:10] if f.exists() else "0"
        return f'src="{m.group(1)}?v={v}"'

    out = re.sub(r'src="(js/[\w.-]+\.js)(?:\?v=[\w]+)?"', tag, html)
    if out != html:
        page.write_text(out, encoding="utf-8")


def write(name, data):
    SITE_DATA.mkdir(parents=True, exist_ok=True)
    (SITE_DATA / name).write_text(json.dumps(clean(data), separators=(",", ":")), encoding="utf-8")


def coach_cached(season, t):
    path = TIDY / f"coach_{season}.pkl"
    if season != CURRENT and path.exists():
        return pd.read_pickle(path)
    c = coaching.coach_season(t)
    pd.to_pickle(c, path)
    return c


def expected_cached(season, t, model):
    path = TIDY / f"expected_v10_{season}.pkl"  # v10: a missed game costs his points above the next-best option (week_value)
    if season != CURRENT and path.exists():
        e, games = pd.read_pickle(path)
        expected.GAMES[season] = games
        return e
    dates = dict(zip(t["calendar"].sp, t["calendar"].date))
    gm = expected.logged_game_mu(dates, t["daily"]) if season == CURRENT else {}
    # replacement level (best free agents) per matchup week: values pickups and unused cap games
    try:
        import draft as draft_mod
        sps = sorted(int(x) for x in t["daily"].sp.unique())
        rb, _ = draft_mod.weekly_replacement(season, t["caps"], dates, sps[0], sps[-1], len(t["teams"]) * 13, model.repl)
    except Exception as ex:
        print(f"  {season}: replacement level skipped ({ex})")
        rb = {}
    e = expected.expected_season(season, t, model, game_mu=gm, cv=model.cv, repl_by_mp=rb)
    pd.to_pickle((e, expected.GAMES.get(season, {})), path)
    return e


def difficulty_cached(season, t, model):
    """Decision difficulty per finished team-week (difficulty.py); past seasons cached."""
    import difficulty
    path = TIDY / f"difficulty_v3_{season}.pkl"
    if season != CURRENT and path.exists():
        return pd.read_pickle(path)
    gm = {}
    if season == CURRENT:
        dates = dict(zip(t["calendar"].sp, t["calendar"].date))
        gm = expected.logged_game_mu(dates, t["daily"])
    d = difficulty.season_difficulty(season, t, model, game_mu=gm)
    pd.to_pickle(d, path)
    return d


DVT_FIELDS = ("dvt", "dvt_lineup", "dvt_fill", "dvt_pickups", "difficulty", "holes", "spare")


def add_vs_typical(built):
    """Decisions vs a typical manager in the same spot: fit the typical lineup shortfall on every
    finished team-week of league history, then score each season's weeks (difficulty.vs_typical)."""
    import difficulty
    ws = [b[1] for b in built.values() if "fair_best" in b[1]]
    if not ws:
        return
    def ref_mask(w):  # active teams' finished regular-season weeks (teams that stopped managing never set "typical")
        reg = ~w.playoff.astype(bool) & w.result.notna()
        u = w.unused_games.where(w.unused_games.notna(), w.cap - w.gp)
        bad = (reg & (u >= INACTIVE_UNUSED)).groupby(w.team_id).sum()
        return reg & ~w.team_id.isin(bad[bad >= INACTIVE_WEEKS].index)
    allw = pd.concat([w[ref_mask(w)] for w in ws])
    fit = difficulty.fit_lineup(allw)
    print("  decisions vs typical: typical lineup shortfall = " + " + ".join(f"{x:.2f}" for x in fit) + " (const, loss, spare, holes)")
    for s, b in list(built.items()):
        if "fair_best" in b[1]:
            built[s] = (b[0], difficulty.vs_typical(b[1], fit, ref_mask(b[1])), *b[2:])


EXP_COLS = ["e0x", "availability", "moves", "lineup", "breakouts", "hot_cold", "actual"]


def build_season(season, t, model):
    coach = coach_cached(season, t)
    exp_w, exp_players = expected_cached(season, t, model)
    caps = t["caps"].copy()
    dates = dict(zip(t["calendar"].sp, t["calendar"].date))
    caps["start"] = caps.sp_start.map(dates)
    caps["end"] = caps.sp_end.map(dates)
    playoff_mps = set(t["matchups"][t["matchups"].playoff].mp)
    caps["playoff"] = caps.mp.isin(playoff_mps)

    owner = dict(zip(t["teams"].team_id, t["teams"].owner_id))
    w = luck.weekly(t)
    w["owner_id"] = w.team_id.map(owner)
    w["opp_owner_id"] = w.opp_id.map(owner)
    w = w.merge(caps[["mp", "days"]], on="mp", how="left")
    w = w.merge(coach.drop(columns=["season", "playoff", "cap"]), on=["mp", "team_id"], how="left")
    w = w.merge(luck.absences(t), on=["mp", "team_id"], how="left")
    w["cap_deficit"] = (w.cap - w.max_games).clip(lower=0)
    if not exp_w.empty:
        w = w.merge(exp_w.drop(columns=["result", "days_done"]), on=["mp", "team_id"], how="left")
    try:  # decision difficulty (never fails the refresh)
        dif = difficulty_cached(season, t, model)
        if len(dif):
            w = w.merge(dif, on=["mp", "team_id"], how="left")
    except Exception as ex:
        print(f"  {season}: decision difficulty skipped ({ex})")

    sl = luck.season_luck(w)
    rows = franchises.season_rows(season, t, sl, coach)
    reg = w[~w.playoff & w.result.notna()]
    extra = reg.groupby("team_id").agg(cap_deficit=("cap_deficit", "sum"),
                                       missed_pts=("missed_pts", "sum"),
                                       gp_used=("gp", "sum"), cap_total=("cap", "sum")).reset_index()
    opp_def = reg.assign(team_id=reg.opp_id).groupby("team_id").cap_deficit.sum().rename("opp_cap_deficit")
    rows = rows.merge(extra, on="team_id", how="left").merge(opp_def, on="team_id", how="left")
    if "e0" in reg:
        x = reg.assign(x_w=reg.x_result == "W", x_l=reg.x_result == "L",
                       flips_won=reg.flipped & (reg.result == "W"), flips_lost=reg.flipped & (reg.result == "L"))
        tot = x.groupby("team_id").agg(**{c: (c, "sum") for c in EXP_COLS + ["e0", "e3", "e4", "x_w", "x_l", "flips_won", "flips_lost"]})
        # coaching already has a season "actual" column; keep the breakdown's separate
        rows = rows.merge(tot.rename(columns={"actual": "x_actual"}).reset_index(), on="team_id", how="left")
        b = reg[EXP_COLS].mean()
        print(f"  {season} expected pts, league avg per team-week: " + ", ".join(f"{c} {b[c]:+.1f}" for c in EXP_COLS[1:6]))
    return t, w, rows, coach, caps, luck.schedule_swap(w), exp_players


def _num(v):
    return None if v is None or (isinstance(v, float) and math.isnan(v)) else v


MU, LUCK_SCALE = 0.0, []  # average per-game player luck; percentile -> wins table (set by add_breakdown_percentiles)
RANK_FIELDS = ("availability", "pickups", "lineup2", "unused", "perf2", "unused_games", "gp")


def _ok(v):
    return v is not None and not (isinstance(v, float) and math.isnan(v))


INACTIVE_WEEKS, INACTIVE_UNUSED = 3, 15   # 3+ regular-season weeks with 15+ unused cap games


def _values(r):
    v = expected.step_values(r)
    if r.get("luck_w_pw") is not None:
        v["luck"] = r["luck_w_pw"]  # luck in wins per week: injuries + hot/cold games + schedule
    return v


def _rank_rows(rows):
    """Two percentile sets per row: vs every active row of the kind ('all'), and after removing that
    season's league average per game ('adj'). Teams that stopped managing are ranked but never used
    as the reference, so they don't distort everyone else."""
    K = expected.STEPS
    vals = [_values(r) for r in rows]
    act = [(r, v) for r, v in zip(rows, vals) if not r.get("inactive")]
    by_season = {}
    for r, v in act:
        by_season.setdefault(r["season"], []).append(v)
    mean = {s: {k: float(np.mean([v[k] for v in vs])) for k in K} for s, vs in by_season.items()}
    zero = {k: 0.0 for k in K}
    adj = [{k: v[k] - mean.get(r["season"], zero)[k] for k in K} for r, v in zip(rows, vals)]
    act_adj = [a_ for (r, _), a_ in zip(zip(rows, vals), adj) if not r.get("inactive")]
    srt = {k: sorted(v[k] for _, v in act) for k in K}
    srt_adj = {k: sorted(v[k] for v in act_adj) for k in K}
    for r, v, a_ in zip(rows, vals, adj):
        r["all"] = {k: expected.percentile(srt[k], v[k]) for k in K}
        r["adj"] = {k: expected.percentile(srt_adj[k], a_[k]) for k in K}
    return rows


def _playoff_rows(w):
    """Playoff weeks fit to rank: title bracket, or consolation weeks where the team still used 90%+ of the
    cap (give-up weeks never). All-play is recomputed among those teams only, so tanking teams don't
    inflate it."""
    if "counts" not in w:
        return w.iloc[0:0]
    po = w[w.playoff & w.counts.astype(bool) & w.result.notna()].copy()
    for mp, g in po.groupby("mp"):
        sc = g.set_index("team_id").pts
        for i, r in g.iterrows():
            o = sc.drop(r.team_id)
            po.at[i, "allplay_w"] = float(((o < r.pts).sum() + 0.5 * (o == r.pts).sum()) / len(o)) if len(o) else None
    return po


def _roll(rows):
    """Season totals for one team from its week rows (any mix of regular season and playoffs)."""
    res_v = {"W": 1.0, "T": 0.5, "L": 0.0}
    t = {k: 0.0 for k in RANK_FIELDS} | {"weeks": 0, "lined": 0, "luck_w": 0.0, "pl_w": 0.0, "ml_w": 0.0, "timing": 0.0, "won_luck": 0, "lost_luck": 0, "tal": 0.0, "tal_n": 0, "pts_a": 0.0,
                                          "ap": 0.0, "ap_n": 0, "sch": 0.0, "po_weeks": 0, "po_w": 0, "po_l": 0, "po_t": 0}
    t |= {k: 0.0 for k in DVT_FIELDS} | {"dvt_weeks": 0}
    for r in rows:
        for k in RANK_FIELDS:
            t[k] += float(r[k])
        if _ok(r.get("dvt")):
            for k in DVT_FIELDS:
                t[k] += float(r[k]) if _ok(r.get(k)) else 0.0
            t["dvt_weeks"] += 1
        t["luck_w"] += r["luck_w"]
        t["pl_w"] += r.get("pl_w", 0.0)
        t["ml_w"] += r.get("ml_w", 0.0)
        t["timing"] += r.get("luck_lev", 0.0)
        t["won_luck"] += r.get("won_luck", 0)
        t["lost_luck"] += r.get("lost_luck", 0)
        t["weeks"] += 1
        t["lined"] += int(r.get("lined_games") or 0) if _ok(r.get("lined_games")) else 0
        if _ok(r.get("talent")) and _ok(r.get("actual")) and (r.get("cap") or 0) > 0:  # per cap game: 2-week rounds
            t["tal"] += float(r["talent"]) / float(r["cap"])
            t["pts_a"] += float(r["actual"]) / float(r["cap"])
            t["tal_n"] += 1
        if _ok(r.get("allplay_w")):
            t["ap"] += float(r["allplay_w"])
            t["ap_n"] += 1
            t["sch"] += res_v.get(r["result"], 0.5) - float(r["allplay_w"])
        if r.get("playoff"):
            t["po_weeks"] += 1
            t["po_" + {"W": "w", "L": "l", "T": "t"}.get(r["result"], "t")] += 1
    return t


def _season_row(s, row, t, complete, inactive, bad_weeks):
    return {"season": s, "team_id": int(row["team_id"]), "owner_id": row["owner_id"], "name": row["name"],
            "w": int(row["w"]), "l": int(row["l"]), "t": int(row["t"] or 0), "seed": _num(row.get("seed")),
            "rank_final": _num(row.get("rank_final")), "champion": bool(row.get("champion")),
            "runner_up": bool(row.get("runner_up")), "complete": complete,
            **{k: round(t[k], 1) for k in RANK_FIELDS}, "weeks": t["weeks"], "lined": t["lined"],
            **{k: round(t[k], 1) for k in DVT_FIELDS}, "dvt_weeks": t["dvt_weeks"],
            "luck_w": round(t["luck_w"], 2), "luck_w_pw": round(t["luck_w"] / max(t["weeks"], 1), 4),
            "pl_w": round(t["pl_w"], 2), "ml_w": round(t["ml_w"], 2), "timing": round(t["timing"], 2),
            "won_luck": t["won_luck"], "lost_luck": t["lost_luck"],
            "po_weeks": t["po_weeks"], "po_w": t["po_w"], "po_l": t["po_l"], "po_t": t["po_t"],
            "small": 0 < t["po_weeks"] <= 2,
            "_tal": t["tal"] / t["tal_n"] if t["tal_n"] else None, "_pts": t["pts_a"] / t["tal_n"] if t["tal_n"] else None,
            "_ap": t["ap"] / t["ap_n"] if t["ap_n"] else None, "_sch": t["sch"],
            "inactive": int(row["team_id"]) in inactive, "inactive_weeks": bad_weeks.get(int(row["team_id"]), 0)}


def _extra_pcts(rows, lg):
    """Talent / scoring / schedule percentiles for the with-playoffs and playoffs-only views (the regular
    season ones come from add_reports)."""
    act = [r for r in rows if not r.get("inactive")]
    fs = (("talent", lambda r: (r["_tal"] - lg[r["season"]][0]) / max(lg[r["season"]][1], 1) if r["_tal"] is not None and r["season"] in lg else None),
          ("scoring", lambda r: r["_ap"]), ("schedule", lambda r: r["_sch"]))
    for k, f in fs:
        vals = sorted(f(r) for r in act if f(r) is not None)
        for r in rows:
            v = f(r)
            r["all"][k] = r["adj"][k] = expected.percentile(vals, v) if v is not None and vals else None


def _deltas(rows, base):
    """How far each percentile moved vs the same team-season's regular-season percentile."""
    b = {(r["season"], r["team_id"]): r for r in base}
    for r in rows:
        x = b.get((r["season"], r["team_id"]))
        if not x:
            continue
        for key in ("all", "adj"):
            r["d_" + key] = {k: (round(100 * (v - x[key][k])) if v is not None and x[key].get(k) is not None else None)
                             for k, v in r[key].items()}


def _strip(rows):
    for r in rows:
        if "report" not in r:  # with-playoffs / playoffs-only rows: raw numbers for the table text
            r["x_ap"] = round(r["_ap"], 3) if r.get("_ap") is not None else None
            r["x_sch"] = round(r["_sch"], 2) if r.get("_sch") is not None else None
            r["x_tal"] = round(r["_tal"], 2) if r.get("_tal") is not None else None
        for k in ("_tal", "_pts", "_ap", "_sch"):
            r.pop(k, None)
    return rows


def _safe(f, *a):
    try:
        return f(*a)
    except Exception as e:
        print(f"{f.__name__} skipped: {e}")
        return None


def season_depth(s, w, t):
    """League > Deep stats > Variance & depth: how much of each team's scoring came from its two best players,
    and how it scored (per cap game) in weeks one of its top three missed 2+ games while rostered. Regular
    season, finished weeks."""
    reg = w[(~w.playoff) & w.result.isin(["W", "L", "T"]) & w.cap.notna() & (w.cap > 0)]
    d = t["daily"]
    if reg.empty or d.empty:
        return None
    mp_ok = set(zip(reg.team_id.astype(int), reg.mp.astype(int)))
    d = d[[(int(a), int(b)) in mp_ok for a, b in zip(d.team_id, d.mp)]]
    pg = t["pro_games"]
    d = d.assign(missed=[(int(pro) in pg.get(int(sp), ())) and gp == 0 for pro, sp, gp in zip(d.pro, d.sp, d.gp)])
    names = dict(zip(d.player_id, d.name))
    out = []
    for tid, g in d.groupby("team_id"):
        cnt = g[g.counted.astype(bool)]
        tot = float(cnt.pts.sum())
        if tot <= 0:
            continue
        by = cnt.groupby("player_id").pts.sum().sort_values(ascending=False)
        top3 = [int(x) for x in by.index[:3]]
        miss = g[g.player_id.isin(top3)].groupby(["mp", "player_id"]).missed.sum()
        out_mps = {int(mp) for (mp, _), n in miss.items() if n >= 2}
        wk = reg[reg.team_id == tid]
        o, f = wk[wk.mp.isin(out_mps)], wk[~wk.mp.isin(out_mps)]
        ppc = lambda x: float(x.pts.sum() / x.cap.sum()) if len(x) and x.cap.sum() else None
        po, pf_ = ppc(o), ppc(f)
        out.append({"team_id": int(tid), "top2_share": round(float(by.iloc[:2].sum()) / tot, 3),
                    "top": [{"id": int(i), "name": names.get(i), "pts": round(float(by[i]), 1), "share": round(float(by[i]) / tot, 3)} for i in by.index[:3]],
                    "out_weeks": len(o), "full_weeks": len(f),
                    "out_ppc": round(po, 2) if po is not None else None, "full_ppc": round(pf_, 2) if pf_ is not None else None,
                    "drop": round(po / pf_ - 1, 3) if po is not None and pf_ else None,
                    "missed": {names.get(int(p)) or str(p): int(n) for p, n in g[g.player_id.isin(top3)].groupby("player_id").missed.sum().items()}})
    return {"teams": sorted(out, key=lambda r: -r["top2_share"])}


POOL_KEYS = ("process", "results", "depth_drop", "vs_odds", "opp_luck", "opp_str", "boom", "top2")


def team_stats(s, w, rows, var, dep, complete):
    """Team page report card: one row per team-season with the new graded stats (per week where it's a count),
    plus whether it belongs in the all-time pools (complete season, team still managing)."""
    reg = w[(~w.playoff) & w.result.isin(["W", "L", "T"])]
    if reg.empty:
        return []
    bad = reg.assign(u=reg.unused_games.fillna(reg.cap.fillna(0) - reg.gp.fillna(0)))
    bad = bad[bad.u >= INACTIVE_UNUSED].groupby("team_id").size()
    inactive = {int(t) for t, n in bad.items() if n >= INACTIVE_WEEKS}
    at = {(int(m), int(t)): r for m, t, r in zip(reg.mp, reg.team_id, reg.to_dict("records"))}
    avg = {}
    for mp, g in reg.groupby("mp"):
        e = g.e0[g.e0 > 0]
        avg[int(mp)] = (float(g.pts.mean()), float(e.mean()) if len(e) == len(g) else None)
    V = {r["team_id"]: r for r in (var or {}).get("teams", [])}
    D = {r["team_id"]: r for r in (dep or {}).get("teams", [])}
    eff = dict(zip(rows.team_id.astype(int), rows.efficiency))
    owner = dict(zip(rows.team_id.astype(int), rows.owner_id))
    out = []
    for tid, g in reg.groupby("team_id"):
        tid = int(tid)
        lg = g[g.lineup2.notna() & (g.gp > 0)]
        luck, stren = [], []
        for mp, opp in zip(g.mp, g.opp_id):
            if not _ok(opp):
                continue
            o, a = at.get((int(mp), int(opp))), avg.get(int(mp))
            if o is None or a is None or a[1] is None or not (o.get("e0") or 0) > 0:
                continue
            stren.append(o["e0"] - a[1])
            luck.append((o["pts"] - a[0]) - (o["e0"] - a[1]))
        v, d = V.get(tid) or {}, D.get(tid) or {}
        n = len(g)
        out.append({
            "season": s, "team_id": tid, "owner_id": owner.get(tid), "weeks": n,
            "pool": bool(complete) and tid not in inactive,
            "process": round(float(lg.lineup2.sum() / lg.gp.sum()), 3) if len(lg) and lg.gp.sum() else None,
            "results": round(float(eff[tid]), 4) if _ok(eff.get(tid)) else None,
            "depth_drop": d.get("drop"),
            "vs_odds": round(v["vs_odds"] / v["weeks"], 4) if v.get("weeks") else None,
            "vs_odds_total": v.get("vs_odds"),
            # opponents' luck from your side: + = they ran cold (good for you)
            "opp_luck": round(-float(np.mean(luck)), 1) if luck else None,
            "opp_str": round(float(np.mean(stren)), 1) if stren else None,
            "boom": v.get("boom"), "top2": d.get("top2_share"),
        })
    return out


def _pools(rows):
    return {k: sorted(r[k] for r in rows if r["pool"] and _ok(r.get(k))) for k in POOL_KEYS}


def _pregame_probs():
    bt = SITE_DATA / "backtest.json"
    if not bt.exists():
        return {}
    return {(int(r["season"]), int(r["mp"]), int(r["team_id"])): float(r["p"])
            for r in json.loads(bt.read_text(encoding="utf-8")).get("pregame_probs", [])}


def season_variance(s, w, t):
    """League > Deep stats > Variance: how boom-or-bust each team is and whether it won more or less than the
    pregame odds said. Regular-season weeks with a result."""
    reg = w[(~w.playoff) & w.result.isin(["W", "L", "T"]) & w.e0.notna() & (w.e0 > 0) & w.opp_id.notna()]
    if len(reg) < 16:
        return None
    resid = reg.pts - reg.e0
    lg_sd = float(resid.std())
    # pregame odds: the backtest (finished seasons), live snapshots taken before a week's first game (this
    # season), else a normal approximation from the two teams' pregame expected points
    probs, src = {}, {}
    bt = SITE_DATA / "backtest.json"
    if bt.exists():
        for r in json.loads(bt.read_text(encoding="utf-8")).get("pregame_probs", []):
            if r["season"] == s:
                probs[(int(r["mp"]), int(r["team_id"]))] = float(r["p"])
    snap = ROOT / "data" / "history" / f"winprob_{s}.json"
    if snap.exists():
        start = dict(zip(t["caps"].mp, t["caps"].sp_start))
        seen = set()
        for x in json.loads(snap.read_text(encoding="utf-8")):
            if x["mp"] in seen:
                continue
            seen.add(x["mp"])
            if x["sp"] > start.get(x["mp"], -1):
                continue  # first snapshot came after games started: not pregame
            for pr in x["probs"].values():
                for tid, pv in pr.items():
                    probs.setdefault((int(x["mp"]), int(tid)), float(pv))
    e0_of = dict(zip(zip(reg.mp, reg.team_id), reg.e0))
    d_e0 = [e - e0_of.get((m, o), e) for m, o, e in zip(reg.mp, reg.opp_id, reg.e0)]
    m_sd = float(np.std((reg.pts - reg.opp_pts).to_numpy(float) - np.array(d_e0))) or 1.0
    res_v = {"W": 1.0, "T": 0.5, "L": 0.0}
    rows = []
    for (m, tid, d, r) in zip(reg.mp, reg.team_id, d_e0, reg.result):
        p = probs.get((int(m), int(tid)))
        approx = p is None
        if approx:
            p = 0.5 * (1 + math.erf(d / (m_sd * math.sqrt(2))))
        rows.append((int(tid), p, res_v[r], approx))
    # the league's typical team swing (median team SD, so one team that stopped managing can't skew it): 1.0x = typical
    t_sd = [float(x.std()) for _, x in resid.groupby(reg.team_id) if len(x) > 2]
    lg_sd = float(np.median(t_sd)) if t_sd else lg_sd
    out = []
    for tid, g in reg.groupby("team_id"):
        mine = [x for x in rows if x[0] == int(tid)]
        dog = [x for x in mine if x[1] < 0.45]
        fav = [x for x in mine if x[1] > 0.55]
        r_t = resid[reg.team_id == tid]
        out.append({"team_id": int(tid), "weeks": len(mine),
                    "boom": round(float(r_t.std()) / lg_sd, 2) if len(r_t) > 2 and lg_sd else None,
                    "sd": round(float(r_t.std()), 1) if len(r_t) > 2 else None,
                    "pts_sd": round(float(g.pts.std()), 1) if len(g) > 2 else None,
                    "dog_n": len(dog), "dog_w": sum(x[2] for x in dog), "dog_x": round(sum(x[1] for x in dog), 2),
                    "fav_n": len(fav), "fav_w": sum(x[2] for x in fav), "fav_x": round(sum(x[1] for x in fav), 2),
                    "wins": sum(x[2] for x in mine), "x_wins": round(sum(x[1] for x in mine), 2),
                    "vs_odds": round(sum(x[2] - x[1] for x in mine), 2)})
    return {"league_sd": round(lg_sd, 1), "games": len(rows), "approx": sum(x[3] for x in rows),
            "teams": sorted(out, key=lambda r: -(r["boom"] or 0))}


def write_ranks(built):
    """site/data/ranks.json: every finished team-season and team-week with step points and percentiles
    (History > Luck & skill ranks), three ways: regular season, with playoffs, playoffs only."""
    weeks, weeks_po, seasons, seasons_with, seasons_po = [], [], [], [], []
    lg = {}  # season -> (league talent per week, league points per week), active teams, regular season
    for s, b in built.items():
        w, rows = b[1], b[2]
        if "pickups" not in w:
            continue
        name = dict(zip(rows.team_id, rows.name))
        owner = dict(zip(rows.team_id, rows.owner_id))
        reg = w[~w.playoff & w.result.notna()]
        good = [r for r in reg.to_dict("records") if all(_ok(r.get(k)) for k in RANK_FIELDS) and r["gp"] > 0]
        po_good = [r for r in _playoff_rows(w).to_dict("records") if all(_ok(r.get(k)) for k in RANK_FIELDS) and r["gp"] > 0]
        try:
            import draft as draft_mod
            ppw = draft_mod.points_per_win(b[0]["matchups"]) or 600.0
        except Exception:
            ppw = 600.0
        # teams that stopped managing: 3+ weeks with 15+ unused cap games (weeks with no games at all count)
        bad_weeks = {}
        for r in reg.to_dict("records"):
            u = r.get("unused_games") if _ok(r.get("unused_games")) else ((r.get("cap") or 0) - (r.get("gp") or 0))
            if (u or 0) >= INACTIVE_UNUSED:
                bad_weeks[int(r["team_id"])] = bad_weeks.get(int(r["team_id"]), 0) + 1
        inactive = {t for t, n in bad_weeks.items() if n >= INACTIVE_WEEKS}
        # luck in wins: point luck vs the season's league average (active teams, regular season), plus schedule luck
        res_v = {"W": 1.0, "T": 0.5, "L": 0.0}
        act_luck = [r["availability"] + r["perf2"] for r in good if int(r["team_id"]) not in inactive]
        mean_luck = float(np.mean(act_luck)) if act_luck else 0.0
        # total luck in wins = player luck (all-play share with vs without the luck points, from
        # add_breakdown_percentiles) + matchup luck (result minus all-play share). Adds up to: record minus
        # what the luck-free scores would have earned
        for r in good + po_good:
            ap = r.get("allplay_w")
            pl = float(r["luck_w"]) if _ok(r.get("luck_w")) else 0.0
            ml = (res_v.get(r["result"], 0.5) - float(ap)) if _ok(ap) else 0.0
            r["pl_w"], r["ml_w"], r["luck_w"] = pl, ml, pl + ml
            r["luck_lev"] = float(r["luck_lev"]) if _ok(r.get("luck_lev")) else 0.0
            lc = float(r["availability"]) + float(r["perf2"]) - MU * float(r["gp"])
            margin = float(r["pts"]) - float(r["opp_pts"]) if _ok(r.get("opp_pts")) else 0.0
            r["won_luck"] = int(r["result"] == "W" and 0 < margin < lc)
            r["lost_luck"] = int(r["result"] == "L" and lc < margin < 0)
        act_t = [r for r in good if int(r["team_id"]) not in inactive and _ok(r.get("talent")) and _ok(r.get("actual")) and (r.get("cap") or 0) > 0]
        if act_t:
            lg[s] = (float(np.mean([r["talent"] / r["cap"] for r in act_t])), float(np.mean([r["actual"] / r["cap"] for r in act_t])))
        for r in good + po_good:
            po = bool(r.get("playoff"))
            (weeks_po if po else weeks).append({
                "season": s, "mp": int(r["mp"]), "team_id": int(r["team_id"]), "owner_id": owner.get(r["team_id"]),
                "luck_w": round(r["luck_w"], 3), "luck_w_pw": round(r["luck_w"], 3), "pl_w": round(r["pl_w"], 3), "ml_w": round(r["ml_w"], 3),
                "inactive": int(r["team_id"]) in inactive, "po": po, "tier": r.get("tier") if po else None,
                "name": name.get(r["team_id"]), "opp_id": int(r["opp_id"]) if _ok(r.get("opp_id")) else None,
                "matchup_id": int(r["matchup_id"]), "pts": r["pts"], "opp_pts": r["opp_pts"], "result": r["result"],
                "lined": int(r.get("lined_games") or 0) if _ok(r.get("lined_games")) else 0,
                **{k: round(float(r[k]), 1) for k in RANK_FIELDS},
                **{k: (round(float(r[k]), 1) if _ok(r.get(k)) else None) for k in DVT_FIELDS}})
        by_t = lambda rs: {tid: [r for r in rs if int(r["team_id"]) == tid] for tid in {int(r["team_id"]) for r in rs}}
        reg_t, po_t = by_t(good), by_t(po_good)
        for row in rows.to_dict("records"):
            tid = int(row["team_id"])
            args = (s, row)
            tail = (bool(b[0]["complete"]), inactive, bad_weeks)
            if reg_t.get(tid):
                x = _season_row(*args, _roll(reg_t[tid]), *tail)
                pt = _roll(po_t.get(tid, []))
                x.update({"po_weeks": pt["po_weeks"], "po_w": pt["po_w"], "po_l": pt["po_l"], "po_t": pt["po_t"],
                          "small": 0 < pt["po_weeks"] <= 2})
                seasons.append(x)
                seasons_with.append(_season_row(*args, _roll(reg_t[tid] + po_t.get(tid, [])), *tail))
            if po_t.get(tid):
                seasons_po.append(_season_row(*args, _roll(po_t[tid]), *tail))
    seasons = _rank_rows(seasons)
    add_reports(built, seasons)
    seasons_with, seasons_po = _rank_rows(seasons_with), _rank_rows(seasons_po)
    _extra_pcts(seasons, lg)  # same per-game method in all three views, so the arrows compare like with like
    _extra_pcts(seasons_with, lg)
    _extra_pcts(seasons_po, lg)
    _deltas(seasons_with, seasons)
    _deltas(seasons_po, seasons)
    _playoff_run(seasons, seasons_po)
    weeks_with = _rank_rows([dict(r) for r in weeks + weeks_po])
    weeks_po = _rank_rows([dict(r) for r in weeks_po])
    sticky = _safe(_stickiness, seasons)
    dpw = sorted(r["difficulty"] / r["dvt_weeks"] for r in seasons if r.get("dvt_weeks") and not r.get("inactive"))
    cuts = [round(float(np.quantile(dpw, q)), 1) for q in (1 / 3, 2 / 3)] if len(dpw) >= 6 else None
    write("ranks.json", {"stickiness": sticky, "difficulty_cuts": cuts, "seasons": _strip(seasons), "seasons_with": _strip(seasons_with), "seasons_po": _strip(seasons_po),
                         "weeks": _rank_rows(weeks), "weeks_with": weeks_with, "weeks_po": weeks_po})
    print(f"ranks: {len(seasons)} team-seasons ({len(seasons_po)} with playoff weeks), {len(weeks)} team-weeks + {len(weeks_po)} playoff weeks")


def write_yardstick(built):
    """site/data/yardstick.json: what points mean in wins in this league, per season and all-time.
      week_sd       spread of team scores within the same week (teams that stopped managing left out)
      ppw           season points that buy one extra win = week_sd x sqrt(4 pi): the win-chance slope near even
                    (wins = weeks x (Phi(edge / (sqrt 2 week_sd)) - 1/2)), so wins and win chance agree
      The site uses the all-time numbers for every season (one scale everywhere) with each season's length.
      reg_weeks     regular-season matchup weeks (bye weeks left out)
      pts_per_game  league points per counted game (so pts/wk can read as extra games a week)
      pw_pcts       every team-season's points per week vs its season's league average, sorted (rank a number)"""
    K = math.sqrt(4 * math.pi)
    seasons, devs, allw = {}, [], []
    for s, b in built.items():
        t, w = b[0], b[1]
        reg = w[~w.playoff.astype(bool) & w.result.notna()]
        if len(reg) < 8:
            continue
        u = reg.unused_games.where(reg.unused_games.notna(), reg.cap - reg.gp)
        bad = (u >= INACTIVE_UNUSED).groupby(reg.team_id).sum()
        reg = reg[~reg.team_id.isin(bad[bad >= INACTIVE_WEEKS].index)]
        allw.append(reg)
        m = t["matchups"]
        sd = float(reg.groupby("mp").pts.std().mean())
        seasons[str(s)] = {
            "ppw": round(sd * K, 1),
            "week_sd": round(sd, 1),
            "reg_weeks": int(m[~m.playoff & m.opp_id.notna()].mp.nunique()),  # a league-wide bye week counts for nothing
            "avg_week": round(float(reg.pts.mean()), 1),
            "pts_per_game": round(float(reg.pts.sum() / max(reg.gp.sum(), 1)), 2),
            "median_margin": round(float((reg.pts - reg.opp_pts).abs().median()), 1),
        }
        dev = reg.pts - reg.groupby("mp").pts.transform("mean")
        per = dev.groupby(reg.team_id).agg(["mean", "size"])
        devs += [round(float(v), 1) for v, n in zip(per["mean"], per["size"]) if n >= 3]
    if not seasons:
        return
    a = pd.concat(allw)
    margins = (a.pts - a.opp_pts).to_numpy(float)
    sd_all = float(np.mean([v["week_sd"] for v in seasons.values()]))
    out = {"seasons": seasons, "all": {
        "ppw": round(sd_all * K, 1),
        "week_sd": round(sd_all, 1),
        "reg_weeks": int(round(np.mean([v["reg_weeks"] for v in seasons.values()]))),
        "avg_week": round(float(a.pts.mean()), 1),
        "pts_per_game": round(float(a.pts.sum() / max(a.gp.sum(), 1)), 2),
        "median_margin": round(float(np.median(np.abs(margins))), 1)},
        "pw_pcts": sorted(devs)}
    write("yardstick.json", out)
    print(f"yardstick: {out['all']['ppw']:.0f} pts per win, week sd {out['all']['week_sd']:.0f}, {len(devs)} team-seasons")


STICKY_KEYS = ["win", "talent", "scoring", "schedule", "who", "pickups", "lineup", "unused", "perf", "luck", "decisions"]


def _stickiness(seasons):
    """History > Luck & skill ranks: does a stat carry over from one season to the next for the same owner?
    Pearson r between back-to-back regular seasons (complete, still managing), on adjusted percentiles
    (win % raw). Skill should repeat; luck shouldn't."""
    ok = [r for r in seasons if r.get("complete") and not r.get("inactive")]
    at = {(r["owner_id"], int(r["season"])): r for r in ok}

    def val(r, k):
        if k == "win":
            g = r["w"] + r["l"] + r["t"]
            return (r["w"] + 0.5 * r["t"]) / g if g else None
        return (r.get("adj") or {}).get(k)
    out = []
    for k in STICKY_KEYS:
        xs, ys = [], []
        for (o, s), r in at.items():
            n = at.get((o, s + 1))
            if n is None:
                continue
            a, b = val(r, k), val(n, k)
            if _ok(a) and _ok(b):
                xs.append(float(a)); ys.append(float(b))
        if len(xs) < 5 or np.std(xs) == 0 or np.std(ys) == 0:
            out.append({"key": k, "n": len(xs), "r": None})
            continue
        r_ = float(np.corrcoef(xs, ys)[0, 1])
        z, se = np.arctanh(max(min(r_, 0.999), -0.999)), 1 / np.sqrt(max(len(xs) - 3, 1))
        out.append({"key": k, "n": len(xs), "r": round(r_, 3),
                    "lo": round(float(np.tanh(z - 1.645 * se)), 3), "hi": round(float(np.tanh(z + 1.645 * se)), 3),
                    "pairs": [[round(x, 3), round(y, 3)] for x, y in zip(xs, ys)]})
    pairs = sorted({s for (_, s) in at if any((o, s + 1) in at for (o, _) in at)})
    return {"stats": out, "seasons": [f"{s}" for s in pairs]}


def _playoff_run(seasons, seasons_po):
    """Report card: the playoff run vs the regular season, per week."""
    po = {(r["season"], r["team_id"]): r for r in seasons_po}
    pw = lambda r, k: r[k] / max(r["weeks"], 1)
    for r in seasons:
        x = po.get((r["season"], r["team_id"]))
        if not x or not r.get("report"):
            continue
        dec = lambda q: pw(q, "pickups") + pw(q, "lineup2") + pw(q, "unused")
        r["report"]["po_run"] = {
            "weeks": x["weeks"], "w": x["po_w"], "l": x["po_l"], "t": x["po_t"], "small": x["weeks"] <= 2,
            "luck_reg": r["all"].get("luck"), "luck_po": x["all"].get("luck"),
            "dec_reg": r["all"].get("decisions"), "dec_po": x["all"].get("decisions"),
            "talent_reg": r["all"].get("talent"), "talent_po": x["all"].get("talent"),
            "luck_w": x["luck_w"], "dec_pw_reg": round(dec(r), 1), "dec_pw_po": round(dec(x), 1),
            "talent_pg_reg": round(r["_tal"], 1) if r.get("_tal") is not None else None,
            "talent_pg_po": round(x["_tal"], 1) if x.get("_tal") is not None else None,
        }


def _ordinal(n):
    return f"{n}{'th' if 11 <= n % 100 <= 13 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def add_reports(built, seasons):
    """Per team-season report: proven roster talent, scoring & schedule, the playoff run and a one-line
    story. Adds talent / scoring / schedule to the 'all' and 'adj' percentile sets so the table can sort."""
    draft = json.loads((SITE_DATA / "draft.json").read_text(encoding="utf-8")) if (SITE_DATA / "draft.json").exists() else {}
    odds_h = json.loads((SITE_DATA / "odds_history.json").read_text(encoding="utf-8")) if (SITE_DATA / "odds_history.json").exists() else {}
    by_key = {(r["season"], r["team_id"]): r for r in seasons}
    for s, b in built.items():
        w, rows = b[1], b[2]
        if "talent" not in w:
            continue
        names = dict(zip(rows.team_id, rows.name))
        reg = w[~w.playoff & w.result.notna() & w.talent.notna() & w.e0x.notna()]
        if reg.empty:
            continue
        per = reg.groupby("team_id").agg(talent=("talent", "mean"), e0x=("e0x", "mean"), pts=("actual", "mean"), n=("mp", "size"),
                                         who=("availability", "mean"), perf=("perf2", "mean"), pick=("pickups", "mean"),
                                         lineup=("lineup2", "mean"), unused=("unused", "mean"), unused_g=("unused_games", "sum"))
        per["luck"] = per.who + per.perf
        per["dec"] = per.pick + per.lineup + per.unused
        # projections vs players' true level (not the team's doing): what's left so the parts add up exactly
        per["gap"] = per.pts - per.talent - per.luck - per.dec
        active = [t for t in per.index if not (by_key.get((s, int(t))) or {}).get("inactive")]
        A = per.loc[active] if active else per
        lg = {k: float(A[k].mean()) for k in ("talent", "luck", "dec", "gap", "pts")}
        talent_rank = A.talent.rank(ascending=False, method="min").astype(int).to_dict()
        dsn = (draft.get("seasons") or {}).get(str(s)) or {}
        dg = {g["team_id"]: g.get("grade") for g in dsn.get("grades", [])}
        wg = {g["team_id"]: g.get("grade") for g in dsn.get("waivers", [])}
        po = w[w.playoff & w.result.notna()]
        trow = {int(r["team_id"]): r for r in rows.to_dict("records")}
        for tid, x in per.iterrows():
            r = by_key.get((s, int(tid)))
            if r is None:
                continue
            t = trow.get(int(tid), {})
            run = []
            for pw in po[po.team_id == tid].sort_values("mp").to_dict("records"):
                opp = po[(po.mp == pw["mp"]) & (po.team_id == pw.get("opp_id"))]
                pct = pw.get("pct") if isinstance(pw.get("pct"), dict) else {}
                run.append({"mp": int(pw["mp"]), "tier": pw.get("tier"), "opp_id": _num(pw.get("opp_id")),
                            "opp": names.get(pw.get("opp_id")), "pts": _num(pw.get("pts")), "opp_pts": _num(pw.get("opp_pts")),
                            "result": pw.get("result"), "luck": pct.get("luck"), "luck_w": _num(pw.get("luck_w")), "luck_lev": _num(pw.get("luck_lev")),
                            "decisions": round(float((pw.get("pickups") or 0) + (pw.get("lineup2") or 0) + (pw.get("unused") or 0)), 1),
                            "talent": round(float(pw["talent"]), 1) if _ok(pw.get("talent")) else None,
                            "opp_talent": round(float(opp.talent.iloc[0]), 1) if len(opp) and _ok(opp.talent.iloc[0]) else None})
            oh = (odds_h.get(str(s)) or {}).get(str(int(tid))) or {}
            r["report"] = {
                "talent_pw": round(float(x.talent), 1), "talent_vs": round(float(x.talent) - lg["talent"], 1),
                "talent_rank": talent_rank.get(tid), "teams": len(A),
                "draft_grade": dg.get(int(tid)), "pickup_grade": wg.get(int(tid)),
                "pts_pw": round(float(x.pts), 1), "pts_vs": round(float(x.pts) - lg["pts"], 1), "lg_pts": round(lg["pts"], 1),
                # points per week vs the league average = talent + luck + decisions + projection gap (exact)
                "split": {"talent": round(float(x.talent) - lg["talent"], 1), "luck": round(float(x.luck) - lg["luck"], 1),
                          "decisions": round(float(x.dec) - lg["dec"], 1), "gap": round(float(x.gap) - lg["gap"], 1)},
                "allplay": _num(t.get("allplay_pct")), "exp_w": _num(t.get("exp_w")), "sched": _num(t.get("luck")),
                "luck_w": r.get("luck_w"), "inactive": r.get("inactive"), "inactive_weeks": r.get("inactive_weeks"),
                "unused_games": int(x.unused_g), "weeks": int(x.n), "playoffs": run,
                "title_odds_in": oh.get("title", [None])[-1] if oh.get("title") else None,
            }
    allr = [r for r in seasons if r.get("report")]
    act = [r for r in allr if not r.get("inactive")]
    for k, f in (("talent", lambda r: r["report"]["talent_vs"] / max(r["report"]["lg_pts"], 1)),
                 ("scoring", lambda r: r["report"]["allplay"]), ("schedule", lambda r: r["report"]["sched"])):
        vals = sorted(f(r) for r in act if f(r) is not None)
        for r in allr:
            v = f(r)
            p_ = expected.percentile(vals, v) if v is not None else None
            r["all"][k] = p_
            r["adj"][k] = p_
    for r in allr:
        r["report"]["story"] = _story(r)


def _story(r):
    """One plain-English line on how the season went and why."""
    p, rep = r["all"], r["report"]
    parts = []
    tr, n = rep.get("talent_rank"), rep["teams"]
    if r.get("inactive"):
        parts.append(f"Stopped managing for {rep['inactive_weeks']}+ weeks")
    elif tr == 1:
        parts.append("Most talented roster in the league")
    elif tr == 2:
        parts.append("2nd most talented roster")
    elif tr is not None and tr >= n - 1:
        parts.append(f"{'Least' if tr == n else '2nd least'} talented roster")
    elif tr is not None:
        parts.append(f"Mid-pack roster ({_ordinal(tr)} of {n} in proven talent)")
    dec = p.get("decisions")
    if not r.get("inactive"):
        if dec is not None and dec < 0.25:
            why = f"{rep['unused_games']} unused cap games" if rep["unused_games"] >= 20 else "lineup choices"
            parts.append(f"left points on the table ({why}, {fmt_signed(rep['split']['decisions'])}/wk vs avg)")
        elif dec is not None and dec > 0.75:
            parts.append(f"got the most out of it ({fmt_signed(rep['split']['decisions'])}/wk vs avg from decisions)")
    lw = rep.get("luck_w")
    if lw is not None and lw >= 1.5:
        parts.append(f"lucky (+{lw:.1f} wins from health, hot weeks and matchups)")
    elif lw is not None and lw <= -1.5:
        parts.append(f"unlucky (−{abs(lw):.1f} wins from injuries, cold weeks and matchups)")
    rec = f"{r['w']}-{r['l']}" + (f"-{r['t']}" if r.get("t") else "")
    line = ", ".join(parts) + f"; went {rec}"
    if r.get("seed"):
        line += f" as the {_ordinal(int(r['seed']))} seed"
    wb = [x for x in rep["playoffs"] if x.get("tier") == "WINNERS_BRACKET"]
    if r.get("champion"):
        margins = ", ".join(fmt_signed((x["pts"] or 0) - (x["opp_pts"] or 0)) for x in wb if x["result"] == "W")
        line += f", then won the title ({margins})"
    elif r.get("runner_up"):
        line += ", then lost in the final"
    elif wb and any(x["result"] == "L" for x in wb):
        lost = next(x for x in wb if x["result"] == "L")
        line += f", out in the playoffs by {abs((lost['pts'] or 0) - (lost['opp_pts'] or 0)):.0f}"
    elif r.get("complete") and not wb:
        line += ", missed the playoffs"
    return line + "."


def fmt_signed(v):
    v = round(float(v))
    return f"+{v:,}" if v > 0 else f"−{abs(v):,}" if v < 0 else "0"


def _acc(errs):
    """Average miss, bias and share of games beating projection for a list of (actual - projection)."""
    if not errs:
        return None
    a = np.array(errs, float)
    return {"n": int(len(a)), "mae": round(float(np.abs(a).mean()), 2), "bias": round(float(a.mean()), 2),
            "beat": round(float((a > 0).mean() + 0.5 * (a == 0).mean()), 3)}


def write_games_and_scorecard(built):
    """site/data/games_{season}.json: every rostered player's games each week (projection, its sources,
    chance to play / start, result), and site/data/projections.json: how good those projections were."""
    card = {"seasons": {}, "sources": None}
    src_err = {"line": [], "sleeper": [], "model": [], "blend": []}
    for s, b in built.items():
        games = expected.GAMES.get(s) or {}
        if not games:
            continue
        write(f"games_{s}.json", games)
        rows = b[2]
        names = dict(zip(rows.team_id, rows.name))
        reg_mps = set(b[1][~b[1].playoff].mp)
        by_week, by_team, all_e = {}, {}, []
        for key, players in games.items():
            mp, tid = (int(x) for x in key.split("-"))
            for gl in players.values():
                for g in gl:
                    if g.get("pts") is None:
                        continue
                    e = g["pts"] - g["proj"]
                    all_e.append(e)
                    by_week.setdefault(mp, []).append(e)
                    if g.get("c") and mp in reg_mps:
                        by_team.setdefault(tid, []).append(e)
                    if g.get("parts") and g["parts"][2] is not None and g["parts"][1] is not None:
                        md, sl, ln = g["parts"]
                        src_err["model"].append(g["pts"] - md)
                        src_err["sleeper"].append(g["pts"] - sl)
                        src_err["line"].append(g["pts"] - ln)
                        src_err["blend"].append(e)
        card["seasons"][str(s)] = {
            "overall": _acc(all_e),
            "weeks": [{"mp": mp, **_acc(v)} for mp, v in sorted(by_week.items())],
            "teams": sorted([{"team_id": int(t), "name": names.get(t), **_acc(v)} for t, v in by_team.items()],
                            key=lambda x: -x["beat"]),
        }
    if src_err["blend"]:
        card["sources"] = {k: _acc(v) for k, v in src_err.items()}
    write("projections.json", card)
    tot = card["seasons"].get(str(max(card["seasons"], key=int))) if card["seasons"] else None
    print(f"projections: {sum((v['overall'] or {}).get('n', 0) for v in card['seasons'].values())} games graded"
          + (f"; sources {({k: v['mae'] for k, v in card['sources'].items()})}" if card["sources"] else ""))


def add_breakdown_percentiles(built):
    """Percentile of every step for every finished team-week (per counted game, vs every team-week on
    record) and a season roll-up per team (vs every team-season), the same scale the live card uses."""
    weeks = []
    for s, b in built.items():
        w = b[1]
        if "pickups" not in w:
            continue
        reg = w[~w.playoff & w.result.notna() & w.pickups.notna()]
        weeks += reg[list(RANK_FIELDS)].to_dict("records")
    H = expected.step_history(weeks)
    global MU, LUCK_SCALE
    MU = expected.luck_mean_pg(H)
    scale_rows = []

    seasons_rows = []
    for s, b in built.items():
        w = b[1]
        if "pickups" not in w:
            continue
        # no percentiles for an eliminated team's week where it gave up (under 90% of the cap): not a real week
        w["pct"] = [(expected.step_percentiles(r, H) if all(_ok(r.get(k)) for k in RANK_FIELDS) and r["gp"] > 0
                     and r.get("counts", True) is not False else None)
                    for r in w.to_dict("records")]
        # player luck in wins: all-play share with vs without the luck points (centered on the average week)
        lw = []
        for r in w.to_dict("records"):
            ok = r.get("result") is not None and r.get("result") == r.get("result") and _ok(r.get("availability")) and _ok(r.get("perf2")) and _ok(r.get("pts"))
            if not ok or not r.get("gp"):
                lw.append(None)
                continue
            og = w[(w.mp == r["mp"]) & (w.team_id != r["team_id"]) & w.result.notna()].to_dict("records")
            others = [float(o["pts"]) for o in og if _ok(o.get("pts"))]
            free = [float(o["pts"]) - ((float(o["availability"]) + float(o["perf2"]) - MU * float(o["gp"]))
                                       if _ok(o.get("availability")) and _ok(o.get("perf2")) and o.get("gp") else 0.0)
                    for o in og if _ok(o.get("pts"))]
            lp = float(r["availability"]) + float(r["perf2"]) - MU * float(r["gp"])
            lw.append(expected.player_luck_w(float(r["pts"]), lp, others, others_free=free))
        w["luck_w"] = lw
        reg = w[~w.playoff & w.result.notna() & w.pickups.notna()]
        for tid, g in reg.groupby("team_id"):
            seasons_rows.append((s, tid, g))
        for r in reg.to_dict("records"):
            p_ = (r.get("pct") or {}).get("luck") if isinstance(r.get("pct"), dict) else None
            if p_ is not None and r.get("luck_w") is not None:
                scale_rows.append((p_, float(r["availability"]) + float(r["perf2"]) - MU * float(r["gp"]), r["luck_w"]))
    bands = [(0, .05, "Bottom 5%"), (.05, .15, "5–15th"), (.15, .4, "15–40th"), (.4, .6, "40–60th"),
             (.6, .85, "60–85th"), (.85, .95, "85–95th"), (.95, 1.01, "Top 5%")]
    LUCK_SCALE = []
    for lo, hi, lab in bands:
        b_ = [x for x in scale_rows if lo <= x[0] < hi]
        if b_:
            LUCK_SCALE.append({"band": lab, "lo": lo, "hi": hi, "n": len(b_), "pts": round(sum(x[1] for x in b_) / len(b_)),
                               "w": round(sum(x[2] for x in b_) / len(b_), 2)})
    # matchup luck percentile (result minus all-play share, vs every regular-season week on record) and
    # luck leverage (player luck in wins minus what its percentile is usually worth)
    res_v = {"W": 1.0, "T": 0.5, "L": 0.0}
    ml_of = lambda r: (res_v[r["result"]] - float(r["allplay_w"])) if r.get("result") in res_v and _ok(r.get("allplay_w")) else None
    ml_hist = sorted(v for b in built.values() if "pickups" in b[1]
                     for r in b[1][~b[1].playoff & b[1].result.notna()].to_dict("records") if (v := ml_of(r)) is not None)
    for s, b in built.items():
        w = b[1]
        if "pickups" not in w:
            continue
        lev = []
        for r, pc in zip(w.to_dict("records"), w["pct"]):
            if isinstance(pc, dict):
                v = ml_of(r)
                if v is not None:
                    pc["matchup"] = expected.percentile(ml_hist, v)
            u = expected.usual_luck_w((pc or {}).get("luck") if isinstance(pc, dict) else None, LUCK_SCALE)
            lev.append(round(r["luck_w"] - u, 3) if u is not None and r.get("luck_w") is not None and r["luck_w"] == r["luck_w"] else None)
        w["luck_lev"] = lev
    # season roll-up and its percentile vs every team-season
    tot = [{k: float(g[k].sum()) for k in RANK_FIELDS} for _, _, g in seasons_rows]
    HS = expected.step_history(tot)
    bd = {}
    for (s, tid, g), t in zip(seasons_rows, tot):
        def agg(col, key, val):
            out = {}
            for lst in g[col].dropna():
                for x in (lst if isinstance(lst, list) else []):
                    o = out.setdefault(x["id"], {"id": x["id"], "name": x["name"], "games": 0, key: 0.0})
                    o["games"] += x.get("games", 0)
                    o[key] += x.get(val, 0.0)
            return sorted(out.values(), key=lambda o: -abs(o[key]))[:4]
        perf = {}
        for lst in g["players"].dropna() if "players" in g else []:
            for x in (lst if isinstance(lst, list) else []):
                o = perf.setdefault(x["id"], {"id": x["id"], "name": x["name"], "games": 0, "pts": 0.0, "proj": 0.0, "bench_games": 0, "bench_pts": 0.0})
                for k in ("games", "pts", "proj", "bench_games", "bench_pts"):
                    o[k] += x.get(k, 0)
        picks = {}
        for lst in g["added"].dropna():
            for x in (lst if isinstance(lst, list) else []):
                o = picks.setdefault(x["id"], {"id": x["id"], "name": x["name"], "games": 0, "counted": 0, "pts": 0.0, "vs_repl": 0.0})
                for k in ("games", "counted", "pts", "vs_repl"):
                    o[k] += x.get(k, 0) or 0
        bd[(s, tid)] = {
            "e0x": float(g.e0x.sum()), "availability": t["availability"], "pickups": t["pickups"], "lineup2": t["lineup2"],
            "unused": t["unused"], "unused_games": int(t["unused_games"]), "perf2": t["perf2"],
            "actual": float(g.actual.sum()), "games_used": int(t["gp"]), "weeks": int(len(g)),
            "cap": int(g.cap.sum()) if "cap" in g else None,
            "repl": round(float(g.repl.mean()), 1) if "repl" in g else None,
            "lined_games": int(g["lined_games"].fillna(0).sum()) if "lined_games" in g else 0,
            "missed": [{**m, "lost": round(m["lost"], 1)} for m in agg("missed", "lost", "lost")],
            "added": sorted([{**a, "pts": round(a["pts"], 1), "vs_repl": round(a["vs_repl"], 1)} for a in picks.values()],
                            key=lambda a: -abs(a["vs_repl"]))[:4],
            "dropped": [], "benched": [{**x, "pts": round(x["pts"], 1)} for x in agg("benched", "pts", "pts")],
            "players": sorted([{**p, "pts": round(p["pts"], 1), "proj": round(p["proj"], 1), "bench_pts": round(p["bench_pts"], 1)}
                               for p in perf.values()], key=lambda p: -p["pts"]),
            "pct": expected.step_percentiles(t, HS),
            "luck_w": round(float(pd.to_numeric(g["luck_w"], errors="coerce").fillna(0).sum()), 2),
        }
    for s, b in built.items():
        rows = b[2]
        rows["breakdown"] = [bd.get((s, tid)) for tid in rows.team_id]


def main():
    if "--fetch" in sys.argv:
        import fetch
        fetch.main()

    seasons = cached_seasons()
    tables = {s: load_season(s, rebuild=s == CURRENT) for s in seasons}
    model = HistoryModel(tables)
    built = {s: build_season(s, tables[s], model) for s in seasons}
    try:
        add_vs_typical(built)
    except Exception as ex:
        print(f"decisions vs typical skipped: {ex}")

    all_teams = pd.concat([b[0]["teams"] for b in built.values()])
    names = franchises.owner_names(all_teams)
    profiles = franchises.owner_profiles(all_teams, CURRENT if CURRENT in built else max(built))
    for p in profiles.values():
        p["logo"] = logos.localize(p["logo"])

    week_cols = ["mp", "matchup_id", "team_id", "opp_id", "owner_id", "opp_owner_id", "pts", "opp_pts", "result",
                 "playoff", "tier", "alive", "use", "counts", "fair", "rank", "opp_rank", "allplay_w", "beat", "n_others", "margin",
                 "week_avg", "bad_beat", "lucky_win", "gp", "opp_gp", "cap", "cap_hit_sp", "opt_pts",
                 "opt_gp", "max_games", "efficiency", "bench_lost", "coaching_loss", "over_cap",
                 "missed_starts", "missed_games", "missed_pts", "missed_top", "cap_deficit", "days",
                 "e0", "e3", "e4", "opp_e4", "slot", "availability", "moves", "lineup", "breakouts", "hot_cold", "actual",
                 "x_result", "flipped", "hot", "cold",
                 "missed", "added", "dropped", "benched", "players", "pct", "lined_games", "games_used",
                 "e0x", "pickups", "lineup2", "unused", "unused_games", "perf2", "repl", "talent", "luck_w", "luck_lev",
                 "fair_best", "loss", "spare", "holes", "dvt_lineup", "dvt_fill", "dvt_pickups", "dvt", "difficulty"]
    team_cols = ["team_id", "owner_id", "name", "abbrev", "logo", "seed", "rank_final", "w", "l", "t", "pf", "pa",
                 "exp_w", "luck", "allplay_pct", "pa_vs_avg", "bad_beats", "lucky_wins", "efficiency",
                 "bench_lost", "coaching_losses", "over_cap_weeks", "cap_deficit", "opp_cap_deficit",
                 "missed_pts", "gp_used", "cap_total", "playoffs", "champion", "runner_up",
                 "e0", "e0x", "e3", "e4", "availability", "moves", "lineup", "breakouts", "hot_cold", "x_actual",
                 "x_w", "x_l", "flips_won", "flips_lost", "breakdown"]

    add_breakdown_percentiles(built)
    try:  # every trade on record, played out and graded; never fails the refresh
        import trades as trades_mod
        trades_mod.history(built, model)
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"trade history skipped: {e}")
    try:  # every trade offer ESPN shows us, judged; never fails the refresh
        import offers
        offers.build(built, model)
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"offers skipped: {e}")
    try:  # every player's games vs projection + the projection scorecard; never fails the refresh
        write_games_and_scorecard(built)
    except Exception as e:
        print(f"projection scorecard skipped: {e}")
    try:  # History > Luck & skill ranks; never fails the refresh
        write_ranks(built)
    except Exception as e:
        print(f"ranks skipped: {e}")
    try:  # how big is a number: points -> wins, per season (site/js/scale.js); never fails the refresh
        write_yardstick(built)
    except Exception as e:
        print(f"yardstick skipped: {e}")

    stat_rows = []
    for s, (t, w, rows, coach, caps, swap, exp_players) in built.items():
        rows = rows.assign(owner_name=rows.owner_id.map(names), logo=rows.logo.map(logos.localize))
        w = w.reindex(columns=list(dict.fromkeys(list(w.columns) + week_cols)))
        rows = rows.reindex(columns=list(dict.fromkeys(list(rows.columns) + team_cols)))
        players = exp_players[exp_players.games >= 3] if len(exp_players) else exp_players
        var, dep = _safe(season_variance, s, w, t), _safe(season_depth, s, w, t)
        write(f"season_{s}.json", {
            "season": s, "complete": t["complete"], "playoff_teams": t["playoff_teams"],
            "caps": caps.drop(columns=["season"]).to_dict("records"),
            "teams": rows[team_cols + ["owner_name"]].to_dict("records"),
            "weeks": w[week_cols].to_dict("records"),
            "schedule_swap": swap,
            "players_expected": players.to_dict("records") if len(players) else [],
            "variance": var,
            "depth": dep,
        })
        stat_rows += _safe(team_stats, s, w, rows, var, dep, t["complete"]) or []

    season_df = pd.concat([b[2] for b in built.values()])
    season_df = season_df.reindex(columns=list(dict.fromkeys(list(season_df.columns) + team_cols)))
    season_df["logo"] = season_df.logo.map(logos.localize)
    weekly_all = pd.concat([b[1].assign(season=s) for s, b in built.items()])
    coach_all = pd.concat([b[3] for b in built.values()])
    done = season_df[season_df.complete]
    write("history.json", {
        "owners": names,
        "profiles": profiles,
        "seasons": season_df[["season", "complete"] + [c for c in team_cols if c != "breakdown"]].to_dict("records"),
        "all_time": franchises.all_time(season_df).to_dict("records"),
        "all_time_complete": franchises.all_time(done).to_dict("records"),
        "h2h": franchises.head_to_head(weekly_all),
        "records": franchises.record_book(weekly_all, coach_all),
        "elo": _safe(franchises.elo, weekly_all, _pregame_probs()),
        "team_stats": stat_rows,
        "pools": _pools(stat_rows),
        "luck_scale": LUCK_SCALE,
    })

    cur = built.get(CURRENT, built[max(built)])[0]
    write("meta.json", {
        "league_name": cur["league_name"], "current_season": CURRENT, "seasons": seasons,
        "latest_sp": int(cur["daily"].sp.max()) if not cur["daily"].empty else None,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    })
    write_odds_history()
    try:  # draft & waiver value (WAR-style); never fails the refresh
        import draft
        draft.build()
    except Exception as e:
        print(f"draft step skipped: {e}")
    try:  # manager tendencies (needs draft.json); never fails the refresh
        import tendencies
        tendencies.build()
    except Exception as e:
        print(f"tendencies step skipped: {e}")
    try:  # Stats tab: every team-season stat in one table (needs the files above)
        import explorer
        explorer.build()
    except Exception as e:
        print(f"explorer step skipped: {e}")
    try:  # History > When luck matters (needs the season files above)
        import luck_study
        luck_study.build(LUCK_SCALE, MU)
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"luck study skipped: {e}")
    try:  # stream or keep: is dropping a player to fill the cap worth it (needs the season files above)
        import stream
        stream.build()
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"stream study skipped: {e}")
    try:  # League > Health: injury cost incl. dropped players, health luck (finished seasons cached)
        import health
        health.build(tables, model, CURRENT)
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"health step skipped: {e}")
    stamp_assets()
    print(f"wrote {len(seasons) + 2} files to {SITE_DATA}")

    if CURRENT in built and not built[CURRENT][0]["complete"]:
        import live
        live.main()
        write_odds_history()  # include the point the live run just recorded
    try:  # day-by-day win chances, swings and clutch (finished seasons cached); never fails the refresh
        import swings
        swings.build()
    except Exception as e:
        print(f"swings step skipped: {e}")
    try:  # Players: every rostered player's games, form and projection luck; never fails the refresh
        import players
        if CURRENT in tables:
            players.build(CURRENT, tables[CURRENT])
        players.build_past(tables)
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"players step skipped: {e}")


if __name__ == "__main__":
    main()
