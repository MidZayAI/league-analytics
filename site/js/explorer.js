/* Stats tab: every team-season with every sortable stat (site/data/explorer.json), BBall Index style.
   Each stat column shows value + percentile on a heat scale; pick columns per header, filter, sort. */

const EX_PRESETS = [
  { id: 'overview', label: 'Overview', cols: ['win', 'pf_pw', 'talent', 'decisions', 'luck_w', 'coaching', 'process', 'elo'] },
  { id: 'skill', label: 'Skill', cols: ['talent', 'decisions', 'pickups', 'lineup', 'unused', 'process', 'coaching', 'depth', 'react'] },
  { id: 'luck', label: 'Luck', cols: ['luck_w', 'sched', 'who', 'perf', 'opp_luck', 'vs_odds', 'bad_beats', 'lucky_wins'] },
  { id: 'moves', label: 'Moves & draft', cols: ['draft', 'pickup_val', 'build', 'react', 'adds_pw', 'kept', 'trades', 'cut', 'draft_share'] },
  { id: 'style', label: 'Style', cols: ['boom', 'top2', 'adds_pw', 'kept', 'trades', 'cut', 'draft_share', 'opp_str', 'cap_use'] },
  { id: 'classic', label: 'Classic ranks', cols: ['talent', 'allplay', 'sched', 'who', 'pickups', 'lineup', 'unused', 'perf', 'luck_w', 'decisions'] },
];
const EX_GROUPS = ['Results', 'Skill', 'Luck', 'Style'];

window.Explorer = {
  exData: null, exPresets: EX_PRESETS, exGroups: EX_GROUPS,
  exPreset: 'overview', exCols: EX_PRESETS[0].cols.slice(), exSort: null, exAsc: false,
  exQ: '', exSeason: 'all', exOwner: 'all', exComplete: false, exPlayoffs: false, exChamps: false, exInactive: false, exPctMode: 'all',

  async loadExplorer() {
    if (!this.exData) this.exData = await fetch('data/explorer.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  },
  get exStatMap() { return Object.fromEntries((this.exData?.stats || []).map((s) => [s.key, s])); },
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
  exP(r, k) { return (this.exPctMode === 'season' ? r.ps : r.p)?.[k]; },
  get exSeasons() { return [...new Set((this.exData?.rows || []).map((r) => r.season))].sort((a, b) => b - a); },
  get exOwners() {
    const by = {};
    (this.exData?.rows || []).slice().sort((a, b) => a.season - b.season).forEach((r) => { by[r.owner_id] = this.profile(r.owner_id).name || r.name; });
    return Object.entries(by).map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  },
  get exRows() {
    const q = this.exQ.trim().toLowerCase(), k = this.exSortKey;
    const R = (this.exData?.rows || []).filter((r) => (this.exInactive || !r.inactive)
      && (this.exSeason === 'all' || r.season === +this.exSeason) && (this.exOwner === 'all' || r.owner_id === this.exOwner)
      && (!this.exComplete || r.complete) && (!this.exPlayoffs || r.playoffs) && (!this.exChamps || r.champion)
      && (!q || r.name.toLowerCase().includes(q) || (this.profile(r.owner_id).name || '').toLowerCase().includes(q) || String(r.season).includes(q)
        || fmt.seasonLabel(r.season).includes(q)));
    // percentiles are direction-adjusted, so sorting on them puts the best (or "most", for style) first
    return R.sort((a, b) => { const x = this.exP(a, k), y = this.exP(b, k);
      if (x == null) return 1; if (y == null) return -1; return this.exAsc ? x - y : y - x; });
  },
  exFmt(k, v) {
    if (v == null) return '–';
    const s = this.exStat(k), u = s.unit || '';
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
    if (this.exStat(k).kind === 'style') return `background: color-mix(in srgb, var(--s7) ${Math.round(p * 50)}%, transparent)`;
    return this.rkCell(p);
  },
  exRecord(r) { return `${r.w}-${r.l}${r.t ? '-' + r.t : ''}`; },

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
};
