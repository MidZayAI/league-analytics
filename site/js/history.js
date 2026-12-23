/* History section: trophies, the all-time franchise table (rank-shaded), timelines, H2H, records. */

const HISTORY_COLS = [
  col('seasons', 'Seasons', (v) => v, 0),
  col('rec', 'W-L', (v, a) => fmt.rec(a), 1, 'Regular-season record.', (a) => a.win_pct),
  col('win_pct', 'Win %', (v) => fmt.pct(v), 1),
  col('titles', '🏆', (v) => v || '–', 1, 'Championships.'),
  col('finals', 'Finals', (v) => v || '–', 1, 'Championship-game appearances.', (a) => a.titles + a.runner_ups),
  col('playoff_apps', 'Playoffs', (v) => v, 1, 'Playoff appearances.'),
  col('avg_finish', 'Avg finish', (v) => fmt.n(v, 1), -1, 'Average final placement.'),
  col('allplay_pct', 'All-play', (v) => fmt.pct(v), 1, 'Share of all teams beaten across every week.'),
  col('luck', 'Luck', (v) => fmt.signed(v), 1, 'Career wins above or below what the weekly scores earned.'),
  col('efficiency', 'Coach', (v) => fmt.pct(v), 1, 'Career Coaching Rating.'),
];

const RECORD_CARDS = [
  { key: 'highest_score', title: 'Highest score', val: (r) => fmt.n(r.pts) },
  { key: 'lowest_score', title: 'Lowest score', val: (r) => fmt.n(r.pts) },
  { key: 'biggest_blowout', title: 'Biggest blowout', val: (r) => '+' + fmt.n(r.margin) },
  { key: 'closest_game', title: 'Closest game', val: (r) => '+' + fmt.n(r.margin) },
  { key: 'highest_losing_score', title: 'Highest losing score', val: (r) => fmt.n(r.pts) },
  { key: 'most_bench_points', title: 'Most left on the bench', val: (r) => fmt.n(r.bench_lost) },
];

