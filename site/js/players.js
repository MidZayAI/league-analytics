/* Players: everyone who played a game for a league team this season (players_{season}.json, built by pipeline/players.py).
   Names start with pl so they never clash with other mixins. Points are fantasy points. */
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
  plData: null, plErr: false, plSort: 'fpg', plAsc: false, plQ: '', plTeam: 'all', plPos: 'all', plMin: 5, plOpen: null, plMax: 40,
  plCols: PL_COLS,
  async plLoad(force = false) {
    if ((this.plData && !force) || !this.meta) return;
    const r = await fetch(`data/players_${this.meta.current_season}.json`, { cache: 'no-cache' }).catch(() => null);
    const d = r?.ok ? await r.json().catch(() => null) : null;
    this.plErr = !d && !this.plData;
    if (d) this.plData = rawData(d);
  },
  // #/players/<id> opens that player in the list
  async plRoute(id) {
    await this.plLoad();
    preloadShareLib();
    const p = id && this.plById(+id);
    if (!p) return;
    Object.assign(this, { plQ: '', plTeam: 'all', plPos: 'all', plMin: Math.min(this.plMin, p.gp), plOpen: p.id });
    if (this.plSort === 'heat' && p.stale) this.plSort = 'fpg';
    this.plMax = Math.max(40, this.plRows.findIndex((r) => r.id === p.id) + 10);
    setTimeout(() => document.getElementById(`pl-${p.id}`)?.scrollIntoView({ block: 'center' }), 250);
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
    if (w) return `${w.short}. Runs like this usually settle near ${fmt.n(w.next, 0)} a game.`;
    if (p?.heat == null || Math.abs(p.heat) < 5 || p.run) return '';
    return p.games.slice(-5).filter((g) => !g[PL_G.min]).length > 1 ? 'What’s behind it will show once his minutes are in.' : 'Too few earlier games to say what’s behind it.';
  },
  plSays(p) {
    if (p.heat == null) return `Only ${p.gp} game${p.gp === 1 ? '' : 's'} so far, so there’s no hot or cold reading.`;
    if (p.stale) return 'Hasn’t played in over two weeks, so there’s no hot or cold reading.';
    return `${fmt.n(p.l5, 1)} a game over his last 5, ${fmt.n(Math.abs(p.heat), 1)} ${p.heat < 0 ? 'under' : 'over'} projection. ${this.plBehind(p)}${p.rk ? ` ${fmt.ord(p.rk)} in average, ${fmt.ord(p.rk_tot)} in total points.` : ''}`;
  },
  // the five hottest and coldest players on a team right now
  get plBoard() {
    const d = this.plData;
    if (!d) return [];
    return memo('plBoard', [d], () => {
      const P = d.players.filter((p) => p.tid && !p.stale && p.heat != null).sort((a, b) => b.heat - a.heat);
      return [{ id: 'hot', label: 'Hottest', c: 'var(--s2)', rows: P.filter((p) => p.heat >= 5).slice(0, 5) },
        { id: 'cold', label: 'Coldest', c: 'var(--s1)', rows: P.filter((p) => p.heat <= -5).reverse().slice(0, 5) }];
    });
  },

  // ---------- the list
  get plRows() {
    const d = this.plData;
    if (!d) return [];
    return memo('plRows', [d, this.plSort, this.plAsc, this.plQ, this.plTeam, this.plPos, this.plMin], () => {
      const q = this.plQ.trim().toLowerCase(), k = this.plSort, dir = this.plAsc ? 1 : -1;
      return d.players.filter((p) => (q ? p.name.toLowerCase().includes(q) : p.gp >= +this.plMin)
          && (this.plTeam === 'all' || p.tid === +this.plTeam) && (this.plPos === 'all' || p.pos === this.plPos)
          && !(k === 'heat' && p.stale))
        .sort((a, b) => (a[k] == null) - (b[k] == null) || dir * (a[k] - b[k]) || b.fpg - a.fpg)
        .map((p, i) => ({ ...p, n: i + 1 }));
    });
  },
  get plTeams() { return [...(this.seasons[this.plData?.season]?.teams || [])].sort((a, b) => a.name.localeCompare(b.name)); },
  // the filters in words, for the line under the list title and the share image
  get plFilterTxt() {
    const pos = { G: 'guards', F: 'forwards', C: 'centers' }[this.plPos], q = this.plQ.trim();
    return [this.plTeam === 'all' ? '' : +this.plTeam ? this.plTeamName(+this.plTeam) : 'free agents now', pos, q ? `“${q}”` : +this.plMin > 1 ? `${this.plMin}+ games` : ''].filter(Boolean).join(' · ');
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
  plLast(p, n = 5) {
    return p.games.slice(-n).reverse().map((g) => ({ date: fmt.date(g[PL_G.date]), opp: g[PL_G.opp], min: g[PL_G.min], pts: g[PL_G.pts],
      d: g[PL_G.proj] == null ? null : g[PL_G.pts] - g[PL_G.proj] }));
  },
  plSub(p) {
    const inj = !p.inj ? '' : p.inj === 'Out' && p.ret ? `out, back ${fmt.date(p.ret)}` : p.inj.toLowerCase();
    return [p.pro, p.pos, p.tid ? '' : 'free agent', inj].filter(Boolean).join(' · ');
  },
  plTone(v, band = 1) { return v == null || Math.abs(v) < band ? '' : `color: var(${v > 0 ? '--good' : '--bad'})`; },

  // ---------- share images
  plShareRow(p, extra) {
    return { key: p.id, hs: this.headshot(p.id), logo: p.tid ? this.plLogo(p.tid) : null, name: p.name, sub: p.tid ? this.plTeamName(p.tid) : `Free agent · ${p.pro}`,
      mine: !!p.tid && this.isMine(p.tid, this.plData.season), strip: this.plStrip(p), ...extra };
  },
  plShareHot() {
    const row = (p) => this.plShareRow(p, { txt: fmt.signed(p.heat, 1), line: `${fmt.n(p.l5, 1)} a game · ${this.plWhy(p)?.short || this.plTeamName(p.tid)}` });
    this.shareStart({ kind: 'plhot', title: 'Hot and cold players', slug: 'hot-and-cold', head: 'Hot and cold',
      sub: `Last 5 games vs projection · through ${fmt.date(this.plData.through)}`,
      groups: this.plBoard.filter((g) => g.rows.length).map((g) => ({ ...g, rows: g.rows.map(row) })),
      note: 'Streaks fade: players 10+ over projection for five games have beaten it by only about 1 a game over the next five.' });
  },
  plShareTop() {
    const c = this.plCol, all = this.plRows.filter((p) => p[c.k] != null), side = this.plAsc ? -1 : 1;
    if (!all.length) return;
    // "Beating projections" lists only players above zero, "Missing" only those below
    const own = c.signed ? all.filter((p) => p[c.k] * side > 0) : all, rows = (own.length ? own : all).slice(0, 10);
    const head = own.length ? PL_HEADS[c.k][this.plAsc ? 1 : 0] : c.k === 'heat' ? 'Last 5 vs projection' : 'Season vs projection';
    const tone = (v) => (c.k === 'heat' ? `var(${v > 0 ? '--s2' : '--s1'})` : !c.signed || Math.abs(v) < 1 ? 'var(--ink)' : v > 0 ? 'var(--good)' : 'var(--bad)');
    this.shareStart({ kind: 'pltop', title: head, slug: `players-${c.k}`, head,
      sub: [c.k === 'heat' ? 'Last 5 games vs projection' : c.long.charAt(0).toUpperCase() + c.long.slice(1), this.plFilterTxt, `through ${fmt.date(this.plData.through)}`].filter(Boolean).join(' · '),
      rows: rows.map((p) => this.plShareRow(p, { n: p.n, txt: this.plVal(p, c.k), color: tone(p[c.k]),
        small: c.k === 'fpg' ? (Math.abs(p.heat) >= 5 && this.plHeat(p)?.label) || '' : `${fmt.n(p.fpg, 1)} avg` })),
      note: 'Bars are his average each week. Orange = 5+ over projection, blue = 5+ under.' });
  },
};
