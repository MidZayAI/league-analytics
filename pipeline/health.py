"""League > Health: what injuries cost each team, and how much of it was luck.

Injury cost (per team-week): the week-start roster's expected points with everyone healthy minus with who
actually played, under the weekly games cap (best lineups; cap games the roster can't fill go to a
replacement-level free agent, so a missed game costs his points above the next-best option, the same rule as
Who played). Split into long absences (inside a run of 3+ straight missed NBA games) and short ones (rest days, knocks).

Ghosts: a player who gets hurt keeps costing the team that had him when he got hurt until he plays
again, even after they drop or trade him (the site's weekly "Who played" stops counting him once he is
ruled out, and at the drop). Not luck: players picked up while already hurt, players out from day 1
(known at the draft). Streaming replacements stay a skill (Pickups), so they don't cancel the injury.

Health luck = normal injury cost for that roster (players' prior-season sit rates, shrunk to the league
average) minus the actual cost. Netted against the opponent's that week it gives injury wins (chance
the result flips). Completed seasons also get playoff / bye / title swung: an injury-neutral league
simulated through the real standings rules and bracket (each team's real weekly scores + its excess
injury cost, with noise), minus a noise-only control.

Writes site/data/health.json. Finished seasons are cached in data/tidy (health_v1_{season}.pkl); the
current season caches finished weeks and recomputes only the newest ones.
"""
import json
import sys
from datetime import datetime, timezone
from itertools import combinations
from math import erf, sqrt
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import expected as E  # noqa: E402
import usage as u  # noqa: E402
from normalize import cached_seasons, load_season  # noqa: E402
from season_sim import league_format  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
TIDY = ROOT / "data" / "tidy"
OUT = ROOT / "site" / "data" / "health.json"
VERSION = "v3"  # v3: open cap games filled at replacement level
FIRST_SEASON = 2023        # sit rates need two prior seasons of logs
LONG_RUN = 3               # straight missed team games that make an absence "long"
SHRINK_K = 25              # team-games of league-average sit rate blended into each player's own rate
NORMAL_SIMS = 300
GAME_SD = 12.0             # fantasy-point sd of one game: noise on a restored score
MC = 4000
ROS_K = 0.7                # outlook: scales the miss-rate fit so the league's rest-of-season level matches history
ROS_SIMS = 2000
RECOMPUTE_LAST = 2         # current season: finished weeks this recent are recomputed (runs can still grow)
Phi = lambda z: 0.5 * (1 + erf(z / sqrt(2)))


# ---------------------------------------------------------------- who missed what

def status_map(season, pro_of_league):
    """(aid, date) -> 'P' played / 'L' missed inside a run of 3+ / 'S' short miss, for every date his NBA
    team played. Team by date from his game-log spans; players with no logs (out all season) use their
    league pro team."""
    pg = u.player_games([season])
    played = set(zip(pg.aid, pg.date))
    tg = u.team_games(pg)
    tdates = {team: [d for d, _ in v] for (s, team), v in tg.items() if s == season}
    spans = pg.groupby(["aid", "team"]).date.agg(["min", "max"]).reset_index().sort_values(["aid", "min"])
    out = {}

    def label(aid, seq):
        i = 0
        while i < len(seq):
            d = seq[i][0]
            if (aid, d) in played:
                out[(aid, d)] = "P"
                i += 1
                continue
            j = i
            while j < len(seq) and (aid, seq[j][0]) not in played:
                j += 1
            for k in range(i, j):
                out[(aid, seq[k][0])] = "L" if j - i >= LONG_RUN else "S"
            i = j

    for aid, g in spans.groupby("aid"):
        rows = list(g.itertuples())
        seq = []
        for n, r in enumerate(rows):
            lo = "0000" if n == 0 else rows[n - 1].max
            hi = r.max if n < len(rows) - 1 else "9999"
            seq += [(d, r.team) for d in tdates.get(r.team, []) if lo < d <= hi]
        label(int(aid), sorted(seq))
    logged = set(int(a) for a in pg.aid.unique())
    for aid, pro in pro_of_league.items():
        if aid not in logged:
            label(aid, [(d, pro) for d in tdates.get(pro, [])])
    return out


def sit_rates(season):
    """Normal sit rate per player from the two prior seasons (weights 1, .5), shrunk toward the league
    average of fantasy-relevant players. No hindsight."""
    miss, tot, fpmax = {}, {}, {}
    for s, w in ((season - 1, 1.0), (season - 2, 0.5)):
        try:
            pg = u.player_games([s])
        except Exception:  # noqa: BLE001
            continue
        if pg.empty:
            continue
        tg = u.team_games(pg)
        tdates = {team: [d for d, _ in v] for (ss, team), v in tg.items()}
        for (aid, team), g in pg.groupby(["aid", "team"]):
            first, last = g.date.min(), g.date.max()
            n_team = sum(1 for d in tdates.get(team, []) if first <= d <= last)
            miss[aid] = miss.get(aid, 0) + w * max(n_team - len(g), 0)
            tot[aid] = tot.get(aid, 0) + w * n_team
        for aid, g in pg.groupby("aid"):   # games after his last appearance count as missed too
            team = g.sort_values("date").team.iloc[-1]
            after = sum(1 for d in tdates.get(team, []) if d > g.date.max())
            miss[aid] = miss.get(aid, 0) + w * after
            tot[aid] = tot.get(aid, 0) + w * after
        for a, v in pg.groupby("aid").fp.mean().items():
            fpmax[a] = max(fpmax.get(a, 0), v)
    rel = [a for a in tot if tot[a] >= 20 and fpmax.get(a, 0) >= 20]
    avg = float(sum(miss[a] for a in rel) / sum(tot[a] for a in rel)) if rel else 0.15
    return {a: (miss[a] + SHRINK_K * avg) / (tot[a] + SHRINK_K) for a in tot}, avg


