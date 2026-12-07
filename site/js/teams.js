/* Teams section: franchise cards and the per-team page. */

// Metrics shown as rank chips on a team page (higher is better for all of them)
const TEAM_METRICS = [
  { key: 'luck', label: 'Luck', fmt: (v) => fmt.signed(v) + ' W', info: 'Wins above or below what the team\'s weekly scores earned against the whole league (all-play).' },
  { key: 'efficiency', label: 'Coaching', fmt: (v) => fmt.pct(v), info: 'Points scored ÷ the best lineup possible from the same roster under the cap.' },
  { key: 'allplay_pct', label: 'All-play', fmt: (v) => fmt.pct(v), info: 'Share of all teams beaten across every week: the record if you played everyone every week.' },
  { key: 'breakouts', label: 'Breakouts', fmt: (v) => fmt.signed(v, 0), info: 'Points from players who were better or worse this season than expected going in.' },
  { key: 'moves', label: 'Roster moves', fmt: (v) => fmt.signed(v, 0), info: 'Expected points added by pickups and drops during the week.' },
  { key: 'availability', label: 'Availability', fmt: (v) => fmt.signed(v, 0), info: 'Expected points gained or lost from players playing more or less than expected (injuries, rest).' },
  { key: 'cap_use', label: 'Cap use', fmt: (v) => fmt.pct(v), info: 'Games used ÷ games allowed by the weekly caps.' },
  { key: 'hot_cold', label: 'Hot/cold', fmt: (v) => fmt.signed(v, 0), info: 'Week-to-week swings around each player\'s own season average (near zero over a season; timing matters).' },
];

