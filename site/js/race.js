/* Playoff race page: key insight cards and the title odds board, built from odds.json + odds_history.json.
   Everything here is shareable through window.Share (share.js). */

const RACE_DARK = { ink: '#f0efec', ink2: '#c3c2b7', muted: '#9a988f', grid: '#2c2c2a', axis: '#383835', surface: '#1a1a19',
  s: [null, '#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'] };
const RACE_KEYS = { playoff: 'Playoff', bye: 'Bye', title: 'Title' };
const raceImgCache = new Map();
// logos drawn into a canvas chart must load with CORS so the share image can be exported
function raceLoadImg(url) {
  if (!raceImgCache.has(url)) {
    raceImgCache.set(url, new Promise((ok) => {
      const i = new Image(); i.crossOrigin = 'anonymous';
      i.onload = () => ok(i); i.onerror = () => ok(null); i.src = url;
    }));
  }
  return raceImgCache.get(url);
}

window.Race = {
  raceKey: 'playoff', raceFocus: null, raceChartImg: null,
  get raceOk() { return !!this.odds?.teams?.length; },
  get raceSeason() { return this.odds?.season; },
  // during a bye the odds don't move, so movers compare against the week before the last results
  get raceBye() { return !!this.odds && this.odds.stakes_mp && this.odds.stakes_mp !== this.odds.mp; },
  get raceWeekTxt() { return this.odds ? `Week ${this.odds.mp}${this.raceBye ? ' (bye)' : ''}` : ''; },
  get raceRefWeek() { return this.odds ? this.odds.mp - (this.raceBye ? 2 : 1) : null; },
  get raceMoveTxt() { return this.raceBye ? `in week ${this.odds.mp - 1}` : `since week ${this.raceRefWeek}`; },
  raceName(tid) { return this.oddsFor(tid)?.name || this.tname(tid, this.raceSeason); },
  raceLogo(tid) { return this.logoOf(tid, this.raceSeason); },
  raceColor(tid) { return this.teamColor(tid, this.raceSeason); },
  raceRec(tid) { const r = this.oddsFor(tid); return r ? `${r.w}–${r.l}` : ''; },
  // change in a team's odds (0-1) since the reference week; null without history
  raceDelta(tid, key) {
    const h = this.oddsSeries(tid, this.raceSeason), r = this.oddsFor(tid);
    if (!h || !r) return null;
    const i = h.after.findIndex((w) => w === this.raceRefWeek);
    return i >= 0 ? r[key] - h[key][i] : null;
  },
  racePts(d) { if (d == null) return ''; const v = Math.round(d * 100); return (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v); },
  raceArrow(d) {
    if (d == null || Math.abs(d) < 0.005) return { txt: '–', style: 'color: var(--muted)' };
    return { txt: (d > 0 ? '▲ ' : '▼ ') + Math.abs(Math.round(d * 100)), style: `color: var(${d > 0 ? '--good' : '--bad'})` };
  },

  // ---------- title board
  get raceBoard() {
    if (!this.raceOk) return [];
    return memo('raceBoard', [this.odds, this.oddsHistory, this.seasons[this.raceSeason]], () => [...this.odds.teams].sort((a, b) => b.title - a.title || b.playoff - a.playoff).map((r, i) => ({
      ...r, rank: i + 1, tier: r.title >= 0.15 ? 'Contenders' : r.title >= 0.05 ? 'In the hunt' : 'Long shots',
      dTitle: this.raceDelta(r.team_id, 'title'), dPlayoff: this.raceDelta(r.team_id, 'playoff'),
    })));
  },
  get raceBoardMax() { return this.raceBoard[0]?.title || 1; },
  get raceTiers() {
    return memo('raceTiers', [this.raceBoard], () => this._raceTiers());
  },
  _raceTiers() {
    const out = [];
    this.raceBoard.forEach((r) => {
      const last = out[out.length - 1];
      if (last && last.name === r.tier) last.rows.push(r); else out.push({ name: r.tier, rows: [r] });
    });
    return out;
  },
  get raceTierNote() {
    return { Contenders: '15%+ to win it all', 'In the hunt': '5–15%', 'Long shots': 'under 5%' };
  },

  // ---------- key insights: [{id, kicker, head, big, bigSub, body, teams, tone}]
  get raceInsights() {
    if (!this.raceOk) return [];
    return memo('raceInsights', [this.odds, this.oddsHistory, this.seasons[this.raceSeason]], () => this._raceInsights());
  },
  _raceInsights() {
    const o = this.odds, T = o.teams, pct = (p) => this.oddsPct(p), nm = (t) => this.raceName(t);
    const out = [];

    // title favorite
    const fav = [...T].sort((a, b) => b.title - a.title)[0];
    const n2 = [...T].sort((a, b) => b.title - a.title)[1];
    out.push({ id: 'favorite', kicker: 'Title favorite', head: nm(fav.team_id), big: pct(fav.title), bigSub: 'to win the title',
      body: `Wins it all in about 1 of every ${Math.max(1, Math.round(1 / fav.title))} simulated seasons. Playoffs ${pct(fav.playoff)}, bye ${pct(fav.bye)}.`
        + (n2 && fav.title - n2.title < 0.03 ? ` Barely ahead of ${nm(n2.team_id)} (${pct(n2.title)}).` : ''),
      teams: [fav.team_id], tone: 'accent' });

    // movers (playoff odds) since the reference week
    const mv = T.map((r) => ({ r, d: this.raceDelta(r.team_id, 'playoff'), dt: this.raceDelta(r.team_id, 'title') })).filter((x) => x.d != null);
    if (mv.length) {
      const up = [...mv].sort((a, b) => b.d - a.d)[0], dn = [...mv].sort((a, b) => a.d - b.d)[0];
      const prev = (x) => x.r.playoff - x.d;
      if (up.d >= 0.01) out.push({ id: 'riser', kicker: `Biggest riser ${this.raceMoveTxt}`, head: nm(up.r.team_id), big: `▲ ${Math.round(up.d * 100)}`, bigSub: 'pts of playoff odds',
        body: `Playoff odds went from ${pct(prev(up))} to ${pct(up.r.playoff)}. Title odds ${this.racePts(up.dt)} pts to ${pct(up.r.title)}.`,
        teams: [up.r.team_id], tone: 'up' });
      if (dn.d <= -0.01) out.push({ id: 'faller', kicker: `Biggest drop ${this.raceMoveTxt}`, head: nm(dn.r.team_id), big: `▼ ${Math.round(-dn.d * 100)}`, bigSub: 'pts of playoff odds',
        body: `Playoff odds went from ${pct(prev(dn))} to ${pct(dn.r.playoff)}. Title odds ${this.racePts(dn.dt)} pts to ${pct(dn.r.title)}.`,
        teams: [dn.r.team_id], tone: 'down' });
    }

    // game of the week: the stakes-week game that moves the league's odds the most
    const g = (o.games || [])[0];
    if (g) {
      const side = (tid) => { const s = this.oddsFor(tid)?.stakes; return s && s.playoff_w != null ? `${nm(tid)}: ${pct(s.playoff_w)} with a win, ${pct(s.playoff_l)} with a loss.` : ''; };
      out.push({ id: 'game', kicker: `Game of the week · week ${o.stakes_mp || o.mp}`, head: `${nm(g.a)} vs ${nm(g.b)}`,
        big: `${Math.round(g.lev_playoff * 100)}`, bigSub: 'pts of playoff odds on the line',
        body: `The result moves the whole league's playoff odds by ${Math.round(g.lev_playoff * 100)} pts combined (title odds ${Math.round(g.lev_title * 100)}). ${side(g.a)} ${side(g.b)}`.trim(),
        teams: [g.a, g.b], tone: 'accent', vs: Math.round(g.p_a * 100) });
    }

    // bubble / clinch watch
    const done = T.filter((r) => r.clinched_playoffs || r.eliminated);
    const bub = [...T].filter((r) => !r.clinched_playoffs && !r.eliminated && r.playoff > 0.05 && r.playoff < 0.9).sort((a, b) => b.playoff - a.playoff);
    if (bub.length) {
      const spots = Math.max(1, o.n_playoff - T.filter((r) => r.clinched_playoffs || r.playoff >= 0.9).length);
      out.push({ id: 'bubble', kicker: `On the bubble · ${o.n_playoff} of ${T.length} make it`, head: 'The fight for the last spots',
        big: `${bub.length} for ${spots}`, bigSub: `teams for ${spots === 1 ? 'one open spot' : 'the open spots'}`,
        body: bub.map((r) => `${nm(r.team_id)} ${pct(r.playoff)}`).join(', ') + '.'
          + (done.length ? ` Already settled: ${done.map((r) => `${nm(r.team_id)} (${r.clinched_playoffs ? 'clinched' : 'eliminated'})`).join(', ')}.` : ''),
        teams: bub.map((r) => r.team_id), tone: 'neutral' });
    }

    // remaining schedule strength
    const sc = T.filter((r) => r.sos != null);
    if (sc.length > 1) {
      const hard = [...sc].sort((a, b) => b.sos - a.sos)[0], easy = [...sc].sort((a, b) => a.sos - b.sos)[0];
      const f = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
      out.push({ id: 'schedule', kicker: `Schedule · ${hard.weeks_left} weeks left`, head: `${nm(hard.team_id)} has the toughest road`,
        big: f(hard.sos), bigSub: 'opponent pts/week vs average',
        body: `Remaining opponents project ${f(hard.sos)} pts a week above the league average. Easiest road: ${nm(easy.team_id)} (${f(easy.sos)}).`,
        teams: [hard.team_id, easy.team_id], tone: 'neutral' });
    }
    return out;
  },
  // This week home: standings by seed with playoff/title odds, plus a two-line race snapshot
  get glanceRows() {
    if (!this.raceOk) return [];
    return memo('glanceRows', [this.odds, this.oddsHistory, this.seasons[this.raceSeason]], () => {
      const S = this.seasons[this.raceSeason]?.teams || [], seed = (tid) => S.find((t) => t.team_id === tid)?.seed ?? 99;
      return [...this.odds.teams].sort((a, b) => seed(a.team_id) - seed(b.team_id) || b.w - a.w)
        .map((r, i) => ({ ...r, seed: i + 1, dPlayoff: this.raceDelta(r.team_id, 'playoff'), line: i + 1 === this.odds.n_playoff }));
    });
  },
  get glanceNotes() {
    return ['riser', 'faller', 'game', 'bubble'].map((id) => this.raceInsight(id)).filter(Boolean).slice(0, 3)
      .map((x) => ({ id: x.id, kicker: x.kicker, txt: x.id === 'game' ? `${x.head}: ${x.big} pts of playoff odds on the line.` : x.id === 'bubble' ? x.body.split('.')[0] + '.' : `${x.head}, ${x.body.charAt(0).toLowerCase()}${x.body.slice(1).split('.')[0]}.`, tone: x.tone }));
  },
  raceInsight(id) { return this.raceInsights.find((x) => x.id === id) || null; },
  raceToneStyle(tone) {
    const c = tone === 'up' ? '--good' : tone === 'down' ? '--bad' : tone === 'accent' ? '--s1' : '--ink2';
    return `color: var(${c})`;
  },

  // ---------- odds race chart (Stage 2)
  get raceKeys() { return RACE_KEYS; },
  get raceKeyLabel() { return RACE_KEYS[this.raceKey]; },
  // per team: [[week, odds], ...] from odds_history, ending at the current odds
  raceLines(key = this.raceKey) {
    if (!this.raceOk) return [];
    return memo(`raceLines-${key}`, [this.odds, this.oddsHistory], () => this._raceLines(key));
  },
  get raceLegend() {
    const L = this.raceLines();
    return memo('raceLegend', [L], () => [...L].sort((a, b) => b.last - a.last));
  },
  _raceLines(key) {
    const mp = this.odds.mp;
    return this.odds.teams.map((r) => {
      const h = this.oddsSeries(r.team_id, this.raceSeason);
      const pts = h ? h.after.map((w, i) => [w, h[key][i]]).filter(([w]) => w <= mp) : [];
      if (pts.length && pts[pts.length - 1][0] === mp) pts[pts.length - 1] = [mp, r[key]]; else pts.push([mp, r[key]]);
      return { tid: r.team_id, name: r.name, pts, last: r[key] };
    });
  },
  raceToggleFocus(tid) { this.raceFocus = this.raceFocus === tid ? null : tid; },
  raceHot(tid) { return this.raceFocus != null ? this.raceFocus === tid : this.isMine(tid, this.raceSeason); },
  // opts: { share, width, height, imgs: {tid: HTMLImageElement} }; page charts are a fixed 360px tall
  raceChartOption(opts = {}) {
    void this.themeTick;
    const share = !!opts.share, key = this.raceKey, lines = this.raceLines(key);
    if (!lines.length) return null;
    const P = share ? RACE_DARK : { ink: TOK('--ink'), ink2: TOK('--ink2'), muted: TOK('--muted'), grid: TOK('--grid'), axis: TOK('--axis'), surface: TOK('--surface') };
    const color = (tid) => {
      if (!share) return this.swColor(tid, this.raceSeason);
      const slot = this.profile(this.team(tid, this.raceSeason)?.owner_id).color_slot;
      return RACE_DARK.s[slot] || RACE_DARK.muted;
    };
    const k = share ? 2.4 : 1;  // scale for the 1080-wide image
    const H = opts.height || 360, grid = { left: 44 * k, right: 96 * k, top: 14 * k, bottom: 30 * k };
    const weeks = [...new Set(lines.flatMap((l) => l.pts.map((p) => p[0])))].sort((a, b) => a - b);
    const maxV = key === 'title' ? Math.min(1, Math.ceil(Math.max(...lines.flatMap((l) => l.pts.map((p) => p[1]))) * 10 + 0.5) / 10) : 1;
    // spread the end labels so logos never overlap: pixel offsets from each line's last point
    const plotH = H - grid.top - grid.bottom, gap = 22 * k;
    const ends = lines.map((l) => ({ tid: l.tid, y: (1 - l.last / maxV) * plotH })).sort((a, b) => a.y - b.y);
    const adj = ends.map((e) => e.y);
    for (let i = 1; i < adj.length; i++) adj[i] = Math.max(adj[i], adj[i - 1] + gap);
    const over = adj[adj.length - 1] - plotH - 8 * k;
    if (over > 0) for (let i = adj.length - 1; i >= 0; i--) { adj[i] -= over; if (i && adj[i - 1] + gap > adj[i]) adj[i - 1] = adj[i] - gap; else break; }
    const offY = Object.fromEntries(ends.map((e, i) => [e.tid, adj[i] - e.y]));
    const wl = (w) => (w === this.odds.mp ? 'Now' : w === 0 ? 'Start' : `Wk ${w}`);
    const hasFocus = lines.some((l) => this.raceHot(l.tid));
    const series = lines.map((l) => {
      const c = color(l.tid), hot = this.raceHot(l.tid), dim = hasFocus && !hot;
      const img = opts.imgs ? opts.imgs[l.tid] : this.raceLogo(l.tid);
      return {
        type: 'line', name: l.name, id: String(l.tid), data: l.pts.map(([w, v]) => [weeks.indexOf(w), v]),
        smooth: 0.3, smoothMonotone: 'x', symbol: 'circle', symbolSize: (hot ? 7 : 5) * k, showSymbol: weeks.length <= 20, z: hot ? 5 : 2,
        lineStyle: { width: (hot ? 4.5 : 2.4) * k, color: c, opacity: dim ? 0.22 : 1 },
        itemStyle: { color: c, borderColor: P.surface, borderWidth: 1.5 * k, opacity: dim ? 0.22 : 1 },
        emphasis: { focus: 'series', lineStyle: { width: 4.5 * k } },
        blur: { lineStyle: { opacity: 0.15 }, itemStyle: { opacity: 0.15 } },
        endLabel: {
          show: true, offset: [6 * k, offY[l.tid] || 0], opacity: dim ? 0.45 : 1,
          formatter: () => `{logo|}{v|${this.oddsPct(l.last)}}`,
          rich: {
            logo: { width: 18 * k, height: 18 * k, borderRadius: 4 * k, backgroundColor: img ? { image: img } : c },
            v: { color: hot || !hasFocus ? P.ink : P.muted, fontSize: 12 * k, fontWeight: 800, padding: [0, 0, 0, 5 * k] },
          },
        },
      };
    });
    return {
      animation: !share, textStyle: { fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', color: P.ink2 },
      grid: { ...grid, containLabel: false },
      tooltip: share ? { show: false } : { ...base().tooltip, trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: P.axis } },
        formatter: (ps) => {
          const w = weeks[ps[0].dataIndex];
          const rows = ps.filter((p) => p.value).sort((a, b) => b.value[1] - a.value[1]);
          return `<b>${w === this.odds.mp ? 'Now' : w === 0 ? 'Before week 1' : 'After week ' + w} · ${RACE_KEYS[key]} odds</b>`
            + rows.map((p) => `<div style="display:flex;justify-content:space-between;gap:14px${this.raceHot(+p.seriesId) ? ';font-weight:800' : ''}"><span>${p.marker}${esc(p.seriesName)}</span><span>${this.oddsPct(p.value[1])}</span></div>`).join('');
        } },
      xAxis: { type: 'category', data: weeks.map(wl), boundaryGap: false, axisLine: { lineStyle: { color: P.axis } }, axisTick: { show: false },
        axisLabel: { color: P.muted, fontSize: 11 * k, margin: 10 * k, hideOverlap: true } },
      yAxis: { type: 'value', min: 0, max: maxV, interval: key === 'title' ? (maxV > 0.4 ? 0.1 : 0.05) : 0.25,
        splitLine: { lineStyle: { color: P.grid, width: k } },
        axisLabel: { color: P.muted, fontSize: 11 * k, formatter: (v) => Math.round(v * 100) + '%' } },
      series,
    };
  },
  async racePrep(fmt) { this.raceChartImg = await this.raceChartImage(fmt); },
  raceChart() {
    const o = this.raceChartOption();
    if (!o) return null;
    const weeks = this.raceChartWeeks();
    const i = weeks.indexOf(this.ywWeek);
    if (i >= 0) o.series[0].markLine = { silent: true, symbol: 'none', animation: false, label: { show: false }, lineStyle: { color: TOK('--ink'), width: 1.5, type: 'solid', opacity: 0.6 }, data: [{ xAxis: i }] };
    return { option: o, pick: (n) => { if (this.ywWeekList.length && weeks[n] != null) this.ywPickWeek(weeks[n]); } };
  },
  raceChartWeeks() { return [...new Set(this.raceLines().flatMap((l) => l.pts.map((p) => p[0])))].sort((a, b) => a - b); },
  // renders the chart to a PNG data URL at share size (canvas, dark palette, CORS-loaded logos)
  async raceChartImage(fmt) {
    const W = 952, H = fmt === 'story' ? 1080 : 700;
    const imgs = {};
    await Promise.all(this.odds.teams.map(async (r) => { imgs[r.team_id] = await raceLoadImg(new URL(this.raceLogo(r.team_id), location.href).href); }));
    const div = document.createElement('div');
    div.style.cssText = `position:fixed;left:-30000px;top:0;width:${W}px;height:${H}px`;
    document.body.appendChild(div);
    const ch = echarts.init(div, null, { renderer: 'canvas', width: W, height: H, devicePixelRatio: 1 });
    try {
      ch.setOption(this.raceChartOption({ share: true, height: H, imgs }));
      return ch.getDataURL({ type: 'png', pixelRatio: 1, backgroundColor: 'transparent' });
    } finally { ch.dispose(); div.remove(); }
  },

  // ---------- projected bracket (Stage 3): seeds by expected seed from the seed-odds grid; no reseeding
  get raceSeeds() {
    if (!this.raceOk) return [];
    return memo('raceSeeds', [this.odds], () => this._raceSeeds());
  },
  _raceSeeds() {
    const es = (r) => r.seeds.reduce((a, p, i) => a + p * (i + 1), 0);
    return [...this.odds.teams].sort((a, b) => es(a) - es(b) || b.playoff - a.playoff)
      .map((r, i) => ({ ...r, seed: i + 1, pSeed: r.seeds[i] || 0 }));
  },
  raceSlot(r, o = {}) {
    return { kind: 'team', tid: r.team_id, seed: r.seed, name: r.name, sub: o.sub ?? `${this.oddsPct(r.pSeed)} to finish ${fmt.ord(r.seed)}`,
      right: o.right ?? this.oddsPct(r.title), rightSub: o.rightSub ?? 'title', faded: !!o.faded };
  },
  raceTbd(label, rs) { return { kind: 'tbd', label, tids: rs.map((r) => r.team_id), sub: rs.map((r) => `#${r.seed} ${r.name}`).join(' or ') }; },
  get raceBracket() {
    return memo('raceBracket', [this.raceSeeds, this.seasons[this.raceSeason]], () => this._raceBracket());
  },
  _raceBracket() {
    const S = this.raceSeeds;
    if (S.length < 6 || (this.odds.n_playoff || 6) < 6) return null;
    const s = (k) => S[k - 1];
    const fav = (rs, key) => [...rs].sort((a, b) => b[key] - a[key])[0];
    const top = fav([s(1), s(4), s(5)], 'final'), bot = fav([s(2), s(3), s(6)], 'final');
    const champ = fav(S.slice(0, 6), 'title');
    return {
      cols: [
        { name: 'Quarterfinals', boxes: [
          { label: 'Bye', slots: [this.raceSlot(s(1))] },
          { label: '4 vs 5', slots: [this.raceSlot(s(4)), this.raceSlot(s(5))] },
          { label: 'Bye', slots: [this.raceSlot(s(2))] },
          { label: '3 vs 6', slots: [this.raceSlot(s(3)), this.raceSlot(s(6))] },
        ] },
        { name: 'Semifinals', boxes: [
          { label: '1 vs 4/5 winner', slots: [this.raceSlot(s(1), { sub: `Final ${this.oddsPct(s(1).final)}` }), this.raceTbd('4/5 winner', [s(4), s(5)])] },
          { label: '2 vs 3/6 winner', slots: [this.raceSlot(s(2), { sub: `Final ${this.oddsPct(s(2).final)}` }), this.raceTbd('3/6 winner', [s(3), s(6)])] },
        ] },
        { name: 'Final', boxes: [
          { label: 'Likeliest final', slots: [this.raceSlot(top, { sub: `Reaches final ${this.oddsPct(top.final)}` }), this.raceSlot(bot, { sub: `Reaches final ${this.oddsPct(bot.final)}` })] },
          { label: 'Title favorite', champ: true, slots: [this.raceSlot(champ, { sub: `Seed #${champ.seed} · playoffs ${this.oddsPct(champ.playoff)}` })] },
        ] },
      ],
      outside: S.slice(6).map((r) => this.raceSlot(r, { right: this.oddsPct(r.playoff, r.clinched_playoffs, r.eliminated), rightSub: 'playoffs', faded: true })),
    };
  },
};
