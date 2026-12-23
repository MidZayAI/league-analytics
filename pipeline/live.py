"""Live forecast for the current matchup week -> site/data/live.json (+ win-probability snapshots).

Usage: python pipeline/live.py     (build.py calls this when the current season is in progress)
"""
import json
import os
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import expected  # noqa: E402
import gameproj  # noqa: E402
import lineups  # noqa: E402
import longterm  # noqa: E402
import rosters  # noqa: E402
import trades  # noqa: E402
import today  # noqa: E402
import injuries  # noqa: E402
import injury_news  # noqa: E402
import nba_logs  # noqa: E402
import pool as player_pool  # noqa: E402
import season_sim  # noqa: E402
import waivers  # noqa: E402
import projections as pj  # noqa: E402
from espn_client import ESPNClient, ROOT  # noqa: E402
from normalize import RAW, cached_seasons, load_season  # noqa: E402
from simulate import SIMS, simulate_team, win_prob  # noqa: E402

CURRENT = int(os.environ.get("SEASON", 2027))
SNAP_DIR = ROOT / "data" / "history"
OUT = ROOT / "site" / "data" / "live.json"
SNAP_MIN_GAP = 9 * 60  # seconds between stored win-probability snapshots (refresh runs every 10 min)


def split(stats, season, source, split_type, sp=0):
    for s in stats or []:
        if (s.get("seasonId"), s.get("statSourceId"), s.get("statSplitTypeId"), s.get("scoringPeriodId")) == (season, source, split_type, sp):
            return s.get("appliedTotal") or 0.0, (s.get("stats") or {}).get("42") or 0.0
    return 0.0, 0.0


def per_game(total_gp):
    total, gp = total_gp
    return (total / gp if gp else np.nan), gp


def game_starts(proschedule):
    """(pro team id, sp) -> game start (epoch seconds)."""
    out = {}
    for t in proschedule["settings"]["proTeams"]:
        for sp, games in (t.get("proGamesByScoringPeriod") or {}).items():
            for g in games:
                out[(t["id"], int(sp))] = g["date"] / 1000
    return out


def nba_game_status(day):
    """pro team id -> {state: pre|in|post, frac: share of the game played, label} from ESPN's public
    scoreboard (no login needed). Empty if the scoreboard can't be reached."""
    import requests
    try:
        url = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
        events = requests.get(url, params={"dates": day.strftime("%Y%m%d")}, timeout=20).json().get("events", [])
    except Exception:
        return {}
    out = {}
    for e in events:
        c = e["competitions"][0]
        st = c["status"]
        state, period = st["type"]["state"], st.get("period") or 0
        frac = 0.0
        if state == "in":
            try:
                mins, secs = (st.get("displayClock") or "0:00").split(":") if ":" in str(st.get("displayClock")) else (0, st.get("displayClock") or 0)
                left = float(mins) + float(secs) / 60
            except ValueError:
                left = 0.0
            # regulation = 4 x 12 min; overtime counts as nearly done
            frac = 0.97 if period > 4 else min(0.98, ((period - 1) * 12 + (12 - left)) / 48)
        elif state == "post":
            frac = 1.0
        for comp in c["competitors"]:
            out[int(comp["team"]["id"])] = {"state": state, "frac": frac, "label": st["type"].get("shortDetail", "")}
    return out


