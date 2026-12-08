/* League › Health: what injuries cost each team and how much of it was luck (health.json, built by
   pipeline/health.py). Separate from "Who played": counts long injuries all the way through, even after a drop. */
window.Health = {
  health: null,
  async loadHealth() {
    if (!this.health) this.health = await fetch('data/health.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  get hSeason() { return this.health?.current; },
  get hData() { return this.health?.seasons?.[this.hSeason] || null; },
  get hOk() { return !!this.hData?.teams?.length; },
  get hWeeksTxt() {
    const d = this.hData;
    if (!d) return '';
    return `${fmt.seasonLabel(this.hSeason)} · ${d.complete ? 'full season' : `through week ${d.through_mp}`} · ${d.weeks} week${d.weeks === 1 ? '' : 's'} played`;
  },
  // tiles, luckiest first; bar widths share one scale (the biggest healthy-minus-actual cost)
  get hTeams() {
    return memo('hTeams', [this.health], () => {
      const T = this.hData?.teams || [];
      const max = Math.max(1, ...T.map((r) => Math.max(r.cost_w, r.normal_w)));
      return [...T].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0) || b.luck_w_pts - a.luck_w_pts).map((r, i) => ({
        ...r, rank: i + 1,
        longPct: (100 * Math.max(r.long_w - r.ghost_w, 0)) / max, ghostPct: (100 * r.ghost_w) / max,
        shortPct: (100 * r.short_w) / max, normalPct: (100 * r.normal_w) / max,
      }));
    });
  },
  hName(tid) { return this.tname(tid, this.hSeason); },
  hLogo(tid) { return this.logoOf(tid, this.hSeason); },
  hColor(tid) { return this.teamColor(tid, this.hSeason); },
  // headline: percentile chip vs every finished team-season since 2022-23 over the same number of weeks
  healthChip(r) {
    const lv = this.luckVerdict(r.pct);
    if (!lv) return null;
    const word = lv.word.replace(' luck', '');
    return { txt: `Health luck · ${word} ${lv.n}`, style: `background: ${lv.bg}; color: ${lv.color}; white-space: nowrap`,
      title: `${lv.word}: healthier relative to this roster's normal than ${lv.n}% of team-seasons since 2022-23 (same number of weeks). `
        + `Lost ${fmt.n(r.cost_w, 0)} pts a week to missed games; a roster like this normally loses ${fmt.n(r.normal_w, 0)}.` };
  },
  // wins go in a tag: the chance injury luck (yours minus your opponent's, each vs normal) flipped results
  hWinsTag(r) {
    if (r.luck_w == null || Math.abs(r.luck_w) < 0.25) return null;
    const v = r.luck_w;
    return { txt: `${fmt.signed(v, 1)} W`, style: `border: 1px solid var(--grid); color: var(${v > 0 ? '--good' : '--bad'}); white-space: nowrap`,
      title: `Injury luck in head-to-head results: ${v > 0 ? 'about ' + fmt.n(v, 1) + ' more wins' : 'about ' + fmt.n(-v, 1) + ' fewer wins'} than with normal injuries on both sides `
        + `(your injuries vs your roster's normal, minus your opponent's that week, and the chance that flipped the result).` };
  },
  hTopTxt(r) {
    const t = r.top?.[0];
    return t ? `Biggest: ${t.name} · ${t.games} g · ${fmt.n(t.pts, 0)} pts` : 'No costly absences';
  },
  get hInjuries() { return this.hData?.injuries || []; },
  hInjMax() { return Math.max(1, ...this.hInjuries.map((x) => x.pts)); },
};
