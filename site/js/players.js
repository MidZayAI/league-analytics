/* Players: everyone who played an NBA game this season (players_{season}.json, built by pipeline/players.py).
   Names start with pl so they never clash with other mixins. Points are fantasy points. */
// "an 18", "a 17"
const plAn = (m) => { const t = fmt.n(m, 0); return `${/^(8|11$|18$)/.test(t) ? 'an' : 'a'} ${t}`; };
const plLast = { p: null, pair: null };
const PL_G = { date: 0, mp: 1, opp: 2, min: 3, pts: 4, proj: 5, kind: 6, tid: 7, use: 8 };
// last five games vs projection, points a game
const PL_HEAT = [
  { id: 'fire', min: 10, label: 'On fire', c: '--s2', w: 30 }, { id: 'hot', min: 5, label: 'Hot', c: '--s2', w: 16 },
  { id: 'steady', min: -5, label: 'On track', c: '--ink2', w: 8 }, { id: 'cold', min: -10, label: 'Cold', c: '--s1', w: 16 },
  { id: 'ice', min: -Infinity, label: 'Ice cold', c: '--s1', w: 30 },
];
const PL_COLS = [
  { k: 'fpg', label: 'Avg', long: 'points per game', d: 1, tip: 'Points per game over every NBA game he has played this season.' },
  { k: 'tot', label: 'Total', long: 'total points', d: 0, tip: 'Total points this season, whoever had him.' },
  { k: 'l5', label: 'Last 5', long: 'last 5 games', d: 1, tip: 'Points per game over his last five games.' },
  { k: 'heat', label: 'Hot/cold', long: 'hot or cold', d: 1, signed: true, tip: 'Last five games vs projection, points a game. 10+ is on fire, 5 to 10 hot, within 5 on track; cold is the same below zero.' },
  { k: 'luck', label: 'vs proj', long: 'season vs projection', d: 1, signed: true, tip: 'Points a game above or below projection all season, only in games played while a league team had him.' },
  { k: 'steady', label: 'Steady', long: 'steadiness', d: 0, tip: '100 = scores about the same every night, 0 = the biggest swings. Needs 10 games.' },
  { k: 'gp', label: 'Games', long: 'games played', d: 0, tip: 'NBA games played this season.' },
];
// share image titles: sorted high to low, low to high
const PL_HEADS = { fpg: ['Top players', 'Lowest averages'], tot: ['Most points', 'Fewest points'], l5: ['Best last 5 games', 'Worst last 5 games'],
  heat: ['Hottest players', 'Coldest players'], luck: ['Beating projections', 'Missing projections'], steady: ['Steadiest players', 'Biggest swings'], gp: ['Most games', 'Fewest games'] };

