"""Players section: everyone who played an NBA game this season, with every game he played.

Writes site/data/players_{season}.json:
  {"season", "through": last day with games, "weeks", "bye", "keep", "bar", "players": [...]}
"bar" is replacement level: what the best free agents average now (draft.weekly_replacement). Each player has
  "ever"  on a league team at some point this season    "tid"  his team now, 0 if none
  "set"   where he should settle after his last five games    "pre"  his average before them
The hot board wants set >= bar and the cold board pre >= bar, so nobody is on it who wasn't worth a roster spot.
Each player's "games" rows are
  [date, week, opponent, minutes, points, projection, kind, league team, use]
  kind  2 = projection saved before tip-off while a league team had him (the only games projection luck uses)
        1 = saved before tip-off, but nobody had him    0 = worked out afterwards from earlier games only (form.py)
  use   "c" counted for his team, "b" left on the bench, "x" started but past the games cap, "" unowned or a bye week

Usage: python pipeline/players.py   (reads the files build.py already wrote)"""
import json
from bisect import bisect_left
from datetime import date, timedelta

import numpy as np

import form
import nba_logs
from normalize import RAW, load_season
from espn_client import ROOT

CURRENT = nba_logs.CURRENT
SITE = ROOT / "site" / "data"
LAST = 5          # a "run" is his last five games
MIN_BASE = 10     # games before the run needed to say what's behind it
STALE_DAYS = 14   # no game for this long: not hot or cold any more
# How much of a run carried into the next five games, 2021-22 to 2025-26 (8,900 five-game runs by players averaging
# 20+): points a game from extra minutes vs from scoring more per minute, each against his season before the run.
KEEP_MIN, KEEP_RATE = 0.45, 0.22


def _read(p, default=None):
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def schedule(season):
    """({pro team: abbreviation}, {(date, pro team): "vs LAL" / "@LAL"}, {scoring period: date})."""
    from normalize import sp_dates
    ps = _read(RAW / str(season) / "proschedule.json")
    date_of, _ = sp_dates(ps)
    dates = {sp: date_of(sp) for sp in range(1, 200)}
    teams = ps["settings"]["proTeams"]
    ab = {t["id"]: t.get("abbrev", "").upper() for t in teams}
    opp = {}
    for t in teams:
        for sp, games in (t.get("proGamesByScoringPeriod") or {}).items():
            for g in games:
                home = g.get("homeProTeamId") == t["id"]
                other = g.get("awayProTeamId") if home else g.get("homeProTeamId")
                if int(sp) in dates:
                    opp[(dates[int(sp)].isoformat(), t["id"])] = ("vs " if home else "@") + ab.get(other, "?")
    return ab, opp, dates


def saved_projections(season, t, dates):
    """{(player, sp): projection} as the week pages show them, then {(player, sp): logged projection} for the rest."""
    start = dict(zip(t["caps"].mp.astype(int), t["caps"].sp_start.astype(int)))
    shown = {}
    blocks = dict(_read(SITE / f"games_{season}.json", {}))
    if season == CURRENT:
        lv = _read(SITE / "games_live.json") or {}
        if lv.get("season") == season:
            blocks.update({f"{lv['mp']}-{tid}": p for tid, p in lv["teams"].items()})
    for key, players in blocks.items():
        mp = int(key.split("-")[0])
        for pid, rows in players.items():
            for g in rows:
                if g.get("proj"):
                    shown[(int(pid), start[mp] + g["d"])] = float(g["proj"])
    logged = {}
    if season == CURRENT:
        import expected
        logged = expected.logged_game_mu(dates, t["daily"])
    return shown, logged


def unfinished(days):
    """{(day, NBA team)} of games that aren't final yet, so a half-played game never counts as a bad night. If the
    scoreboard can't be reached, None for that day: nothing from it counts until the next refresh."""
    from live import nba_game_status
    out = {}
    for day in days:
        st = nba_game_status(day)
        out[day.isoformat()] = {tid for tid, g in st.items() if g["state"] != "post"} if st else None
    return out


def run_split(pts, mins):
    """What's behind his last five games: points a game from minutes and from scoring per minute, against his season
    before them, and how much of it runs like that usually keep."""
    last = [(p, m) for p, m in zip(pts[-LAST:], mins[-LAST:]) if m]  # last night's minutes can arrive a day late
    if len(pts) < LAST + MIN_BASE or len(last) < LAST - 1:
        return None
    ok = [(p, m) for p, m in zip(pts[:-LAST], mins[:-LAST]) if m]
    if len(ok) < MIN_BASE:
        return None
    p0, m0 = (np.array(x, float) for x in zip(*ok))
    p1, m1 = (np.array(x, float) for x in zip(*last))
    r0, r1 = p0.sum() / m0.sum(), p1.sum() / m1.sum()
    by_min, by_rate = (m1.mean() - m0.mean()) * r0, (r1 - r0) * m1.mean()
    return {"base": round(float(p0.mean()), 1), "min0": round(float(m0.mean()), 1), "min1": round(float(m1.mean()), 1),
            "by_min": round(float(by_min), 1), "by_rate": round(float(by_rate), 1),
            "next": round(float(p0.mean() + KEEP_MIN * by_min + KEEP_RATE * by_rate), 1)}


