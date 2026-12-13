"""One projection per player-game, used by every view (win predictor, waiver wire, lineup plans).

  model    our formula, from game logs only: scoring rate per minute x recent minutes, mixed with his
           season average (form_fp), plus the boost for teammates who are out
  sleeper  Sleeper's projection for that specific game, re-scored with the league's settings
  market   DraftKings player props for that game turned into fantasy points (market.py)
  fp       weighted blend of whichever are available

Only our model gets the injured-teammate boost. Across 2025-26 and 2026-27, how far players beat each
source rose by 1.1-1.2x the boost for our model but 0.00x for Sleeper and -0.02x for the lines: they
already know who is out, so adding it to them counted it twice.
The formula and starting weights were fit on 2025-26 and checked on 2026-27 (free agents' squared error
down 3.1 a game vs the old one, 95% range 1.9 to 4.3). ESPN's preseason projection added nothing on top, so it
is only a last resort for players with no NBA games and no Sleeper row.

The weights are re-fit as games are graded: every refresh records the latest pre-game numbers for
rostered and top free-agent players, and grade() fits non-negative weights (summing to 1) to actual
fantasy points, shrunk toward the defaults by n / (n + SHRINK_N).
"""
import json
import os
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import market  # noqa: E402
import nba_logs  # noqa: E402
import pool as player_pool  # noqa: E402
from espn_client import ROOT  # noqa: E402

CURRENT = int(os.environ.get("SEASON", 2027))
LOG = ROOT / "data" / "history" / f"gameproj_{CURRENT}.json"
BLEND = ROOT / "data" / "history" / f"blend_{CURRENT}.json"
DEFAULT = {"market": [0.15, 0.10, 0.75], "nomarket": [0.5, 0.5]}  # [model, sleeper(, market)]
# (best model share without a line: 0.39 on 2025-26, 0.51 on 2026-27, 0.69 on the week-ahead waiver lists)
# weights of the formula used up to Dec 12, 2026 (log rows with 3 numbers): those games keep them
OLD_WEIGHTS = {"market": [0.183, 0.085, 0.732], "nomarket": [0.69, 0.31]}
SHRINK_N = 1500
PROP_DAYS = 2  # sportsbooks post lines about a day ahead


# our formula, fit on 2025-26 (see the module docstring)
RATE_K = 250.0      # minutes of last season's scoring rate mixed into this season's
MIN_K, MIN_CAP = 0.5, 6   # weight of last season's minutes vs this season's games (capped)
MIN_HALF = 3.0      # recent minutes: a game's weight halves every 3 games
NEW_RATE, NEW_MIN = 0.9, 12.0  # players with no real last season
FORM_COEF = (-0.106, 0.813, 0.156)  # intercept, rate x minutes, season average
NO_SLEEPER = 0.7    # Sleeper lists the day but not him: such players score ~30% under the formula
FA_LINE = (1.331, 0.919)  # free agents' week-ahead games vs the blend: picked from 200, the top ones run hot
# chance a healthy player plays: 1, minutes to 20 (/10), minutes past 20 (/10), share of games played, log(games ahead)
MAX_AHEAD = 5  # "games ahead" was only tested within a week; season-long odds use this many at most
PLAY_COEF = (-0.656, 0.927, 0.061, 1.377, -0.394)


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


def prev_rates():
    """{player: (fp, minutes) per game} last season, or the season before if he missed it (10+ games)."""
    out = {}
    for season in (CURRENT - 2, CURRENT - 1):
        for a, v in nba_logs.load(season).items():
            g = [(x[3], x[4]) for x in v["games"] if x[3] and x[3] > 0]
            if len(g) >= 10:
                out[int(a)] = (float(np.mean([x[1] for x in g])), float(np.mean([x[0] for x in g])))
    return out


def healthy_play(minutes, share, h):
    """Chance a healthy player plays his team's game h games from now."""
    m = min(max(minutes, 0.0), 36.0)
    a = PLAY_COEF
    z = a[0] + a[1] * min(m, 20) / 10 + a[2] * max(m - 20, 0) / 10 + a[3] * share + a[4] * np.log(max(h, 1))
    return float(1 / (1 + np.exp(-z)))


