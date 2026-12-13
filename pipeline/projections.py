"""Per-player projections for the matchup predictor and every "vs projection" stat.

HistoryModel averages two estimates, then re-centers them (RECENTER, fit by history_fit.py on the other
seasons). The average beat either one alone in every season 2021-22 to 2026-27:
  1. the mean below, from the league's own data
  2. form.form_fp: recent minutes x scoring rate, from NBA game logs
mean points per game = season-to-date average shrunk toward a prior (ESPN projection live,
last season's average in the backtest), then blended with the last-15-day average.
chance of playing    = recent games played / NBA team games, shrunk toward a base rate,
                       overridden live by ESPN injury tags.
game-to-game spread  = sd proportional to the mean (fit from league history).
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

import form
from normalize import RAW

# Defaults; pipeline/backtest.py writes tuned values to model_params.json
PARAMS = {"k": 10.0, "r": 0.25, "p_base": 0.80, "p_k": 4.0, "team_sd": 0.0}
_tuned = Path(__file__).resolve().parent / "model_params.json"
if _tuned.exists():
    PARAMS.update(json.loads(_tuned.read_text(encoding="utf-8")))
# season -> [intercept, slope, games played (per 20, up to 20)]; "default" for a season still being played
RECENTER = PARAMS.pop("recenter", {"default": [0.0, 1.0, 0.0]})
STATUS_PLAY = {"OUT": 0.0, "INJURY_RESERVE": 0.0, "SUSPENSION": 0.0, "DAY_TO_DAY": 0.5}
OUT_RETURN = 0.15  # chance an OUT player is back for a game 3+ days away
# Players with a preseason rank but no usable last season (mostly rookies) scored ~7% below what
# their rank implies for veterans (median 0.93 across 144 players, 2022-23 to 2025-26).
NO_HISTORY_FACTOR = 0.93
RECENT_DAYS = 15
PLAY_WINDOW = 14


def blend_mean(prior, mean, n, recent_mean, n_recent, k, r):
    prior, mean, n = np.asarray(prior, float), np.nan_to_num(np.asarray(mean, float)), np.asarray(n, float)
    mu = (k * prior + n * mean) / (k + n)
    recent_mean, n_recent = np.nan_to_num(np.asarray(recent_mean, float)), np.asarray(n_recent, float)
    return np.where(n_recent >= 3, (1 - r) * mu + r * recent_mean, mu)


def play_prob(played, opportunities, p_base, p_k):
    return (p_k * p_base + np.asarray(played, float)) / (p_k + np.asarray(opportunities, float))


def fit_cv(played):
    """Pooled game-to-game coefficient of variation for player-seasons averaging 15+ points."""
    g = played.groupby(["season", "player_id"]).pts.agg(["mean", "std", "size"])
    g = g[(g["size"] >= 15) & (g["mean"] >= 15)]
    return float((g["std"] / g["mean"]).median())


def spread(mu, cv):
    return np.maximum(6.0, cv * np.asarray(mu, float))


def load_ranks(season):
    """ESPN preseason draft ranks for a season (player_id -> rank); empty if ESPN has none."""
    path = RAW / str(season) / "ranks.json"
    data = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    return pd.Series({int(k): v for k, v in data.items()}, dtype=float)


def nba_prior(season):
    """{player_id: FP per game} over a whole NBA regular season (10+ games), from ESPN's public logs."""
    import nba_logs
    out = {}
    for aid, a in nba_logs.load(season).items():
        g = [fp for _, _, _, mins, fp in a["games"] if mins and mins > 0]
        if len(g) >= 10:
            out[int(aid)] = float(np.mean(g))
    return pd.Series(out, dtype=float)


def draft_ranks(season):
    """The league's draft order as a preseason rank (player_id -> overall pick)."""
    path = RAW / str(season) / "draft.json"
    if not path.exists():
        return pd.Series(dtype=float)
    from draft import _fix_picks  # picks ESPN recorded empty (draft.DRAFT_FIXES)
    picks = _fix_picks(season, json.loads(path.read_text(encoding="utf-8"))).get("picks", [])
    return pd.Series({int(p["playerId"]): float(p["overallPickNumber"]) for p in picks if (p.get("playerId") or -1) > 0}, dtype=float)


