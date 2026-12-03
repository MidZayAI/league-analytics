/* Roster projections (team pages) and the trade analyzer (#/trades). */

window.Trades = {
  rosters: null, tradesData: null, thData: null, rsMode: 'week', trA: '', trB: '', trPickA: [], trPickB: [],

  async loadRosters() {
    const get = (f) => fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    [this.rosters, this.tradesData, this.thData] = await Promise.all([get('rosters.json'), get('trades.json'), get('trade_history.json')]);
  },
  rosterOf(teamId) { return this.isLiveSeason ? this.rosters?.teams?.[teamId] || null : null; },
  // today: betting-line projections for this team's players with a game left today (today.json)
  get teamToday() {
    const t = this.T && this.isLiveSeason ? this.today?.teams?.[this.T.team_id] : null;
    return (t?.players || []).slice().sort((a, b) => (b.fp ?? b.model ?? 0) - (a.fp ?? a.model ?? 0));
  },
  get teamRoster() {
    const r = this.T && this.rosterOf(this.T.team_id);
    if (!r) return null;
    const key = (p) => (this.rsMode === 'week' ? (p.week?.fpg ?? -1) : p.ros);
    return { ...r, players: r.players.slice().sort((a, b) => key(b) - key(a)) };
  },

  // cap-aware weekly points: best rest-of-season games up to the average cap (same as pipeline/rosters.fill)
  capFill(players) {
    let left = this.rosters?.cap_avg || 0, total = 0;
    for (const p of players.slice().sort((a, b) => b.ros - a.ros)) {
      const g = Math.min(left, p.gpw * p.avail);
      total += g * p.ros;
      left -= g;
      if (left <= 0) break;
    }
    return total;
  },
  trTeams() { return Object.entries(this.rosters?.teams || {}).map(([id, t]) => ({ id, name: t.name })); },
  trToggle(side, id) {
    const k = side === 'A' ? 'trPickA' : 'trPickB';
    this[k] = this[k].includes(id) ? this[k].filter((x) => x !== id) : [...this[k], id];
  },
  trLoad(trade) {
    const [a, b] = trade.teams;
    this.trA = String(a.team_id); this.trB = String(b.team_id);
    this.trPickA = a.out.map((p) => p.id); this.trPickB = b.out.map((p) => p.id);
    document.getElementById('trade-builder')?.scrollIntoView({ behavior: 'smooth' });
  },
  // what-if: weekly change from the cap fill, odds change estimated from every team's sensitivity
  get trResult() {
    const R = this.rosters?.teams;
    if (!R || !this.trA || !this.trB || this.trA === this.trB || (!this.trPickA.length && !this.trPickB.length)) return null;
    const A = R[this.trA], B = R[this.trB];
    const outA = A.players.filter((p) => this.trPickA.includes(p.id));
    const outB = B.players.filter((p) => this.trPickB.includes(p.id));
    const afterA = A.players.filter((p) => !this.trPickA.includes(p.id)).concat(outB);
    const afterB = B.players.filter((p) => !this.trPickB.includes(p.id)).concat(outA);
    const d = { [this.trA]: this.capFill(afterA) - this.capFill(A.players), [this.trB]: this.capFill(afterB) - this.capFill(B.players) };
    const shift = this.rosters.shift || 10;
    const odds = (tid, k) => Object.entries(d).reduce((s, [j, dj]) => s + (dj / shift) * (R[j].sens_on?.[tid]?.[k] || 0), 0);
    const side = (tid, ins, outs) => ({
      tid, name: R[tid].name, ins, outs, weekly: d[tid],
      ros: ins.reduce((s, p) => s + p.ros, 0) - outs.reduce((s, p) => s + p.ros, 0),
      playoff: odds(tid, 'playoff'), title: odds(tid, 'title'),
    });
    const sides = [side(this.trA, outB, outA), side(this.trB, outA, outB)];
    const best = sides.slice().sort((x, y) => (y.title + y.playoff / 4) - (x.title + x.playoff / 4))[0];
    return { sides, best };
  },
  // how the trade has played out: cumulative counted points (incoming players + roster-spot pickups)
  tradeCumChart(tr) {
    void this.themeTick;
    const sides = (tr.teams || []).filter((s) => s.so_far?.cum?.length);
    if (sides.length < 2) return null;
    const dates = sides[0].so_far.cum.map((c) => c.date);
    return { option: {
      ...base(), grid: { ...base().grid, top: 36, right: 40 },
      legend: { ...base().legend, data: sides.map((s) => s.name) },
      tooltip: { ...base().tooltip, trigger: 'axis',
        formatter: (ps) => `<b>${fmt.date(dates[ps[0].dataIndex])}</b>` + ps.map((p) => tipRow(p.seriesName, fmt.n(p.value, 0))).join('') },
      xAxis: catAxis(dates.map((d) => fmt.date(d)), { boundaryGap: false }),
      yAxis: axis({ type: 'value' }),
      series: sides.map((s, i) => ({ type: 'line', name: s.name, data: s.so_far.cum.map((c) => c.pts), symbol: 'none',
        lineStyle: { width: 2.5, color: this.swColor(s.team_id) }, itemStyle: { color: this.swColor(s.team_id) },
        endLabel: { show: true, color: TOK('--ink2'), fontSize: 11, formatter: (p) => fmt.n(p.value, 0) } })),
    } };
  },
  tradeOddsChart(tr) {
    void this.themeTick;
    const o = tr.odds_series;
    if (!o || o.mps.length < 2) return null;
    const lbl = o.mps.map((m) => `Wk ${m}`);
    const series = [];
    tr.teams.forEach((s, i) => {
      const t = o.teams[s.team_id];
      if (!t) return;
      series.push({ type: 'line', name: `${s.name} · playoffs`, data: t.playoff, symbolSize: 6,
        lineStyle: { width: 2, color: this.swColor(s.team_id) }, itemStyle: { color: this.swColor(s.team_id) },
        markLine: series.length ? undefined : { silent: true, symbol: 'none', label: { formatter: 'Trade', color: TOK('--muted') },
          lineStyle: { color: TOK('--axis'), type: 'dashed' }, data: [{ xAxis: `Wk ${o.trade_mp}` }] } });
      series.push({ type: 'line', name: `${s.name} · title`, data: t.title, symbolSize: 5,
        lineStyle: { width: 1.5, type: 'dashed', color: this.swColor(s.team_id) }, itemStyle: { color: this.swColor(s.team_id) } });
    });
    return { option: {
      ...base(), grid: { ...base().grid, top: 56, right: 16 },
      legend: { ...base().legend, data: series.map((x) => x.name) },
      tooltip: { ...base().tooltip, trigger: 'axis',
        formatter: (ps) => `<b>${lbl[ps[0].dataIndex]}</b>` + ps.map((p) => tipRow(p.seriesName, p.value == null ? '–' : fmt.pct(p.value, 0))).join('') },
      xAxis: catAxis(lbl, { boundaryGap: false }),
      yAxis: axis({ type: 'value', min: 0, max: 1, axisLabel: { color: TOK('--muted'), fontSize: 11, formatter: (v) => Math.round(v * 100) + '%' } }),
      series,
    } };
  },
  // ---------- trade offers, including the ones that never happened (offers.json)
  trView: 'trades', ofData: null, ofSeason: 'all', ofTeam: 'all', ofOutcome: 'all', ofLabel: 'all', ofQ: '', ofLimit: 30, ofOpen: null,
  OF_LABELS: ['Real offer', 'Worth a look', 'Fishing', 'Lowball', 'Insulting', 'Overpay', 'Low stakes'],
  OF_OUTCOMES: [['accepted', 'Accepted'], ['declined', 'Declined'], ['withdrawn', 'Withdrawn'], ['revised', 'Revised'], ['expired', 'Ignored'],
    ['auto', 'Players moved'], ['vetoed', 'Vetoed'], ['pending', 'Open']],
  async loadOffers() {
    if (!this.ofData) this.ofData = await fetch('data/offers.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  },
  ofShow(v) { this.trView = v; if (v === 'offers') this.loadOffers(); },
  ofTeamInfo(season, tid) { return this.ofData?.teams?.[season]?.[tid] || { name: `Team ${tid}` }; },
  ofName(o, tid) { return this.ofTeamInfo(o.season, tid).name; },
  get ofSeasons() { return Object.keys(this.ofData?.seasons || {}).map(Number).sort((a, b) => b - a); },
  // owners who appear in any offer, latest team name
  get ofOwners() {
    const by = {};
    Object.entries(this.ofData?.teams || {}).sort().forEach(([, T]) => Object.values(T).forEach((x) => { by[x.owner_id] = this.profile(x.owner_id).name || x.name; }));
    return Object.entries(by).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  },
  ofOwnerOf(o, tid) { return this.ofTeamInfo(o.season, tid).owner_id; },
  ofInvolves(o, owner) { return [o.proposer, ...o.receivers].some((t) => this.ofOwnerOf(o, t) === owner); },
  get ofScope() {
    return (this.ofData?.offers || []).filter((o) => (this.ofSeason === 'all' || o.season === +this.ofSeason)
      && (this.ofTeam === 'all' || this.ofInvolves(o, this.ofTeam)));
  },
  get ofList() {
    const q = this.ofQ.trim().toLowerCase();
    return this.ofScope.filter((o) => (this.ofOutcome === 'all' || o.outcome === this.ofOutcome) && (this.ofLabel === 'all' || o.label === this.ofLabel)
      && (!q || o.items.some((it) => (it.name || '').toLowerCase().includes(q))
        || [o.proposer, ...o.receivers].some((t) => this.ofName(o, t).toLowerCase().includes(q))));
  },
  get ofHidden() {
    const S = this.ofData?.seasons || {};
    return Object.entries(S).filter(([s]) => this.ofSeason === 'all' || +s === +this.ofSeason)
      .reduce((n, [, v]) => n + Object.values(v.hidden || {}).reduce((a, b) => a + b, 0), 0);
  },
  // headline cards for the current season / team filter
  get ofHead() {
    const L = this.ofScope;
    if (!L.length) return null;
    const notTaken = L.filter((o) => !['accepted', 'pending'].includes(o.outcome) && !this.ofTooSoon(o));
    const by = (arr, f) => arr.slice().sort((a, b) => f(b) - f(a))[0];
    return {
      n: L.length, acc: L.filter((o) => o.outcome === 'accepted').length,
      instant: L.filter((o) => o.tags.includes('Instant no')).length,
      lowball: by(L.filter((o) => !o.low_stakes), (o) => o.edge),
      dodged: by(notTaken, (o) => -o.hind.net),
      steal: by(notTaken, (o) => o.hind.net),
    };
  },
  ofLabelColor(l) {
    return { 'Real offer': 'var(--s1)', 'Worth a look': 'var(--s3)', Fishing: 'var(--s4)', Lowball: 'var(--s2)', Insulting: 'var(--s8)',
      Overpay: 'var(--s7)', 'Low stakes': 'var(--muted)' }[l] || 'var(--muted)';
  },
  ofOutcomeTxt(o) { return Object.fromEntries(this.OF_OUTCOMES)[o.outcome] || o.outcome; },
  ofTime(m) {
    if (m == null) return '';
    if (m < 1) return 'within a minute';
    if (m < 90) return `in ${Math.round(m)} min`;
    if (m < 48 * 60) return `in ${(m / 60).toFixed(m < 600 ? 1 : 0)} hr`;
    return `in ${Math.round(m / 1440)} days`;
  },
  ofWhen(o) {
    const who = o.outcome === 'declined' ? 'Declined' : o.outcome === 'accepted' ? 'Accepted' : o.outcome === 'withdrawn' ? 'Withdrawn'
      : o.outcome === 'revised' ? 'Replaced with a new offer' : o.outcome === 'expired' ? 'Ignored until it expired'
      : o.outcome === 'auto' ? 'Canceled when the players were traded elsewhere' : o.outcome === 'vetoed' ? 'Accepted, then vetoed' : 'Still open';
    return who + (['declined', 'accepted', 'withdrawn', 'revised'].includes(o.outcome) && o.mins != null ? ' ' + this.ofTime(o.mins) : '');
  },
  ofGets(o, tid) { return o.items.filter((it) => it.to === tid); },
  // fairness bar: marker position 0..1, 0.5 = fair; right = toward the proposer
  ofBarPos(o) { return Math.min(1, Math.max(0, 0.5 + o.edge / 2)); },
  ofEdgeTxt(o) {
    if (o.low_stakes) return 'Little value either way on the day';
    const p = Math.round(Math.abs(o.edge) * 100);
    if (p <= 10) return `About even on the day (${p}% tilt)`;
    const fav = o.edge > 0 ? this.ofName(o, o.proposer) : this.ofName(o, o.receivers[0]);
    return `Tilted ${p}% toward ${fav} on the day (${fmt.signed(Math.abs(o.edge_pw), 0)} pts/wk of value)`;
  },
  ofHindTxt(o) {
    const h = o.hind, r = this.ofName(o, o.receivers[0]), n = Math.round(Math.abs(h.net));
    const sofar = h.final ? '' : ' so far';
    if (this.ofTooSoon(o)) return 'Too early to tell how it would have played out.';
    if (h.verdict === "Wouldn't have mattered" || h.verdict === 'About even') return `${h.verdict}${sofar}: within ${n} pts for ${r}.`;
    if (o.outcome === 'accepted') return `${h.verdict}${sofar}: ${r} came out ${h.net > 0 ? 'ahead' : 'behind'} by ${n} pts above replacement (${fmt.signed(h.wins, 1)} wins).`;
    return `${h.verdict}${sofar}: taking it would have ${h.net > 0 ? 'gained' : 'cost'} ${r} ${n} pts above replacement (${fmt.signed(h.wins, 1)} wins).`;
  },
  // the season is still going and the offer is less than two weeks old: hindsight says nothing yet
  ofTooSoon(o) {
    return !o.hind.final && o.date && (new Date(this.ofData?.updated_at || Date.now()) - new Date(o.date + 'T12:00')) < 14 * 86400000;
  },
  ofHindColor(o) { if (this.ofTooSoon(o)) return 'var(--muted)'; return Math.abs(o.hind.net) < 1 || ['Wouldn\'t have mattered', 'About even'].includes(o.hind.verdict) ? 'var(--muted)' : (o.outcome === 'accepted') === (o.hind.net > 0) ? 'var(--good)' : 'var(--bad)'; },
  ofScoreColor(s) { return s >= 75 ? 'var(--good)' : s >= 45 ? 'var(--warn)' : 'var(--bad)'; },

  // ---------- every trade since 2021-22 (trade_history.json)
  thSeason: 'all', thOwner: 'all', thSort: 'margin', thOpenKey: null, thOneSided: true,
  TH_GRADES: [['total', 'Total'], ['overall', 'Reg. season'], ['playoffs', 'Playoffs'], ['at_time', 'On the day']],
  thKey(tr) { return `${tr.date}-${tr.teams.map((s) => s.team_id).join('-')}`; },
  get thSeasons() { return [...new Set((this.thData?.trades || []).map((t) => t.season))].sort((a, b) => b - a); },
  get thList() {
    let L = (this.thData?.trades || []).slice();
    if (this.thSeason !== 'all') L = L.filter((t) => t.season === +this.thSeason);
    if (this.thOwner !== 'all') L = L.filter((t) => t.teams.some((s) => s.owner_id === this.thOwner));
    if (!this.thOneSided) L = L.filter((t) => !t.one_sided);
    const po = (t) => Math.max(...t.teams.map((s) => Math.abs(s.po_theory || 0)));
    const by = { margin: (a, b) => b.margin - a.margin, date: (a, b) => (a.date < b.date ? 1 : -1), playoffs: (a, b) => po(b) - po(a) };
    return L.sort(by[this.thSort]);
  },
  // the winner first (most counted points after the trade)
  thSides(tr) { return tr.teams.slice().sort((a, b) => b.net_all - a.net_all); },
  thGrade(s, k) { return s?.grades?.[k]?.grade || null; },
  thG(g) { return g ? `color: ${this.drGradeColor(g)}` : 'color: var(--muted)'; },
  thShort(n) { const p = (n || '').split(' '); return p.length > 1 ? `${p[0][0]}. ${p.slice(1).join(' ')}` : n; },
  thToggle(tr) { const k = this.thKey(tr); this.thOpenKey = this.thOpenKey === k ? null : k; },
  thIsOpen(tr) { return this.thOpenKey === this.thKey(tr); },
  thOwnerName(id) { return this.thData?.leaders?.find((o) => o.owner_id === id)?.name || ''; },
  thFilterOwner(id) {
    this.thOwner = id; this.thSeason = 'all';
    document.getElementById('trade-history')?.scrollIntoView({ behavior: 'smooth' });
  },
  // the same trade in the history file (for grade badges on this season's cards)
  thMatch(tr, s) {
    return (this.thData?.trades || []).find((x) => x.season === this.meta?.current_season
      && x.teams.some((t) => t.team_id === s.team_id && t.in.some((p) => s.in.some((q) => q.id === p.id))))
      ?.teams.find((t) => t.team_id === s.team_id) || null;
  },
  thOdds(s) {
    const o = s.odds || {};
    if (o.playoff_before == null) return '';
    return `Playoff odds ${fmt.pct(o.playoff_before, 0)} → ${fmt.pct(o.playoff_after, 0)} · title ${fmt.pct(o.title_before, 0)} → ${fmt.pct(o.title_after, 0)} the week of the trade`;
  },
  thCumChart(tr) {
    void this.themeTick;
    const sides = tr.teams.filter((s) => s.cum?.length);
    if (!sides.length) return null;
    return { option: {
      ...base(), grid: { ...base().grid, top: 36, right: 44 },
      legend: { ...base().legend, data: sides.map((s) => s.name) },
      tooltip: { ...base().tooltip, trigger: 'axis',
        formatter: (ps) => `<b>${fmt.date(ps[0].value[0])}</b>` + ps.map((p) => tipRow(p.seriesName, fmt.n(p.value[1], 0))).join('') },
      xAxis: axis({ type: 'time', splitLine: { show: false }, axisLabel: { color: TOK('--muted'), fontSize: 11, formatter: (v) => fmt.date(new Date(v).toISOString().slice(0, 10)) } }),
      yAxis: axis({ type: 'value' }),
      series: sides.map((s, i) => ({ type: 'line', name: s.name, data: s.cum.map((c) => [c.date, c.pts]), symbol: 'none',
        lineStyle: { width: 2.5, color: this.tradeColor(i) }, itemStyle: { color: this.tradeColor(i) },
        endLabel: { show: true, color: TOK('--ink2'), fontSize: 11, formatter: (p) => fmt.n(p.value[1], 0) } })),
    } };
  },
  // two clearly different series colors (franchise colors can be too close to tell apart)
  tradeColor(i) { return TOK(i === 0 ? '--s1' : '--s2'); },
  tradeScore(s) { return s.so_far ? s.so_far.counted + s.so_far.spot_counted : null; },
  pctPts(x) { return `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(100 * x).toFixed(1)}`; },
};
