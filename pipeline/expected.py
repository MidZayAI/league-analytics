"""Expected points: how a team should have scored in a matchup, and why it didn't.

Every team-week is valued under the games cap with every slot filled: by the best available games, then by
a replacement-level free agent (repl) when the roster runs out (week_value). A missed game therefore costs the
player's points minus the next-best option's, never his full points, and an unused slot is not a loss until the
week ends. With the week-start roster:
  V0  value before day 1 (every game a chance to play)     V1  same, with the absences so far known
  Vr  what the cap games not used yet are still worth (0 once the week is over)
Steps (add up exactly to the actual score):
  Expected     V0 - Vr (whole-week view: V0)
  Who played   V1 - V0
  Lineup & cap projected points of the games that counted (a pickup counts as repl) + Vr - V1
  Pickups      their points above repl       Unused  each empty cap game costs repl (finished weeks)
  vs projection  actual minus projected, everyone else's counted games
The older split (moves / lineup / breakouts / hot-cold) starts from the same Expected and Who played:
  E3 projected points of the games that counted; E4 those games at each player's season average
e0 (no replacement fill) stays the pregame expectation other models use.

Player projections (mu, chance to play) come from the backtested HistoryModel as of the start of
the week, so nothing uses hindsight. Lineups follow simulate.allocate (best 10 a day, then the
cap on the highest-projected games), the same rule the predictor uses.
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from simulate import allocate  # noqa: E402

E0_SIMS = 4000
V_SIMS = 1500    # availability draws for week_value; every version of a week shares them, so noise cancels


def expected_value(cands, cap, sims, rng):
    """Expected projected points started, and P(started) per candidate (availability ~ p)."""
    n = len(cands)
    if n == 0 or cap <= 0:
        return 0.0, np.zeros(n)
    mu, p, sp = cands.mu.to_numpy(float), cands.p.to_numpy(float), cands.sp.to_numpy()
    if np.all((p == 0) | (p == 1)):
        avail = (p == 1)[None, :]
    else:
        avail = rng.random((sims, n)) < p
    start = allocate(avail, mu, sp, cap).mean(axis=0)
    return float((mu * start).sum()), start


def week_value(mu, sp, avail, cap, repl):
    """Projected points of a week's cap games: the roster's best available games, open slots at replacement level."""
    if cap <= 0:
        return 0.0
    if len(mu) == 0:
        return float(cap * repl)
    keep = allocate(avail, mu, sp, cap)
    return float((keep * mu).sum(axis=1).mean() + (cap - keep.sum(axis=1)).mean() * repl)


class SeasonContext:
    """Per-season lookups shared by every team-week."""

    def __init__(self, season, t, model):
        self.season, self.t, self.model = season, t, model
        d = t["daily"]
        self.by_team_mp = {k: g for k, g in d.groupby(["team_id", "mp"])}
        # did a player play on a day (known whenever any league team rostered him)
        self.played = {(sp, pid): gp for sp, pid, gp in zip(d.sp, d.player_id, d.gp)}
        self.games = t["pro_games"]
        # each player's average this season (to date for the current season): his "true level"
        self.season_avg = d[d.gp > 0].groupby("player_id").pts.mean().to_dict()
        self._raw = {}
        self.opp = {}  # (sp, pro team id) -> "vs LAL" / "@LAL"
        try:
            import json as _j
            from normalize import RAW
            ps = _j.loads((RAW / str(season) / "proschedule.json").read_text(encoding="utf-8"))
            teams = ps["settings"]["proTeams"]
            ab = {t["id"]: t.get("abbrev", "") for t in teams}
            for t in teams:
                for sp, games in (t.get("proGamesByScoringPeriod") or {}).items():
                    for g in games:
                        home = g.get("homeProTeamId") == t["id"]
                        other = g.get("awayProTeamId") if home else g.get("homeProTeamId")
                        self.opp[(int(sp), t["id"])] = ("vs " if home else "@") + ab.get(other, "?")
        except Exception:
            pass

    def raw(self, day):
        if day not in self._raw:
            self._raw[day] = self.model.raw_state(self.season, day)
        return self._raw[day]


LOG_PARTS = {}  # (player_id, sp) -> (model, sleeper, line FP, source) for logged games


def logged_game_mu(dates, daily):
    """{(player_id, sp): pre-game projection} from the per-game log (data/history/gameproj_{season}.json):
    the blend of our model, Sleeper and the DraftKings line as it stood before tip-off.
    dates: {sp: date}. Logged numbers are frozen at tip-off, so nothing uses hindsight."""
    import json
    import gameproj
    if not gameproj.LOG.exists():
        return {}
    log = json.loads(gameproj.LOG.read_text(encoding="utf-8"))
    redone = json.loads(gameproj.REBUILT.read_text(encoding="utf-8")) if gameproj.REBUILT.exists() else {}

    def numbers(day, aid, row):
        """(fp, model, sleeper, market): games logged under the old formula use their redone numbers."""
        r = (redone.get(day) or {}).get(aid) if len(row) <= 3 else None
        return (r[3], r[0], r[1], r[2]) if r else gameproj.logged_fp(row)
    sp_of = {d.isoformat(): sp for sp, d in dates.items()}
    # calibrate: the blend runs a little hot vs what players actually scored in the games they played,
    # so scale it so logged projections match actual points league-wide (keeps "vs projection" centered).
    # Rostered players only: free agents run further under their projection and would drag everyone's down
    rostered = set(zip(daily.player_id.astype(int), daily.sp.astype(int)))
    import nba_logs
    actual = {}
    for aid, a in nba_logs.load(gameproj.CURRENT).items():
        for _, day, _, mins, fp in a["games"]:
            if mins and mins > 0:
                actual[(aid, day)] = fp
    num = den = 0.0
    for day, players in log.items():
        for aid, row in players.items():
            y = actual.get((aid, day))
            if y is not None and (int(aid), sp_of.get(day)) in rostered:
                num += y
                den += numbers(day, aid, row)[0]
    k = num / den if den > 1000 else 1.0
    out = {}
    for day, players in log.items():
        sp = sp_of.get(day)
        if sp is None:
            continue
        for aid, row in players.items():
            fp, model, sleeper, mk = numbers(day, aid, row)
            out[(int(aid), sp)] = max(fp * k, 1.0)
            LOG_PARTS[(int(aid), sp)] = (round(float(model), 1), None if sleeper is None else round(float(sleeper), 1),
                                         None if mk is None else round(float(mk), 1),
                                         "L" if mk is not None and sleeper is not None else "S" if sleeper is not None else "M")
    print(f"  logged projections: {len(out)} games, calibration x{k:.3f}")
    return out


def week_breakdown(ctx, tid, mp, week_days, cap, rng, done_days=None, partial_day=None, game_mu=None, cv=None,
                   repl=None, final=None):
    """Breakdown for one team-week. done_days limits it to the days played so far (live view);
    cap games not used yet keep their value (they aren't lost), so benching or waiting isn't bad luck.
    partial_day=(sp, pro_team_ids): on that day (today) only games of those NBA teams count, i.e.
    games that are final; games still in progress stay out so half a game isn't judged as a whole one.
    game_mu: {(player_id, sp): pre-game projection for that game} (betting lines + projections); games
    not in it use the week-start model. cv: game-to-game spread, for the luck percentile."""
    td = ctx.by_team_mp.get((tid, mp))
    if td is None or td.empty:
        return None
    start = week_days[0]
    roster0 = td[td.sp == start]
    if roster0.empty:
        roster0 = td[td.sp == td.sp.min()]
    roster0 = roster0.drop_duplicates("player_id")
    pids = list(dict.fromkeys(list(roster0.player_id) + list(td.player_id)))
    est = ctx.model.finish(ctx.raw(start), pids)
    est["mu"] = est.mu.clip(lower=1.0)  # same floor as simulate_team
    mu, p = est.mu.to_dict(), est.p.to_dict()
    gm = game_mu or {}

    def m(pid, sp):
        return gm.get((int(pid), int(sp)), mu[pid])

    done = list(week_days if done_days is None else done_days)

    def keep(sp, pro):
        return partial_day is None or sp != partial_day[0] or pro in partial_day[1]

    td = td[[keep(sp, pro) for sp, pro in zip(td.sp, td.pro)]]
    counted = td[td.counted & td.sp.isin(done)]
    cap_eff = cap if done_days is None else int(counted.gp.sum())  # for talent

    def cands(rows):
        return pd.DataFrame(rows, columns=["sp", "mu", "p", "player_id"])

    # E0: pregame, whole week; per-day expectation lets the live view take just the days played
    c0 = pd.DataFrame([(sp, m(r.player_id, sp), p[r.player_id], r.player_id, r.pro)
                       for r in roster0.itertuples() for sp in week_days if r.pro in ctx.games.get(sp, ())],
                      columns=["sp", "mu", "p", "player_id", "pro"])
    _, s0 = expected_value(c0, cap, E0_SIMS, rng)
    in_scope = [sp in done and keep(sp, pro) for sp, pro in zip(c0.sp, c0.pro)]
    e0 = float((c0.mu * s0)[in_scope].sum()) if len(c0) else 0.0

    have = td[td.sp.isin(done) & (td.gp > 0)].drop_duplicates(["sp", "player_id"])
    used = int(counted.gp.sum())
    R = float(repl) if repl else float(ctx.model.repl)
    left = max(int(cap) - used, 0)
    # the week-start roster's games. A game he actually played counts even when his listed NBA team (current
    # team, not the team at the time, after a trade) had no game that day
    G = [(sp, m(r.player_id, sp), p[r.player_id], r.player_id, sp in done and keep(sp, r.pro)) for r in roster0.itertuples()
         for sp in week_days if r.pro in ctx.games.get(sp, ()) or (ctx.played.get((sp, r.player_id)) or 0) > 0]
    g_sp, g_mu, g_p = (np.array([g[i] for g in G], dtype=float) for i in range(3))
    g_pid, past = np.array([g[3] for g in G], dtype=int), np.array([g[4] for g in G], dtype=bool)
    # played or not, for games already past (unknown after a drop to free agency -> chance to play)
    gp_of = [ctx.played.get((g[0], g[3])) if g[4] else None for g in G]
    vrng = np.random.default_rng([ctx.season, int(mp), int(tid)])
    pre = vrng.random((V_SIMS, len(G))) < g_p
    known = pre.copy()
    for i, gp in enumerate(gp_of):
        if gp is not None:
            known[:, i] = gp > 0
    v0 = week_value(g_mu, g_sp, pre, cap, R)
    v1 = week_value(g_mu, g_sp, known, cap, R)
    vr = week_value(g_mu[~past], g_sp[~past], pre[:, ~past], left, R)
    # same with the actual daily rosters for the days played (pickups/drops)
    h_mu = np.array([m(r.player_id, r.sp) for r in have.itertuples()], dtype=float)
    v2 = week_value(np.r_[h_mu, g_mu[~past]], np.r_[have.sp.to_numpy(float), g_sp[~past]],
                    np.c_[np.ones((V_SIMS, len(h_mu)), bool), pre[:, ~past]], cap, R)
    # proven roster strength: the best use of the cap with the games actually played, each valued at
    # the player's season average (no hot/cold weeks, no lineup mistakes; injuries still count)
    talent, _ = expected_value(cands([(r.sp, float(ctx.season_avg.get(r.player_id, m(r.player_id, r.sp))), 1.0, r.player_id)
                                      for r in have.itertuples()]), cap_eff, 1, rng)

    # E3 / actual: the games that counted
    cg = counted.assign(mu=[m(pid, sp) for pid, sp in zip(counted.player_id, counted.sp)],
                        lvl=counted.player_id.map(ctx.season_avg))
    e3, e4, actual = float(cg.mu.sum()), float(cg.lvl.sum()), float(cg.pts.sum())
    players = cg.groupby(["player_id", "name"]).agg(games=("gp", "size"), pts=("pts", "sum"), exp=("mu", "sum"),
                                                    lvl=("lvl", "sum")).reset_index()
    players["breakout"] = players.lvl - players.exp
    players["diff"] = players.pts - players.lvl  # hot (+) / cold (-) vs his own season level

    if final is None:
        final = done_days is None
    start_v = v0 if final else v0 - vr   # a finished week is expected to fill the whole cap
    out = {"team_id": tid, "mp": mp, "e0": e0, "e0x": start_v, "e3": e3, "e4": e4, "actual": actual,
           "availability": v1 - v0, "moves": v2 - v1, "lineup": e3 - (start_v + v2 - v0), "breakouts": e4 - e3,
           "hot_cold": actual - e4, "days_done": len(done), "games_used": used}
    parts = out["e0x"] + out["availability"] + out["moves"] + out["lineup"] + out["breakouts"] + out["hot_cold"]
    assert abs(parts - actual) < 1e-6, (tid, mp, parts, actual)

    # v2 steps: unused cap games cost a replacement-level player's points; pickups are judged against
    # that same replacement level; vs projection covers everyone else's counted games
    in0 = set(roster0.player_id)
    added_ids = set(have.player_id) - in0
    u = left if final else 0
    pick = cg.player_id.isin(added_ids).to_numpy()
    out["repl"] = round(R, 2)
    # cap games the roster couldn't fill even with every game played: that's a decision (stream someone),
    # so the roster gets credit for them at replacement level here and the cost shows under Unused games
    open_slots = max(int(cap) - int(len(have)), 0) if final else 0
    out["talent"] = float(talent) + open_slots * R
    out["unused_games"] = u
    out["unused"] = -u * R
    out["pickups"] = float((cg.pts[pick] - R).sum())
    out["perf2"] = float((cg.pts[~pick] - cg.mu[~pick]).sum())
    out["lineup2"] = actual - out["e0x"] - out["availability"] - out["pickups"] - out["unused"] - out["perf2"]
    parts2 = out["e0x"] + out["availability"] + out["pickups"] + out["lineup2"] + out["unused"] + out["perf2"]
    assert abs(parts2 - actual) < 1e-6, (tid, mp, parts2, actual)

    if game_mu is not None:  # live view: the players behind each step
        name = dict(zip(td.player_id, td.name))
        # missed games: week-start players sitting out games their NBA team played. lost = what the week was
        # worth with him minus without those games (his points above whoever takes the cap game)
        c0 = c0.assign(start=s0)
        out["slot"] = round(v0 - week_value(g_mu, g_sp, pre, int(cap) - 1, R), 1)  # what one more cap game was worth
        missed = {}
        for r in c0[in_scope].itertuples():
            if ctx.played.get((r.sp, r.player_id)) == 0:
                x = missed.setdefault(int(r.player_id), {"id": int(r.player_id), "name": name.get(r.player_id), "games": 0, "lost": 0.0})
                x["games"] += 1
        for pid, x in missed.items():
            without = pre.copy()
            without[:, [i for i, gp in enumerate(gp_of) if gp == 0 and g_pid[i] == pid]] = False
            x["lost"] = v0 - week_value(g_mu, g_sp, without, cap, R)
        out["missed"] = sorted(missed.values(), key=lambda x: -x["lost"])[:4]
        # roster moves: who came in (games played, points that counted) and who went out
        by_p = counted.groupby("player_id").pts.sum().to_dict()
        added = {}
        cnt = counted.groupby("player_id").gp.sum().to_dict()
        for r in have.itertuples():
            if r.player_id not in in0:
                x = added.setdefault(int(r.player_id), {"id": int(r.player_id), "name": name.get(r.player_id), "games": 0,
                                                        "pts": float(by_p.get(r.player_id, 0.0)),
                                                        "counted": int(cnt.get(r.player_id, 0))})
                x["games"] += 1
        for x in added.values():
            x["vs_repl"] = round(x["pts"] - R * x["counted"], 1)
        on_team = set(zip(td.sp, td.player_id))
        dropped = {}
        for r in c0[in_scope].itertuples():
            if (r.sp, r.player_id) not in on_team:
                x = dropped.setdefault(int(r.player_id), {"id": int(r.player_id), "name": name.get(r.player_id), "games": 0})
                x["games"] += 1
        out["added"] = sorted(added.values(), key=lambda x: -x["pts"])[:3]
        out["dropped"] = sorted(dropped.values(), key=lambda x: -x["games"])[:3]
        # lineup & cap: games played that didn't count
        bench = td[td.sp.isin(done) & (td.gp > 0) & ~td.counted]
        bl = {}
        for r in bench.itertuples():
            x = bl.setdefault(int(r.player_id), {"id": int(r.player_id), "name": r.name, "games": 0, "pts": 0.0, "proj": 0.0})
            x["games"] += 1
            x["pts"] += float(r.pts)
            x["proj"] += float(m(r.player_id, r.sp))
        out["benched"] = sorted(bl.values(), key=lambda x: -x["pts"])[:4]
        # every player: counted games vs the pre-game projection of those games
        tab = []
        for (pid, nm), g in cg.groupby(["player_id", "name"]):
            b = bl.get(int(pid), {})
            tab.append({"id": int(pid), "name": nm, "games": int(len(g)), "pts": float(g.pts.sum()), "proj": round(float(g.mu.sum()), 1),
                        "bench_games": b.get("games", 0), "bench_pts": b.get("pts", 0.0),
                        "lined": int(sum((int(pid), int(sp)) in gm for sp in g.sp))})
        for pid, b in bl.items():
            if pid not in {t["id"] for t in tab}:
                tab.append({"id": pid, "name": b["name"], "games": 0, "pts": 0.0, "proj": 0.0, "bench_games": b["games"], "bench_pts": b["pts"], "lined": 0})
        out["players"] = sorted(tab, key=lambda x: (-x["pts"], -x["bench_pts"]))
        # every scheduled game of every player on the roster this week: what he was projected for, from
        # what, the chance he'd play / start, and what happened
        on_team = {(int(sp), int(pid)): r for sp, pid, r in zip(td.sp, td.player_id, td.to_dict("records"))}
        start_of = {(int(r.sp), int(r.player_id)): float(r.start) for r in c0.itertuples()}
        pro_of = dict(zip(td.player_id, td.pro))
        keys = {(int(r.sp), int(r.player_id)) for r in c0[in_scope].itertuples()}
        keys |= {(int(r.sp), int(r.player_id)) for r in have.itertuples()}
        games = {}
        for sp, pid in sorted(keys):
            row = on_team.get((sp, pid))
            played = ctx.played.get((sp, pid))
            src = LOG_PARTS.get((pid, sp))
            g = {"d": int(sp - week_days[0]), "opp": ctx.opp.get((sp, int(pro_of.get(pid, 0))), ""),
                 "proj": round(float(m(pid, sp)), 1), "src": src[3] if src and (pid, sp) in gm else "M",
                 "st": round(start_of.get((sp, pid), 0.0), 2), "p": round(float(p.get(pid, 1.0)), 2)}
            if src and (pid, sp) in gm:
                g["parts"] = list(src[:3])
            if row is None:
                g["why"] = "dropped"
            elif (row.get("gp") or 0) > 0:
                g["pts"], g["c"] = float(row["pts"]), int(bool(row["counted"]))
            elif played == 0:
                g["why"] = "out"
            games.setdefault(str(pid), []).append(g)
        out["games"] = games
        out["lined_games"] = int(sum(t["lined"] for t in tab))
        # luck percentile for points vs projection: the chance of doing this well or worse
        if cv and len(cg):
            sd = np.sqrt(np.sum(np.maximum(6.0, cv * cg.mu.to_numpy(float)) ** 2))
            from math import erf, sqrt
            out["pct_perf"] = round(0.5 * (1 + erf((actual - e3) / sd / sqrt(2))), 3)
    return out, players


STEPS = ("who", "pickups", "lineup", "unused", "perf", "luck", "decisions")
STEP_FIELDS = ("gp", "availability", "pickups", "lineup2", "unused", "perf2")


def step_values(w):
    """Per-game value of each step for one team-week (or season total): higher = better for the team."""
    gp = max(float(w["gp"]), 1.0)
    v = {"who": w["availability"] / gp, "pickups": w["pickups"] / gp, "lineup": w["lineup2"] / gp,
         "unused": w["unused"] / gp, "perf": w["perf2"] / gp}
    v["luck"] = v["who"] + v["perf"]
    v["decisions"] = v["pickups"] + v["lineup"] + v["unused"]
    return v


def step_history(seasons_weeks):
    """Per-game step values of every finished team-week (or team-season) on record: {step: sorted list}."""
    import math
    ok = lambda v: v is not None and not (isinstance(v, float) and math.isnan(v))
    h = {k: [] for k in STEPS}
    for w in seasons_weeks:
        if not all(ok(w.get(k)) for k in STEP_FIELDS) or w["gp"] <= 0:
            continue
        for k, v in step_values(w).items():
            h[k].append(v)
    return {k: sorted(v) for k, v in h.items()}


def step_percentiles(w, hist):
    return {k: percentile(hist[k], v) for k, v in step_values(w).items()}


def luck_mean_pg(hist):
    """Average per-game player luck (who played + vs projection) on record: the 'average week' baseline."""
    v = hist.get("luck") or []
    return float(sum(v) / len(v)) if v else 0.0


def allplay(x, others, sds=None):
    """Share of the other teams this score beats (ties half). With sds: smoothed, P(x beats o) = Phi((x - o) / sd)."""
    if not others:
        return None
    from math import erf, sqrt
    if sds is None:
        return sum(1.0 if x > o else 0.5 if x == o else 0.0 for o in others) / len(others)
    return sum(0.5 * (1 + erf((x - o) / max(sd, 1.0) / sqrt(2))) for o, sd in zip(others, sds)) / len(others)


def player_luck_w(pts, luck_pts, others, sds=None, others_free=None):
    """Wins added by player luck: the all-play share with the luck points minus without them. With
    others_free (everyone else's scores minus their own luck), the luck-free score is compared with the
    other luck-free scores, so it counts luck relative to the league and sums to ~0 across teams."""
    a, b = allplay(pts, others, sds), allplay(pts - luck_pts, others_free if others_free is not None else others, sds)
    return None if a is None else round(a - b, 3)


def usual_luck_w(p, scale):
    """What a player-luck percentile is usually worth in wins (the league's luck_scale band it falls in)."""
    if p is None or not scale:
        return None
    for b in scale:
        if b.get("lo", 0) <= p < b.get("hi", 1.01):
            return b["w"]
    return None


def percentile(sorted_vals, v):
    if not sorted_vals or v is None or v != v:
        return None
    import bisect
    lo, hi = bisect.bisect_left(sorted_vals, v), bisect.bisect_right(sorted_vals, v)
    return round((lo + hi) / 2 / len(sorted_vals), 3)


def top_players(players, n=3):
    fmt = lambda df: [{"id": int(r.player_id), "name": r.name, "games": int(r.games), "pts": float(r.pts), "exp": float(r.exp),
                       "lvl": float(r.lvl), "diff": float(r.diff)} for r in df.itertuples()]
    return fmt(players.nlargest(n, "diff")), fmt(players.nsmallest(n, "diff"))


GAMES = {}  # season -> {"mp-team": {player_id: [per-game rows]}}, written to site/data/games_{season}.json


def expected_season(season, t, model, seed=11, game_mu=None, cv=None, repl_by_mp=None):
    """Completed team-weeks of a season -> (week rows DataFrame, player-season DataFrame).
    game_mu: per-game pre-game projections (betting lines) where logged; {} = model only, with the
    detail lists (who missed games, moves, bench, every player) still produced."""
    rng = np.random.default_rng(seed)
    ctx = SeasonContext(season, t, model)
    caps = t["caps"].set_index("mp")
    m = t["matchups"]
    m = m[m.result.notna()]
    rows, plist = [], []
    for r in m.itertuples():
        c = caps.loc[r.mp]
        days = list(range(int(c.sp_start), int(c.sp_end) + 1))
        res = week_breakdown(ctx, r.team_id, r.mp, days, int(c.cap), rng, game_mu=game_mu, cv=cv,
                             repl=(repl_by_mp or {}).get(int(r.mp)))
        if res is None:
            continue
        out, players = res
        if "games" in out:
            GAMES.setdefault(season, {})[f"{int(r.mp)}-{int(r.team_id)}"] = out.pop("games")
        if "players" in out:  # keep the season files small
            out["players"] = [{k: p[k] for k in ("id", "name", "games", "pts", "proj", "bench_games", "bench_pts")} for p in out["players"]]
        out["hot"], out["cold"] = top_players(players)
        rows.append(out)
        plist.append(players.assign(team_id=r.team_id, mp=r.mp))
    w = pd.DataFrame(rows)
    if w.empty:
        return w, pd.DataFrame()

    # expected record: decide each matchup on E4 (the games each team used, at every player's true
    # season level), so only week-to-week hot/cold swings are removed
    opp = m.set_index(["mp", "team_id"]).opp_id
    e4 = w.set_index(["mp", "team_id"]).e4
    w["opp_e4"] = [e4.get((mp, opp.get((mp, tid)))) for mp, tid in zip(w.mp, w.team_id)]
    w["x_result"] = np.where(w.opp_e4.isna(), None, np.where(w.e4 > w.opp_e4, "W", np.where(w.e4 < w.opp_e4, "L", "T")))
    res = m.set_index(["mp", "team_id"]).result
    w["result"] = [res.get((mp, tid)) for mp, tid in zip(w.mp, w.team_id)]
    w["flipped"] = w.x_result.notna() & w.result.isin(["W", "L"]) & (w.x_result != w.result)

    P = pd.concat(plist, ignore_index=True)
    players = (P.groupby(["team_id", "player_id", "name"])
               .agg(games=("games", "sum"), pts=("pts", "sum"), exp=("exp", "sum"), lvl=("lvl", "sum")).reset_index())
    players["breakout"] = players.lvl - players.exp
    players["diff"] = players.pts - players.lvl
    return w, players


if __name__ == "__main__":
    import time
    from normalize import cached_seasons, load_season
    from projections import HistoryModel

    season = int(sys.argv[1]) if len(sys.argv) > 1 else 2026
    t0 = time.time()
    tables = {s: load_season(s) for s in cached_seasons()}
    w, players = expected_season(season, tables[season], HistoryModel(tables))
    reg = w[w.mp.isin(tables[season]["matchups"].query("~playoff").mp)]
    print(f"{season}: {len(w)} team-weeks in {time.time() - t0:.0f}s")
    print(f"mean per team-week: E0 {reg.e0.mean():.0f}, actual {reg.actual.mean():.0f}, "
          f"breakouts {reg.breakouts.mean():+.1f}, hot/cold {reg.hot_cold.mean():+.1f}, flipped {int(reg.flipped.sum())}")
    print(reg.groupby("team_id")[["availability", "moves", "lineup", "breakouts", "hot_cold"]].sum().round(0))