def find_runs(stat):
    """Long-miss runs: dates, the date of his last game before it (None = out from day 1), return date."""
    by = {}
    for (aid, dt), s in stat.items():
        by.setdefault(aid, []).append((dt, s))
    runs, run_at = [], {}
    for aid, seq in by.items():
        seq.sort()
        last_p, i = None, 0
        while i < len(seq):
            dt, s = seq[i]
            if s == "P":
                last_p = dt
                i += 1
                continue
            if s != "L":
                i += 1
                continue
            j = i
            while j < len(seq) and seq[j][1] == "L":
                j += 1
            r = {"aid": aid, "dates": [x[0] for x in seq[i:j]], "last_p": last_p,
                 "ret": seq[j][0] if j < len(seq) else None}
            runs.append(r)
            for x in r["dates"]:
                run_at[(aid, x)] = r
            i = j
    return runs, run_at


# ---------------------------------------------------------------- injury cost per team-week

def filled_value(C, p, cap, sims, rng, repl):
    """Best-lineup points of candidate games C (sp, mu) at chances to play p, open cap games at repl.
    Returns (points, each game's chance of being used)."""
    v, use = E.expected_value(pd.DataFrame({"sp": C.sp, "mu": C.mu, "p": p}), cap, sims, rng)
    return v + max(cap - float(use.sum()), 0.0) * repl, use


def above_slot(C, use, healthy, cap, repl):
    """Points above whoever would take the cap game: how a week's cost is shared among the missing players."""
    slot = healthy - filled_value(C, np.ones(len(C)) if "live" not in C else C.live.astype(float), cap - 1, 1, None, repl)[0] if cap > 1 else repl
    return np.maximum(C.mu.to_numpy(float) - slot, 0.0) * use

class SeasonData:
    def __init__(self, season, t, model):
        self.season, self.t, self.model = season, t, model
        self.ctx = E.SeasonContext(season, t, model)
        d = t["daily"].drop_duplicates(["sp", "player_id"])
        pro_of = {int(k): int(v) for k, v in d.sort_values("sp").groupby("player_id").pro.last().items()}
        self.stat = status_map(season, pro_of)
        self.rate, self.avg = sit_rates(season)
        self.runs, self.run_at = find_runs(self.stat)
        self.date_of = {int(a): str(b) for a, b in zip(t["calendar"].sp, t["calendar"].date)}
        self.sp_of = {v: k for k, v in self.date_of.items()}
        self.team_on = {(int(sp), int(pid)): int(tm) for sp, pid, tm in zip(d.sp, d.player_id, d.team_id)}
        self.on_team = {}
        for (sp, pid), tm in self.team_on.items():
            self.on_team.setdefault((sp, tm), set()).add(pid)
        for r in self.runs:  # owner = the team that had him on the day of his last game before the run
            r["owner"] = self.team_on.get((self.sp_of.get(r["last_p"], -1), r["aid"])) if r["last_p"] else None
        self.names = dict(zip(d.player_id.astype(int), d.name))
        self.reg, self.rounds, self.n_po = league_format(season, t)
        self.caps = t["caps"].set_index("mp")
        try:  # replacement level per matchup week, the same numbers Who played and Pickups use
            import draft
            sps = sorted(int(x) for x in t["daily"].sp.unique())
            self.repl, _ = draft.weekly_replacement(season, t["caps"], dict(zip(t["calendar"].sp, t["calendar"].date)),
                                                    sps[0], sps[-1], len(t["teams"]) * 13, model.repl)
        except Exception as e:  # noqa: BLE001
            print(f"health {season}: weekly replacement level skipped ({e})")
            self.repl = {}
        self.repl_last = float(self.repl[max(self.repl)]) if self.repl else float(model.repl)   # weeks still to come

    def week(self, r, cap=None):
        """Injury cost of one matchup row (team-week). Returns (week dict, missed-player rows) or None.
        cap: override the week's games cap (the week in progress uses its share so far)."""
        c = self.caps.loc[r.mp]
        days = range(int(c.sp_start), int(c.sp_end) + 1)
        start = next((sp for sp in days if (sp, r.team_id) in self.on_team), None)
        if start is None:
            return None
        roster0 = self.on_team[(start, r.team_id)]
        cand = []
        for pid in roster0:
            for sp in days:
                dt = self.date_of.get(sp)
                st = self.stat.get((pid, dt))
                if st is None:
                    continue
                kind = "own"
                if st == "L" and self.run_at[(pid, dt)]["owner"] != r.team_id:
                    kind = "acq"   # already hurt when they got him: priced in
                cand.append((sp, pid, st, kind))
        for run in self.runs:
            if run["owner"] != r.team_id or run["aid"] in roster0:
                continue
            for dt in run["dates"]:
                sp = self.sp_of.get(dt)
                if sp in days:
                    cand.append((sp, run["aid"], "L", "ghost"))
        if not cand:
            return None
        C = pd.DataFrame(cand, columns=["sp", "pid", "st", "kind"])
        mu = self.model.finish(self.ctx.raw(days[0]), list(C.pid.unique())).mu.clip(lower=1.0).to_dict()
        C["mu"] = C.pid.map(lambda p: float(mu.get(p, 1.0)))
        cap = int(c.cap) if cap is None else int(cap)
        repl = float(self.repl.get(int(r.mp), self.repl_last))
        live = (C.kind != "acq").to_numpy()
        C["live"] = live
        played = (C.st == "P").to_numpy()
        rng = np.random.default_rng(self.season * 10000 + int(r.mp) * 100 + int(r.team_id))

        def ev(p, sims=1):
            return filled_value(C, p, cap, sims, rng, repl)
        healthy, use = ev(live.astype(float))
        actual, _ = ev(played.astype(float))
        noshort, _ = ev((live & (C.st != "L").to_numpy()).astype(float))
        ghostless, _ = ev((live & (C.kind != "ghost").to_numpy()).astype(float))
        normal, _ = ev(np.where(live, [1 - self.rate.get(p, self.avg) for p in C.pid], 0.0), NORMAL_SIMS)
        C["use"] = use
        C["above"] = above_slot(C, use, healthy, cap, repl)
        missed = C[live & ~played]
        tot = float(missed.above.sum())
        cost = healthy - actual
        lost = []
        for (pid, kind), g in missed.groupby(["pid", "kind"]):
            Ld = g[g.st == "L"]
            run = self.run_at[(pid, self.date_of[int(Ld.sp.iloc[0])])] if len(Ld) else None
            lost.append({"season": self.season, "mp": int(r.mp), "team_id": int(r.team_id), "pid": int(pid),
                         "kind": kind, "games": len(g), "long": len(Ld),
                         "pts": max(cost, 0.0) * float(g.above.sum()) / tot if tot > 0 else 0.0,
                         "run": (int(pid), run["dates"][0]) if run else None})
        wk = {"season": self.season, "mp": int(r.mp), "playoff": int(r.mp) in self.rounds, "tier": r.tier,
              "team_id": int(r.team_id), "opp_id": int(r.opp_id) if pd.notna(r.opp_id) else None,
              "pts": float(r.pts), "opp_pts": float(r.opp_pts) if pd.notna(r.opp_pts) else None,
              "healthy": healthy, "actual": actual, "cost": cost, "normal": healthy - normal,
              "long": healthy - noshort, "short": noshort - actual, "ghost": healthy - ghostless,
              "miss_games": int((~played & live & (C.use > 0.5).to_numpy()).sum())}
        wk["excess"] = wk["cost"] - wk["normal"]
        return wk, lost

    def rows(self, mps=None):
        m = self.t["matchups"]
        todo = m[(m.mp.isin(self.reg) & m.result.notna() & m.opp_id.notna()) | (m.mp.isin(self.rounds) & (m.pts > 0))]
        if mps is not None:
            todo = todo[todo.mp.isin(mps)]
        W, L = [], []
        for r in todo.itertuples():
            x = self.week(r)
            if x:
                W.append(x[0])
                L += x[1]
        return W, L


