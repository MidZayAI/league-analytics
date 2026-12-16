"""Players section: everyone who played a game while on a league team this season, with every game he played.

Writes site/data/players_{season}.json:
  {"season", "through": last day with games, "weeks", "bye", "keep", "players": [...]}
Each player's "games" rows are
  [date, week, opponent, minutes, points, projection, kind, league team, use]
  kind  2 = projection saved before tip-off while a league team had him (the only games projection luck uses)
        1 = saved before tip-off, but nobody had him    0 = worked out afterwards from earlier games only (form.py)
  use   "c" counted for his team, "b" left on the bench, "x" started but past the games cap, "" unowned or a bye week

Usage: python pipeline/players.py   (reads the files build.py already wrote)"""
import json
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


def build(season=CURRENT, t=None):
    t = t or load_season(season)
    d = t["daily"]
    ab, opp, dates = schedule(season)
    sp_of = {v.isoformat(): k for k, v in dates.items()}
    cal = dict(zip(t["calendar"].sp.astype(int), t["calendar"].mp))
    bye = {int(r.mp) for r in t["caps"].itertuples()} - {int(m) for m in t["matchups"][t["matchups"].opp_id.notna()].mp}
    shown, logged = saved_projections(season, t, dates)
    logs, prev = nba_logs.load(season), form.prev_rates(season)
    own = {(int(r.player_id), int(r.sp)): r for r in d.itertuples()}
    last_sp = int(d.sp.max())
    now = {int(r.player_id): r for r in d[d.sp == last_sp].itertuples()}
    newest = dates[int(d[d.gp > 0].sp.max())]
    open_games = unfinished([newest - timedelta(days=1), newest]) if season == CURRENT else {}
    live = lambda day, pro: day in open_games and (open_games[day] is None or pro in open_games[day])  # noqa: E731
    played = {}  # NBA Cup knockout games aren't in the fantasy schedule: take the opponent from who else played in it
    for team, evs in (_read(nba_logs.OUT / str(season) / "teams.json") or {}).items():
        for ev in evs:
            played.setdefault(ev, set()).add(int(team))
    foe = lambda x: "vs " + next((ab[q] for q in played.get(x.get("ev"), ()) if q != x["pro"] and q in ab), "?")  # noqa: E731
    hurt = {p["id"]: p for p in (_read(SITE / "injuries.json") or {}).get("players", [])} if season == CURRENT else {}
    out = []
    for pid, g0 in d[d.gp > 0].groupby("player_id"):
        pid = int(pid)
        a = logs.get(str(pid)) or {}
        G = {x[1]: {"min": x[3], "pts": x[4], "pro": x[2], "ev": x[0]} for x in a.get("games", []) if x[3] and x[3] > 0}
        for r in g0.itertuples():  # the league's own score wins, and it is there before the daily log catches up
            day = dates[int(r.sp)].isoformat()
            G.setdefault(day, {"min": None, "pro": int(r.pro)})["pts"] = float(r.pts)
        rows, hist = [], []
        G = {day: x for day, x in G.items() if not live(day, x["pro"])}
        if not any((pid, sp_of.get(day)) in own for day in G):
            continue  # his only game for a league team is still being played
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
        n, cur = now.get(pid), g0.iloc[-1]
        p = {"id": pid, "name": cur["name"], "pos": a.get("pos") or "", "pro": ab.get(int(n.pro if n is not None else cur.pro), ""),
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
        if len(rows) >= 10:
            p["cv"] = round(float(np.std(pts) / max(np.mean(pts), 1)), 3)
        wk = {}
        for r in rows:
            wk.setdefault(r[1], []).append(r)
        p["wk"] = [[mp, round(float(np.mean([r[4] for r in v])), 1), (lambda q: round(float(np.mean(q)), 1) if q else None)([r[5] for r in v if r[5] is not None]), len(v)]
                   for mp, v in sorted(wk.items(), key=lambda q: q[0] or 0)]
        out.append(p)
    cvs = sorted(p["cv"] for p in out if "cv" in p)
    for p in out:  # 100 = the steadiest
        if "cv" in p:
            p["steady"] = round(100 * (1 - cvs.index(p["cv"]) / max(len(cvs) - 1, 1)))
    for k, q in (("rk", "fpg"), ("rk_tot", "tot")):
        for i, p in enumerate(sorted((p for p in out if p["gp"] >= LAST), key=lambda p: -p[q]), 1):
            p[k] = i
    out.sort(key=lambda p: -p["fpg"])
    res = {"season": season, "through": max(p["games"][-1][0] for p in out), "bye": sorted(bye), "weeks": sorted({w[0] for p in out for w in p["wk"] if w[0]}),
           "keep": [KEEP_MIN, KEEP_RATE], "players": out}
    (SITE / f"players_{season}.json").write_text(json.dumps(res, separators=(",", ":"), default=float), encoding="utf-8")
    hot = [p for p in out if p.get("heat") is not None and not p["stale"]]
    print(f"players {season}: {len(out)} players, {sum(p['gp'] for p in out)} games; hottest "
          + ", ".join(f"{p['name']} {p['heat']:+.1f}" for p in sorted(hot, key=lambda p: -p["heat"])[:3]))
    return res


if __name__ == "__main__":
    build()
