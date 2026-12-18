"""Why each team's title odds are what they are, and what changed them (site/data/odds_why.json).

It only explains the season simulation's odds; it never changes them.

  why      every team starts even (1 / teams). Four league-wide ingredients are switched on: record, healthy
           rosters, injuries, schedule, plus this week's live game. The season is re-run for every combination
           and each ingredient gets its average effect over all orders (Shapley), so the parts add up.
  changes  the season is re-run from an older saved state (last week / a day ago) to now, one cause at a time:
           each game, and each team's moves, availability and projections. A cause's effect is the average of
           adding it to the old state and taking it away from the new one (exact when causes only interact in pairs).
           What is left (simulation rounding, time passing) is reported as "other", never hidden.
  next     this week's games: the season is played with each game won by one side, then by the other. The gap is
           far steadier than splitting the simulation by who won (random luck there is about a point of title odds).
  healthy  each team's odds with all its injured players back at their usual chance to play from next week on, and
           with one player back at a time.
  states   data/history/odds_state/: one file per finished week (w09.json) and one per 6 hours (d_*.json, kept
           3 days). Each holds rosters, every player's projection and weekly chance to play, the week's score
           forecast and the published odds, so a later run can compare with it.

All runs share the same random draws, so a difference comes from the cause, not from luck.
"""
import hashlib
import itertools
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np

import season_sim
from espn_client import ROOT
from expected import allocate

OUT = ROOT / "site" / "data" / "odds_why.json"
STATES = ROOT / "data" / "history" / "odds_state"
PARAM_FILE = ROOT / "pipeline" / "model_params.json"
MODEL_VER = "1"      # bump when projection or play-chance formulas change: those moves are then labelled "site update"
SEED = 20261215
SIMS = 10000
EV_SIMS = 400        # availability draws per player-game for expected weekly scores
SHUFFLES = 4         # random schedules averaged for "schedule off"
SLOT_H = 6
KEEP_DAYS = 3
WHY = ("record", "roster", "injuries", "schedule", "week")
KINDS = ("moves", "avail", "proj")


def model_version():
    return MODEL_VER + "-" + hashlib.sha1(PARAM_FILE.read_bytes().replace(b"\r\n", b"\n")).hexdigest()[:8]


# ---------- saved states
def make_state(ctx, players, odds, names, info, healthy_p, exp=None):
    """Everything the odds were built from, small enough to keep. players: the season sim's rosters."""
    reg_sps = {mp: [sp for sp in range(int(ctx.caps.loc[mp].sp_start), int(ctx.caps.loc[mp].sp_end) + 1)] for mp in ctx.later}
    game_no = {}
    for sp in sorted(s for s in ctx.games if s >= ctx.sp_now):
        for pro in ctx.games[sp]:
            game_no.setdefault(pro, {})[sp] = len(game_no.get(pro, {})) + 1
    P, rosters = {}, {}
    for tid, plist in players.items():
        rosters[str(tid)] = [int(pl["pid"]) for pl in plist]
        for pl in plist:
            p, mu, full = {}, {}, {}
            for mp, sps in reg_sps.items():
                mine = [sp for sp in sps if pl["pro"] in ctx.games.get(sp, ())]
                if not mine:
                    continue
                v = [ctx.avail(pl, sp, game_no[pl["pro"]][sp]) for sp in mine]
                p[str(mp)] = round(float(np.mean([x[0] for x in v])), 3)
                mu[str(mp)] = round(float(np.mean([x[1] for x in v])), 1)
                full[str(mp)] = round(float(np.mean([max(healthy_p(pl, sp), x[0]) for sp, x in zip(mine, v)])), 3)
            base = round(float(np.median(list(mu.values()))), 1) if mu else round(float(pl["mu"]), 1)
            i = info.get(pl["pid"]) or {}
            P[str(int(pl["pid"]))] = {"n": i.get("name") or str(pl["pid"]), "pro": pl["pro"], "mu": base, "p": p, "full": full,
                                      "mu_w": {k: v for k, v in mu.items() if abs(v - base) >= 0.1},  # weeks with teammate boosts
                                      "st": i.get("status"), "ret": i.get("return"), "sk": i.get("streak", 0)}
            if i.get("news"):
                P[str(int(pl["pid"]))]["nw"] = i["news"]
    cur = None
    if ctx.current:
        cur = {"mp": int(ctx.current["mp"]), "d": {str(t): [round(float(np.mean(v)), 1), round(float(np.std(v)), 1)]
                                                   for t, v in ctx.current["draws"].items()}}
    return {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), "mp": int(odds["mp"]), "ver": model_version(),
            "odds": {str(t["team_id"]): round(t["title"], 4) for t in odds["teams"]},
            "names": {str(t): names.get(t) for t in players}, "rosters": rosters, "players": P, "cur": cur, "has_nw": 1,
            "exp": {str(t): {str(mp): round(v, 1) for (u, mp), v in (exp or {}).items() if u == t} for t in players}}