class HistoryModel:
    """Player state as of the start of any past day, from the league's own daily data."""

    def __init__(self, tables_by_season):
        frames = []
        for s, t in tables_by_season.items():
            d, games = t["daily"], t["pro_games"]
            has_game = [p in games.get(sp, ()) for p, sp in zip(d.pro, d.sp)]
            frames.append(d.loc[has_game, ["sp", "player_id", "pts", "gp"]].assign(season=s)
                          .drop_duplicates(["sp", "player_id"]))
        self.G = pd.concat(frames, ignore_index=True)
        played = self.G[self.G.gp > 0]
        sm = played.groupby(["season", "player_id"]).pts.agg(["mean", "size"])
        self.season_mean = sm
        self.repl = float(sm[sm["size"] >= 20]["mean"].quantile(0.25))  # replacement-level prior
        self.cv = fit_cv(played)
        self._by_season = {s: g for s, g in self.G.groupby("season")}
        self.ranks = {s: load_ranks(s) for s in tables_by_season}
        # no ESPN preseason ranks (2021-22): the league's own draft order stands in for them
        for s in tables_by_season:
            if self.ranks[s].empty:
                self.ranks[s] = draft_ranks(s)
        self.rank_fit = self._fit_rank_prior()
        # last season's FP/g for every NBA player (ESPN public game logs, this league's scoring),
        # whether or not anyone in the league rostered him: the main prior
        self.nba_prev = {s: nba_prior(s - 1) for s in tables_by_season}
        self._logs = {s: form.season_games(s) for s in tables_by_season}
        self._log_prev = {s: form.prev_rates(s) for s in tables_by_season}
        self._dates = {s: {int(r.sp): r.date.isoformat() for r in t["calendar"].itertuples()} for s, t in tables_by_season.items()}

    def _fit_rank_prior(self):
        """points per game ~ a + b*ln(preseason rank), fit on players whose last season we know."""
        xs, ys = [], []
        for s, ranks in self.ranks.items():
            if s - 1 not in self._by_season or ranks.empty:
                continue
            prev = self.season_mean.xs(s - 1, level="season")
            prev = prev[prev["size"] >= 10]["mean"]
            both = ranks.index.intersection(prev.index)
            xs += list(np.log(ranks[both].clip(upper=400)))
            ys += list(prev[both])
        return np.polyfit(xs, ys, 1) if len(xs) >= 50 else None

    def rank_prior(self, season, ids):
        ranks = self.ranks.get(season)
        if self.rank_fit is None or ranks is None or ranks.empty:
            return pd.Series(np.nan, index=ids)
        r = ranks.reindex(ids)
        return np.maximum(self.repl, NO_HISTORY_FACTOR * np.polyval(self.rank_fit, np.log(r.clip(upper=400))))

    def _form(self, season, day):
        """form_fp and games played for every player with NBA logs, using only games before `day`. No estimate for
        a player with no earlier season until he has 10 games: a preseason rank says more than the formula does."""
        before, prev, rows = self._dates[season].get(int(day), "9999"), self._log_prev[season], {}
        for aid, games in self._logs[season].items():
            g = [(mins, fp) for d, mins, fp in games if d < before]
            x = form.form_fp(g, prev.get(aid)) if aid in prev or len(g) >= 10 else None
            rows[aid] = (np.nan if x is None else x, len(g))
        return pd.DataFrame.from_dict(rows, orient="index", columns=["form", "log_n"])

    def raw_state(self, season, day):
        """Unblended stats for every player seen this season, as of the start of `day`."""
        g = self._by_season.get(season)
        g = g[g.sp < day]
        p = g[g.gp > 0]
        out = pd.DataFrame({"n": p.groupby("player_id").size(), "mean": p.groupby("player_id").pts.mean()})
        rp = p[p.sp >= day - RECENT_DAYS]
        out["n15"] = rp.groupby("player_id").size()
        out["mean15"] = rp.groupby("player_id").pts.mean()
        w = g[g.sp >= day - PLAY_WINDOW]
        out = out.join(pd.DataFrame({"opps": w.groupby("player_id").size(),
                                     "played": w[w.gp > 0].groupby("player_id").size()}), how="outer")
        prev = self.season_mean.xs(season - 1, level="season") if season - 1 in self._by_season else None
        league_prior = prev[prev["size"] >= 10]["mean"] if prev is not None else pd.Series(dtype=float)
        nba = self.nba_prev.get(season, pd.Series(dtype=float))
        # the league's own data first (tested best where it exists); NBA-wide last season fills the gaps:
        # the league's first season on record and players nobody in the league rostered
        prior = league_prior.combine_first(nba)
        # include last season's players who haven't appeared yet this season (week 1, new pickups)
        out = out.reindex(out.index.union(prior.index))
        out["prior"] = out.index.map(prior) if len(prior) else np.nan
        # no usable last season (rookies, missed year): start from the preseason rank instead
        ranked = self.ranks.get(season, pd.Series(dtype=float)).index
        out = out.reindex(out.index.union(ranked))
        out["rank_prior"] = self.rank_prior(season, out.index)
        out = out.join(self._form(season, day), how="outer")
        out["season"] = season
        return out.fillna({"n": 0, "n15": 0, "opps": 0, "played": 0})

    def finish(self, raw, player_ids, params=PARAMS, recenter=True):
        """Apply the model to raw state for these players -> DataFrame mu, sd, p (index player_id)."""
        r = raw.reindex(player_ids)
        r = r.fillna({"n": 0, "n15": 0, "opps": 0, "played": 0})
        prior = r["prior"].fillna(r["rank_prior"]).fillna(self.repl)
        mu = blend_mean(prior, r["mean"], r["n"], r["mean15"], r["n15"], params["k"], params["r"])
        mu = np.where(r["form"].notna(), (mu + r["form"].fillna(0.0)) / 2, mu)
        if recenter:
            season = raw["season"].iloc[0] if len(raw) else None
            a, b, c = RECENTER.get(str(season), RECENTER["default"])
            mu = a + b * mu + c * np.minimum(r["log_n"].fillna(r["n"]), 20) / 20
        return pd.DataFrame({"mu": mu, "sd": spread(mu, self.cv),
                             "p": play_prob(r["played"], r["opps"], params["p_base"], params["p_k"])},
                            index=player_ids)
