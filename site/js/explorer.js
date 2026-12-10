// sorted-array search: index of the first value >= v (or > v when after is true)
function exBound(a, v, after) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (after ? a[m] <= v : a[m] < v) lo = m + 1; else hi = m; }
  return lo;
}

/* Stats tab: every team-season with every sortable stat (site/data/explorer.json), BBall Index style.
   Each stat column shows value + percentile on a heat scale; pick columns per header, filter, sort. */

const EX_PRESETS = [
  { id: 'overview', label: 'Overview', cols: ['win', 'fair_w', 'pf_pw', 'talent', 'decisions', 'luck_w', 'coaching', 'process', 'elo'] },
  { id: 'skill', label: 'Skill', cols: ['talent', 'decisions', 'pickups', 'lineup', 'unused', 'process', 'coaching', 'depth', 'react'] },
  { id: 'luck', label: 'Luck', cols: ['luck_w', 'pl_w', 'sched', 'timing', 'luck_net', 'who', 'perf', 'opp_luck', 'vs_odds'] },
  { id: 'moves', label: 'Moves & draft', cols: ['draft', 'pickup_val', 'build', 'react', 'adds_pw', 'kept', 'trades', 'cut', 'draft_share'] },
  { id: 'style', label: 'Style', cols: ['boom', 'top2', 'adds_pw', 'kept', 'trades', 'cut', 'draft_share', 'opp_str', 'cap_use'] },
  { id: 'classic', label: 'Classic ranks', cols: ['talent', 'allplay', 'sched', 'who', 'pickups', 'lineup', 'unused', 'perf', 'luck_w', 'decisions'] },
];
const EX_GROUPS = ['Results', 'Skill', 'Luck', 'Style'];

