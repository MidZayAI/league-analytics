"""Re-center the history model (projections.HistoryModel) so players score what it projects on average.

Usage: python pipeline/history_fit.py      # writes "recenter" into pipeline/model_params.json

Every rostered player's week is projected from its first day, then points ~ a + b x projection + c x games played
(per 20, up to 20: scoring creeps up through a season) is fit on the games that counted. Each finished season gets a
fit on the OTHER finished seasons, so no season is judged by its own results; a season still being played gets the
fit on all finished ones ("default").
"""
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import projections  # noqa: E402
from normalize import cached_seasons, load_season  # noqa: E402

PARAMS_FILE = Path(__file__).resolve().parent / "model_params.json"


def walk(tables, model, recenter=False):
    """Every game played by a rostered player, with his projection at the start of that week."""
    out = []
    for s, t in tables.items():
        starts = dict(zip(t["caps"].mp, t["caps"].sp_start))
        d = t["daily"]
        for mp, g in d[d.gp > 0].groupby("mp"):
            if mp not in starts:
                continue
            raw, ids = model.raw_state(s, int(starts[mp])), g.player_id.unique().tolist()
            est, r = model.finish(raw, ids, recenter=recenter).mu, raw.reindex(ids)
            n = r["log_n"].fillna(r["n"]).fillna(0)
            out.append(pd.DataFrame({"season": s, "mp": mp, "team_id": g.team_id, "aid": g.player_id, "counted": g.counted.astype(bool),
                                     "pts": g.pts, "mu": g.player_id.map(est), "n": g.player_id.map(n)}))
    return pd.concat(out, ignore_index=True)


def fit(d):
    d = d[d.counted]
    X = np.column_stack([np.ones(len(d)), d.mu, np.minimum(d.n, 20) / 20])
    return [round(float(x), 4) for x in np.linalg.lstsq(X, d.pts, rcond=None)[0]]


def main():
    tables = {s: load_season(s) for s in cached_seasons()}
    d = walk(tables, projections.HistoryModel(tables))
    done = [s for s, t in tables.items() if t["complete"]]
    out = {str(s): fit(d[d.season.isin([x for x in done if x != s])]) for s in done}
    out["default"] = fit(d[d.season.isin(done)])
    saved = json.loads(PARAMS_FILE.read_text(encoding="utf-8"))
    saved["recenter"] = out
    PARAMS_FILE.write_text(json.dumps(saved, indent=2), encoding="utf-8")
    for s in tables:
        a, b, c = out.get(str(s), out["default"])
        g = d[d.season == s]
        mu = a + b * g.mu + c * np.minimum(g.n, 20) / 20
        k = g.counted
        print(f"{s}: {a:+.2f} {b:.3f} {c:+.2f}  typical miss {np.sqrt(((g.pts - mu) ** 2).mean()):.3f}  actual/projected {g.pts[k].sum() / mu[k].sum():.4f}")


if __name__ == "__main__":
    main()
