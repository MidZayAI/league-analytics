"""One-off: rebuild a saved odds state (data/history/odds_state/wNN.json) for a week that ended before odds_why.py
existed, from the rosters, odds and live files in git. Usage: python pipeline/odds_why_seed.py 8
The weekly chance to play wasn't saved then, only its average, so the state is marked as an estimate ("est")."""
import json
import subprocess
import sys

from datetime import datetime, timezone

import odds_why as ow
from espn_client import ROOT


MODEL_SINCE = datetime(2026, 12, 13, 9, 20, tzinfo=timezone.utc)  # the last change to the projection formulas (commit 17aad72a)


def git(*a):
    return subprocess.run(["git", "-C", str(ROOT), *a], capture_output=True, encoding="utf-8", check=True).stdout


def rebuild(mp, pro_ids, at=None):
    """The state at the last refresh whose odds are for week mp (or at commit `at`)."""
    for line in git("log", "--format=%h %cI", *(["-1", at] if at else []), "--", "site/data/odds.json").splitlines():
        h, ts = line.split()
        load = lambda f: json.loads(git("show", f"{h}:site/data/{f}.json"))  # noqa: E731
        odds = load("odds")
        if odds["mp"] != mp:
            continue
        if not git("ls-tree", h, "--", "site/data/rosters.json").strip():
            print(f"week {mp}: rosters weren't saved yet")
            return None
        ros, live = load("rosters")["teams"], load("live")
        inj = {p["id"]: p for p in load("injuries")["players"]}
        P = {}
        for t, v in ros.items():
            for p in v["players"]:
                i = inj.get(p["id"]) or {}
                P[str(p["id"])] = {"n": p["name"], "pro": pro_ids.get(p["pro"], 0), "mu": p["ros"], "p_avg": p["avail"], "p": {}, "full": {},
                                   "mu_w": {}, "st": i.get("status") or p.get("inj"), "ret": i.get("return")}
        cur = None
        if live["mp"] == mp and live["matchups"]:
            cur = {"mp": mp, "d": {str(s["team_id"]): [round(s["proj"], 1), round(max(s["p90"] - s["p10"], 1) / 2.563, 1)]
                                   for m in live["matchups"] for s in (m["home"], m["away"])}}
        st = {"ts": ts, "mp": mp, "ver": ow.model_version() if datetime.fromisoformat(ts) >= MODEL_SINCE else "before-2026-12-13", "est": True,
              "weekly": {t: v["weekly_sim"] for t, v in ros.items()}, "odds": {str(t["team_id"]): round(t["title"], 4) for t in odds["teams"]},
              "names": {t: v["name"] for t, v in ros.items()}, "rosters": {t: [p["id"] for p in v["players"]] for t, v in ros.items()},
              "players": P, "cur": cur}
        print(f"week {mp}: state from {h} {ts}")
        return st
    print(f"week {mp}: not found")
    return None


def seed(mp, pro_ids):
    st = rebuild(mp, pro_ids)
    if st:
        ow.STATES.mkdir(parents=True, exist_ok=True)
        (ow.STATES / f"w{mp:02d}.json").write_text(json.dumps(st, separators=(",", ":")), encoding="utf-8")


def team_ids():
    league = json.loads((ROOT / "data" / "raw" / "2027" / "proschedule.json").read_text(encoding="utf-8"))
    return {t["abbrev"].upper(): t["id"] for t in league["settings"]["proTeams"]}


if __name__ == "__main__":
    ids = team_ids()
    for w in sys.argv[1:]:
        seed(int(w), ids)
