/* How big is a number: turns points into wins for this league (site/data/yardstick.json, written by
   pipeline/build.py write_yardstick), plus the "ruler" popover that opens on hover/tap of a number.

   kinds
     wk    a per-week edge held over a season (a team's average vs the league): wins a season,
           win chance vs an average team, extra games' worth a week, rank among every team-season
     tot   a season point total: wins (total / points per win) and the per-week equivalent
     one   a single week's points: how much it moves that week's win chance

   Wins a season = edge x regular-season weeks / points per win (ppw = week sd x sqrt(4 pi), the slope of
   the win chance near even, so the two agree). Win chance = Phi(edge / (sqrt 2 x week sd)). All-time
   numbers for every season, so +50/wk means the same everywhere; only the season length changes. */

function ysPhi(x) {  // standard normal CDF (Abramowitz & Stegun 7.1.26)
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + e) / 2 : (1 - e) / 2;
}

window.Scale = {
  yardData: null, ctxTip: null,

  async loadYard() {
    if (this.yardData) return;
    this.yardData = await fetch('data/yardstick.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!this._ctxBound) {  // close the ruler on any outside tap, scroll or Escape
      this._ctxBound = true;
      addEventListener('click', () => { this.ctxTip = null; });
      addEventListener('scroll', () => { this.ctxTip = null; }, { passive: true });
      addEventListener('keydown', (e) => { if (e.key === 'Escape') this.ctxTip = null; });
    }
  },
  // one scale everywhere (all-time spread and points per win), with the chosen season's length
  yardOf(season) {
    const Y = this.yardData; if (!Y?.all) return null;
    const S = Y.seasons?.[String(season ?? this.season)];
    return S ? { ...Y.all, reg_weeks: S.reg_weeks } : Y.all;
  },
  // numbers
  wkWinsN(v, season) { const y = this.yardOf(season); return y?.ppw && v != null ? (v * y.reg_weeks) / y.ppw : null; },
  totWinsN(v, season) { const y = this.yardOf(season); return y?.ppw && v != null ? v / y.ppw : null; },
  wkWinPct(v, season) { const y = this.yardOf(season); return y?.week_sd && v != null ? ysPhi(v / (Math.SQRT2 * y.week_sd)) : null; },
  wkGames(v, season) { const y = this.yardOf(season); return y?.pts_per_game && v != null ? v / y.pts_per_game : null; },
  wkRank(v) {  // share of team-seasons below this per-week edge
    const P = this.yardData?.pw_pcts; if (!P?.length || v == null) return null;
    let lo = 0, hi = P.length; while (lo < hi) { const m = (lo + hi) >> 1; if (P[m] < v) lo = m + 1; else hi = m; }
    return lo / P.length;
  },
  _w(x) { return Math.abs(x) < 0.05 ? '±0' : fmt.signed(x, Math.abs(x) >= 10 ? 0 : 1); },
  // short inline labels ('' until yardstick.json loads)
  wkWins(v, season, long = false) { const x = this.wkWinsN(v, season); return x == null ? '' : `≈ ${this._w(x)} ${long ? `win${Math.abs(x) === 1 ? '' : 's'} a season` : 'W'}`; },
  totWins(v, season, long = false) { const x = this.totWinsN(v, season); return x == null ? '' : `≈ ${this._w(x)} ${long ? 'wins' : 'W'}`; },
  wkWinTxt(v, season) { const p = this.wkWinPct(v, season); return p == null ? '' : `wins ${Math.round(p * 100)}%`; },

  // a ranked row's wins line: rows carry ctxV (value), ctxK ('wk' | 'tot' | 'one') and ctxS (season)
  ctxLabel(r) { return !r?.ctxK ? '' : r.ctxK === 'tot' ? this.totWins(r.ctxV, r.ctxS) : r.ctxK === 'one' ? this.wkWinTxt(r.ctxV, r.ctxS) : this.wkWins(r.ctxV, r.ctxS); },
  // the ruler: el = the number's element, v = its value, kind = 'wk' | 'tot' | 'one'
  ctxShow(el, v, kind = 'wk', season, label) {
    if (v == null || !this.yardOf(season)) return;
    const y = this.yardOf(season), r = el.getBoundingClientRect();
    const W = Math.min(290, innerWidth - 16), left = Math.max(8, Math.min(innerWidth - W - 8, r.left + r.width / 2 - W / 2));
    const below = r.bottom + 230 < innerHeight;
    const lines = [];
    let head, bar = null;
    if (kind === 'tot') {
      const pw = v / Math.max(1, y.reg_weeks);
      head = `${fmt.signed(v, 0)} pts over a season`;
      lines.push(`≈ ${this._w(this.totWinsN(v, season))} wins (${fmt.n(y.ppw, 0)} pts buy one win in this league)`);
      lines.push(`≈ ${fmt.signed(pw, 0)} pts a week over ${y.reg_weeks} weeks`);
    } else if (kind === 'one') {
      const p = this.wkWinPct(v, season);
      head = `${fmt.signed(v, 0)} pts in one week`;
      lines.push(`Moves that week's win chance from 50% to ${Math.round(p * 100)}%`);
      lines.push(`A typical matchup is decided by ${fmt.n(y.median_margin, 0)}`);
    } else {
      const p = this.wkWinPct(v, season), g = this.wkGames(v, season), k = this.wkRank(v), P = this.yardData?.pw_pcts || [];
      head = `${fmt.signed(v, 0)} pts a week`;
      lines.push(`Wins ${Math.round(p * 100)}% of matchups vs an average team`);
      lines.push(`≈ ${this._w(this.wkWinsN(v, season))} wins over the season (${y.reg_weeks} weeks)`);
      if (g != null) lines.push(`≈ ${fmt.signed(g, 1)} extra games' worth a week (${fmt.n(y.pts_per_game, 0)} pts a game)`);
      if (k != null) lines.push(v >= 0 ? `Better than ${Math.round(k * 100)}% of team-seasons since 2021-22` : `Worse than ${Math.round((1 - k) * 100)}% of team-seasons since 2021-22`);
      if (P.length) {
        const lo = P[0], hi = P[P.length - 1], x = (z) => Math.max(0, Math.min(100, (100 * (z - lo)) / (hi - lo)));
        bar = { mark: `left: ${x(v).toFixed(1)}%`, zero: `left: ${x(0).toFixed(1)}%`, lo: fmt.signed(lo, 0), hi: fmt.signed(hi, 0) };
      }
    }
    this.ctxTip = { head: label ? `${label}: ${head}` : head, lines, bar, good: v >= 0,
      style: `left: ${left}px; width: ${W}px; ` + (below ? `top: ${r.bottom + 6}px` : `bottom: ${innerHeight - r.top + 6}px`) };
  },
  ctxHide() { this.ctxTip = null; },
};