def save_state(st):
    STATES.mkdir(parents=True, exist_ok=True)
    text = json.dumps(st, separators=(",", ":"))
    now = datetime.fromisoformat(st["ts"])
    (STATES / f"w{st['mp']:02d}.json").write_text(text, encoding="utf-8")
    (STATES / f"d_{now:%Y-%m-%d}_{now.hour // SLOT_H}.json").write_text(text, encoding="utf-8")
    for f in STATES.glob("d_*.json"):
        if (now - datetime.strptime(f.stem[2:12], "%Y-%m-%d").replace(tzinfo=timezone.utc)).days > KEEP_DAYS:
            f.unlink()


def load_week(mp):
    f = STATES / f"w{mp:02d}.json"
    return json.loads(f.read_text(encoding="utf-8")) if f.exists() else None


def load_day(now):
    """The saved state closest to 24 hours ago (18 to 32 hours), or None."""
    best = None
    for f in STATES.glob("d_*.json"):
        st = json.loads(f.read_text(encoding="utf-8"))
        h = (now - datetime.fromisoformat(st["ts"])).total_seconds() / 3600
        if 18 <= h <= 32 and (best is None or abs(h - 24) < best[0]):
            best = (abs(h - 24), st)
    return best[1] if best else None


# ---------- season engine on shared random draws
class Engine:
    """Plays the season from a description of it. Every (team, week) has its own fixed random draws."""

    def __init__(self, ctx, first_mp, seed=SEED, sims=SIMS):
        self.teams = [int(t) for t in ctx.teams]
        self.idx = {t: i for i, t in enumerate(self.teams)}
        self.n, self.sims = len(self.teams), sims
        self.rounds, self.n_playoff = list(ctx.rounds), ctx.n_playoff
        self.cv, self.drift = ctx.params["week_cv"], ctx.params["odds_drift"]
        self.lam = ctx.params.get("odds_shrink", 1.0)
        last = max([mp for mp, _, _ in ctx.future] + self.rounds)
        self.weeks = list(range(first_mp, last + 1))
        self.wi = {mp: k for k, mp in enumerate(self.weeks)}
        rng = np.random.default_rng(seed)
        self.z = rng.standard_normal((sims, self.n, len(self.weeks)))
        self.steps = rng.standard_normal((sims, self.n, len(self.weeks)))

    def title(self, E, fixed, games, clock, force=None):
        """E[team, week] expected scores. fixed: finished games (a, b, pts_a, pts_b). games: (mp, a, b, forecast)
        still random; forecast = {team: (mean, sd)} for a week already under way, else None.
        force: {(a, b): True if a wins} decides a game; the better of its two drawn scores goes to the winner.
        clock: last week that is already known, so strength drifts only after it. Returns title share per team."""
        n, sims, idx = self.n, self.sims, self.idx
        E = E.mean(axis=0) + self.lam * (E - E.mean(axis=0))
        known = np.array([mp <= clock for mp in self.weeks])
        walk = np.maximum(1 + self.drift * np.cumsum(np.where(known, 0.0, self.steps), axis=2), 0.5)
        S = E[None] * walk * (1 + self.cv * self.z)
        wins, pf, h2h = np.zeros((sims, n)), np.zeros((sims, n)), np.zeros((sims, n, n))
        for a, b, pa, pb in fixed:
            i, j = idx[a], idx[b]
            pf[:, i] += pa
            pf[:, j] += pb
            if pa != pb:
                w, l = (i, j) if pa > pb else (j, i)
                wins[:, w] += 1
                h2h[:, w, l] += 1
        for mp, a, b, fc in games:
            i, j, k = idx[a], idx[b], self.wi[mp]
            sa, sb = ((fc[t][0] + fc[t][1] * self.z[:, idx[t], k] for t in (a, b)) if fc else (S[:, i, k], S[:, j, k]))
            if force and (a, b) in force and mp == force["mp"]:
                hi, lo = np.maximum(sa, sb) + 1e-6, np.minimum(sa, sb)
                sa, sb = (hi, lo) if force[(a, b)] else (lo, hi)
            aw = sa > sb
            wins[:, i] += aw
            wins[:, j] += ~aw
            h2h[:, i, j] += aw
            h2h[:, j, i] += ~aw
            pf[:, i] += sa
            pf[:, j] += sb
        seeds = season_sim.rank_standings(wins, h2h, pf)
        r = np.arange(sims)

        def play(hi, lo, mp):
            k = self.wi[mp]
            return np.where(S[r, hi, k] >= S[r, lo, k], hi, lo)
        s = lambda q: seeds[:, q - 1]  # noqa: E731
        R = self.rounds
        if self.n_playoff >= 6 and len(R) >= 3:
            w36, w45 = play(s(3), s(6), R[0]), play(s(4), s(5), R[0])
            champ = play(play(s(1), w45, R[1]), play(s(2), w36, R[1]), R[2])
        else:
            champ = play(play(s(1), s(4), R[0]), play(s(2), s(3), R[0]), R[-1])
        return np.bincount(champ, minlength=n) / sims