class InjuryAvailability:
    """Chance to play + teammate usage bump for any player's future game (live).
    Uses the league's injury tags, ESPN's NBA injury feed (status + expected return date), each
    player's current miss streak and the historical return curve (injuries.py)."""

    def __init__(self, roster, dates, sp_now, starts, pro_games, now, pool=None):
        nba_logs.fetch_season(CURRENT - 1)
        nba_logs.fetch_season(CURRENT)
        self.dates, self.curve = dates, pj.PARAMS.get("return_curve")
        today = dates[sp_now].isoformat()
        cache = ROOT / "data" / "tidy" / f"injstate_v4_{CURRENT}_{today}.pkl"  # bump v when InjuryState changes
        if cache.exists():
            self.state = pd.read_pickle(cache)
        else:
            self.state = injuries.InjuryState(CURRENT, today, pool=pool)
            cache.parent.mkdir(parents=True, exist_ok=True)
            pd.to_pickle(self.state, cache)
        # the state stops at yesterday's games: whoever already played today isn't in a miss streak any more
        for aid, a in nba_logs.load(CURRENT).items():
            if any(g[1] >= today and g[3] and g[3] > 0 for g in a["games"][-3:]):
                self.state.streak[int(aid)] = 0
        try:
            self.feed = nba_logs.injury_feed()
        except Exception:
            self.feed = {}
        # reporters' timelines and game-day words (injury_news.py); without them everything works as before
        try:
            self.news = injury_news.collect(self.feed) if self.feed else injury_news.load()
        except Exception as e:
            print(f"injury news skipped: {e}")
            self.news = {"seen": {}, "items": {}}
        self.today = today
        self.last_played = {int(a): max((g[1] for g in v["games"] if g[3] and g[3] > 0 and g[1] < today), default=None)
                            for a, v in nba_logs.load(CURRENT).items()}
        self._news_cache = {}
        self.tags = {e["playerId"]: e["playerPoolEntry"]["player"].get("injuryStatus")
                     for tm in roster["teams"] for e in tm["roster"]["entries"]}
        # h = which upcoming game this is for the team (games already under way don't count)
        self.game_no, count = {}, {}
        for sp in sorted(x for x in pro_games if x >= sp_now):
            for pro in pro_games[sp]:
                if sp == sp_now and starts.get((pro, sp), 0) <= now:
                    continue
                count[pro] = count.get(pro, 0) + 1
                self.game_no[(pro, sp)] = count[pro]

    def _status(self, aid, tag=None):
        f = self.feed.get(aid)
        if f:
            return f["status"], f["return"]
        tag = tag or self.tags.get(aid)
        return (None if tag in (None, "ACTIVE", "NORMAL") else tag), None

    def news_of(self, aid):
        """What reporters have said about his current absence (injury_news.current), or None."""
        if aid not in self._news_cache:
            n = injury_news.current(self.news, aid, self.last_played.get(aid), self.today) if str(aid) in self.news["items"] else None
            self._news_cache[aid] = n if n and (n["tl"] or n["words"]) else None
        return self._news_cache[aid]

    def next_day(self, pro):
        if not hasattr(self, "_next"):
            self._next = {}
            for (q, sp), h in self.game_no.items():
                if h == 1:
                    self._next[q] = self.dates[sp].isoformat()
        return self._next.get(pro)

    def p_play(self, aid, base, tag, pro, sp):
        st, ret = self._status(aid, tag)
        return injuries.play_p(self.curve, base, st, self.state.streak.get(aid, 0), self.game_no.get((pro, sp), 1),
                               self.dates[sp].isoformat(), ret, self.news_of(aid), self.next_day(pro))

    def news_brief(self, aid):
        """The latest report on his injury, small enough for the saved odds states: {k, lo, hi, d, src} for a
        timeline, {w, g} for the next game's word (odds_why names it in 'what changed' when it's new)."""
        if aid not in self.feed and self.tags.get(aid) in (None, "ACTIVE", "NORMAL"):
            return None
        try:
            d = injury_news.display(self.news, aid, self.last_played.get(aid), self.today)
        except Exception:
            return None
        if not d:
            return None
        out = {k2: d[k1] for k1, k2 in (("kind", "k"), ("lo", "lo"), ("hi", "hi"), ("day", "d"), ("src", "src"), ("w", "w"), ("g", "g")) if d.get(k1) is not None}
        return out or None

    def long_feed(self, as_of):
        """The injury report for longterm.live, with reported timelines filled in: someone ESPN has back 'tomorrow'
        but whose reported timeline puts him out 3+ more weeks counts as out long-term."""
        soon = (date.fromisoformat(as_of) + timedelta(days=21)).isoformat()
        out = dict(self.feed)
        for aid, f in self.feed.items():
            n = self.news_of(aid)
            if f.get("status") == "Out" and n and n["tl"] and (n["tl"]["kind"] == "season" or injury_news.back_by(n["tl"], soon) < 0.5):
                out[aid] = {**f, "return": "2099-01-01"}
        return out

    def boost(self, aid, pro, sp):
        """(extra expected FP, 'Name out') for this game from key teammates likely to sit."""
        h, day = self.game_no.get((pro, sp), 1), self.dates[sp].isoformat()

        def sit(k):
            st, ret = self._status(k)
            return 1 - injuries.play_p(self.curve, 1 - self.state.sit_base(k), st, self.state.streak.get(k, 0), h, day, ret,
                                       self.news_of(k), self.next_day(pro))
        total, best = self.state.boost(aid, sit)
        why = f"{self.state.name.get(best[0], 'teammate')} out" if best else None
        return total, why


def play_chance(status, days_ahead, base):
    if status in pj.STATUS_PLAY:
        if status in ("OUT", "INJURY_RESERVE"):
            return pj.OUT_RETURN * base if days_ahead >= 3 else 0.0
        if status == "DAY_TO_DAY":
            return pj.STATUS_PLAY[status] if days_ahead <= 1 else base
        return pj.STATUS_PLAY[status]
    return base


ODDS_OUT = ROOT / "site" / "data" / "odds.json"
INJ_OUT = ROOT / "site" / "data" / "injuries.json"
MIN_FP_SHOWN = 25.0      # injured players shown: 25+ FP/game, or on a league roster
MIN_BUMP_SHOWN = 0.75    # beneficiaries shown: model boost of 0.75+ FP/game while he sits


def write_injuries(avail, roster, abbrev, sp_now):
    """Injury report for the site: every relevant injured NBA player and who benefits while he sits."""
    st = avail.state
    owner = {e["playerId"]: tm["id"] for tm in roster["teams"] for e in tm["roster"]["entries"]}
    pro_of = {e["playerId"]: e["playerPoolEntry"]["player"].get("proTeamId") for tm in roster["teams"] for e in tm["roster"]["entries"]}
    is_out = lambda a: (avail.feed.get(a) or {}).get("status") == "Out" or avail.tags.get(a) in ("OUT", "INJURY_RESERVE")
    helps = {}
    for t_aid, lst in st.bumps.items():
        for k_aid, b in lst:
            helps.setdefault(k_aid, []).append((t_aid, b))
    injured = {aid: f for aid, f in avail.feed.items()}
    for aid, tag in avail.tags.items():  # league tags not (yet) in the NBA report
        if tag in ("OUT", "INJURY_RESERVE", "DAY_TO_DAY") and aid not in injured:
            injured[aid] = {"status": "Out" if tag != "DAY_TO_DAY" else "Day-To-Day", "return": None}

    def next_game(pro):
        sps = sorted(sp for (q, sp), h in avail.game_no.items() if q == pro)
        return sps[0] if sps else None

    players = []
    for aid, f in injured.items():
        fp, pro = st.fp.get(aid, 0.0), st.team.get(aid) or pro_of.get(aid)
        if fp < MIN_FP_SHOWN and aid not in owner:
            continue
        sp = next_game(pro) if pro else None
        p_next = avail.p_play(aid, 1 - st.sit_base(aid), None, pro, sp) if sp else None
        sit_more = max(0.0, (1 - p_next) - st.sit_base(aid)) if p_next is not None else 1.0
        bens = []
        for t_aid, b in sorted(helps.get(aid, []), key=lambda x: -x[1]):
            if b < MIN_BUMP_SHOWN or is_out(t_aid):  # an injured teammate can't absorb minutes
                continue
            ev = st.evidence.get((aid, t_aid), {})
            row = {"id": t_aid, "name": st.name.get(t_aid), "pos": st.pos.get(t_aid), "owner": owner.get(t_aid),
                   "bump": round(b, 1), "fp": round(st.fp.get(t_aid, 0.0), 1), "n": ev.get("n"),
                   "min_in": ev.get("min_in"), "min_out": ev.get("min_out"), "season": ev.get("season"),
                   "role": bool(ev.get("role")), "next": round(b * sit_more, 1)}
            bens.append(row)
        players.append({"id": aid, "name": st.name.get(aid), "team": abbrev.get(pro, ""), "pos": st.pos.get(aid),
                        "status": f["status"], "return": f.get("return"), "streak": st.streak.get(aid, 0),
                        "fp": round(fp, 1), "owner": owner.get(aid), "p_next": p_next, "helps": bens[:5]})
    players.sort(key=lambda r: (r["owner"] is None, -r["fp"]))
    # reporters' timelines and game-day words for everyone injured (Health page, player pages, matchups, waivers)
    news = {}
    for aid in injured:
        try:
            d = injury_news.display(avail.news, aid, avail.last_played.get(aid), avail.today)
        except Exception:
            d = None
        if d:
            pro = st.team.get(aid) or pro_of.get(aid)
            sp = next_game(pro) if pro else None
            if sp is not None:
                d["p"] = round(avail.p_play(aid, 1 - st.sit_base(aid), None, pro, sp), 3)
                d["next"] = avail.dates[sp].isoformat()
            news[aid] = d
    INJ_OUT.write_text(json.dumps({
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "players": players, "news": news,
    }, default=float, separators=(",", ":")), encoding="utf-8")
    print(f"injuries: {len(players)} injured players shown, "
          f"{sum(1 for p in players for h in p['helps'] if h['role'])} role-based beneficiaries")


