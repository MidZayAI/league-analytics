"""One-off (Dec 13, 2026): redo this season's games logged under the old formula with the current one.

Usage: python pipeline/rebuild_log.py      # writes data/history/gameproj_rebuilt_{season}.json

Games before Dec 13 were logged as [model, sleeper, line] from the old formula. Sleeper's and the sportsbooks'
numbers stay exactly as logged; our own part is recomputed from games before that day, plus the injured-teammate
boost as known that morning (who was already missing games; that day's injury tags weren't saved). The log itself is
never touched: expected.logged_game_mu reads these numbers for finished games.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import form  # noqa: E402
import gameproj  # noqa: E402
import injuries  # noqa: E402
import projections  # noqa: E402


def main():
    season = gameproj.CURRENT
    log = json.loads(gameproj.LOG.read_text(encoding="utf-8"))
    games, prev = form.season_games(season), form.prev_rates(season)
    curve, monthly, out, kept = projections.PARAMS.get("return_curve"), {}, {}, 0
    for day, players in sorted(log.items()):
        old = {a: r for a, r in players.items() if len(r) <= 3}
        if not old:
            continue
        if day[:7] not in monthly:  # teammate bumps refit monthly, miss streaks daily (no peeking ahead)
            monthly[day[:7]] = injuries.InjuryState(season, day[:7] + "-01")
        st = injuries.InjuryState(season, day, bumps_from=monthly[day[:7]])

        def sit(k):
            return 1 - injuries.play_p(curve, 1 - st.sit_base(k), None, st.streak.get(k, 0), 1)
        for a, row in old.items():
            model = form.form_fp([(m, f) for d, m, f in games.get(int(a), []) if d < day], prev.get(int(a)))
            if model is None:  # no NBA games in two seasons: the logged number stands
                kept += 1
                continue
            boost = st.boost(int(a), sit)[0]
            out.setdefault(day, {})[a] = [round(model + boost, 2), row[1], row[2],
                                          round(gameproj.blend(gameproj.DEFAULT, model + boost, row[1], row[2]), 2), round(boost, 2)]
    gameproj.REBUILT.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    print(f"rebuilt {sum(len(v) for v in out.values())} games over {len(out)} days; {kept} kept as logged")


if __name__ == "__main__":
    main()