window.Teams = {
  teamOwner: null, lineups: null,

  async loadLineups() {
    this.lineups = await fetch('data/lineups.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  // rest-of-week plan, only while that week is live and for the season being viewed
  lineupFor(teamId) {
    if (!this.lineups || !this.isLiveSeason || this.live?.mp !== this.lineups.mp) return null;
    return this.lineups.teams?.[teamId] || null;
  },
  get teamLineup() { const me = this.T; const l = me && this.lineupFor(me.team_id); return l && l.days.length ? l : null; },
  lineupDay(iso) { return new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' }); },
  injShort(t) { return { DAY_TO_DAY: 'DTD', INJURY_RESERVE: 'IR', OUT: 'OUT', SUSPENSION: 'SUSP' }[t] || t; },
  teamMetrics: TEAM_METRICS,

  get teamCards() {
    return this.teams.map((t) => ({ ...t, spark: this.sparkFor(t.team_id) }));
  },
  // weekly score vs the league average, as an SVG polyline (100 x 28 viewBox)
  sparkFor(teamId) {
    const W = this.regWeeks.filter((w) => w.team_id === teamId).sort((a, b) => a.mp - b.mp);
    if (W.length < 2) return null;
    const d = W.map((w) => w.pts - w.week_avg);
    const m = Math.max(1, ...d.map(Math.abs));
    const pts = d.map((v, i) => `${(i / (d.length - 1)) * 100},${14 - (v / m) * 12}`).join(' ');
    return { pts, last: d[d.length - 1] };
  },
  teamHref(ownerId) { return `#/team/${encodeURIComponent(ownerId)}`; },

  get T() { return this.S?.teams.find((t) => t.owner_id === this.teamOwner); },
  // ---- report card: the new stats as grades (skill), luck words (luck) and style words, vs every team-season on record
  get eloPool() {
    const E = this.history?.elo;
    if (!E) return { pool: [], at: {} };
    const at = {}, cur = this.meta?.current_season;
    Object.entries(E.series || {}).forEach(([o, pts]) => (pts || []).forEach((p) => {
      if (!p || p[1] == null) return;
      const s = E.steps[p[0]]?.[0];
      if (s != null) (at[o] = at[o] || {})[s] = p[1];
    }));
    const pool = [];
    Object.values(at).forEach((by) => Object.entries(by).forEach(([s, v]) => { if (+s !== cur) pool.push(v); }));
    return { pool: pool.sort((a, b) => a - b), at };
  },
  get reportCard() {
    const H = this.history, o = this.teamOwner, s = this.season;
    const row = (H?.team_stats || []).find((r) => r.season === s && r.owner_id === o);
    if (!row) return null;
    const P = H.pools || {};
    const live = !this.S?.complete;
    const unit = 'team-seasons';
    const G = (key, label, v, pool, txt, href, info, hi = true) => {
      const p = grade.pct(pool, v, hi);
      return p == null ? null : { key, kind: 'grade', label, p, g: grade.of(p), txt, href, info, sub: `beats ${Math.round(p * 100)}% of ${unit}` };
    };
    const tiles = [
      G('process', 'Process', row.process, P.process, `${fmt.signed(row.process, 2)} pts/game vs projections`, '#/league/deep/coach', this.glossary.process),
      G('results', 'Coaching', row.results, P.results, `${fmt.pct(row.results)} of the best lineup`, '#/league/deep/coach', 'Coaching Rating: points scored ÷ the best lineup possible from the same roster under the cap (hindsight).'),
      G('depth', 'Depth', row.depth_drop, P.depth_drop, row.depth_drop == null ? '' : `${fmt.signed(row.depth_drop * 100, 0)}% per cap game when short-handed`, '#/league/deep/variance', this.glossary.depth),
    ];
    const ep = this.eloPool, ev = ep.at[o]?.[s];
    if (ev != null) tiles.push(G('elo', 'Elo', ev, ep.pool, `${Math.round(ev)} rating${live ? ' now' : ' at season end'}`, '#/history', this.glossary.elo));
    const T = this.tendData?.seasons, me = T?.[s]?.[o];
    if (me?.react_n >= 3) {
      const pool = Object.entries(T).filter(([ss]) => +ss !== this.meta?.current_season).flatMap(([, x]) => Object.values(x).filter((y) => y.react_n >= 3).map((y) => y.react_fast)).sort((a, b) => a - b);
      tiles.push(G('react', 'Injury response', me.react_fast, pool, `added someone within 3 days ${fmt.pct(me.react_fast, 0)} of the time`, null, this.glossary.tend));
    }
    const luck = [];
    const L = (key, label, v, pool, txt, href, info) => {
      const p = grade.pct(pool, v);
      if (p == null) return;
      const lv = this.luckVerdict(p);
      luck.push({ key, kind: 'luck', label, p, word: lv.word, color: lv.color, txt, href, info, sub: `luckier than ${Math.round(p * 100)}% of ${unit}` });
    };
    L('vs_odds', 'Results vs the odds', row.vs_odds, P.vs_odds, row.vs_odds_total == null ? '' : `${fmt.signed(row.vs_odds_total, 1)} wins vs pregame odds`, '#/league/deep/variance', this.glossary.variance);
    L('opp_luck', 'Opponents’ luck', row.opp_luck, P.opp_luck, row.opp_luck == null ? '' : `opponents ran ${row.opp_luck >= 0 ? 'cold' : 'hot'} by ${fmt.n(Math.abs(row.opp_luck))} pts/wk`, '#/league/luck', this.glossary.oppSplit);
    const style = [];
    const S_ = (label, v, pool, hiWord, loWord, txt) => {
      const p = grade.pct(pool, v);
      if (p == null) return;
      style.push({ label, p, word: p >= 0.75 ? hiWord : p <= 0.25 ? loWord : 'Typical', txt, sub: `more than ${Math.round(p * 100)}% of ${unit}` });
    };
    S_('Swings', row.boom, P.boom, 'Boom-or-bust', 'Steady', row.boom == null ? '' : `${fmt.n(row.boom, 2)}× a typical team`);
    S_('Top-2 share', row.top2, P.top2, 'Star-heavy', 'Balanced', row.top2 == null ? '' : `${fmt.pct(row.top2, 0)} of points from 2 players`);
    S_('Schedule', row.opp_str, P.opp_str, 'Tough rosters faced', 'Soft rosters faced', row.opp_str == null ? '' : `opponents ${fmt.signed(row.opp_str, 0)} pts/wk vs avg pregame`);
    if (me) {
      const pool = Object.entries(T).filter(([ss]) => +ss !== this.meta?.current_season).flatMap(([, x]) => Object.values(x).map((y) => y.adds_pw)).sort((a, b) => a - b);
      S_('Waiver activity', me.adds_pw, pool, 'Heavy streamer', 'Sets and forgets', `${fmt.n(me.adds_pw, 1)} adds a week`);
    }
    const g = tiles.filter(Boolean);
    const gpa = g.length ? g.reduce((a, t) => a + t.p, 0) / g.length : null;
    return { tiles: g, luck, style, overall: gpa == null ? null : grade.of(gpa), overallP: gpa, live, weeks: row.weeks };
  },
  tendData: null, tendAll: false,
  async loadTend() {
    if (!this.tendData) this.tendData = await fetch('data/tendencies.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  // [key, label, format, higher-is-"more"] for the Manager tendencies card
  get tendKeys() {
    const p = (v) => fmt.pct(v, 0);
    return [['adds_pw', 'Adds per week', (v) => fmt.n(v, 1)], ['kept', 'Adds kept 2+ weeks', p],
      this.tendAll ? ['trades_ps', 'Trades per season', (v) => fmt.n(v, 1)] : ['trades', 'Trades this season', (v) => fmt.n(v, 0)], ['react_days', 'Days to react (median)', (v) => fmt.n(v, 1)],
      ['react_fast', 'Reacted within 3 days', p], ['cut', 'Own picks cut in first month', p], ['draft_share', 'Points from own picks', p]];
  },
  get tend() {
    const D = this.tendData, o = this.teamOwner;
    if (!D || !o) return null;
    const pool = this.tendAll ? D.career : D.seasons?.[this.season];
    const me = pool?.[o];
    if (!me) return null;
    const lg = this.tendAll ? D.league?.all : D.league?.[this.season];
    const peers = Object.values(pool).filter((x) => x.weeks >= 4);
    // percentile base: every owner-season on record (season view; trade counts only vs this season) or every owner's career
    const ref = this.tendAll ? Object.values(D.career) : Object.values(D.seasons || {}).flatMap((x) => Object.values(x)).filter((x) => x.weeks >= 4);
    const WORDS = { adds_pw: ['Heavy streamer', 'Sets and forgets'], kept: ['Patient', 'Quick hook'], trades_ps: ['Deal-maker', 'Rarely trades'],
      trades: ['Deal-maker', 'Rarely trades'], react_days: ['Slow to react', 'Fast to react'], cut: ['Quick to cut picks', 'Loyal to picks'],
      draft_share: ['Rides the draft', 'Rebuilds in-season'] };
    const rows = this.tendKeys.map(([k, label, f]) => {
      const v = me[k], vals = peers.map((x) => x[k]).filter((x) => x != null);
      const rank = v == null ? null : 1 + vals.filter((x) => x > v + 1e-9).length;
      const base = (k === 'trades' ? peers : ref).filter((x) => !k.startsWith('react') || x.react_n >= 3).map((x) => x[k]).filter((x) => x != null).sort((a, b) => a - b);
      const p = k.startsWith('react') && me.react_n < 3 ? null : grade.pct(base, v);
      const g = k === 'react_fast' ? grade.of(p) : null;
      const w = WORDS[k];
      const word = g ? (p >= 0.6 ? 'Quick to cover' : p < 0.35 ? 'Slow to cover' : 'Typical') : p == null || !w ? '' : p >= 0.75 ? w[0] : p <= 0.25 ? w[1] : 'Typical';
      return { k, label, v, txt: v == null ? '–' : f(v), lg: lg?.[k] == null ? '–' : f(lg[k]), rank, of: vals.length, p, g, word,
        ptxt: p == null ? '' : k === 'react_days' ? `faster than ${Math.round((1 - p) * 100)}%` : `more than ${Math.round(p * 100)}%`,
        // clamp to the bar: the league average can sit outside this season's owner range (e.g. everyone at 0 trades)
        pos: vals.length > 1 && v != null ? Math.min(1, Math.max(0, (v - Math.min(...vals)) / ((Math.max(...vals) - Math.min(...vals)) || 1))) : null,
        lgpos: vals.length > 1 && lg?.[k] != null ? Math.min(1, Math.max(0, (lg[k] - Math.min(...vals)) / ((Math.max(...vals) - Math.min(...vals)) || 1))) : null };
    });
    const R = Object.fromEntries(rows.map((r) => [r.k, r]));
    const top = (k) => R[k]?.rank != null && R[k].of >= 4 && R[k].rank <= Math.max(1, Math.round(R[k].of / 4));
    const bot = (k) => R[k]?.rank != null && R[k].of >= 4 && R[k].rank > R[k].of - Math.max(1, Math.round(R[k].of / 4));
    const tags = [];
    if (top('adds_pw')) tags.push('Heavy streamer'); else if (bot('adds_pw')) tags.push('Sets and forgets');
    if (top('kept') && !top('adds_pw')) tags.push('Patient with pickups');
    if ((top('trades_ps') || top('trades')) && me.trades > 0) tags.push('Deal-maker'); else if (this.tendAll && me.trades === 0) tags.push('Never traded');
    if (top('react_fast')) tags.push('Quick to cover injuries'); else if (bot('react_fast')) tags.push('Slow to cover injuries');
    if (top('draft_share')) tags.push('Rides the draft'); else if (bot('draft_share')) tags.push('Rebuilds in-season');
    return { me, rows, tags, scope: this.tendAll ? `${me.seasons} season${me.seasons === 1 ? '' : 's'}, ${me.weeks} weeks` : `${fmt.seasonLabel(this.season)}, ${me.weeks} week${me.weeks === 1 ? '' : 's'}`,
      events: me.react_n };
  },
  get teamRanks() {
    const T = this.S?.teams || [], me = this.T;
    if (!me) return [];
    const val = (t, k) => (k === 'cap_use' ? (t.cap_total ? t.gp_used / t.cap_total : null) : t[k]);
    return TEAM_METRICS.map((m) => {
      const v = val(me, m.key);
      const all = T.map((t) => val(t, m.key)).filter((x) => x != null);
      return { ...m, value: v, rank: v == null ? null : 1 + all.filter((x) => x > v + 1e-9).length, of: all.length };
    }).filter((m) => m.value != null);
  },
  rankClass(r) { return r.rank <= 2 ? 'up' : r.rank >= r.of - 1 ? 'down' : 'text-ink2'; },

  // this team's score during a bye week (nothing counts; just for fun)
  get teamBye() {
    const me = this.T;
    return me && this.isLiveSeason ? (this.live.byes || []).find((s) => s.team_id === me.team_id) || null : null;
  },
  get teamLive() {
    const me = this.T;
    if (!me || !this.isLiveSeason) return null;
    return this.live.matchups.find((m) => m.home.team_id === me.team_id || m.away.team_id === me.team_id);
  },
  get gameLog() {
    const me = this.T;
    if (!me) return [];
    return this.S.weeks.filter((w) => w.team_id === me.team_id && w.result && w.opp_id != null).sort((a, b) => b.mp - a.mp).map((w) => {
      const o = this.S.weeks.find((x) => x.mp === w.mp && x.team_id === w.opp_id);
      const tags = o ? (w.result === 'W' ? this.tagsFor(w, o) : this.tagsFor(o, w)) : [];
      return { ...w, tags };
    });
  },
  get teamPlayers() {
    const me = this.T;
    return me ? (this.S.players_expected || []).filter((p) => p.team_id === me.team_id).sort((a, b) => b.pts - a.pts) : [];
  },
  seasonWaterfall() {
    const t = this.T;
    if (!t || t.e0 == null) return null;
    return this.waterfallChartFor({ e0: t.e0, availability: t.availability, moves: t.moves, lineup: t.lineup,
                                    breakouts: t.breakouts, hot_cold: t.hot_cold, actual: t.x_actual });
  },
};
