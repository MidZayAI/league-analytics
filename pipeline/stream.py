"""Stream or keep: is dropping a player to fill the games cap worth it? League study over every season.

The trade-off in one line: streaming gains G points this week; dropping costs the points the player would
still have *counted* the rest of the season (L). In an even matchup a point now and a point later are worth the
same (points per win = sigma * sqrt(2*pi), so one point = 1/ppw of a win at a coin flip). This week matters more
when the matchup is close and when the result moves playoff/bye/title odds a lot; it matters less when the game
is already decided either way. On a deep roster L is small because bench players' games rarely count.

Study pieces (written to site/data/stream.json):
  leverage  what one win was worth (playoff / bye / title odds) for every team-week, from a season simulation
            that keeps real results up to that week and simulates the rest from each team's scoring
  missed    regular-season losses with unused cap games where a waiver-level streamer would have covered the
            margin, and whether the extra win would have changed playoffs / the bye (final standings)
  drops     every mid-season drop: what the player scored afterward, how much of it would have counted on the
            team that dropped him (depth), whether a rival claimed him and what he gave them, re-adds
  depth     share of the Nth-best rostered player's games that counted toward the cap
  breakeven this-week points needed to justify dropping a player worth L counted points, by closeness and stakes
"""
import json
import math
from datetime import datetime, timezone

import numpy as np
import pandas as pd

import draft
import nba_logs
from espn_client import ROOT
from normalize import add_effort, cached_seasons, load_season

OUT = ROOT / "site" / "data" / "stream.json"
SITE = ROOT / "site" / "data"
SIMS = 4000
CLAIM_DAYS = 8          # waivers (24 h) + a week: a rival "claimed" him if he joined another team this soon
RANKS = 15              # depth curve: roster ranks 1..15
SEED = 7