# ---------- expected weekly scores from a roster, with fixed draws per player and day
class Scorer:
    def __init__(self, caps, games):
        self.caps, self.games = caps, games
        self._u, self._memo = {}, {}

    def u(self, pid, sp):
        if (pid, sp) not in self._u:
            self._u[(pid, sp)] = np.random.default_rng([SEED, int(pid), int(sp)]).random(EV_SIMS)
        return self._u[(pid, sp)]

    def score(self, rows, mp):
        """rows: [(pid, pro, chance to play, points a game)] -> expected points that week under its cap."""
        c = self.caps.loc[mp]
        key = (mp, tuple(rows))
        if key not in self._memo:
            mu, sp_, av = [], [], []
            for sp in range(int(c.sp_start), int(c.sp_end) + 1):
                day = self.games.get(sp, ())
                for pid, pro, p, m in rows:
                    if pro in day:
                        mu.append(max(m, 1.0))
                        sp_.append(sp)
                        av.append(self.u(pid, sp) < p)
            if not mu:
                return 0.0
            mu = np.array(mu)
            start = allocate(np.stack(av, axis=1), mu, np.array(sp_), int(c.cap)).mean(axis=0)
            self._memo[key] = float((mu * start).sum())
        return self._memo[key]


def near(d, mp, default):
    """Value for week mp, else the closest saved week."""
    if not d:
        return default
    k = str(mp)
    return d[k] if k in d else d[min(d, key=lambda x: abs(int(x) - mp))]


def player_week(p, mp, field="p"):
    return near(p[field], mp, 0.0)


def player_mu(p, mp):
    return (p.get("mu_w") or {}).get(str(mp), p["mu"])