window.Players = {
  plData: null, plCache: {}, plReady: false, plHist: null, plErr: false, plSort: 'fpg', plAsc: false, plQ: '', plWho: 'all', plBd: 'all', plTeam: 'all', plPos: 'all', plMin: 5, plMax: 40, plId: null, plVs: null, plPick: null, plPickQ: '', plWk: null, plScroll: 0,
  plCols: PL_COLS,
  async plLoad(force = false) {
    if (!this.meta) return;
    const s = this.season;
    if (!this.plCache[s] || force) {
      const get = async (f) => { const r = await fetch(`data/${f}.json`, { cache: 'no-cache' }).catch(() => null); return r?.ok ? r.json().catch(() => null) : null; };
      const [d, h] = await Promise.all([get(`players_${s}`), this.plHist && !force ? this.plHist : get('players_seasons')]);
      if (h) this.plHist = rawData(h);
      if (d) this.plCache[s] = rawData(d);
      if (s !== this.season) return;  // the season changed while this was loading
    }
    this.plErr = !this.plCache[s];
    this.plData = this.plCache[s] || null;
    if (this.page === 'players') this.plUrl();
  },
  // a refresh only changes the season being played
  plRefresh() {
    if (!this.plReady) return;
    if (this.season === this.meta.current_season) this.plLoad(true);
    else delete this.plCache[this.meta.current_season];
  },
  // past seasons carry ?s=2024 in the address, so a copied link opens the same season
  plUrl() {
    const h = location.hash.split('?')[0], to = this.season === this.meta.current_season ? h : `${h}?s=${this.season}`;
    if (/^#\/players/.test(h) && to !== location.hash) history.replaceState(null, '', to);
  },
  get plDone() { return !!this.plData?.done; },
  // how far the numbers go: a date, or the season and a note that its projections were worked out afterwards
  get plWhen() { return this.plDone ? `${fmt.seasonLabel(this.plData?.season)} · projections rebuilt` : `through ${fmt.date(this.plData?.through)}`; },
  plSeasons(p) { return [...(this.plHist?.[p.id] || [])].reverse().map(([s, fpg, gp, rk]) => ({ s, fpg, gp, rk })); },
  // #/players is the list, #/players/<id> one player. Going back to the list returns to where you were in it.
  // #/players/<id>/vs/<id> compares two; without the second id it asks for one
  async plRoute(id, at = null, vs = null) {
    const back = this.plId && !id, s = +(/[?&]s=(\d{4})/.exec(location.hash)?.[1] || 0);
    if (s && s !== this.season && this.meta.seasons.includes(s)) await this.selectSeason(s);
    if (at != null && id) this.plScroll = at;
    this.plId = id ? +id : null;
    this.plVs = id && vs !== null ? (+vs === +id || (this.plData?.season === this.season && !this.plById(+vs)) ? 0 : +vs || 0) : null;
    this.plPick = this.plVs === 0 ? 'b' : null;
    this.plPickQ = '';
    this.plWk = null;
    preloadShareLib();
    await this.plLoad();
    if (this.plVs && !this.plById(this.plVs)) { this.plVs = 0; this.plPick = 'b'; }
    if (back && this.plScroll) setTimeout(() => scrollTo({ top: this.plScroll }), 60);
  },
  plById(id) { return this.plData?.players.find((p) => p.id === id); },
  plLogo(tid) { return this.logoOf(tid, this.plData?.season); },
  plTeamName(tid) { return tid ? this.tname(tid, this.plData?.season) : 'Free agent'; },
  plVal(p, k) { const c = PL_COLS.find((x) => x.k === k), v = p[k]; return v == null ? '–' : c.signed ? fmt.signed(v, c.d) : fmt.n(v, c.d); },
  plSortBy(k) { if (this.plSort === k) this.plAsc = !this.plAsc; else { this.plSort = k; this.plAsc = false; } this.plMax = 40; },
  get plCol() { return PL_COLS.find((c) => c.k === this.plSort); },

  // ---------- hot or cold
  plHeat(p) {
    if (p?.heat == null || p.stale) return null;
    const h = PL_HEAT.find((x) => p.heat >= x.min);
    return { ...h, style: `color: var(${h.c}); background: color-mix(in srgb, var(${h.c}) ${h.w}%, transparent)` };
  },
  // what's behind a run: more (or fewer) minutes, or scoring more (or less) per minute, against his season before it
  plWhy(p) {
    const r = p?.run;
    if (!r || Math.abs(p.heat) < 5) return null;
    const t = r.by_min + r.by_rate;
    if (Math.sign(t) !== Math.sign(p.heat) || Math.abs(t) < 3) return null;
    const s = r.by_min / t, up = t > 0, kind = s >= 0.6 ? 'minutes' : s <= 0.4 ? 'scoring' : 'both';
    const short = { minutes: `Mostly ${up ? 'more' : 'fewer'} minutes`, scoring: `Mostly scoring ${up ? 'more' : 'less'} per minute`,
      both: up ? 'More minutes, more per minute' : 'Fewer minutes, less per minute' }[kind];
    return { kind, short, next: r.next };
  },
  plBehind(p) {
    const w = this.plWhy(p);
    if (w) return this.plDone ? `${w.short}.` : `${w.short}. Runs like this usually settle near ${fmt.n(w.next, 0)} a game.`;
    if (p?.heat == null || Math.abs(p.heat) < 5 || p.run) return '';
    return p.games.slice(-5).filter((g) => !g[PL_G.min]).length > 1 ? 'What’s behind it will show once his minutes are in.' : 'Too few earlier games to say what’s behind it.';
  },
  plSays(p) {
    if (p.heat == null) return `Only ${p.gp} game${p.gp === 1 ? '' : 's'}${this.plDone ? '' : ' so far'}, so there’s no hot or cold reading.`;
    if (p.stale) return this.plDone ? 'Didn’t play in the final two weeks, so there’s no hot or cold reading.' : 'Hasn’t played in over two weeks, so there’s no hot or cold reading.';
    return `${fmt.n(p.l5, 1)} a game over his last 5, ${fmt.n(Math.abs(p.heat), 1)} ${p.heat < 0 ? 'under' : 'over'} projection. ${this.plBehind(p)}${p.rk ? ` ${fmt.ord(p.rk)} in average, ${fmt.ord(p.rk_tot)} in total points.` : ''}`;
  },
  // who's rostered: everyone, on a league team now, a free agent now, or never on a team this season
  get plWhos() { return this.plDone ? [['all', 'Everyone'], ['on', 'Rostered at the end'], ['fa', 'Unowned at the end'], ['never', 'Never rostered']]
    : [['all', 'Everyone'], ['on', 'Rostered now'], ['fa', 'Free agents now'], ['never', 'Never rostered']]; },
  plIsWho(p, w) { return w === 'all' || (w === 'on' ? !!p.tid : w === 'fa' ? !p.tid : !p.ever); },
  // a team and "free agents" can't both hold: choosing one clears the other
  plSetWho(w) { this.plWho = w; if (w !== 'all') this.plTeam = 'all'; },
  plSetTeam(t) { this.plTeam = t; if (t !== 'all') this.plWho = 'all'; },
  get plBar() { return fmt.n(this.plData?.bar, 0); },
  // the five hottest and coldest players worth a roster spot: hot = likely to settle above replacement level once the
  // streak fades, cold = averaged more than that before it
  get plBoard() {
    const d = this.plData;
    if (!d) return [];
    return memo('plBoard', [d, this.plBd], () => {
      const P = d.players.filter((p) => this.plIsWho(p, this.plBd) && !p.stale && p.heat != null && (p.heat > 0 ? p.set : p.pre) >= d.bar).sort((a, b) => b.heat - a.heat);
      return [{ id: 'hot', label: 'Hottest', c: 'var(--s2)', rows: P.filter((p) => p.heat >= 5).slice(0, 5) },
        { id: 'cold', label: 'Coldest', c: 'var(--s1)', rows: P.filter((p) => p.heat <= -5).reverse().slice(0, 5) }];
    });
  },

  // ---------- the list
  get plRows() {
    const d = this.plData;
    if (!d) return [];
    return memo('plRows', [d, this.plSort, this.plAsc, this.plQ, this.plWho, this.plTeam, this.plPos, this.plMin], () => {
      const q = this.plQ.trim().toLowerCase(), k = this.plSort, dir = this.plAsc ? 1 : -1;
      return d.players.filter((p) => (q ? p.name.toLowerCase().includes(q) : p.gp >= +this.plMin)
          && this.plIsWho(p, this.plWho) && (this.plTeam === 'all' || p.tid === +this.plTeam) && (this.plPos === 'all' || p.pos === this.plPos)
          && !(k === 'heat' && p.stale))
        .sort((a, b) => (a[k] == null) - (b[k] == null) || dir * (a[k] - b[k]) || b.fpg - a.fpg)
        .map((p, i) => ({ ...p, n: i + 1 }));
    });
  },
  get plTeams() { return [...(this.seasons[this.plData?.season]?.teams || [])].sort((a, b) => a.name.localeCompare(b.name)); },
  // the filters in words, for the line under the list title and the share image
  get plFilterTxt() {
    const pos = { G: 'guards', F: 'forwards', C: 'centers' }[this.plPos], q = this.plQ.trim();
    return [this.plWho === 'all' ? '' : this.plWhos.find((w) => w[0] === this.plWho)[1].toLowerCase(), this.plTeam === 'all' ? '' : this.plTeamName(+this.plTeam), pos, q ? `“${q}”` : +this.plMin > 1 ? `${this.plMin}+ games` : ''].filter(Boolean).join(' · ');
  },
  // one bar per week: height = his average, colour = against his projection
  plStrip(p) {
    const by = Object.fromEntries(p.wk.map((w) => [w[0], w]));
    return (this.plData?.weeks || []).map((mp) => {
      const w = by[mp];
      if (!w) return { mp, h: 0, c: 'var(--axis)', tip: `Week ${mp}: didn’t play` };
      const e = w[2] == null ? 0 : w[1] - w[2];
      return { mp, h: Math.max(8, Math.min(100, (w[1] / 75) * 100)), c: e >= 5 ? 'var(--s2)' : e <= -5 ? 'var(--s1)' : 'var(--data-2)',
        tip: `Week ${mp}: ${fmt.n(w[1], 1)} a game in ${w[3]}${w[2] == null ? '' : `, projected ${fmt.n(w[2], 1)}`}` };
    });
  },
  plSub(p) {
    const n = this.plData?.season === this.meta?.current_season && p.inj ? this.injShortNote(p.id) : '';
    const inj = !p.inj ? '' : n ? `${p.inj === 'Out' ? 'out' : p.inj.toLowerCase()}, ${n}` : p.inj === 'Out' && p.ret ? `out, back ${fmt.date(p.ret)}` : p.inj.toLowerCase();
    return [p.pro, p.pos, p.tid ? '' : 'free agent', inj].filter(Boolean).join(' · ');
  },
  plTone(v, band = 1) { return v == null || Math.abs(v) < band ? '' : `color: var(${v > 0 ? '--good' : '--bad'})`; },

  // ---------- share images
  plShareRow(p, extra) {
    return { key: p.id, hs: this.headshot(p.id), logo: p.tid ? this.plLogo(p.tid) : null, name: p.name, sub: p.tid ? this.plTeamName(p.tid) : `Free agent · ${p.pro}`,
      mine: !!p.tid && this.isMine(p.tid, this.plData?.season), strip: this.plStrip(p), ...extra };
  },
  plShareHot() {
    const row = (p) => this.plShareRow(p, { txt: fmt.signed(p.heat, 1), line: [`${fmt.n(p.l5, 1)} a game`, p.tid ? '' : 'Free agent', this.plWhy(p)?.short || (p.tid ? this.plTeamName(p.tid) : '')].filter(Boolean).join(' · ') });
    this.shareStart({ kind: 'plhot', title: 'Hot and cold players', slug: `hot-and-cold${this.plDone ? `-${this.plData?.season}` : ''}`, head: this.plDone ? 'Hot and cold finishes' : 'Hot and cold',
      sub: `Last 5 games${this.plDone ? ' of the season' : ''} vs projection${this.plBd === 'all' ? '' : this.plBd === 'on' ? ' · rostered players' : ' · free agents'} · ${this.plWhen}`,
      groups: this.plBoard.filter((g) => g.rows.length).map((g) => ({ ...g, rows: g.rows.map(row) })),
      note: `Only players worth a roster spot: above ${this.plBar} a game, what the best free agents average, ${this.plDone ? 'after a hot streak fades' : 'once a hot streak fades'} or before a cold one.` });
  },
  plShareTop() {
    const c = this.plCol, all = this.plRows.filter((p) => p[c.k] != null), side = this.plAsc ? -1 : 1;
    if (!all.length) return;
    // "Beating projections" lists only players above zero, "Missing" only those below
    const own = c.signed ? all.filter((p) => p[c.k] * side > 0) : all, rows = (own.length ? own : all).slice(0, 10);
    const head = own.length ? PL_HEADS[c.k][this.plAsc ? 1 : 0] : c.k === 'heat' ? 'Last 5 vs projection' : 'Season vs projection';
    const tone = (v) => (c.k === 'heat' ? `var(${v > 0 ? '--s2' : '--s1'})` : !c.signed || Math.abs(v) < 1 ? 'var(--ink)' : v > 0 ? 'var(--good)' : 'var(--bad)');
    this.shareStart({ kind: 'pltop', title: head, slug: `players-${c.k}`, head,
      sub: [c.k === 'heat' ? 'Last 5 games vs projection' : c.long.charAt(0).toUpperCase() + c.long.slice(1), this.plFilterTxt, this.plWhen].filter(Boolean).join(' · '),
      rows: rows.map((p) => this.plShareRow(p, { n: p.n, txt: this.plVal(p, c.k), color: tone(p[c.k]),
        small: c.k === 'fpg' ? (Math.abs(p.heat) >= 5 && this.plHeat(p)?.label) || '' : `${fmt.n(p.fpg, 1)} avg` })),
      note: 'Bars are his average each week. Orange = 5+ over projection, blue = 5+ under.' });
  },

  // ---------- one player's page (#/players/<id>)
  get plP() { return this.plId ? this.plById(this.plId) : null; },
  // share of players (with enough games) he is ahead of on a stat
  plAhead(p, k, min = 10) {
    const v = this.plData?.players.filter((x) => x[k] != null && x.gp >= min).map((x) => x[k]);
    return p[k] == null || p.gp < min ? null : v.filter((x) => x < p[k]).length / Math.max(v.length - 1, 1);
  },
  // every week with its games: his average against his projection
  plWeeks(p) {
    if (!p) return [];
    const by = Object.fromEntries(p.wk.map((w) => [w[0], w])), top = Math.max(...p.wk.flatMap((w) => [w[1], w[2] || 0]), 20) * 1.04;
    return this.plData?.weeks.map((mp) => {
      const w = by[mp];
      if (!w) return { mp, none: true, bye: this.plData?.bye.includes(mp) };
      const e = w[2] == null ? 0 : w[1] - w[2];
      return { mp, avg: w[1], proj: w[2], n: w[3], d: w[2] == null ? null : e, h: Math.max(2, (w[1] / top) * 100), ph: w[2] == null ? null : (w[2] / top) * 100,
        c: e >= 5 ? 'var(--s2)' : e <= -5 ? 'var(--s1)' : 'var(--data-2)', bye: this.plData?.bye.includes(mp) };
    });
  },
  get plWeekSel() { const p = this.plP; return p?.wk.some((w) => w[0] === this.plWk) ? this.plWk : p?.wk[p.wk.length - 1]?.[0]; },
  plGame(g) {
    const u = g[PL_G.use], bye = this.plData?.bye.includes(g[PL_G.mp]);
    return { date: fmt.date(g[PL_G.date]), mp: g[PL_G.mp], opp: g[PL_G.opp], min: g[PL_G.min], pts: g[PL_G.pts], proj: g[PL_G.proj], tid: g[PL_G.tid],
      d: g[PL_G.proj] == null ? null : g[PL_G.pts] - g[PL_G.proj], est: g[PL_G.kind] === 0,
      note: !g[PL_G.tid] ? 'free agent' : bye ? 'bye week' : { c: 'counted', b: 'on the bench', x: 'past the games cap' }[u] || '' };
  },
  plWeekGames(p) { return p ? p.games.filter((g) => g[PL_G.mp] === this.plWeekSel).map((g) => this.plGame(g)) : []; },
  // best and worst nights, by points
  plNights(p) {
    if (!p) return [];
    const s = [...p.games].sort((a, b) => b[PL_G.pts] - a[PL_G.pts]), n = Math.min(3, Math.floor(s.length / 2));
    return [{ id: 'best', label: 'Best games', c: 'var(--s2)', rows: s.slice(0, n || 1).map((g) => this.plGame(g)) },
      { id: 'worst', label: 'Worst games', c: 'var(--s1)', rows: n ? s.slice(-n).reverse().map((g) => this.plGame(g)) : [] }].filter((x) => x.rows.length);
  },
  // projection luck: only games while a league team had him
  plLuck(p) {
    if (!p?.luck_n) return null;
    const G = p.games.filter((g) => g[PL_G.kind] === 2 && g[PL_G.proj] != null).sort((a, b) => (b[PL_G.pts] - b[PL_G.proj]) - (a[PL_G.pts] - a[PL_G.proj]));
    const ahead = this.plAhead(p, 'luck');
    return { n: p.luck_n, tot: p.luck_tot, avg: p.luck, beat: Math.round(p.beat * p.luck_n), ahead, best: this.plGame(G[0]), worst: this.plGame(G[G.length - 1]),
      txt: ahead == null ? '' : ahead >= 0.5 ? `Better than ${Math.round(ahead * 100)}% of players.` : `Worse than ${Math.round((1 - ahead) * 100)}% of players.` };
  },
  plSwings(p) {
    return [...(p?.sw || [])].sort((a, b) => Math.abs(b[3]) - Math.abs(a[3])).map(([mp, tid, opp, gap, m]) => ({ mp, tid, opp, gap, m, won: gap > 0,
      txt: gap > 0 ? `${fmt.n(gap, 0)} over his projections, and ${this.plTeamName(tid)} beat ${this.plTeamName(opp)} by ${fmt.n(m, 0)}.`
        : `${fmt.n(-gap, 0)} under his projections, and ${this.plTeamName(tid)} lost to ${this.plTeamName(opp)} by ${fmt.n(-m, 0)}.` }));
  },
  plStops(p) {
    return (p?.own || []).map(([tid, a, b, how, gp, cn, cp, bn, bp], i) => ({ i, tid, when: b ? (a === b ? fmt.date(a) : `${fmt.date(a)} – ${fmt.date(b)}`) : `${fmt.date(a)} to ${this.plDone ? 'the end' : 'now'}`,
      how: { draft: p.dr ? `Drafted ${fmt.ord(p.dr.n)}` : 'Drafted', trade: 'By trade', pickup: 'Picked up' }[how], gp, cn, cp, bn, bp }));
  },
  plBadge(p, k) {
    const w = this.plSwings(p).find((x) => x.won), bomb = p.games.filter((g) => g[PL_G.use] === 'b' && g[PL_G.pts] >= 45);
    return { k, ...{
      winner: { label: 'Week winner', tone: 'good', why: w ? `Won week ${w.mp} for ${this.plTeamName(w.tid)}: ${fmt.n(w.gap, 0)} over his projections in ${plAn(w.m)}-point win.` : '' },
      steal: { label: 'Draft steal', tone: 'good', why: `Drafted ${fmt.ord(p.dr?.n)}, ${this.plDone ? 'finished' : 'now'} ${fmt.ord(p.dr?.rank)} in the NBA in total points.` },
      bust: { label: 'Draft bust', tone: 'bad', why: `Drafted ${fmt.ord(p.dr?.n)}, ${this.plDone ? 'finished' : 'now'} ${fmt.ord(p.dr?.rank)} in the NBA in total points.` },
      bench: { label: 'Bench bomber', tone: '', why: `${bomb.length} game${bomb.length === 1 ? '' : 's'} of 45+ left on a bench, ${fmt.n(bomb.reduce((a, g) => a + g[PL_G.pts], 0), 0)} points in all.` },
      metro: { label: 'Metronome', tone: '', why: 'One of the steadiest 10% of players from night to night.' },
      boom: { label: 'Boom or bust', tone: '', why: 'One of the swingiest 10% of players from night to night.' },
      iron: { label: 'Iron man', tone: '', why: `${this.plDone ? 'Didn’t miss' : 'Hasn’t missed'} a game, at ${fmt.n(p.games.reduce((a, g) => a + (g[PL_G.min] || 0), 0) / p.gp, 0)} minutes a night.` },
    }[k] };
  },
  plBadges(p) { return (p?.bd || []).map((k) => this.plBadge(p, k)); },
  // his headline, with its badge if it is one, then the other badges
  plLead(p) { const take = this.plTake(p), B = this.plBadges(p); return { take, badge: B.find((b) => b.why === take), rest: B.filter((b) => b.why !== take) }; },
  // the most notable true thing about him, in one line
  plTake(p) {
    if (!p) return '';
    const S = this.plSwings(p), w = S.find((x) => x.won), l = S.find((x) => !x.won), h = this.plHeat(p), bd = new Set(p.bd);
    if (w && w.gap >= 40) return this.plBadge(p, 'winner').why;
    if (p.rk === 1) return `The league’s best player${this.plDone ? '' : ' so far'}: ${fmt.n(p.fpg, 1)} a game, ${fmt.n(p.fpg - (this.plData?.players.find((x) => x.rk === 2)?.fpg || 0), 1)} more than anyone else.`;
    if (bd.has('steal') || bd.has('bust')) return this.plBadge(p, bd.has('steal') ? 'steal' : 'bust').why;
    if (h && Math.abs(p.heat) >= 10) return `${fmt.n(p.l5, 1)} a game over his last five, ${fmt.n(Math.abs(p.heat), 1)} ${p.heat > 0 ? 'over' : 'under'} projection.`;
    if (p.luck_n >= 10 && Math.abs(p.luck) >= 4) return `${this.plDone ? (p.luck > 0 ? 'Beat' : 'Missed') : p.luck > 0 ? 'Beating' : 'Missing'} his projection by ${fmt.n(Math.abs(p.luck), 1)} a game. ${this.plLuck(p).txt}`;
    const big = [w, l].filter((x) => x && Math.abs(x.gap) >= 25).sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap))[0];
    if (big) return big.won ? this.plBadge(p, 'winner').why : `Cost ${this.plTeamName(l.tid)} week ${l.mp}: ${fmt.n(-l.gap, 0)} under his projections in ${plAn(-l.m)}-point loss.`;
    for (const k of ['winner', 'bench', 'iron', 'metro', 'boom']) if (bd.has(k)) return this.plBadge(p, k).why;
    if (p.gp < 5) return `Only ${p.gp} game${p.gp === 1 ? '' : 's'}${this.plDone ? '' : ' so far'}.`;
    return `${fmt.n(p.fpg, 1)} a game, ${fmt.ord(p.rk)} of the ${this.plData?.players.filter((x) => x.rk).length} players with 5+ games.`;
  },
  plTiles(p) {
    const of = (k) => (p[k] ? fmt.ord(p[k]) : '');
    return [
      { k: 'a game', v: fmt.n(p.fpg, 1), s: of('rk') }, { k: 'last 5', v: p.l5 == null ? '–' : fmt.n(p.l5, 1), s: p.heat == null || p.stale ? '' : `${fmt.signed(p.heat, 1)} vs proj` },
      { k: 'vs projection', v: fmt.signed(p.luck, 1), s: p.luck_n ? `${p.luck_n} game${p.luck_n === 1 ? '' : 's'}` : p.ever ? '' : 'never rostered', tone: this.plTone(p.luck) },
      { k: 'total points', v: fmt.n(p.tot, 0), s: of('rk_tot') }, { k: 'games', v: p.gp, s: '' }, { k: 'steadiness', v: p.steady ?? '–', s: p.steady == null ? 'needs 10 games' : 'out of 100' },
    ];
  },
  plShareCard() {
    const p = this.plP;
    if (!p) return;
    const h = this.plHeat(p), t = this.plTiles(p);
    this.shareStart({ kind: 'plcard', title: p.name, slug: p.name.normalize('NFD').replace(/[^a-z0-9]+/gi, '-').toLowerCase(), head: p.name,
      sub: [p.tid ? this.plTeamName(p.tid) : 'Free agent', p.pro, { G: 'guard', F: 'forward', C: 'center' }[p.pos], this.plWhen].filter(Boolean).join(' · '),
      hs: this.headshot(p.id), logo: p.tid ? this.plLogo(p.tid) : null, big: fmt.n(p.fpg, 1), rank: p.rk ? `${fmt.ord(p.rk)} in the NBA` : '',
      stats: [t[1], t[2], t[3]].map((x) => [x.v, x.k, x.tone || '']), take: this.plTake(p),
      pills: [...(h && Math.abs(p.heat) >= 5 ? [{ txt: h.label, style: h.style }] : []), ...this.plBadges(p).map((b) => ({ txt: b.label, style: '' }))].slice(0, 4),
      bars: this.plWeeks(p) });
  },
  // anywhere on the site, a tap on a listed player's photo or name opens his page (unless it's already a button or link)
  plLinkInit() {
    const find = (t) => {
      if (!this.plData || !(t instanceof Element) || t.closest('a, button, select, label, summary, .share-off, [data-nopl]')) return null;
      for (let e = t; e && e !== document.body; e = e.parentElement) if (e.hasAttribute('@click')) return null;  // the row already does something
      if (t.matches('img.hs')) { const m = /full\/(\d+)\.png/.exec(t.currentSrc || t.src); return m && this.plById(+m[1]) ? +m[1] : null; }
      if (t.childElementCount) return null;
      const s = t.textContent.trim().replace(/ \([A-Z]{2,4}\)$/, '');
      return s.length > 4 && s.length < 40 ? this.plNames[s] || null : null;
    };
    document.addEventListener('mouseover', (e) => { if (find(e.target)) e.target.classList.add('pl-link'); });
    document.addEventListener('click', (e) => { const id = find(e.target); if (!id) return; e.preventDefault(); e.stopPropagation(); location.hash = `#/players/${id}`; }, true);
    setTimeout(() => { this.plReady = true; this.plLoad(); }, 2500);
  },
  get plNames() { return memo('plNames', [this.plData], () => Object.fromEntries([...(this.plData?.players || [])].sort((a, b) => (a.tid ? 1 : 0) - (b.tid ? 1 : 0) || a.ever - b.ever).map((p) => [p.name, p.id]))); },

  // ---------- player vs player (#/players/<id>/vs/<id>)
  // what the page's contents read: the last player (or pair) stays until they are removed, since they run once more after plP goes null
  get plC() { const p = this.plP; return p ? (plLast.p = p) : plLast.p; },
  get plCC() { const p = this.plPair; return p ? (plLast.pair = p) : plLast.pair; },
  get plPair() { const a = this.plP, b = this.plVs ? this.plById(this.plVs) : null; return a && b ? [a, b] : null; },
  plOpenPick(side) { this.plPick = this.plPick === side ? null : side; this.plPickQ = ''; },
  // search results, or the players closest to the other one's average when nothing is typed
  get plPickList() {
    const keep = this.plPick === 'a' ? this.plById(this.plVs) : this.plP, q = this.plPickQ.trim().toLowerCase();
    const P = (this.plData?.players || []).filter((p) => p.id !== this.plId && p.id !== this.plVs);
    if (q) return P.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 8);
    return keep ? P.filter((p) => p.gp >= 5).sort((a, b) => Math.abs(a.fpg - keep.fpg) - Math.abs(b.fpg - keep.fpg)).slice(0, 8) : P.slice(0, 8);
  },
  plChoose(id) {
    const [a, b] = this.plPick === 'a' ? [id, this.plVs] : [this.plId, id];
    this.plPick = null;
    location.hash = `#/players/${a}/vs/${b || ''}`;
  },
  plSwap() { location.hash = `#/players/${this.plVs}/vs/${this.plId}`; },
  // names short enough to sit side by side, full when both share one
  plShort(a, b) { const s = (p) => p.name.split(' ').slice(1).join(' ') || p.name; return s(a) === s(b) ? [a.name, b.name] : [s(a), s(b)]; },
  plDuel([a, b]) {
    const [na, nb] = this.plShort(a, b), won = (x, y) => (x == null || y == null || x === y ? 0 : x > y ? 1 : 2);
    const row = (label, k, f, sub) => ({ label, a: a[k] == null ? '–' : f(a[k]), b: b[k] == null ? '–' : f(b[k]), win: won(a[k], b[k]), as: sub?.(a) || '', bs: sub?.(b) || '' });
    // projection now: the average of his latest three
    const now = (p) => { const g = p.games.filter((x) => x[PL_G.proj] != null).slice(-3); return g.length ? g.reduce((s, x) => s + x[PL_G.proj], 0) / g.length : null; };
    const pa = now(a), pb = now(b), one = (v) => fmt.n(v, 1), n0 = (v) => fmt.n(v, 0);
    const rows = [row('Points a game', 'fpg', one), row('Last 5 games', 'l5', one, (p) => this.plHeat(p)?.label),
      { label: this.plDone ? 'Projected at the end' : 'Projected now', a: pa == null ? '–' : one(pa), b: pb == null ? '–' : one(pb), win: won(pa && Math.round(pa * 10), pb && Math.round(pb * 10)), as: '', bs: '' },
      row('vs projection', 'luck', (v) => fmt.signed(v, 1)), row('Total points', 'tot', n0, (p) => `${p.gp} games`), row('Steadiness', 'steady', n0)];
    // weeks both played, by average; nights both played, by points
    const bw = Object.fromEntries(b.wk.map((w) => [w[0], w])), top = Math.max(...a.wk.map((w) => w[1]), ...b.wk.map((w) => w[1]), 20), aw = Object.fromEntries(a.wk.map((w) => [w[0], w]));
    const weeks = this.plData?.weeks.map((mp) => {
      const x = aw[mp]?.[1], y = bw[mp]?.[1], h = (v) => (v == null ? 0 : Math.max(2, (v / top) * 100));
      return { mp, a: x == null ? '–' : n0(x), b: y == null ? '–' : n0(y), ah: h(x), bh: h(y), win: won(x, y), both: x != null && y != null, lbl: this.plData?.bye.includes(mp) ? 'Bye' : `Wk ${mp}` };
    });
    const bg = Object.fromEntries(b.games.map((g) => [g[PL_G.date], g[PL_G.pts]])), N = a.games.filter((g) => bg[g[PL_G.date]] != null).map((g) => won(g[PL_G.pts], bg[g[PL_G.date]]));
    const count = (L, w) => L.filter((x) => x === w).length, W = weeks.filter((w) => w.both).map((w) => w.win);
    const tally = { wk: [count(W, 1), count(W, 2), W.length], n: [count(N, 1), count(N, 2), N.length] };
    return { rows, weeks, tally, na, nb, take: this.plDuelTake(a, b, na, nb, tally) };
  },
  plDuelTake(a, b, na, nb, t) {
    const few = [[a, na], [b, nb]].filter(([p]) => p.gp < 5);
    if (few.length) return `${few.map(([p, n]) => `${n} ${this.plDone ? 'played' : 'has played'} ${p.gp} game${p.gp === 1 ? '' : 's'}`).join(' and ')}, ${this.plDone ? 'too few to compare them' : 'so it’s too early to compare them'}.`;
    const gap = a.fpg - b.fpg, up = gap > 0, [hi, lo, hn, ln, hw, lw] = up ? [a, b, na, nb, t.wk[0], t.wk[1]] : [b, a, nb, na, t.wk[1], t.wk[0]];
    const wk = !t.wk[2] ? '' : hw > lw ? `, and ahead in ${hw} of ${t.wk[2]} weeks` : hw < lw ? `, but ${ln} was ahead in ${lw} of ${t.wk[2]} weeks` : `, and they split the weeks ${hw}–${lw}`;
    if (Math.abs(gap) < 1) return `Almost even: ${fmt.n(a.fpg, 1)} a game for ${na}, ${fmt.n(b.fpg, 1)} for ${nb}.${t.wk[2] ? ` Weeks ahead: ${t.wk[0]}–${t.wk[1]}.` : ''}`;
    return `${hn} ${this.plDone ? 'was' : 'has been'} better: ${fmt.n(hi.fpg, 1)} a game to ${fmt.n(lo.fpg, 1)}${wk}.`;
  },
  plShareDuel() {
    const P = this.plPair;
    if (!P) return;
    const D = this.plDuel(P), side = (p, n, c) => ({ name: n, hs: this.headshot(p.id), logo: p.tid ? this.plLogo(p.tid) : null, team: p.tid ? this.plTeamName(p.tid) : 'Free agent', c });
    this.shareStart({ kind: 'plvs', title: `${D.na} vs ${D.nb}`, slug: `${D.na}-vs-${D.nb}`.normalize('NFD').replace(/[^a-z0-9]+/gi, '-').toLowerCase(), head: `${D.na} vs ${D.nb}`,
      sub: this.plDone ? this.plWhen : `${fmt.seasonLabel(this.plData?.season)} · ${this.plWhen}`, sides: [side(P[0], D.na, 'var(--s7)'), side(P[1], D.nb, 'var(--s4)')],
      rows: D.rows, weeks: D.weeks, take: D.take, wk: D.tally.wk, n: D.tally.n });
  },
};
