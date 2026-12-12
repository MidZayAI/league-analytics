"""Stats tab: every team-season with every sortable stat, value + percentile (site/data/explorer.json).

Built from files the refresh already wrote (history.json, ranks.json, draft.json, tendencies.json), so it
adds no new modelling: it lines everything up per team-season and ranks it two ways:
  p  = percentile vs every complete, still-managed team-season since 2021-22 (same pool as report-card grades)
  ps = percentile within that season
Direction-adjusted: for skill/result/luck stats higher p is always better (or luckier); style stats aren't
good or bad, so p just means "more".
"""
from __future__ import annotations

import json

from espn_client import ROOT

SITE_DATA = ROOT / "site" / "data"

# key, label, group, kind, dir (+1 higher better, -1 lower better, 0 style), format, info
STATS = [
    ("win", "Win %", "Results", "result", 1, "pct", "Regular-season win share (ties count half)."),
    ("pf_pw", "Points / wk", "Results", "result", 1, "n0", "Points scored per regular-season week."),
    ("pa_pw", "Points against / wk", "Results", "luck", -1, "n0", "Points opponents scored per week (lower = luckier)."),
    ("fair_w", "Luck-free wins", "Results", "result", 1, "n1", "Wins minus total luck: what happened with the measured luck taken out. A description of the season, not a better forecast than the real record."),
    ("allplay", "All-play %", "Results", "result", 1, "pct", "Share of teams your weekly scores would have beaten."),
    ("exp_w", "Expected wins", "Results", "result", 1, "n1", "Wins your weekly scores earned in all-play."),
    ("finish", "Final finish", "Results", "result", -1, "ord", "Final league placement (1 = champion)."),
    ("elo", "Elo (season end)", "Results", "result", 1, "n0", "Franchise Elo rating at the end of the season (or now)."),
    ("talent", "Talent", "Skill", "skill", 1, "s0", "Proven roster strength per week vs the season's league average."),
    ("decisions", "Decisions", "Skill", "skill", 1, "s0", "Pickups + lineup & cap + unused games, points vs a typical manager."),
    ("pickups", "Pickups", "Skill", "skill", 1, "s0", "Pickups' counted points vs a replacement-level free agent. Real points, but a good year hasn't predicted the next one."),
    ("lineup", "Lineup & cap", "Skill", "skill", 1, "s0", "Which games counted vs what the roster was expected to give."),
    ("unused", "Unused games", "Skill", "skill", 1, "s0", "Cap games left empty, valued at a replacement free agent (0 is best)."),
    ("process", "Process", "Skill", "skill", 1, "s2", "Lineup and cap calls judged on the projections you had, pts per game."),
    ("coaching", "Coaching rating", "Skill", "skill", 1, "pct", "Points scored / the hindsight-best lineup under the cap."),
    ("bench_pw", "Bench lost / wk", "Skill", "skill", -1, "n0", "Best possible minus actual, per week."),
    ("depth", "Depth", "Skill", "skill", 1, "spct", "Points per cap game in short-handed weeks vs full-strength weeks."),
    ("draft", "Draft vs slot / wk", "Skill", "skill", 1, "s0", "Draft picks' points vs what their draft slots usually return, per week."),
    ("pickup_val", "Pickup value / wk", "Skill", "skill", 1, "s0", "Waiver adds' points above replacement, per week. A good year hasn't predicted the next one."),
    ("build", "Roster build / wk", "Skill", "skill", 1, "s0", "All roster sources above replacement, minus unused games, per week."),
    ("react", "Injury response", "Skill", "skill", 1, "pct", "Share of times a top-8 scorer went down that the team added someone within 3 days."),
    ("luck_w", "Total luck (W)", "Luck", "luck", 1, "s1", "Player luck + matchup luck in wins: your record minus what neutral luck would have given you."),
    ("pl_w", "Player luck (W)", "Luck", "luck", 1, "s1", "Injuries/rest and players beating or missing projections, as wins: how many more (or fewer) teams your scores beat because of it. Says what happened, not how good the team is."),
    ("sched", "Matchup luck (W)", "Luck", "luck", 1, "s1", "Wins vs what your scores earned in all-play (who you happened to face)."),
    ("timing", "Luck timing (W)", "Luck", "luck", 1, "s1", "Player luck in wins minus what its percentiles usually mean. + = your luck landed in weeks when scores were bunched near yours."),
    ("luck_net", "Won − lost by luck", "Luck", "luck", 1, "s0", "Matchups where player luck was bigger than the final margin: wins it handed you minus losses it cost you."),
    ("who", "Who played", "Luck", "luck", 1, "s0", "Points gained or lost from players sitting out or playing more than expected."),
    ("perf", "vs projection", "Luck", "luck", 1, "s0", "Points in counted games vs their pregame projections."),
    ("opp_luck", "Opponents' luck", "Luck", "luck", 1, "s0", "Opponents vs their pregame expectation, from your side (+ = they ran cold)."),
    ("vs_odds", "Results vs odds", "Luck", "luck", 1, "s1", "Wins vs what the pregame odds expected."),
    ("bad_beats", "Bad beats", "Luck", "luck", -1, "n0", "Losses where your score would have beaten most teams."),
    ("lucky_wins", "Lucky wins", "Luck", "luck", 1, "n0", "Wins with a score most teams would have beaten."),
    ("boom", "Swings", "Style", "style", 0, "x2", "Week-to-week swing vs a typical team (1.00 = typical)."),
    ("top2", "Top-2 share", "Style", "style", 0, "pct", "Share of counted points from the two best players."),
    ("adds_pw", "Adds / wk", "Style", "style", 0, "n1", "Waiver and free-agent adds per week."),
    ("kept", "Adds kept 2+ wks", "Style", "style", 0, "pct", "Share of adds still rostered two weeks later."),
    ("trades", "Trades", "Style", "style", 0, "n0", "Trades the team was part of."),
    ("cut", "Picks cut early", "Style", "style", 0, "pct", "Own draft picks dropped within 4 weeks of opening night."),
    ("draft_share", "Points from own picks", "Style", "style", 0, "pct", "Share of counted points from the team's own draft picks."),
    ("opp_str", "Opponent rosters", "Style", "style", 0, "s0", "Opponents' pregame expected points vs average, per week (+ = tougher)."),
    ("cap_use", "Cap use", "Style", "style", 0, "pct", "Games used / games allowed by the caps."),
]
PER_WEEK = set(['pf_pw', 'pa_pw', 'talent', 'decisions', 'pickups', 'lineup', 'unused', 'bench_pw', 'draft', 'pickup_val', 'build', 'who', 'perf', 'opp_luck', 'opp_str'])
STYLE_WORDS = {"boom": ("Boom-or-bust", "Steady"), "top2": ("Star-heavy", "Balanced"), "adds_pw": ("Heavy streamer", "Sets and forgets"),
               "trades": ("Deal-maker", None), "draft_share": ("Rides the draft", "Rebuilds in-season")}