window.Explorer = {
  exData: null, exPresets: EX_PRESETS, exGroups: EX_GROUPS,
  exPreset: 'overview', exCols: EX_PRESETS[0].cols.slice(), exSort: null, exAsc: false,
  exMineFirst: true, exOpen: null, exPerWk: false,
  exWins: false, exQ: '', exSeason: 'all', exOwner: 'all', exComplete: false, exPlayoffs: false, exChamps: false, exInactive: false, exPctMode: 'all',

  async loadExplorer() {
    if (!this.exData) this.exData = await fetch('data/explorer.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  get exStatMap() { return memo('exStatMap', [this.exData], () => Object.fromEntries((this.exData?.stats || []).map((s) => [s.key, s]))); },
  exStatsIn(g) { return (this.exData?.stats || []).filter((s) => s.group === g); },
  exStat(k) { return this.exStatMap[k] || { key: k, label: k, fmt: 'n1', kind: 'style', unit: '' }; },
  exSetPreset(id) {
    const p = EX_PRESETS.find((x) => x.id === id);
    if (!p) return;
    this.exPreset = id; this.exCols = p.cols.slice(); this.exSort = null; this.exAsc = false;
  },
  exSwap(i, key) { if (!key) return; const c = this.exCols.slice(); c[i] = key; this.exCols = c; this.exPreset = null; },
  exRemove(i) { const c = this.exCols.slice(); c.splice(i, 1); this.exCols = c; this.exPreset = null; if (!c.includes(this.exSort)) this.exSort = null; },
  exAdd(key) { if (key && !this.exCols.includes(key)) { this.exCols = [...this.exCols, key]; this.exPreset = null; } },
  exSortBy(k) { if (this.exSort === k) this.exAsc = !this.exAsc; else { this.exSort = k; this.exAsc = false; } },
  get exSortKey() { return this.exSort && this.exCols.includes(this.exSort) ? this.exSort : this.exCols[0]; },
  // season totals that only compare fairly per week (mid-season rows have fewer weeks)
  exTotKeys: ['exp_w', 'fair_w', 'luck_w', 'pl_w', 'sched', 'timing', 'luck_net', 'vs_odds', 'bad_beats', 'lucky_wins', 'trades'],
  exIsTot(k) { return this.exTotKeys.includes(k); },
  exWk(r) { return r.weeks || (r.w + r.l + r.t) || 1; },
  exVal(r, k) { const v = r.v[k]; return v == null || !(this.exPerWk && this.exIsTot(k)) ? v : v / this.exWk(r); },
  // per-week percentiles: same pools as the pipeline (finished, still-managed seasons; or that season)
  get exPwPools() {
    return memo('exPwPools', [this.exData], () => {
      const R = (this.exData?.rows || []).filter((r) => !r.inactive), out = { all: {}, season: {} };
      this.exTotKeys.forEach((k) => {
        out.all[k] = R.filter((r) => r.complete && r.v[k] != null).map((r) => r.v[k] / this.exWk(r)).sort((a, b) => a - b);
        out.season[k] = {};
        R.filter((r) => r.v[k] != null).forEach((r) => { (out.season[k][r.season] = out.season[k][r.season] || []).push(r.v[k] / this.exWk(r)); });
        Object.values(out.season[k]).forEach((a) => a.sort((x, y) => x - y));
      });
      return out;
    });
  },
  exP(r, k) {
    if (this.exPerWk && this.exIsTot(k) && r.v[k] != null) {
      const P = this.exPwPools, pool = this.exPctMode === 'season' ? P.season[k]?.[r.season] : P.all[k];
      if (!pool?.length) return null;
      const v = r.v[k] / this.exWk(r), lo = exBound(pool, v, false), eq = exBound(pool, v, true) - lo;
      const p = (lo + 0.5 * eq) / pool.length;
      return +(this.exStat(k).dir < 0 ? 1 - p : p).toFixed(3);
    }
    return (this.exPctMode === 'season' ? r.ps : r.p)?.[k];
  },
  exIsMine(r) { return !!this.myOwner && r.owner_id === this.myOwner; },
  exSoFar(r) { return r.complete ? '' : `so far · ${this.exWk(r)} wk${this.exWk(r) === 1 ? '' : 's'}`; },
  // small line under a value: per-week rate for in-progress seasons (totals mode), or the total (per-week mode)
  exSub(r, k) {
    const v = r.v[k];
    if (v == null || !this.exIsTot(k)) return '';
    if (k === 'luck_net' && r.won_luck != null) return `${r.won_luck} won · ${r.lost_luck} lost`;
    if (this.exPerWk) return `${this.exFmt(k, v)} total`;
    return r.complete ? '' : `${fmt.signed(v / this.exWk(r), 2)}/wk`;
  },
  exToggleOpen(r) { const id = this.exId(r); this.exOpen = this.exOpen === id ? null : id; },
  // row breakdown: how the season was built, and the luck family
  exBreak(r) {
    const sp = r.split, v = r.v;
    const parts = sp ? [
      { label: 'Talent', val: sp.talent, info: 'Proven roster strength vs the league average' },
      { label: 'Decisions', val: sp.decisions, info: 'Pickups, lineup & cap, unused games' },
      { label: 'Player luck', val: sp.luck, info: 'Injuries/rest + players vs projections, in points' },
      { label: 'Projection gap', val: sp.gap, info: 'What projections missed that isn’t luck or decisions' },
    ] : [];
    const max = Math.max(1, ...parts.map((x) => Math.abs(x.val || 0)));
    const wins = r.w + 0.5 * r.t;
    return {
      parts: parts.map((x) => ({ ...x, w: Math.round(Math.abs(x.val || 0) / max * 50), up: (x.val || 0) >= 0 })),
      wins, fair: v.fair_w, luck: v.luck_w,
      fam: [['Player luck', v.pl_w, 'pl_w'], ['Matchup luck', v.sched, 'sched'], ['Luck timing', v.timing, 'timing']].filter((x) => x[1] != null),
      won: r.won_luck, lost: r.lost_luck,
    };
  },

  get exSeasons() { return [...new Set((this.exData?.rows || []).map((r) => r.season))].sort((a, b) => b - a); },
  get exOwners() {
    const by = {};
    (this.exData?.rows || []).slice().sort((a, b) => a.season - b.season).forEach((r) => { by[r.owner_id] = this.profile(r.owner_id).name || r.name; });
    return Object.entries(by).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  },
  get exRows() {
    return memo('exRows', [this.exData, this.exQ, this.exSortKey, this.exAsc, this.exInactive, this.exSeason, this.exOwner, this.exComplete,
      this.exPlayoffs, this.exChamps, this.exPerWk, this.exPctMode, this.exMineFirst, this.myOwner, this.history], () => this._exRows());
  },
  _exRows() {
    const q = this.exQ.trim().toLowerCase(), k = this.exSortKey;
    const R = (this.exData?.rows || []).filter((r) => (this.exInactive || !r.inactive)
      && (this.exSeason === 'all' || r.season === +this.exSeason) && (this.exOwner === 'all' || r.owner_id === this.exOwner)
      && (!this.exComplete || r.complete) && (!this.exPlayoffs || r.playoffs) && (!this.exChamps || r.champion)
      && (!q || r.name.toLowerCase().includes(q) || (this.profile(r.owner_id).name || '').toLowerCase().includes(q) || String(r.season).includes(q)
        || fmt.seasonLabel(r.season).includes(q)));
    // percentiles are direction-adjusted, so sorting on them puts the best (or "most", for style) first
    void this.exPerWk;
    R.sort((a, b) => { const x = this.exP(a, k), y = this.exP(b, k);
      if (x == null) return 1; if (y == null) return -1; return this.exAsc ? x - y : y - x; });
    // my team's seasons float to the top (keeping their sorted order) when pinned
    if (this.exMineFirst && this.myOwner) return [...R.filter((r) => r.owner_id === this.myOwner), ...R.filter((r) => r.owner_id !== this.myOwner)];
    return R;
  },
  // "In wins": pts-a-week edges vs the league (signed /wk columns) read as wins a season (scale.js, all-time scale)
  exIsWkEdge(k) { const s = this.exStat(k); return s.unit === '/wk' && s.fmt === 's0'; },
  exFmt(k, v) {
    if (v == null) return '–';
    const s = this.exStat(k), u = s.unit || '';
    if (this.exWins && this.exIsWkEdge(k)) { const x = this.wkWinsN(v, 'all'); if (x != null) return `${fmt.signed(x, 1)} W`; }
    switch (s.fmt) {
      case 'pct': return fmt.pct(v, 1);
      case 'spct': return fmt.signed(Math.round(v * 100) || 0, 0) + '%';
      case 'n0': return fmt.n(v) + u;
      case 'n1': return fmt.n(v, 1) + u;
      case 's0': return fmt.signed(Math.round(v) || 0, 0) + u;
      case 's1': return fmt.signed(v, 1);
      case 's2': return fmt.signed(v, 2);
      case 'x2': return v.toFixed(2) + '×';
      case 'ord': return fmt.ord(v);
      default: return String(v);
    }
  },
  exPctTxt(p) { return p == null ? '' : fmt.ord(Math.min(99, Math.max(1, Math.round(p * 100)))); },
  // heat: blue = good (or lucky), red = bad; style stats get a neutral violet scale (more isn't better)
  exCell(r, k) {
    void this.themeTick;
    const p = this.exP(r, k);
    if (p == null) return '';
    if (this.exStat(k).kind === 'style') return `background: color-mix(in srgb, var(--data-2) ${Math.round(p * 26)}%, transparent)`;
    return this.rkCell(p);
  },
  exRecord(r) { return `${r.w}-${r.l}${r.t ? '-' + r.t : ''}`; },

  // ---- share + remember: the whole view lives in the hash (#/stats?c=..&s=-process&f=2026&cmp=..) ----
  exCopied: false,
  exQuery() {
    const P = new URLSearchParams(), pre = EX_PRESETS.find((x) => x.id === this.exPreset);
    if (pre && pre.cols.join() === this.exCols.join()) { if (pre.id !== 'overview') P.set('p', pre.id); }
    else P.set('c', this.exCols.join(','));
    if (this.exSort && this.exCols.includes(this.exSort)) P.set('s', (this.exAsc ? '+' : '-') + this.exSort);
    else if (this.exAsc) P.set('s', '+');
    if (this.exQ.trim()) P.set('q', this.exQ.trim());
    if (this.exSeason !== 'all') P.set('f', this.exSeason);
    if (this.exOwner !== 'all') P.set('o', this.exOwner);
    const fl = [['done', this.exComplete], ['po', this.exPlayoffs], ['champ', this.exChamps], ['inact', this.exInactive]].filter((x) => x[1]).map((x) => x[0]);
    if (fl.length) P.set('fl', fl.join(','));
    if (this.exPctMode === 'season') P.set('pct', 'season');
    if (this.exPerWk) P.set('pw', '1');
    if (this.exCmp.length) P.set('cmp', this.exCmp.join(','));
    if (this.exSimMode !== 'style') P.set('sim', this.exSimMode);
    return P.toString().replace(/%2C/g, ',');
  },
  exApplyQuery(qs) {
    const P = new URLSearchParams(qs || ''), valid = (k) => !this.exData || this.exStatMap[k];
    const pre = EX_PRESETS.find((x) => x.id === (P.get('p') || 'overview'));
    const cols = P.get('c') ? P.get('c').split(',').filter((k) => k && valid(k)) : null;
    if (cols?.length) { this.exCols = [...new Set(cols)]; this.exPreset = EX_PRESETS.find((x) => x.cols.join() === this.exCols.join())?.id || null; }
    else { this.exPreset = pre.id; this.exCols = pre.cols.slice(); }
    const s = P.get('s') || '';
    this.exAsc = s.startsWith('+'); this.exSort = s.replace(/^[+-]/, '') || null;
    this.exQ = P.get('q') || '';
    this.exSeason = P.get('f') || 'all';
    this.exOwner = P.get('o') || 'all';
    const fl = (P.get('fl') || '').split(',');
    this.exComplete = fl.includes('done'); this.exPlayoffs = fl.includes('po'); this.exChamps = fl.includes('champ'); this.exInactive = fl.includes('inact');
    this.exPctMode = P.get('pct') === 'season' ? 'season' : 'all';
    this.exPerWk = P.get('pw') === '1';
    this.exCmp = (P.get('cmp') || '').split(',').filter((x) => /^\d{4}-\d+$/.test(x)).slice(0, 3);
    this.exSimMode = ['both', 'skill'].includes(P.get('sim')) ? P.get('sim') : 'style';
  },
  // route(): a link with a view wins; a bare #/stats brings back your last view on this device
  exRoute() {
    let qs = location.hash.split('?')[1];
    if (qs == null) { try { qs = localStorage.getItem('statsView') || ''; } catch (e) { qs = ''; } }
    this.exApplyQuery(qs);
    this._exReady = true;
  },
  // x-effect on the Stats section: keep the address bar and the remembered view in step with the table
  exSync() {
    const qs = this.exQuery();
    if (!this._exReady || this.page !== 'stats') return;
    const url = '#/stats' + (qs ? '?' + qs : '');
    if (location.hash !== url) history.replaceState(null, '', url);
    try { localStorage.setItem('statsView', qs); } catch (e) { /* storage blocked */ }
  },
  async exCopyLink() {
    const url = location.href;
    try { await navigator.clipboard.writeText(url); }
    catch (e) { const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch (_) { /* give up */ } t.remove(); }
    this.exCopied = true; setTimeout(() => { this.exCopied = false; }, 1800);
  },
  exReset() { this.exApplyQuery(''); },
  exFiltOpen: false, exColsOpen: false,
  // applied filters as removable chips (the Filters popover holds the controls)
  get exActiveFilters() {
    const F = [];
    if (this.exSeason !== 'all') F.push({ k: 'season', label: fmt.seasonLabel(+this.exSeason), off: () => { this.exSeason = 'all'; } });
    if (this.exOwner !== 'all') F.push({ k: 'owner', label: this.exOwners.find((o) => o.id === this.exOwner)?.name || 'Owner', off: () => { this.exOwner = 'all'; } });
    if (this.exComplete) F.push({ k: 'done', label: 'Finished seasons', off: () => { this.exComplete = false; } });
    if (this.exPlayoffs) F.push({ k: 'po', label: 'Playoff teams', off: () => { this.exPlayoffs = false; } });
    if (this.exChamps) F.push({ k: 'ch', label: 'Champions', off: () => { this.exChamps = false; } });
    if (this.exInactive) F.push({ k: 'in', label: 'Inactive shown', off: () => { this.exInactive = false; } });
    if (this.exPerWk) F.push({ k: 'pw', label: 'Per week', off: () => { this.exPerWk = false; } });
    if (this.exMineFirst && this.myOwner) F.push({ k: 'me', label: 'My team first', off: () => { this.exMineFirst = false; } });
    if (this.exPctMode === 'season') F.push({ k: 'pct', label: 'Percentiles within season', off: () => { this.exPctMode = 'all'; } });
    return F;
  },
  exToggleCol(key) { const i = this.exCols.indexOf(key); if (i >= 0) { if (this.exCols.length > 1) this.exRemove(i); } else this.exAdd(key); },
  get exFiltered() { return this.exQ.trim() || this.exSeason !== 'all' || this.exOwner !== 'all' || this.exComplete || this.exPlayoffs || this.exChamps; },
  exClearFilters() { Object.assign(this, { exQ: '', exSeason: 'all', exOwner: 'all', exComplete: false, exPlayoffs: false, exChamps: false }); },

  // ---- compare: tick up to 3 team-seasons, see every stat side by side ----
  exCmp: [],
  exId(r) { return r.season + '-' + r.team_id; },
  exIsCmp(r) { return this.exCmp.includes(this.exId(r)); },
  exToggleCmp(r) {
    const id = this.exId(r);
    if (this.exCmp.includes(id)) this.exCmp = this.exCmp.filter((x) => x !== id);
    else if (this.exCmp.length < 3) this.exCmp = [...this.exCmp, id];
  },
  get exCmpRows() {
    const by = Object.fromEntries((this.exData?.rows || []).map((r) => [this.exId(r), r]));
    return this.exCmp.map((id) => by[id]).filter(Boolean);
  },
  exCmpColor(i) { return ['var(--s1)', 'var(--s2)', 'var(--s3)'][i] || 'var(--muted)'; },
  // indexes of the best team(s) on a stat; style stats have no "best"
  exCmpBest(k) {
    if (this.exStat(k).kind === 'style') return [];
    const ps = this.exCmpRows.map((r) => this.exP(r, k));
    const ok = ps.filter((p) => p != null);
    if (ok.length < 2) return [];
    const top = Math.max(...ok);
    if (ok.every((p) => p === top)) return [];
    return ps.map((p, i) => (p === top ? i : -1)).filter((i) => i >= 0);
  },
  // per group: every stat with at least one value, plus who leads how many
  get exCmpGroups() {
    const R = this.exCmpRows;
    return EX_GROUPS.map((g) => {
      const stats = this.exStatsIn(g).filter((s) => R.some((r) => r.v[s.key] != null));
      const wins = R.map(() => 0);
      stats.forEach((s) => { const b = this.exCmpBest(s.key); if (b.length === 1) wins[b[0]]++; });
      let edge;
      if (g === 'Style') edge = 'How they play, not better or worse';
      else {
        const n = stats.filter((s) => this.exCmpBest(s.key).length === 1).length;
        const max = Math.max(...wins), lead = wins.indexOf(max);
        edge = !n ? 'Even' : wins.filter((w) => w === max).length > 1 ? `Split · ${wins.join('–')} of ${n}`
          : `${R[lead].name} ${fmt.seasonLabel(R[lead].season)} ${g === 'Luck' ? 'luckier' : 'ahead'} on ${max} of ${n}`;
      }
      return { g, stats, wins, edge };
    });
  },
  // ---- comps: the most similar finished team-seasons (vectors from explorer.py, see sim block) ----
  exSimMode: 'style',
  _exRms(a, b) {
    let s = 0, n = 0;
    for (let i = 0; i < a.length; i++) if (a[i] != null && b[i] != null) { s += (a[i] - b[i]) ** 2; n++; }
    return n ? Math.sqrt(s / n) : null;
  },
  exDist(x, y, mode) {
    const s = this._exRms(x.sv || [], y.sv || []), k = this._exRms(x.kv || [], y.kv || []);
    if (mode === 'style') return s;
    if (mode === 'skill') return k;
    if (s == null || k == null) return s ?? k;
    return Math.sqrt((s * s + k * k) / 2);
  },
  // 1 - d / (2 x median pairwise distance): a typical pair of team-seasons ~50%, the same approach ~100%
  exComps(row, mode = this.exSimMode, n = 5) {
    const S = this.exData?.sim, med = S?.median?.[mode];
    if (!row || !med || !row.sv) return [];
    const id = this.exId(row);
    return (this.exData.rows || []).filter((r) => r.complete && this.exId(r) !== id)
      .map((r) => { const d = this.exDist(row, r, mode); return d == null ? null : { row: r, sim: Math.max(0, 1 - d / (2 * med)) }; })
      .filter(Boolean).sort((a, b) => b.sim - a.sim).slice(0, n)
      .map((c) => ({ ...c, ...this.exWhy(row, c.row, mode) }));
  },
  exSimWord(s) { return s >= 0.75 ? 'Very similar' : s >= 0.65 ? 'Similar' : s >= 0.55 ? 'Somewhat similar' : 'Loosely similar'; },
  // why they match: the shared extreme traits, and the biggest difference
  exWhy(a, b, mode) {
    const S = this.exData.sim, dims = [...(mode !== 'skill' ? S.style.map((k, i) => [k, a.sv[i], b.sv[i]]) : []),
      ...(mode !== 'style' ? S.skill.map((k, i) => [k, a.kv?.[i], b.kv?.[i]]) : [])].filter((x) => x[1] != null && x[2] != null);
    const alike = dims.filter(([, x, y]) => Math.abs(x - y) <= 0.2 && Math.abs((x + y) / 2 - 0.5) >= 0.22)
      .sort((p, q) => Math.abs((q[1] + q[2]) / 2 - 0.5) - Math.abs((p[1] + p[2]) / 2 - 0.5)).slice(0, 2)
      .map(([k, x, y]) => this.exTrait(k, (x + y) / 2));
    const g = dims.sort((p, q) => Math.abs(q[1] - q[2]) - Math.abs(p[1] - p[2]))[0];
    const gap = g && Math.abs(g[1] - g[2]) >= 0.35 ? `${this.exStat(g[0]).label}: ${this.exPctTxt(g[1])} vs ${this.exPctTxt(g[2])} pct` : '';
    return { alike, gap };
  },
  exTrait(k, p) {
    const W = { boom: ['Boom-or-bust', 'Steady'], top2: ['Star-heavy', 'Balanced'], adds_pw: ['Heavy streamer', 'Sets and forgets'],
      kept: ['Patient with adds', 'Quick hook'], trades: ['Deal-maker', 'Rarely trades'], cut: ['Cuts picks early', 'Sticks with picks'],
      draft_share: ['Rides the draft', 'Rebuilds in-season'], cap_use: ['Maxes the cap', 'Leaves games unused'],
      talent: ['Loaded roster', 'Thin roster'], decisions: ['Sharp decisions', 'Costly decisions'], pickups: ['Good pickups', 'Weak pickups'],
      lineup: ['Good lineup calls', 'Poor lineup calls'], unused: ['Uses every game', 'Wastes games'], process: ['Sound process', 'Shaky process'] };
    if (W[k]) return W[k][p >= 0.5 ? 0 : 1];
    return `${p >= 0.5 ? 'Strong' : 'Weak'} ${this.exStat(k).label.toLowerCase()}`;
  },
  // how teams that played like this turned out
  exCompSummary(list) {
    const R = list.map((c) => c.row), f = R.map((r) => r.v.finish).filter((x) => x != null);
    if (!R.length) return '';
    const fin = R.filter((r) => r.v.finish != null && r.v.finish <= 2).length, ch = R.filter((r) => r.champion).length;
    const po = R.filter((r) => r.playoffs).length;
    return [`These ${R.length} averaged a ${f.length ? (f.reduce((a, b) => a + b, 0) / f.length).toFixed(1) : '–'} finish`,
      `${po} made the playoffs`, `${fin} reached the final`, ch ? `${ch} won it all` : 'none won it all'].join(' · ');
  },
  // team page: the selected team's row this season
  get exTeamRow() { return (this.exData?.rows || []).find((r) => r.season === this.season && r.owner_id === this.teamOwner) || null; },
  // History > Comps: every team in the sidebar season with its top 3 comps, strongest match first
  get exCompsSeason() {
    const R = this.exData?.rows || [];
    if (R.some((r) => r.season === this.season)) return this.season;
    return Math.max(...R.map((r) => r.season).filter((s) => s < this.season), 0) || null;
  },
  get exSeasonComps() {
    const s = this.exCompsSeason;
    return memo('exSeasonComps', [this.exData, this.exSimMode, s], () => (this.exData?.rows || []).filter((r) => r.season === s && !r.inactive)
      .map((r) => ({ row: r, comps: this.exComps(r, this.exSimMode, 3) })).filter((x) => x.comps.length)
      .sort((a, b) => b.comps[0].sim - a.comps[0].sim));
  },
  get exCompsHeadline() {
    const L = this.exSeasonComps;
    if (!L.length) return '';
    const top = L[0], odd = L[L.length - 1], c = top.comps[0];
    return `Closest match: ${top.row.name} plays ${Math.round(c.sim * 100)}% like ${c.row.name} ${fmt.seasonLabel(c.row.season)}. `
      + `Most one-of-a-kind: ${odd.row.name}, whose best match is only ${Math.round(odd.comps[0].sim * 100)}%.`;
  },

  // Stats tab: with one team ticked, its closest comps (any of them one tap from compare)
  get exPickComps() { void this.exSimMode; return this.exCmpRows.length === 1 ? this.exComps(this.exCmpRows[0], this.exSimMode, 5) : []; },
  exAddCmp(r) { const id = this.exId(r); if (!this.exCmp.includes(id) && this.exCmp.length < 3) this.exCmp = [...this.exCmp, id]; },
  get exTeamComps() { void this.exSimMode; return this.exComps(this.exTeamRow); },

  // desktop: Results + Skill | Luck + Style; empty groups dropped
  get exCmpHalves() {
    const G = this.exCmpGroups.filter((x) => x.stats.length);
    return [G.filter((x) => ['Results', 'Skill'].includes(x.g)), G.filter((x) => ['Luck', 'Style'].includes(x.g))].filter((h) => h.length);
  },
};
