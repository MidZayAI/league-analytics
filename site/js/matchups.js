/* Matchups section: live + past-week scoreboards and the head-to-head screen. */

window.Matchups = {
  _pregame: null,

  get isLiveSeason() { return !!this.live?.active && this.season === this.live.season; },
  get defaultWeek() {
    if (this.isLiveSeason) return this.live.mp;
    const done = (this.S?.weeks || []).filter((w) => w.result).map((w) => w.mp);
    return done.length ? Math.max(...done) : 1;
  },
  get isLiveWeek() { return this.isLiveSeason && this.weekSel === this.live.mp; },
  // next week's preview appears from the Saturday before it starts
  get nextWeek() {
    const n = this.live?.next;
    if (!this.isLiveSeason || !n) return null;
    // during a bye week the next real week is shown all week
    return this.live.bye_week || new Date().toLocaleDateString('en-CA') >= n.show_from ? n : null;
  },
  // a week where nobody has an opponent (the live week, or a past one in the season file)
  isByeWeek(mp) {
    if (this.isLiveSeason && this.live.mp === mp) return !!this.live.bye_week;
    const rows = (this.S?.weeks || []).filter((w) => w.mp === mp);
    return rows.length > 0 && rows.every((w) => w.opp_id == null) && !rows[0].playoff;
  },
  // next week's games: on its own chip, or under the bye banner all bye week
  get previewGames() {
    const n = this.nextWeek;
    if (!n || n.bye || !(this.isNextWeek || (this.isLiveWeek && this.live.bye_week))) return [];
    return n.matchups.slice().sort((x, y) => this.hasMine(y) - this.hasMine(x));
  },
  // bye-week scoreboard: depends on the live file only (the template's x-if checks the week), so leaving
  // the page doesn't re-run the x-for on a block that is being removed
  get liveByes() { return (this.live?.byes || []).slice().sort((x, y) => y.pts - x.pts || y.proj - x.proj); },
  get isNextWeek() { return !!this.nextWeek && this.weekSel === this.nextWeek.mp; },
  get weekList() {
    if (!this.S) return [];
    const played = new Set(this.S.weeks.filter((w) => w.result).map((w) => w.mp));
    if (this.isLiveSeason) played.add(this.live.mp);
    if (this.nextWeek) played.add(this.nextWeek.mp);
    const upTo = this.isLiveSeason ? this.live.mp : Infinity;  // past bye weeks keep a chip
    this.S.caps.forEach((c) => { if (c.mp < upTo && !played.has(c.mp) && this.isByeWeek(c.mp)) played.add(c.mp); });
    return this.S.caps.filter((c) => played.has(c.mp))
      .map((c) => ({ mp: c.mp, playoff: c.playoff, live: this.isLiveSeason && c.mp === this.live.mp,
                     next: !!this.nextWeek && c.mp === this.nextWeek.mp, bye: this.isByeWeek(c.mp) || (!!this.nextWeek?.bye && c.mp === this.nextWeek.mp), dates: `${fmt.date(c.start)} – ${fmt.date(c.end)}` }));
  },
  get liveDayLabel() {
    const D = this.live?.days || [];
    return `Day ${D.findIndex((d) => d.sp === this.live?.sp_now) + 1} of ${D.length}`;
  },
  get liveUpdatedShort() {
    return this.live ? new Date(this.live.updated_at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  },

  // pregame win chance from the backtest (2022-23 .. last completed season)
  pregameP(season, mp, teamId) {
    if (!this._pregame) {
      this._pregame = {};
      (this.backtest?.pregame_probs || []).forEach((r) => { this._pregame[`${r.season}-${r.mp}-${r.team_id}`] = r.p; });
    }
    return this._pregame[`${season}-${mp}-${teamId}`];
  },

  // past week games: pairs of team-week rows sharing a matchup id, winner first
  gamesFor(mp) {
    const rows = (this.S?.weeks || []).filter((w) => w.mp === mp && w.opp_id != null && w.result);
    const by = {};
    rows.forEach((w) => { (by[w.matchup_id] = by[w.matchup_id] || []).push(w); });
    return Object.entries(by).filter(([, p]) => p.length === 2).map(([id, p]) => {
      const [a, b] = p[0].result === 'L' ? [p[1], p[0]] : p;
      return { id: +id, a, b, playoff: a.playoff, tags: this.tagsFor(a, b) };
    }).sort((x, y) => (x.playoff - y.playoff) || (y.a.pts + y.b.pts) - (x.a.pts + x.b.pts));
  },
  tagsFor(win, lose) {
    const t = [];
    const p = this.pregameP(this.season, win.mp, win.team_id);
    if (p != null && p < 0.35 && win.result === 'W') t.push({ key: 'upset', label: `Upset · ${fmt.pct(p, 0)} pregame` });
    if (lose.bad_beat) t.push({ key: 'badbeat', label: 'Bad beat' });
    if (win.flipped) t.push({ key: 'flipped', label: 'Hot/cold flip' });
    if (lose.coaching_loss) t.push({ key: 'coachloss', label: 'Coaching loss' });
    if (win.over_cap || lose.over_cap) t.push({ key: 'cap', label: '⚠ Over cap' });
    return t;
  },
  get weekGames() { return this.isLiveWeek || this.isNextWeek ? [] : this.gamesFor(this.weekSel); },
  get weekHeader() {
    const c = this.cap(this.weekSel);
    const bye = c && (this.isByeWeek(c.mp) || (!!this.nextWeek?.bye && c.mp === this.nextWeek.mp));
    return c ? { bye, title: `Week ${c.mp}${c.playoff ? ' · Playoffs' : bye ? ' · Bye' : ''}`, dates: `${fmt.date(c.start)} – ${fmt.date(c.end)}`, cap: c.cap, note: c.cap_note || null, espn: c.espn_cap } : null;
  },
  matchupHref(id, mp = this.weekSel) { return `#/matchup/${this.season}/${mp}/${id}`; },

  // ---------- Live cards
  // this week's games: my matchup pinned first
  get liveCards() {
    const M = this.isLiveWeek ? this.live.matchups : [];
    return M.slice().sort((x, y) => this.hasMine(y) - this.hasMine(x));
  },
  get pastCards() { return this.weekGames.slice().sort((x, y) => this.hasMine(y) - this.hasMine(x)); },
  hasMine(m) {
    const ids = m.home ? [m.home.team_id, m.away.team_id] : [m.a.team_id, m.b.team_id];
    return ids.some((t) => this.isMine(t)) ? 1 : 0;
  },
  // games in progress right now for one side
  liveNow(s) { const now = this.live?.sp_now; return (s?.players || []).filter((p) => p.days.some((d) => d.sp === now && d.state === 'live')).length; },
  liveNowAll(m) { return this.liveNow(m.home) + this.liveNow(m.away); },
  // when the team behind is the favorite, say why: games left under the cap
  favoredWhy(m) {
    const [a, b] = [m.home, m.away];
    const behind = a.pts < b.pts ? a : b.pts < a.pts ? b : null;
    if (!behind || behind.win_prob <= 0.5) return '';
    const ahead = behind === a ? b : a;
    const short = (n) => n.split(' ')[0];
    const g = (s) => Math.round(s.exp_games ?? s.rem_cap);
    if (g(behind) > g(ahead)) {
      return `${short(behind.name)} trails by ${fmt.n(ahead.pts - behind.pts)} but has ~${g(behind)} games left vs ~${g(ahead)}`;
    }
    return `${short(behind.name)} trails by ${fmt.n(ahead.pts - behind.pts)} but projects ${fmt.n(behind.proj - behind.pts)} more pts vs ${fmt.n(ahead.proj - ahead.pts)}`;
  },
  // how much this game moves a team's playoff odds (its own win vs lose odds)
  stakeSwing(teamId) {
    const s = this.stakesOf(teamId);
    return s ? Math.round((s.playoff_w - s.playoff_l) * 100) : null;
  },
  scrollWeekIntoView(el) {
    this.$nextTick(() => el.querySelector('.is-current')?.scrollIntoView({ inline: 'center', block: 'nearest' }));
  },

  // ---------- week breakdown (live): expected -> four plain steps -> tonight -> the scoreboard
  sfScored(e) { return e ? e.actual + (e.in_progress || 0) : null; },
  sfShort(n) { const p = String(n || '').split(' ').filter((w) => !/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(w)); return p.slice(-1)[0] || n; },
  sfSteps(e) {
    if (!e) return [];
    const L = (x) => this.sfShort(x.name);
    const R = e.repl ? fmt.n(e.repl, 1) : 'replacement';
    const picks = new Set((e.added || []).map((a) => a.id));
    const perf = (e.players || []).filter((p) => p.games && !picks.has(p.id)).map((p) => ({ ...p, d: p.pts - p.proj }));
    const over = perf.slice().sort((a, b) => b.d - a.d).filter((p) => p.d > 4).slice(0, 2);
    const under = perf.slice().sort((a, b) => a.d - b.d).filter((p) => p.d < -4).slice(0, 2);
    const v2 = e.pickups != null;
    const steps = [
      { key: 'who', label: 'Who played', info: `Injuries and rest: week-start players sitting out (or playing more than expected) in games their NBA team played. A missed game costs his points minus the next-best option, because the cap game goes to someone else.${e.slot ? ` One more cap game was worth about ${fmt.n(e.slot)} points on this roster.` : ''}`,
        val: e.availability, pct: e.pct?.who ?? e.pct?.availability, kind: 'luck',
        why: (e.missed || []).filter((m) => m.lost >= 0.5).slice(0, 3).map((m) => `${L(m)} out ${m.games} (${fmt.signed(-m.lost, 0)})`).join(' · ')
          || ((e.missed || []).length ? 'Absences cost nothing: the rest of the roster covers those cap games' : 'Everyone expected to play did') },
      v2 ? { key: 'pickups', label: 'Pickups', info: `Players added this week, judged against a replacement-level free agent (${R} FP per game that week): points in the games that counted minus what that free agent would have scored.`,
        val: e.pickups, pct: (e.added || []).some((a) => a.counted) ? e.pct?.pickups : null, kind: 'skill',
        why: (e.added || []).map((a) => (a.counted ? `${L(a)} ${a.counted} g, ${fmt.n(a.pts)} pts (${fmt.signed(a.vs_repl, 0)} vs replacement)` : `${L(a)} ${a.games} g, none counted`)).join(' · ') || 'No pickups' }
        : { key: 'moves', label: 'Roster moves', info: 'Pickups and drops this week.', val: e.moves, pct: null, kind: 'skill',
            why: (e.added || []).map((a) => `Added ${L(a)}`).join(' · ') || 'No moves' },
      { key: 'lineup', label: 'Lineup & cap', info: 'Which games counted vs the best use of the cap by projection: benching better players, or counting worse ones. Cap games still open keep their value until the week ends.',
        val: v2 ? e.lineup2 : e.lineup, pct: e.pct?.lineup, kind: 'skill',
        why: (e.benched || []).slice(0, 3).map((b) => `Benched ${L(b)} ${b.games}× (${fmt.n(b.pts)} pts)`).join(' · ') || 'Nobody useful left on the bench' },
    ];
    if (v2 && e.unused_games) {
      steps.push({ key: 'unused', label: 'Unused games', info: 'Cap games left empty. Each one costs what a replacement-level free agent would have scored (any free agent with a game could have filled it).',
        val: e.unused, pct: e.pct?.unused, kind: 'skill',
        why: `${e.unused_games} of ${e.cap || e.games_used + e.unused_games} cap games unused × ${R} replacement = ${fmt.signed(e.unused, 0)}` });
    }
    steps.push({ key: 'perf', label: 'vs projection', info: "Points in the games that counted (pickups excluded) vs each game's pre-game projection.",
      val: v2 ? e.perf2 : (e.breakouts || 0) + (e.hot_cold || 0), pct: e.pct?.perf, kind: 'luck',
      spread: e.weeks ? null : this.sfSpread(perf, v2 ? e.perf2 : null),  // weekly thresholds; season totals get none
      why: [...over.map((p) => `${L(p)} ${fmt.signed(p.d, 0)}`), ...under.map((p) => `${L(p)} ${fmt.signed(p.d, 0)}`)].join(' · ') || 'Right on projection' });
    if (e.in_progress) steps.push({ key: 'tonight', label: 'Still playing', info: 'Points from games in progress right now; they move into the steps above when final.',
      val: e.in_progress, pct: null, kind: 'live', why: e.live_games ? `${e.live_games} game${e.live_games > 1 ? 's' : ''} live` : 'Not final yet' });
    return steps;
  },
  // how the vs-projection total happened (flavor only: luck and wins use the total)
  sfSpread(perf, total = null) {
    if (!perf || !perf.length) return null;
    const L = (x) => this.sfShort(x.name);
    const tot = total ?? perf.reduce((a, p) => a + p.d, 0);  // the step's own total, so the tag matches the number shown
    const hi = perf.reduce((a, p) => (p.d > a.d ? p : a)), lo = perf.reduce((a, p) => (p.d < a.d ? p : a));
    const note = 'Only the total counts toward luck and wins; this is just how it happened. A one-player +60 week happens to about 3% of player-weeks, so roughly every third team-week has one somewhere.';
    const tone = (v) => `color: var(${v > 0 ? '--good' : '--bad'}); border: 1px solid var(--grid)`;
    // a big game cancelled out by the rest of the roster
    for (const t of [hi, lo]) {
      if (Math.abs(t.d) >= 60 && Math.abs(tot) < 0.4 * Math.abs(t.d)) {
        const rest = tot - t.d;
        return { txt: t.d > 0 ? 'Hidden heater' : 'Hidden slump', style: tone(t.d),
          title: `${L(t)} ${fmt.signed(t.d, 0)} vs projection, cancelled out by the rest of the roster (${fmt.signed(rest, 0)}). ${note}` };
      }
    }
    if (Math.abs(tot) < 50) return null;
    const top = tot > 0 ? hi : lo;
    const share = top.d / tot;
    const next = perf.filter((p) => p !== top).reduce((a, p) => Math.max(a, Math.sign(tot) * p.d), 0);  // runner-up, same direction
    if (share >= 0.6 && Math.abs(top.d) >= 40 && next < 0.5 * Math.abs(top.d)) {
      return { txt: tot > 0 ? 'One-man heater' : 'One-man slump', style: tone(tot),
        title: `${L(top)} ${fmt.signed(top.d, 0)} vs projection` + (share > 1 ? `; the rest of the roster ${fmt.signed(tot - top.d, 0)} (team ${fmt.signed(tot, 0)}). ` : ` of the team's ${fmt.signed(tot, 0)}. `) + note };
    }
    const side = perf.filter((p) => Math.sign(p.d) === Math.sign(tot) && Math.abs(p.d) >= 3).length;
    if (share < 0.35 && side >= 5) {
      return { txt: tot > 0 ? 'Spread-out heat' : 'Spread-out chill', style: tone(tot),
        title: `${side} players ${tot > 0 ? 'beat' : 'missed'} their projections; nobody ${tot > 0 ? 'supplied' : 'cost'} more than ${Math.round(100 * share)}% of the ${fmt.signed(tot, 0)}. ${note}` };
    }
    return null;
  },
  sfExpected(e) { return e ? (e.e0x ?? e.e0) : null; },
  // the week in one word, from the luck percentile
  luckVerdict(p) {
    if (p == null) return null;
    const n = Math.round(p * 100);
    const word = p < 0.15 ? 'Very unlucky' : p < 0.4 ? 'Unlucky' : p <= 0.6 ? 'Average luck' : p <= 0.85 ? 'Lucky' : 'Very lucky';
    const c = p < 0.4 ? '--bad' : p > 0.6 ? '--good' : '--ink2';
    return { n, word, color: `var(${c})`, bg: `color-mix(in srgb, var(${c}) ${p < 0.15 || p > 0.85 ? 26 : p < 0.4 || p > 0.6 ? 16 : 8}%, var(--wash))` };
  },
  // luck chips, both in wins: color from the size (|W| >= 0.25 counts as lucky/unlucky)
  luckTone(v) {
    const c = v >= 0.25 ? '--good' : v <= -0.25 ? '--bad' : '--ink2';
    const word = v >= 0.4 ? 'Very lucky' : v >= 0.25 ? 'Lucky' : v <= -0.4 ? 'Very unlucky' : v <= -0.25 ? 'Unlucky' : 'About even';
    return { word, color: `var(${c})`, bg: `color-mix(in srgb, var(${c}) ${Math.abs(v) >= 0.25 ? 18 : 8}%, var(--wash))` };
  },
  // player luck chip: percentile vs every week since 2022; the wins it was worth go in the hover text
  luckChip(w, p, live = false) {
    const lv = this.luckVerdict(p);
    if (!lv) return null;
    const worth = w != null ? ` Worth ${fmt.signed(w, 2)} W: how many more (or fewer) of the other teams your ${live ? 'projected ' : ''}score beats with this luck vs an average week.` : '';
    return { txt: `Player luck · ${lv.word} ${lv.n}`, color: lv.color, bg: lv.bg, style: `background: ${lv.bg}; color: ${lv.color}; white-space: nowrap`,
      title: `${lv.word}: luckier than ${lv.n}% of weeks since 2022 (injuries/rest + players vs projections; schedule not included).${worth}` };
  },
  // when a week's luck was worth far more or less than its percentile usually means (bunched or spread-out scores)
  luckTag(w, lev) {
    if (w == null || lev == null || Math.abs(lev) < 0.25) return null;
    const W = `${fmt.signed(w, 1)} W`;
    const txt = lev > 0 ? (w > 0 ? `Timely luck ${W}` : 'Bad luck didn’t cost much') : (w < 0 ? `Costly bad luck ${W}` : 'Luck barely helped');
    const usual = fmt.signed(w - lev, 2);
    const why = lev > 0 === w > 0
      ? 'Scores were bunched near yours, so the luck points moved you past more teams than usual.'
      : 'Scores near yours were spread out, so the luck points changed less than usual.';
    return { txt, style: 'border: 1px solid var(--grid); color: var(--ink2); white-space: nowrap',
      title: `${why} Worth ${fmt.signed(w, 2)} W; a week at this percentile is usually worth ${usual} W.` };
  },
  // matchup luck chip: result minus the share of the league this score would have beaten, as a percentile
  matchupLuck(w) {
    if (!w || !w.result || w.allplay_w == null) return null;
    const lv = this.luckVerdict(w.pct?.matchup);
    if (!lv) return null;
    const val = (w.result === 'W' ? 1 : w.result === 'T' ? 0.5 : 0) - w.allplay_w;
    const tot = w.luck_w != null ? ` Total luck this week (player + matchup): ${fmt.signed(val + w.luck_w, 1)} W.` : '';
    return { val, txt: `Matchup luck · ${lv.word} ${lv.n}`, style: `background: ${lv.bg}; color: ${lv.color}; white-space: nowrap`,
      title: `${lv.word}: luckier than ${lv.n}% of weeks. ${this.glossary.matchupluck} This week: ${fmt.signed(val, 2)} W.${tot}` };
  },
  sfPctText(st, unit = 'weeks') {
    if (st.pct == null) return '';
    const n = Math.round(st.pct * 100);
    return st.kind === 'luck' ? `luckier than ${n}% of ${unit}` : `better than ${n}% of ${unit}`;
  },
  // where the expectation came from: betting lines where logged, our projection model otherwise
  sfSource(e, unit = 'week') {
    if (!e) return '';
    return e.lined_games ? `${e.lined_games} of ${e.games_used} games judged on the betting line`
      : `Expected from our projection model (no betting lines that ${unit})`;
  },
  sfPctColor(p) { return p == null ? 'var(--muted)' : p >= 0.6 ? 'var(--good)' : p <= 0.4 ? 'var(--bad)' : 'var(--ink2)'; },
  sfChart(e) {
    void this.themeTick;
    if (!e) return null;
    const steps = this.sfSteps(e);
    const cats = ['Expected', ...steps.map((x) => x.label), 'Scored'];
    const lift = [], up = [], down = [], ends = [];
    let run = this.sfExpected(e);
    lift.push(0); up.push(null); down.push(null); ends.push(run);
    steps.forEach((x) => {
      const next = run + x.val;
      lift.push(Math.min(run, next)); ends.push(null);
      if (x.val >= 0) { up.push(x.val); down.push(null); } else { up.push(null); down.push(-x.val); }
      run = next;
    });
    lift.push(0); up.push(null); down.push(null); ends.push(this.sfScored(e));
    const vals = [this.sfExpected(e), this.sfScored(e), ...lift.filter((v) => v > 0)];
    const lo = Math.floor(Math.min(...vals) * 0.96 / 50) * 50;
    const hidden = { color: 'transparent' };
    return { option: {
      ...base(), grid: { ...base().grid, top: 4, right: 44, left: 4, bottom: 0 },
      tooltip: { ...base().tooltip, trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: (ps) => {
        const i = ps[0].dataIndex;
        if (i === 0) return `<b>Expected</b>` + tipRow('Points', fmt.n(this.sfExpected(e)));
        if (i === cats.length - 1) return `<b>Scored</b>` + tipRow('Points', fmt.n(this.sfScored(e)));
        const x = steps[i - 1];
        return `<b>${x.label}</b>` + tipRow('Points', fmt.signed(x.val, 0)) + (x.pct != null ? tipRow('Percentile', Math.round(x.pct * 100)) : ''); } },
      xAxis: axis({ type: 'value', min: lo, axisLabel: { show: false }, splitLine: { show: false } }),
      yAxis: catAxis(cats, { inverse: true, axisLine: { show: false }, axisLabel: { color: TOK('--ink2'), fontSize: 12 } }),
      series: [
        { type: 'bar', stack: 'w', data: lift.map((v, i) => (ends[i] != null ? null : v)), itemStyle: hidden, emphasis: { disabled: true }, barWidth: 14 },
        { type: 'bar', stack: 'w', data: up, itemStyle: { color: TOK('--good'), borderRadius: 3 }, barWidth: 14,
          label: { show: true, position: 'right', color: TOK('--ink2'), fontSize: 11.5, formatter: (p) => (p.value ? fmt.signed(p.value, 0) : '') } },
        { type: 'bar', stack: 'w', data: down, itemStyle: { color: TOK('--bad'), borderRadius: 3 }, barWidth: 14,
          label: { show: true, position: 'right', color: TOK('--ink2'), fontSize: 11.5, formatter: (p) => (p.value ? fmt.signed(-p.value, 0) : '') } },
        { type: 'bar', stack: 'w', data: ends, itemStyle: { color: TOK('--data-2'), borderRadius: 3 }, barWidth: 14,
          label: { show: true, position: 'right', color: TOK('--ink'), fontSize: 12, fontWeight: 700, formatter: (p) => (p.value ? fmt.n(p.value) : '') } },
      ],
    } };
  },

  // ---------- every game vs its projection (lazy: games_{season}.json / games_live.json)
  gamesCache: {}, sfOpenP: {},
  sfIsLive(bd) { return bd?.days_done != null; },
  sfCanExpand(bd) { return bd && bd.weeks == null; },
  async sfLoadGames(bd) {
    const key = this.sfIsLive(bd) ? 'live' : String(this.season);
    if (this.gamesCache[key]) return;
    const f = key === 'live' ? 'games_live.json' : `games_${key}.json`;
    const data = await fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
    this.gamesCache = { ...this.gamesCache, [key]: data || {} };
  },
  sfTeamGames(bd) {
    if (this.sfIsLive(bd)) return this.gamesCache.live?.teams?.[bd.team_id] || null;
    return this.gamesCache[String(this.season)]?.[`${bd.mp}-${bd.team_id}`] || null;
  },
  sfGames(bd, pid) { return this.sfTeamGames(bd)?.[pid] || []; },
  // players on the roster with games but nothing counted or benched (out all week, dropped)
  sfExtraPlayers(bd) {
    const G = this.sfTeamGames(bd);
    if (!G) return [];
    const seen = new Set((bd.players || []).map((p) => String(p.id)));
    const names = Object.fromEntries([...(bd.missed || []), ...(bd.added || []), ...(bd.dropped || [])].map((x) => [String(x.id), x.name]));
    return Object.keys(G).filter((id) => !seen.has(id)).map((id) => ({ id: +id, name: names[id] || this.sfPlayerName(id) }));
  },
  sfPlayerName(id) {
    for (const t of this.live?.matchups || []) for (const s of [t.home, t.away]) { const p = s.players?.find((x) => String(x.id) === String(id)); if (p) return p.name; }
    return `Player ${id}`;
  },
  sfToggleP(bd, pid) {
    const k = `${bd.team_id}-${bd.mp}-${pid}`;
    this.sfOpenP = { ...this.sfOpenP, [k]: !this.sfOpenP[k] };
    this.sfLoadGames(bd);
  },
  sfIsOpenP(bd, pid) { return !!this.sfOpenP[`${bd.team_id}-${bd.mp}-${pid}`]; },
  sfDay(bd, d) {
    let start = null;
    if (this.sfIsLive(bd)) start = this.live?.days?.[0]?.date;
    else start = this.cap(bd.mp)?.start;
    if (!start) return `Day ${d + 1}`;
    const t = new Date(start + 'T12:00:00');
    t.setDate(t.getDate() + d);
    return t.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
  },
  sfSrc(g) {
    if (g.parts) {
      const [md, sl, ln] = g.parts;
      return [ln != null ? `DK line ${fmt.n(ln, 1)}` : '', sl != null ? `Sleeper ${fmt.n(sl, 1)}` : '', `model ${fmt.n(md, 1)}`].filter(Boolean).join(' · ');
    }
    return 'our model (no betting lines yet)';
  },
  sfResult(g) {
    if (g.pts != null) return { text: `${fmt.n(g.pts)} pts${g.c ? '' : ' (bench)'}`, d: g.pts - g.proj, cls: g.pts - g.proj > 2 ? 'up' : g.pts - g.proj < -2 ? 'down' : '' };
    if (g.why === 'out') return { text: `out · cost ${fmt.signed(-g.proj * g.st, 0)}`, d: null, cls: 'down' };
    if (g.why === 'dropped') return { text: 'dropped before this game', d: null, cls: 'text-muted' };
    return { text: 'upcoming', d: null, cls: 'text-muted' };
  },

  // ---------- head-to-head
  get h2hLive() { return this.isLiveWeek ? this.live.matchups.find((m) => m.matchup_id === this.weekMid) : null; },
  get h2hPast() { return this.isLiveWeek ? null : this.gamesFor(this.weekSel).find((g) => g.id === this.weekMid); },
  livePlayers(side) {
    const now = this.live?.sp_now;
    return (side?.players || []).map((p) => {
      const counted = p.days.filter((d) => (d.state === 'played' || d.state === 'live') && d.counted);
      const games = p.days.filter((d) => d.state === 'game');
      const today = p.days.find((d) => d.sp === now);
      const wk = counted.reduce((s, d) => s + d.pts, 0);
      // expected for the games he's played: projected average per finished game, prorated for a game in progress
      const exp = counted.reduce((s, d) => s + p.mu * (d.state === 'live' ? d.frac : 1), 0);
      const live = counted.find((d) => d.state === 'live');
      const startsLeft = games.reduce((s, d) => s + (d.start || 0), 0);  // expected starts left
      return {
        ...p,
        wk, exp, gp: counted.length,
        left: games.filter((d) => d.p > 0).length,
        // expected points still to come: rest of a game in progress + upcoming games under the cap
        more: (live?.rem || 0) + p.mu * startsLeft,
        today,
        // can't help this week: nothing counted so far and nothing left to play (out, or done)
        inactive: !counted.length && !games.some((d) => d.p > 0),
      };
    }).sort((a, b) => b.mu - a.mu);
  },
  statusLine(p) {
    // teammate usage bump on his next game, e.g. "+4 · Jalen Williams out"
    const next = p.days.find((d) => d.state === 'game' && d.boost >= 1.5);  // skip trivial bumps
    const hurt = p.inj && p.inj !== 'ACTIVE' ? this.injShortNote(p.id) : '';
    const parts = [p.pro, hurt, this.todayLabel(p), p.more >= 1 ? `~${fmt.n(p.more)} more` : '',
                   next ? `+${fmt.n(next.boost)} · ${next.why}` : ''];
    if (!p.more && p.today?.state !== 'live' && !p.left) parts.push('done for the week');
    return parts.filter(Boolean).join(' · ');
  },
  todayLabel(p) {
    const d = p.today;
    if (!d || d.state === 'none') return '';
    if (d.state === 'live') return `${d.label} · ${fmt.n(d.pts)} pts${d.counted ? '' : ' (bench)'}`;
    if (d.state === 'played') return d.counted ? `today ${fmt.n(d.pts)}` : `today ${fmt.n(d.pts)} (bench)`;
    if (d.state === 'missed') return 'DNP today';
    return d.p === 0 ? 'out today' : `tonight ${fmt.pct(d.start, 0)}`;
  },
};