def _ord(n):
    return f"{n}{'th' if 10 <= n % 100 <= 20 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"


def _read(name):
    p = SITE_DATA / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def _pct(pool, v, d):
    if v is None or not pool:
        return None
    below = sum(1 for x in pool if x < v)
    same = sum(1 for x in pool if x == v)
    p = (below + 0.5 * same) / len(pool)
    return round(1 - p if d < 0 else p, 3)


def _elo_end(H):
    E = H.get("elo") or {}
    steps, out = E.get("steps") or [], {}
    for o, pts in (E.get("series") or {}).items():
        for i, v in pts or []:
            if v is None:
                continue
            k = int(round(i)) if i >= 0 else 0
            if 0 <= k < len(steps):
                out[(o, int(steps[k][0]))] = v
    return out


def _rms(a, b):
    """Root-mean-square gap between two percentile vectors, skipping dims either side lacks."""
    d = [(x - y) ** 2 for x, y in zip(a, b) if x is not None and y is not None]
    return (sum(d) / len(d)) ** 0.5 if d else None


def _dist(x, y, mode):
    s, k = _rms(x["sv"], y["sv"]), _rms(x["kv"], y["kv"])
    if mode == "style":
        return s
    if mode == "skill":
        return k
    if s is None or k is None:
        return s if k is None else k
    return ((s * s + k * k) / 2) ** 0.5  # "both": style and skill count half each


