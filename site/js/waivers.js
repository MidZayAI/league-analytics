/* Waiver wire: one ranked list of free agents. Two switches: when (today, this week, next week, both,
   rest of season) and which projection ranks it (our blend, Vegas, Sleeper, stats model, ESPN, season avg). */

const WV_SRC = [
  { k: 'blend', label: 'Our blend', color: 'var(--ink)' },
  { k: 'market', label: 'Vegas', color: 'var(--s4)' },
  { k: 'sleeper', label: 'Sleeper', color: 'var(--s1)' },
  { k: 'model', label: 'Stats model', color: 'var(--s3)' },
  { k: 'espn', label: 'ESPN', color: 'var(--muted)' },
  { k: 'avg', label: 'Season avg', color: 'var(--muted)' },
];
const WV_LIVE = ['market', 'sleeper', 'model']; // per-game sources: the ones drawn as dots
const WV_SPLIT = 6; // FP between the highest and lowest live source before we call it a split

window.Waivers = {
  waivers: null, today: null, srcCard: null, scWho: 'free', wvWin: 'both', wvSrc: 'blend', wvPos: 'All', wvTeam: '', wvOpen: null, wvMore: false, wvByeSet: false, wvTab: 'pickups',

  async loadWaivers() {
    const get = (f) => fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
    [this.waivers, this.today, this.srcCard] = await Promise.all([get('waivers.json'), get('today.json'), get('source_card.json')]);
  },

  // ---- the two switches ----
  get wvWins() {
    const w = this.waivers?.weeks || {};
    return [['today', 'Today'], w.this && ['this', this.wvWeekLabel('this')], w.next && ['next', this.wvWeekLabel('next')],
      w.next && ['both', 'Both weeks'], ['long', 'Rest of season']].filter(Boolean);
  },
  get wvSources() {
    return WV_SRC.map((s) => ({ ...s, off: this.wvWin === 'long' && WV_LIVE.includes(s.k), live: WV_LIVE.includes(s.k) }));
  },
  wvSetWin(w) {
    this.wvWin = w; this.wvMore = false;
    if (w === 'long' && WV_LIVE.includes(this.wvSrc)) this.wvSrc = 'blend';
  },
  wvSetSrc(k) { this.wvSrc = k; this.wvMore = false; },
  wvSrcLabel(k) { return WV_SRC.find((s) => s.k === k).label; },
  get wvSrcNote() {
    const long = this.wvWin === 'long';
    return {
      blend: long ? 'Our rest-of-season projection: scoring rate × expected minutes, with short-term bumps taken out.'
        : 'Vegas, Sleeper and our stats model, weighted by how accurate each has been. Vegas counts most once a line is up.',
      market: 'DraftKings player props turned into our scoring. Books post them about a day ahead, so later games have no line yet.',
      sleeper: 'Sleeper’s projection for each game, in our scoring.',
      model: 'Our own formula: scoring rate × recent minutes and season average, plus a boost when a teammate is out.',
      espn: 'ESPN’s preseason projection. It is one number for the whole season and never updates, so it isn’t in our blend.',
      avg: 'What he has actually averaged this season. No projection at all.',
    }[this.wvSrc];
  },

  // one source's FP per game for a player (or rostered player) in a window; null = that source has nothing
  wvVal(r, src = this.wvSrc, win = this.wvWin) {
    if (src === 'espn' || src === 'avg') return r[src] ?? null;
    if (win === 'long') return src === 'blend' ? r.lt?.ros ?? null : null;
    return (src === 'blend' ? r[win]?.fpg : r[win]?.src?.[src]) ?? null;
  },
  // the selected team's weakest healthy player by the same source, so the gain compares like with like
  wvWeak(src = this.wvSrc, win = this.wvWin) {
    if (!this.wvTeam || win === 'today') return null;
    if (win === 'long' && src === 'blend') {
      const w = (this.waivers?.weakest_lt?.[this.wvTeam] || [])[0];
      return w ? { name: w.name, v: w.ros } : null;
    }
    const all = (this.waivers?.squads?.[this.wvTeam] || []).map((p) => ({ name: p.name, v: this.wvVal(p, src, win) })).filter((p) => p.v != null);
    return all.sort((a, b) => a.v - b.v)[0] || null;
  },
  // half of a player's games land in this range around our blend (fit on 2025-26, held for 50% of 2026-27 games)
  wvRange(v) { return v == null ? null : [Math.max(0, 0.88 * v - 6), 1.12 * v + 5]; },
  // how far apart the live sources are: {gap, hi, lo} with their names
  wvSplit(r, win = this.wvWin) {
    if (win === 'long') return null;
    const V = WV_LIVE.map((k) => ({ k, v: this.wvVal(r, k, win) })).filter((x) => x.v != null).sort((a, b) => b.v - a.v);
    if (V.length < 2) return null;
    return { gap: V[0].v - V[V.length - 1].v, hi: this.wvSrcLabel(V[0].k), lo: this.wvSrcLabel(V[V.length - 1].k) };
  },
  get wvMoved() {
    return memo('wvMoved', [this.today], () => Object.fromEntries((this.today?.free || []).map((r) => [r.id, r])));
  },

  // the list: players the source covers (ranked), then the ones it doesn't (by our blend), then injured stashes
  get wvList() {
    return memo('wvList', [this.waivers, this.today, this.wvWin, this.wvSrc, this.wvPos, this.wvTeam, this.wvMore], () => this._wvList());
  },
  _wvList() {
    const win = this.wvWin, long = win === 'long', weak = this.wvWeak();
    const pool = (long ? (this.waivers?.longterm || []).filter((r) => r.lt) : (this.waivers?.players || []).filter((r) => r[win]?.games))
      .filter((r) => this.wvPos === 'All' || r.pos === this.wvPos);
    const rows = pool.map((r) => {
      const v = this.wvVal(r), blend = this.wvVal(r, 'blend'), split = this.wvSplit(r), line = win === 'today' || win === 'this' ? this.wvMoved[r.id] : null;
      return { r, v, blend, weak, win, src: this.wvSrc, gain: weak && v != null ? v - weak.v : null, games: long ? null : r[win].games, lines: long ? 0 : r[win].lines,
        range: long ? [r.lt.ros, r.lt.upside] : this.wvRange(blend), split: split && split.gap >= WV_SPLIT ? split : null, line,
        dots: long ? [] : WV_LIVE.map((k) => ({ k, v: this.wvVal(r, k), ...WV_SRC.find((s) => s.k === k) })).filter((d) => d.v != null) };
    });
    const by = (f) => (a, b) => (f(b) ?? -1) - (f(a) ?? -1);
    const main = rows.filter((x) => x.v != null && (long || !x.r.stash)).sort(by((x) => x.v));
    const none = rows.filter((x) => x.v == null && (long || !x.r.stash)).sort(by((x) => x.blend));
    const stash = long ? [] : rows.filter((x) => x.r.stash).sort(by((x) => x.v ?? x.blend));
    // one shared axis for the strips, and the green tint on the ranked values
    const all = (main.length ? (this.wvMore ? main : main.slice(0, 25)) : none.slice(0, 15)).flatMap((x) => (long ? x.range : [x.blend, ...x.dots.map((d) => d.v)])).filter((v) => v != null);
    const lo = Math.floor(Math.min(...all)) - 1, hi = Math.ceil(Math.max(...all)) + 1;
    const V = main.map((x) => x.v), a = Math.min(...V), b = Math.max(...V);
    // rows carry their own settings and positions, so a row on its way out never reads the new ones
    const at = (v) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo || 1)) * 100))}%`;
    rows.forEach((x) => {
      x.dots.forEach((d) => { d.at = at(d.v); });
      x.tick = x.blend != null ? `left: ${at(x.blend)}` : 'display: none';
      x.band = long ? `left: ${at(x.range[0])}; width: calc(${at(x.range[1])} - ${at(x.range[0])})` : 'display: none';
      x.under = x.range ? (long ? `upside ${fmt.n(x.range[1], 0)}` : `typical game ${fmt.n(x.range[0], 0)}–${fmt.n(x.range[1], 0)}`) : '';
    });
    main.forEach((x) => {
      const p = b > a ? (x.v - a) / (b - a) : 0.5;
      x.tint = V.length < 3 ? '' : `background: color-mix(in srgb, var(--good) ${Math.round(4 + p * p * 26)}%, transparent)`;
    });
    return { main, none, stash };
  },
  get wvGroups() {
    const L = this.wvList, src = this.wvSrcLabel(this.wvSrc);
    // the key changes with every switch so the rows are rebuilt: Alpine won't re-run a kept row's text
    // if it already ran earlier in the same update, which left numbers from the previous view behind
    const key = [this.wvWin, this.wvSrc, this.wvTeam, this.wvPos, this.wvMore, this.waivers?.updated_at, this.today?.updated_at].join('|');
    return [
      { id: 'main', title: '', sub: '', rows: this.wvMore ? L.main : L.main.slice(0, 25), more: this.wvMore ? 0 : Math.max(0, L.main.length - 25) },
      { id: 'none', title: this.wvSrc === 'market' ? 'No line yet' : `No ${src} number`, sub: 'In order of our blend, shown in grey.', rows: L.none.slice(0, 15), more: 0 },
      { id: 'stash', title: 'Injured stash', sub: 'Good per game, but expected to miss many of these games. Only if you can wait.', rows: L.stash, more: 0 },
    ].filter((g) => g.rows.length).map((g) => ({ ...g, key: g.id + key }));
  },
  wvMain(x) { return x.gain != null ? fmt.signed(x.gain, 1) : fmt.n(x.v ?? x.blend, 1); },
  wvUnder(x) {
    const per = x.gain != null ? `${fmt.n(x.v, 1)}/g` : 'FP/g';
    if (x.games == null) return per;
    return `${per} · ${x.src === 'market' && x.v != null && x.games > 1 ? `${x.lines} of ${x.games} priced` : this.games(x.games)}`;
  },
  wvMeta(x) {
    const r = x.r;
    if (x.win === 'long') return [r.team, r.pos, r.lt.tags[0] || `${fmt.n(r.lt.min_now, 0)} min now, ~${fmt.n(r.lt.min_proj, 0)} projected`].filter(Boolean).join(' · ');
    const opp = x.win === 'today' && x.line ? `vs ${x.line.opp || '?'} ${this.tipTime(x.line.tip)}` : '';
    return [r.team, r.pos, opp, r.owned != null ? `${Math.round(r.owned)}% owned` : '', r.why || ''].filter(Boolean).join(' · ');
  },
  // the expanded row: every source side by side
  wvTiles(x) {
    return WV_SRC.filter((s) => !(x.win === 'long' && WV_LIVE.includes(s.k)))
      .map((s) => ({ ...s, live: WV_LIVE.includes(s.k), v: this.wvVal(x.r, s.k, x.win), on: s.k === x.src }));
  },
  wvNotes(x) {
    const r = x.r, out = [], wk = (w) => (r[w]?.games ? `${this.wvWeekLabel(w)}: ${fmt.n(r[w].fpg, 1)}/g in ${this.games(r[w].games)}` : '');
    if (x.win === 'long') {
      r.lt.tags.forEach((t) => out.push(t));
      out.push(`${fmt.n(r.lt.min_now, 0)} minutes now, about ${fmt.n(r.lt.min_proj, 0)} projected. Upside ${fmt.n(r.lt.upside, 1)}: about 1 in 4 similar players got there.`);
      if (r.short_term >= 3) out.push(`He projects ${fmt.n(r.short_term, 1)} a game higher right now; part of that is temporary.`);
    } else {
      if (x.range) out.push(`Typical game: ${fmt.n(x.range[0], 0)} to ${fmt.n(x.range[1], 0)}. About half his games should land in there.`);
      if (x.split) out.push(`Sources disagree by ${fmt.n(x.split.gap, 1)}: ${x.split.hi} is highest, ${x.split.lo} lowest.`);
      if (r.why) out.push(`${r.why}: worth about +${fmt.n(r.boost, 1)} a game to him. Sleeper and Vegas already count that.`);
      out.push([wk('this'), wk('next')].filter(Boolean).join(' · ') + `. Expected to play ${fmt.n(r.both.plays, 1)} of ${r.both.games}.`);
      if (r.lt) out.push(`Rest of season: ${fmt.n(r.lt.ros, 1)} a game, upside ${fmt.n(r.lt.upside, 1)}.`);
    }
    if (x.gain != null) out.push(`Your weakest healthy player by this source: ${x.weak.name}, ${fmt.n(x.weak.v, 1)}.`);
    return out;
  },

  // the answer first: top 3 by our blend, whatever the switches below say
  get wvBestWin() { return this.live?.bye_week ? 'next' : 'both'; },
  get wvBest() {
    const win = this.wvBestWin, w = this.wvWeak('blend', win);
    return (this.waivers?.players || []).filter((r) => !r.stash && r[win]?.games && r[win].fpg != null)
      .sort((a, b) => b[win].fpg - a[win].fpg).slice(0, 3)
      .map((r) => {
        const up = w ? r[win].fpg - w.v : null;
        return { r, fpg: r[win].fpg, games: r[win].games, pill: up != null ? `${fmt.signed(up, 1)}/g vs ${w.name.split(' ').slice(1).join(' ') || w.name}` : r.owned != null ? `${Math.round(r.owned)}% owned` : '',
          tone: up == null ? 'neutral' : up > 0.5 ? 'good' : up < -0.5 ? 'bad' : 'neutral' };
      });
  },
  wvGoBest(id) { this.wvTab = 'pickups'; this.wvWin = this.wvBestWin; this.wvSrc = 'blend'; this.wvPos = 'All'; this.wvOpen = id; },

  // ---- report card: how close each source has been (pipeline/source_card.py) ----
  scVerdict(r, i) {
    return i === 0 ? { txt: 'Best', tone: 'good' } : r.tied ? { txt: 'Too close to call', tone: '' } : { txt: 'Worse', tone: 'bad' };
  },
  scRows(list, f) {
    const top = Math.max(0.01, ...list.map((r) => Math.abs(f(r))));
    return list.map((r, i) => ({ ...r, ...WV_SRC.find((s) => s.k === r.k), v: f(r), w: `${Math.round((Math.max(0, f(r)) / top) * 100)}%`, verdict: this.scVerdict(r, i) }));
  },
  get scMiss() { const c = this.srcCard?.[this.scWho]?.line; return c ? this.scRows(c.rows, (r) => r.gap) : []; },
  get scNoLine() { const c = this.srcCard?.[this.scWho]?.none; return c ? this.scRows(c.rows, (r) => r.gap) : []; },
  get scPicks() { const p = this.srcCard?.picks; return p ? this.scRows(p.rows, (r) => r.got - p.base) : []; },
  get scWeeks() {
    const c = this.srcCard?.[this.scWho]?.line;
    if (!c) return [];
    return c.weeks.map((w) => {
      const vals = WV_SRC.map((s) => w[s.k]), best = Math.min(...vals);
      return { mp: w.mp, n: w.n, cells: WV_SRC.map((s) => ({ k: s.k, v: w[s.k], best: w[s.k] <= best + 0.005 })) };
    });
  },
  scNames(rows) { const n = rows.map((r) => (r.k === 'blend' ? 'our blend' : r.k === 'model' ? 'our stats model' : r.k === 'avg' ? 'the season average' : r.label)); return n.length < 2 ? n[0] || '' : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`; },
  get scTake() {
    const R = this.scMiss;
    if (!R.length) return '';
    const top = R.filter((r, i) => i === 0 || r.tied), worst = R[R.length - 1], s = this.scNames(top);
    return `${s[0].toUpperCase()}${s.slice(1)} ${top.length > 1 ? 'have been closest; the gap between them is too small to call' : 'has been closest'}. `
      + (worst.tied ? '' : `${worst.label} has been furthest off, by ${fmt.n(worst.gap, 1)} more points a game.`);
  },
  get scPickTake() {
    const P = this.scPicks, p = this.srcCard?.picks;
    if (!P.length) return '';
    const hot = P.slice().sort((a, b) => (b.said - b.got) - (a.said - a.got))[0];
    return `Trusting ${this.scNames([P[0]])} got ${fmt.n(P[0].got, 1)} a game, against ${fmt.n(p.base, 1)} for a typical option. ${hot.label} oversold its picks most: ${fmt.n(hot.said, 1)} promised, ${fmt.n(hot.got, 1)} scored.`;
  },
  // one line under the source switch
  get scHint() {
    const c = this.srcCard?.free?.line;
    if (!c) return '';
    const s = this.scNames(this.scRows(c.rows, (r) => r.gap).filter((r, i) => i === 0 || r.tied));
    return `Closest on free agents so far: ${s}`;
  },

  tipTime(iso) { return iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''; },
  get wvTeams() {
    const s = this.meta?.current_season;
    return (this.seasons[s]?.teams || []).map((t) => ({ id: t.team_id, name: t.name }));
  },
  wvWeekLabel(w) {
    const x = this.waivers?.weeks?.[w];
    if (!x) return '';
    if (w === 'this' && this.live?.bye_week && x.mp === this.live.mp) return `Week ${x.mp} · bye`;
    return `${w === 'this' ? 'Rest of week' : 'Week'} ${x.mp}`;
  },
  wvInj(r) {
    const t = String(r.inj || r.sleeper_inj || '').toUpperCase().replace(/[- ]/g, '_');
    return { DAY_TO_DAY: 'DTD', INJURY_RESERVE: 'IR', SUSPENSION: 'SUSP', QUESTIONABLE: 'Q', DOUBTFUL: 'D' }[t] || t;
  },
  games(n) { return `${n || 0} game${n === 1 ? '' : 's'}`; },
};