def add_net(W):
    """Own excess minus the opponent's that week, and the chance it flipped the result."""
    key = {(w["mp"], w["team_id"]): w for w in W}
    sd_of = lambda w: GAME_SD * sqrt(max(w["miss_games"], 1))
    for w in W:
        o = key.get((w["mp"], w["opp_id"])) if w["opp_id"] else None
        w["net"] = w["excess"] - (o["excess"] if o else 0.0)
        w["dwin"] = None
        if o is not None and w["opp_pts"] is not None:
            margin = w["pts"] - w["opp_pts"]
            sd = sqrt(sd_of(w) ** 2 + sd_of(o) ** 2)
            w["dwin"] = Phi((margin + w["net"]) / sd) - (1.0 if margin > 0 else 0.0)   # + = injuries cost a win


# ---------------------------------------------------------------- standings / bracket replays

def standings(res, teams, flip=None):
    """res: (a, b, pa, pb). Wins; a 2-team tie -> head-to-head, then points for; a 3+-team tie -> points
    for unless every pair met equally often (then head-to-head). Matches every real season's seeds.
    flip = index into res whose result is reversed (points for unchanged)."""
    W = {t: 0 for t in teams}
    PF = {t: 0.0 for t in teams}
    H = {}
    for i, (a, b, pa, pb) in enumerate(res):
        PF[a] += pa
        PF[b] += pb
        if pa == pb:
            continue
        w, l = (a, b) if pa > pb else (b, a)
        if i == flip:
            w, l = l, w
        W[w] += 1
        H[(w, l)] = H.get((w, l), 0) + 1
    order = []
    for wins in sorted(set(W.values()), reverse=True):
        grp = [t for t in teams if W[t] == wins]
        meets = {p: H.get(p, 0) + H.get(p[::-1], 0) for p in combinations(grp, 2)}
        h2h = len(grp) >= 2 and (len(grp) == 2 or len(set(meets.values())) == 1) and any(meets.values())
        order += sorted(grp, key=lambda t: (sum(H.get((t, o), 0) for o in grp if o != t) if h2h else 0, PF[t]),
                        reverse=True)
    return order