def _similarity(rows, pool, td):
    """Comps: per row a style vector (sv) and a skill vector (kv) of all-time percentiles.
    Trades are pro-rated to a full season first, so a team 6 weeks in isn't read as 'never trades'.
    Score in the browser: 1 - d / (2 * median pairwise d), so a typical pair is ~50%."""
    full = max([(td.get(str(x["season"])) or {}).get(x["owner_id"], {}).get("weeks") or 0 for x in pool] or [0])
    for x in rows:
        wk = ((td.get(str(x["season"])) or {}).get(x["owner_id"]) or {}).get("weeks") or 0
        t = x["v"].get("trades")
        x["_tr"] = None if t is None else (t if x["complete"] or not wk or not full else t * full / wk)
    tr_pool = sorted(x["_tr"] for x in pool if x["_tr"] is not None)
    for x in rows:
        x["sv"] = [round(_pct(tr_pool, x["_tr"], 0), 3) if k == "trades" and x["_tr"] is not None else x["p"].get(k)
                   for k in SIM_STYLE]
        x["kv"] = [x["p"].get(k) for k in SIM_SKILL]
        x["wk"] = ((td.get(str(x["season"])) or {}).get(x["owner_id"]) or {}).get("weeks")
        del x["_tr"]
    med = {}
    for mode in ("style", "both", "skill"):
        ds = sorted(d for i, a in enumerate(pool) for b in pool[i + 1:] if (d := _dist(a, b, mode)) is not None)
        med[mode] = round(ds[len(ds) // 2], 4) if ds else None
    return {"style": SIM_STYLE, "skill": SIM_SKILL, "median": med}


SIM_STYLE = ["boom", "top2", "adds_pw", "kept", "trades", "cut", "draft_share", "cap_use"]
SIM_SKILL = ["talent", "decisions", "pickups", "lineup", "unused", "process"]


def build():
    H, R, D, T = _read("history.json"), _read("ranks.json"), _read("draft.json"), _read("tendencies.json")
    if not H.get("seasons"):
        print("explorer skipped: no history.json")
        return
    rk = {(r["season"], r["team_id"]): r for r in R.get("seasons", [])}
    ts = {(r["season"], r["team_id"]): r for r in H.get("team_stats", [])}
    elo = _elo_end(H)
    dr = {}
    for s, S in (D.get("seasons") or {}).items():
        for g in S.get("grades", []):
            dr.setdefault((int(s), g["team_id"]), {})["draft"] = g.get("vs_slot_pw")
        for w in S.get("waivers", []):
            dr.setdefault((int(s), w["team_id"]), {})["pickup_val"] = w.get("value_per_week")
        for b in S.get("build", []):
            dr.setdefault((int(s), b["team_id"]), {})["build"] = b.get("value_pw")
    td = T.get("seasons") or {}

    rows = []
    for h in H["seasons"]:
        s, tid, o = int(h["season"]), int(h["team_id"]), h["owner_id"]
        r, t, x = rk.get((s, tid)) or {}, ts.get((s, tid)) or {}, dr.get((s, tid)) or {}
        rep = r.get("report") or {}
        tn = (td.get(str(s)) or {}).get(o) or {}
        g = h["w"] + h["l"] + h["t"]
        if g == 0:
            continue
        wk = r.get("weeks") or g
        v = {
            "win": round((h["w"] + 0.5 * h["t"]) / g, 3), "pf_pw": round(h["pf"] / g, 1), "pa_pw": round(h["pa"] / g, 1),
            "allplay": h.get("allplay_pct"), "exp_w": h.get("exp_w"),
            "finish": h.get("rank_final") if h.get("complete") else None, "elo": round(elo[(o, s)], 1) if (o, s) in elo else None,
            "talent": rep.get("talent_vs"),
            "decisions": round(sum(r[k] for k in ("pickups", "lineup2", "unused")) / wk, 1) if r and wk else None,
            "pickups": round(r["pickups"] / wk, 1) if r and wk else None,
            "lineup": round(r["lineup2"] / wk, 1) if r and wk else None,
            "unused": round(r["unused"] / wk, 1) if r and wk else None,
            "process": t.get("process"), "coaching": h.get("efficiency"),
            "bench_pw": round(h["bench_lost"] / g, 1) if h.get("bench_lost") is not None else None,
            "depth": t.get("depth_drop"), "draft": x.get("draft"), "pickup_val": x.get("pickup_val"), "build": x.get("build"),
            "react": tn.get("react_fast") if (tn.get("react_n") or 0) >= 3 else None,
            "luck_w": r.get("luck_w"), "sched": rep.get("sched"), "pl_w": r.get("pl_w"), "timing": r.get("timing"),
            "luck_net": (r["won_luck"] - r["lost_luck"]) if r.get("won_luck") is not None else None,
            "fair_w": round(h["w"] + 0.5 * h["t"] - r["luck_w"], 1) if r.get("luck_w") is not None else None,
            "who": round(r["availability"] / wk, 1) if r and wk else None,
            "perf": round(r["perf2"] / wk, 1) if r and wk else None,
            "opp_luck": t.get("opp_luck"), "vs_odds": t.get("vs_odds_total"),
            "bad_beats": h.get("bad_beats"), "lucky_wins": h.get("lucky_wins"),
            "boom": t.get("boom"), "top2": t.get("top2"), "adds_pw": tn.get("adds_pw"), "kept": tn.get("kept"),
            "trades": tn.get("trades"), "cut": tn.get("cut"), "draft_share": tn.get("draft_share"), "opp_str": t.get("opp_str"),
            "cap_use": round(h["gp_used"] / h["cap_total"], 3) if h.get("cap_total") else None,
        }
        fin = ("Champion" if h.get("champion") else "Runner-up" if h.get("runner_up")
               else f"Finished {_ord(h['rank_final'])}" if h.get("complete") and h.get("rank_final") else
               f"Seed {h['seed']}" if h.get("seed") else "")
        rows.append({"season": s, "team_id": tid, "owner_id": o, "name": h["name"], "logo": h.get("logo"),
                     "w": h["w"], "l": h["l"], "t": h["t"], "finish": fin, "complete": bool(h.get("complete")),
                     "playoffs": bool(h.get("playoffs")), "champion": bool(h.get("champion")),
                     "inactive": bool(r.get("inactive")), "weeks": r.get("weeks") or g,
                     "won_luck": r.get("won_luck"), "lost_luck": r.get("lost_luck"),
                     "split": rep.get("split"), "lg_pts": rep.get("lg_pts"), "v": v})

    pool = [x for x in rows if x["complete"] and not x["inactive"]]
    for key, *_rest in STATS:
        d = _rest[3]
        allv = sorted(x["v"][key] for x in pool if x["v"].get(key) is not None)
        for x in rows:
            x.setdefault("p", {})[key] = _pct(allv, x["v"].get(key), d)
        for s in {x["season"] for x in rows}:
            sv = sorted(x["v"][key] for x in rows if x["season"] == s and not x["inactive"] and x["v"].get(key) is not None)
            for x in rows:
                if x["season"] == s:
                    x.setdefault("ps", {})[key] = _pct(sv, x["v"].get(key), d)
    for x in rows:  # archetype lines: the two most extreme style traits
        cand = []
        for k, (hi, lo) in STYLE_WORDS.items():
            p = x["p"].get(k)
            if p is None:
                continue
            if p >= 0.8 and hi:
                cand.append((p, hi))
            elif p <= 0.2 and lo:
                cand.append((1 - p, lo))
        x["tags"] = [w for _, w in sorted(cand, reverse=True)[:2]]

    sim = _similarity(rows, pool, td)
    out = {"stats": [{"key": k, "label": l, "group": g, "kind": kd, "dir": d, "fmt": f, "info": i, "unit": "/wk" if k in PER_WEEK else ""}
                     for k, l, g, kd, d, f, i in STATS],
           "rows": rows, "pool": len(pool), "sim": sim}
    (SITE_DATA / "explorer.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"explorer: {len(rows)} team-seasons, {len(STATS)} stats, pool {len(pool)}")


if __name__ == "__main__":
    build()
