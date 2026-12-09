"""Decision difficulty: how hard each team-week's lineup / cap / streaming calls were, and how a team
did against a typical manager facing the very same calls.

Per finished team-week:
  fair     projected points of a NO-HINDSIGHT lineup: walk the week day by day; today's available
           games are known, later games only by projection and chance to play (week-start model).
           A game counts today when its projection beats the projected value of the future cap game
           it would use up (simulate.allocate rules: best 10 a day, the cap on the best games).
  typical  the same policy run by a manager whose projections are off by SIGMA per game (how far
           independent projections - ours, Sleeper, betting lines - disagree), averaged over RUNS.
  loss     fair - typical: what an ordinary manager leaves on the table here. 0 with no spare games;
           small when the calls are obvious (big gaps) or coin flips (tiny gaps); biggest for real
           judgment calls.
  e3       projected points of the games that actually counted (same yardstick as fair).
  holes    cap games the week-start roster couldn't fill even if every playable game counted
           (real availability where known): the streaming the week asked for.

build.py turns these into "Decisions vs typical" (lineup + filling holes + pickups, each vs a typical
manager in the same spot) after fitting season-level fill rates. Everything is in projected points,
so hot/cold luck stays out (it lives under "vs projection").
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from simulate import STARTERS, allocate  # noqa: E402

SIGMA = 0.12  # sd of per-game disagreement between our model, Sleeper and the betting line (measured 12-2026)
SIMS = 120    # availability draws for the future-game values
RUNS = 30     # noisy managers averaged for "typical"
BIG = 10 ** 6


def _future_marginals(mu_f, sp_f, U, p_f):
    """Expected value of the 1st, 2nd, ... best future game a cap slot would get (decreasing)."""
    if len(mu_f) == 0:
        return np.zeros(0)
    avail = U < p_f[None, :]
    keep = allocate(avail, mu_f, sp_f, BIG)  # daily starter limit only
    vals = np.where(keep, mu_f[None, :], 0.0)
    vals = -np.sort(-vals, axis=1)
    return vals.mean(axis=0)


def _policy(days, today_of, fut_of, cap, true_mu, dec_mu, p_of, U_of):
    """Run the day-by-day policy deciding with dec_mu; return true projected points counted."""
    C, total = cap, 0.0
    for d in days:
        today = today_of[d]
        if not today or C <= 0:
            continue
        fk = fut_of[d]
        M = _future_marginals(np.array([dec_mu[k] for k in fk], float), np.array([k[0] for k in fk]),
                              U_of[d], np.array([p_of[k] for k in fk], float)) if fk else np.zeros(0)
        k = 0
        for g in sorted(today, key=lambda g: -dec_mu[g])[:STARTERS]:
            if C - k <= 0:
                break
            j = C - k - 1  # the future game this one would push out
            if j >= len(M) or dec_mu[g] >= M[j]:
                total += true_mu[g]
                k += 1
        C -= k
    return total


def week_difficulty(ctx, tid, mp, week_days, cap, rng, game_mu=None):
    td = ctx.by_team_mp.get((tid, mp))
    if td is None or td.empty or cap <= 0:
        return None
    start = week_days[0]
    roster0 = td[td.sp == start]
    if roster0.empty:
        roster0 = td[td.sp == td.sp.min()]
    roster0 = roster0.drop_duplicates("player_id")
    pids = list(dict.fromkeys(list(roster0.player_id) + list(td.player_id)))
    est = ctx.model.finish(ctx.raw(start), pids)
    est["mu"] = est.mu.clip(lower=1.0)
    mu, p = est.mu.to_dict(), est.p.to_dict()
    gm = game_mu or {}

    def m(pid, sp):
        return float(gm.get((int(pid), int(sp)), mu.get(pid, 1.0)))

    days = list(week_days)
    pro = dict(zip(td.player_id, td.pro))
    on_day = {sp: list(dict.fromkeys(td[td.sp == sp].player_id)) for sp in days}
    played = {(int(sp), int(pid)) for sp, pid, gp in zip(td.sp, td.player_id, td.gp) if (gp or 0) > 0}

    today_of, fut_of, keys = {}, {}, set()
    for i, d in enumerate(days):
        today_of[d] = [(int(d), int(pid)) for pid in on_day[d] if (int(d), int(pid)) in played]
        # later days: the team's own roster on that day (a manager knows their planned moves), with
        # availability unknown (chance to play) -- no hindsight on injuries or performance
        fut = [(int(sp), int(pid)) for sp in days[i + 1:] for pid in on_day[sp] if pro.get(pid) in ctx.games.get(sp, ())]
        fut_of[d] = fut
        keys.update(today_of[d]); keys.update(fut)
    keys = sorted(keys)
    true_mu = {k: m(k[1], k[0]) for k in keys}
    p_of = {k: float(p.get(k[1], 1.0)) for k in keys}
    U_of = {d: rng.random((SIMS, len(fut_of[d]))) for d in days}  # common random numbers across runs

    counted = td[td.counted & (td.gp > 0)]
    used = int(counted.gp.sum())
    cap_u = min(int(cap), used)  # judge WHICH games counted at the number the team actually used
    fair = _policy(days, today_of, fut_of, cap_u, true_mu, true_mu, p_of, U_of)
    runs = []
    for _ in range(RUNS):
        z = rng.standard_normal(len(keys))
        dec = {k: max(true_mu[k] * (1 + SIGMA * zz), 0.1) for k, zz in zip(keys, z)}
        runs.append(_policy(days, today_of, fut_of, cap_u, true_mu, dec, p_of, U_of))
    typical = float(np.mean(runs))

    e3 = float(sum(m(pid, sp) for pid, sp in zip(counted.player_id, counted.sp)))

    # holes: week-start roster, every playable game (real availability where known, else chance to play)
    rows = []
    for r in roster0.itertuples():
        for sp in days:
            g = ctx.played.get((sp, r.player_id))
            if r.pro in ctx.games.get(sp, ()) or (g or 0) > 0:
                rows.append((sp, float(p.get(r.player_id, 1.0)) if g is None else float(g > 0)))
    if rows:
        sp_a = np.array([x[0] for x in rows]); pa = np.array([x[1] for x in rows])
        avail = rng.random((SIMS, len(rows))) < pa[None, :]
        n_play = allocate(avail, np.ones(len(rows)), sp_a, BIG).sum(axis=1).mean()
    else:
        n_play = 0.0
    spare = len(played) - cap  # playable games this week (actual rosters) minus the cap
    return {"team_id": int(tid), "mp": int(mp), "fair_best": round(fair, 1), "typical": round(typical, 1),
            "loss": round(fair - typical, 1), "e3d": round(e3, 1), "holes": round(max(cap - float(n_play), 0.0), 2),
            "spare": int(spare), "used": used}


def season_difficulty(season, t, model, game_mu=None, seed=17):
    import expected
    rng = np.random.default_rng(seed)
    ctx = expected.SeasonContext(season, t, model)
    caps = t["caps"].set_index("mp")
    m = t["matchups"]
    m = m[m.result.notna()]
    out = []
    for r in m.itertuples():
        c = caps.loc[r.mp]
        days = list(range(int(c.sp_start), int(c.sp_end) + 1))
        x = week_difficulty(ctx, r.team_id, r.mp, days, int(c.cap), rng, game_mu=game_mu)
        if x:
            out.append(x)
    return pd.DataFrame(out)


HOLE_BUCKETS = [(-1, 0.5, "0"), (0.5, 3.5, "1-3"), (3.5, 6.5, "4-6"), (6.5, 1e9, "7+")]


def hole_bucket(h):
    for lo, hi, k in HOLE_BUCKETS:
        if lo < h <= hi:
            return k
    return "0"


def vs_typical(w, lineup_fit=(0.0, 1.0, 0.0, 0.0), ref=None):
    """Season week rows (fair_best/typical/loss/e3d/holes + unused_games, pickups, repl) -> adds dvt_lineup,
    dvt_fill, dvt_pickups, dvt and difficulty. Typical = this season's active managers in the same spot:
      lineup   typical shortfall = a + b * loss + c * spare games + d * holes (slopes fit on league history;
               the constant re-set per season so active teams average 0)
      fill     typical unused games = season average for weeks with the same number of holes
      pickups  typical = season average pickups for weeks with the same number of holes
    ref: boolean mask of rows that define "typical" (active teams' finished regular-season weeks)."""
    w = w.copy()
    ok = w.fair_best.notna() & w.unused_games.notna()
    ref = ok if ref is None else (ok & ref)
    w["hb"] = w.holes.fillna(0).map(hole_bucket)
    g = w[ref].groupby("hb")
    un, pk = g.unused_games.mean().to_dict(), g.pickups.mean().to_dict()
    _, b, c, d = lineup_fit
    R = w.repl.fillna(0)
    shape = b * w.loss + c * w.spare.clip(lower=0) + d * w.holes
    short = w.fair_best - w.e3d
    a = float((short - shape)[ref].mean()) if ref.any() else lineup_fit[0]
    w["typ_short"] = a + shape
    w["exp_unused"] = w.hb.map(un).fillna(0)
    w["dvt_lineup"] = w.typ_short - short
    w["dvt_fill"] = (w.exp_unused - w.unused_games) * R
    w["dvt_pickups"] = w.pickups - w.hb.map(pk).fillna(0)
    w["dvt"] = w.dvt_lineup + w.dvt_fill + w.dvt_pickups
    w["difficulty"] = w.typ_short + w.exp_unused * R
    w.loc[~ok, ["dvt_lineup", "dvt_fill", "dvt_pickups", "dvt", "difficulty"]] = np.nan
    return w.drop(columns=["hb"])


def fit_lineup(weeks):
    """Typical lineup shortfall vs the no-hindsight best, as a + b * loss + c * spare games + d * holes, over all
    finished team-weeks: how far this league's managers usually fall short in a spot like this."""
    x = weeks.dropna(subset=["fair_best", "e3d", "loss", "spare", "holes"])
    if len(x) < 50:
        return (0.0, 1.0, 0.0, 0.0)
    X = np.c_[np.ones(len(x)), x.loss, x.spare.clip(lower=0), x.holes]
    coef, *_ = np.linalg.lstsq(X, x.fair_best - x.e3d, rcond=None)
    return (float(coef[0]), float(max(coef[1], 0.0)), float(max(coef[2], 0.0)), float(coef[3]))