# Fixed random draws: the same inputs give the same odds on every refresh, so a move means something changed.
# Each team has its own stream, so one team's news doesn't reshuffle another's.
SEED = 20261213
EXP_SEEDS = 4  # expected weekly scores: averaged over this many runs, so the fixed draws carry little error of their own


def fixed_rng(*key):
    return np.random.default_rng([SEED, *(int(k) for k in key)])


def _done_games(t, mp):
    """Finished regular-season games before week mp, one row per game."""
    reg = season_sim.league_format(CURRENT, t)[0]
    m = t["matchups"]
    g = m[m.mp.isin(reg) & m.opp_id.notna() & (m.team_id < m.opp_id)]
    return [r for r in g.itertuples() if r.mp < mp and r.result]


REST_SIMS = 400


def rest_of_week_health(team, rem_cap, played_for, tid, mp, repl):
    """League > Health, this week: expected points lost to missed games in the rest of the week, under the
    cap games left (games the roster can't fill go to a replacement-level free agent, repl). cost = fully healthy - expected (each game's chance to play from the injury report and
    news); normal = fully healthy - with each player's usual play rate. Like Health, players already hurt
    when this team got them (never played a game for it) aren't counted."""
    C = team["cands"]
    if not len(C) or rem_cap <= 0:
        return {"cost": 0, "normal": 0, "excess": 0, "games": 0, "out": []}
    stash = {int(p) for p, g in C.groupby("player_id") if g.p.max() < 0.1 and (tid, int(p)) not in played_for}
    C = C[~C.player_id.isin(stash)]
    if not len(C):
        return {"cost": 0, "normal": 0, "excess": 0, "games": 0, "out": []}
    rng = fixed_rng(mp, tid, 7)
    from health import above_slot, filled_value
    ev = lambda p: filled_value(C, p, rem_cap, REST_SIMS, rng, repl)
    healthy, use = ev(np.ones(len(C)))
    exp_, _ = ev(C.p.to_numpy(float))
    normal, _ = ev(np.clip(C.base.to_numpy(float), 0, 1))
    # each player's share of the cost (bench games soak up some misses, as on the Health page)
    C = C.assign(lost=(1 - C.p) * above_slot(C, use, healthy, rem_cap, repl))
    tot, cost = float(C.lost.sum()), max(healthy - exp_, 0.0)
    names = {g["id"]: g["name"] for g in team["grid"]}
    out = []
    for pid, g in C.groupby("player_id"):
        pts = cost * float(g.lost.sum()) / tot if tot > 0 else 0.0
        if g.p.min() < 0.75 and pts >= 3:
            out.append({"id": int(pid), "name": names.get(int(pid)), "games": len(g), "p": round(float(g.p.mean()), 2),
                        "pts": round(pts)})
    out.sort(key=lambda x: -x["pts"])
    return {"cost": round(healthy - exp_), "normal": round(healthy - normal), "excess": round(normal - exp_),
            "games": len(C), "out": out[:5]}


