"""Trade offers: every proposal on ESPN since 2021-22, including the ones that never went through.

How ESPN stores an offer (mTransactions2):
  original  TRADE_PROPOSAL, executionType EXECUTE, teamId = proposer, items = players each way
  ending    a second TRADE_PROPOSAL (CANCELED) whose relatedTransactionId is the original; its proposedDate
            is when the offer ended. A TRADE_DECLINE (by the receiver) on the same original = declined;
            CANCELED at the expiration time = ignored until it expired; CANCELED at the same moment another
            trade was accepted = auto-canceled (players moved); otherwise the proposer withdrew it.
  accepted  TRADE_ACCEPT on the original, then TRADE_UPHOLD (processed) or TRADE_VETO.

Per offer:
  value at the time  each player's projection that morning x his remaining regular-season games, above a
                     replacement-level free agent (never below 0: a scrub you'd drop is worth nothing, which
                     also prices the roster spot in 2-for-1s)
  edge               (value the proposer gets - value he gives) / (both); 0 = fair, + = tilted his way
  label              Real offer / Worth a look / Fishing / Lowball / Insulting (or Overpay, the other way)
  seriousness        0-100: fairness, plus whether the talks continued, minus instant no / ignored
  hindsight          what the players actually scored the rest of the season above replacement (regular
                     season + playoff weeks as if on a contender), from the receiver's side
Raw records: data/raw/{season}/offers.json for finished seasons, data/history/offers_{season}.json (merged
each refresh from the last week of scoring periods) for the current one.
"""
from __future__ import annotations

import bisect
import json
import os
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

import draft
import nba_logs
from espn_client import ROOT

CURRENT = int(os.environ.get("SEASON", 2027))
OUT = ROOT / "site" / "data" / "offers.json"
LOOKBACK = 7
INSTANT_MIN, SECOND_THOUGHTS_MIN = 10, 15
THREAD_DAYS = 3
BASE = 1.0       # value above a replacement free agent: extra bodies in a 2-for-1 are only worth what they beat
                 # the waiver wire by (games-capped league), which prices the roster spot
REVISE_MIN = 30  # a withdrawal followed by a new offer to the same team within this many minutes = revised


def _ms(x):
    return datetime.fromtimestamp(x / 1000, timezone.utc) if x else None


def _et_date(ms):
    return (_ms(ms) - timedelta(hours=5)).date()  # league days run on US Eastern time


# ---------------------------------------------------------------------------------------------- fetch
def _fetch(client, season, sps):
    seen = {}
    for sp in sps:
        d = client.league(season, ["mTransactions2"], scoring_period=sp) or {}
        for tx in d.get("transactions") or []:
            if "TRADE" in (tx.get("type") or ""):
                seen.setdefault(tx["id"], tx)
    return seen


def raw_records(season, t):
    """Every trade-related ESPN transaction of a season, cached."""
    from normalize import RAW
    sps = sorted(int(x) for x in t["calendar"].sp)
    if season != CURRENT:
        path = RAW / str(season) / "offers.json"
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
        from espn_client import ESPNClient
        recs = list(_fetch(ESPNClient(), season, sps).values())
        path.write_text(json.dumps(recs, separators=(",", ":")), encoding="utf-8")
        return recs
    path = ROOT / "data" / "history" / f"offers_{season}.json"
    have = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    try:
        from espn_client import ESPNClient
        today = datetime.now(timezone.utc).date()
        cal = dict(zip(t["calendar"].date, t["calendar"].sp))
        sp_now = max([int(sp) for d, sp in cal.items() if d <= today] or [sps[0]])
        want = sps if not have else [sp for sp in sps if sp_now - LOOKBACK <= sp <= sp_now + 1]
        have.update(_fetch(ESPNClient(), season, want))
    except Exception as e:  # offline: keep what we have
        print(f"offers {season}: fetch failed ({e})")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(have, separators=(",", ":")), encoding="utf-8")
    return list(have.values())


