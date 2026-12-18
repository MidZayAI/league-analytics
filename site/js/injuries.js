/* Injury report: injured NBA players, who benefits while they sit, free-agent pickup ideas. */

window.Injuries = {
  injuries: null, injScope: 'league', injOpen: false,

  async loadInjuries() {
    this.injuries = await fetch('data/injuries.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  // "In your league": rostered injured players, or ones whose absence helps someone (rostered or free agent)
  get injPlayers() {
    const P = this.injuries?.players || [];
    return this.injScope === 'all' ? P : P.filter((p) => p.owner != null || p.helps.length);
  },
  ownerName(teamId) { return teamId == null ? null : this.tname(teamId, this.live?.season || this.meta?.current_season); },
  injTeamLogo(teamId) { return this.logoOf(teamId, this.live?.season || this.meta?.current_season); },
  injStatus(p) {
    const out = p.status === 'Out', n = this.injNews(p.id), r = n && this.injReturn(n);
    const back = r || (n?.w ? '' : p.p_next != null ? `${fmt.pct(p.p_next, 0)} to play next game` : p.return ? `back ~${fmt.date(p.return)}` : '');
    return { label: out ? 'OUT' : (p.status || '').toUpperCase(), cls: out ? 'down' : 'text-ink2', back };
  },

  // ---------- reporters' news (injury_news.py): timeline, likely return range, next game's status
  injNews(id) { return id == null ? null : this.injuries?.news?.[id] || null; },
  injSpan(lo, hi) {
    const mo = lo % 30 === 0 && hi % 30 === 0, wk = !mo && lo % 7 === 0 && hi % 7 === 0;
    const k = mo ? 30 : wk ? 7 : 1, a = lo / k, b = hi / k, u = mo ? 'month' : wk ? 'week' : 'day';
    return a === b ? `${a} ${u}${a === 1 ? '' : 's'}` : `${a}–${b} ${u}s`;
  },
  // "back Dec 26 – Jan 9", or what's known when there's no range
  injReturn(n) {
    if (n.range) {
      const end = n.range[1] > `${(this.meta?.current_season || 2027)}-04-12` ? 'season’s end' : fmt.date(n.range[1]);
      return n.range[0] === n.range[1] ? `back ~${fmt.date(n.range[0])}` : `back ${fmt.date(n.range[0])} – ${end}`;
    }
    return n.kind === 'season' ? 'out for the season' : n.kind === 'open' ? 'no timetable' : n.stale ? 'past his reported timeline' : '';
  },
  // what was reported: "re-evaluation in 10–14 days, reported Dec 14 by Kevin Chouinard (Hawks’ official site)"
  injSaid(n) {
    if (!n?.kind) return '';
    const what = { reeval: `re-evaluation in ${this.injSpan(n.lo, n.hi)}`, miss: `expected out ${this.injSpan(n.lo, n.hi)}`,
                   atleast: `out at least ${this.injSpan(n.lo, n.hi)}`, season: 'out for the season', open: 'no timetable for a return' }[n.kind];
    return `${what.charAt(0).toUpperCase()}${what.slice(1)}, reported ${fmt.date(n.day)}${n.src ? ` by ${n.src}` : ''}`;
  },
  injDow(d) {
    const t = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    return d === t ? 'tonight' : new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
  },
  // the next game's word: "questionable tonight · 50% to play"
  injWord(n) {
    if (!n?.w) return '';
    return `${n.w === 'available' ? 'cleared' : n.w} ${this.injDow(n.g)}${n.p != null && n.g === n.next ? ` · ${fmt.pct(n.p, 0)} to play` : ''}`;
  },
  // one short line for tight rows (matchups, waivers, player lists)
  injShortNote(id) {
    const n = this.injNews(id);
    return n ? this.injWord(n) || this.injReturn(n) : '';
  },
  injCap(t) { return t ? t.charAt(0).toUpperCase() + t.slice(1) : ''; },
  espnUrl(id) { return `https://www.espn.com/nba/player/_/id/${id}`; },
  // free agents who gain while an injured teammate sits (best opening per player)
  get injOpenings() {
    return memo('injOpenings', [this.injuries], () => this._injOpenings());
  },
  _injOpenings() {
    const best = {};
    (this.injuries?.players || []).forEach((p) => (p.helps || []).forEach((h) => {
      if (h.owner != null || h.bump < 1.5) return;
      if (!best[h.id] || h.bump > best[h.id].bump) {
        const n = this.injNews(p.id), st = this.injStatus(p).label === 'OUT' ? 'out' : (p.status || '').toLowerCase();
        best[h.id] = { id: h.id, name: h.name, bump: h.bump, because: p.name, because_id: p.id,
                       status: (n && (this.injWord(n) || this.injReturn(n))) || st };
      }
    }));
    return Object.values(best).sort((a, b) => b.bump - a.bump).slice(0, 6);
  },
  minutesText(h) {
    return h.min_in != null && h.min_out != null ? `${Math.round(h.min_in)}→${Math.round(h.min_out)} min` : '';
  },
};
