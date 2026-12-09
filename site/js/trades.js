/* Roster projections (team pages) and the trade analyzer (#/trades). */

window.Trades = {
  rosters: null, tradesData: null, thData: null, rsMode: 'week', trA: '', trB: '', trPickA: [], trPickB: [],

  async loadRosters() {
    const get = (f) => fetch(`data/${f}`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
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
      ...base(), grid: { ...base().grid, top: 14, right: 118 },
      legend: { show: false },
      tooltip: { ...base().tooltip, trigger: 'axis',
        formatter: (ps) => `<b>${fmt.date(dates[ps[0].dataIndex])}</b>` + ps.map((p) => tipRow(p.seriesName, fmt.n(p.value, 0))).join('') },
      xAxis: catAxis(dates.map((d) => fmt.date(d)), { boundaryGap: false }),
      yAxis: axis({ type: 'value' }),
      series: sides.map((s, i) => ({ type: 'line', name: s.name, data: s.so_far.cum.map((c) => c.pts), symbol: 'none',
        lineStyle: { width: 2.5, color: this.tradeColor(i) }, itemStyle: { color: this.tradeColor(i) },
        endLabel: { show: true, color: this.tradeColor(i), fontSize: 11.5, fontWeight: 600, formatter: (p) => `${s.name.length > 13 ? s.name.slice(0, 12) + '…' : s.name}  ${fmt.n(p.value, 0)}` } })),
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
  trView: 'trades', ofWith: 'all', ofData: null, ofSeason: 'all', ofTeam: 'all', ofOutcome: 'all', ofLabel: 'all', ofQ: '', ofLimit: 30, ofOpen: null,
  OF_LABELS: ['Real offer', 'Worth a look', 'Fishing', 'Lowball', 'Insulting', 'Overpay', 'Low stakes'],
  OF_OUTCOMES: [['accepted', 'Accepted'], ['declined', 'Declined'], ['withdrawn', 'Withdrawn'], ['revised', 'Revised'], ['expired', 'Ignored'],
    ['auto', 'Players moved'], ['vetoed', 'Vetoed'], ['pending', 'Open']],
  async loadOffers() {
    if (!this.ofData) this.ofData = await fetch('data/offers.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  ofShow(v) { this.trView = v; if (v === 'offers') this.loadOffers(); },
  ofTeamInfo(season, tid) { return this.ofData?.teams?.[season]?.[tid] || { name: `Team ${tid}` }; },
  ofName(o, tid) { return this.ofTeamInfo(o.season, tid).name; },
  get ofSeasons() { return Object.keys(this.ofData?.seasons || {}).map(Number).sort((a, b) => b - a); },
  // owners who appear in any offer, latest team name
  get ofOwners() {
    return memo('ofOwners', [this.ofData, this.history], () => {
    const by = {};
    Object.entries(this.ofData?.teams || {}).sort().forEach(([, T]) => Object.values(T).forEach((x) => { by[x.owner_id] = this.profile(x.owner_id).name || x.name; }));
    return Object.entries(by).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    });
  },
  ofOwnerOf(o, tid) { return this.ofTeamInfo(o.season, tid).owner_id; },
  ofInvolves(o, owner) { return [o.proposer, ...o.receivers].some((t) => this.ofOwnerOf(o, t) === owner); },
  get ofScope() {
    return memo('ofScope', [this.ofData, this.ofSeason, this.ofTeam], () => {
    return (this.ofData?.offers || []).filter((o) => (this.ofSeason === 'all' || o.season === +this.ofSeason)
      && (this.ofTeam === 'all' || this.ofInvolves(o, this.ofTeam)));
    });
  },
  get ofList() {
    return memo('ofList', [this.ofData, this.ofSeason, this.ofTeam, this.ofWith, this.ofOutcome, this.ofLabel, this.ofQ], () => {
    const q = this.ofQ.trim().toLowerCase();
    return this.ofScope.filter((o) => (this.ofWith === 'all' || this.ofInvolves(o, this.ofWith)) && (this.ofOutcome === 'all' || o.outcome === this.ofOutcome) && (this.ofLabel === 'all' || o.label === this.ofLabel)
      && (!q || o.items.some((it) => (it.name || '').toLowerCase().includes(q))
        || [o.proposer, ...o.receivers].some((t) => this.ofName(o, t).toLowerCase().includes(q))));
    });
  },
  get ofHidden() {
    const S = this.ofData?.seasons || {};
    return Object.entries(S).filter(([s]) => this.ofSeason === 'all' || +s === +this.ofSeason)
      .reduce((n, [, v]) => n + Object.values(v.hidden || {}).reduce((a, b) => a + b, 0), 0);
  },
  // headline cards for the current season / team filter
  get ofHead() {
    return memo('ofHead', [this.ofData, this.ofSeason, this.ofTeam], () => {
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
    });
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
  // ---- negotiation threads ----
  ofThread(o) {
    return memo('ofThread:' + o.thread, [this.ofData], () => (this.ofData?.offers || []).filter((x) => x.thread === o.thread).sort((a, b) => (a.ts || 0) - (b.ts || 0)));
  },
  // each offer in the thread as a chat bubble: side, what changed since the previous one, time gap
  ofThreadSteps(o) {
    return memo('ofSteps:' + o.thread, [this.ofData, this.history], () => this._ofThreadSteps(o));
  },
  _ofThreadSteps(o) {
    const T = this.ofThread(o);
    if (!T.length) return [];
    const starter = T[0].proposer;
    const key = (it) => `${it.pid}>${it.to}`;
    // "Kobes now also gets A, B" grouped by the team receiving them
    const group = (items, o, verb) => Object.values(items.reduce((g, it) => {
      (g[it.to] ||= { to: it.to, names: [] }).names.push(it.name || 'Player ' + it.pid);
      return g;
    }, {})).map((g) => `${this.ofName(o, g.to)} ${verb} ${g.names.join(', ')}`);
    const steps = T.map((x, i) => {
      const p = T[i - 1];
      const step = { o: x, side: x.proposer === starter ? 'l' : 'r', add: [], drop: [], gap: '', fresh: false, end: this.ofWhen(x) };
      if (p) {
        const pk = new Set(p.items.map(key)), xk = new Set(x.items.map(key));
        const added = x.items.filter((it) => !pk.has(key(it))), dropped = p.items.filter((it) => !xk.has(key(it)));
        const shared = new Set(x.items.map((it) => it.pid)).size && x.items.some((it) => p.items.some((q) => q.pid === it.pid));
        if (!shared) step.fresh = true;
        else { step.add = group(added, x, 'now gets'); step.drop = group(dropped, x, 'no longer gets'); }
        const g = x.ts && (p.te || p.ts) ? (x.ts - (p.te || p.ts)) / 60000 : null;
        step.gap = g == null ? '' : g < 1 ? 'right away' : this.ofTime(g).replace(/^in /, '') + ' later';
      }
      return step;
    });
    // ESPN cancels an offer when it's answered with a counter: say so instead of "players moved"
    steps.forEach((st, i) => {
      const n = steps[i + 1];
      if (n && n.o.move === 'Counteroffer' && (st.o.outcome === 'auto'
        || (['withdrawn', 'declined'].includes(st.o.outcome) && st.o.te && n.o.ts && Math.abs(n.o.ts - st.o.te) < 5 * 60000))) st.end = 'Answered with a counteroffer';
    });
    return steps;
  },
  ofClock(ms) {
    return ms ? new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  },
  ofThreadEnd(T) {
    const deal = T.find((x) => x.outcome === 'accepted');
    if (deal) return { done: true, txt: 'Deal done' };
    if (T.some((x) => x.outcome === 'vetoed')) return { done: false, txt: 'Agreed, then vetoed' };
    const last = T[T.length - 1];
    return { done: false, txt: last.outcome === 'pending' ? 'Still talking' : 'No deal · ' + this.ofWhen(last).toLowerCase() };
  },
  // longest back-and-forths in the current season / team filter
  get ofThreadsTop() {
    return memo('ofThreadsTop', [this.ofData, this.ofSeason, this.ofTeam], () => {
    const seen = new Set(), out = [];
    this.ofScope.filter((o) => o.thread_n >= 3).forEach((o) => {
      if (seen.has(o.thread)) return;
      seen.add(o.thread);
      const T = this.ofThread(o), a = T[0], z = T[T.length - 1];
      const span = (z.te || z.ts) && a.ts ? ((z.te || z.ts) - a.ts) / 60000 : null;
      out.push({ id: o.thread, last: z, first: a, n: T.length, end: this.ofThreadEnd(T), span,
        counters: T.filter((x) => x.move === 'Counteroffer').length,
        players: [...new Set(T.flatMap((x) => x.items.map((it) => it.name)))].filter(Boolean) });
    });
    return out.sort((x, y) => y.n - x.n || (y.last.ts || 0) - (x.last.ts || 0)).slice(0, 6);
    });
  },
  // open one offer in the log, clearing filters that would hide it
  ofJump(id) {
    this.ofOutcome = 'all'; this.ofLabel = 'all'; this.ofQ = ''; this.ofWith = 'all';
    let i = this.ofList.findIndex((x) => x.id === id);
    if (i < 0) { this.ofTeam = 'all'; this.ofSeason = 'all'; i = this.ofList.findIndex((x) => x.id === id); }
    this.ofLimit = Math.max(this.ofLimit, i + 1);
    this.ofOpen = id;
    this.$nextTick(() => document.getElementById('of-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  },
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
  // ---- activity (visible offers only), for the season filter; team filter ignored so everyone compares
  get ofSeasonScope() {
    return memo('ofSeasonScope', [this.ofData, this.ofSeason], () => { return (this.ofData?.offers || []).filter((o) => this.ofSeason === 'all' || o.season === +this.ofSeason);
    });
  },
  ofOwnerStats(L, owner) {
    const own = (o, t) => this.ofOwnerOf(o, t) === owner;
    const sent = L.filter((o) => own(o, o.proposer)), got = L.filter((o) => o.receivers.some((r) => own(o, r)));
    const real = (A) => A.filter((o) => !o.low_stakes);
    const answered = got.filter((o) => ['declined', 'accepted'].includes(o.outcome) && o.mins != null).map((o) => o.mins).sort((a, b) => a - b);
    const declines = got.filter((o) => o.outcome === 'declined' && o.mins != null).map((o) => o.mins);
    const passed = got.filter((o) => !['accepted', 'pending'].includes(o.outcome) && !this.ofTooSoon(o));
    let hidden = 0;
    Object.entries(this.ofData?.seasons || {}).forEach(([s, v]) => {
      if (this.ofSeason !== 'all' && +s !== +this.ofSeason) return;
      Object.entries(v.hidden || {}).forEach(([tid, n]) => { if (this.ofData.teams?.[s]?.[tid]?.owner_id === owner) hidden += n; });
    });
    const partners = {};
    [...sent.map((o) => o.receivers[0]).map((t, i) => this.ofOwnerOf(sent[i], t)), ...got.map((o) => this.ofOwnerOf(o, o.proposer))]
      .forEach((p) => { partners[p] = (partners[p] || 0) + 1; });
    const top = Object.entries(partners).sort((a, b) => b[1] - a[1])[0];
    const by = (A, f) => A.slice().sort((a, b) => f(a) - f(b))[0];
    return {
      owner, name: this.profile(owner).name || this.ofOwners.find((x) => x.id === owner)?.name || '',
      sent: sent.length, got: got.length, hidden,
      sentAcc: sent.filter((o) => o.outcome === 'accepted').length, gotAcc: got.filter((o) => o.outcome === 'accepted').length,
      tilt: real(sent).length ? real(sent).reduce((a, o) => a + o.edge, 0) / real(sent).length : null,
      lowball: sent.length ? sent.filter((o) => ['Fishing', 'Lowball', 'Insulting'].includes(o.label)).length / sent.length : null,
      serious: sent.length ? Math.round(sent.reduce((a, o) => a + o.score, 0) / sent.length) : null,
      resp: answered.length ? answered[Math.floor(answered.length / 2)] : null,
      fastestNo: declines.length ? Math.min(...declines) : null,
      instant: got.filter((o) => o.tags.includes('Instant no')).length,
      partner: top ? { owner: top[0], n: top[1] } : null,
      dodged: by(passed, (o) => o.hind.net), passedOn: by(passed, (o) => -o.hind.net),
    };
  },
  ofSort: 'sent', ofSortAsc: false,
  get ofOwnerRows() {
    return memo('ofOwnerRows', [this.ofData, this.ofSeason, this.ofSort, this.ofSortAsc, this.history], () => {
    const L = this.ofSeasonScope;
    const ids = new Set();
    L.forEach((o) => [o.proposer, ...o.receivers].forEach((t) => ids.add(this.ofOwnerOf(o, t))));
    const R = [...ids].filter(Boolean).map((id) => this.ofOwnerStats(L, id));
    const k = this.ofSort, dir = this.ofSortAsc ? 1 : -1;
    return R.sort((a, b) => ((a[k] ?? -1e9) - (b[k] ?? -1e9)) * dir || b.sent - a.sent);
    });
  },
  ofSortBy(k) { if (this.ofSort === k) this.ofSortAsc = !this.ofSortAsc; else { this.ofSort = k; this.ofSortAsc = ['resp', 'fastestNo', 'tilt'].includes(k); } },
  // partner map: rows send, columns receive
  get ofMatrix() {
    return memo('ofMatrix', [this.ofData, this.ofSeason, this.history], () => {
    const L = this.ofSeasonScope, rows = this.ofOwnerRows.slice().sort((a, b) => a.name.localeCompare(b.name));
    const cell = {};
    L.forEach((o) => {
      const a = this.ofOwnerOf(o, o.proposer), b = this.ofOwnerOf(o, o.receivers[0]), k = a + '|' + b;
      cell[k] = cell[k] || { n: 0, acc: 0 };
      cell[k].n++; if (o.outcome === 'accepted') cell[k].acc++;
    });
    const max = Math.max(1, ...Object.values(cell).map((c) => c.n));
    return { owners: rows.map((r) => ({ id: r.owner, name: r.name })), cell, max };
    });
  },
  ofCellStyle(c, max) {
    void this.themeTick;
    return c && c.n ? `background: color-mix(in srgb, var(--s1) ${Math.round(12 + 70 * c.n / max)}%, transparent)` : '';
  },
  ofFilterPair(a, b) { this.ofTeam = a; this.ofWith = b; this.ofQ = ''; this.ofOutcome = 'all'; this.ofLabel = 'all'; this.ofLimit = 30; document.getElementById('of-log')?.scrollIntoView({ behavior: 'smooth' }); },
  // most-wanted: players asked for, how often, by how many teams, and whether their team ever let go
  get ofWanted() {
    return memo('ofWanted', [this.ofData, this.ofSeason, this.history], () => {
    const by = {};
    this.ofSeasonScope.forEach((o) => o.items.filter((it) => it.to === o.proposer).forEach((it) => {
      const w = by[it.pid] = by[it.pid] || { pid: it.pid, name: it.name, n: 0, askers: new Set(), holders: new Set(), refused: 0, acc: 0, seasons: new Set() };
      w.n++; w.askers.add(this.ofOwnerOf(o, o.proposer)); w.holders.add(this.ofOwnerOf(o, it.from)); w.seasons.add(o.season);
      if (o.outcome === 'accepted') w.acc++; else if (['declined', 'expired'].includes(o.outcome)) w.refused++;
    }));
    return Object.values(by).map((w) => ({ ...w, askers: w.askers.size, holders: [...w.holders].map((h) => this.profile(h).name || '').filter(Boolean),
      seasons: [...w.seasons].sort() })).sort((a, b) => b.n - a.n || b.askers - a.askers).slice(0, 15);
    });
  },
  // team page: this owner's trade habits, all seasons
  get teamTradeTraits() {
    return memo('teamTradeTraits', [this.ofData, this.teamOwner, this.season, this.history], () => {
    if (!this.ofData || !this.teamOwner) return null;
    const all = this.ofData.offers || [], cur = all.filter((o) => o.season === this.season);
    const A = this.ofOwnerStats(all, this.teamOwner);
    if (!A.sent && !A.got) return null;
    const seasons = new Set(all.filter((o) => this.ofInvolves(o, this.teamOwner)).map((o) => o.season)).size;
    return { all: A, cur: this.ofOwnerStats(cur, this.teamOwner), seasons };
    });
  },
  ofOpenTeam() { this.ofTeam = this.teamOwner; this.ofSeason = 'all'; this.trView = 'offers'; this.loadOffers(); location.hash = '#/moves/trades'; },
  ofPct(x) { return x == null ? '–' : fmt.pct(x, 0); },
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
      ...base(), grid: { ...base().grid, top: 14, right: 118 },
      legend: { show: false },
      tooltip: { ...base().tooltip, trigger: 'axis',
        formatter: (ps) => `<b>${fmt.date(ps[0].value[0])}</b>` + ps.map((p) => tipRow(p.seriesName, fmt.n(p.value[1], 0))).join('') },
      xAxis: axis({ type: 'time', splitLine: { show: false }, axisLabel: { color: TOK('--muted'), fontSize: 11, formatter: (v) => fmt.date(new Date(v).toISOString().slice(0, 10)) } }),
      yAxis: axis({ type: 'value' }),
      series: sides.map((s, i) => ({ type: 'line', name: s.name, data: s.cum.map((c) => [c.date, c.pts]), symbol: 'none',
        lineStyle: { width: 2.5, color: this.tradeColor(i) }, itemStyle: { color: this.tradeColor(i) },
        endLabel: { show: true, color: this.tradeColor(i), fontSize: 11.5, fontWeight: 600, formatter: (p) => `${s.name.length > 13 ? s.name.slice(0, 12) + '…' : s.name}  ${fmt.n(p.value[1], 0)}` } })),
    } };
  },
  // two clearly different series colors (franchise colors can be too close to tell apart)
  tradeColor(i) { return TOK(i === 0 ? '--s1' : '--s2'); },
  tradeScore(s) { return s.so_far ? s.so_far.counted + s.so_far.spot_counted : null; },
  pctPts(x) { return `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(100 * x).toFixed(1)}`; },
};