class GameProjector:
    def __init__(self, pool, abbrev, avail, dates, upcoming_sps, repl, sleeper=None):
        self.pool, self.avail, self.dates, self.repl = pool, avail, dates, repl
        self.sleeper, self.sleeper_inj, self.match = sleeper or player_pool.sleeper_games(pool, abbrev)
        days = sorted({dates[sp].isoformat() for sp in upcoming_sps})[:PROP_DAYS]
        try:
            self.props = market.fetch_props(days)
        except Exception as e:  # lines only sharpen the estimate; never block a refresh on them
            print(f"market: unavailable ({e})")
            self.props = {}
        market.SHOOT_PER_PT = market.shooting_ratio(self.sleeper)
        self.weights = load_weights()
        self._model, self.logged = {}, {}
        self.hist_base = {}  # rostered player -> play chance from his last two weeks on a league roster (live.py fills it)
        # days Sleeper has really posted (a player missing from one of those isn't expected to do much)
        count = {}
        for games in self.sleeper.values():
            for d in games:
                count[d] = count.get(d, 0) + 1
        self.sleeper_days = {d for d, n in count.items() if n >= 30}
        self.games = {int(a): [(g[3], g[4]) for g in sorted(v["games"], key=lambda g: g[1]) if g[3] and g[3] > 0]
                      for a, v in nba_logs.load(CURRENT).items()}
        self.prev = prev_rates()

    def model(self, aid):
        """Our formula for this player, with no injury boost."""
        if aid not in self._model:
            x = form_fp(self.games.get(aid) or [], self.prev.get(aid))
            if x is None:  # no NBA games in two seasons: Sleeper's view, then ESPN's, then a deep-bench guess
                x = self._sleeper_avg(aid) or (self.pool.get(aid) or {}).get("proj") or NEW_RATE * NEW_MIN
            self._model[aid] = float(x)
        return self._model[aid]

    def _sleeper_avg(self, aid):
        sl = [g["fp"] for g in (self.sleeper.get(aid) or {}).values() if g.get("min")]
        return float(np.mean(sl)) if sl else None

    def mu(self, aid):
        """Per-game estimate with no specific game: our formula + Sleeper's average upcoming projection."""
        sl = self._sleeper_avg(aid)
        if sl is None:
            return self.model(aid) * (NO_SLEEPER if self.sleeper_days and not self.hurt(aid) else 1.0)
        w = self.weights["nomarket"]
        return w[0] * self.model(aid) + w[1] * sl

    def hurt(self, aid):
        """On an injury list: Sleeper leaves him out because he's hurt, not because he barely plays."""
        return bool(self.avail._status(aid, (self.pool.get(aid) or {}).get("inj"))[0] or self.sleeper_inj.get(aid))

    def play_base(self, aid, pro, sp):
        """Chance he plays if healthy, from his minutes and how often he has played. Rostered players: averaged
        with his last two weeks on a league roster, which beat either alone in every season 2022-23 to 2026-27
        (32,089 games, Brier .1229 vs .1252 for the two weeks alone); only the two weeks until he has played 3 games."""
        st, h, hist = self.avail.state, self.avail.game_no.get((pro, sp), 1), self.hist_base.get(aid)
        if hist is None:
            return healthy_play(st.mins.get(aid, 0.0), 1 - st.sit_base(aid), h)
        if len(self.games.get(aid) or []) < 3:
            return hist
        return (hist + healthy_play(st.mins.get(aid, 0.0), 1 - st.sit_base(aid), min(h, MAX_AHEAD))) / 2

    def game(self, aid, pro, sp, base=None, tag=None, record=False):
        """{fp, p, parts, boost, why} for this player's game on scoring period sp."""
        day = self.dates[sp].isoformat()
        b, why = self.avail.boost(aid, pro, sp)
        model = self.model(aid) + b
        sl = (self.sleeper.get(aid) or {}).get(day)
        sleeper = sl["fp"] if sl else None
        mk = market.market_fp((self.props.get(aid) or {}).get(day), sl and sl.get("box"))
        if mk is None and sleeper is None and day in self.sleeper_days and not self.hurt(aid):
            model *= NO_SLEEPER
        fp = blend(self.weights, model, sleeper, mk)
        if mk is None and (self.pool.get(aid) or {}).get("on_team", 0) == 0:
            fp = FA_LINE[0] + FA_LINE[1] * fp
        healthy = self.play_base(aid, pro, sp) if base is None else base
        p = self.avail.p_play(aid, healthy, tag if tag is not None else (self.pool.get(aid) or {}).get("inj"), pro, sp)
        if sl and sl.get("min") == 0:
            p *= 0.25  # Sleeper doesn't expect him to play
        if record:
            self.logged[(aid, day)] = [round(model, 2), sleeper, mk, round(fp, 2), round(p, 2), date.today().isoformat()]
        return {"fp": fp, "p": p, "healthy": healthy, "parts": {"model": round(model, 1), "sleeper": sleeper, "market": mk},
                "boost": b, "why": why}

    def save_log(self):
        """Keep the latest pre-game numbers for each player-game (games already started are frozen)."""
        log = json.loads(LOG.read_text(encoding="utf-8")) if LOG.exists() else {}
        for (aid, day), parts in self.logged.items():
            log.setdefault(day, {})[str(aid)] = parts
        LOG.parent.mkdir(parents=True, exist_ok=True)
        LOG.write_text(json.dumps(log, separators=(",", ":")), encoding="utf-8")


