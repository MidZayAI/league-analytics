"""One-off: rebuild a saved odds state (data/history/odds_state/wNN.json) for a week that ended before odds_why.py
existed, from the rosters, odds and live files in git. Usage: python pipeline/odds_why_seed.py 8
The weekly chance to play wasn't saved then, only its average, so the state is marked as an estimate ("est")."""
import json
import subprocess
import sys

import odds_why as ow
from espn_client import ROOT


def git(*a):
    return subprocess.run(["git", "-C", str(ROOT), *a], capture_output=True, encoding="utf-8", check=True).stdout


def seed(mp, pro_ids):
    """The last refresh whose odds are for week mp."""
    for line in git("log", "--format=%h %cI", "--", "site/data/odds.json").splitlines():
        h, ts = line.split()
        load = lambda f: json.loads(git("show", f"{h}:site/data/{f}.json"))  # noqa: E731
        odds = load("odds")
        if odds["mp"] != mp:
            continue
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
        st = {"ts": ts, "mp": mp, "ver": ow.model_version(), "est": True, "odds": {str(t["team_id"]): round(t["title"], 4) for t in odds["teams"]},
              "names": {t: v["name"] for t, v in ros.items()}, "rosters": {t: [p["id"] for p in v["players"]] for t, v in ros.items()},
              "players": P, "cur": cur}
        ow.STATES.mkdir(parents=True, exist_ok=True)
        (ow.STATES / f"w{mp:02d}.json").write_text(json.dumps(st, separators=(",", ":")), encoding="utf-8")
        print(f"week {mp}: state from {h} {ts}")
        return
    print(f"week {mp}: not found")


if __name__ == "__main__":
    league = json.loads((ROOT / "data" / "raw" / "2027" / "proschedule.json").read_text(encoding="utf-8"))
    ids = {t["abbrev"].upper(): t["id"] for t in league["settings"]["proTeams"]}
    for w in sys.argv[1:]:
        seed(int(w), ids)