window.History = {
  historyCols: HISTORY_COLS, recordCards: RECORD_CARDS,
  histSort: 'titles', histAsc: false,

  get allTimeRows() {
    const c = HISTORY_COLS.find((x) => x.key === this.histSort) || HISTORY_COLS[1];
    return [...this.allTime].sort((a, b) => {
      const d = this.histAsc ? c.get(a) - c.get(b) : c.get(b) - c.get(a);
      return d || b.win_pct - a.win_pct;
    });
  },
  histSortBy(key) {
    if (this.histSort === key) this.histAsc = !this.histAsc;
    else { this.histSort = key; this.histAsc = HISTORY_COLS.find((c) => c.key === key)?.dir === -1; }
  },
  histBg(c, a) { return this.shade(c, a, this.allTime); },
  ownerLogo(ownerId) { return this.profile(ownerId).logo || SILHOUETTE; },
  eloShowAll: false,
  get eloRows() {
    const E = this.history?.elo;
    if (!E) return [];
    const active = new Set(Object.keys(this.history.profiles || {}).filter((o) => this.profile(o).color_slot));
    const pool = this.eloPool.pool;
    return Object.entries(E.current).map(([o, v]) => {
      const p = grade.pct(pool, v), pp = grade.pct(pool, E.peak[o]?.[0]);
      return { owner_id: o, name: this.profile(o).name || this.history.owners?.[o] || 'Former owner',
        now: v, peak: E.peak[o], low: E.low[o], games: (E.series[o] || []).length - 1, active: active.has(o),
        p, g: grade.of(p), peak_g: grade.of(pp), tier: this.eloTier(v) };
    }).filter((r) => r.active || this.eloShowAll).sort((a, b) => b.now - a.now);
  },
  eloTier(v) { return v >= 1600 ? 'Elite' : v >= 1550 ? 'Strong' : v > 1450 ? 'Average' : v > 1400 ? 'Weak' : 'Bottom'; },
  eloTierColor(t) { return { Elite: 'var(--good)', Strong: 'var(--ink)', Average: 'var(--ink2)', Weak: 'var(--warn)', Bottom: 'var(--bad)' }[t] || 'var(--muted)'; },
  get eloHeadline() {
    const R = this.eloRows.filter((r) => r.active);
    if (R.length < 2) return '';
    const top = R[0], bot = R[R.length - 1];
    const hi = R.slice().sort((a, b) => b.peak[0] - a.peak[0])[0];
    return `Top franchise now: ${top.name} (${Math.round(top.now)}, ${top.tier}, ${top.g}). Bottom: ${bot.name} (${Math.round(bot.now)}, ${bot.tier}). Highest peak among current owners: ${hi.name}, ${Math.round(hi.peak[0])} in ${hi.peak[1]}.`;
  },
  // break the line where an owner sat out a season (no straight line across the gap)
  eloGaps(pts, steps) {
    const out = [];
    pts.forEach((p, i) => {
      const prev = pts[i - 1];
      if (prev) {
        const s0 = steps[Math.max(0, Math.round(prev[0]))]?.[0], s1 = steps[Math.max(0, Math.round(p[0]))]?.[0];
        if (s0 != null && s1 != null && s1 - s0 > 1) out.push([(prev[0] + p[0]) / 2, null]);
      }
      out.push(p);
    });
    return out;
  },
  eloLogo(o) {
    const rows = (this.history?.seasons || []).filter((r) => r.owner_id === o).sort((a, b) => b.season - a.season);
    return rows[0]?.logo || this.ownerLogo(o);
  },
  eloChart() {
    void this.themeTick;
    const E = this.history?.elo;
    if (!E) return null;
    const R = this.eloRows;
    const starts = E.steps.map((st, i) => (i === 0 || E.steps[i - 1][0] !== st[0] ? [i, st[0]] : null)).filter(Boolean);
    const lab = (i) => { const st = E.steps[Math.max(0, Math.min(E.steps.length - 1, Math.round(i)))]; return st ? `${fmt.seasonLabel(st[0])} wk ${st[1]}` : ''; };
    const col = (o) => { const s = this.profile(o).color_slot; return s ? TOK(`--s${s}`) : TOK('--muted'); };
    return {
      option: {
        ...base(), grid: { ...base().grid, top: 22, right: 118, bottom: 8, left: 8 },
        legend: { show: false },
        tooltip: { ...base().tooltip, trigger: 'axis', formatter: (ps) => {
          const rows = ps.filter((p) => p.value && p.value[1] != null).sort((a, b) => b.value[1] - a.value[1]);
          return `<b>${lab(ps[0]?.value?.[0])}</b>` + rows.map((p) => tipRow(esc(p.seriesName), Math.round(p.value[1]))).join(''); } },
        xAxis: axis({ type: 'value', min: -1, max: E.steps.length - 1, axisLabel: { show: false }, splitLine: { show: false } }),
        yAxis: axis({ type: 'value', scale: true, axisLabel: { color: TOK('--muted'), fontSize: 11 }, splitLine: { lineStyle: { color: TOK('--grid'), type: 'dashed', opacity: 0.6 } } }),
        series: R.map((r, k) => ({ type: 'line', name: r.name, showSymbol: false, smooth: 0.2, connectNulls: false, data: this.eloGaps(E.series[r.owner_id] || [], E.steps),
          lineStyle: { width: r.active ? 2 : 1, color: col(r.owner_id), opacity: r.active ? 1 : 0.5 }, itemStyle: { color: col(r.owner_id) },
          endLabel: { show: r.active, formatter: () => `${r.name.length > 14 ? r.name.slice(0, 13) + '…' : r.name}  ${Math.round(r.now)}`, color: col(r.owner_id), fontSize: 11, fontWeight: 600, distance: 6 },
          labelLayout: { moveOverlap: 'shiftY' },
          markLine: k === 0 ? { silent: true, symbol: 'none', lineStyle: { color: TOK('--grid'), type: 'solid' },
            label: { position: 'end', formatter: (p) => fmt.seasonLabel(p.data.season), color: TOK('--muted'), fontSize: 10 },
            data: [...starts.map(([i, s]) => ({ xAxis: i - 0.5, season: s })), { yAxis: 1500, season: null, label: { show: false }, lineStyle: { type: 'dashed', color: TOK('--axis') } }] } : undefined })),
      },
      table: { cols: [{ label: 'Franchise' }, { label: 'Grade', num: 1 }, { label: 'Tier' }, { label: 'Now', num: 1 }, { label: 'Peak', num: 1 }, { label: 'Low', num: 1 }],
               rows: R.map((r) => [r.name, r.g || '–', r.tier, Math.round(r.now), `${Math.round(r.peak[0])} (${r.peak[1]}, ${r.peak_g || '–'})`, `${Math.round(r.low[0])} (${r.low[1]})`]) },

    };
  },
  // record-book entries carry owner ids (franchises), so identity comes from the owner profile
  recordRows(key) { return (this.history?.records?.[key] || []).slice(0, 5); },
};

