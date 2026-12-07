/* Playoff race page: key insight cards and the title odds board, built from odds.json + odds_history.json.
   Everything here is shareable through window.Share (share.js). */

window.Race = {
  get raceOk() { return !!this.odds?.teams?.length; },
  get raceSeason() { return this.odds?.season; },
  // during a bye the odds don't move, so movers compare against the week before the last results
  get raceBye() { return !!this.odds && this.odds.stakes_mp && this.odds.stakes_mp !== this.odds.mp; },
  get raceWeekTxt() { return this.odds ? `Week ${this.odds.mp}${this.raceBye ? ' (bye)' : ''}` : ''; },
  get raceRefWeek() { return this.odds ? this.odds.mp - (this.raceBye ? 2 : 1) : null; },
  get raceMoveTxt() { return this.raceBye ? `in week ${this.odds.mp - 1}` : `since week ${this.raceRefWeek}`; },
  raceName(tid) { return this.oddsFor(tid)?.name || this.tname(tid, this.raceSeason); },
  raceLogo(tid) { return this.logoOf(tid, this.raceSeason); },
  raceColor(tid) { return this.teamColor(tid, this.raceSeason); },
  raceRec(tid) { const r = this.oddsFor(tid); return r ? `${r.w}–${r.l}` : ''; },
  // change in a team's odds (0-1) since the reference week; null without history
  raceDelta(tid, key) {
    const h = this.oddsSeries(tid, this.raceSeason), r = this.oddsFor(tid);
    if (!h || !r) return null;
    const i = h.after.findIndex((w) => w === this.raceRefWeek);
    return i >= 0 ? r[key] - h[key][i] : null;
  },
  racePts(d) { if (d == null) return ''; const v = Math.round(d * 100); return (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v); },
  raceArrow(d) {
    if (d == null || Math.abs(d) < 0.005) return { txt: '–', style: 'color: var(--muted)' };
    return { txt: (d > 0 ? '▲ ' : '▼ ') + Math.abs(Math.round(d * 100)), style: `color: var(${d > 0 ? '--good' : '--bad'})` };
  },

  // ---------- title board
  get raceBoard() {
    if (!this.raceOk) return [];
    return [...this.odds.teams].sort((a, b) => b.title - a.title || b.playoff - a.playoff).map((r, i) => ({
      ...r, rank: i + 1, tier: r.title >= 0.15 ? 'Contenders' : r.title >= 0.05 ? 'In the hunt' : 'Long shots',
      dTitle: this.raceDelta(r.team_id, 'title'), dPlayoff: this.raceDelta(r.team_id, 'playoff'),
    }));
  },
  get raceTiers() {
    const out = [];
    this.raceBoard.forEach((r) => {
      const last = out[out.length - 1];
      if (last && last.name === r.tier) last.rows.push(r); else out.push({ name: r.tier, rows: [r] });
    });
    return out;
  },
  get raceTierNote() {
    return { Contenders: '15%+ to win it all', 'In the hunt': '5–15%', 'Long shots': 'under 5%' };
  },

  // ---------- key insights: [{id, kicker, head, big, bigSub, body, teams, tone}]
  get raceInsights() {
    if (!this.raceOk) return [];
    const o = this.odds, T = o.teams, pct = (p) => this.oddsPct(p), nm = (t) => this.raceName(t);
    const out = [];

    // title favorite
    const fav = [...T].sort((a, b) => b.title - a.title)[0];
    const n2 = [...T].sort((a, b) => b.title - a.title)[1];
    out.push({ id: 'favorite', kicker: 'Title favorite', head: nm(fav.team_id), big: pct(fav.title), bigSub: 'to win the title',
      body: `Wins it all in about 1 of every ${Math.max(1, Math.round(1 / fav.title))} simulated seasons. Playoffs ${pct(fav.playoff)}, bye ${pct(fav.bye)}.`
        + (n2 && fav.title - n2.title < 0.03 ? ` Barely ahead of ${nm(n2.team_id)} (${pct(n2.title)}).` : ''),
      teams: [fav.team_id], tone: 'accent' });

    // movers (playoff odds) since the reference week
    const mv = T.map((r) => ({ r, d: this.raceDelta(r.team_id, 'playoff'), dt: this.raceDelta(r.team_id, 'title') })).filter((x) => x.d != null);
    if (mv.length) {
      const up = [...mv].sort((a, b) => b.d - a.d)[0], dn = [...mv].sort((a, b) => a.d - b.d)[0];
      const prev = (x) => x.r.playoff - x.d;
      if (up.d >= 0.01) out.push({ id: 'riser', kicker: `Biggest riser ${this.raceMoveTxt}`, head: nm(up.r.team_id), big: `▲ ${Math.round(up.d * 100)}`, bigSub: 'pts of playoff odds',
        body: `Playoff odds went from ${pct(prev(up))} to ${pct(up.r.playoff)}. Title odds ${this.racePts(up.dt)} pts to ${pct(up.r.title)}.`,
        teams: [up.r.team_id], tone: 'up' });
      if (dn.d <= -0.01) out.push({ id: 'faller', kicker: `Biggest drop ${this.raceMoveTxt}`, head: nm(dn.r.team_id), big: `▼ ${Math.round(-dn.d * 100)}`, bigSub: 'pts of playoff odds',
        body: `Playoff odds went from ${pct(prev(dn))} to ${pct(dn.r.playoff)}. Title odds ${this.racePts(dn.dt)} pts to ${pct(dn.r.title)}.`,
        teams: [dn.r.team_id], tone: 'down' });
    }

    // game of the week: the stakes-week game that moves the league's odds the most
    const g = (o.games || [])[0];
    if (g) {
      const side = (tid) => { const s = this.oddsFor(tid)?.stakes; return s && s.playoff_w != null ? `${nm(tid)}: ${pct(s.playoff_w)} with a win, ${pct(s.playoff_l)} with a loss.` : ''; };
      out.push({ id: 'game', kicker: `Game of the week · week ${o.stakes_mp || o.mp}`, head: `${nm(g.a)} vs ${nm(g.b)}`,
        big: `${Math.round(g.lev_playoff * 100)}`, bigSub: 'pts of playoff odds on the line',
        body: `The result moves the whole league's playoff odds by ${Math.round(g.lev_playoff * 100)} pts combined (title odds ${Math.round(g.lev_title * 100)}). ${side(g.a)} ${side(g.b)}`.trim(),
        teams: [g.a, g.b], tone: 'accent', vs: Math.round(g.p_a * 100) });
    }

    // bubble / clinch watch
    const done = T.filter((r) => r.clinched_playoffs || r.eliminated);
    const bub = [...T].filter((r) => !r.clinched_playoffs && !r.eliminated && r.playoff > 0.05 && r.playoff < 0.9).sort((a, b) => b.playoff - a.playoff);
    if (bub.length) {
      const spots = Math.max(1, o.n_playoff - T.filter((r) => r.clinched_playoffs || r.playoff >= 0.9).length);
      out.push({ id: 'bubble', kicker: `On the bubble · ${o.n_playoff} of ${T.length} make it`, head: 'The fight for the last spots',
        big: `${bub.length} for ${spots}`, bigSub: `teams for ${spots === 1 ? 'one open spot' : 'the open spots'}`,
        body: bub.map((r) => `${nm(r.team_id)} ${pct(r.playoff)}`).join(', ') + '.'
          + (done.length ? ` Already settled: ${done.map((r) => `${nm(r.team_id)} (${r.clinched_playoffs ? 'clinched' : 'eliminated'})`).join(', ')}.` : ''),
        teams: bub.map((r) => r.team_id), tone: 'neutral' });
    }

    // remaining schedule strength
    const sc = T.filter((r) => r.sos != null);
    if (sc.length > 1) {
      const hard = [...sc].sort((a, b) => b.sos - a.sos)[0], easy = [...sc].sort((a, b) => a.sos - b.sos)[0];
      const f = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
      out.push({ id: 'schedule', kicker: `Schedule · ${hard.weeks_left} weeks left`, head: `${nm(hard.team_id)} has the toughest road`,
        big: f(hard.sos), bigSub: 'opponent pts/week vs average',
        body: `Remaining opponents project ${f(hard.sos)} pts a week above the league average. Easiest road: ${nm(easy.team_id)} (${f(easy.sos)}).`,
        teams: [hard.team_id, easy.team_id], tone: 'neutral' });
    }
    return out;
  },
  raceInsight(id) { return this.raceInsights.find((x) => x.id === id) || null; },
  raceToneStyle(tone) {
    const c = tone === 'up' ? '--good' : tone === 'down' ? '--bad' : tone === 'accent' ? '--s1' : '--ink2';
    return `color: var(${c})`;
  },
};
