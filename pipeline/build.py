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
    path = TIDY / f"expected_v8_{season}.pkl"  # v8: + per-game projection rows; proven talent; unused games
    if season != CURRENT and path.exists():
        e, games = pd.read_pickle(path)
        expected.GAMES[season] = games
        return e
    dates = dict(zip(t["calendar"].sp, t["calendar"].date))
    gm = expected.logged_game_mu(dates) if season == CURRENT else {}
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


EXP_COLS = ["e0", "availability", "moves", "lineup", "breakouts", "hot_cold", "actual"]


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
        tot = x.groupby("team_id").agg(**{c: (c, "sum") for c in EXP_COLS + ["e3", "e4", "x_w", "x_l", "flips_won", "flips_lost"]})
        # coaching already has a season "actual" column; keep the breakdown's separate
        rows = rows.merge(tot.rename(columns={"actual": "x_actual"}).reset_index(), on="team_id", how="left")
        b = reg[EXP_COLS].mean()
        print(f"  {season} expected pts, league avg per team-week: " + ", ".join(f"{c} {b[c]:+.1f}" for c in EXP_COLS[1:6]))
    return t, w, rows, coach, caps, luck.schedule_swap(w), exp_players


def _num(v):
    return None if v is None or (isinstance(v, float) and math.isnan(v)) else v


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