def bracket(seeds, score, rounds, n_po, override=None):
    """Winners bracket with real weekly scores (higher seed wins ties); override[(mp, frozenset)] = winner."""
    override = override or {}
    games = []

    def play(hi, lo, mp):
        games.append((mp, hi, lo))
        k = (mp, frozenset((hi, lo)))
        if k in override:
            return override[k]
        return hi if score(hi, mp) >= score(lo, mp) else lo
    S = lambda k: seeds[k - 1]
    if n_po >= 6:
        w36, w45 = play(S(3), S(6), rounds[0]), play(S(4), S(5), rounds[0])
        f1, f2 = play(S(1), w45, rounds[1]), play(S(2), w36, rounds[1])
        return play(f1, f2, rounds[2]), games
    f1, f2 = play(S(1), S(4), rounds[0]), play(S(2), S(3), rounds[0])
    return play(f1, f2, rounds[1]), games


def season_effects(sd_, W):
    """Injury-neutral league minus a noise-only control (common random numbers): wins, playoff, bye,
    title per team, and how much of the title swing came in playoff weeks. Also checks the replay."""
    t, season = sd_.t, sd_.season
    m = t["matchups"]
    teams = sorted(int(x) for x in t["teams"].team_id)
    regrows = [w for w in W if not w["playoff"] and w["opp_id"] is not None and w["team_id"] < w["opp_id"]]
    allpts = {(int(x.mp), int(x.team_id)): float(x.pts) for x in m.itertuples() if pd.notna(x.pts) and x.pts > 0}
    tmean = {tm: np.mean([v for (mp, t_), v in allpts.items() if t_ == tm and mp in sd_.reg]) for tm in teams}
    keys = [(w["mp"], w["team_id"]) for w in W]
    ex = np.array([w["excess"] for w in W])
    sd = np.array([GAME_SD * sqrt(max(w["miss_games"], 1)) for w in W])
    po = np.array([bool(w["playoff"]) for w in W])
    n_po, rounds = sd_.n_po, sd_.rounds

    def world(adj):
        res = [(w["team_id"], w["opp_id"], w["pts"] + adj.get((w["mp"], w["team_id"]), 0.0),
                w["opp_pts"] + adj.get((w["mp"], w["opp_id"]), 0.0)) for w in regrows]
        seeds = standings(res, teams)
        champ, _ = bracket(seeds, lambda tm, mp: allpts.get((mp, tm), tmean[tm]) + adj.get((mp, tm), 0.0), rounds, n_po)
        wins = {tm: 0 for tm in teams}
        for a, b, pa, pb in res:
            wins[a if pa > pb else b] += 1
        rank = {tm: i for i, tm in enumerate(seeds)}
        return np.array([[wins[tm], rank[tm] < n_po, rank[tm] < 2 and n_po >= 6, champ == tm] for tm in teams], float)

    base = world({})
    seeds0 = standings([(w["team_id"], w["opp_id"], w["pts"], w["opp_pts"]) for w in regrows], teams)
    real_seeds = [int(x) for x in t["teams"].sort_values("seed").team_id]
    real_champ = int(t["teams"].set_index("rank_final").team_id.get(1))
    ok = seeds0 == real_seeds and teams[int(np.argmax(base[:, 3]))] == real_champ
    rng = np.random.default_rng(season)
    acc = {k: np.zeros((len(teams), 4)) for k in ("noise", "all", "reg")}
    for _ in range(MC):
        z = rng.normal(0, 1, len(W)) * sd
        acc["noise"] += world(dict(zip(keys, z)))
        acc["all"] += world(dict(zip(keys, z + ex)))
        acc["reg"] += world(dict(zip(keys, z + np.where(po, 0.0, ex))))
    n, a, r_ = (acc[k] / MC for k in ("noise", "all", "reg"))
    out = {}
    for i, tm in enumerate(teams):   # + = injury luck helped (reality minus the injury-neutral league)
        out[tm] = {"wins_sim": round(n[i, 0] - a[i, 0], 2), "playoff": round(n[i, 1] - a[i, 1], 3),
                   "bye": round(n[i, 2] - a[i, 2], 3), "title": round(n[i, 3] - a[i, 3], 3),
                   "title_po": round(r_[i, 3] - a[i, 3], 3),
                   "made": bool(base[i, 1]), "won": bool(base[i, 3])}
    return out, ok


# ---------------------------------------------------------------- per season, cached

def miss_runs(current):
    """Lengths of every NBA miss run (straight missed team games) by fantasy-relevant players
    (20+ FP/g) in finished seasons since 2022. Cached per current season."""
    path = TIDY / f"health_{VERSION}_runs_{current}.npy"
    if path.exists():
        return np.load(path)
    runs = []
    for s in range(2022, current):
        try:
            pg = u.player_games([s])
        except Exception:  # noqa: BLE001
            continue
        if pg.empty:
            continue
        fp = pg.groupby("aid").fp.mean()
        tdates = {team: [d for d, _ in v] for (ss, team), v in u.team_games(pg).items()}
        for aid, g in pg.groupby("aid"):
            if fp[aid] < 20:
                continue
            team, pl, k = g.team.mode().iloc[0], set(g.date), 0
            for d in tdates.get(team, []):
                if d in pl:
                    if k:
                        runs.append(k)
                    k = 0
                else:
                    k += 1
            if k:
                runs.append(k)
    runs = np.array(runs, dtype=int)
    TIDY.mkdir(parents=True, exist_ok=True)
    np.save(path, runs)
    return runs