# -------------------------------------------------------------------------------------------- rebuild
def rebuild(recs, live):
    """Original offers with how and when each one ended."""
    by_type = defaultdict(list)
    for r in recs:
        by_type[r.get("type")].append(r)
    props = by_type["TRADE_PROPOSAL"]
    originals = {r["id"]: r for r in props if not r.get("relatedTransactionId")}
    ends = {r["relatedTransactionId"]: r for r in props if r.get("relatedTransactionId")}
    rel = lambda typ: {r["relatedTransactionId"]: r for r in by_type[typ] if r.get("relatedTransactionId")}
    declines, accepts, upholds, vetoes = rel("TRADE_DECLINE"), rel("TRADE_ACCEPT"), rel("TRADE_UPHOLD"), rel("TRADE_VETO")
    accept_times = [r.get("proposedDate") or 0 for r in by_type["TRADE_ACCEPT"]]
    now = datetime.now(timezone.utc).timestamp() * 1000
    out = []
    for oid in set(originals) | set(ends):
        base = originals.get(oid) or ends.get(oid)
        items = [i for i in base.get("items", []) if i.get("type") == "TRADE"]
        if not items:
            continue
        proposer = int(base["teamId"])
        teams = {int(i["fromTeamId"]) for i in items} | {int(i["toTeamId"]) for i in items}
        receivers = sorted(teams - {proposer})
        if not receivers:
            continue
        t0 = originals[oid].get("proposedDate") if oid in originals else None
        known = t0 is not None  # ESPN sometimes drops the original: then only the end time is known
        end, t1, outcome = ends.get(oid), None, None
        if oid in vetoes:
            outcome, t1 = "vetoed", (accepts.get(oid) or vetoes[oid]).get("proposedDate")
        elif oid in accepts or oid in upholds:
            outcome, t1 = "accepted", (accepts.get(oid) or upholds[oid]).get("proposedDate")
        elif oid in declines:
            outcome, t1 = "declined", declines[oid].get("proposedDate")
        elif end:
            t1, exp = end.get("proposedDate"), end.get("expirationDate") or base.get("expirationDate")
            if exp and t1 and abs(t1 - exp) < 120_000:
                outcome = "expired"
            elif t1 and any(abs(t1 - a) < 3000 for a in accept_times):
                outcome = "auto"  # another trade went through: ESPN cancels offers involving those players
            else:
                outcome = "withdrawn"
        else:
            exp = base.get("expirationDate")
            outcome = "pending" if live and exp and exp > now else "expired"
            t1 = exp if outcome == "expired" else None
        if t0 is None:
            t0 = t1
        out.append({"id": oid, "proposer": proposer, "receivers": receivers, "t0": t0, "t1": t1, "outcome": outcome,
                    "mins": round((t1 - t0) / 60000, 1) if known and t1 and t1 >= t0 else None, "known_start": known,
                    "items": [{"pid": int(i["playerId"]), "from": int(i["fromTeamId"]), "to": int(i["toTeamId"])} for i in items]})
    return sorted(out, key=lambda o: o["t0"] or 0)


