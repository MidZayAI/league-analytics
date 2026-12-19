/* League > Luck: one luck story per team. Total luck in wins = player luck (injuries/rest + players
   vs projections) + schedule luck (who you happened to face). Health luck is a separate, fuller
   injury view (long injuries, dropped players) and is shown beside it, not added in.
   Source: explorer.json rows (one per team-season, regular season), the same numbers as the Stats table. */
window.Luck = {
  // per-week total luck of every finished, managed team-season: the percentile pool
  get luckPool() {
    return memo('luckPool', [this.exData], () => (this.exData?.rows || [])
      .filter((r) => r.complete && !r.inactive && r.weeks > 0 && r.v?.luck_w != null)
      .map((r) => r.v.luck_w / r.weeks).sort((a, b) => a - b));
  },
  // one team-season's luck: wins, parts, percentile (luckier than p of team-seasons since 2021-22)
  luckOf(r) {
    if (!r || r.v?.luck_w == null || !r.weeks) return null;
    const pool = this.luckPool, per = r.v.luck_w / r.weeks;
    const p = pool.length ? Math.min(0.99, Math.max(0.01, pool.filter((x) => x <= per).length / pool.length)) : null;  // a part-season can be more extreme than any full one
    return { total: r.v.luck_w, players: r.v.pl_w, schedule: r.v.sched, who: r.v.who, perf: r.v.perf,
      won: r.won_luck || 0, lost: r.lost_luck || 0, weeks: r.weeks, p, verdict: this.luckVerdict(p) };
  },
  // the one luck chip used outside this page (team pages): links here
  luckChipFor(r) {
    const L = this.luckOf(r);
    if (!L?.verdict) return null;
    return { txt: `Luck ${fmt.signed(L.total, 1)} W · ${L.verdict.word.toLowerCase()}`,
      style: `background: ${L.verdict.bg}; color: ${L.verdict.color}; white-space: nowrap`,
      title: `${fmt.signed(L.total, 1)} wins from luck (players ${fmt.signed(L.players, 1)}, schedule ${fmt.signed(L.schedule, 1)}). Luckier than ${L.verdict.n}% of team-seasons since 2021-22, per week. Click for the Luck page.` };
  },
  // ---------- the week in progress, from the live forecast (live.json): shown apart, never added to season luck
  get luckCur() {
    return memo('luckCur', [this.live, this.S, this.season], () => {
      const L = this.live, S = this.S;
      if (!L?.active || L.bye_week || L.season !== this.season || !S || !(L.matchups || []).length) return null;
      if (S.weeks.some((w) => w.mp === L.mp && w.result)) return null;
      const by = {};
      L.matchups.forEach((m) => [[m.home, m.away], [m.away, m.home]].forEach(([a, b]) => {
        const e = a.expected_so_far || {}, w = S.weeks.find((x) => x.mp === L.mp && x.team_id === a.team_id) || {};
        by[a.team_id] = { ...w, ...e, mp: L.mp, team_id: a.team_id, opp_id: b.team_id, pts: w.pts ?? a.pts, opp_pts: w.opp_pts ?? b.pts,
          live_pts: a.pts, live_opp: b.pts, win_prob: a.win_prob, playoff: !!w.playoff, result: null, so_far: true, has: !!e.games_used && e.e0 != null };
      }));
      const X = Object.values(by), n = X[0]?.days_done ?? 0, thru = n ? L.days?.[n - 1]?.date : null;
      const today = X.some((x) => x.today_final_games > 0);
      return { mp: L.mp, by, thru, has: X.some((x) => x.has),
        txt: today ? `${this.thruTxt(L.days?.[n]?.date)}, finished games` : this.thruTxt(thru) };
    });
  },
  luckCurOf(tid) { const c = this.luckCur; return c?.by?.[tid]?.has ? c.by[tid] : null; },
  luckCurTxt(tid) {
    const x = this.luckCurOf(tid); if (!x || x.luck_w == null) return '';
    return `Week ${x.mp} so far: player luck ${fmt.signed(x.luck_w, 1)} W · ${fmt.pct(x.win_prob, 0)} to win`;
  },
  // the sidebar season's teams, luckiest first
  get luckRows() {
    return memo('luckRows', [this.exData, this.season, this.health], () => {
      const R = (this.exData?.rows || []).filter((r) => r.season === this.season && !r.inactive);
      const L = R.map((r) => ({ r, L: this.luckOf(r) })).filter((x) => x.L);
      const max = Math.max(0.5, ...L.map((x) => Math.max(Math.abs(x.L.players ?? 0), Math.abs(x.L.schedule ?? 0))));
      const hp = this.health?.seasons?.[String(this.season)];
      return L.map(({ r, L: x }) => {
        const h = hp?.teams?.find((t) => t.team_id === r.team_id);
        return { ...x, team_id: r.team_id, owner_id: r.owner_id, name: r.name, w: r.w, l: r.l, t: r.t, complete: r.complete,
          plPct: (50 * Math.abs(x.players ?? 0)) / max, mlPct: (50 * Math.abs(x.schedule ?? 0)) / max,
          health: h ? this.healthChip(h) : null };
      }).sort((a, b) => b.total - a.total);
    });
  },
  get luckSeasonDone() { return this.luckRows.some((r) => r.complete); },
  get luckHeadline() {
    const R = this.luckRows;
    if (R.length < 2) return '';
    const a = R[0], z = R[R.length - 1];
    return `${a.name} ${a.complete ? 'were' : 'have been'} the luckiest (${fmt.signed(a.total, 1)} wins), `
      + `${z.name} the unluckiest (${fmt.signed(z.total, 1)}).`;
  },
  luckWinsTxt(v) { return v == null ? '–' : `${fmt.signed(v, 1)} W`; },
  luckTint(v) { return v == null || Math.abs(v) < 0.25 ? 'color: var(--ink2)' : `color: var(${v > 0 ? '--good' : '--bad'})`; },
  luckFlipTxt(r) {
    const a = [];
    if (r.won) a.push(`won ${r.won} by less than their player luck`);
    if (r.lost) a.push(`lost ${r.lost} by less than their bad luck`);
    return a.length ? a.join(' · ') : 'Player luck didn’t decide any of their games';
  },
};