# ---------- why the odds are what they are
def why_parts(ctx, st, exp, eng, scorer):
    teams, cur_mp = eng.teams, st["mp"]
    live = st["cur"]
    weeks = [mp for mp in eng.weeks if mp in ctx.caps.index]
    E_now, E_full = np.zeros((eng.n, len(eng.weeks))), np.zeros((eng.n, len(eng.weeks)))
    for i, t in enumerate(teams):
        ros = [(pid, st["players"][str(pid)]) for pid in st["rosters"][str(t)]]
        for mp in weeks:
            if (t, mp) not in exp:
                continue
            k = eng.wi[mp]
            now = scorer.score([(pid, p["pro"], player_week(p, mp), player_mu(p, mp)) for pid, p in ros], mp)
            full = scorer.score([(pid, p["pro"], player_week(p, mp, "full"), player_mu(p, mp)) for pid, p in ros], mp)
            E_now[i, k] = exp[(t, mp)]
            E_full[i, k] = exp[(t, mp)] + max(full - now, 0.0)
    later = [eng.wi[mp] for mp in weeks if (teams[0], mp) in exp]
    for E in (E_now, E_full):  # a week without its own estimate (this week) uses the team's usual level
        for k in range(len(eng.weeks)):
            if k not in later:
                E[:, k] = E[:, later].mean(axis=1)
    rng = np.random.default_rng([SEED, 4])
    perms = [rng.permutation(eng.n) for _ in range(SHUFFLES)]

    def flat(E):  # same weekly level all season, keeping how big each week is for the league
        lg = E.mean(axis=0)
        rel = (E[:, later] / lg[later]).mean(axis=1)
        return rel[:, None] * lg[None]

    def run(record, roster, injuries, schedule, week):
        lg = E_full.mean(axis=0)
        gap_r, gap_i = E_full - lg, E_now - E_full
        E = lg[None] + (gap_r if roster else 0.0) + (gap_i if injuries else 0.0)
        E = np.broadcast_to(E, E_full.shape).copy()
        fixed = ctx.done if record else []
        res = []
        for perm in ([None] if schedule else perms):
            e = E if schedule else flat(E)
            games = []
            for mp, a, b in ctx.future:
                fc = None
                if live and mp == cur_mp and week:
                    fc = {t: live["d"][str(t)] for t in (a, b)}
                elif perm is not None:
                    a, b = teams[perm[eng.idx[a]]], teams[perm[eng.idx[b]]]
                games.append((mp, a, b, fc))
            res.append(eng.title(e, fixed, games, cur_mp if live else cur_mp - 1))
        return np.mean(res, axis=0)

    keys = [k for k in WHY if k != "week" or live]
    V = {}
    for c in itertools.product((0, 1), repeat=len(keys)):
        on = dict(zip(keys, c))
        V[c] = run(**{k: bool(on.get(k, 0)) for k in WHY})
    m = len(keys)
    fact = [1]
    for k in range(1, m + 1):
        fact.append(fact[-1] * k)
    parts = {k: np.zeros(eng.n) for k in keys}
    for q, k in enumerate(keys):
        for c in V:
            if c[q]:
                continue
            s = sum(c)
            on = tuple(1 if z == q else v for z, v in enumerate(c))
            parts[k] += fact[s] * fact[m - s - 1] / fact[m] * (V[on] - V[c])
    return parts, E_now, E_full


# ---------- this week's stakes and "if healthy"
MIN_OPEN = 0.02     # a game this one-sided is treated as decided
MIN_HURT = 4.0      # points a week a player's absence must cost to be listed


def stakes(ctx, st, eng, E_now):
    """Per open game of the stakes week: what it does to every team's title odds if a wins instead of b."""
    mp = ctx.current["mp"] if ctx.current else ctx.stakes_mp
    live = st["cur"]
    games = [(m, a, b, {t: live["d"][str(t)] for t in (a, b)} if live and m == live["mp"] else None) for m, a, b in ctx.future]
    clock = st["mp"] if live else st["mp"] - 1
    out = []
    for m, a, b, fc in games:
        if m != mp:
            continue
        w, l = (eng.title(E_now, ctx.done, games, clock, {"mp": mp, (a, b): x}) for x in (True, False))
        out.append({"mp": mp, "a": a, "b": b, "d": [round(float(x), 4) for x in w - l]})
    return out


def if_healthy(ctx, st, exp, eng, scorer, E_now, E_full):
    """Per team: change in its title odds with everyone back, and with each of its costliest absentees back."""
    live = st["cur"]
    games = [(m, a, b, {t: live["d"][str(t)] for t in (a, b)} if live and m == live["mp"] else None) for m, a, b in ctx.future]
    clock = st["mp"] if live else st["mp"] - 1
    base = eng.title(E_now, ctx.done, games, clock)
    weeks = [mp for mp in eng.weeks if (eng.teams[0], mp) in exp]
    out = {}
    for i, t in enumerate(eng.teams):
        ros = [(pid, st["players"][str(pid)]) for pid in st["rosters"][str(t)]]

        def score(back, mp):
            return scorer.score([(pid, p["pro"], player_week(p, mp, "full" if pid == back else "p"), player_mu(p, mp)) for pid, p in ros], mp)
        hurt = []
        for pid, p in ros:
            short = sum(player_week(p, mp, "full") - player_week(p, mp) for mp in weeks)
            if short / max(len(weeks), 1) < 0.05:
                continue
            gain = np.array([max(score(pid, mp) - score(None, mp), 0.0) for mp in weeks])
            if gain.mean() >= MIN_HURT:
                hurt.append((float(gain.mean()), pid, p, gain))
        hurt.sort(key=lambda x: -x[0])

        def with_gain(row):
            E = E_now.copy()
            E[i] = row
            return float(eng.title(E, ctx.done, games, clock)[i] - base[i])
        who = []
        for g, pid, p, gain in hurt[:3]:
            row = E_now[i].copy()
            for mp, v in zip(weeks, gain):
                row[eng.wi[mp]] += v
            who.append({"id": pid, "name": p["n"], "ppw": round(g, 1), "d": round(with_gain(row), 4), "st": p.get("st"), "ret": p.get("ret"), "sk": p.get("sk", 0)})
        all_ = E_now[i].copy()
        for mp in weeks:
            all_[eng.wi[mp]] = E_full[i, eng.wi[mp]]
        out[str(t)] = {"d": round(with_gain(all_), 4), "ppw": round(float(np.mean([E_full[i, eng.wi[mp]] - E_now[i, eng.wi[mp]] for mp in weeks])), 1),
                       "who": sorted(who, key=lambda x: -x["d"])}
    return out


