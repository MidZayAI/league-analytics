"""Season simulator: playoff, bye and championship odds.

Each remaining game is played with team scores drawn around each team's expected score for that
week (current roster, player projections, NBA schedule and that week's cap):
    score = expected * strength * (1 + week_cv * noise)
where strength is a per-team random walk over the weeks ahead (trades, waivers, injuries make
far-off weeks less certain). The current week can instead use the live simulation's draws, so
season odds agree with the matchup odds. Standings follow the league rules: wins, then for two tied teams
head-to-head record, then points for; three or more tied teams go by points for unless they all met
equally often (then head-to-head), as ESPN seeds them. Then the bracket is played out.
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from expected import expected_value  # noqa: E402
from normalize import RAW  # noqa: E402

# odds_shrink pulls each period's expected scores toward that period's league mean (roster
# projections overstate real gaps between teams); tuned by odds_backtest.py
DEFAULTS = {"week_cv": 0.10, "odds_drift": 0.02, "odds_shrink": 1.0}
# a "what if" needs enough simulations on both sides; nearly decided games are reported as decided
MIN_BRANCH = 0.02


def league_format(season, t):
    """Regular-season matchup periods, playoff round periods, playoff team count."""
    settings = json.loads((RAW / str(season) / "league.json").read_text(encoding="utf-8"))["settings"]
    n_reg = settings["scheduleSettings"]["matchupPeriodCount"]
    n_po = settings["scheduleSettings"].get("playoffTeamCount") or t["playoff_teams"]
    all_mps = sorted(int(m) for m in settings["scheduleSettings"]["matchupPeriods"])
    reg = [m for m in all_mps if m <= n_reg]
    rounds = [m for m in all_mps if m > n_reg][: (2 if n_po <= 4 else 3)]
    return reg, rounds, n_po


def expected_scores(players, weeks, caps, games, sp_now, rng, avail):
    """players: team_id -> list of dicts (pid, pro, mu, base, inj). Returns {(team_id, mp): expected score}.
    avail(player, sp, h) -> (chance to play, expected FP) for his team's game on day sp, which is
    its h-th game from sp_now (injury return curves and teammate bumps live there)."""
    game_no = {}
    for sp in sorted(s for s in games if s >= sp_now):
        for pro in games[sp]:
            game_no.setdefault(pro, {})[sp] = len(game_no.get(pro, {})) + 1
    out = {}
    for tid, plist in players.items():
        for mp in weeks:
            c = caps.loc[mp]
            rows = []
            for sp in range(int(c.sp_start), int(c.sp_end) + 1):
                day_games = games.get(sp, ())
                for pl in plist:
                    if pl["pro"] in day_games:
                        p, mu = avail(pl, sp, game_no[pl["pro"]][sp])
                        rows.append((sp, max(mu, 1.0), p, 0))
            cands = pd.DataFrame(rows, columns=["sp", "mu", "p", "player_id"])
            out[(tid, mp)] = expected_value(cands, int(c.cap), 300, rng)[0]
    return out


def rank_standings(wins, h2h, pf):
    """Seed order per sim: wins, then ESPN's tiebreak among teams tied on wins.
    2 tied teams: head-to-head record, then points for. 3+ tied teams: head-to-head only when every
    pair of them met equally often, else points for (matches the real seeds 2023-2026).
    wins, pf: [sims, n]; h2h: [sims, n, n] with h2h[s, i, j] = wins of i over j.
    Returns [sims, n] team indices, best seed first."""
    n = wins.shape[1]
    same = wins[:, :, None] == wins[:, None, :]
    games = h2h + np.transpose(h2h, (0, 2, 1))
    other = same & ~np.eye(n, dtype=bool)
    tie_w = (h2h * same).sum(axis=2)
    tie_g = (games * same).sum(axis=2)
    tie_pct = np.where(tie_g > 0, tie_w / np.maximum(tie_g, 1), 0.5)
    # meetings with the other tied teams: a group met evenly iff each member met every other the same number of
    # times (games is symmetric, so constant rows across the group make all pairs equal)
    g_max = np.where(other, games, -np.inf).max(axis=2)
    g_min = np.where(other, games, np.inf).min(axis=2)
    uneven = other.any(axis=2) & (g_max != g_min)
    group_uneven = (same & uneven[:, None, :]).any(axis=2)
    use_pf = (same.sum(axis=2) >= 3) & group_uneven
    tie_pct = np.where(use_pf, 0.5, tie_pct)
    key = wins * 1e3 + tie_pct * 10 + pf / (np.abs(pf).max() + 1)
    return np.argsort(-key, axis=1, kind="stable")


def simulate(teams, done, future_games, exp, rounds, n_playoff, params, sims, rng, current=None, stakes_mp=None):
    """teams: list of team ids. done: completed games [(a, b, pts_a, pts_b)].
    future_games: [(mp, a, b)] still to play (regular season), in week order.
    exp: {(team, mp): expected score} for future + playoff periods.
    current: optional {"mp": mp, "draws": {team: array[sims]}} for the week in progress.
    stakes_mp: the week whose games get stakes and the rooting guide (default: the week in progress; during a bye
    week, the next week with games).
    Returns per-sim arrays: seeds [sims, n] (team index at each seed), champion, finalist, wins, etc."""
    n = len(teams)
    idx = {t: i for i, t in enumerate(teams)}
    cv, drift = params["week_cv"], params["odds_drift"]
    lam = params.get("odds_shrink", 1.0)
    mean = {}
    for (_, mp), v in exp.items():
        mean.setdefault(mp, []).append(v)
    mean = {mp: float(np.mean(v)) for mp, v in mean.items()}
    exp = {(tm, mp): mean[mp] + lam * (v - mean[mp]) for (tm, mp), v in exp.items()}

    wins = np.zeros((sims, n))
    pf = np.zeros((sims, n))
    h2h = np.zeros((sims, n, n))  # h2h[s, i, j] = wins of i over j
    for a, b, pa, pb in done:
        i, j = idx[a], idx[b]
        pf[:, i] += pa
        pf[:, j] += pb
        if pa != pb:
            w, l = (i, j) if pa > pb else (j, i)
            wins[:, w] += 1
            h2h[:, w, l] += 1

    # team-strength random walk across the periods still to come
    periods = sorted({mp for mp, _, _ in future_games} | set(rounds))
    if current:
        periods = [p for p in periods if p != current["mp"]]
    step = {mp: k for k, mp in enumerate(periods)}
    walk = 1 + drift * np.cumsum(rng.standard_normal((sims, n, max(1, len(periods)))), axis=2)
    walk = np.maximum(walk, 0.5)

    def score(team, mp):
        i = idx[team]
        if current and mp == current["mp"]:
            return current["draws"][team]
        e = exp.get((team, mp), 0.0)
        return e * walk[:, i, step[mp]] * (1 + cv * rng.standard_normal(sims))

    cur_win = {}
    for mp, a, b in future_games:
        sa, sb = score(a, mp), score(b, mp)
        i, j = idx[a], idx[b]
        a_wins = sa > sb
        wins[:, i] += a_wins
        wins[:, j] += ~a_wins
        h2h[:, i, j] += a_wins
        h2h[:, j, i] += ~a_wins
        pf[:, i] += sa
        pf[:, j] += sb
        if mp == (current["mp"] if current else stakes_mp):
            cur_win[(a, b)] = a_wins

    seeds = rank_standings(wins, h2h, pf)  # seeds[s, k] = team index at seed k+1

    # bracket (team indices); ties in a playoff game go to the higher seed
    def play(hi, lo, mp):
        s_hi = np.stack([score(teams[i], mp) for i in range(n)], axis=1)
        a = s_hi[np.arange(sims), hi]
        b = s_hi[np.arange(sims), lo]
        return np.where(a >= b, hi, lo), np.where(a >= b, lo, hi)

    S = lambda k: seeds[:, k - 1]
    if n_playoff >= 6 and len(rounds) >= 3:
        w36, _ = play(S(3), S(6), rounds[0])
        w45, _ = play(S(4), S(5), rounds[0])
        f1, _ = play(S(1), w45, rounds[1])
        f2, _ = play(S(2), w36, rounds[1])
        champ, runner = play(f1, f2, rounds[2])
    else:
        f1, _ = play(S(1), S(4), rounds[0])
        f2, _ = play(S(2), S(3), rounds[0])
        champ, runner = play(f1, f2, rounds[-1])
    return {"seeds": seeds, "wins": wins, "champ": champ, "finalists": (f1, f2), "cur_win": cur_win}


def summarize(teams, out, n_playoff, done_wins, current_games=()):
    """Per-team odds, seed grid, projected wins, stakes for this week's game, rooting guide."""
    n = len(teams)
    seeds, wins = out["seeds"], out["wins"]
    sims = seeds.shape[0]
    seed_of = np.empty_like(seeds)
    seed_of[np.arange(sims)[:, None], seeds] = np.arange(n)[None, :]  # seed_of[s, i] = 0-based seed
    made = seed_of < n_playoff
    bye = seed_of < 2 if n_playoff >= 6 else np.zeros_like(made)
    champ = out["champ"][:, None] == np.arange(n)[None, :]
    final = (out["finalists"][0][:, None] == np.arange(n)) | (out["finalists"][1][:, None] == np.arange(n))

    res = []
    for i, t in enumerate(teams):
        r = {"team_id": int(t), "playoff": float(made[:, i].mean()), "bye": float(bye[:, i].mean()),
             "final": float(final[:, i].mean()), "title": float(champ[:, i].mean()),
             "seeds": [float((seed_of[:, i] == k).mean()) for k in range(n)],
             "proj_w": float(wins[:, i].mean()), "w_lo": float(np.percentile(wins[:, i], 10)),
             "w_hi": float(np.percentile(wins[:, i], 90))}
        res.append(r)

    # stakes + rooting from the week in progress
    idx = {t: i for i, t in enumerate(teams)}
    games = list(out["cur_win"].items())
    for (a, b), a_wins in games:
        for me, my_win in ((a, a_wins), (b, ~a_wins)):
            i = idx[me]
            p = my_win.mean()
            open_game = MIN_BRANCH <= p <= 1 - MIN_BRANCH
            cond = lambda arr, m: float(arr[m, i].mean()) if open_game else None
            res[i]["stakes"] = {"p_win": float(p),
                                "playoff_w": cond(made, my_win), "playoff_l": cond(made, ~my_win),
                                "bye_w": cond(bye, my_win), "bye_l": cond(bye, ~my_win),
                                "title_w": cond(champ, my_win), "title_l": cond(champ, ~my_win)}
    for i, t in enumerate(teams):
        guide = []
        for (a, b), a_wins in games:
            if t in (a, b) or not (MIN_BRANCH <= a_wins.mean() <= 1 - MIN_BRANCH):
                continue
            d_po = made[a_wins, i].mean() - made[~a_wins, i].mean()
            d_ti = champ[a_wins, i].mean() - champ[~a_wins, i].mean()
            guide.append({"a": int(a), "b": int(b), "root_for": int(a if d_po + d_ti >= 0 else b),
                          "playoff_swing": float(abs(d_po)), "title_swing": float(abs(d_ti))})
        res[i]["rooting"] = sorted(guide, key=lambda g: -(g["playoff_swing"] + g["title_swing"]))
    return res


