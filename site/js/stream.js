/* History › Streaming: is dropping a player to fill the games cap worth it? (stream.json, built by
   pipeline/stream.py). Every number is league history; the live weekly verdict comes later. */
window.Stream = {
  stData: null, stSeason: 'all', stMult: 1, stTeam: null, stLimit: 12,
  async loadStream() {
    if (!this.stData) this.stData = await fetch('data/stream.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  get stSeasons() { return Object.keys(this.stData?.seasons || {}).map(Number).sort((a, b) => b - a); },
  get stDone() { return this.stSeasons.filter((s) => this.stData.seasons[s].complete); },
  stS(s) { return this.stData?.seasons?.[s]; },
  stName(s, tid) { return this.stS(s)?.teams?.[tid]?.name || `Team ${tid}`; },
  stOwnerTeam(s, owner) { return Object.entries(this.stS(s)?.teams || {}).find(([, t]) => t.owner_id === owner)?.[0] || null; },
  // ---- headline numbers over finished seasons
  get stHead() {
    return memo('stHead', [this.stData], () => {
      const S = this.stDone.map((s) => this.stS(s));
      if (!S.length) return null;
      const sum = (f) => S.reduce((a, x) => a + f(x), 0);
      const recent = this.stDone.slice(0, 3).map((s) => this.stS(s));  // the last 3 finished seasons
      const rsum = (f) => recent.reduce((a, x) => a + f(x), 0);
      const lev = (k, f) => { const v = S.map((x) => x.leverage?.[k]?.[f]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
      const team_seasons = sum((x) => Object.keys(x.teams).length);
      return {
        seasons: S.length, losses: sum((x) => x.losses), unused: sum((x) => x.missed_sum.n), flip: sum((x) => x.missed_sum.flip),
        flipGames: sum((x) => x.missed_sum.flip_games), changed: sum((x) => x.missed_sum.changed),
        flipPerTeam: sum((x) => x.missed_sum.flip) / team_seasons,
        drops: rsum((x) => x.drop_sum.n), zero: rsum((x) => x.drop_sum.zero), big: rsum((x) => x.drop_sum.big),
        quick: rsum((x) => x.drop_sum.quick_readd), claimed: rsum((x) => x.drop_sum.claimed), rivalBig: rsum((x) => x.drop_sum.rival_big),
        recentLabel: `${fmt.seasonLabel(this.stDone[Math.min(2, this.stDone.length - 1)])} to ${fmt.seasonLabel(this.stDone[0])}`,
        winPlayoff: lev('all', 'playoff'), winTitle: lev('all', 'title'),
        bubblePlayoff: lev('bubble', 'playoff'), settledPlayoff: lev('settled', 'playoff'),
        ppw: this.stData.ppw, bench: this.stBenchShare(this.stLeagueDepth),
      };
    });
  },
  // ---- depth: share of the Nth-best player's games that counted, league-wide (all seasons, weighted)
  get stLeagueDepth() {
    return memo('stLeagueDepth', [this.stData], () => {
      const c = Array(15).fill(0), g = Array(15).fill(0);
      this.stSeasons.forEach((s) => {
        const x = this.stS(s);
        x.depth.forEach((v, i) => { if (v != null) { c[i] += v * x.depth_n[i]; g[i] += x.depth_n[i]; } });
      });
      return c.map((v, i) => (g[i] ? v / g[i] : null));
    });
  },
  stBenchShare(d) { const v = (d || []).slice(10, 14).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; },
  get stTeamOpts() {
    const s = this.stSeasons[0];
    return Object.entries(this.stS(s)?.teams || {}).map(([id, t]) => ({ id, name: t.name })).sort((a, b) => a.name.localeCompare(b.name));
  },
  get stTeamSel() {
    const s = this.stSeasons[0];
    return this.stTeam || (this.myOwner && this.stOwnerTeam(s, this.myOwner)) || null;
  },
  // ---- plain league lessons (History page)
  get stLessons() {
    return memo('stLessons', [this.stData], () => {
      const H = this.stHead, latest = this.stSeasons[0], w = this.stData?.wire || {};
      if (!H) return null;
      const near = (rows) => {  // players at or above the wire's level: the two top buckets pooled
        const r = (rows || []).filter((x) => x.lo >= -5 && x.n), n = r.reduce((a, x) => a + x.n, 0);
        return n ? { rate: r.reduce((a, x) => a + x.rate * x.n, 0) / n, n, readd: r.reduce((a, x) => a + (x.readd || 0) * x.n, 0) / n } : null;
      };
      return {
        bench: H.bench, benchNow: this.stBenchShare(this.stS(latest)?.depth), latest,
        claimAll: near(w.all), claimNow: near(w.latest), winBubble: H.bubblePlayoff, winSettled: H.settledPlayoff,
      };
    });
  },
  // ---- who's safe to drop: one team's roster, from this week's live verdicts
  get stRosterTeam() {
    const ids = Object.keys(this.stLive?.teams || {});
    const mine = this.myOwner != null ? String(this.myTeamId(this.live?.season) ?? '') : '';
    return this.stTeam && ids.includes(String(this.stTeam)) ? String(this.stTeam) : ids.includes(mine) ? mine : ids[0] || null;
  },
  get stRosterOpts() {
    return Object.keys(this.stLive?.teams || {}).map((id) => ({ id, name: this.tname(+id, this.live?.season) || `Team ${id}` }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
  stRosterRows(T) {
    const order = { keep: 0, close: 1, stream: 2, hurt: 3 };
    return [...(T?.depth || [])].sort((a, b) => order[a.tag] - order[b.tag] || b.ros - a.ros);
  },
  get stRoster() {
    const T = this.stLive?.teams?.[this.stRosterTeam];
    if (!T) return null;
    return { T, rows: this.stRosterRows(T) };
  },
  stTag: {
    keep: { label: "Don't drop", color: 'var(--bad)' },
    close: { label: 'Close weeks only', color: 'var(--warn)' },
    stream: { label: 'Stream slot', color: 'var(--good)' },
    hurt: { label: 'Hurt: IR or drop', color: 'var(--muted)' },
  },
  stGames(pts) { const g = Math.max(1, Math.round(pts / Math.max(this.stLive?.best_fa || 30, 20))); return `${g} extra game${g === 1 ? '' : 's'}`; },
  // one plain sentence per player
  stKeepWhy(r) {
    const bar = fmt.n(this.stLive?.best_fa || 30, 0), claim = fmt.pct(r.claim, 0);
    const better = r.gap > 0 ? `${fmt.n(r.gap, 1)} FP/g better than the wire (~${bar})` : `no better than the wire (~${bar} FP/g)`;
    if (r.tag === 'hurt') return `Expected to play only ${fmt.pct(r.avail, 0)} of his games the rest of the way. Put him on IR if a slot is open; otherwise he's the cheapest drop on paper, but a rival grabs him ${claim} of the time.`;
    if (r.tag === 'stream') return (r.need || 0) < 5
      ? `He's ${better}, so dropping him costs next to nothing: any stream that adds points this week is worth it.`
      : `He's ${better}, so dropping him costs little: a stream adding ${r.need}+ pts this week covers it.`;
    if (r.tag === 'close' && (r.need || 0) < 15) return `He's ${better} per game, but he plays only ~${fmt.pct(r.avail, 0)} of his games, so over the season he counts about the same as a healthy pickup. Fine to drop for a close week; a rival grabs him ${claim} of the time.`;
    if (r.tag === 'close') return `He's ${better}. Drop him only in a close week when the stream adds ${r.need}+ pts (about ${this.stGames(r.need)}). A rival grabs him ${claim} of the time.`;
    return r.need == null
      ? `He's ${better}, and your odds hardly depend on this week, so no stream is worth losing him.`
      : `He's ${better}. A stream would need to add ${r.need}+ pts this week (about ${this.stGames(r.need)}) to be worth losing him, which ${r.need >= 120 ? 'basically never happens' : 'only a big multi-game stream in a close week does'}.`;
  },
  // ---- team card: games you can't fill yet, the 2nd move, and if-then plans
  stShortTxt(T) {
    const n = T.short_after ?? T.short_now;
    if (!n) return T.short_now ? 'The best move below fills your cap.' : '';
    return `Even after the best move below you're ${n} cap game${n === 1 ? '' : 's'} short.`;
  },
  stDay(d) { return d ? new Date(d + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short' }) : ''; },
  stIfHead(x, T) {
    const after = T?.pairs?.length ? ' even after the move above' : '';
    return `If ${x.player.name} sits ${this.stDay(x.date)} (${fmt.pct(x.p, 0)} to play)` + (x.short ? `, you'd be ${x.short} game${x.short === 1 ? '' : 's'} short${after}` : `, your cap still fills${after}`);
  },
  stIfBody(T, x) {
    const p = x.move, k = T.primary;
    if (!p) return `No free agent adds 5+ pts from ${this.stDay(x.date)} on, so ride it out.`;
    return `Best fix: add ${p.add.name}, drop ${p.drop.name}: +${fmt.n(p.gain_pts, 0)} pts, win ${fmt.pct(p.p0, 0)} → ${fmt.pct(p.p1, 0)} (${this.stOdds(p.gain[k])} ${k} odds), long-run cost ${this.stOdds(p.cost[k] + p.rival[k])}.`;
  },
  stIfColor(v) { return v === 'Make the move' ? 'var(--good)' : v === 'Ride it out' ? 'var(--bad)' : 'var(--muted)'; },
  // ---- missed chances and drops lists
  get stMissed() {
    return memo('stMissed', [this.stData, this.stSeason], () => this.stSeasons.filter((s) => this.stSeason === 'all' || s === +this.stSeason)
      .flatMap((s) => this.stS(s).missed.filter((m) => m.flip).map((m) => ({ ...m, season: s })))
      .sort((a, b) => (b.changed ? 1 : 0) - (a.changed ? 1 : 0) || b.season - a.season || b.stake_playoff - a.stake_playoff));
  },
  get stDropRows() {
    return this.stSeasons.map((s) => ({ s, ...this.stS(s).drop_sum, complete: this.stS(s).complete }));
  },
  get stDropTop() {
    return memo('stDropTop', [this.stData, this.stSeason], () => this.stSeasons.filter((s) => this.stSeason === 'all' || s === +this.stSeason)
      .flatMap((s) => this.stS(s).drop_top.map((d) => ({ ...d, season: s }))).sort((a, b) => b.lost - a.lost).slice(0, 10));
  },
  stPct(x, d = 0) { return x == null ? '–' : fmt.pct(x, d); },
  // ---- live: this week's stream-or-keep verdict for the team page (stream_live.json, from the live refresh)
  stLive: null,
  async loadStreamLive() {
    this.stLive = await fetch('data/stream_live.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  get teamStream() { return this.T && this.isLiveSeason ? this.stFor(this.T.team_id) : null; },
  // a team's verdict, only while it's for the live week
  stFor(tid) {
    if (tid == null || !this.stLive || this.live?.mp !== this.stLive.mp || !this.live?.active) return null;
    return this.stLive.teams?.[tid] || null;
  },
  // the best pair worth showing outside the team page (Waivers, matchup): a stream or free add that moves the needle
  stTop(tid) {
    const T = this.stFor(tid), p = T?.pairs?.[0];
    return p && (p.verdict === 'Stream it' || p.verdict === 'Free add') ? { T, p } : null;
  },
  stTeamLink(tid) {
    const o = this.seasons[this.live?.season]?.teams.find((t) => t.team_id === +tid)?.owner_id;
    return o ? this.teamHref(o) : '#/teams';
  },
  // both sides of a matchup chasing the same free agent
  stRace(m) {
    const h = m && this.stTop(m.home.team_id), w = m && this.stTop(m.away.team_id);
    if (!h || !w || h.p.add.id !== w.p.add.id) return '';
    return h.p.add.status === 'WAIVERS'
      ? `Both teams' best stream is ${h.p.add.name}, and he's on waivers: the team higher in waiver order gets him.`
      : `Both teams' best stream is ${h.p.add.name}: whoever adds him first gets him.`;
  },
  stPairTitle(p) { return `Add ${p.add.name} (${p.add.team})` + (p.add.status === 'WAIVERS' ? ' · waiver claim' : ''); },
  stPairSub(p) {
    const g = p.add_games != null ? ` · games left ${p.add_games} vs ${p.drop_games}` : '';
    return `${p.ir_move ? `move ${p.drop.name} to IR` : `drop ${p.drop.name}`} · +${fmt.n(p.gain_pts, 0)} pts${g} · win ${fmt.pct(p.p0, 0)} → ${fmt.pct(p.p1, 0)}`;
  },
  stNone(T) {
    return T.why_none === 'cap_full' ? 'You’ve used every cap game this week, so an add can’t score for you until next week.'
      : T.why_none === 'week_over' ? 'No games left this week, so there’s nothing to stream.'
      : `No add/drop gains 5+ points ${this.stLive?.bye ? 'in ' : ''}${this.stWk}, so there’s nothing worth streaming.`;
  },
  stOdds(x, d = 1) { if (x == null) return '–'; const t = Math.abs(x * 100).toFixed(d); return (+t === 0 ? '' : x > 0 ? '+' : '−') + t + '%'; },
  stVerdictColor(v) { return v === 'Stream it' || v === 'Free add' ? 'var(--good)' : v === 'Keep him' ? 'var(--bad)' : 'var(--muted)'; },
  stOddsLabel(T) { return T.primary === 'title' ? 'title' : 'playoff'; },
  // the week the verdicts are for: this week, or the next week with games during a bye
  get stWk() { return this.stLive?.bye ? `week ${this.stLive.plan_mp}` : 'this week'; },
  stHeadTxt(T) {
    const wk = this.stWk, pre = this.stLive?.bye ? `Week ${this.live?.mp} is a bye, so this plans for week ${this.stLive.plan_mp}. ` : '';
    return pre + (T.decided ? `You're ${fmt.pct(T.p0, 0)} to win ${wk}: it looks decided, so a stream mostly just costs the player.`
      : `You're ${fmt.pct(T.p0, 0)} to win ${wk} · a win is worth ${this.stOdds(T.per_win.playoff)} playoff, ${this.stOdds(T.per_win.title)} title odds`);
  },
  // one line on why, in the user's terms
  stWhy(T, p) {
    const k = T.primary, g = p.gain[k];
    const wv = p.add.status === 'WAIVERS' ? ` He's on waivers: he can't play until the claim clears tomorrow, and a team ahead of you in waiver order could take him first.` : '';
    if (p.ir_move) return `${p.drop.name} is out, and you have an open IR slot: move him there and add ${p.add.name} without dropping anyone. +${fmt.n(p.gain_pts, 0)} pts this week (${this.stOdds(g)} ${k} odds); when ${p.drop.name} is back, cut whoever is weakest then.${wv}`;
    const week = T.decided || Math.abs(p.p1 - p.p0) < 0.01
      ? `${this.stWk} is basically decided, so the extra points barely move anything`
      : `+${fmt.n(p.gain_pts, 0)} pts takes you from ${fmt.pct(p.p0, 0)} to ${fmt.pct(p.p1, 0)} to win, worth ${this.stOdds(g)} ${k} odds`;
    const later = p.loss_pw <= 0
      ? `${p.add.name} also projects to count as much or more the rest of the way, so there's no long-run cost`
      : `${p.drop.name} would still count ~${fmt.n(p.loss_pw, 0)} pts a week more than ${p.add.name}, but only if a rival claims him (${fmt.pct(p.claim, 0)} chance); otherwise you re-add him after waivers, so the long-run cost is ${this.stOdds(p.cost[k])} ${k} odds`;
    const rival = p.claimant != null && Math.abs(p.rival[k]) >= 0.0005
      ? `, plus ${this.stOdds(p.rival[k])} for making that rival stronger` : '';
    return `${week[0].toUpperCase() + week.slice(1)}. ${later[0].toUpperCase() + later.slice(1)}${rival}.${wv}`;
  },
  stCause(m) { return m.cause === 'games' ? `roster was ${m.deficit} game${m.deficit === 1 ? '' : 's'} short of the cap` : 'games left on the bench'; },
};