def write_ranks(built):
    """site/data/ranks.json: every finished regular-season team-season and team-week with step points
    and percentiles (History > Luck & skill ranks)."""
    weeks, seasons = [], []
    for s, b in built.items():
        w, rows = b[1], b[2]
        if "pickups" not in w:
            continue
        name = dict(zip(rows.team_id, rows.name))
        owner = dict(zip(rows.team_id, rows.owner_id))
        reg = w[~w.playoff & w.result.notna()]
        good = [r for r in reg.to_dict("records") if all(_ok(r.get(k)) for k in RANK_FIELDS) and r["gp"] > 0]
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
        # luck in wins: point luck vs the season's league average (active teams), plus schedule luck
        res_v = {"W": 1.0, "T": 0.5, "L": 0.0}
        act_luck = [r["availability"] + r["perf2"] for r in good if int(r["team_id"]) not in inactive]
        mean_luck = float(np.mean(act_luck)) if act_luck else 0.0
        for r in good:
            ap = r.get("allplay_w")
            r["luck_w"] = (r["availability"] + r["perf2"] - mean_luck) / ppw + ((res_v.get(r["result"], 0.5) - ap) if _ok(ap) else 0.0)
        for r in good:
            weeks.append({"season": s, "mp": int(r["mp"]), "team_id": int(r["team_id"]), "owner_id": owner.get(r["team_id"]),
                          "luck_w": round(r["luck_w"], 3), "luck_w_pw": round(r["luck_w"], 3),
                          "inactive": int(r["team_id"]) in inactive,
                          "name": name.get(r["team_id"]), "opp_id": int(r["opp_id"]) if _ok(r.get("opp_id")) else None,
                          "matchup_id": int(r["matchup_id"]), "pts": r["pts"], "opp_pts": r["opp_pts"], "result": r["result"],
                          "lined": int(r.get("lined_games") or 0) if _ok(r.get("lined_games")) else 0,
                          **{k: round(float(r[k]), 1) for k in RANK_FIELDS}})
        tot = {}
        for r in good:
            t = tot.setdefault(int(r["team_id"]), {k: 0.0 for k in RANK_FIELDS} | {"weeks": 0, "lined": 0, "luck_w": 0.0})
            for k in RANK_FIELDS:
                t[k] += float(r[k])
            t["luck_w"] += r["luck_w"]
            t["weeks"] += 1
            t["lined"] += int(r.get("lined_games") or 0) if _ok(r.get("lined_games")) else 0
        for row in rows.to_dict("records"):
            t = tot.get(int(row["team_id"]))
            if not t:
                continue
            seasons.append({"season": s, "team_id": int(row["team_id"]), "owner_id": row["owner_id"], "name": row["name"],
                            "w": int(row["w"]), "l": int(row["l"]), "t": int(row["t"] or 0), "seed": _num(row.get("seed")),
                            "rank_final": _num(row.get("rank_final")), "champion": bool(row.get("champion")),
                            "runner_up": bool(row.get("runner_up")), "complete": bool(b[0]["complete"]),
                            **{k: round(t[k], 1) for k in RANK_FIELDS}, "weeks": t["weeks"], "lined": t["lined"],
                            "luck_w": round(t["luck_w"], 2), "luck_w_pw": round(t["luck_w"] / max(t["weeks"], 1), 4),
                            "inactive": int(row["team_id"]) in inactive, "inactive_weeks": bad_weeks.get(int(row["team_id"]), 0)})
    seasons = _rank_rows(seasons)
    add_reports(built, seasons)
    write("ranks.json", {"seasons": seasons, "weeks": _rank_rows(weeks)})
    print(f"ranks: {len(seasons)} team-seasons, {len(weeks)} team-weeks")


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
                            "result": pw.get("result"), "luck": pct.get("luck"),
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
        parts.append(f"lucky (+{lw:.1f} wins from health, hot weeks and schedule)")
    elif lw is not None and lw <= -1.5:
        parts.append(f"unlucky (−{abs(lw):.1f} wins from injuries, cold weeks and schedule)")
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

    seasons_rows = []
    for s, b in built.items():
        w = b[1]
        if "pickups" not in w:
            continue
        # no percentiles for an eliminated team's week where it gave up (under 90% of the cap): not a real week
        w["pct"] = [(expected.step_percentiles(r, H) if all(_ok(r.get(k)) for k in RANK_FIELDS) and r["gp"] > 0
                     and r.get("counts", True) is not False else None)
                    for r in w.to_dict("records")]
        reg = w[~w.playoff & w.result.notna() & w.pickups.notna()]
        for tid, g in reg.groupby("team_id"):
            seasons_rows.append((s, tid, g))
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
                 "e0", "e1", "e2", "e3", "e4", "opp_e4", "availability", "moves", "lineup", "breakouts", "hot_cold", "actual",
                 "x_result", "flipped", "hot", "cold",
                 "missed", "added", "dropped", "benched", "players", "pct", "lined_games", "games_used",
                 "e0x", "pickups", "lineup2", "unused", "unused_games", "perf2", "repl", "talent"]
    team_cols = ["team_id", "owner_id", "name", "abbrev", "logo", "seed", "rank_final", "w", "l", "t", "pf", "pa",
                 "exp_w", "luck", "allplay_pct", "pa_vs_avg", "bad_beats", "lucky_wins", "efficiency",
                 "bench_lost", "coaching_losses", "over_cap_weeks", "cap_deficit", "opp_cap_deficit",
                 "missed_pts", "gp_used", "cap_total", "playoffs", "champion", "runner_up",
                 "e0", "e3", "e4", "availability", "moves", "lineup", "breakouts", "hot_cold", "x_actual",
                 "x_w", "x_l", "flips_won", "flips_lost", "breakdown"]

    add_breakdown_percentiles(built)
    try:  # every trade on record, played out and graded; never fails the refresh
        import trades as trades_mod
        trades_mod.history(built, model)
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"trade history skipped: {e}")
    try:  # every player's games vs projection + the projection scorecard; never fails the refresh
        write_games_and_scorecard(built)
    except Exception as e:
        print(f"projection scorecard skipped: {e}")
    try:  # History > Luck & skill ranks; never fails the refresh
        write_ranks(built)
    except Exception as e:
        print(f"ranks skipped: {e}")

    for s, (t, w, rows, coach, caps, swap, exp_players) in built.items():
        rows = rows.assign(owner_name=rows.owner_id.map(names), logo=rows.logo.map(logos.localize))
        w = w.reindex(columns=list(dict.fromkeys(list(w.columns) + week_cols)))
        rows = rows.reindex(columns=list(dict.fromkeys(list(rows.columns) + team_cols)))
        players = exp_players[exp_players.games >= 3] if len(exp_players) else exp_players
        write(f"season_{s}.json", {
            "season": s, "complete": t["complete"], "playoff_teams": t["playoff_teams"],
            "caps": caps.drop(columns=["season"]).to_dict("records"),
            "teams": rows[team_cols + ["owner_name"]].to_dict("records"),
            "weeks": w[week_cols].to_dict("records"),
            "schedule_swap": swap,
            "players_expected": players.to_dict("records") if len(players) else [],
        })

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


if __name__ == "__main__":
    main()
