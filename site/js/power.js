/* League > Power: who wins from here (pts/wk over the next 4 weeks, built from 6 ingredients; pipeline/power.py),
   the playoff-weeks view, and management grades. */

// ingredient -> [label, colour, how the raw value reads]
const PW_PARTS = [
  ['talent', 'Talent', 'var(--s1)'], ['health', 'Health', 'var(--s7)'], ['scoring', 'Scoring', 'var(--s4)'],
  ['form', 'Form', 'var(--s3)'], ['manager', 'Manager', 'var(--s2)'], ['schedule', 'Schedule', 'var(--s6)'],
];
const PW_HELP = {
  talent: 'Current roster at full strength: rest-of-season points per game × games, best games filling the cap',
  health: 'What current injuries take off the full-strength roster each week',
  scoring: 'Points per game actually counted this season × the cap',
  form: 'The same over the last 3 finished weeks',
  manager: 'Decisions vs a typical manager in the same spots (Coaching page)',
  schedule: 'Next 4 weeks vs the team’s average week left: games, caps and injured players returning',
};

window.Power = {
  powerData: null, pwView: 'now', pwOpen: null, pwParts: PW_PARTS,

  async loadPower() {
    if (!this.powerData) {
      this.powerData = await fetch('data/power.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
    }
  },
  get pwKey() { return this.pwView === 'playoff' ? 'playoff' : 'power'; },
  pwTierOf(t) { return this.pwView === 'playoff' ? t.tier_playoff : t.tier; },
  get pwTeams() {
    const k = this.pwKey;
    return (this.powerData?.teams || []).slice().sort((a, b) => a.ranks[k] - b.ranks[k]);
  },
  get pwTiers() {
    const T = this.pwTeams;
    return (this.powerData?.tiers || []).map((name) => ({ name, teams: T.filter((t) => this.pwTierOf(t) === name) })).filter((g) => g.teams.length);
  },
  pwLogo(t) { return this.logoOf(t.team_id, this.powerData?.season); },
  pwRec(t) { return `${t.w ?? 0}-${t.l ?? 0}${t.t ? '-' + t.t : ''}`; },
  // movement: vs a week ago (Now), or vs the Now ranking (Playoff weeks)
  pwMove(t) {
    if (this.pwView === 'playoff') return t.ranks.power - t.ranks.playoff;
    const was = t.rank_7d ?? t.moved?.rank;
    return was ? was - t.ranks.power : 0;
  },
  pwMoveLabel() { return this.pwView === 'playoff' ? 'vs the Now ranking' : 'vs a week ago'; },
  // why: the two ingredients that changed most since the comparison snapshot
  pwWhy(t) {
    const m = t.moved; if (!m?.by?.length) return '';
    const lab = Object.fromEntries(PW_PARTS.map((p) => [p[0], p[1].toLowerCase()]));
    return m.by.map(([k, x]) => `${lab[k]} ${fmt.signed(x, 0)}`).join(', ') + ` since ${fmt.date(m.since)}`;
  },
  // the main rows: Now = diverging stacked bar of ingredient contributions; Playoff weeks = expected .. upside
  get pwRows() {
    const T = this.pwTeams; if (!T.length) return [];
    if (this.pwView === 'playoff') {
      const V = T.flatMap((t) => [t.playoff, t.playoff_upside || t.playoff]), lo = Math.min(...V) - 10, hi = Math.max(...V) + 10;
      const x = (v) => ((100 * (v - lo)) / Math.max(1, hi - lo)).toFixed(2);
      const avg = T.reduce((s, t) => s + t.playoff, 0) / T.length;
      return T.map((t) => ({ t, rank: t.ranks.playoff, txt: fmt.n(t.playoff), tone: this.signTone(t.playoff - avg, 10), edge: t.playoff - avg, kind: 'one',
        sub: `${fmt.signed(t.playoff - avg, 0)} vs avg · upside ${fmt.n(t.playoff_upside)} · title ${this.pwPct(t.title)}`,
        segs: [{ key: 'b', style: `left: ${x(t.playoff)}%; width: ${Math.max(1, x(t.playoff_upside || t.playoff) - x(t.playoff)).toFixed(2)}%; background: color-mix(in srgb, var(--s1) 35%, transparent)` }],
        marks: [{ key: 'e', style: `left: ${x(t.playoff)}%` }] }));
    }
    const P = (t) => PW_PARTS.map(([k, label, color]) => ({ key: k, label, color, v: t.parts?.[k] || 0 }));
    const m = Math.max(...T.flatMap((t) => { const X = P(t); return [X.reduce((s, x) => s + Math.max(0, x.v), 0), X.reduce((s, x) => s - Math.min(0, x.v), 0)]; })) || 1;
    return T.map((t) => {
      const why = this.pwWhy(t), wp = t.ap?.power;
      return { t, rank: t.ranks.power, txt: fmt.signed(t.vs_avg, 0), tone: this.signTone(t.vs_avg, 5), edge: t.vs_avg, kind: 'wk',
        sub: why ? `${this.pwMove(t) ? '' : 'held · '}${why}` : `wins ${wp != null ? fmt.pct(wp, 0) : '–'} of matchups · title ${this.pwPct(t.title)}`,
        segs: this.stackSegs(P(t), m), marks: [],
        title: P(t).map((x) => `${x.label} ${fmt.signed(x.v, 1)}`).join(' · ') + ` = ${fmt.signed(t.vs_avg, 1)} pts/wk vs the league average` };
    });
  },
  // expand panel: each ingredient's own number, its league rank, what it adds to the score and how much it counts
  pwIngredients(t) {
    const T = this.powerData?.teams || [], now = this.powerData?.model?.now || {};
    return PW_PARTS.map(([k, label, color]) => {
      const raw = t.raw?.[k], vals = T.map((x) => x.raw?.[k]).filter((v) => v != null);
      const rank = raw == null ? null : 1 + vals.filter((v) => v > raw).length;
      const val = raw == null ? '–' : k === 'manager' ? `${fmt.signed(raw, 0)}/wk vs typical` : k === 'health' ? `${fmt.n(raw, 0)}/wk`
        : k === 'schedule' ? `${fmt.signed(raw, 0)}/wk vs avg week` : `${fmt.n(raw, 0)}/wk`;
      return { k, label, color, val, rank: rank ? `#${rank}` : '', add: fmt.signed(t.parts?.[k] || 0, 0), help: PW_HELP[k],
        counts: now[k] == null ? '' : k === 'schedule' ? 'counts in full' : `counts ${Math.round(now[k] * 100)}%` };
    });
  },
  get pwHow() {
    const w = this.powerData?.model; if (!w?.now) return '';
    const n = w.now, pc = (x) => `${Math.round((x || 0) * 100)}%`;
    return `Each ingredient is a gap to the league average in points a week; the score adds them up. Weights from ${w.n || 'past'} team-weeks of league history: `
      + `scoring ${pc(n.scoring)}, manager ${pc(n.manager)}, talent & health ${pc(n.talent)}, form ${pc(n.form)}, schedule in full.`
      + (w.r2 ? ` Tested on seasons it wasn't fitted on, it explains ${pc(w.r2)} of how teams scored over the next 4 weeks${w.r2 - w.r2_old < 0.02 ? `, about the same as a simple roster + scoring blend (${pc(w.r2_old)}); the extra ingredients mostly show why a team ranks where it does` : ` (a simple roster + scoring blend: ${pc(w.r2_old)})`}.` : '');
  },
  pwSpark(t) {
    const pts = (t.trend || []).map((x) => x[1]);
    if (pts.length < 2) return '';
    const n = (this.powerData?.teams || []).length || 8, W = 56, H = 20;
    const xy = pts.map((r, i) => `${(i / (pts.length - 1) * W).toFixed(1)},${((r - 1) / Math.max(n - 1, 1) * (H - 4) + 2).toFixed(1)}`).join(' ');
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline points="${xy}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
  },
  pwScoreLabel() { return this.pwView === 'playoff' ? 'pts / playoff week' : 'pts / week'; },
  pwPct(x) { return x == null ? '–' : fmt.pct(x, 0); },

  // talent (roster with perfect lineups) vs what they've actually scored: above the line = getting more than the roster's worth
  pwScatter() {
    void this.themeTick;
    const T = (this.powerData?.teams || []).filter((t) => t.results != null);
    if (!T.length) return null;
    const xs = T.map((t) => t.talent), ys = T.map((t) => t.results);
    const lo = Math.floor((Math.min(...xs, ...ys) - 15) / 10) * 10, hi = Math.ceil((Math.max(...xs, ...ys) + 15) / 10) * 10;
    return { option: {
      ...base(), grid: { ...base().grid, top: 16, right: 20, bottom: 26, left: 8 },
      tooltip: { ...base().tooltip, trigger: 'item', formatter: (p) => { const t = T[p.dataIndex];
        return `<b>${esc(t.name)}</b>` + tipRow('Roster talent', fmt.n(t.talent) + '/wk') + tipRow('Actually scored', fmt.n(t.results) + '/wk')
          + tipRow('Best possible lineups', fmt.n(t.optimal) + '/wk'); } },
      xAxis: axis({ type: 'value', min: lo, max: hi, name: 'Roster talent (pts/wk)', nameLocation: 'middle', nameGap: 22, nameTextStyle: { color: TOK('--muted'), fontSize: 11 } }),
      yAxis: axis({ type: 'value', min: lo, max: hi, name: 'Scored', nameTextStyle: { color: TOK('--muted'), fontSize: 11 } }),
      series: [{ type: 'scatter', symbolSize: 30, data: T.map((t) => ({ value: [t.talent, t.results], symbol: `image://${this.pwLogo(t)}` })),
        markLine: { silent: true, symbol: 'none', label: { show: false }, lineStyle: { color: TOK('--axis'), type: 'dashed' }, data: [[{ coord: [lo, lo] }, { coord: [hi, hi] }]] } }],
    } };
  },
  pwMgmtChips(t) {
    const m = t.mgmt, p = m.pct || {};
    return [
      ['Lineups', m.efficiency == null ? '–' : fmt.pct(m.efficiency, 0) + ' of best', p.efficiency],
      ['Bad starts', m.bad_starts.n ? `${m.bad_starts.n} (${fmt.n(m.bad_starts.cost)} pts)` : 'None', p.bad_starts],
      ['Waivers', m.waiver_par == null ? '–' : `${fmt.signed(m.waiver_par, 0)}/wk`, p.waivers],
      ['Dead spots', m.dead_spots.length ? `${m.dead_spots.length} (${fmt.n(m.dead_spots.reduce((s, d) => s + d.gain, 0))}/wk)` : 'None', p.dead_spots],
    ];
  },
  pwChipStyle(pct) {
    if (pct == null) return 'background: var(--wash)';
    const c = pct >= 0.6 ? '--good' : pct <= 0.35 ? '--bad' : '--s1';
    return `background: color-mix(in srgb, var(${c}) ${pct >= 0.6 || pct <= 0.35 ? 18 : 8}%, var(--wash))`;
  },
};