# ---------- what changed since an older state
def combo_players(old, new, t, moves, avail, proj):
    """One team's players with each kind of news switched to old (False) or new (True). A player who was on no
    roster in one of the states only has the other state's numbers."""
    O, N = old["players"], new["players"]
    ros = (new if moves else old)["rosters"].get(str(t), [])
    out = []
    for pid in ros:
        o, n = O.get(str(pid)), N.get(str(pid))
        a, m = (n if avail else o) or n or o, (n if proj else o) or n or o
        out.append((pid, (n or o)["pro"], a, m))
    return out


def changes(ctx, old, new, exp, scorer, seed=SEED, sims=SIMS):
    """Effect of every cause on every team's title odds between two states, as rows
    {kind, team / game, d: [per team]}; plus what the engine says for both ends."""
    eng = Engine(ctx, old["mp"], seed, sims)
    teams, mp0, mp1 = eng.teams, old["mp"], new["mp"]
    W = len(eng.weeks)
    weeks = [mp for mp in eng.weeks if mp in ctx.caps.index]

    memo = {}

    def strength(t, c):
        """Expected score per week; weeks the published sim covers are anchored to its numbers."""
        if (t, c) not in memo:
            rows = combo_players(old, new, t, *c)
            v = np.zeros(W)
            for mp in weeks:
                v[eng.wi[mp]] = scorer.score([(pid, pro, player_week(a, mp), player_mu(m, mp)) for pid, pro, a, m in rows], mp)
            memo[(t, c)] = v
        return memo[(t, c)]
    ON, OFF = (True,) * 3, (False,) * 3
    anchor = {}
    for t in teams:
        base = strength(t, ON)
        anchor[t] = np.array([exp.get((t, mp), base[k]) - base[k] for k, mp in enumerate(eng.weeks)])

    # games decided or under way since the old state
    done = {}
    for (a, b, pa, pb), mp in zip(ctx.done, ctx.done_mp):
        done[(mp, a, b)] = (pa, pb)
    before = [(a, b, pa, pb) for (mp, a, b), (pa, pb) in done.items() if mp < mp0]
    future = list(ctx.future)
    window = [k for k in done if k[0] >= mp0] + [g for g in future if g[0] == mp1 and new["cur"]]
    rest = [g for g in future if g not in window]
    old_fc = lambda mp, a, b: ({t: old["cur"]["d"][str(t)] for t in (a, b)}  # noqa: E731
                               if old["cur"] and old["cur"]["mp"] == mp else None)

    switches = [("game", g) for g in window]
    for t in teams:
        for q, kind in enumerate(KINDS):
            one = tuple(z == q for z in range(3))
            off = tuple(z != q for z in range(3))
            if np.abs(strength(t, one) - strength(t, OFF)).max() > 0.05 or np.abs(strength(t, ON) - strength(t, off)).max() > 0.05:
                switches.append((kind, t))
    switches.append(("clock", None))

    def run(on):
        E = np.stack([strength(t, tuple((kind, t) in on for kind in KINDS)) + anchor[t] for t in teams])
        fixed, games = list(before), [(mp, a, b, None) for mp, a, b in rest]
        for g in window:
            mp, a, b = g
            if ("game", g) not in on:
                games.append((mp, a, b, old_fc(mp, a, b)))
            elif g in done:
                fixed.append((a, b, *done[g]))
            else:
                games.append((mp, a, b, {t: new["cur"]["d"][str(t)] for t in (a, b)}))
        clock = (mp1 if new["cur"] else mp1 - 1) if ("clock", None) in on else (mp0 if old["cur"] else mp0 - 1)
        return eng.title(E, fixed, games, clock)

    # a team always "has" its unchanged kinds in the new state, so strength() is called on real combinations only
    quiet = {(kind, t) for t in teams for kind in KINDS} - set(switches)
    all_on = frozenset(switches) | quiet
    none = frozenset(quiet)
    v0, v1 = run(none), run(all_on)
    rows = []
    for s in switches:
        d = 0.5 * (run(none | {s}) - v0) + 0.5 * (v1 - run(all_on - {s}))
        rows.append({"kind": s[0], "key": s[1], "d": d})
    return {"teams": teams, "rows": rows, "v0": v0, "v1": v1, "done": done, "strength": strength}