def game_leverage(teams, out, n_playoff):
    """Stakes-week games, league-wide: how much each result moves everyone's playoff and title odds
    (sum over all teams of |odds if A wins - odds if B wins|). The biggest is the game of the week."""
    n = len(teams)
    seeds = out["seeds"]
    sims = seeds.shape[0]
    seed_of = np.empty_like(seeds)
    seed_of[np.arange(sims)[:, None], seeds] = np.arange(n)[None, :]
    made = seed_of < n_playoff
    champ = out["champ"][:, None] == np.arange(n)[None, :]
    games = []
    for (a, b), a_wins in out["cur_win"].items():
        p = float(a_wins.mean())
        if not (MIN_BRANCH <= p <= 1 - MIN_BRANCH):
            continue
        d_po = np.abs(made[a_wins].mean(axis=0) - made[~a_wins].mean(axis=0))
        d_ti = np.abs(champ[a_wins].mean(axis=0) - champ[~a_wins].mean(axis=0))
        games.append({"a": int(a), "b": int(b), "p_a": round(p, 4),
                      "lev_playoff": round(float(d_po.sum()), 4), "lev_title": round(float(d_ti.sum()), 4)})
    return sorted(games, key=lambda g: -(g["lev_playoff"] + g["lev_title"]))


def clinch_flags(teams, wins_now, games_left, n_playoff):
    """Exact (conservative) clinch/elimination: ties count against the team."""
    out = {}
    for t in teams:
        lo, hi = wins_now[t], wins_now[t] + games_left[t]
        others = [u for u in teams if u != t]
        can_catch = sum(1 for u in others if wins_now[u] + games_left[u] >= lo)
        ahead_for_sure = sum(1 for u in others if wins_now[u] > hi)
        out[t] = {"clinched_playoffs": can_catch <= n_playoff - 1,
                  "clinched_bye": n_playoff >= 6 and can_catch <= 1,
                  "eliminated": ahead_for_sure >= n_playoff}
    return out


