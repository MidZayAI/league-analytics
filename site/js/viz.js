/* Shared visuals that replace the old 8-team bar charts: ranked logo rows (.rr), range rows,
   diverging stacked rows, and one percentile tone scale. Pure data -> style strings; markup in index.html. */
window.Viz = {
  vzHref(tid) { const o = this.team(tid)?.owner_id; return o ? this.teamHref(o) : '#/teams'; },
  // 5-step tone from a 0-1 percentile (same cut points as luckVerdict / grades)
  pctTone(p) {
    if (p == null) return { cls: 'neutral', color: 'var(--ink2)', bg: 'var(--wash)' };
    const c = p < 0.4 ? '--bad' : p > 0.6 ? '--good' : '--ink2';
    const strong = p < 0.15 || p > 0.85;
    return { cls: p < 0.4 ? 'bad' : p > 0.6 ? 'good' : 'neutral', color: `var(${c})`,
      bg: `color-mix(in srgb, var(${c}) ${strong ? 30 : c === '--ink2' ? 8 : 16}%, transparent)` };
  },
  // tone for a signed value where `good` says which direction is good
  signTone(v, band = 0, good = 'high') {
    if (v == null || Math.abs(v) <= band) return 'neutral';
    return (v > 0) === (good === 'high') ? 'good' : 'bad';
  },

  /* items: [{ team_id, name, ... }]; val(item) -> number.
     diverging: bars grow left/right from a centre line; otherwise from the left edge.
     good: 'high' | 'low' (which direction is coloured green). color: fixed CSS colour for one-sided bars. */
  rankRows(items, { val, diverging = false, good = 'high', band = 0, color = null, digits = 0, suffix = '', signed = diverging, asc = false } = {}) {
    const R = (items || []).map((it) => ({ it, v: val(it) })).filter((r) => r.v != null && !Number.isNaN(r.v));
    if (!R.length) return [];
    R.sort((a, b) => (asc ? a.v - b.v : b.v - a.v));
    const m = Math.max(...R.map((r) => Math.abs(r.v))) || 1;
    return R.map((r, i) => {
      const tone = this.signTone(r.v, band, good);
      const fill = color || (tone === 'good' ? 'var(--good)' : tone === 'bad' ? 'var(--bad)' : 'var(--data-2)');
      let left, width;
      if (diverging) { width = (Math.abs(r.v) / m) * 50; left = r.v >= 0 ? 50 : 50 - width; }
      else { width = (Math.max(0, r.v) / m) * 100; left = 0; }
      return { ...r.it, rank: i + 1, v: r.v, tone,
        txt: (signed ? fmt.signed(r.v, digits) : fmt.n(r.v, digits)) + suffix,
        bar: `left: ${left.toFixed(2)}%; width: ${Math.max(width, r.v ? 1.5 : 0).toFixed(2)}%; background: ${fill}` };
    });
  },

  // segments of one diverging stacked row: [{ key, v, color }] -> style strings, scaled by `m` (max one-side sum)
  stackSegs(parts, m) {
    let pos = 50, neg = 50;
    return parts.filter((p) => p.v).map((p) => {
      const w = (Math.abs(p.v) / (m || 1)) * 50;
      const left = p.v >= 0 ? pos : neg - w;
      if (p.v >= 0) pos += w; else neg -= w;
      return { ...p, style: `left: ${left.toFixed(2)}%; width: ${w.toFixed(2)}%; background: ${p.color}` };
    });
  },

  // ---------- League › Luck in detail
  get vzLuck() {
    return this.rankRows(this.S?.teams?.filter((t) => t.w + t.l + t.t > 0), { val: (t) => t.luck, diverging: true, band: 0.25, digits: 1, suffix: ' W' })
      .map((r) => ({ ...r, sub: `${fmt.rec(r)} · scores earned ${fmt.n(r.exp_w, 1)} W` + (r.bad_beats ? ` · ${r.bad_beats} bad beat${r.bad_beats > 1 ? 's' : ''}` : '') + (r.lucky_wins ? ` · ${r.lucky_wins} lucky win${r.lucky_wins > 1 ? 's' : ''}` : '') }));
  },
  get vzPa() {
    return this.rankRows(this.S?.teams?.filter((t) => t.w + t.l + t.t > 0), { val: (t) => t.pa_vs_avg / Math.max(1, t.w + t.l + t.t), diverging: true, good: 'low', band: 15, suffix: '' })
      .map((r) => ({ ...r, sub: `${fmt.n(r.pa)} points against · ${r.v >= 0 ? 'hot' : 'cold'} opponents`, ctxV: -r.v, ctxK: 'wk', ctxS: this.season }));
  },
  get vzAbsence() {
    return this.rankRows(this.S?.teams?.filter((t) => t.missed_pts != null), { val: (t) => t.missed_pts, color: 'var(--bad)' })
      .map((r) => ({ ...r, sub: `about ${fmt.n(r.v / Math.max(1, r.w + r.l + r.t))} pts a week`, ctxV: -r.v, ctxK: 'tot', ctxS: this.season }));
  },
  // opponents: roster strength + their luck, two thin diverging tracks per team on one shared scale
  get vzOppSplit() {
    const R = this.oppSplitRows;
    if (!R.length) return [];
    const m = Math.max(...R.flatMap((r) => [Math.abs(r.strength), Math.abs(r.luck)])) || 1;
    const seg = (v, color) => { const w = (Math.abs(v) / m) * 50; return `left: ${(v >= 0 ? 50 : 50 - w).toFixed(2)}%; width: ${Math.max(w, 1.5).toFixed(2)}%; background: ${color}`; };
    return [...R].sort((a, b) => (b.luck_p ?? 0) - (a.luck_p ?? 0)).map((r, i) => ({ ...r, rank: i + 1,
      strBar: seg(r.strength, 'var(--s1)'), luckBar: seg(r.luck, 'var(--s2)'), tone: this.pctTone(r.luck_p) }));
  },
  // schedule swap as a range: worst..best record across every schedule, with the real one marked
  get vzSwap() {
    const M = this.S?.schedule_swap, T = this.teams || [];
    if (!M || !T.length) return [];
    const G = Math.max(...T.map((a) => { const r = M[a.team_id]?.[a.team_id]; return r ? r[0] + r[1] : 0; })) || 1;
    return T.map((a) => {
      const own = M[a.team_id]?.[a.team_id];
      if (!own) return null;
      const alts = T.filter((b) => b.team_id !== a.team_id && M[a.team_id]?.[b.team_id]).map((b) => ({ b, r: M[a.team_id][b.team_id] }));
      if (!alts.length) return null;
      const best = alts.reduce((x, y) => (y.r[0] > x.r[0] ? y : x)), worst = alts.reduce((x, y) => (y.r[0] < x.r[0] ? y : x));
      const lo = Math.min(worst.r[0], own[0]), hi = Math.max(best.r[0], own[0]);
      const better = alts.filter((x) => x.r[0] > own[0]).length;
      return { ...a, own, best, worst, G, better, n: alts.length,
        range: `left: ${(lo / G * 100).toFixed(2)}%; width: ${Math.max(((hi - lo) / G) * 100, 1.5).toFixed(2)}%`,
        mark: `left: ${(own[0] / G * 100).toFixed(2)}%`,
        tone: better >= alts.length * 0.75 ? 'bad' : better <= alts.length * 0.25 ? 'good' : 'neutral' };
    }).filter(Boolean).sort((a, b) => a.better - b.better);
  },
  vzSwapTicks(G) { return Array.from({ length: G + 1 }, (_, i) => i).filter((i) => G <= 10 || i % 2 === 0); },
  // where points came from: each step as a diverging stacked bar
  get vzSteps() {
    return [{ key: 'availability', label: 'Who played', color: 'var(--s1)' }, { key: 'moves', label: 'Roster moves', color: 'var(--s3)' },
      { key: 'lineup', label: 'Lineup & cap', color: 'var(--s4)' }, { key: 'breakouts', label: 'Breakouts', color: 'var(--s7)' }, { key: 'hot_cold', label: 'Hot/cold', color: 'var(--s2)' }];
  },
  get vzComponents() {
    const T = this.expTeams;
    if (!T.length) return [];
    const S = this.vzSteps;
    const m = Math.max(...T.flatMap((t) => [S.reduce((s, x) => s + Math.max(0, t[x.key] || 0), 0), S.reduce((s, x) => s - Math.min(0, t[x.key] || 0), 0)])) || 1;
    return T.map((t) => ({ ...t, net: t.x_actual - t.e0x }))
      .sort((a, b) => b.net - a.net)
      .map((t, i) => ({ ...t, rank: i + 1, tone: this.signTone(t.net, 50),
        segs: this.stackSegs(S.map((s) => ({ key: s.key, label: s.label, v: t[s.key] || 0, color: s.color })), m) }));
  },

  // ---------- League › Standings: actual vs expected wins (dumbbell)
  get vzWins() {
    const T = (this.S?.teams || []).filter((t) => t.w + t.l + t.t > 0);
    if (!T.length) return [];
    const G = Math.max(...T.map((t) => t.w + t.l + t.t));
    const pos = (v) => `${((v / G) * 100).toFixed(2)}%`;
    return [...T].sort((a, b) => b.w - a.w || b.exp_w - a.exp_w).map((t, i) => {
      const lo = Math.min(t.w, t.exp_w), hi = Math.max(t.w, t.exp_w), tone = this.signTone(t.luck, 0.25);
      return { ...t, rank: i + 1, G, tone,
        seg: `left: ${pos(lo)}; width: ${(((hi - lo) / G) * 100).toFixed(2)}%; background: ${tone === 'good' ? 'var(--good)' : tone === 'bad' ? 'var(--bad)' : 'var(--axis)'}; opacity: .55; top: 3px; bottom: 3px`,
        act: `left: ${pos(t.w)}`, exp: `left: ${pos(t.exp_w)}`, txt: fmt.signed(t.luck, 1) };
    });
  },
  vzTicks(G) { const step = G <= 10 ? 1 : G <= 20 ? 2 : 5; return Array.from({ length: Math.floor(G / step) + 1 }, (_, i) => i * step); },

  // ---------- League › Coaching & style: week-by-week heat grid (efficiency or unused games)
  vzGridMode: 'eff',
  get vzWeekGrid() {
    if (!this.S) return null;
    const mps = this.doneMps, W = this.regWeeks, mode = this.vzGridMode;
    const by = {}; W.forEach((w) => { by[`${w.team_id}-${w.mp}`] = w; });
    const unused = (w) => Math.max(0, (w.cap ?? 0) - (w.gp ?? 0));
    const effs = W.map((w) => w.efficiency).filter((v) => v != null).sort((a, b) => a - b);
    const pctOf = (v) => { if (effs.length < 2) return 0.5; const below = effs.filter((x) => x < v).length, same = effs.filter((x) => x === v).length; return (below + 0.5 * same) / effs.length; };
    const maxU = Math.max(4, ...W.map(unused));
    // the week in progress: its own dashed column, not in the season number
    const C = this.luckCur, cur = C && !mps.includes(C.mp) && !(this.S.weeks.find((w) => w.mp === C.mp)?.playoff) ? C : null;
    const cols = cur ? [...mps, cur.mp] : mps;
    // Process: lineup & cap calls judged on the projections known at the time, as a percentile of every team-week since 2021-22
    const proc = (w, mp, so) => {
      const p = w.pct?.lineup, g = so ? w.games_used : w.gp;
      if (p == null) return { mp, txt: '–', style: so ? this.soFarCss.slice(2) : '', title: '' };
      const tone = this.pctTone(p), ppg = g ? w.lineup2 / g : null;
      return { mp, txt: Math.round(p * 100), style: `background: ${tone.bg}; color: ${tone.cls === 'neutral' ? 'var(--ink2)' : tone.color}` + (so ? this.soFarCss : ''),
        title: `Wk ${mp}${so ? ` so far (${cur.txt})` : ''}: lineup calls better than ${Math.round(p * 100)}% of team-weeks since 2021-22`
          + (ppg != null ? ` · ${fmt.signed(ppg, 1)} pts/game vs projections (${fmt.signed(w.lineup2, 0)} pts)` : '')
          + ' · judged on projections known at the time, not how games turned out' + (so ? ' · not in the season number until the week ends' : '') };
    };
    const pp = mode === 'proc' ? Object.fromEntries(this.processRows.map((r) => [r.team_id, r.pp])) : {};
    const rows = this.teams.map((t) => {
      const cells = cols.map((mp) => {
        if (cur && mp === cur.mp) {
          const w = cur.by[t.team_id];
          if (!w || w.gp == null) return { mp, txt: '', style: this.soFarCss.slice(2), title: '' };
          if (mode === 'proc') return proc(w, mp, true);
          if (mode === 'eff') {
            if (w.efficiency == null) return { mp, txt: '–', style: this.soFarCss.slice(2), title: '' };
            const tone = this.pctTone(pctOf(w.efficiency));
            const missed = (w.missed_starts || []).map((m) => `${m.name} ${fmt.n(m.pts)}`).join(', ');
            return { mp, txt: Math.round(w.efficiency * 100), style: `background: ${tone.bg}; color: ${tone.cls === 'neutral' ? 'var(--ink2)' : tone.color}` + this.soFarCss,
              title: `Wk ${mp} so far (${cur.txt}): ${fmt.pct(w.efficiency)} of best (${fmt.n(w.pts)} of ${fmt.n(w.opt_pts)})` + (missed ? ` · missed: ${missed}` : '') + ' · not in the season number until the week ends' };
          }
          const left = Math.max(0, (w.cap ?? 0) - (w.gp ?? 0));
          return { mp, txt: left, style: 'color: var(--ink2)' + this.soFarCss,
            title: `Wk ${mp} so far (${cur.txt}): ${fmt.n(w.gp)} of ${w.cap} games used, ${left} left to play` };
        }
        const w = by[`${t.team_id}-${mp}`];
        if (!w) return { mp, txt: '', style: '', title: '' };
        if (mode === 'proc') return proc(w, mp, false);
        if (mode === 'eff') {
          if (w.efficiency == null) return { mp, txt: '–', style: '', title: '' };
          const tone = this.pctTone(pctOf(w.efficiency));
          const missed = (w.missed_starts || []).map((m) => `${m.name} ${fmt.n(m.pts)}`).join(', ');
          return { mp, txt: Math.round(w.efficiency * 100), style: `background: ${tone.bg}; color: ${tone.cls === 'neutral' ? 'var(--ink2)' : tone.color}`,
            title: `Wk ${mp}: ${fmt.pct(w.efficiency)} of best (${fmt.n(w.pts)} of ${fmt.n(w.opt_pts)})` + (missed ? ` · missed: ${missed}` : '') };
        }
        const u = unused(w);
        return { mp, txt: u || '·', style: u ? `background: color-mix(in srgb, var(--bad) ${Math.round(12 + (u / maxU) * 45)}%, transparent); color: var(--ink)` : 'color: var(--muted)',
          title: `Wk ${mp}: ${fmt.n(w.gp)} of ${w.cap} games used` + (w.over_cap ? ' · over the cap' : '') };
      });
      const tw = W.filter((w) => w.team_id === t.team_id);
      const sum = mode === 'proc' ? (pp[t.team_id] != null ? String(Math.round(pp[t.team_id] * 100)) : '–')
        : mode === 'eff' ? (t.efficiency != null ? fmt.pct(t.efficiency) : '–') : String(tw.reduce((s, w) => s + unused(w), 0));
      return { ...t, cells, sum, pp: pp[t.team_id] };
    });
    if (mode === 'proc') { const at = this.processRows.map((r) => r.team_id); rows.sort((a, b) => at.indexOf(a.team_id) - at.indexOf(b.team_id)); }
    else if (mode === 'eff') rows.sort((a, b) => (b.efficiency ?? 0) - (a.efficiency ?? 0));
    else rows.sort((a, b) => +a.sum - +b.sum);
    return { mps: cols, cur: cur?.mp ?? null, thru: cur?.txt, rows, sumLabel: mode === 'unused' ? 'Total' : 'Season' };
  },
  procTable() {
    const G = this.vzWeekGrid; if (!G) return null;
    return { table: { cols: [{ label: 'Team' }, ...G.mps.map((mp) => ({ label: mp === G.cur ? `Wk ${mp} so far` : `Wk ${mp}`, num: 1 })), { label: 'Season', num: 1 }],
      rows: G.rows.map((r) => [r.name, ...r.cells.map((c) => c.txt), r.sum]) } };
  },
  // weekly games cap as a strip of numbers; unusual weeks highlighted
  get vzCaps() {
    const C = this.S?.caps || [];
    if (!C.length) return [];
    const counts = {}; C.forEach((c) => { counts[c.cap] = (counts[c.cap] || 0) + 1; });
    const usual = +Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    const cur = this.live?.season === this.season ? this.live?.mp : null;
    return C.map((c) => ({ ...c, usual, cls: [c.cap < usual ? 'lo' : c.cap > usual ? 'hi' : '', c.playoff ? 'po' : '', c.mp === cur ? 'now' : ''].join(' '),
      title: `Week ${c.mp}${c.playoff ? ' (playoffs)' : ''}: ${fmt.date(c.start)} – ${fmt.date(c.end)} · ${c.game_days} NBA game days of ${c.days} · cap ${c.cap}` }));
  },

  // ---------- Team page
  // SVG path for a 0..1 series in a W x H box (top = 1). Returns line, filled area, and point positions in %.
  vzSpark(vals, W = 100, H = 40, pad = 3) {
    const v = (vals || []).filter((x) => x != null);
    if (v.length < 2) return null;
    const xs = v.map((_, i) => (i / (v.length - 1)) * W), ys = v.map((x) => pad + (1 - x) * (H - 2 * pad));
    const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${ys[i].toFixed(2)}`).join(' ');
    return { line, area: `${line} L${W},${H} L0,${H} Z`, pts: xs.map((x, i) => ({ x: (x / W) * 100, y: (ys[i] / H) * 100, v: v[i] })) };
  },
  // big odds chart: playoff area + title line, with start / now / low-or-peak labels
  get vzOddsArea() {
    const t = this.T, h = t && this.oddsSeries(t.team_id);
    if (!h || h.after.length < 2) return null;
    const P = this.vzSpark(h.playoff, 600, 160, 10), Ti = this.vzSpark(h.title, 600, 160, 10);
    const n = h.playoff.length, wk = (i) => (h.after[i] === 0 ? 'Start' : `Wk ${h.after[i]}`);
    let lo = 0, hi = 0; h.playoff.forEach((p, i) => { if (p < h.playoff[lo]) lo = i; if (p > h.playoff[hi]) hi = i; });
    const marks = [{ i: 0, tag: wk(0) }, { i: n - 1, tag: this.live?.season === this.season ? 'Now' : 'Final' }];
    const first = h.playoff[0], last = h.playoff[n - 1];
    if (lo > 0 && lo < n - 1 && h.playoff[lo] < Math.min(first, last) - 0.05) marks.push({ i: lo, tag: `Low · ${wk(lo)}` });
    else if (hi > 0 && hi < n - 1 && h.playoff[hi] > Math.max(first, last) + 0.05) marks.push({ i: hi, tag: `Peak · ${wk(hi)}` });
    return { P, Ti, color: this.swColor(t.team_id), weeks: h.after.map((_, i) => wk(i)),
      marks: marks.map((m) => ({ ...m, x: P.pts[m.i].x, y: P.pts[m.i].y, txt: fmt.pct(h.playoff[m.i], 0), align: m.i === 0 ? 'left' : m.i === n - 1 ? 'right' : 'center' })),
      titleNow: fmt.pct(h.title[n - 1], 0) };
  },
  vzOddsTileSpark(key) {
    const t = this.T, h = t && this.oddsSeries(t.team_id);
    return h ? this.vzSpark(h[key], 100, 30, 3) : null;
  },
  // weekly scores as bars: W/L colour, league-average tick, opponent logo underneath
  get vzScoreBars() {
    const W = (this.S?.weeks || []).filter((w) => w.team_id === this.teamSel && w.result).sort((a, b) => a.mp - b.mp);
    if (!W.length) return null;
    const vals = W.flatMap((w) => [w.pts, w.week_avg, w.opp_pts]).filter((v) => v != null);
    const top = Math.max(...vals) * 1.04, floor = Math.max(0, Math.min(...vals) * 0.8);
    const h = (v) => `${(((v - floor) / (top - floor)) * 100).toFixed(1)}%`;
    return W.map((w) => ({ ...w, bar: `height: ${h(w.pts)}`, avg: w.week_avg != null ? `bottom: ${h(w.week_avg)}` : 'display: none',
      cls: w.result === 'W' ? 'win' : w.result === 'L' ? 'loss' : '', faded: w.counts === false || w.playoff,
      title: `${this.wk(w.mp)}: ${fmt.n(w.pts)} vs ${this.tname(w.opp_id)} ${fmt.n(w.opp_pts)} (${w.result} by ${fmt.n(Math.abs(w.margin))}) · league avg ${fmt.n(w.week_avg)} · ranked ${w.rank} of ${w.n_others + 1}` }));
  },
  // franchise seasons as tiles
  get vzSeasons() {
    return [...this.ownerSeasons].reverse().map((s) => ({ ...s,
      cls: s.champion ? 'champ' : s.runner_up ? 'final' : s.playoffs ? 'po' : s.complete ? 'miss' : 'live',
      big: s.champion ? '🏆' : s.rank_final ? fmt.ord(s.rank_final) : s.complete ? '–' : 'Now',
      sub: s.champion ? 'Champion' : s.runner_up ? 'Runner-up' : s.playoffs ? 'Playoffs' : s.complete ? 'Missed playoffs' : 'In progress' }));
  },

  // ---------- expected -> steps -> scored, as HTML step rows (replaces the sfChart waterfall)
  vzWaterfall(e) {
    if (!e) return [];
    const steps = this.sfSteps(e), start = this.sfExpected(e), end = this.sfScored(e);
    if (start == null || end == null) return [];
    let run = start;
    const rows = [{ kind: 'total', label: 'Expected', a: 0, b: start, txt: fmt.n(start) }];
    steps.forEach((x) => { const next = run + x.val; rows.push({ kind: x.val >= 0 ? 'up' : 'down', label: x.label, a: Math.min(run, next), b: Math.max(run, next), txt: fmt.signed(x.val, 0),
      title: x.pct != null ? `${x.label}: ${fmt.signed(x.val, 0)} pts · ${Math.round(x.pct * 100)}th percentile` : `${x.label}: ${fmt.signed(x.val, 0)} pts` }); run = next; });
    rows.push({ kind: 'total end', label: 'Scored', a: 0, b: end, txt: fmt.n(end) });
    const ends = rows.flatMap((r) => (r.kind.startsWith('total') ? [r.b] : [r.a, r.b]));
    const lo = Math.floor((Math.min(...ends) * 0.96) / 50) * 50, hi = Math.max(...ends) * 1.005;
    const pc = (v) => ((Math.max(lo, v) - lo) / (hi - lo)) * 100;
    return rows.map((r, i) => ({ ...r, i, bar: `left: ${pc(r.a).toFixed(2)}%; width: ${Math.max(pc(r.b) - pc(r.a), 0.8).toFixed(2)}%` }));
  },

  // ---------- Records › all-time head-to-head as a heat table (rows/cols sorted by win %)
  get vzH2h() {
    const Hs = this.history;
    if (!Hs?.h2h) return null;
    const H = Hs.h2h;
    const O = [...Hs.all_time].filter((a) => a.w + a.l + a.t > 0).sort((a, b) => b.win_pct - a.win_pct)
      .map((a) => ({ id: a.owner_id, name: this.profile(a.owner_id).name || this.owner(a.owner_id), logo: this.ownerLogo(a.owner_id), rec: `${a.w}-${a.l}${a.t ? '-' + a.t : ''}`, pct: a.win_pct }));
    const tone = (v) => { const c = v < 0.5 ? '--bad' : v > 0.5 ? '--good' : '--ink2'; const k = Math.round(Math.min(1, Math.abs(v - 0.5) * 2) * 38) + 6; return `background: color-mix(in srgb, var(${c}) ${k}%, transparent)`; };
    return { cols: O, rows: O.map((y) => ({ ...y, href: this.teamHref(y.id), cells: O.map((x) => {
      if (x.id === y.id) return { id: x.id, txt: '', style: 'background: var(--wash)', title: '' };
      const r = H[y.id]?.[x.id]; const g = r ? r.w + r.l + r.t : 0;
      if (!g) return { id: x.id, txt: '–', style: '', title: `${y.name} never played ${x.name}` };
      const v = (r.w + 0.5 * r.t) / g;
      return { id: x.id, txt: `${r.w}-${r.l}`, style: tone(v),
        title: `${y.name} vs ${x.name}: ${r.w}-${r.l}${r.t ? '-' + r.t : ''} (${Math.round(v * 100)}%) · playoffs ${r.playoff_w}-${r.playoff_l} · points ${fmt.n(r.pf)}–${fmt.n(r.pa)}` };
    }) })) };
  },

  // ---------- Moves › Draft: spots gained vs league, stacked by round group
  // points vs a typical pick at the same slot (the measure the grade uses), split by round group; adds up to the grade's number
  get vzDraft() {
    const G = this.DR?.grades, P = this.DR?.picks || [];
    if (!G?.length) return [];
    const groups = [['1-3', 1, 3, 'var(--k1)'], ['4-7', 4, 7, 'var(--k3)'], ['8+', 8, 99, 'var(--k5)']];
    const parts = (g) => groups.map(([k, a, b, color]) => ({ key: k, label: `Rounds ${k}`, color,
      v: P.filter((p) => p.team_id === g.team_id && p.round >= a && p.round <= b).reduce((s, p) => s + (p.vs_slot || 0), 0) }));
    const m = Math.max(...G.flatMap((g) => { const X = parts(g); return [X.reduce((s, x) => s + Math.max(0, x.v), 0), X.reduce((s, x) => s - Math.min(0, x.v), 0)]; })) || 1;
    return G.slice().sort((a, b) => b.vs_slot - a.vs_slot).map((g, i) => { const X = parts(g);
      return { ...g, rank: i + 1, name: this.drName(g.team_id), tone: this.signTone(g.vs_slot, 25),
        txt: fmt.signed(g.vs_slot, 0), segs: this.stackSegs(X, m), ctxV: g.vs_slot, ctxK: 'tot', ctxS: this.season,
        sub: `Grade ${g.grade || '–'} · ` + X.map((x) => `R${x.key} ${fmt.signed(x.v, 0)}`).join(' · ') + ` · ${g.hits}/${g.picks} hits` }; });
  },
  vzDraftKeys: [['1-3', 'var(--k1)'], ['4-7', 'var(--k3)'], ['8+', 'var(--k5)']],
  get vzWaivers() {
    return this.rankRows(this.DR?.waivers, { val: (w) => w.vs_avg, diverging: true, band: 25 })
      .map((r) => ({ ...r, name: this.drName(r.team_id), sub: `${fmt.n(r.par, 0)} pts above replacement · ${r.hits}/${r.adds} pickups paid off`, ctxV: r.v, ctxK: 'tot', ctxS: this.season }));
  },

  // ---------- Coaching & style: coaching % beside decisions (pickups + lineup & cap + unused games, pts/wk vs league)
  vzDecKeys: [['pickups', 'Pickups', 'var(--s3)'], ['lineup2', 'Lineup & cap', 'var(--s4)'], ['unused', 'Unused games', 'var(--s2)']],
  get vzDecisions() {
    const all = (this.ranksData?.seasons || []).filter((r) => r.weeks > 0);
    const R = all.filter((r) => r.season === this.season);
    if (R.length < 2) return [];
    const pw = (r, k) => (r[k] || 0) / r.weeks;
    const dec = (r) => this.vzDecKeys.reduce((s, [k]) => s + pw(r, k), 0);
    const pool = all.map(dec);
    const mean = Object.fromEntries(this.vzDecKeys.map(([k]) => [k, R.reduce((s, r) => s + pw(r, k), 0) / R.length]));
    const parts = (r) => this.vzDecKeys.map(([k, label, color]) => ({ key: k, label, color, v: pw(r, k) - mean[k] }));
    const m = Math.max(...R.flatMap((r) => { const P = parts(r); return [P.reduce((s, x) => s + Math.max(0, x.v), 0), P.reduce((s, x) => s - Math.min(0, x.v), 0)]; })) || 1;
    const T = Object.fromEntries((this.S?.teams || []).map((t) => [t.team_id, t]));
    const effs = Object.values(T).map((t) => t.efficiency).filter((v) => v != null);
    return R.map((r) => { const P = parts(r); return { r, P, net: P.reduce((s, x) => s + x.v, 0) }; })
      .sort((a, b) => b.net - a.net)
      .map(({ r, P, net }, i) => {
        const t = T[r.team_id] || {}, ep = grade.pct(effs, t.efficiency), dp = grade.pct(pool, dec(r));
        return { team_id: r.team_id, name: t.name || r.name, rank: i + 1, net, txt: fmt.signed(net, 0) + '/wk', tone: this.signTone(net, 3),
          eff: t.efficiency, effTxt: t.efficiency != null ? `Coaching ${fmt.pct(t.efficiency, 1)}` : '', effTone: this.pctTone(ep),
          decTxt: dp != null ? `Decisions ${Math.round(dp * 100)}th pct` : '', decTone: this.pctTone(dp),
          segs: this.stackSegs(P, m), sub: P.map((x) => `${x.label} ${fmt.signed(x.v, 0)}`).join(' · '),
          title: P.map((x) => `${x.label}: ${fmt.signed(pw(r, x.key), 1)}/wk (league ${fmt.signed(mean[x.key], 1)})`).join(' · ') };
      });
  },

  // ---------- Coaching: decisions vs a typical manager facing the same calls (pipeline/difficulty.py)
  vzDifKeys: [['dvt_lineup', 'Sit/start', 'var(--s4)'], ['dvt_fill', 'Filling holes', 'var(--s2)'], ['dvt_pickups', 'Pickups', 'var(--s3)']],
  // Easy / Medium / Hard = thirds of this season's teams by difficulty per week (league-wide difficulty drifts by
  // season, so one all-time scale would call nearly every team in a light season "Easy")
  difLevel(perWeek, vals) {
    if (perWeek == null || !vals?.length) return null;
    const below = vals.filter((v) => v < perWeek).length / Math.max(1, vals.length - 1);
    const lv = below < 1 / 3 ? 'Easy' : below < 2 / 3 ? 'Medium' : 'Hard';
    const col = lv === 'Hard' ? 'var(--warn)' : lv === 'Easy' ? 'var(--data-2)' : 'var(--ink2)';
    return { lv, txt: `${lv} calls`, color: col, bg: `color-mix(in srgb, ${col} ${lv === 'Medium' ? 10 : 20}%, transparent)` };
  },
  get vzDifficulty() {
    const R = (this.ranksData?.seasons || []).filter((r) => r.season === this.season && r.dvt_weeks > 0);
    if (R.length < 2) return [];
    const pw = (r, k) => (r[k] || 0) / r.dvt_weeks;
    const parts = (r) => this.vzDifKeys.map(([k, label, color]) => ({ key: k, label, color, v: pw(r, k) }));
    const m = Math.max(...R.flatMap((r) => { const P = parts(r); return [P.reduce((s, x) => s + Math.max(0, x.v), 0), P.reduce((s, x) => s - Math.min(0, x.v), 0)]; })) || 1;
    const T = Object.fromEntries((this.S?.teams || []).map((t) => [t.team_id, t]));
    const D = Object.fromEntries(this.vzDecisions.map((d) => [d.team_id, d]));
    const difs = R.filter((r) => !r.inactive).map((r) => pw(r, 'difficulty'));
    return R.map((r) => ({ r, net: pw(r, 'dvt') })).sort((a, b) => b.net - a.net).map(({ r, net }, i) => {
      const P = parts(r), dif = pw(r, 'difficulty'), L = this.difLevel(dif, difs), t = T[r.team_id] || {}, d = D[r.team_id];
      return { team_id: r.team_id, name: t.name || r.name, rank: i + 1, net, dif, level: L, inactive: r.inactive,
        txt: fmt.signed(net, 0) + '/wk', tone: this.signTone(net, 3),
        difTxt: L ? `${L.txt} · typical loses ${fmt.n(dif, 0)}/wk` : '',
        segs: this.stackSegs(P, m), sub: `typical loses ${fmt.n(dif, 0)} · ` + P.map((x) => `${x.label} ${fmt.signed(x.v, 0)}`).join(' · ') + (r.inactive ? ' · stopped managing' : ''),
        title: `vs a typical manager in the same spots: ${fmt.signed(net, 1)}/wk (` + P.map((x) => `${x.label} ${fmt.signed(x.v, 1)}`).join(', ') + `). `
          + `Difficulty: a typical manager loses ${fmt.n(dif, 0)}/wk here. Spare games ${fmt.n(pw(r, 'spare'), 1)}/wk · holes to fill ${fmt.n(pw(r, 'holes'), 1)}/wk. `
          + (d ? `Raw: ${d.decTxt || ''}${d.effTxt ? ' · ' + d.effTxt : ''} · decisions ${d.txt} vs league average.` : '') };
    });
  },
  // the selected season's 3 hardest team-weeks and how each team handled them
  get vzHardWeeks() {
    const W = (this.ranksData?.weeks || []).filter((w) => w.season === this.season && w.difficulty != null && !w.inactive);
    return [...W].sort((a, b) => b.difficulty - a.difficulty).slice(0, 3).map((w) => ({ team_id: w.team_id, mp: w.mp,
      name: this.team(w.team_id)?.name || w.name, dif: fmt.n(w.difficulty, 0), dvt: fmt.signed(w.dvt, 0), tone: this.signTone(w.dvt, 5),
      why: w.holes >= 1 ? `${fmt.n(w.holes, 0)} hole${w.holes >= 1.5 ? 's' : ''} to fill` : w.spare > 6 ? `${w.spare} spare games to sort` : 'close sit/start calls' }));
  },

  // ---------- League › Health: one headline number (pts/wk vs this roster's normal), bar = what was lost vs normal
  get vzHealth() {
    const T = this.hData?.teams || [];
    if (!T.length) return [];
    const max = Math.max(1, ...T.map((r) => Math.max(r.cost_w, r.normal_w)));
    const pc = (v) => `${Math.max(0, (100 * v) / max).toFixed(2)}%`;
    return [...T].map((r) => ({ ...r, vs: r.normal_w - r.cost_w })).sort((a, b) => b.vs - a.vs).map((r, i) => ({ ...r, rank: i + 1,
      txt: fmt.signed(r.vs, 0) + '/wk', tone: r.pct == null ? this.signTone(r.vs, 10) : this.pctTone(r.pct).cls,
      pctTxt: r.pct == null ? '' : `Healthier than ${Math.round(r.pct * 100)}% of seasons`,
      sub: `lost ${fmt.n(r.cost_w, 0)}/wk · normal ${fmt.n(r.normal_w, 0)} · ${r.games_missed} games missed` + (r.top?.[0] ? ` · biggest: ${r.top[0].name}` : ''),
      long: `left: 0; width: ${pc(Math.max(r.long_w - r.ghost_w, 0))}`, ghost: `left: ${pc(Math.max(r.long_w - r.ghost_w, 0))}; width: ${pc(r.ghost_w)}`,
      short: `left: ${pc(r.long_w)}; width: ${pc(r.short_w)}`, norm: `left: ${pc(r.normal_w)}`,
      title: `Lost ${fmt.n(r.cost_w, 0)} pts a week to missed games: long ${fmt.n(r.long_w - r.ghost_w, 0)}, after a drop ${fmt.n(r.ghost_w, 0)}, short ${fmt.n(r.short_w, 0)}. A roster like this normally loses ${fmt.n(r.normal_w, 0)}.` }));
  },
  // week-by-week points lost; tint = that week vs the team's normal (green = healthier than normal)
  // Every team's score every week, shaded by its rank that week (share image + Standings)
  get vzScoreGrid() {
    const W = this.regWeeks, mps = this.doneMps;
    if (!W.length) return null;
    const by = {}; W.forEach((w) => { by[`${w.team_id}-${w.mp}`] = w; });
    const top = {}; W.forEach((w) => { top[w.mp] = Math.max(top[w.mp] ?? -Infinity, w.pts); });
    const n = (mp) => W.filter((w) => w.mp === mp).length;
    const rows = this.teams.map((t) => {
      const mine = W.filter((w) => w.team_id === t.team_id);
      return { team_id: t.team_id, name: t.name, avg: mine.reduce((s, w) => s + w.pts, 0) / Math.max(1, mine.length),
        sum: fmt.n(mine.reduce((s, w) => s + w.pts, 0) / Math.max(1, mine.length), 0),
        cells: mps.map((mp) => { const w = by[`${t.team_id}-${mp}`];
          if (!w) return { mp, txt: '', style: '' };
          const p = n(mp) > 1 ? 1 - (w.rank - 1) / (n(mp) - 1) : 0.5;
          const c = p >= 0.5 ? '--good' : '--bad', k = Math.round(Math.abs(p - 0.5) * 2 * 46) + 6;
          return { mp, txt: fmt.n(w.pts, 0), style: `background: color-mix(in srgb, var(${c}) ${k}%, transparent)` + (w.pts === top[mp] ? '; box-shadow: inset 0 0 0 3px var(--ink)' : '') }; }) };
    }).sort((a, b) => b.avg - a.avg);
    return { mps, rows, sumLabel: 'Avg' };
  },
  // Franchises x seasons: wins above what the scores earned (history.seasons luck = w - exp_w)
  get vzLuckFranchise() {
    const H = this.history; if (!H?.seasons?.length) return null;
    const seasons = [...new Set(H.seasons.map((s) => s.season))].sort((a, b) => a - b);
    const by = {}; H.seasons.forEach((s) => { (by[s.owner_id] = by[s.owner_id] || {})[s.season] = s; });
    const tone = (v) => { const c = v >= 0 ? '--good' : '--bad', k = Math.round(Math.min(1, Math.abs(v) / 3) * 44) + 6; return `background: color-mix(in srgb, var(${c}) ${k}%, transparent)`; };
    const rows = Object.keys(by).map((o) => { const X = by[o], tot = Object.values(X).reduce((s, x) => s + (x.luck || 0), 0);
      return { id: o, tot, logo: this.ownerLogo(o), name: this.profile(o).name || this.owner(o), end: fmt.signed(tot, 1),
        cells: seasons.map((y) => X[y] ? { id: y, txt: fmt.signed(X[y].luck, 1), style: tone(X[y].luck) + (X[y].complete ? '' : '; outline: 2px dashed var(--axis); outline-offset: -3px') } : { id: y, txt: '', style: '' }) }; })
      .sort((a, b) => b.tot - a.tot);
    return { cols: seasons.map((y) => ({ id: y, label: `${String(y - 1).slice(2)}-${String(y).slice(2)}` })), rows, endLabel: 'Total', dense: false };
  },
  get vzHealthWeeks() {
    const W = this.hData?.week_rows || [];
    if (!W.length) return null;
    const mps = [...new Set(W.map((w) => w.mp))].sort((a, b) => a - b);
    const by = {}; W.forEach((w) => { (by[w.team_id] = by[w.team_id] || {})[w.mp] = w; });
    // the week in progress: its own dashed column, not in "Per wk"
    const c = this.hCur, cur = c && (c.rows || []).length && !mps.includes(c.mp) ? c : null;
    const curRow = {}; (cur?.rows || []).forEach((r) => { curRow[r.team_id] = r; });
    return { mps: cur ? [...mps, cur.mp] : mps, cur: cur?.mp ?? null, thru: cur?.thru, rows: this.vzHealth.map((t) => ({ team_id: t.team_id, name: this.hName(t.team_id), sum: fmt.n(t.cost_w, 0),
      cells: (cur ? [...mps, cur.mp] : mps).map((mp) => {
        if (cur && mp === cur.mp) {
          const w = curRow[t.team_id], r = cur.rest?.[t.team_id];
          if (!w) return { mp, txt: '', style: this.soFarCss.slice(2), title: '' };
          const d = (w.normal - w.cost) / Math.max(1, w.normal), k = Math.round(Math.min(1, Math.abs(d)) * 42) + 6;
          const who = (w.out || []).map((o) => `${o[0]} (${fmt.n(o[2], 0)})`).join(', ');
          return { mp, txt: fmt.n(w.cost, 0), style: `background: color-mix(in srgb, var(${d >= 0 ? '--good' : '--bad'}) ${k}%, transparent)` + this.soFarCss,
            title: `Week ${mp} so far (${this.thruTxt(cur.thru)}): lost ${fmt.n(w.cost, 0)} pts (normal ${fmt.n(w.normal, 0)})` + (who ? `\nOut: ${who}` : '')
              + (r ? `\nRest of week: ~${fmt.n(r.cost, 0)} more expected` + (r.out?.length ? ` (${r.out.map((x) => x.name).join(', ')})` : '') : '')
              + '\nNot in Per wk until the week ends' };
        }
        const w = by[t.team_id]?.[mp];
        if (!w) return { mp, txt: '', style: '', title: '' };
        const d = (w.normal - w.cost) / Math.max(1, w.normal);
        const c = d >= 0 ? '--good' : '--bad', k = Math.round(Math.min(1, Math.abs(d)) * 42) + 6;
        const who = (w.out || []).slice().sort((a, b) => b[2] - a[2]).map((o) => `${o[0]} (${fmt.n(o[2], 0)})`).join(', ');
        return { mp, txt: fmt.n(w.cost, 0), style: `background: color-mix(in srgb, var(${c}) ${k}%, transparent)`,
          title: `Week ${mp}: lost ${fmt.n(w.cost, 0)} pts (normal ${fmt.n(w.normal, 0)})` + (who ? `\nOut: ${who}` : '') + (Math.abs(w.dwin) >= 0.05 ? `\nWin chance ${fmt.signed(w.dwin * 100, 0)} pts from injuries` : '') };
      }) })) };
  },

  // ---------- Moves › Trades
  get vzTraders() {
    return this.rankRows(this.thData?.leaders, { val: (o) => o.wins, diverging: true, band: 0.25 })
      .map((r) => ({ ...r, txt: `${fmt.signed(r.wins, 1)} W`,
        sub: `${r.trades} trade${r.trades === 1 ? '' : 's'} · ${fmt.signed(r.net, 0)} pts` + (r.best ? ` · best: ${fmt.seasonLabel(r.best.season)} got ${r.best.in.join(', ') || 'nothing'}` : '') }));
  },
  // tug of war on counted points since the trade (incoming players + roster-spot pickups)
  vzTradeTug(tr) {
    const S = (tr.teams || []).filter((s) => s.so_far);
    if (S.length !== 2) return null;
    const a = Math.max(0, this.tradeScore(S[0]) || 0), b = Math.max(0, this.tradeScore(S[1]) || 0);
    if (a + b <= 0) return null;
    const lead = a >= b ? S[0] : S[1];
    return { L: S[0], R: S[1], a, b, wa: `${((100 * a) / (a + b)).toFixed(1)}%`,
      ca: this.tradeColor(0), cb: this.tradeColor(1),
      txt: Math.abs(a - b) < 1 ? 'Dead even so far' : `${lead.name} +${fmt.n(Math.abs(a - b), 0)} counted pts so far` };
  },
  // playoff + title odds at the trade vs now, per side, with a small playoff sparkline
  vzTradeOdds(tr) {
    const o = tr.odds_series;
    if (!o || o.mps.length < 2) return [];
    const i0 = Math.max(0, o.mps.indexOf(o.trade_mp)), n = o.mps.length - 1;
    return tr.teams.map((s, si) => {
      const t = o.teams[s.team_id];
      if (!t) return null;
      const row = (label, a) => { const d = a[n] - a[i0]; return { label, from: fmt.pct(a[i0], 0), to: fmt.pct(a[n], 0), d, dTxt: `${d >= 0 ? '+' : '−'}${Math.abs(Math.round(d * 100))}`, tone: this.signTone(d, 0.02) }; };
      return { s, color: this.tradeColor(si), spark: this.vzSpark(t.playoff, 100, 30, 3), rows: [row('Playoffs', t.playoff), row('Title', t.title)],
        from: `Wk ${o.mps[i0]}`, to: `Wk ${o.mps[n]}` };
    }).filter(Boolean);
  },
};