def movers(old, new, t, kind, caps_weeks, n=3):
    """The players behind a team's change, biggest first: [{id, name, v (points a week), ...}], and how many there
    were in all as [up, down] ([added, gone] for moves)."""
    O, N = old["players"], new["players"]
    r0, r1 = old["rosters"].get(str(t), []), new["rosters"].get(str(t), [])
    out = []
    if kind == "moves":
        for pid in r1:
            if pid not in r0:
                out.append({"id": pid, "name": N[str(pid)]["n"], "v": N[str(pid)]["mu"], "how": "added", "trade": str(pid) in O})
        for pid in r0:
            if pid not in r1:
                out.append({"id": pid, "name": O[str(pid)]["n"], "v": -O[str(pid)]["mu"], "how": "gone", "trade": str(pid) in N})
        out.sort(key=lambda x: -abs(x["v"]))
        add, gone = [x for x in out if x["how"] == "added"], [x for x in out if x["how"] == "gone"]
        return add[:n] + gone[:n], [len(add), len(gone)]
    for pid in r1:
        o, p = O.get(str(pid)), N[str(pid)]
        if not o or not p["p"]:
            continue
        wk = [w for w in caps_weeks if str(w) in p["p"]]
        if not wk:
            continue
        po, pn = np.mean([player_week(o, w) for w in wk]), np.mean([player_week(p, w) for w in wk])
        if kind == "avail":
            v, x = 3.4 * (pn - po) * p["mu"], {"p0": round(float(po), 2), "p1": round(float(pn), 2),
                                               "st0": o.get("st"), "st1": p.get("st"), "ret": p.get("ret"), "sk": p.get("sk", 0)}
            nw = news_change(o.get("nw"), p.get("nw"), old["ts"]) if old.get("has_nw") else None
            if nw:
                x["nw"] = nw
        else:
            v, x = 3.4 * pn * (p["mu"] - o["mu"]), {"mu0": o["mu"], "mu1": p["mu"]}
        if abs(v) >= 2:
            out.append({"id": pid, "name": p["n"], "v": round(float(v), 1), **x})
    return sorted(out, key=lambda x: -abs(x["v"]))[:n], [sum(x["v"] > 0 for x in out), sum(x["v"] < 0 for x in out)]


def news_change(a, b, since):
    """What's new in a player's injury news between two states: the new timeline, else the new game-day word.
    since: the old state's date; only news reported from the day before it counts (not old news seen for the first time)."""
    if not b:
        return None
    since = (datetime.fromisoformat(since) - timedelta(days=1)).date().isoformat()
    tl = {k: b[k] for k in ("k", "lo", "hi", "d", "src") if k in b}
    if tl.get("k") and tl.get("d", "") >= since and (not a or any(a.get(k) != b.get(k) for k in ("k", "lo", "hi", "d"))):
        return tl
    if b.get("w") and b["g"] >= since and (not a or (a.get("w"), a.get("g")) != (b["w"], b["g"])):
        return {"w": b["w"], "g": b["g"]}
    return None


