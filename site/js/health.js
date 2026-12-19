/* League › Health: what injuries cost each team and how much of it was luck (health.json, built by
   pipeline/health.py). Separate from "Who played": counts long injuries all the way through, even after a drop. */
window.Health = {
  health: null, hSel: null,
  async loadHealth() {
    if (!this.health) this.health = await fetch('data/health.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
    // team names/logos live in the season files: the all-time table needs each franchise's latest season
    const need = [...new Set((this.health?.franchise || []).map((f) => f.name_season))];
    await Promise.all(need.map((s) => this.loadSeason(s).catch(() => null)));
  },
  async hPick(s) {
    await this.loadSeason(s).catch(() => null);
    this.hSel = s;
  },
  get hSeason() { return this.hSel || this.health?.current; },
  get hSeasons() { return Object.keys(this.health?.seasons || {}).map(Number).sort((a, b) => b - a); },
  get hComplete() { return !!this.hData?.complete; },
  get hData() { return this.health?.seasons?.[this.hSeason] || null; },
  get hOk() { return !!this.hData?.teams?.length; },
  get hWeeksTxt() {
    const d = this.hData;
    if (!d) return '';
    return `${fmt.seasonLabel(this.hSeason)} · ${d.complete ? 'full season' : `through week ${d.through_mp}`} · ${d.weeks} week${d.weeks === 1 ? '' : 's'} played`;
  },
  // tiles, luckiest first; bar widths share one scale (the biggest healthy-minus-actual cost)
  // rest-of-season outlook (current season only): projected injury cost per week, ranges, odds
  get hOutlook() {
    return memo('hOutlook', [this.health, this.hSeason], () => {
      const o = this.hData?.outlook;
      if (!o || this.hComplete) return null;
      const max = Math.max(1, ...o.teams.map((r) => Math.max(r.p90, r.so_far_w ?? 0)));
      const at = (v) => `${Math.min(100, (100 * v) / max)}%`;
      const teams = [...o.teams].sort((a, b) => a.ros_w - b.ros_w).map((r, i) => ({
        ...r, rank: i + 1, lo: at(r.p10), w: `${Math.max(1, (100 * (r.p90 - r.p10)) / max)}%`, mid: at(r.ros_w),
        now: r.so_far_w == null ? null : at(r.so_far_w),
        odds: { txt: `${Math.round(100 * r.p_better_median)}% healthier than median`,
                style: this.hTone(r.p_better_median - 0.5, 0.1),
                title: `Chance this roster loses fewer points to injuries than the league's median team over weeks ${o.from_mp}–${o.to_mp}. Healthiest of all: ${Math.round(100 * r.p_healthiest)}%. Worse than its own pace so far: ${r.p_worse == null ? '—' : Math.round(100 * r.p_worse) + '%'}.` },
        riskTxt: (r.risk || []).map((x) => `${x.name} out ~${x.games_out} of ${x.games}${x.out_now >= 3 ? ` (${x.out_now} straight now)` : ''}`).join(' · '),
      }));
      return { ...o, teams };
    });
  },
  get hTeams() {
    return memo('hTeams', [this.health, this.hSeason], () => {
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
  // finished seasons: what injury luck (yours and your opponents') was worth in playoff spots, byes and titles
  hSwings(r, complete = this.hComplete) {
    if (!complete) return [];
    const out = [];
    if (r.won) out.push({ txt: 'Champion', style: 'background: color-mix(in srgb, var(--s4, #c98500) 22%, var(--wash)); color: var(--ink); white-space: nowrap', title: 'Won the title this season.' });
    const add = (v, what, extra = '') => {
      if (v == null || Math.abs(v) < 0.02) return;
      const n = Math.round(v * 100);
      out.push({ txt: `${what} ${n > 0 ? '+' : '−'}${Math.abs(n)}%`,
        style: `border: 1px solid var(--grid); color: var(${v > 0 ? '--good' : '--bad'}); white-space: nowrap`,
        title: `Injury luck ${v > 0 ? 'added' : 'cost'} ${Math.abs(n)} percentage points of ${what.toLowerCase()} chances: the league replayed through the real standings and bracket with everyone's injuries at their normal level (yours and your opponents'), vs what actually happened.${extra}` });
    };
    add(r.title, 'Title', r.title_po != null && Math.abs(r.title) >= 0.02 ? ` ${Math.round(Math.abs(r.title_po) * 100)} points of it came from injuries in the playoff weeks.` : '');
    add(r.bye, 'Bye');
    add(r.playoff, 'Playoffs');
    return out;
  },
  get hBig() {
    return memo('hBig', [this.health, this.hSeason], () => (this.hData?.big_weeks || []).map((b) => {
      const would = [];
      const say = (v, yes, no) => { if (v > 0) would.push(yes); else if (v < 0) would.push(no); };
      say(b.playoff, 'a playoff spot', 'missing the playoffs');
      say(b.bye, 'a bye', 'no bye');
      say(b.title, 'the title', 'losing the title');
      return { ...b, head: `Week ${b.mp}${b.stage ? ' · ' + b.stage : ''}`,
        would: would.length ? `A win here would have meant ${would.length > 1 ? would.slice(0, -1).join(', ') + ' and ' + would.at(-1) : would[0]}` : '',
        href: b.matchup_id != null ? `#/matchup/${this.hSeason}/${b.mp}/${b.matchup_id}` : null,
        whoTxt: (list) => list.map((x) => `${x.name}${x.dropped ? ' (after drop)' : ''} ${x.games}g`).join(', ') || 'nobody notable' };
    }));
  },
  get hFranchise() { return this.health?.franchise || []; },
  hPctTxt(v) { if (v == null) return '–'; const n = Math.round(v * 100); return n === 0 ? '0' : `${n > 0 ? '+' : '−'}${Math.abs(n)}%`; },
  // ---------- this week (current season): points lost so far + expected for the rest of the week, vs normal
  get hCur() {
    const c = this.hData?.cur_week;
    return c && !this.hComplete && ((c.rows || []).length || c.rest) ? c : null;
  },
  get hThisWeek() {
    return memo('hThisWeek', [this.health, this.hSeason, this.live], () => {
      const c = this.hCur; if (!c) return null;
      const so = {}, rest = c.rest || {}, opp = {};
      (c.rows || []).forEach((r) => { so[r.team_id] = r; if (r.opp_id != null) opp[r.team_id] = r.opp_id; });
      if (this.live?.mp === c.mp) (this.live.matchups || []).forEach((m) => { opp[m.home.team_id] ??= m.away.team_id; opp[m.away.team_id] ??= m.home.team_id; });
      const ids = [...new Set([...Object.keys(so), ...Object.keys(rest)].map(Number))];
      const ex = (id) => (so[id]?.excess || 0) + (rest[id]?.excess || 0);
      const tot = (id, k) => (so[id]?.[k] || 0) + (rest[id]?.[k] || 0);
      const max = Math.max(1, ...ids.map((id) => Math.max(tot(id, 'cost'), tot(id, 'normal'))));
      const at = (v) => `${Math.min(100, (100 * Math.max(0, v)) / max)}%`;
      const rows = ids.map((id) => {
        const s = so[id], r = rest[id], e = ex(id), o = opp[id], vs = o != null && ids.includes(o) ? ex(o) - e : null;
        const now = (s?.out || []).map((x) => `${x[0]}${x[1] > 1 ? ` ${x[1]}g` : ''}`);
        const next = (r?.out || []).map((x) => `${x.name} ${x.p < 0.1 ? 'out' : Math.round(x.p * 100) + '%'}${x.games > 1 ? ` ×${x.games}` : ''}`);
        return { team_id: id, name: this.hName(id), v: -e, vs, opp: o, txt: fmt.signed(-e, 0), tone: -e >= 10 ? 'good' : -e <= -10 ? 'bad' : '',
          cost: tot(id, 'cost'), normal: tot(id, 'normal'), soCost: s?.cost || 0, restCost: r?.cost || 0,
          a: `left: 0; width: ${at(s?.cost || 0)}`, b: `left: ${at(s?.cost || 0)}; width: ${at(r?.cost || 0)}`, norm: `left: ${at(tot(id, 'normal'))}`,
          sub: [s ? `lost ${fmt.n(s.cost, 0)} so far` : 'no games yet', r ? `~${fmt.n(r.cost, 0)} more expected` : ''].filter(Boolean).join(' · ')
            + ` · normal ${fmt.n(tot(id, 'normal'), 0)}`,
          vsTxt: vs == null ? '' : `${fmt.signed(vs, 0)} vs ${this.hName(o)}`, vsTone: this.hTone(vs, 10),
          out: [now.length ? `Out so far: ${now.join(', ')}` : '', next.length ? `Next: ${next.join(', ')}` : ''].filter(Boolean).join(' · '),
          title: `${this.hName(id)}, week ${c.mp}\nSo far: lost ${fmt.n(s?.cost || 0, 0)} (normal ${fmt.n(s?.normal || 0, 0)})`
            + (r ? `\nRest of week: ~${fmt.n(r.cost, 0)} more expected (normal ${fmt.n(r.normal, 0)}) over ${r.games} games` : '')
            + (vs == null ? '' : `\nVs ${this.hName(o)}: injuries costing ${fmt.n(Math.abs(vs), 0)} ${vs >= 0 ? 'less' : 'more'} than theirs`) };
      }).sort((a, b) => b.v - a.v).map((r, i) => ({ ...r, rank: i + 1 }));
      return { mp: c.mp, thru: c.thru, rows,
        sub: (c.thru ? `Week ${c.mp} so far (${this.thruTxt(c.thru)}) plus the rest of the week` : `Week ${c.mp} hasn't started: expected losses`)
          + ' from the injury report and news. Not in the season numbers until the week ends.' };
    });
  },
  hTone(v, cut = 0.02) { return v == null || Math.abs(v) < cut ? 'color: var(--ink2)' : `color: var(${v > 0 ? '--good' : '--bad'})`; },
  // ---------- team and matchup pages (any season with health data)
  hRow(season, tid) { return this.health?.seasons?.[season]?.teams?.find((r) => r.team_id === tid) || null; },
  hWeekRow(season, mp, tid) {
    const idx = memo('hWeekIdx', [this.health], () => {
      const m = new Map();
      Object.entries(this.health?.seasons || {}).forEach(([s, d]) => (d.week_rows || []).forEach((w) => m.set(`${s}-${w.mp}-${w.team_id}`, w)));
      return m;
    });
    return idx.get(`${season}-${mp}-${tid}`) || null;
  },
  hBar(r) {
    const max = Math.max(1, r.cost_w, r.normal_w) * 1.1;
    return { long: (100 * Math.max(r.long_w - r.ghost_w, 0)) / max, ghost: (100 * r.ghost_w) / max, short: (100 * r.short_w) / max, normal: (100 * r.normal_w) / max };
  },
  hOutTxt(out) {
    return (out || []).map(([name, g, pts, ghost]) => `${name}${ghost ? ' (after drop)' : ''} −${fmt.n(pts, 0)} (${g} ${g === 1 ? 'game' : 'games'})`).join(' · ');
  },
  // a finished matchup: each side's injury cost vs normal, and whether injuries likely decided it
  hMatch(season, mp, a, b) {
    const A = this.hWeekRow(season, mp, a.team_id), B = this.hWeekRow(season, mp, b.team_id);
    if (!A || !B) return null;
    const exA = A.cost - A.normal, exB = B.cost - B.normal, net = exA - exB;
    const loser = a.result === 'W' ? b : a, L = loser === a ? A : B, W = loser === a ? B : A;
    const p = L.dwin ?? 0;
    const harder = Math.abs(net) < 20 ? null : net > 0 ? a : b;
    let verdict;
    if (p >= 0.5) verdict = `Injuries likely decided this one: ${Math.round(p * 100)}% chance ${this.tname(loser.team_id, season)} wins with normal injuries on both sides.`;
    else if (p >= 0.15) verdict = `Injuries may have decided it: ${Math.round(p * 100)}% chance the result flips with normal injuries on both sides.`;
    else if (harder) verdict = `Injuries hit ${this.tname(harder.team_id, season)} harder (${fmt.n(Math.abs(net), 0)} pts more vs normal), but didn't decide it.`;
    else verdict = 'Injuries were about even this week.';
    return { sides: [{ s: a, r: A, ex: exA }, { s: b, r: B, ex: exB }], verdict, decided: p >= 0.15, W };
  },
  get hInjuries() { return this.hData?.injuries || []; },
  hInjMax() { return Math.max(1, ...this.hInjuries.map((x) => x.pts)); },
};