class Context:
    """Everything a season simulation needs apart from rosters, so the same season can be re-run with
    changed rosters (trades) or shifted team strength (sensitivity). Runs with the same seed share
    their random numbers, so differences between them come from the change, not from noise."""

    def __init__(self, teams, done, future, later, rounds, caps, games, sp_now, n_playoff, params, sims,
                 avail, current=None, stakes_mp=None):
        self.teams, self.done, self.future, self.later, self.rounds = teams, done, future, later, rounds
        self.stakes_mp = stakes_mp
        self.caps, self.games, self.sp_now, self.n_playoff = caps, games, sp_now, n_playoff
        self.params, self.sims, self.avail, self.current = params, sims, avail, current

    def expected(self, players, seed=7):
        """{(team, mp): expected score} for the given teams' player lists."""
        return expected_scores(players, self.later, self.caps, self.games, self.sp_now,
                               np.random.default_rng(seed), self.avail)

    def run(self, exp, seed=11, sims=None):
        rng = np.random.default_rng(seed)
        out = simulate(self.teams, self.done, self.future, exp, self.rounds, self.n_playoff, self.params,
                       sims or self.sims, rng, current=self.current, stakes_mp=self.stakes_mp)
        self.games_lev = game_leverage(self.teams, out, self.n_playoff)
        return {r["team_id"]: r for r in summarize(self.teams, out, self.n_playoff, None)}

    def weekly(self, exp, tid):
        """Average expected score per regular-season week still to come (after the current one)."""
        reg = [mp for mp in self.later if mp not in self.rounds]
        v = [exp[(tid, mp)] for mp in reg if (tid, mp) in exp]
        return float(np.mean(v)) if v else 0.0