def outlook(sd_):
    """Rest-of-season injury cost per week for each current roster: every player's availability is
    simulated game by game. Absences start at a rate from his own miss rate (this season 0.35,
    prior seasons 0.08, base 0.18, x ROS_K) and last a length drawn from real NBA miss runs;
    players out right now finish their current run first. Ghosts (dropped players) aren't counted."""
    from simulate import allocate
    t, season = sd_.t, sd_.season
    rng = np.random.default_rng(season)
    runs = miss_runs(season)
    if not len(runs):
        return None
    mean_run = runs.mean()
    m = t["matchups"]
    d = t["daily"].drop_duplicates(["sp", "player_id"])
    last_sp = int(d.sp.max())
    today = sd_.date_of.get(last_sp)
    weeks = sorted(int(x) for x in m[m.mp.isin(sd_.reg) & m.opp_id.notna() & m.result.isna()].mp.unique()
                   if int(sd_.caps.loc[x].sp_start) > last_sp)
    if not weeks:
        return None
    pro_of = {int(k): int(v) for k, v in d.sort_values("sp").groupby("player_id").pro.last().items()}
    by_aid = {}
    for (aid, dt), st in sd_.stat.items():
        if dt <= today:
            by_aid.setdefault(aid, []).append((dt, st))

    def draw(k, n):
        pool = runs[runs > k]
        return np.full(n, 200) if not len(pool) else rng.choice(pool, n) - k

    out, C = {}, []
    tids = sorted(int(x) for x in d[d.sp == last_sp].team_id.unique())
    for tid in tids:
        pids = [int(x) for x in d[(d.sp == last_sp) & (d.team_id == tid)].player_id]
        mu = sd_.model.finish(sd_.ctx.raw(last_sp + 1), pids).mu.clip(lower=1.0).to_dict()
        info = {}
        for pid in pids:
            seq = sorted(by_aid.get(pid, []))
            cur = float(np.mean([x != "P" for _, x in seq])) if seq else 1.0
            k = 0
            for _, x in reversed(seq):
                if x == "P":
                    break
                k += 1
            r = float(np.clip(ROS_K * (0.18 + 0.35 * cur + 0.08 * sd_.rate.get(pid, sd_.avg)), 0.01, 0.95))
            info[pid] = (r, k)
        G = [(mp, sp, pid, float(mu.get(pid, 1.0)))
             for mp in weeks for sp in range(int(sd_.caps.loc[mp].sp_start), int(sd_.caps.loc[mp].sp_end) + 1)
             for pid in pids if pro_of.get(pid) in t["pro_games"].get(sp, ())]
        if not G:
            continue
        G = pd.DataFrame(G, columns=["mp", "sp", "pid", "mu"])
        avail = np.ones((ROS_SIMS, len(G)), bool)
        gp = G.pid.to_numpy()
        miss_pts = {}
        for pid in pids:
            idx = np.where(gp == pid)[0]
            if not len(idx):
                continue
            r, k = info[pid]
            a = 1.0 / max(mean_run * (1 - r) / max(r, 1e-3), 1.0)   # chance a new absence starts each game
            left = draw(k, ROS_SIMS) if k > 0 else np.zeros(ROS_SIMS, int)
            out_ = np.zeros((ROS_SIMS, len(idx)), bool)
            for i in range(len(idx)):
                start = (left <= 0) & (rng.random(ROS_SIMS) < a)
                if start.any():
                    left[start] = draw(0, int(start.sum()))
                o = left > 0
                out_[:, i] = o
                left = left - o
            avail[:, idx] = ~out_
            miss_pts[pid] = float(out_.mean(axis=0).sum() * max(mu.get(pid, 1.0) - sd_.repl_last, 0.0))
        cost = np.zeros(ROS_SIMS)
        mu_all, sp_all, mp_all = G.mu.to_numpy(), G.sp.to_numpy(), G.mp.to_numpy()
        for mp in weeks:
            sel = mp_all == mp
            if not sel.any():
                continue
            mu_w, sp_w, cap = mu_all[sel], sp_all[sel], int(sd_.caps.loc[mp].cap)
            k1, k = allocate(np.ones((1, sel.sum()), bool), mu_w, sp_w, cap)[0], allocate(avail[:, sel], mu_w, sp_w, cap)
            # open cap games go to a replacement-level free agent
            cost += float((mu_w * k1).sum()) - (k * mu_w).sum(axis=1) + (k.sum(axis=1) - k1.sum()) * sd_.repl_last
        cost /= len(weeks)
        C.append(cost)
        risk = sorted(miss_pts, key=lambda p: -miss_pts[p])[:4]
        out[tid] = {"team_id": tid,
                    "risk": [{"name": sd_.names.get(p), "games_out": int(round(float(
                        (~avail[:, np.where(gp == p)[0]]).sum(axis=1).mean()))),
                        "out_now": info[p][1], "games": int((gp == p).sum())} for p in risk if miss_pts[p] >= 5]}
        out[tid]["_cost"] = cost
    if not C:
        return None
    C = np.column_stack(C)
    med = np.median(C, axis=1)
    rank = np.argsort(np.argsort(C, axis=1), axis=1)
    rows = []
    for j, tid in enumerate([x for x in tids if x in out]):
        c = out[tid].pop("_cost")
        rows.append({**out[tid], "ros_w": round(float(c.mean()), 1), "p10": round(float(np.percentile(c, 10))),
                     "p90": round(float(np.percentile(c, 90))), "p_better_median": round(float(np.mean(c < med)), 3),
                     "p_healthiest": round(float(np.mean(rank[:, j] == 0)), 3), "_c": c})
    return {"weeks": weeks, "from_mp": weeks[0], "to_mp": weeks[-1], "sims": ROS_SIMS, "teams": rows}