def story(ctx, old, new, exp, scorer):
    """changes() as plain data for the page: per team, its causes in odds points (0-1), biggest first."""
    c = changes(ctx, old, new, exp, scorer)
    teams, rows = c["teams"], c["rows"]
    upd = old["ver"] != new["ver"]
    wk = [mp for mp in ctx.later]
    pub0, pub1 = old["odds"], new["odds"]
    causes, eff = [], []
    for r in rows:
        if r["kind"] == "clock":
            continue
        if r["kind"] == "game":
            mp, a, b = r["key"]
            row = {"k": "game", "mp": mp, "a": a, "b": b}
            if r["key"] in c["done"]:
                row["pts"] = [round(x, 1) for x in c["done"][r["key"]]]
            else:
                row["live"] = [new["cur"]["d"][str(t)][0] for t in (a, b)]
        else:
            t = r["key"]
            on = tuple(k == r["kind"] for k in KINDS)
            wi = [k for k, mp in enumerate(range(old["mp"], old["mp"] + len(c["strength"](t, on)))) if mp in wk]
            row = {"k": r["kind"], "u": int(upd and r["kind"] != "moves"), "t": t,
                   "ppw": round(float((c["strength"](t, on) - c["strength"](t, (False,) * 3))[wi].mean()), 1) if wi else 0.0,
                   **dict(zip(("who", "n"), movers(old, new, t, r["kind"], wk)))}
        causes.append(row)
        eff.append(r["d"])
    eff = np.array(eff) if eff else np.zeros((0, len(teams)))
    out = {}
    for i, t in enumerate(teams):
        total = pub1[str(t)] - pub0[str(t)]
        out[str(t)] = {"from": pub0[str(t)], "to": pub1[str(t)], "d": [round(float(x), 4) for x in eff[:, i]],
                       "other": round(float(total - eff[:, i].sum()), 4)}
    return {"mp": old["mp"], "ts": old["ts"], "est": bool(old.get("est")), "update": upd, "causes": causes, "teams": out}


def fill_estimates(old, new):
    """A state rebuilt from git only knows each player's average chance to play: give it this state's week-by-week
    shape, scaled to that average, so an unchanged player shows no change."""
    if not old.get("est"):
        return old
    for pid, o in old["players"].items():
        n, avg = new["players"].get(pid), o.get("p_avg", 0.0)
        reg = [v for k, v in (n or {}).get("p", {}).items() if int(k) <= old.get("last_reg", 99)]
        m = float(np.mean(reg)) if reg else 0.0
        if m > 0.05:
            o["p"] = {k: round(min(0.98, v * avg / m), 3) for k, v in n["p"].items()}
        else:
            o["p"] = {str(new["mp"] + 1): avg}
    return old


# ---------- finished weeks
WEEKS_OUT = ROOT / "site" / "data" / "odds_why_weeks.json"
WEEKS_VER = 1


def past_ctx(ctx, mp):
    """The season as it stood on the last day of week mp."""
    allg = [(m, a, b) for (a, b, _, _), m in zip(ctx.done, ctx.done_mp)] + list(ctx.future)
    before = [(g, m) for g, m in zip(ctx.done, ctx.done_mp) if m < mp]
    weeks = sorted({m for m, _, _ in allg if m > mp}) + [r for r in ctx.rounds]
    return SimpleNamespace(teams=ctx.teams, done=[g for g, _ in before], done_mp=[m for _, m in before],
                           future=[g for g in allg if g[0] >= mp], later=weeks, rounds=ctx.rounds, caps=ctx.caps, games=ctx.games,
                           n_playoff=ctx.n_playoff, params=ctx.params)


def flat_chance(st, weeks):
    """A state rebuilt from git: the same average chance to play every week (only the average was saved)."""
    for p in st["players"].values():
        if "p_avg" in p and not p["p"]:
            p["p"] = {str(w): p["p_avg"] for w in weeks}
    return st