# ------------------------------------------------------------------------------------- per season
def season_offers(season, t, model):
    daily, cal, m = t["daily"], t["calendar"], t["matchups"]
    if daily.empty:
        return [], {}
    recs = raw_records(season, t)
    offers = rebuild(recs, live=season == CURRENT and not t["complete"])
    ids = {r["id"] for r in recs}
    hidden = Counter(str(r["teamId"]) for r in recs if r.get("type") == "TRADE_DECLINE" and r.get("relatedTransactionId") not in ids)
    if not offers:
        return [], {"hidden": dict(hidden)}
    dates = sorted(zip(cal.date, cal.sp))
    day_list = [d for d, _ in dates]
    caps = t["caps"].set_index("mp")
    reg_mps = sorted(set(int(x) for x in m[~m.playoff].mp))
    po_mps = sorted(set(int(x) for x in m[m.playoff].mp))
    last_reg_sp = int(caps.loc[max(reg_mps)].sp_end) if reg_mps else int(daily.sp.max())
    sp_date = dict(zip(cal.sp, cal.date))
    reg_end = sp_date[last_reg_sp].isoformat()
    sp_end = int(daily.sp.max())
    last_sp = int(caps.sp_end.max())
    last_day = sp_date[sp_end].isoformat()
    po_win = [(sp_date[int(caps.loc[x].sp_start)].isoformat(), sp_date[int(caps.loc[x].sp_end)].isoformat()) for x in po_mps]
    po_win = [(a, b) for a, b in po_win if b <= last_day]
    rostered = int(t["teams"].shape[0]) * int(daily.groupby(["team_id", "sp"]).size().median())
    repl = draft.replacement(season, sp_date[1].isoformat() if 1 in sp_date else day_list[0].isoformat(), reg_end, rostered) or 28.0
    ppw = draft.points_per_win(m) or 600.0
    logs = nba_logs.load(season)
    pro = dict(zip(daily.player_id, daily.pro))
    pname = dict(zip(daily.player_id, daily.name))
    pg = t["pro_games"]
    weeks_of = dict(zip(cal.sp, cal.mp))

    def sp_at(ms):
        d = _et_date(ms)
        i = bisect.bisect_right(day_list, d) - 1
        return int(dates[max(i, 0)][1])

    proj_cache = {}

    def value_at(sp, pids):
        """Projection x remaining games (regular season + playoffs, as if on a contender), above replacement (>= 0)."""
        if sp not in proj_cache:
            proj_cache[sp] = model.raw_state(season, sp)
        est = model.finish(proj_cache[sp], pids)
        out = {}
        for pid in pids:
            g = sum(1 for d in range(sp, last_sp + 1) if pro.get(pid) in pg.get(d, ()))
            e = est.loc[pid]
            out[pid] = {"fpg": round(float(e.mu), 1), "games": g, "v": max(0.0, float((e.mu - BASE * repl) * e.p * g))}
        return out

    def actual_after(pid, day_iso):
        games = (logs.get(str(pid)) or {}).get("games", [])
        reg = sum(fp - repl for _, d, _, mins, fp in games if day_iso <= d <= reg_end and mins)
        po = sum(fp - repl for _, d, _, mins, fp in games if mins and any(a <= d <= b and d >= day_iso for a, b in po_win))
        return max(0.0, reg), max(0.0, po)

    def sat_out(pid, sp):
        """Missed his NBA team's last 3+ scheduled games before this day while rostered."""
        r = daily[(daily.player_id == pid) & (daily.sp < sp)].sort_values("sp")
        sched = [gp == 0 for s_, p_, gp in zip(r.sp, r.pro, r.gp) if p_ in pg.get(int(s_), ())]
        return len(sched) >= 3 and all(sched[-3:])

    for o in offers:
        sp = sp_at(o["t0"]) if o["t0"] else 1
        o["sp"], o["date"] = sp, _et_date(o["t0"]).isoformat() if o["t0"] else None
        pids = [it["pid"] for it in o["items"]]
        val = value_at(sp, pids)
        weeks_left = max(len([x for x in reg_mps + po_mps if x >= weeks_of.get(sp, 1)]), 1)
        day_iso = o["date"] or sp_date[sp].isoformat()
        for it in o["items"]:
            a_reg, a_po = actual_after(it["pid"], day_iso)
            it.update({"name": pname.get(it["pid"]), "fpg": val[it["pid"]]["fpg"], "games": val[it["pid"]]["games"],
                       "v": round(val[it["pid"]]["v"], 1), "after": round(a_reg, 1), "after_po": round(a_po, 1)})
        gets = sum(it["v"] for it in o["items"] if it["to"] == o["proposer"])
        gives = sum(it["v"] for it in o["items"] if it["from"] == o["proposer"])
        o["edge"] = round((gets - gives) / (gets + gives), 3) if gets + gives > 1 else 0.0
        o["stakes_pw"] = round((gets + gives) / 2 / weeks_left, 1)
        o["edge_pw"] = round((gets - gives) / weeks_left, 1)
        o["low_stakes"] = gets + gives < 50
        # hindsight, from the (first) receiver's side
        r = o["receivers"][0]
        net_reg = sum(it["after"] for it in o["items"] if it["to"] == r) - sum(it["after"] for it in o["items"] if it["from"] == r)
        net_po = sum(it["after_po"] for it in o["items"] if it["to"] == r) - sum(it["after_po"] for it in o["items"] if it["from"] == r)
        o["hind"] = {"net": round(net_reg + net_po, 1), "net_po": round(net_po, 1), "wins": round((net_reg + net_po) / ppw, 2),
                     "final": bool(t["complete"])}
        o["injured"] = [it["pid"] for it in o["items"] if it["from"] == o["proposer"] and sat_out(it["pid"], sp)]
    _threads(offers)
    asks = defaultdict(set)
    for o in offers:
        for it in o["items"]:
            if it["to"] == o["proposer"]:
                asks[(o["proposer"], it["pid"])].add(o["thread"])
    for o in offers:
        o["persistent"] = any(len(asks[(o["proposer"], it["pid"])]) >= 3 for it in o["items"] if it["to"] == o["proposer"])
    for o in offers:
        _judge(o, ppw)
    return offers, {"ppw": round(ppw, 1), "repl": round(repl, 1), "hidden": dict(hidden)}


