"""Our scoring formula from NBA game logs: recent minutes x scoring rate, mixed with the season average.
Shared by the live projections (gameproj.py) and the history model (projections.py). Fit on 2025-26."""
import numpy as np

import nba_logs

RATE_K = 250.0      # minutes of last season's scoring rate mixed into this season's
MIN_K, MIN_CAP = 0.5, 6   # weight of last season's minutes vs this season's games (capped)
MIN_HALF = 3.0      # recent minutes: a game's weight halves every 3 games
NEW_RATE, NEW_MIN = 0.9, 12.0  # players with no real last season
FORM_COEF = (-0.106, 0.813, 0.156)  # intercept, rate x minutes, season average


def form_fp(games, prev):
    """Our formula before any injury boost. games: this season's [(minutes, fp)] oldest first;
    prev: (fp per game, minutes per game) in his latest earlier season with 10+ games, or None. None with no history."""
    if not games and not prev:
        return None
    m = np.array([g[0] for g in games], float)
    f = np.array([g[1] for g in games], float)
    rate0, min0 = (prev[0] / prev[1], prev[1]) if prev else (NEW_RATE, NEW_MIN)
    rate = (f.sum() + RATE_K * rate0) / (m.sum() + RATE_K)
    n = min(len(m), MIN_CAP)
    recent = float(np.average(m, weights=0.5 ** (np.arange(len(m))[::-1] / MIN_HALF))) if len(m) else 0.0
    form = rate * (MIN_K * min0 + n * recent) / (MIN_K + n)
    a, b, c = FORM_COEF
    return max(0.0, a + b * form + c * (float(f.mean()) if len(f) else form))


def prev_rates(season):
    """{player: (fp, minutes) per game} the season before, or two before if he missed it (10+ games)."""
    out = {}
    for s in (season - 2, season - 1):
        for a, v in nba_logs.load(s).items():
            g = [(x[3], x[4]) for x in v["games"] if x[3] and x[3] > 0]
            if len(g) >= 10:
                out[int(a)] = (float(np.mean([x[1] for x in g])), float(np.mean([x[0] for x in g])))
    return out


def season_games(season):
    """{player: [(date, minutes, fp)]} of games he played, oldest first."""
    return {int(a): sorted((g[1], g[3], g[4]) for g in v["games"] if g[3] and g[3] > 0)
            for a, v in nba_logs.load(season).items()}