def blend(weights, model, sleeper, mk):
    """Weighted average of the sources that exist for this game."""
    if mk is not None and sleeper is not None:
        w = weights["market"]
        return float(w[0] * model + w[1] * sleeper + w[2] * mk)
    if mk is not None:  # a line but no Sleeper row: split the Sleeper share between the two
        w = weights["market"]
        return float((w[0] + w[1] / 2) * model + (w[2] + w[1] / 2) * mk)
    if sleeper is not None:
        w = weights["nomarket"]
        return float(w[0] * model + w[1] * sleeper)
    return float(model)


def fresh(row, day):
    """Was this log row written within a day of the game? A player who dropped off the lists keeps his
    last, days-old numbers, and grading those would punish Sleeper for news it has since priced in.
    A betting line only exists a day ahead, so a row with one is fresh by definition."""
    if row[2] is not None:
        return True
    return len(row) > 5 and (date.fromisoformat(day) - date.fromisoformat(row[5])).days <= 1


def logged_fp(row):
    """(projection, model, sleeper, market) for one log row, as the site had it before tip-off. Rows
    logged up to Dec 12, 2026 hold [model, sleeper, market]; later ones add the final number and play chance."""
    model, sleeper, mk = row[:3]
    return (row[3] if len(row) > 3 else blend(OLD_WEIGHTS, model, sleeper, mk)), model, sleeper, mk


def load_weights():
    if BLEND.exists():
        w = json.loads(BLEND.read_text(encoding="utf-8"))
        if w.get("v") != 2:  # fit to the old formula's numbers
            return {k: list(v) for k, v in DEFAULT.items()}
        return {"market": w["market"], "nomarket": w["nomarket"]}
    return {k: list(v) for k, v in DEFAULT.items()}


def _fit(X, y, default):
    """Non-negative weights summing to 1 minimizing squared error (simplex-projected least squares)."""
    from scipy.optimize import minimize
    k = X.shape[1]
    res = minimize(lambda w: np.mean((X @ w - y) ** 2), np.array(default, float), method="SLSQP",
                   bounds=[(0, 1)] * k, constraints=[{"type": "eq", "fun": lambda w: w.sum() - 1}])
    return res.x if res.success else np.array(default, float)


def grade(today=None, verbose=True):
    """Fit the blend to graded games (pre-game numbers vs actual fantasy points). Games he didn't play
    don't count: the projection is points *if* he plays; availability is modelled separately."""
    if not LOG.exists():
        return load_weights()
    today = today or date.today().isoformat()
    log = json.loads(LOG.read_text(encoding="utf-8"))
    actual = {}
    for aid, a in nba_logs.load(CURRENT).items():
        for _, day, _, mins, fp in a["games"]:
            if mins and mins > 0:
                actual[(aid, day)] = fp
    rows3, rows2 = [], []
    for day, players in log.items():
        if day >= today:
            continue
        for aid, row in players.items():
            if len(row) < 4 or not fresh(row, day):
                continue  # the old formula's numbers say nothing about the new one's weight
            model, sleeper, mk = row[:3]
            y = actual.get((aid, day))
            if y is None or sleeper is None:
                continue
            (rows3 if mk is not None else rows2).append((model, sleeper, mk, y))
    out = {"v": 2, "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    for key, rows, cols in (("market", rows3, 3), ("nomarket", rows2 + [r for r in rows3], 2)):
        default = np.array(DEFAULT[key], float)
        if len(rows) < 30:
            out[key], out[f"{key}_n"] = default.tolist(), len(rows)
            continue
        R = np.array([r[:cols] + (r[3],) for r in rows], float)
        X, y = R[:, :cols], R[:, cols]
        fit = _fit(X, y, default)
        s = len(rows) / (len(rows) + SHRINK_N)
        w = s * fit + (1 - s) * default
        out[key], out[f"{key}_n"] = [round(float(v), 3) for v in w], len(rows)
        rmse = {n: float(np.sqrt(np.mean((X[:, i] - y) ** 2))) for i, n in enumerate(["model", "sleeper", "market"][:cols])}
        rmse["blend"] = float(np.sqrt(np.mean((X @ w - y) ** 2)))
        out[f"{key}_rmse"] = {k: round(v, 2) for k, v in rmse.items()}
        if verbose:
            print(f"gameproj grade ({key}, {len(rows)} games): " + ", ".join(f"{k} {v:.2f}" for k, v in rmse.items())
                  + f" -> weights {out[key]}")
    BLEND.parent.mkdir(parents=True, exist_ok=True)
    BLEND.write_text(json.dumps(out, indent=1), encoding="utf-8")
    return {"market": out["market"], "nomarket": out["nomarket"]}


if __name__ == "__main__":
    print(grade())
