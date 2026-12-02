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
    if (this.exCmp.length) P.set('cmp', this.exCmp.join(','));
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
    this.exCmp = (P.get('cmp') || '').split(',').filter((x) => /^\d{4}-\d+$/.test(x)).slice(0, 3);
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
  // desktop: Results + Skill | Luck + Style; empty groups dropped
  get exCmpHalves() {
    const G = this.exCmpGroups.filter((x) => x.stats.length);
    return [G.filter((x) => ['Results', 'Skill'].includes(x.g)), G.filter((x) => ['Luck', 'Style'].includes(x.g))].filter((h) => h.length);
  },
};