def compute_season(season, t, model, current):
    path = TIDY / f"health_{VERSION}_{season}.pkl"
    cached = pd.read_pickle(path) if path.exists() else None
    if cached is not None and not current:
        return cached
    sd_ = SeasonData(season, t, model)
    if current:
        m = t["matchups"]
        done = sorted(int(x) for x in m[m.result.notna() & m.opp_id.notna()].mp.unique())
        keep = set(done[:-RECOMPUTE_LAST]) if len(done) > RECOMPUTE_LAST else set()
        old = cached if cached is not None and cached.get("current") else {"W": [], "L": []}
        keep &= {w["mp"] for w in old["W"]}   # only weeks actually in the cache
        W = [w for w in old["W"] if w["mp"] in keep]
        L = [x for x in old["L"] if x["mp"] in keep]
        W2, L2 = sd_.rows([mp for mp in done if mp not in keep])
        W, L = W + W2, L + L2
    else:
        W, L = sd_.rows()
    add_net(W)
    cur = None
    if current:
        try:
            cur = current_week(sd_)
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            print(f"health {season}: current week skipped ({e})")
    res = {"current": current, "W": W, "L": L, "effects": None, "replay_ok": None, "cur": cur,
           "names": sd_.names, "ongoing": {(r["aid"], r["dates"][0]) for r in sd_.runs if r["ret"] is None}}
    if not current:
        res["effects"], res["replay_ok"] = season_effects(sd_, W)
    else:
        try:
            res["outlook"] = outlook(sd_)
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            print(f"health {season}: outlook skipped ({e})")
    TIDY.mkdir(parents=True, exist_ok=True)
    pd.to_pickle(res, path)
    return res


def current_week(sd_):
    """The matchup week in progress, through the last day with game logs: same injury cost as a finished
    week (sd_.week skips days with no status yet). Kept apart from the season numbers."""
    m = sd_.t["matchups"]
    logged = [dt for (_, dt) in sd_.stat]
    if not logged:
        return None
    last = max(logged)
    last_sp = sd_.sp_of.get(last)
    open_ = m[m.result.isna() & m.opp_id.notna() & (m.mp.isin(sd_.reg) | m.mp.isin(sd_.rounds))]
    mps = sorted(int(x) for x in open_.mp.unique() if last_sp is not None and int(sd_.caps.loc[x].sp_start) <= last_sp)
    if not mps:
        return None
    mp = mps[0]
    c = sd_.caps.loc[mp]
    thru = max((sd_.date_of[sp] for sp in range(int(c.sp_start), int(c.sp_end) + 1)
                if sd_.date_of.get(sp) and sd_.date_of[sp] <= last), default=None)
    # the cap so far: the week's cap times the share of its NBA games already played
    games = lambda sps: sum(len(sd_.t["pro_games"].get(sp, ())) for sp in sps)
    days = range(int(c.sp_start), int(c.sp_end) + 1)
    done = [sp for sp in days if sd_.date_of.get(sp) and sd_.date_of[sp] <= last]
    share = games(done) / max(games(days), 1)
    cap = max(int(round(int(c.cap) * share)), 1)
    W, L = [], []
    for r in open_[open_.mp == mp].itertuples():
        x = sd_.week(r, cap)
        if x:
            W.append(x[0])
            L += x[1]
    key = {w["team_id"]: w for w in W}
    rows = []
    for w in W:
        o = key.get(w["opp_id"])
        out = sorted((x for x in L if x["team_id"] == w["team_id"] and x["pts"] >= 1), key=lambda x: -x["pts"])[:5]
        rows.append({"team_id": w["team_id"], "opp_id": w["opp_id"], "cost": round(w["cost"]), "normal": round(w["normal"]),
                     "excess": round(w["excess"]), "net": round(w["excess"] - (o["excess"] if o else 0.0)),
                     "out": [[sd_.names.get(x["pid"]), x["games"], round(x["pts"]), int(x["kind"] == "ghost"), int(x["long"] > 0)]
                             for x in out]})
    return {"mp": mp, "thru": thru, "start": sd_.date_of.get(int(c.sp_start)), "end": sd_.date_of.get(int(c.sp_end)),
            "playoff": mp in sd_.rounds, "cap": int(c.cap), "cap_so_far": cap, "share": round(share, 3), "rows": rows}