def _threads(offers):
    """Back-and-forth between the same teams: within THREAD_DAYS of the thread's last offer and sharing a player."""
    threads = []
    for o in offers:
        key = frozenset([o["proposer"], *o["receivers"]])
        pids = {it["pid"] for it in o["items"]}
        th = next((th for th in reversed(threads) if th["key"] == key and o["t0"] and th["last"]
                   and (o["t0"] - th["last"]) <= THREAD_DAYS * 86400_000 and th["pids"] & pids), None)
        if th is None:
            th = {"key": key, "id": o["id"], "last": o["t0"], "pids": set(), "n": 0, "prev": None}
            threads.append(th)
            o["move"] = None
        else:
            p = th["prev"]
            gives = lambda x: sum(it["v"] for it in x["items"] if it["from"] == x["proposer"])
            o["move"] = ("Counteroffer" if o["proposer"] != p["proposer"]
                         else "Sweetened" if gives(o) > gives(p) * 1.05 + 1 else "Re-send")
            p["followed"] = True
        th["pids"] |= pids
        th["last"] = max(th["last"] or 0, o["t1"] or o["t0"] or 0)
        th["n"] += 1
        th["prev"] = o
        o["thread"] = th["id"]
    # a quick withdraw-and-resend is a revision, not a change of heart
    for i, o in enumerate(offers):
        if o["outcome"] == "withdrawn" and o["t1"]:
            nxt = next((x for x in offers[i + 1:] if x["thread"] == o["thread"] and x["proposer"] == o["proposer"]
                        and x["t0"] and 0 <= x["t0"] - o["t1"] <= REVISE_MIN * 60000), None)
            if nxt:
                o["outcome"] = "revised"
    sizes = Counter(o["thread"] for o in offers)
    for o in offers:
        o["thread_n"] = sizes[o["thread"]]
        o.setdefault("followed", False)


def _judge(o, ppw):
    e = o["edge"]
    if o["low_stakes"]:
        label = "Low stakes"
    elif e < -0.20:
        label = "Overpay"
    else:
        label = next(lbl for cut, lbl in ((0.10, "Real offer"), (0.20, "Worth a look"), (0.35, "Fishing"), (0.55, "Lowball"), (9, "Insulting")) if e <= cut)
    score = 100 if o["low_stakes"] else 100 - 140 * max(0.0, e - 0.05) - 60 * max(0.0, -e - 0.20)
    tags = []
    if o["followed"]:
        score += 10
    if o["outcome"] == "declined" and o["mins"] is not None and o["mins"] < INSTANT_MIN:
        score -= 10
        tags.append("Instant no")
    if o["outcome"] == "expired":
        score -= 5
        tags.append("Ghosted")
    if o["outcome"] == "withdrawn" and o["mins"] is not None and o["mins"] < SECOND_THOUGHTS_MIN:
        tags.append("Second thoughts")
    if o["outcome"] == "auto":
        tags.append("Players moved")
    if o["persistent"]:
        tags.append("Persistent")
    if o["injured"]:
        tags.append("Injury dump")
    if o["move"]:
        tags.append(o["move"])
    o["label"], o["score"], o["tags"] = label, int(max(0, min(100, round(score)))), tags
    h, n = o["hind"], o["hind"]["net"]
    took = o["outcome"] == "accepted"
    if abs(n) < 0.25 * ppw:
        h["verdict"] = "Wouldn't have mattered" if not took else "About even"
    elif n > 0:
        h["verdict"] = "Got a steal" if took else "Passed on a steal"
    else:
        h["verdict"] = "Got burned" if took else "Dodged a bullet"


# ------------------------------------------------------------------------------------------- build
def build(built, model):
    seasons, teams = {}, {}
    out = []
    for season, b in sorted(built.items()):
        t, rows = b[0], b[2]
        try:
            offers, meta = season_offers(season, t, model)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"offers {season} skipped: {e}")
            continue
        teams[str(season)] = {str(int(r.team_id)): {"name": r.name, "owner_id": r.owner_id} for r in rows.itertuples()}
        for o in offers:
            o["season"] = season
            o["ts"], o["te"] = o["t0"], o["t1"]  # ms: when it was sent / ended (sent = ended if ESPN lost the original)
            for k in ("t0", "t1", "sp", "persistent"):
                o.pop(k, None)
        seasons[str(season)] = {**meta, "n": len(offers), "complete": bool(t["complete"])}
        out += offers
        c = Counter(o["outcome"] for o in offers)
        print(f"offers {season}: {len(offers)} ({dict(c)})")
    OUT.write_text(json.dumps({"updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "seasons": seasons,
                               "teams": teams, "offers": sorted(out, key=lambda o: (o["date"] or "", o["ts"] or 0), reverse=True)},
                              separators=(",", ":"), default=float), encoding="utf-8")


if __name__ == "__main__":
    from normalize import cached_seasons, load_season
    from projections import HistoryModel
    tables = {s: load_season(s) for s in cached_seasons()}
    model = HistoryModel(tables)
    build({s: (tables[s], None, tables[s]["teams"]) for s in tables}, model)