def ownership(season, t, dates):
    """{player: [[team, first day, last day or None if he's still there, how he got there]]}: drafted, traded or picked up."""
    import draft
    st = draft.stints(t["daily"])
    last = int(t["daily"].sp.max())
    picks = {p["player_id"]: p for p in ((_read(SITE / "draft.json") or {}).get("seasons", {}).get(str(season)) or {}).get("picks", [])}
    moves = [(int(s["team_id"]), int(p["id"]), int(tr["p_sp"])) for tr in (_read(SITE / "trade_history.json") or {}).get("trades", [])
             if tr["season"] == season and tr.get("p_sp") for s in tr["teams"] for p in s["in"]]
    out = {}
    for r in st.itertuples():
        pid, tid, a, b = int(r.player_id), int(r.team_id), int(r.first), int(r.last)
        if any(x == tid and q == pid and abs(sp - a) <= 2 for x, q, sp in moves):
            how = "trade"
        elif a <= 1 and (picks.get(pid) or {}).get("team_id") == tid:
            how = "draft"
        else:
            how = "pickup"
        out.setdefault(pid, []).append([tid, dates[a].isoformat(), None if b == last else dates[b].isoformat(), how])
    return out, picks


def weeks_swung(rows, res):
    """Finished weeks his counted games decided: how far he landed from his projections was bigger than the final margin.
    [[week, team, opponent, points vs projection, margin]], positive = won it for them, negative = lost it."""
    gap = {}
    for r in rows:
        if r[8] == "c" and r[6] == 2 and r[5] is not None:
            gap[(r[1], r[7])] = gap.get((r[1], r[7]), 0) + r[4] - r[5]
    out = []
    for (mp, tid), g in sorted(gap.items()):
        opp, m = res.get((mp, tid), (0, 0))
        if m * g > 0 and abs(g) > abs(m):
            out.append([mp, tid, opp, round(g), round(m)])
    return out


VERSION = 3  # bump to rebuild finished seasons
BOMB, BADGE_GAMES, IRON_MIN = 45, 10, 34


def add_badges(out, nba_games):
    """At most three each, rarest first. Rules are shown on the page."""
    bomb = {p["id"]: sum(g[4] for g in p["games"] if g[8] == "b" and g[4] >= BOMB) for p in out}
    bombers = sorted((i for i, v in bomb.items() if v), key=lambda i: -bomb[i])[:3]
    # draft spot vs rank in total points now, as a ratio: 10th to 5th is as big a jump as 60th to 30th
    dr = sorted((p for p in out if p.get("dr") and p["dr"]["rank"]), key=lambda p: p["dr"]["rank"] / p["dr"]["n"])
    steals, busts = {p["id"] for p in dr[:5]}, {p["id"] for p in [p for p in dr if p["gp"] >= BADGE_GAMES][-5:]}  # a hurt pick isn't a bust
    for p in out:
        b = []
        if any(w[3] > 0 for w in p["sw"]):
            b.append("winner")
        b += ["steal"] if p["id"] in steals else ["bust"] if p["id"] in busts else []
        if p["id"] in bombers:
            b.append("bench")
        if "steady" in p:
            b += ["metro"] if p["steady"] >= 90 else ["boom"] if p["steady"] <= 10 else []
        if p["gp"] >= BADGE_GAMES and p["gp"] >= nba_games.get(p["pro"], 999) and np.mean([g[3] for g in p["games"] if g[3]]) >= IRON_MIN:
            b.append("iron")
        p["bd"] = b[:3]