def week_story(ctx, old, new, scorer):
    """What moved the odds during one finished week: from the end of the week before to its last refresh."""
    c = past_ctx(ctx, new["mp"])
    if new.get("est"):
        flat_chance(new, c.later)
    if old.get("est"):
        old["last_reg"] = max([m for m, _, _ in ctx.future] + list(ctx.done_mp))
        old = flat_chance(old, c.later) if new.get("est") else fill_estimates(old, new)
    exp = {}
    for t in c.teams:
        if new.get("exp"):
            exp.update({(t, int(m)): v for m, v in new["exp"][str(t)].items()})
            continue
        rows = [(pid, p["pro"], player_week(p, 0), p["mu"]) for pid, p in ((q, new["players"][str(q)]) for q in new["rosters"][str(t)])]
        mine = {m: scorer.score(rows, m) for m in c.later}
        reg = [v for m, v in mine.items() if m not in c.rounds]
        shift = new["weekly"][str(t)] - float(np.mean(reg)) if reg else 0.0  # level the site showed that day
        exp.update({(t, m): v + shift for m, v in mine.items()})
    s = story(c, old, new, exp, scorer)
    final = {(m, a, b): (pa, pb) for (a, b, pa, pb), m in zip(ctx.done, ctx.done_mp)}
    for x in s["causes"]:  # on its last day the week's games are over: show the result, not the forecast
        if x["k"] == "game" and (x["mp"], x["a"], x["b"]) in final:
            x["pts"] = [round(v, 1) for v in final[(x["mp"], x["a"], x["b"])]]
            x.pop("live", None)
    return s | {"est": bool(old.get("est") or new.get("est"))}


def build_weeks(ctx, mp, scorer, season):
    """Adds every finished week that has saved states at both ends and isn't in the file yet."""
    d = json.loads(WEEKS_OUT.read_text(encoding="utf-8")) if WEEKS_OUT.exists() else {}
    if d.get("ver") != WEEKS_VER or d.get("season") != season:
        d = {"ver": WEEKS_VER, "season": season, "weeks": {}}
    for w in range(2, mp):
        if str(w) in d["weeks"]:
            continue
        old, new = load_week(w - 1), load_week(w)
        if old and new:
            d["weeks"][str(w)] = week_story(ctx, old, new, scorer)
            o = max(abs(v["other"]) for v in d["weeks"][str(w)]["teams"].values())
            print(f"odds why: week {w} explained, everything else up to {100 * o:.1f}")
    WEEKS_OUT.write_text(json.dumps(d, separators=(",", ":"), default=float), encoding="utf-8")
    return sorted(int(w) for w in d["weeks"])


def build(ctx, players, exp, odds, names, info, healthy_p, mp):
    """Saves this refresh's state and writes the explanation file. ctx needs done_mp (the week of each done game)."""
    if not ctx.future:  # playoffs: the bracket is being played, so "what moved the odds" is the games themselves
        build_weeks(ctx, mp, Scorer(ctx.caps, ctx.games), odds["season"])
        print("odds why: regular season over, nothing to explain")
        return None
    st = make_state(ctx, players, odds, names, info, healthy_p, exp)
    now = datetime.fromisoformat(st["ts"])
    scorer = Scorer(ctx.caps, ctx.games)
    eng = Engine(ctx, mp)
    parts, E_now, E_full = why_parts(ctx, st, exp, eng, scorer)
    even = 1 / eng.n
    why = {}
    for i, t in enumerate(eng.teams):
        v = {k: float(p[i]) for k, p in parts.items()}
        gap = st["odds"][str(t)] - even - sum(v.values())  # simulation rounding, shared by size so the parts add up
        tot = sum(abs(x) for x in v.values()) or 1.0
        why[str(t)] = {k: round(x + gap * abs(x) / tot, 4) for k, x in v.items()} | {"gap": round(gap, 4)}
    bye = not ctx.current
    out = {"season": odds["season"], "mp": mp, "updated_at": st["ts"], "even": round(even, 4), "why": why, "since": {}, "teams": eng.teams,
           "stakes": stakes(ctx, st, eng, E_now), "healthy": if_healthy(ctx, st, exp, eng, scorer, E_now, E_full)}
    for key, old in (("week", load_week(mp - (2 if bye else 1))), ("day", load_day(now))):
        if old and set(old["odds"]) == set(st["odds"]):
            old["last_reg"] = max(m for m, _, _ in ctx.future)
            old = fill_estimates(old, st)
            out["since"][key] = story(ctx, old, st, exp, scorer)
    save_state(st)
    out["weeks"] = build_weeks(ctx, mp, scorer, odds["season"])
    OUT.write_text(json.dumps(out, separators=(",", ":"), default=float), encoding="utf-8")
    w = out["since"].get("week")
    print("odds why: " + ", ".join(f"{names.get(t)} {' '.join(f'{k} {100 * v:+.1f}' for k, v in why[str(t)].items())}" for t in eng.teams)
          + (f" | since week {w['mp']}: {len(w['causes'])} causes, other up to {100 * max(abs(v['other']) for v in w['teams'].values()):.1f}" if w else ""))
    return out
