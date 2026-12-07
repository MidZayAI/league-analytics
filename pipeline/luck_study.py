"""History > When luck matters: why the same luck percentile can be worth very different wins.

Reads the season files build.py just wrote (weeks carry luck_w, luck_lev and pct) and writes
site/data/luck_study.json:
  scale    percentile band -> average luck points and wins (same table as history.json luck_scale)
  crowd    how bunched the week's scores were vs how much the luck was worth
  decided  matchups where player luck was bigger than the final margin, league-wide and per franchise
  timely / muted   the weeks whose luck was worth the most more / less than its percentile usually means
  teams    per franchise: player luck in wins vs what its percentiles usually imply ("luck timing")
Franchises are keyed by owner and shown under their latest team name (no member names)."""
import json
from collections import defaultdict

from espn_client import ROOT
from normalize import cached_seasons

SITE = ROOT / "site" / "data"
OUT = SITE / "luck_study.json"
RES = {"W": 1.0, "T": 0.5, "L": 0.0}


def _ok(v):
    return v is not None and v == v


def build(scale, mu):
    seasons = [s for s in cached_seasons() if (SITE / f"season_{s}.json").exists()]
    rows, latest = [], {}
    for s in seasons:
        S = json.loads((SITE / f"season_{s}.json").read_text(encoding="utf-8"))
        names = {t["team_id"]: t["name"] for t in S["teams"]}
        for t in S["teams"]:
            latest[t["owner_id"]] = (s, t["name"])
        W = [w for w in S["weeks"] if w.get("result") in RES and not w.get("playoff") and _ok(w.get("luck_w"))
             and _ok(w.get("availability")) and _ok(w.get("perf2")) and w.get("gp")]
        by = defaultdict(list)
        for w in W:
            by[w["mp"]].append(w)
        for w in W:
            others = [o["pts"] for o in by[w["mp"]] if o["team_id"] != w["team_id"]]
            lc = float(w["availability"]) + float(w["perf2"]) - mu * float(w["gp"])
            margin = float(w["pts"]) - float(w["opp_pts"])
            p = (w.get("pct") or {}).get("luck")
            rows.append({
                "season": s, "mp": w["mp"], "matchup_id": w.get("matchup_id"), "owner": w.get("owner_id"),
                "name": names.get(w["team_id"]), "pts": round(float(w["pts"]), 1), "p": p,
                "w": float(w["luck_w"]), "lev": w.get("luck_lev"), "luck_pts": round(lc, 1),
                "near60": sum(abs(o - w["pts"]) < 60 for o in others),
                "near40": sum(abs(o - w["pts"]) < 40 for o in others),
                "gap": round(min((abs(o - w["pts"]) for o in others), default=0), 1),
                "won_luck": w["result"] == "W" and 0 < margin < lc,
                "lost_luck": w["result"] == "L" and lc < margin < 0,
            })
    if not rows:
        return
    cur = max(seasons)

    crowd = []
    for k in range(0, 8):
        g = [r for r in rows if min(r["near60"], 5) == k]
        if g:
            crowd.append({"near": k, "label": f"{k}+" if k == 5 else str(k), "n": len(g),
                          "w": round(sum(abs(r["w"]) for r in g) / len(g), 3),
                          "pts": round(sum(abs(r["luck_pts"]) for r in g) / len(g), 1)})
        if k == 5:
            break

    def per_owner(rs):
        o = defaultdict(lambda: {"weeks": 0, "won": 0, "lost": 0, "w": 0.0, "usual": 0.0})
        for r in rs:
            x = o[r["owner"]]
            x["weeks"] += 1
            x["won"] += r["won_luck"]
            x["lost"] += r["lost_luck"]
            x["w"] += r["w"]
            if _ok(r["lev"]):
                x["usual"] += r["w"] - r["lev"]
        return o

    allo, curo = per_owner(rows), per_owner([r for r in rows if r["season"] == cur])
    teams = []
    for own, x in allo.items():
        c = curo.get(own)
        teams.append({"owner": own, "name": latest.get(own, (None, "?"))[1], "active": latest.get(own, (0,))[0] == cur,
                      "weeks": x["weeks"], "won": x["won"], "lost": x["lost"], "net": x["won"] - x["lost"],
                      "w": round(x["w"], 2), "usual": round(x["usual"], 2), "timing": round(x["w"] - x["usual"], 2),
                      "cur": {"won": c["won"], "lost": c["lost"], "w": round(c["w"], 2), "timing": round(c["w"] - c["usual"], 2)} if c else None})
    teams.sort(key=lambda t: -t["timing"])

    pick = lambda r: {k: r[k] for k in ("season", "mp", "matchup_id", "name", "pts", "p", "w", "lev", "luck_pts", "near40", "gap")}
    lev_rows = [r for r in rows if _ok(r["lev"])]
    n = len(rows)
    out = {
        "updated": cur, "weeks": n, "mu_pg": round(mu, 2),
        "scale": scale,
        "crowd": crowd,
        "decided": {"won": sum(r["won_luck"] for r in rows), "lost": sum(r["lost_luck"] for r in rows),
                    "share": round(sum(r["won_luck"] or r["lost_luck"] for r in rows) / n, 3)},
        "mismatch": {"timely": sum(r["lev"] >= 0.25 for r in lev_rows), "muted": sum(r["lev"] <= -0.25 for r in lev_rows)},
        "timely": [pick(r) for r in sorted(lev_rows, key=lambda r: -r["lev"])[:8]],
        "muted": [pick(r) for r in sorted(lev_rows, key=lambda r: r["lev"])[:8]],
        "teams": teams,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":"), default=float), encoding="utf-8")
    print(f"luck study: {n} team-weeks, {out['decided']['share']:.0%} decided by player luck, crowd {[c['w'] for c in crowd]}")