def summarize(season, res, teams_df, pool):
    W = pd.DataFrame(res["W"])
    L = pd.DataFrame(res["L"])
    reg = W[~W.playoff]
    n_weeks = int(reg.mp.nunique())
    names = res["names"]
    team_rows = []
    for tid, g in reg.groupby("team_id"):
        per = lambda col: float(g[col].mean())
        luck = -per("excess")
        Lt = L[(L.team_id == tid) & ~L.mp.isin(W[W.playoff].mp)] if len(L) else L
        top = (Lt.groupby("pid").agg(games=("games", "sum"), pts=("pts", "sum")).sort_values("pts", ascending=False).head(3)
               if len(Lt) else pd.DataFrame())
        row = {"team_id": int(tid), "weeks": len(g), "cost_w": round(per("cost"), 1), "long_w": round(per("long"), 1),
               "short_w": round(per("short"), 1), "ghost_w": round(per("ghost"), 1), "normal_w": round(per("normal"), 1),
               "luck_w_pts": round(luck, 1), "net_w": round(-per("net"), 1),
               "luck_w": round(-float(g.dwin.dropna().sum()), 2),
               "pct": pctile(luck, pool_for(pool, n_weeks)),
               "games_missed": int(Lt.games.sum()) if len(Lt) else 0,
               "top": [{"id": int(p), "name": names.get(int(p)), "games": int(r.games), "pts": round(float(r.pts))}
                       for p, r in top.iterrows()]}
        if res["effects"]:
            row.update(res["effects"].get(int(tid), {}))
        team_rows.append(row)
    inj = []
    if len(L):
        LL = L[L.run.notna()]
        for run, g in LL.groupby("run"):
            pid = int(run[0])
            tid = int(g.groupby("team_id").pts.sum().idxmax())
            inj.append({"id": pid, "name": names.get(pid), "team_id": tid, "games": int(g.long.sum()),
                        "after_drop": int(g[g.kind == "ghost"].games.sum()), "pts": round(float(g.pts.sum())),
                        "first_mp": int(g.mp.min()), "last_mp": int(g.mp.max()),
                        "ongoing": tuple(run) in res["ongoing"]})
        inj = sorted(inj, key=lambda x: -x["pts"])
    for row in team_rows:   # team pages: each team's own biggest long injuries
        row["injuries"] = [x for x in inj if x["team_id"] == row["team_id"] and x["pts"] >= 1][:4]
    # matchup pages: each team-week's cost, normal, flip chance and who was out
    weeks = []
    for w in res["W"]:
        out = L[(L.mp == w["mp"]) & (L.team_id == w["team_id"])].sort_values("pts", ascending=False).head(4) if len(L) else L
        weeks.append({"mp": w["mp"], "team_id": w["team_id"], "cost": round(w["cost"]), "normal": round(w["normal"]),
                      "dwin": None if w.get("dwin") is None else round(w["dwin"], 2),
                      "out": [[names.get(int(r.pid)), int(r.games), round(float(r.pts)), int(r.kind == "ghost"), int(r.long > 0)]
                              for r in out.itertuples() if r.pts >= 1]})
    return {"complete": not res["current"], "through_mp": int(reg.mp.max()) if len(reg) else None, "weeks": n_weeks,
            "replay_ok": res["replay_ok"], "teams": sorted(team_rows, key=lambda r: -r["luck_w_pts"]), "injuries": inj[:15],
            "week_rows": weeks, "cur_week": res.get("cur")}


def big_weeks(season, t, res, top=8):
    """Single-game what-ifs: weeks a team lost with worse injury luck than its opponent, and what that
    one result was worth (everything else as it really happened). Shown from the hurt side."""
    W = res["W"]
    reg, rounds, n_po = league_format(season, t)
    m = t["matchups"]
    teams = sorted(int(x) for x in t["teams"].team_id)
    mid = {(int(x.mp), int(x.team_id)): int(x.matchup_id) for x in m.itertuples() if pd.notna(x.matchup_id)}
    allpts = {(int(x.mp), int(x.team_id)): float(x.pts) for x in m.itertuples() if pd.notna(x.pts) and x.pts > 0}
    tmean = {tm: np.mean([v for (mp, t_), v in allpts.items() if t_ == tm and mp in reg]) for tm in teams}
    sc = lambda tm, mp: allpts.get((mp, tm), tmean[tm])
    regrows = [w for w in W if not w["playoff"] and w["opp_id"] is not None and w["team_id"] < w["opp_id"]]
    rr = [(w["team_id"], w["opp_id"], w["pts"], w["opp_pts"]) for w in regrows]
    seeds0 = standings(rr, teams)
    champ0, games0 = bracket(seeds0, sc, rounds, n_po)
    real = {frozenset((g[1], g[2])): g[0] for g in games0}

    def outcome(tm, seeds, champ):
        i = seeds.index(tm)
        return np.array([i < n_po, i < 2 and n_po >= 6, champ == tm], float)
    L = pd.DataFrame(res["L"])
    who = lambda mp, tid: [{"name": res["names"].get(int(r.pid)), "games": int(r.games), "pts": round(float(r.pts)),
                            "dropped": r.kind == "ghost"}
                           for r in L[(L.mp == mp) & (L.team_id == tid)].sort_values("pts", ascending=False).head(3).itertuples()]
    out = []
    for w in W:
        if w.get("dwin") is None or w["dwin"] < 0.15 or w["pts"] >= w["opp_pts"]:
            continue
        a, b = w["team_id"], w["opp_id"]
        if w["playoff"]:
            if real.get(frozenset((a, b))) != w["mp"]:
                continue
            s1 = seeds0
            c1, _ = bracket(s1, sc, rounds, n_po, {(w["mp"], frozenset((a, b))): a})
        else:
            i = next(k for k, x in enumerate(regrows) if x["mp"] == w["mp"] and {x["team_id"], x["opp_id"]} == {a, b})
            s1 = standings(rr, teams, flip=i)
            c1, _ = bracket(s1, sc, rounds, n_po)
        st = outcome(a, s1, c1) - outcome(a, seeds0, champ0)
        if not st.any():
            continue
        p = float(w["dwin"])
        rnd = rounds.index(w["mp"]) if w["mp"] in rounds else None
        stage = None if rnd is None else ("Final" if rnd == len(rounds) - 1 else "Semifinal" if rnd == len(rounds) - 2 else "Quarterfinal")
        out.append({"mp": w["mp"], "stage": stage, "team_id": a, "opp_id": b, "pts": round(w["pts"]), "opp_pts": round(w["opp_pts"]),
                    "net": round(-w["net"]), "p_flip": round(p, 2), "matchup_id": mid.get((w["mp"], a)),
                    "playoff": round(float(st[0]), 0), "bye": round(float(st[1]), 0), "title": round(float(st[2]), 0),
                    "score": p * (st[2] + 0.5 * st[1] + 0.3 * st[0]), "own": who(w["mp"], a), "opp": who(w["mp"], b)})
    out.sort(key=lambda x: -x["score"])
    for x in out:
        x.pop("score")
    return out[:top]