def build(season=CURRENT, t=None):
    t = t or load_season(season)
    d = t["daily"]
    ab, opp, dates = schedule(season)
    sp_of = {v.isoformat(): k for k, v in dates.items()}
    cal = dict(zip(t["calendar"].sp.astype(int), t["calendar"].mp))
    bye = {int(r.mp) for r in t["caps"].itertuples()} - {int(m) for m in t["matchups"][t["matchups"].opp_id.notna()].mp}
    shown, logged = saved_projections(season, t, dates)
    logs, prev = nba_logs.load(season), form.prev_rates(season)
    more = nba_logs.extra(season)  # everyone else who played: only this section uses them
    logs = {**more, **logs}
    own = {(int(r.player_id), int(r.sp)): r for r in d.itertuples()}
    last_sp = int(d.sp.max())
    now = {int(r.player_id): r for r in d[d.sp == last_sp].itertuples()}
    newest = dates[int(d[d.gp > 0].sp.max())]
    open_games = unfinished([newest - timedelta(days=1), newest]) if season == CURRENT else {}
    live = lambda day, pro: day in open_games and (open_games[day] is None or pro in open_games[day])  # noqa: E731
    played = {}  # NBA Cup knockout games aren't in the fantasy schedule: take the opponent from who else played in it
    end = dates[int(t["calendar"].sp.max())].isoformat()  # NBA games after the fantasy season don't count
    nba_games = {}
    for a in logs.values():
        for x in a["games"]:
            if x[3] and x[3] > 0 and x[1] <= end and x[2] in ab:
                played.setdefault(x[0], set()).add(int(x[2]))
    for teams_ in played.values():
        for q in teams_:
            nba_games[ab.get(q)] = nba_games.get(ab.get(q), 0) + 1
    foe = lambda x: "vs " + next((ab[q] for q in played.get(x.get("ev"), ()) if q != x["pro"] and q in ab), "?")  # noqa: E731
    hurt = {p["id"]: p for p in (_read(SITE / "injuries.json") or {}).get("players", [])} if season == CURRENT else {}
    homes, picks = ownership(season, t, dates)
    margins = {(int(r.mp), int(r.team_id)): (int(r.opp_id), float(r.pts - r.opp_pts))
               for r in t["matchups"].itertuples() if isinstance(r.result, str) and r.opp_id == r.opp_id}
    out = []
    mine_played = {int(pid): g for pid, g in d[d.gp > 0].groupby("player_id")}
    on_team = {int(r.player_id): r for r in d.itertuples()}  # his last day on a league roster, played or not
    for pid in sorted({*mine_played, *(int(i) for i in logs)}):
        g0 = mine_played.get(pid)
        a = logs.get(str(pid)) or {}
        G = {x[1]: {"min": x[3], "pts": x[4], "pro": x[2], "ev": x[0]} for x in a.get("games", []) if x[3] and x[3] > 0 and x[1] <= end and x[2] in ab}  # x[2] in ab: no All-Star games
        for r in (g0.itertuples() if g0 is not None else ()):  # the league's own score wins, and it is there before the daily log catches up
            day = dates[int(r.sp)].isoformat()
            G.setdefault(day, {"min": None, "pro": int(r.pro)})["pts"] = float(r.pts)
        rows, hist = [], []
        G = {day: x for day, x in G.items() if not live(day, x["pro"])}
        if not G:
            continue  # nothing finished yet
        core = g0 is not None and any((pid, sp_of.get(day)) in own for day in G)  # played for a league team
        for day in sorted(G):
            x, sp = G[day], sp_of.get(day)
            r = own.get((pid, sp))
            mu, kind = shown.get((pid, sp)), 2
            if mu is None:
                mu = logged.get((pid, sp))
                kind = 2 if r is not None else 1
            if mu is None:
                mu, kind = form.form_fp(hist, prev.get(pid)), 0
            use = "" if r is None or r.mp in bye else "c" if r.counted else "x" if r.started else "b"
            mp = cal.get(sp)
            rows.append([day, None if mp is None else int(mp), opp.get((day, x["pro"])) or foe(x), x["min"], round(x["pts"], 1),
                         None if mu is None else round(float(mu), 1), kind, 0 if r is None else int(r.team_id), use])
            if x["min"]:
                hist.append((x["min"], x["pts"]))
        pts = [r[4] for r in rows]
        e = [r[4] - r[5] for r in rows if r[5] is not None]  # a rookie's very first game has nothing to go on
        mine = [r[4] - r[5] for r in rows if r[6] == 2]
        n, cur = now.get(pid), on_team.get(pid)
        p = {"id": pid, "name": cur.name if cur is not None else a["name"], "pos": a.get("pos") or (position(cur.elig) if cur is not None else "F"),
             "pro": ab.get(int(n.pro if n is not None and season == CURRENT else G[max(G)]["pro"]), ""), "ever": int(cur is not None), "core": core,
             "tid": int(n.team_id) if n is not None else 0, "inj": (hurt.get(pid) or {}).get("status"), "ret": (hurt.get(pid) or {}).get("return"),
             "gp": len(rows), "fpg": round(float(np.mean(pts)), 1), "tot": round(float(sum(pts))),
             "luck": round(float(np.mean(mine)), 1) if mine else None, "luck_tot": round(float(sum(mine))), "luck_n": len(mine),
             "beat": round(float(np.mean([x > 0 for x in mine])), 3) if mine else None,
             "games": rows}
        if len(e) >= LAST:
            p["l5"], p["heat"] = round(float(np.mean(pts[-LAST:])), 1), round(float(np.mean(e[-LAST:])), 1)
            p["stale"] = int((newest - date.fromisoformat(rows[-1][0])).days > STALE_DAYS)
            sp_ = run_split(pts, [r[3] for r in rows])
            if sp_:
                p["run"] = sp_
            p["set"] = sp_["next"] if sp_ else round(float(form.form_fp(hist, prev.get(pid)) or p["fpg"]), 1)
            p["pre"] = round(float(np.mean(pts[:-LAST])), 1) if len(pts) >= 2 * LAST else rows[-LAST][5] or p["fpg"]
        if len(rows) >= 10:
            p["cv"] = round(float(np.std(pts) / max(np.mean(pts), 1)), 3)
        wk = {}
        for r in rows:
            wk.setdefault(r[1], []).append(r)
        p["wk"] = [[mp, round(float(np.mean([r[4] for r in v])), 1), (lambda q: round(float(np.mean(q)), 1) if q else None)([r[5] for r in v if r[5] is not None]), len(v)]
                   for mp, v in sorted(wk.items(), key=lambda q: q[0] or 0)]
        p["sw"] = weeks_swung(rows, margins)
        # each stop: team, from, to, how, games, counted games and points, bench games and points
        p["own"] = []
        for tid, a_, b_, how in homes.get(pid, []):
            mine = [r for r in rows if r[7] == tid and a_ <= r[0] <= (b_ or "9")]
            c, b = [r[4] for r in mine if r[8] == "c"], [r[4] for r in mine if r[8] == "b"]
            p["own"].append([tid, a_, b_, how, len(mine), len(c), round(sum(c)), len(b), round(sum(b))])
        pk = picks.get(pid)
        if pk:
            p["dr"] = {"n": pk["overall"], "r": pk["round"], "tid": pk["team_id"], "rank": pk.get("rank")}
        out.append(p)
    cvs = sorted(p["cv"] for p in out if "cv" in p and p["core"])  # the scale is players who played for a league team
    for p in out:  # 100 = the steadiest
        if "cv" in p:
            p["steady"] = max(0, round(100 * (1 - bisect_left(cvs, p["cv"]) / max(len(cvs) - 1, 1))))
    for k, q in (("rk", "fpg"), ("rk_tot", "tot")):
        for i, p in enumerate(sorted((p for p in out if p["gp"] >= LAST), key=lambda p: -p[q]), 1):
            p[k] = i
    add_badges(out, nba_games)
    for p in out:
        del p["core"]
    out.sort(key=lambda p: -p["fpg"])
    weekly = ((_read(SITE / "draft.json") or {}).get("seasons", {}).get(str(season)) or {}).get("weekly_replacement") or {}
    bar = weekly[max(weekly, key=int)] if weekly else 25.0
    res = {"v": VERSION, "season": season, "done": season != CURRENT, "through": max(p["games"][-1][0] for p in out), "bye": sorted(bye), "weeks": sorted({w[0] for p in out for w in p["wk"] if w[0]}),
           "keep": [KEEP_MIN, KEEP_RATE], "bar": bar, "players": out}
    (SITE / f"players_{season}.json").write_text(json.dumps(res, separators=(",", ":"), default=float), encoding="utf-8")
    hot = [p for p in out if p.get("heat") is not None and not p["stale"] and p["set"] >= bar]
    print(f"players {season}: {len(out)} players, {sum(p['gp'] for p in out)} games; hottest "
          + ", ".join(f"{p['name']} {p['heat']:+.1f}" for p in sorted(hot, key=lambda p: -p["heat"])[:3]))
    return res


def position(slots):
    """G, F or C from his lineup slots, for older players the NBA logs have no position for."""
    s = set(slots or ())
    return "C" if 4 in s and 3 not in s else "G" if s & {0, 1} and not s & {3, 4} else "F"


def write_seasons():
    """players_seasons.json: {player: [[season, average, games, rank by average]]}, for the history on his page."""
    out = {}
    for f in sorted(SITE.glob("players_2*.json")):
        d = _read(f)
        for p in d["players"]:
            out.setdefault(str(p["id"]), []).append([d["season"], p["fpg"], p["gp"], p.get("rk")])
    (SITE / "players_seasons.json").write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")


def build_past(tables):
    """Finished seasons don't change: build each once."""
    for s in sorted(tables):
        if s != CURRENT and (_read(SITE / f"players_{s}.json") or {}).get("v") != VERSION:
            build(s, tables[s])
    write_seasons()


if __name__ == "__main__":
    build()