/* History > Luck & skill ranks: every team-season / team-week by breakdown percentile. */
const RANK_COLS = [
  { key: 'who', label: 'Who played', raw: (r) => r.availability, info: 'Injuries and rest: points gained or lost from players sitting out (or playing more than expected). A missed game costs his points minus the next-best option for that cap game. Luck.' },
  { key: 'pickups', label: 'Pickups', raw: (r) => r.pickups, info: "Pickups' points in counted games vs a replacement-level free agent that week. A decision." },
  { key: 'lineup', label: 'Lineup & cap', raw: (r) => r.lineup2, info: 'Which games counted vs the best use of the cap by projection. A decision.' },
  { key: 'unused', label: 'Unused games', raw: (r) => r.unused, info: 'Cap games left empty, each valued at a replacement-level free agent. A decision.' },
  { key: 'perf', label: 'vs projection', raw: (r) => r.perf2, info: 'Points in the games that counted (pickups excluded) vs their pre-game projections. Luck (plus breakouts).' },
  { key: 'luck', label: 'Luck', raw: (r) => r.availability + r.perf2, text: (r) => (r.luck_w != null ? `${fmt.signed(r.luck_w, 1)} wins` : ''), info: 'Wins gained or lost to luck: injuries and rest, players running hot or cold, and the schedule (who you happened to face).', strong: true },
  { key: 'decisions', label: 'Decisions', raw: (r) => r.pickups + r.lineup2 + r.unused, info: 'Pickups + lineup & cap + unused games, per game.', strong: true },
];
window.Ranks = {
  rkOpenKey: null, rkShowInactive: false, projData: null, pjSeason: null, pjOpen: false,
  ranksData: null, rkKind: 'seasons', rkPhase: 'reg', rkShowSmall: false, rkMode: 'all', rkSort: 'luck', rkAsc: false, rkTeam: 'all', rkSeason: 'all', rankColsAll: RANK_COLS,

  async loadRanks() {
    if (!this.projData) {
      this.projData = await fetch('data/projections.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
      const ss = Object.keys(this.projData?.seasons || {});
      if (ss.length && !this.pjSeason) this.pjSeason = ss.sort().pop();
    }
    if (!this.ranksData) {
      const d = await fetch('data/ranks.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
      if (d) {  // the report card lives on the regular-season row; share it with the playoff views
        const rep = Object.fromEntries((d.seasons || []).map((r) => [`${r.season}-${r.team_id}`, r]));
        for (const k of ['seasons_with', 'seasons_po']) (d[k] || []).forEach((r) => { const x = rep[`${r.season}-${r.team_id}`]; if (x) { r.report = x.report; r.reg = x; } });
      }
      this.ranksData = d;
      try { this.rkPhase = localStorage.getItem('rkPhase') || 'reg'; } catch (e) { /* private mode */ }
    }
  },
  setRkPhase(p) { this.rkPhase = p; try { localStorage.setItem('rkPhase', p); } catch (e) { /* private mode */ } },
  get rkDataKey() { return this.rkKind + ({ reg: '', with: '_with', po: '_po' }[this.rkPhase] || ''); },
  // playoffs-only: a one-week run is too small to rank; dimmed and sorted last unless asked for
  rkTiny(r) { return this.rkPhase === 'po' && this.rkKind === 'seasons' && r.weeks < 2; },
  rkDelta(r, k) {
    const d = this.rkPhase === 'reg' || this.rkKind !== 'seasons' ? null : r['d_' + this.rkMode]?.[k];
    return d == null || Math.abs(d) < 3 ? null : d;
  },
  get rkRows() {
    const R = (this.ranksData?.[this.rkDataKey] || []).filter((r) => (this.rkShowInactive || !r.inactive) && (this.rkTeam === 'all' || r.owner_id === this.rkTeam) && (this.rkSeason === 'all' || r.season === +this.rkSeason));
    const k = this.rkSort, m = this.rkMode;
    return R.filter((r) => this.rkShowSmall || !this.rkTiny(r) || this.rkPhase !== 'po')
      .sort((a, b) => (this.rkTiny(a) - this.rkTiny(b)) || (this.rkAsc ? 1 : -1) * ((a[m][k] ?? -1) - (b[m][k] ?? -1)));
  },
  get rkShown() { return this.rkRows.slice(0, this.rkKind === 'weeks' ? 100 : 200); },
  get rkSeasons() { return [...new Set((this.ranksData?.seasons || []).map((r) => r.season))].sort((a, b) => b - a); },
  get rkTeams() {
    const by = {};
    (this.ranksData?.seasons || []).slice().sort((a, b) => a.season - b.season).forEach((r) => { by[r.owner_id] = r.name; });
    return Object.entries(by).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  },
  rkSortBy(k) { if (this.rkSort === k) this.rkAsc = !this.rkAsc; else { this.rkSort = k; this.rkAsc = false; } },
  rkPreset(k, asc = false) { this.rkSort = k; this.rkAsc = asc; },
  rkCell(p) {
    void this.themeTick;
    if (p == null) return '';
    // soft green (good) / red (bad) tints, same family as every other table on the site
    const d = Math.abs(p - 0.5) * 2;
    if (d < 0.3) return '';
    return `background: color-mix(in srgb, var(${p > 0.5 ? '--good' : '--bad'}) ${Math.round(d * d * 30)}%, transparent)`;
  },
  rkFinish(r) {
    if (this.rkKind === 'weeks') return `${r.po ? (r.tier === 'WINNERS_BRACKET' ? 'Playoffs wk' : 'Consolation wk') : 'Wk'} ${r.mp} · ${r.result} ${fmt.n(r.pts)}–${fmt.n(r.opp_pts)} vs ${this.tname(r.opp_id, r.season) || ''}`;
    if (this.rkPhase === 'po') return `${r.po_w}-${r.po_l}${r.po_t ? '-' + r.po_t : ''} in the playoffs · ${r.weeks} wk${r.weeks > 1 ? 's' : ''}` + (r.champion ? ' · 🏆' : '');
    const rec = `${r.w}-${r.l}${r.t ? '-' + r.t : ''}` + (this.rkPhase === 'with' && r.po_weeks ? ` · +${r.po_weeks} playoff wk${r.po_weeks > 1 ? 's' : ''} (${r.po_w}-${r.po_l})` : '');
    if (r.champion) return `${rec} · 🏆 Champion`;
    if (r.runner_up) return `${rec} · Runner-up`;
    if (r.rank_final) return `${rec} · Finished ${fmt.ord(r.rank_final)}`;
    return `${rec}${r.seed ? ' · Seed ' + r.seed : ''}${r.complete ? '' : ' · in progress'}`;
  },
  rkHref(r) {
    return this.rkKind === 'weeks' ? `#/matchup/${r.season}/${r.mp}/${r.matchup_id}` : `#/team/${encodeURIComponent(r.owner_id)}`;
  },
  // season rows also get talent / scoring / schedule up front
  get rankCols() {
    if (this.rkKind !== 'seasons') return RANK_COLS;
    return [
      { key: 'talent', label: 'Talent', text: (r) => (this.rkPhase === 'reg' ? `${fmt.signed(r.report?.talent_vs, 0)}/wk` : (r.x_tal != null ? `${fmt.n(r.x_tal, 1)}/game` : '')), info: 'Proven roster strength: each week, the best possible lineup from players who actually played, valued at their full-season averages, vs that season\'s league average.' },
      { key: 'scoring', label: 'Scoring', text: (r) => (this.rkPhase === 'reg' ? (r.report?.allplay != null ? `${fmt.pct(r.report.allplay, 0)} all-play` : '') : (r.x_ap != null ? `${fmt.pct(r.x_ap, 0)} all-play` : '')), info: 'All-play: the share of teams their weekly scores would have beaten.' },
      { key: 'schedule', label: 'Schedule', text: (r) => (this.rkPhase === 'reg' ? (r.report?.sched != null ? `${fmt.signed(r.report.sched, 1)} wins` : '') : (r.x_sch != null ? `${fmt.signed(r.x_sch, 1)} wins` : '')), info: 'Wins vs what their scores earned in all-play. + = the schedule helped.' },
      ...RANK_COLS,
    ];
  },
  get stickyRows() {
    const S = this.ranksData?.stickiness;
    if (!S) return [];
    const L = { win: 'Win %', talent: 'Talent', scoring: 'Scoring (all-play)', schedule: 'Schedule luck', who: 'Who played', pickups: 'Pickups',
      lineup: 'Lineup & cap', unused: 'Unused games', perf: 'vs projection', luck: 'Luck', decisions: 'Decisions' };
    const verdict = (x) => (x.lo > 0.3 || (x.r >= 0.5 && x.lo > 0) ? ['Skill', '--good', '✔', 'skill']
      : x.lo > 0 ? ['Partly skill', '--ink2', '~', 'partly'] : x.hi < 0 ? ['Flips', '--warn', '↕', 'luck'] : ['Luck', '--muted', '✖', 'luck']);
    return S.stats.filter((x) => x.r != null).map((x) => { const v = verdict(x);
      return { ...x, label: L[x.key] || x.key, verdict: v[0], vcol: v[1], icon: v[2], bucket: v[3] }; })
      .sort((a, b) => b.r - a.r);
  },
  stickyBucket(b) { return this.stickyRows.filter((x) => x.bucket === b); },
  get stickyHeadline() {
    const R = this.stickyRows;
    if (!R.length) return '';
    const list = (xs) => { const n = xs.map((x) => x.label); return n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`; };
    const sk = this.stickyBucket('skill'), lk = this.stickyBucket('luck');
    return (sk.length ? `${list(sk)} repeat${sk.length === 1 ? 's' : ''} year to year: that’s skill or habit.` : 'Nothing clearly repeats year to year yet.')
      + (lk.length ? ` ${list(lk.slice(0, 5))} reset${lk.length === 1 ? 's' : ''} each season: one good year says little about the next.` : '');
  },
  stickyChart() {
    void this.themeTick;
    const R = [...this.stickyRows].reverse();
    if (!R.length) return null;
    return {
      option: {
        ...base(), grid: { ...base().grid, top: 8, left: 8, right: 24, bottom: 24 },
        tooltip: { ...base().tooltip, trigger: 'item', formatter: (p) => { const x = R[p.dataIndex];
          return `<b>${esc(x.label)}</b>` + tipRow('r', fmt.signed(x.r, 2)) + tipRow('90% range', `${fmt.signed(x.lo, 2)} to ${fmt.signed(x.hi, 2)}`)
            + tipRow('Season pairs', x.n) + tipRow('', x.verdict); } },
        xAxis: axis({ type: 'value', min: -1, max: 1, interval: 0.5, axisLabel: { color: TOK('--muted'), fontSize: 11, formatter: (v) => (v > 0 ? '+' : '') + v } }),
        yAxis: catAxis(R.map((x) => x.label), { axisLine: { show: false }, axisLabel: { color: TOK('--ink2'), fontSize: 12 } }),
        series: [
          { type: 'bar', barWidth: 12, data: R.map((x) => ({ value: x.r, itemStyle: { color: TOK(x.vcol === '--muted' ? '--axis' : x.vcol) } })),
            markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: TOK('--axis') }, data: [{ xAxis: 0 }] } },
          { type: 'custom', silent: true, z: 5, data: R.map((x, i) => [x.lo, x.hi, i]),
            renderItem: (params, api) => { const a = api.coord([api.value(0), api.value(2)]), b = api.coord([api.value(1), api.value(2)]);
              const st = { stroke: TOK('--ink'), lineWidth: 1.2 };
              return { type: 'group', children: [{ type: 'line', shape: { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, style: st },
                { type: 'line', shape: { x1: a[0], y1: a[1] - 4, x2: a[0], y2: a[1] + 4 }, style: st },
                { type: 'line', shape: { x1: b[0], y1: b[1] - 4, x2: b[0], y2: b[1] + 4 }, style: st }] }; } },
        ],
      },
      table: { cols: [{ label: 'Stat' }, { label: 'r', num: 1 }, { label: '90% range', num: 1 }, { label: 'Pairs', num: 1 }, { label: '' }],
               rows: this.stickyRows.map((x) => [x.label, fmt.signed(x.r, 2), `${fmt.signed(x.lo, 2)} to ${fmt.signed(x.hi, 2)}`, x.n, `${x.icon} ${x.verdict}`]) },
    };
  },
  rkCellText(c, r) { return c.text ? c.text(r) : `${fmt.signed(c.raw(r), 0)} pts`; },
  rkKey(r) { return `${r.season}-${r.mp || 0}-${r.team_id}`; },
  rkToggle(r) {
    if (this.rkKind !== 'seasons') return this.rkOpen(r);
    this.rkOpenKey = this.rkOpenKey === this.rkKey(r) ? null : this.rkKey(r);
  },
  // league average -> talent -> luck -> decisions -> points per week, as bar widths
  rkSplit(r) {
    const s = r.report?.split;
    if (!s) return [];
    const top = Math.max(...[s.talent, s.luck, s.decisions, s.gap ?? 0].map(Math.abs), 1);
    return [['Roster talent', s.talent], ['Luck', s.luck], ['Decisions', s.decisions], ['Projections vs true level', s.gap ?? 0]]
      .map(([label, v]) => ({ label, v, w: `${Math.round(Math.abs(v) / top * 100)}%` }));
  },
  rkPoLine(q) {
    if (!q) return [];
    const rows = [['Luck', q.luck_reg, q.luck_po], ['Decisions', q.dec_reg, q.dec_po], ['Talent', q.talent_reg, q.talent_po]];
    return rows.filter(([, a, b]) => a != null && b != null).map(([label, a, b]) => {
      const d = Math.round(100 * (b - a));
      const word = { Luck: d > 0 ? 'luckier' : 'unluckier', Decisions: d > 0 ? 'better decisions' : 'worse decisions', Talent: d > 0 ? 'stronger roster' : 'weaker roster' }[label];
      return { label, a: Math.round(100 * a), b: Math.round(100 * b), d, text: Math.abs(d) < 5 ? 'about the same as the season' : `${word} in the playoffs` };
    });
  },
  rkRound(x, i, run) {
    const n = run.filter((y) => y.tier === x.tier).length, k = run.filter((y) => y.tier === x.tier).indexOf(x);
    if (x.tier !== 'WINNERS_BRACKET') return 'Consolation';
    return k === n - 1 ? (n > 1 ? 'Final' : 'Playoffs') : k === n - 2 ? 'Semifinal' : 'Quarterfinal';
  },
  // ---------- projection scorecard
  get pjSeasons() { return Object.keys(this.projData?.seasons || {}).sort().reverse(); },
  get pjS() { return this.projData?.seasons?.[this.pjSeason] || null; },
  get pjAll() {
    const S = Object.values(this.projData?.seasons || {}).map((s) => s.overall).filter(Boolean);
    const n = S.reduce((t, s) => t + s.n, 0) || 1;
    return { n, beat: S.reduce((t, s) => t + s.beat * s.n, 0) / n, mae: S.reduce((t, s) => t + s.mae * s.n, 0) / n };
  },
  pjChart() {
    void this.themeTick;
    const W = this.pjS?.weeks || [];
    if (!W.length) return null;
    return { option: {
      ...base(), grid: { ...base().grid, top: 30, right: 44 },
      legend: { ...base().legend, data: ['Average miss (FP)', 'Beat projection %'] },
      tooltip: { ...base().tooltip, trigger: 'axis', formatter: (ps) => `<b>Week ${W[ps[0].dataIndex].mp}</b>`
        + tipRow('Average miss', `${fmt.n(W[ps[0].dataIndex].mae, 1)} FP`) + tipRow('Beat projection', fmt.pct(W[ps[0].dataIndex].beat, 0))
        + tipRow('Games', W[ps[0].dataIndex].n) },
      xAxis: catAxis(W.map((w) => `Wk ${w.mp}`)),
      yAxis: [axis({ type: 'value', name: 'FP', nameTextStyle: { color: TOK('--muted') } }),
              axis({ type: 'value', min: 0.3, max: 0.7, splitLine: { show: false }, axisLabel: { color: TOK('--muted'), fontSize: 11, formatter: (v) => Math.round(v * 100) + '%' } })],
      series: [
        { type: 'bar', name: 'Average miss (FP)', data: W.map((w) => w.mae), itemStyle: { color: TOK('--data-2') }, barMaxWidth: 18 },
        { type: 'line', name: 'Beat projection %', yAxisIndex: 1, data: W.map((w) => w.beat), lineStyle: { color: TOK('--data'), width: 2 }, itemStyle: { color: TOK('--data') },
          markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: TOK('--axis'), type: 'dashed' }, data: [{ yAxis: 0.5 }] } },
      ],
    } };
  },
  async rkOpen(r) {
    if (this.rkKind === 'seasons' && r.season !== this.season) await this.selectSeason(r.season);
    location.hash = this.rkHref(r);
  },
};