def _norm_cdf(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


# ---------------------------------------------------------------- leverage: what a win was worth each week
def leverage(weeks, playoff_teams, rng):
    """{(team, mp): {playoff, bye, title}} = P(.. | won that week) - P(.. | lost it), from a sim that keeps real
    results before the week and draws that week and the rest from each team's regular-season scoring."""
    reg = weeks[~weeks.playoff & weeks.result.isin(["W", "L", "T"])]
    teams = sorted(reg.team_id.unique())
    ix = {t: i for i, t in enumerate(teams)}
    n = len(teams)
    mu = reg.groupby("team_id").pts.mean().reindex(teams).to_numpy()
    sd = reg.groupby("team_id").pts.std().reindex(teams).fillna(100).to_numpy()
    mps = sorted(reg.mp.unique())
    games = {mp: [(ix[a], ix[int(b)]) for a, b in zip(g.team_id, g.opp_id) if a < b] for mp, g in reg.groupby("mp")}
    real = {(int(r.team_id), int(r.mp)): (r.pts, r.result) for r in reg.itertuples()}
    out = {}
    for k in mps:
        W = np.zeros((SIMS, n))
        PF = np.zeros((SIMS, n))
        wk = np.full((SIMS, n), np.nan)  # this week's result per team (1 win, 0 loss)
        for mp in mps:
            for a, b in games[mp]:
                if mp < k:
                    pa, ra = real[(teams[a], mp)]
                    pb, _ = real[(teams[b], mp)]
                    W[:, a] += 1 if ra == "W" else 0.5 if ra == "T" else 0
                    W[:, b] += 1 if ra == "L" else 0.5 if ra == "T" else 0
                    PF[:, a] += pa
                    PF[:, b] += pb
                    continue
                xa = rng.normal(mu[a], sd[a], SIMS)
                xb = rng.normal(mu[b], sd[b], SIMS)
                aw = xa > xb
                W[:, a] += aw
                W[:, b] += ~aw
                PF[:, a] += xa
                PF[:, b] += xb
                if mp == k:
                    wk[:, a] = aw
                    wk[:, b] = ~aw
        # rank by wins, then points for
        key = W * 1e6 + PF
        order = np.argsort(-key, axis=1)
        seed = np.empty_like(order)
        seed[np.arange(SIMS)[:, None], order] = np.arange(n)[None, :]
        made = seed < playoff_teams
        bye = seed < 2
        champ = _bracket(order, mu, sd, playoff_teams, rng)
        for t, i in ix.items():
            won = wk[:, i] == 1
            lost = wk[:, i] == 0
            if won.sum() < 50 or lost.sum() < 50:
                continue
            out[(t, int(k))] = {
                "playoff": float(made[won, i].mean() - made[lost, i].mean()),
                "bye": float(bye[won, i].mean() - bye[lost, i].mean()),
                "title": float(champ[won, i].mean() - champ[lost, i].mean()),
                "p_playoff": float(made[:, i].mean()),
            }
    return out


def _bracket(order, mu, sd, playoff_teams, rng):
    """Champion indicator per sim and team: top 2 get byes, 3v6 and 4v5, then semis and a final (one week each)."""
    sims, n = order.shape
    champ = np.zeros((sims, n), bool)
    rows = np.arange(sims)

    def play(a, b):
        xa = rng.normal(mu[a], sd[a])
        xb = rng.normal(mu[b], sd[b])
        return np.where(xa > xb, a, b)

    s = [order[:, i] for i in range(min(playoff_teams, n))]
    if len(s) >= 6:
        w1, w2 = play(s[2], s[5]), play(s[3], s[4])
        f1, f2 = play(s[0], w2), play(s[1], w1)
    else:
        f1, f2 = play(s[0], s[3]) if len(s) >= 4 else s[0], play(s[1], s[2]) if len(s) >= 4 else s[1]
    champ[rows, play(f1, f2)] = True
    return champ


def _final_seeds(reg, flip=None):
    """Seed per team from final regular-season standings (wins, then points for); flip=(team, opp) adds a win to
    team and a loss to opp."""
    w = reg.assign(win=(reg.result == "W") + 0.5 * (reg.result == "T")).groupby("team_id").agg(w=("win", "sum"), pf=("pts", "sum"))
    if flip:
        t, o = flip
        w.loc[t, "w"] += 1
        w.loc[o, "w"] -= 1
    w = w.sort_values(["w", "pf"], ascending=False)
    return {int(t): i for i, t in enumerate(w.index)}


# ---------------------------------------------------------------- per season
def season_study(season, rng):
    path = SITE / f"season_{season}.json"
    if not path.exists():
        return None
    sj = json.loads(path.read_text(encoding="utf-8"))
    weeks = pd.DataFrame(sj["weeks"])
    if weeks.empty:
        return None
    pt = int(sj.get("playoff_teams") or 6)
    t = load_season(season)
    m = t["matchups"]
    ppw = draft.points_per_win(m)
    reg = weeks[~weeks.playoff & weeks.result.isin(["W", "L", "T"])]
    if not ppw or reg.empty:
        return None
    sigma = ppw / math.sqrt(2 * math.pi)
    complete = bool(sj.get("complete"))
    # a season in progress would be simulated as if it ended this week, so its leverage is left out
    lev = leverage(weeks, pt, rng) if complete else {}
    base_seed = _final_seeds(reg) if complete else None

    # ---- missed chances: losses where filling the unused cap games with a waiver-level player covers the margin
    missed = []
    for r in reg.itertuples():
        if r.result != "L" or not r.counts:
            continue
        unused = int(r.unused_games or 0)
        if unused <= 0:
            continue
        repl = float(r.repl or 0)
        gain = unused * repl
        flip = gain > -float(r.margin)
        lv = lev.get((int(r.team_id), int(r.mp)), {})
        row = {"mp": int(r.mp), "matchup_id": int(r.matchup_id), "team_id": int(r.team_id), "opp_id": int(r.opp_id), "margin": float(r.margin),
               "unused": unused, "deficit": int(r.cap_deficit or 0), "repl": round(repl, 1), "gain": round(gain, 1),
               "flip": bool(flip), "cause": "games" if int(r.cap_deficit or 0) > 0 else "lineup", "stake_playoff": round(lv.get("playoff", 0), 4), "stake_title": round(lv.get("title", 0), 4),
               "stake_bye": round(lv.get("bye", 0), 4), "changed": None}
        if flip and complete:
            s2 = _final_seeds(reg, (int(r.team_id), int(r.opp_id)))
            b, a = base_seed[int(r.team_id)], s2[int(r.team_id)]
            if b >= pt > a:
                row["changed"] = "made playoffs"
            elif b >= 2 > a:
                row["changed"] = "got a bye"
            elif a < b:
                row["changed"] = f"seed {b + 1} → {a + 1}"
        missed.append(row)

    # ---- depth curve: rank each team-week's roster (IR aside) by the player's season FP/game; share of his
    # games that counted toward the cap
    daily = t["daily"]
    logs = nba_logs.load(season)
    fpg = {}
    for aid, a in logs.items():
        g = [fp for _, _, _, mins, fp in a["games"] if mins]
        if g:
            fpg[int(aid)] = sum(g) / len(g)
    counts_of = {(int(x.team_id), int(x.mp)): bool(x.counts) for x in add_effort(t)["matchups"].itertuples()}
    playoff_mp = set(int(x) for x in m[m.playoff].mp.unique())
    d = daily[~daily.mp.isin(playoff_mp) & (daily.slot != 13)]
    d = d[[counts_of.get((int(a), int(b)), False) for a, b in zip(d.team_id, d.mp)]]
    depth = np.zeros((RANKS, 2))
    team_depth = {}
    for (tid, mp), g in d.groupby(["team_id", "mp"]):
        players = g.groupby("player_id").agg(gp=("gp", "sum"), cnt=("counted", lambda x: 0))
        cg = g[g.counted].groupby("player_id").gp.sum()
        players["cnt"] = cg.reindex(players.index).fillna(0)
        players["f"] = [fpg.get(int(p), 0) for p in players.index]
        players = players.sort_values("f", ascending=False)
        td = team_depth.setdefault(int(tid), np.zeros((RANKS, 2)))
        for i, (gp, cnt) in enumerate(zip(players.gp, players.cnt)):
            if i >= RANKS:
                break
            depth[i] += (cnt, gp)
            td[i] += (cnt, gp)
    share = lambda a: [round(c / g, 3) if g else None for c, g in a]  # noqa: E731

    # ---- where a dropped player would rank among free agents that day (trailing 30-day FP/g, 2+ games):
    # the wire gets thinner as rosters grow (2027 added a 14th spot), so claims depend on this more than FP/g
    from bisect import bisect_left
    from datetime import date as _date, timedelta
    arr = {}
    for aid, a in logs.items():
        g = sorted((day, fp) for _, day, _, mins, fp in a["games"] if mins)
        if g:
            arr[int(aid)] = ([x[0] for x in g], np.concatenate([[0.0], np.cumsum([x[1] for x in g])]))

    def trail(aid, d0, d30):
        x = arr.get(aid)
        if not x:
            return None
        i, j = bisect_left(x[0], d30), bisect_left(x[0], d0)
        return (x[1][j] - x[1][i]) / (j - i) if j - i >= 2 else None

    rostered = {sp: set(g.player_id.astype(int)) for sp, g in daily.groupby("sp")}
    wire_cache = {}

    def fa_rank(aid, sp_last, d0):
        if sp_last not in wire_cache:
            d30 = (_date.fromisoformat(d0) - timedelta(days=30)).isoformat()
            ros = rostered.get(sp_last, set())
            wire_cache[sp_last] = (d30, sorted((v for p in arr if p not in ros for v in [trail(p, d0, d30)] if v is not None), reverse=True))
        d30, wire = wire_cache[sp_last]
        f = trail(aid, d0, d30)
        return None if f is None else (1 + sum(1 for v in wire if v > f), f, f - (wire[0] if wire else 0.0))

    # ---- drops: stints that ended mid-season without going straight to another team
    cal = t["calendar"]
    dates = dict(zip(cal.sp, cal.date))
    reg_sps = cal[~cal.mp.isin(playoff_mp)].sp
    sp_end = int(min(daily.sp.max(), reg_sps.max()))
    st = draft.stints(daily)
    names = dict(zip(daily.player_id, daily.name))
    repl_season = draft.replacement(season, dates[int(daily.sp.min())].isoformat(), dates[sp_end].isoformat(), 8 * 13) or 25.0
    curve = [c / g if g else 0 for c, g in depth]
    drops = []
    for r in st[st["last"] < sp_end].itertuples():
        nxt = st[(st.player_id == r.player_id) & (st["first"] > r.last)].sort_values("first")
        if len(nxt) and int(nxt.iloc[0]["first"]) == r.last + 1 and int(nxt.iloc[0].team_id) != int(r.team_id):
            continue  # traded
        dsp = int(r.last) + 1
        if dsp not in dates:
            continue
        back = nxt[nxt.team_id == r.team_id]
        back_sp = int(back.iloc[0]["first"]) if len(back) else None
        # the cost runs until he's back on the team (a quick re-add costs only the days he was gone)
        end_sp = min(sp_end, back_sp - 1) if back_sp else sp_end
        if end_sp < dsp:
            end_sp = dsp
        d0, d1 = dates[dsp].isoformat(), dates[end_sp].isoformat()
        g = [fp for _, day, _, mins, fp in (logs.get(str(r.player_id)) or {}).get("games", []) if d0 <= day <= d1 and mins]
        gp_after, fp_after = len(g), float(sum(g))
        f_after = fp_after / gp_after if gp_after else 0.0
        # where he'd have ranked on the roster he left (by rest-of-season FP/g), and that rank's counted share
        mates = daily[(daily.team_id == r.team_id) & (daily.sp == r.last) & (daily.slot != 13)].player_id.unique()
        rest = []
        for p in mates:
            gg = [fp for _, day, _, mins, fp in (logs.get(str(p)) or {}).get("games", []) if d0 <= day <= d1 and mins]
            rest.append(sum(gg) / len(gg) if gg else 0.0)
        rank = 1 + sum(x > f_after for x, p in zip(rest, mates) if p != r.player_id)
        cshare = curve[min(rank, RANKS) - 1]
        par_after = fp_after - repl_season * gp_after
        lost = max(0.0, par_after) * cshare
        # rival claim within a week of clearing waivers; same team re-adding him later
        claim = nxt[(nxt.team_id != r.team_id) & (nxt["first"] <= r.last + CLAIM_DAYS)]
        rival, rival_gain = None, 0.0
        if len(claim):
            c = claim.iloc[0]
            rival = int(c.team_id)
            x = daily[(daily.player_id == r.player_id) & (daily.team_id == rival) & (daily.sp >= c["first"]) & (daily.sp <= min(c["last"], sp_end)) & daily.counted]
            rival_gain = float(x.pts.sum()) - repl_season * float(x.gp.sum())
        readd = back_sp is not None
        readd_days = (back_sp - dsp) if back_sp else None
        # how much he'd counted for this team before the drop
        mine = daily[(daily.player_id == r.player_id) & (daily.team_id == r.team_id) & (daily.sp >= r.first) & (daily.sp <= r.last)]
        fr = fa_rank(int(r.player_id), int(r.last), d0)
        # did he play in the claim window? (a hurt player tops the wire on old games but nobody wants him)
        dwin = (_date.fromisoformat(d0) + timedelta(days=CLAIM_DAYS)).isoformat()
        gp_next = sum(1 for _, day, _, mins, _ in (logs.get(str(r.player_id)) or {}).get("games", []) if d0 <= day <= dwin and mins)
        drops.append({"team_id": int(r.team_id), "player_id": int(r.player_id), "name": names.get(r.player_id),
                      "fa_rank": fr[0] if fr else None, "fpg_before": round(fr[1], 1) if fr else None, "gp_next": gp_next, "fa_gap": round(fr[2], 1) if fr else None,
                      "date": d0, "mp": int(cal.set_index("sp").mp.get(dsp, 0)),
                      "gp_after": gp_after, "fpg_after": round(f_after, 1), "par_after": round(par_after, 1),
                      "rank": int(rank), "count_share": round(cshare, 3), "lost": round(lost, 1),
                      "rival": rival, "rival_gain": round(rival_gain, 1), "readd": readd, "readd_days": readd_days,
                      "gp_before": int(mine.gp.sum()), "counted_before": int(mine[mine.counted].gp.sum())})
    teams = {str(int(x.team_id)): {"name": x.name, "owner_id": x.owner_id} for x in t["teams"].itertuples()}
    lev_rows = [{"team_id": k[0], "mp": k[1], **{a: round(b, 4) for a, b in v.items()}} for k, v in lev.items()]
    return {"season": season, "complete": complete, "ppw": round(ppw, 1), "sigma": round(sigma, 1), "repl": round(repl_season, 1),
            "weeks": int(reg.mp.nunique()), "losses": int((reg.result == "L").sum()), "playoff_teams": pt,
            "missed": missed, "drops": drops, "depth": share(depth), "depth_n": [int(g) for _, g in depth],
            "team_depth": {str(k): share(v) for k, v in team_depth.items()}, "leverage": lev_rows, "teams": teams}


# ---------------------------------------------------------------- break-even
def breakeven(ppw):
    """This-week points needed to justify losing L future counted points, by your win chance before the move
    (a favorite at 70% needs about what an underdog at 30% does), when this week's win is worth `mult` times an
    average future week's."""
    from statistics import NormalDist
    sigma = ppw / math.sqrt(2 * math.pi)
    nd = NormalDist()
    rows = []
    for L in (25, 50, 100, 200, 400):
        need_wins = L / ppw
        row = {"lost": L, "wins": round(need_wins, 3), "cells": []}
        for p in (0.5, 0.3, 0.15, 0.05):
            margin = sigma * nd.inv_cdf(p)
            for mult in (0.5, 1.0, 2.0):
                target = need_wins / mult
                G = next((g for g in range(0, 1001, 5) if _norm_cdf((margin + g) / sigma) - p >= target), None)
                row["cells"].append({"p": p, "mult": mult, "need": G})
        rows.append(row)
    return rows


def summarize(r):
    """Compact per-season numbers for the page (the full lists stay out of the site file)."""
    D, M, L = r.pop("drops"), r["missed"], r.pop("leverage")
    lost = sorted(x["lost"] for x in D)
    claimed = [x for x in D if x["rival"] is not None]
    r["drop_sum"] = {
        "n": len(D), "mean": round(float(np.mean(lost)), 1) if lost else 0, "median": lost[len(lost) // 2] if lost else 0,
        "p90": lost[int(len(lost) * 0.9)] if lost else 0, "big": sum(x >= 100 for x in lost), "zero": sum(x <= 0 for x in lost),
        "quick_readd": sum(1 for x in D if x["readd_days"] is not None and x["readd_days"] <= CLAIM_DAYS),
        "claimed": len(claimed), "rival_gain": round(float(np.median([x["rival_gain"] for x in claimed])), 1) if claimed else 0,
        "rival_big": sum(x["rival_gain"] >= 100 for x in claimed),
    }
    r["drop_top"] = sorted(D, key=lambda x: -x["lost"])[:10]
    phase = lambda mp, n: "early" if mp <= n / 3 else "mid" if mp <= 2 * n / 3 else "late"  # noqa: E731
    lv = {}
    for x in L:
        k = phase(x["mp"], r["weeks"])
        b = "bubble" if 0.2 <= x["p_playoff"] <= 0.8 else "settled"
        for key in (k, b, "all"):
            a = lv.setdefault(key, {"playoff": [], "title": [], "bye": []})
            for f in ("playoff", "title", "bye"):
                a[f].append(x[f])
    r["leverage"] = None if not L else {k: {f: round(float(np.mean(v)), 4) for f, v in a.items()} | {"n": len(a["playoff"])} for k, a in lv.items()}
    r["missed_sum"] = {"n": len(M), "flip": sum(x["flip"] for x in M), "flip_games": sum(x["flip"] and x["cause"] == "games" for x in M),
                       "changed": sum(bool(x["changed"]) for x in M)}
    return r


CLAIM_BUCKETS = (0, 20, 25, 30, 35, 99)
# claims by how his FP/g compares with the best free agent's that day (gap, FP/g)
WIRE_BUCKETS = ((0, 99, "better than anyone on the wire"), (-5, 0, "within 5 FP/g of the wire's best"), (-99, -5, "well below the wire's best"))
REGAP_DAYS = 3          # an unclaimed drop clears waivers and can be re-added about this many days later


def build():
    rng = np.random.default_rng(SEED)
    seasons, all_drops, latest = {}, [], None
    for s in cached_seasons():
        try:
            r = season_study(s, rng)
        except Exception as e:  # noqa: BLE001
            import traceback
            traceback.print_exc()
            print(f"stream {s} skipped: {e}")
            continue
        if r:
            all_drops += [dict(x, season=s) for x in r["drops"]]
            latest = s
            seasons[str(s)] = summarize(r)
            print(f"stream {s}: missed {r['missed_sum']}; drops {r['drop_sum']}; lev {(r['leverage'] or {}).get('all')}")
    ppw = float(np.median([v["ppw"] for v in seasons.values()])) if seasons else 600.0
    # league depth curve (every season, weighted by games) and how often a dropped player was claimed by a
    # rival within a week of clearing waivers, by how good he turned out (FP/g after the drop)
    c, g = np.zeros(RANKS), np.zeros(RANKS)
    for v in seasons.values():
        for i, (x, n) in enumerate(zip(v["depth"], v["depth_n"])):
            if x is not None:
                c[i] += x * n
                g[i] += n
    curve = [round(float(a / b), 3) if b else None for a, b in zip(c, g)]
    claims = []
    for lo, hi in zip(CLAIM_BUCKETS, CLAIM_BUCKETS[1:]):
        d = [x for x in all_drops if lo <= x["fpg_after"] < hi and x["gp_after"] >= 3]
        claims.append({"lo": lo, "hi": hi, "n": len(d), "rate": round(sum(x["rival"] is not None for x in d) / len(d), 3) if d else None})
    print(f"stream: curve {curve}; claim rates {[(c_['lo'], c_['rate']) for c_ in claims]}")

    def wire_rates(D):
        out = []
        for lo, hi, label in WIRE_BUCKETS:
            # only players who were playing (a hurt player tops the wire on old games but nobody wants him)
            d = [x for x in D if x.get("fa_gap") is not None and lo <= x["fa_gap"] < hi and x.get("gp_next", 0) >= 2]
            un = [x for x in d if x["rival"] is None]
            out.append({"lo": lo, "hi": hi, "label": label, "n": len(d),
                        "rate": round(sum(x["rival"] is not None for x in d) / len(d), 3) if d else None,
                        "readd": round(sum(1 for x in un if x["readd_days"] is not None and x["readd_days"] <= CLAIM_DAYS) / len(un), 3) if un else None})
        return out
    wire = {"all": wire_rates(all_drops), "latest": wire_rates([x for x in all_drops if x["season"] == latest]), "latest_season": latest}
    print(f"stream: claim by wire rank, all {[(w['label'], w['rate'], w['n']) for w in wire['all']]}; "
          f"{latest} {[(w['label'], w['rate'], w['n']) for w in wire['latest']]}")
    OUT.write_text(json.dumps({"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "ppw": round(ppw, 1),
                               "curve": curve, "claims": claims, "wire": wire,
                               "breakeven": breakeven(ppw), "seasons": seasons}, separators=(",", ":"), default=lambda x: x.item() if hasattr(x, "item") else str(x)), encoding="utf-8")


# ---------------------------------------------------------------- live: this week's stream-or-keep verdict
LIVE_OUT = ROOT / "site" / "data" / "stream_live.json"
STREAM_AVAIL = 0.9      # a streamer's assumed chance to play each future game (no injury history needed)
CLOSE = {"playoff": 0.01, "title": 0.0025}   # |net| under this = coin flip


def live(lineup_teams, matchups, rteams, ctx, lt, pool, weeks_left, mp, plan_mp=None):
    """For each team: the best add/drop now, a second move, if-then plans for players who may sit, and a keep verdict
    for every healthy player. Each move is judged on
         gain  = change in this week's win chance x what a win is worth now (odds.json stakes)
         cost  = the points he'd still count for you, as odds through the team's sensitivity (rosters.json): in full
                 if a rival claims him, only a few days' worth if nobody does (you re-add him after waivers)
         rival = chance a rival claims him (league history by how he compares with the best free agent, weighted to
                 this season's 14-man rosters) x what he'd add to the likeliest claimant, through that team's effect
                 on yours (sens_on)"""
    study = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    curve = [x for x in (study.get("curve") or []) if x is not None] or [0.95] * 9 + [0.8] * 6
    share = lambda rank: curve[min(max(rank, 1), len(curve)) - 1]  # noqa: E731
    wire = study.get("wire") or {}

    def claim_rate(gap):
        """Blend this season's rate (14-man rosters, thinner wire) with all seasons', trusting this season more as
        its sample grows: (n_now*r_now + 20*r_all) / (n_now + 20)."""
        def pick(rows):
            return next((w for w in rows or [] if w["lo"] <= gap < w["hi"]), None)
        a, b = pick(wire.get("all")), pick(wire.get("latest"))
        r_all = a["rate"] if a and a["rate"] is not None else 0.3
        if not b or not b["n"] or b["rate"] is None:
            return r_all
        return (b["n"] * b["rate"] + 20 * r_all) / (b["n"] + 20)

    odds_path = SITE / "odds.json"
    odds = {int(t["team_id"]): t for t in json.loads(odds_path.read_text(encoding="utf-8")).get("teams", [])} if odds_path.exists() else {}
    reg_weeks = [m for m in ctx.later if m not in ctx.rounds]
    future_sps = [sp for m in reg_weeks for sp in range(int(ctx.caps.loc[m].sp_start), int(ctx.caps.loc[m].sp_end) + 1)]
    n_weeks = max(len(reg_weeks), 1)

    def gpw_of(pro):
        return len([sp for sp in future_sps if pro in ctx.games.get(sp, ())]) / n_weeks if pro is not None else 3.4

    # the best healthy free agent right now: the bar a dropped player is measured against
    rostered = {int(r["id"]) for t in rteams.values() for r in t["players"]}
    def free_ok(aid):
        if int(aid) in rostered:
            return False
        p = pool.get(aid) or pool.get(int(aid)) or {}
        return not p or (p.get("on_team", 0) == 0 and p.get("inj") not in ("OUT", "INJURY_RESERVE", "SUSPENSION"))
    fa = sorted(((float((v or {}).get("ros") or 0), aid) for aid, v in lt.items() if free_ok(aid)), reverse=True)
    # the bar: the 3rd-best healthy free agent, a level you can count on finding (one hot pickup gets claimed)
    BAR = 3
    best_fa = fa[min(BAR, len(fa)) - 1][0] if fa else 0.0
    # a free agent misses games like anyone: the typical rostered player's availability, not a healthy-guy guess
    avails = sorted(float(r["avail"]) for t in rteams.values() for r in t["players"] if r.get("slot") != 13 and r.get("avail"))
    fa_avail = avails[len(avails) // 2] if avails else STREAM_AVAIL
    bar_id = fa[min(BAR, len(fa)) - 1][1] if fa else None
    best_pro = (pool.get(bar_id) or {}).get("pro") if fa else None

    side = {}
    for m in matchups:
        for a, b in ((m["home"], m["away"]), (m["away"], m["home"])):
            side[int(a["team_id"])] = (a, b)

    def sd(x):
        return max((x["p90"] - x["p10"]) / 2.5631, 1.0)

    out = {}
    for tid_s, L in lineup_teams.items():
        tid = int(tid_s)
        rt = rteams.get(tid_s)
        if not rt or tid not in side:
            continue
        me, opp = side[tid]
        sigma = math.hypot(sd(me), sd(opp))
        margin = me["proj"] - opp["proj"]
        p0 = _norm_cdf(margin / sigma)
        o = odds.get(tid) or {}
        st = o.get("stakes") or {}
        per_win = {k: (st[f"{k}_w"] - st[f"{k}_l"]) if st.get(f"{k}_w") is not None and st.get(f"{k}_l") is not None else 0.0
                   for k in ("playoff", "title")}
        primary = "playoff" if 0.03 < (o.get("playoff") or 0) < 0.97 else "title"
        roster = sorted(rt["players"], key=lambda r: -r["ros"])
        healthy = [r for r in roster if r.get("slot") != 13]
        rank_of = {r["id"]: i + 1 for i, r in enumerate(healthy)}
        sens = rt.get("sens") or {}

        def weekly(r, rank):
            return share(rank) * r["gpw"] * r["avail"] * r["ros"]

        others = []
        for o_s, ot in rteams.items():
            if o_s == tid_s:
                continue
            oh = sorted([r for r in ot["players"] if r.get("slot") != 13], key=lambda r: -r["ros"])
            if oh:
                others.append((oh[-1]["ros"], o_s, oh))

        def drop_cost(d, repl):
            """What losing d costs, with repl (a row: ros/gpw/avail) taking his roster spot."""
            rank = rank_of.get(d["id"], len(healthy))
            loss_pw = weekly(d, rank) - weekly(repl, rank)
            gap = d["ros"] - best_fa
            pc = claim_rate(gap)
            # claimed: gone for good; not claimed: back after waivers, a few days' worth
            eff_pw = pc * loss_pw + (1 - pc) * loss_pw * min(1.0, REGAP_DAYS / 7) / n_weeks
            cost = {k: -eff_pw / 10.0 * (sens.get(k) or 0.0) for k in ("playoff", "title")}
            rival = {"playoff": 0.0, "title": 0.0}
            claimant, rival_pw = None, 0.0
            if others:
                worst, o_s, oh = min(others)
                if d["ros"] > worst:
                    r_rank = 1 + sum(r["ros"] > d["ros"] for r in oh)
                    rival_pw = max(0.0, weekly(d, r_rank) - weekly(oh[-1], r_rank))
                    claimant = int(o_s)
                    on_me = (rteams[o_s].get("sens_on") or {}).get(tid_s) or {}
                    rival = {k: pc * rival_pw / 10.0 * (on_me.get(k) or 0.0) for k in ("playoff", "title")}
            return {"rank": rank, "share": round(share(rank), 3), "loss_pw": round(loss_pw, 1), "loss_total": round(loss_pw * len(reg_weeks), 1),
                    "gap": round(gap, 1), "claim": round(pc, 3), "claimant": claimant, "rival_pw": round(rival_pw, 1),
                    "cost": cost, "rival": rival}

        def judge(pk, base_margin, ir_move=False):
            """One add/drop on top of base_margin (this week's projected margin before it)."""
            d = next((r for r in roster if r["id"] == pk["drop"]["id"]), None)
            a_id = pk["add"]["id"]
            a_ros = float((lt.get(a_id) or {}).get("ros") or (pool.get(a_id) or {}).get("fpg") or 0.0)
            a_row = {"ros": a_ros, "gpw": gpw_of((pool.get(a_id) or {}).get("pro")), "avail": fa_avail}
            if d is None:  # the streamer you just added: dropping him costs his edge over the next free agent only
                d = {"id": pk["drop"]["id"], "ros": a_ros, "gpw": 3.4, "avail": fa_avail, "inj": None}
            q0 = _norm_cdf(base_margin / sigma)
            q1 = _norm_cdf((base_margin + pk["gain"]) / sigma)
            gain = {k: (q1 - q0) * v for k, v in per_win.items()}
            if ir_move:
                c = {"rank": rank_of.get(d["id"]), "share": 0, "loss_pw": 0.0, "loss_total": 0.0, "gap": 0, "claim": 0.0, "claimant": None,
                     "rival_pw": 0.0, "cost": {"playoff": 0.0, "title": 0.0}, "rival": {"playoff": 0.0, "title": 0.0}}
            else:
                c = drop_cost(d, a_row)
            net = {k: gain[k] + c["cost"][k] + c["rival"][k] for k in ("playoff", "title")}
            v = net[primary]
            verdict = ("Free add" if ir_move else "Coin flip" if abs(v) < CLOSE[primary] else "Stream it" if v > 0 else "Keep him")
            return {"add": pk["add"], "drop": pk["drop"], "ir_move": ir_move, "drop_inj": d.get("inj"), "gain_pts": pk["gain"],
                    "add_games": pk.get("add_games"), "drop_games": pk.get("drop_games"), "p0": round(q0, 4), "p1": round(q1, 4),
                    "add_ros": round(a_ros, 1), "drop_ros": d["ros"], "drop_rank": c["rank"], "drop_share": c["share"],
                    "loss_pw": c["loss_pw"], "loss_total": c["loss_total"], "gap": c["gap"], "claim": c["claim"], "claimant": c["claimant"],
                    "rival_pw": c["rival_pw"], "gain": _r4(gain), "cost": _r4(c["cost"]), "rival": _r4(c["rival"]), "net": _r4(net),
                    "verdict": verdict}

        pairs = [judge(pk, margin, bool(pk.get("ir_move"))) for pk in L.get("pickups") or []]
        pairs.sort(key=lambda x: (not x["ir_move"], -x["net"][primary]))  # a free IR add beats any drop
        seen = set()  # one row per player you'd add: his best drop
        pairs = [x for x in pairs if not (x["add"]["id"] in seen or seen.add(x["add"]["id"]))]

        # after the best move now: the margin it leaves, a second move, and plans for players who may sit
        now = L.get("now_move")
        now_gain = next((pk["gain"] for pk in L.get("pickups") or [] if now and pk["add"]["id"] == now["add"]["id"]
                         and pk["drop"]["id"] == now["drop"]["id"]), 0.0)
        m_after = margin + now_gain
        second = sorted([judge(pk, m_after) for pk in L.get("second") or []], key=lambda x: -x["net"][primary])
        ifthen = []
        for x in L.get("ifthen") or []:
            m_sat = m_after - x["exp_pts"]
            opts = sorted([judge(pk, m_sat) for pk in x.get("moves") or []], key=lambda y: -y["net"][primary])
            best = opts[0] if opts else None
            v = best["net"][primary] if best else None
            ifthen.append({**{k: x[k] for k in ("player", "date", "p", "exp_pts", "short")},
                           "p_sit": round(_norm_cdf(m_sat / sigma), 4), "move": best,
                           "verdict": "Ride it out" if v is None or v <= -CLOSE[primary] else "Make the move" if v >= CLOSE[primary] else "Coin flip"})

        # keep verdicts: every healthy player vs the best free agent taking his spot
        fa_row = {"ros": best_fa, "gpw": gpw_of(best_pro), "avail": fa_avail}
        keep = []
        for r in healthy:
            c = drop_cost(r, fa_row)
            # points a stream must add this week, in a close week (a point now ~ a point later), to make up for it:
            # the long-run cost in odds turned back into points through the team's sensitivity (+10 pts a week, every
            # week left), so it doesn't depend on whether this particular week is close
            kk = primary if (sens.get(primary) or 0) > 1e-4 else ("title" if primary == "playoff" else "playoff")
            loss_odds = -(c["cost"][kk] + c["rival"][kk])
            need = loss_odds / sens[kk] * 10.0 * n_weeks if (sens.get(kk) or 0) > 1e-4 else None
            # stream = no better per game than the best free agent (replaceable); hurt = expected to miss much of the
            # rest of the way; keep = a stream can't realistically add enough this week (60+ pts ~ 2 extra games)
            if r["avail"] < 0.55 and r.get("inj") in ("OUT", "INJURY_RESERVE"):
                tag = "hurt"
            elif need is not None and ((c["gap"] <= 1.0 and need < 30) or (c["gap"] <= 3.0 and need < 15)):
                tag = "stream"
            elif need is None or need >= 60:
                tag = "keep"
            else:
                tag = "close"
            why = None
            keep.append({"id": r["id"], "name": r["name"], "ros": r["ros"], "rank": c["rank"], "share": c["share"],
                         "counted_pw": round(weekly(r, c["rank"]), 1), "loss_pw": c["loss_pw"], "loss_total": c["loss_total"],
                         "gap": c["gap"], "claim": c["claim"], "need": None if need is None else round(max(0.0, need)),
                         "cost": _r4(c["cost"]), "rival": _r4(c["rival"]), "tag": tag, "why": why, "gpw": r["gpw"], "avail": r["avail"],
                         "inj": r.get("inj")})
        out[tid_s] = {"p0": round(p0, 4), "margin": round(margin, 1), "sigma": round(sigma, 1), "primary": primary,
                      "playoff": o.get("playoff"), "title": o.get("title"), "per_win": _r4(per_win),
                      "decided": not st, "rem_cap": L.get("rem_cap"), "why_none": L.get("why_none"), "ir_open": L.get("ir_open", 0),
                      "short_now": L.get("short_now"), "short_after": L.get("short_after"),
                      "pairs": pairs[:3], "second": second[0] if second else None, "ifthen": ifthen, "depth": keep}
    LIVE_OUT.write_text(json.dumps({"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "mp": int(mp),
                                    "plan_mp": int(plan_mp) if plan_mp else None, "bye": bool(plan_mp),
                                    "weeks_left": len(reg_weeks), "best_fa": round(best_fa, 1), "best_fa_id": bar_id, "wire_top": [{"id": a, "ros": round(r, 1)} for r, a in fa[:5]],
                                    "wire": wire, "teams": out}, separators=(",", ":"),
                                   default=lambda x: x.item() if hasattr(x, "item") else str(x)), encoding="utf-8")
    print("stream live: " + ", ".join(
        f"{k}: {v['pairs'][0]['verdict'] if v['pairs'] else 'none'}"
        + "".join(f"; if {x['player']['name']} sits: {x['verdict']}" for x in v["ifthen"])
        + f"; tags {sum(r['tag'] == 'stream' for r in v['depth'])}s/{sum(r['tag'] == 'close' for r in v['depth'])}c/{sum(r['tag'] == 'keep' for r in v['depth'])}k"
        for k, v in out.items()))


def _r4(d):
    return {k: round(x, 4) for k, x in d.items()}


if __name__ == "__main__":
    build()