def write_health_rest(mp, rest):
    """Adds the rest-of-week numbers to health.json's week in progress (health.py runs first)."""
    path = ROOT / "site" / "data" / "health.json"
    if not path.exists():
        return
    try:
        H = json.loads(path.read_text(encoding="utf-8"))
        S = H.get("seasons", {}).get(str(CURRENT))
        if S is None:
            return
        cw = S.get("cur_week")
        if not rest:
            if cw and cw.get("mp") == mp:
                S["cur_week"] = None
                path.write_text(json.dumps(H, separators=(",", ":")), encoding="utf-8")
            return
        if not cw or cw.get("mp") != mp:   # no games logged yet this week: rest of week only
            cw = {"mp": mp, "thru": None, "rows": []}
        cw["rest"] = {str(k): v for k, v in rest.items()}
        cw["rest_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        S["cur_week"] = cw
        path.write_text(json.dumps(H, separators=(",", ":")), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        print(f"health rest of week not written: {e}")


def write_odds(t, mp, sp_now, team_out, cur_draws, names, avail, ros=None, proj=None):
    """Season simulation from now: playoff / bye / title odds, stakes, rooting guide, clinch flags.
    Weeks after the current one value each player at his rest-of-season FP/g (longterm.py: tested
    better than the per-game blend over a season) when known; next week also keeps teammate boosts.
    Returns the season context, rosters and expected scores so trades/sensitivity can re-run it."""
    reg, rounds, n_po = season_sim.league_format(CURRENT, t)
    caps = t["caps"].set_index("mp")
    m = t["matchups"]
    g = m[m.mp.isin(reg) & m.opp_id.notna() & (m.team_id < m.opp_id)]
    done = [(int(r.team_id), int(r.opp_id), float(r.pts), float(r.opp_pts)) for r in _done_games(t, mp)]
    future = [(int(r.mp), int(r.team_id), int(r.opp_id)) for r in g.itertuples() if r.mp >= mp]
    teams = sorted(team_out)
    players = {tid: [{"pid": pid, "pro": pro, "mu": mu, "base": base, "inj": inj} for pro, mu, base, inj, pid in team_out[tid]["model_players"]]
               for tid in teams}
    later = sorted({f[0] for f in future if f[0] > mp}) + [r for r in rounds if r in caps.index]
    ros = ros or {}
    next_end = int(caps.loc[mp + 1].sp_end) if mp + 1 in caps.index else 0

    def value(pl, sp, h):
        base = proj.play_base(pl["pid"], pl["pro"], sp) if proj else pl["base"]
        p = avail.p_play(pl["pid"], base, pl["inj"], pl["pro"], sp)
        base_mu = ros.get(pl["pid"], pl["mu"])
        if sp <= next_end:  # short-term teammate boosts only matter for the next week
            return p, base_mu + avail.boost(pl["pid"], pl["pro"], sp)[0]
        return p, base_mu

    params = {**season_sim.DEFAULTS, **{k: pj.PARAMS[k] for k in ("week_cv", "odds_drift", "odds_shrink") if k in pj.PARAMS}}
    # stakes + rooting guide: this week's games, or during a bye week the next week with games
    stakes_mp = mp if cur_draws else (min(f[0] for f in future) if future else None)
    ctx = season_sim.Context(teams, done, future, later, [r for r in rounds if r in caps.index], caps, t["pro_games"],
                             sp_now, n_po, params, SIMS, value,
                             current={"mp": mp, "draws": cur_draws} if cur_draws else None, stakes_mp=stakes_mp)
    exp = {}
    for tid, plist in players.items():
        runs = [ctx.expected({tid: plist}, seed=[SEED, int(tid), i]) for i in range(EXP_SEEDS)]
        exp.update({k: float(np.mean([r[k] for r in runs])) for k in runs[0]})
    by_team = ctx.run(exp, seed=SEED)
    res = [by_team[tid] for tid in teams]

    wins_now = {tid: 0 for tid in teams}
    losses_now = {tid: 0 for tid in teams}
    for a, b, pa, pb in done:
        if pa != pb:
            wins_now[a if pa > pb else b] += 1
            losses_now[b if pa > pb else a] += 1
    left = {tid: sum(1 for _, a, b in future if tid in (a, b)) for tid in teams}
    flags = season_sim.clinch_flags(teams, wins_now, left, n_po)
    for r in res:
        r.update(flags[r["team_id"]], w=wins_now[r["team_id"]], l=losses_now[r["team_id"]], name=names.get(r["team_id"]))

    # remaining schedule strength: remaining opponents' expected weekly points vs the league average
    opps = {tid: set() for tid in teams}
    for m_, a_, b_ in future:
        if a_ in opps:
            opps[a_].add((m_, b_))
        if b_ in opps:
            opps[b_].add((m_, a_))
    ev = lambda tid, m_: exp.get((tid, m_)) if (tid, m_) in exp else ctx.weekly(exp, tid)
    allv = [ev(o, m_) for tid in teams for m_, o in opps[tid]]
    lg_avg = float(np.mean(allv)) if allv else 0.0
    for r in res:
        o_ = opps.get(r["team_id"]) or set()
        r["weeks_left"] = len({m_ for m_, _ in o_})
        r["sos"] = round(float(np.mean([ev(o, m_) for m_, o in o_])) - lg_avg, 1) if o_ else None

    hist_path = SNAP_DIR / f"odds_{CURRENT}.json"
    hist = json.loads(hist_path.read_text(encoding="utf-8")) if hist_path.exists() else {}
    hist[str(mp)] = {str(r["team_id"]): {k: round(r[k], 4) for k in ("playoff", "bye", "title")} for r in res}
    hist_path.write_text(json.dumps(hist, separators=(",", ":")), encoding="utf-8")

    ODDS_OUT.write_text(json.dumps({
        "season": CURRENT, "mp": mp, "stakes_mp": stakes_mp, "sp_now": sp_now, "n_playoff": n_po, "sims": SIMS, "params": params,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "teams": res,
        "games": getattr(ctx, "games_lev", []),
    }, default=float, separators=(",", ":")), encoding="utf-8")
    print("odds: " + ", ".join(f"{r['name']} {r['playoff']:.0%}/{r['title']:.0%}" for r in sorted(res, key=lambda r: -r["title"])))
    return ctx, players, exp


def next_week_preview(t, mp, ctx, players, exp, names, nmp=None):
    """Next matchup week's games with projected scores and win chances, from the season simulation's
    expected scores (same shrink and week-to-week spread). The site shows it from the Saturday before."""
    from math import erf, sqrt
    from datetime import timedelta
    nmp = nmp or mp + 1
    caps = t["caps"].set_index("mp")
    if nmp not in caps.index:
        return None
    m = t["matchups"]
    games = m[(m.mp == nmp) & m.opp_id.notna() & (m.team_id < m.opp_id)]
    c = caps.loc[nmp]
    if games.empty:
        if not len(m[m.mp == nmp]):
            return None
        # every team is on a bye that week: say so, no games to preview
        dates = dict(zip(t["calendar"].sp, t["calendar"].date))
        start = dates[int(c.sp_start)]
        return {"mp": nmp, "bye": True, "start": start.isoformat(), "end": dates[int(c.sp_end)].isoformat(),
                "show_from": (start - timedelta(days=2)).isoformat(), "matchups": []}
    lam, cv = ctx.params.get("odds_shrink", 1.0), ctx.params["week_cv"]
    vals = [v for (tid, wk), v in exp.items() if wk == nmp]
    mean = float(np.mean(vals)) if vals else 0.0
    shrunk = lambda tid: mean + lam * (exp.get((tid, nmp), mean) - mean)
    sps = range(int(c.sp_start), int(c.sp_end) + 1)
    avail_games = {tid: sum(1 for pl in plist for sp in sps if pl["pro"] in t["pro_games"].get(sp, ())) for tid, plist in players.items()}
    out = []
    for r in games.itertuples():
        a, b = int(r.team_id), int(r.opp_id)
        ea, eb = shrunk(a), shrunk(b)
        z = (ea - eb) / max(1e-6, sqrt((cv * ea) ** 2 + (cv * eb) ** 2))
        pa = 0.5 * (1 + erf(z / sqrt(2)))
        side = lambda tid, e, p: {"team_id": tid, "name": names.get(tid), "proj": round(e, 1), "win_prob": round(p, 4),
                                   "games": avail_games.get(tid, 0)}
        out.append({"matchup_id": int(r.matchup_id), "home": side(a, ea, pa), "away": side(b, eb, 1 - pa)})
    start = pd.Timestamp(c.start).date() if "start" in c else None
    if start is None:
        dates = dict(zip(t["calendar"].sp, t["calendar"].date))
        start = dates[int(c.sp_start)]
    return {"mp": nmp, "cap": int(c.cap), "start": start.isoformat(), "end": (start + timedelta(days=len(sps) - 1)).isoformat(),
            "show_from": (start - timedelta(days=2)).isoformat(), "matchups": out}


def histogram(values, bins=40):
    counts, edges = np.histogram(values, bins=bins)
    return {"edges": [round(float(e), 1) for e in edges], "counts": counts.tolist()}


def main():
    now = time.time()
    c = ESPNClient()
    league = c.league(CURRENT, ["mMatchupScore", "mLiveScoring", "mStatus", "mTeam"])
    status = league["status"]
    t = load_season(CURRENT)
    caps = t["caps"].set_index("mp")
    mp = status.get("currentMatchupPeriod")
    sp_now = status.get("latestScoringPeriod")
    if os.environ.get("LIVE_FORCE_MP"):  # testing only: pretend a later week has started (e.g. a bye week)
        mp, sp_now = int(os.environ["LIVE_FORCE_MP"]), int(os.environ.get("LIVE_FORCE_SP") or sp_now)
    if not mp or mp not in caps.index or t["complete"]:
        OUT.write_text(json.dumps({"active": False}), encoding="utf-8")
        print("live: no matchup in progress")
        return

    cap_row = caps.loc[mp]
    week = list(range(int(cap_row.sp_start), int(cap_row.sp_end) + 1))
    dates = dict(zip(t["calendar"].sp, t["calendar"].date))
    pro_raw = json.loads((RAW / str(CURRENT) / "proschedule.json").read_text(encoding="utf-8"))
    starts = game_starts(pro_raw)
    abbrev = {p["id"]: p.get("abbrev", "").upper() for p in pro_raw["settings"]["proTeams"]}

    # history-based play rates + cv (current season so far, previous seasons for the prior)
    model = pj.HistoryModel({s: load_season(s) for s in cached_seasons() if s >= CURRENT - 1})
    raw_state = model.raw_state(CURRENT, sp_now)
    P = pj.PARAMS
    exp_ctx = expected.SeasonContext(CURRENT, t, model)
    game_mu = expected.logged_game_mu(dates, t["daily"])  # each game's pre-game projection (lines + Sleeper + model)
    hist_weeks = []
    for s_ in range(CURRENT - 5, CURRENT):
        f_ = ROOT / "site" / "data" / f"season_{s_}.json"
        if f_.exists():
            hist_weeks += [w for w in json.loads(f_.read_text(encoding="utf-8")).get("weeks", []) if w.get("result") and not w.get("playoff")]
    step_hist = expected.step_history(hist_weeks)
    try:  # replacement-level FP/g this week (best free agents), for pickups and unused cap games
        import draft as draft_mod
        sp_all = sorted(int(x) for x in t["calendar"].sp)
        wrepl, _ = draft_mod.weekly_replacement(CURRENT, t["caps"], dates, sp_all[0], min(sp_now, sp_all[-1]),
                                                len(t["teams"]) * 13, model.repl)
        repl_now = wrepl.get(int(mp), model.repl)
    except Exception as e:
        print(f"live: replacement level skipped ({e})")
        repl_now = model.repl
    done_days = [sp for sp in week if sp < sp_now]
    games_now = nba_game_status(dates[sp_now])  # today's NBA games: not started / in progress / final

    roster = c.league(CURRENT, ["mRoster"], scoring_period=sp_now)
    try:
        pool = player_pool.fetch_pool()
    except Exception as e:  # the pool only sharpens baselines; never block the live forecast on it
        print(f"pool unavailable: {e}")
        pool = None
    sleeper = None
    if pool:
        sleeper = player_pool.sleeper_games(pool, abbrev)
        for aid, games in sleeper[0].items():  # Sleeper's average upcoming projection = the starting estimate
            fps = [g["fp"] for g in games.values() if g.get("min")]
            if fps and aid in pool:
                pool[aid]["sl"] = float(np.mean(fps))
    avail = InjuryAvailability(roster, dates, sp_now, starts, t["pro_games"], now, pool)
    proj = None
    if pool:
        weeks_ahead = [sp for sp in range(sp_now, int(caps.loc[mp].sp_end) + 1)]
        if mp + 1 in caps.index:
            weeks_ahead += list(range(int(caps.loc[mp + 1].sp_start), int(caps.loc[mp + 1].sp_end) + 1))
        gameproj.grade(dates[sp_now].isoformat())
        proj = gameproj.GameProjector(pool, abbrev, avail, dates, [sp for sp in weeks_ahead if sp in t["pro_games"]],
                                      model.repl, sleeper)
    daily = t["daily"]
    names = dict(zip(t["teams"].team_id, t["teams"].name))

    team_out = {}
    health_rest = {}
    played_for = {(int(a), int(b)) for a, b in zip(daily[daily.gp > 0].team_id, daily[daily.gp > 0].player_id)}
    for team in roster["teams"]:
        tid = team["id"]
        rows, grid, in_progress, model_players = [], [], [], []
        for e in team["roster"]["entries"]:
            pl = e["playerPoolEntry"]["player"]
            pid, pro = pl["id"], pl.get("proTeamId")
            st = pl["stats"]
            season_avg, n = per_game(split(st, CURRENT, 0, 0))
            recent_avg, n15 = per_game(split(st, CURRENT, 0, 2))
            proj_pg, proj_gp = per_game(split(st, CURRENT, 1, 0))
            prev_avg, prev_gp = per_game(split(st, CURRENT - 1, 0, 0))
            prior = proj_pg if proj_gp else (prev_avg if prev_gp >= 10 else model.repl)
            mu = float(pj.blend_mean(prior, season_avg, n, recent_avg, n15, P["k"], P["r"]))
            if proj and pid in pool:
                mu = proj.mu(pid)  # Sleeper-based starting estimate instead of ESPN's preseason one
            sd = float(pj.spread(mu, model.cv))
            hist = raw_state.loc[pid] if pid in raw_state.index else None
            base = float(pj.play_prob(hist.played if hist is not None else 0,
                                      hist.opps if hist is not None else 0, P["p_base"], P["p_k"]))
            inj = pl.get("injuryStatus") or "ACTIVE"
            if proj:
                proj.hist_base[pid] = base  # play_base() averages it with the role-based chance

            days = []
            for sp in week:
                has_game = (pro, sp) in starts
                g_now = games_now.get(pro) if sp == sp_now and has_game else None
                if g_now and g_now["state"] == "in":
                    # game in progress: points so far count now; project the rest of his game too
                    pts, gp = split(st, CURRENT, 0, 5, sp)
                    active = e.get("lineupSlotId") not in (12, 13)
                    rem = mu * (1 - g_now["frac"]) if active and gp else 0.0
                    if rem > 0:
                        in_progress.append((rem, sd * max(0.2, (1 - g_now["frac"])) ** 0.5))
                    days.append({"sp": sp, "state": "live", "pts": pts, "counted": bool(active and gp),
                                 "label": g_now["label"], "frac": g_now["frac"], "rem": rem})
                    continue
                started = starts.get((pro, sp), 0) <= now and not (g_now and g_now["state"] == "pre")
                if sp < sp_now or (sp == sp_now and started):
                    if sp == sp_now:
                        pts, gp = split(st, CURRENT, 0, 5, sp)
                        counted = e.get("lineupSlotId") not in (12, 13)
                    else:
                        d = daily[(daily.team_id == tid) & (daily.sp == sp) & (daily.player_id == pid)]
                        pts, gp = (float(d.pts.iloc[0]), float(d.gp.iloc[0])) if len(d) else (0.0, 0.0)
                        counted = bool(d.counted.iloc[0]) if len(d) else False
                    days.append({"sp": sp, "state": "played" if gp else ("missed" if has_game else "none"),
                                 "pts": pts if gp else None, "counted": bool(counted and gp)})
                elif has_game:
                    if proj and pid in pool:  # this game's blend: our model + Sleeper + betting lines + boost
                        g = proj.game(pid, pro, sp, None, inj, record=True)
                        p, b, why, g_mu = g["p"], g["boost"], g["why"], g["fp"]
                    else:
                        p = avail.p_play(pid, base, inj, pro, sp)
                        b, why = avail.boost(pid, pro, sp)
                        g_mu = mu + b
                    rows.append({"sp": sp, "mu": g_mu, "sd": float(pj.spread(g_mu, model.cv)), "p": p, "player_id": pid,
                                 "base": base})
                    day = {"sp": sp, "state": "game", "p": p, "fp": round(g_mu, 1)}
                    if b >= 0.5:
                        day.update(boost=round(b, 1), why=why)
                    days.append(day)
                else:
                    days.append({"sp": sp, "state": "none"})
            model_players.append((pro, mu, base, inj, pid))
            grid.append({"id": pid, "name": pl.get("fullName"), "pro": abbrev.get(pro, ""), "inj": inj,
                         "slot": e.get("lineupSlotId"), "mu": mu, "days": days})

        cands = pd.DataFrame(rows, columns=["sp", "mu", "sd", "p", "player_id", "base"])
        team_out[tid] = {"cands": cands, "grid": grid, "in_progress": in_progress, "model_players": model_players}

    snaps_path = SNAP_DIR / f"winprob_{CURRENT}.json"
    snaps = json.loads(snaps_path.read_text(encoding="utf-8")) if snaps_path.exists() else []
    matchups, snap, cur_draws, byes = [], {}, {}, []
    live_games = {}  # team -> every player's games this week vs projection (site/data/games_live.json)
    for m in league["schedule"]:
        if m.get("matchupPeriodId") != mp:
            continue
        sides = []
        for key in (("home", "away") if m.get("away") else ("home",)):
            s = m[key]
            tid = s["teamId"]
            live = s.get("cumulativeScoreLive") or s.get("cumulativeScore") or {}
            gp_used = ((live.get("statBySlot") or {}).get("15") or {}).get("value") or 0
            cur = s.get("totalPointsLive", s.get("totalPoints")) or 0.0
            rem_cap = max(int(cap_row.cap - gp_used), 0)
            try:
                health_rest[tid] = rest_of_week_health(team_out[tid], rem_cap, played_for, tid, mp, repl_now)
            except Exception as e:  # noqa: BLE001
                print(f"health rest of week skipped for {tid}: {e}")
            rng = fixed_rng(mp, tid)
            sims, start_p, games = simulate_team(team_out[tid]["cands"], rem_cap, SIMS, rng, P.get("team_sd", 0.0))
            # rest of games already under way: already counted against the cap, so just add their points
            for rem, rsd in team_out[tid]["in_progress"]:
                sims = sims + rng.gamma((rem / rsd) ** 2, rsd ** 2 / rem, size=SIMS)
            cands = team_out[tid]["cands"].assign(start=start_p)
            for g in team_out[tid]["grid"]:
                for d in g["days"]:
                    if d["state"] == "game":
                        hit = cands[(cands.player_id == g["id"]) & (cands.sp == d["sp"])]
                        d["start"] = float(hit.start.iloc[0]) if len(hit) else 0.0
            final = cur + sims
            # finished days + today's games that are already final (in-progress games stay out)
            final_today = {pro for pro, g in games_now.items() if g["state"] == "post"}
            res = expected.week_breakdown(exp_ctx, tid, int(mp), week, int(cap_row.cap), fixed_rng(mp, tid, 1),
                                          done_days + [sp_now], (sp_now, final_today), game_mu=game_mu, cv=model.cv,
                                          repl=repl_now, final=False)
            so_far = None
            if res:
                so_far, players = res
                so_far["hot"], so_far["cold"] = expected.top_players(players)
                so_far["days_done"] = len(done_days)
                so_far["today_final_games"] = sum(1 for g in games_now.values() if g["state"] == "post") // 2
                # end at the scoreboard: games in progress (not final yet) are their own step
                so_far["in_progress"] = round(float(cur) - so_far["actual"], 1)
                so_far["live_games"] = sum(1 for g in team_out[tid]["grid"] for d in g["days"] if d.get("sp") == sp_now and d.get("state") == "live")
                # where this week sits among every finished team-week on record (per counted game)
                # no counted games yet (start of the week): nothing to rank
                so_far["pct"] = expected.step_percentiles({**so_far, "gp": so_far["games_used"]}, step_hist) if so_far["games_used"] else {}
                so_far["open_games"] = rem_cap
                live_games[str(tid)] = so_far.pop("games", {})
            sides.append({"team_id": tid, "name": names.get(tid), "pts": cur, "gp_used": gp_used,
                          "cap": int(cap_row.cap), "rem_cap": rem_cap, "over_cap": max(int(gp_used) - int(cap_row.cap), 0),
                          "avail_games": float(cands.p.sum()), "exp_games": float(games.mean()),
                          "proj": float(final.mean()), "p10": float(np.percentile(final, 10)),
                          "p90": float(np.percentile(final, 90)), "_final": final, "expected_so_far": so_far,
                          "players": sorted(team_out[tid]["grid"], key=lambda g: -g["mu"])})
        if len(sides) == 1:  # a bye: the team still scores, but there's nothing to win
            sides[0].pop("_final")
            byes.append(sides[0])
            continue
        a, b = sides
        fa, fb = a.pop("_final"), b.pop("_final")
        cur_draws[a["team_id"]], cur_draws[b["team_id"]] = fa, fb
        pa = win_prob(a["pts"], fa - a["pts"], b["pts"], fb - b["pts"])
        a["win_prob"], b["win_prob"] = pa, 1 - pa
        matchups.append({"matchup_id": m["id"], "home": a, "away": b,
                         "proj_margin": a["proj"] - b["proj"], "margin_hist": histogram(fa - fb)})
        snap[str(m["id"])] = {str(a["team_id"]): round(pa, 4), str(b["team_id"]): round(1 - pa, 4)}

    write_health_rest(mp, health_rest if matchups else {})   # a league-wide bye counts for nothing

    # player luck in wins so far: all-play share of the projected final with vs without the luck points,
    # smoothed by each pair's final-score spread (the week isn't over), centered on the average week
    mu_luck = expected.luck_mean_pg(step_hist)
    try:
        luck_scale = json.loads((ROOT / "site" / "data" / "history.json").read_text(encoding="utf-8")).get("luck_scale") or []
    except Exception:
        luck_scale = []
    every = [x for m_ in matchups for x in (m_["home"], m_["away"])] + byes
    sd_of = lambda x: max((x.get("p90", x["proj"]) - x.get("p10", x["proj"])) / 2.563, 1.0)

    def lp_of(x):  # luck points so far, centered on the average week (0 before any games count)
        e_ = x.get("expected_so_far") or {}
        if not e_.get("games_used"):
            return 0.0
        return float(e_.get("availability", 0)) + float(e_.get("perf2", 0)) - mu_luck * float(e_["games_used"])
    for x in every:
        e_ = x.get("expected_so_far") or {}
        if not e_.get("games_used"):
            continue
        rest = [y for y in every if y is not x]
        lp = lp_of(x)
        e_["luck_w"] = expected.player_luck_w(float(x["proj"]), lp, [float(y["proj"]) for y in rest],
                                              [(sd_of(x) ** 2 + sd_of(y) ** 2) ** 0.5 for y in rest],
                                              others_free=[float(y["proj"]) - lp_of(y) for y in rest])
        u_ = expected.usual_luck_w((e_.get("pct") or {}).get("luck"), luck_scale)
        e_["luck_lev"] = round(e_["luck_w"] - u_, 3) if u_ is not None and e_["luck_w"] is not None else None

    # keep one point per SNAP_MIN_GAP window; a rerun inside the window replaces the latest point
    point = {"ts": now, "sp": sp_now, "mp": int(mp), "probs": snap}
    anchor = snaps[-1].get("anchor", snaps[-1]["ts"]) if snaps else None
    if snaps and now - anchor < SNAP_MIN_GAP and snaps[-1]["sp"] == sp_now:
        snaps[-1] = point | {"anchor": anchor}
    else:
        snaps.append(point)
    SNAP_DIR.mkdir(parents=True, exist_ok=True)
    snaps_path.write_text(json.dumps(snaps, separators=(",", ":")), encoding="utf-8")

    out = {
        "active": True, "season": CURRENT, "mp": int(mp), "sp_now": sp_now, "cap": int(cap_row.cap),
        "espn_cap": int(cap_row.espn_cap), "cap_note": cap_row.cap_note if isinstance(cap_row.cap_note, str) else None,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "days": [{"sp": sp, "date": dates[sp].isoformat(), "game_day": sp in t["pro_games"]} for sp in week],
        "matchups": matchups, "byes": sorted(byes, key=lambda s: -s["pts"]), "bye_week": bool(byes) and not matchups,
        "params": P, "sims": SIMS,
        "snapshots": [s for s in snaps if s["mp"] == mp],
    }
    OUT.write_text(json.dumps(out, default=float, separators=(",", ":")), encoding="utf-8")
    (OUT.parent / "games_live.json").write_text(json.dumps({"season": CURRENT, "mp": int(mp), "teams": live_games},
                                                           default=float, separators=(",", ":")), encoding="utf-8")
    lt = {}
    if proj:
        try:
            lt = longterm.live(dates[sp_now].isoformat(), avail.long_feed(dates[sp_now].isoformat()), avail.state.evidence)
        except Exception as e:
            print(f"longterm skipped: {e}")
    ctx, players, exp = write_odds(t, int(mp), sp_now, team_out, cur_draws, names, avail,
                                   {pid: v["ros"] for pid, v in lt.items()}, proj)
    write_injuries(avail, roster, abbrev, sp_now)
    # a bye week has nothing to play for: advice and the preview are for the next week with games
    bye_week = out["bye_week"]
    plan_mp = int(ctx.stakes_mp) if bye_week and ctx.stakes_mp else int(mp)
    out["plan_mp"] = plan_mp
    nxt = None
    try:
        nxt = next_week_preview(t, int(mp), ctx, players, exp, names, nmp=plan_mp if bye_week else None)
        if nxt:
            out["next"] = nxt
    except Exception as e:
        print(f"next-week preview skipped: {e}")
    OUT.write_text(json.dumps(out, default=float, separators=(",", ":")), encoding="utf-8")
    roster_rows, cap_avg = {}, 0.0
    try:
        roster_rows, cap_avg = rosters.build(ctx, players, exp, lt, proj, team_out, roster, pool or {}, abbrev, names)
        trades.build(c, sp_now, ctx, players, exp, roster_rows, cap_avg, names, t)
    except Exception as e:  # never fail the live forecast over rosters/trades
        import traceback
        traceback.print_exc()
        print(f"rosters/trades skipped: {e}")
    try:  # why the title odds are what they are and what changed them; never fails the refresh
        import odds_why
        ctx.done_mp = [int(r.mp) for r in _done_games(t, int(mp))]
        info = {pid: {"name": (pool or {}).get(pid, {}).get("name"), "status": avail._status(pid)[0], "return": avail._status(pid)[1],
                      "streak": int(avail.state.streak.get(pid, 0)), "news": avail.news_brief(pid)}
                for plist in players.values() for pid in (pl["pid"] for pl in plist)}
        odds_why.build(ctx, players, exp, json.loads(ODDS_OUT.read_text(encoding="utf-8")), names, info,
                       lambda pl, sp: proj.play_healthy(pl["pid"], pl["pro"], sp) if proj else pl["base"], int(mp))
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"odds why skipped: {e}")
    if proj:
        fa = []
        try:
            fa = waivers.build(pool, abbrev, proj, t, int(mp), sp_now, starts, now, roster, lt)
        except Exception as e:  # never fail the live forecast over the waiver list
            print(f"waivers skipped: {e}")
        rem_caps = {s["team_id"]: s["rem_cap"] for m in matchups for s in (m["home"], m["away"])} | {s["team_id"]: s["rem_cap"] for s in byes}
        try:
            today.build(proj, pool, abbrev, roster, t, sp_now, starts, now, rem_caps, team_out)
        except Exception as e:
            print(f"today skipped: {e}")
        lineup_teams = None
        plan_matchups = matchups
        try:
            if bye_week and plan_mp in caps.index:
                pc = caps.loc[plan_mp]
                pweek = list(range(int(pc.sp_start), int(pc.sp_end) + 1))
                lineup_teams = lineups.build(proj, t, int(mp), pweek[0], starts, now, roster, {tid: int(pc.cap) for tid in team_out},
                                             pool, abbrev, fa, pweek, team_out, plan_mp=plan_mp)
                # that week's games from the preview, with the same spread the season sim uses
                cv = ctx.params["week_cv"]
                sd_side = lambda x: dict(x, p10=x["proj"] * (1 - 1.2816 * cv), p90=x["proj"] * (1 + 1.2816 * cv))  # noqa: E731
                plan_matchups = [{"home": sd_side(g["home"]), "away": sd_side(g["away"])} for g in (nxt or {}).get("matchups", [])]
            else:
                lineup_teams = lineups.build(proj, t, int(mp), sp_now, starts, now, roster, rem_caps, pool, abbrev, fa, week, team_out)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"lineups skipped: {e}")
        if lineup_teams and roster_rows:
            try:  # stream or keep: is this week's best add/drop worth it? never fails the refresh
                import stream
                stream.live(lineup_teams, plan_matchups, roster_rows, ctx, lt, pool or {}, None, int(mp),
                            plan_mp=plan_mp if bye_week else None)
            except Exception as e:
                import traceback
                traceback.print_exc()
                print(f"stream live skipped: {e}")
        proj.save_log()
        try:  # how close each projection source has been; never fails the refresh
            import source_card
            source_card.build(t, pool, dates[sp_now].isoformat())
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"source card skipped: {e}")
    try:  # power rankings + management (reads the files written above); never fails the refresh
        import power
        power.build()
    except Exception as e:
        import traceback
        traceback.print_exc()
        print(f"power skipped: {e}")
    print(f"live: week {mp}, day {sp_now}: " + (", ".join(
        f"{x['home']['name']} {x['home']['win_prob']:.0%} vs {x['away']['name']}" for x in matchups) or
        f"bye week ({len(byes)} teams), planning for week {plan_mp}"))


if __name__ == "__main__":
    main()