def franchises(tables, out):
    """All-time per franchise (owner), finished seasons only."""
    rows = {}
    for s, d in out["seasons"].items():
        if not d["complete"]:
            continue
        tm = tables[int(s)]["teams"].set_index("team_id")
        for r in d["teams"]:
            oid = str(tm.owner_id.get(r["team_id"]))
            f = rows.setdefault(oid, {"owner_id": oid, "seasons": 0, "weeks": 0, "luck_pts": 0.0, "luck_w": 0.0,
                                      "playoff": 0.0, "bye": 0.0, "title": 0.0, "title_po": 0.0, "titles_won": 0})
            f["seasons"] += 1
            f["weeks"] += r["weeks"]
            f["luck_pts"] += r["luck_w_pts"] * r["weeks"]
            for k in ("luck_w", "playoff", "bye", "title", "title_po"):
                f[k] += r.get(k) or 0.0
            f["titles_won"] += int(bool(r.get("won")))
            f["last_season"], f["team_id"] = int(s), r["team_id"]
    for s in sorted(tables):   # name and logo from the latest season the owner played (current included)
        for tid, oid in zip(tables[s]["teams"].team_id, tables[s]["teams"].owner_id):
            if str(oid) in rows:
                rows[str(oid)]["name_season"], rows[str(oid)]["team_id"] = int(s), int(tid)
    res = []
    for f in rows.values():
        f["luck_w_pts"] = round(f.pop("luck_pts") / max(f["weeks"], 1), 1)
        for k in ("luck_w", "playoff", "bye", "title", "title_po"):
            f[k] = round(f[k], 3)
        res.append(f)
    return sorted(res, key=lambda f: -f["title"])


def pool_for(pool, n):
    """Team-seasons after the same number of weeks; all of them when only a long season or two got that far
    (otherwise that season's teams are ranked only against each other)."""
    p = pool.get(n) or []
    return p if len(p) >= len(pool["all"]) / 2 else pool["all"]


def pctile(v, pool):
    if not pool:
        return None
    below = sum(1 for x in pool if x < v) + 0.5 * sum(1 for x in pool if x == v)
    return round(below / len(pool), 3)


def build(tables=None, model=None, current=None):
    if tables is None:
        tables = {s: load_season(s) for s in cached_seasons()}
    if model is None:
        from projections import HistoryModel
        model = HistoryModel(tables)
    seasons = sorted(s for s in tables if s >= FIRST_SEASON)
    current = current if current is not None else max(seasons)
    results = {}
    for s in seasons:
        t = tables[s]
        complete = s != current or bool(t["matchups"][t["matchups"].mp == t["matchups"].mp.max()].result.notna().all())
        results[s] = compute_season(s, t, model, current=not complete)
        print(f"health {s}: {len(results[s]['W'])} team-weeks" + (f", replay ok {results[s]['replay_ok']}" if complete else ""))
    # percentile pools: each finished team-season's health luck per week over its first n regular weeks
    pool = {"all": []}
    for s, res in results.items():
        if res["current"]:
            continue
        W = pd.DataFrame(res["W"])
        W = W[~W.playoff].sort_values("mp")
        for _, g in W.groupby("team_id"):
            ex = -g.excess.to_numpy()
            pool["all"].append(float(ex.mean()))
            for n in range(1, len(ex) + 1):
                pool.setdefault(n, []).append(float(ex[:n].mean()))
    out = {"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "current": current, "seasons": {}}
    for s, res in results.items():
        out["seasons"][str(s)] = summarize(s, res, tables[s]["teams"], pool)
        ol = res.get("outlook")
        if ol:
            so_far = {r["team_id"]: r["cost_w"] for r in out["seasons"][str(s)]["teams"]}
            ol = {**ol, "teams": [{k: v for k, v in r.items() if k != "_c"} |
                                  {"so_far_w": so_far.get(r["team_id"]),
                                   "p_worse": None if so_far.get(r["team_id"]) is None
                                   else round(float(np.mean(r["_c"] > so_far[r["team_id"]])), 3)}
                                  for r in ol["teams"]]}
            ol["league_ros_w"] = round(float(np.mean([r["ros_w"] for r in ol["teams"]])), 1)
            ol["league_so_far_w"] = round(float(np.mean([v for v in so_far.values() if v is not None])), 1)
            out["seasons"][str(s)]["outlook"] = ol
        if not res["current"]:
            try:
                out["seasons"][str(s)]["big_weeks"] = big_weeks(s, tables[s], res)
            except Exception as e:  # noqa: BLE001
                print(f"health {s}: big weeks skipped ({e})")
    out["franchise"] = franchises(tables, out)
    OUT.write_text(json.dumps(out, separators=(",", ":"), default=lambda x: x.item() if hasattr(x, "item") else str(x)),
                   encoding="utf-8")
    print(f"wrote {OUT.name}")
    return out


if __name__ == "__main__":
    build()
