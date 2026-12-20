/* Share as image: renders a fixed-size branded frame (#share-frame in index.html) to a PNG with html-to-image,
   then offers Download and, where the phone supports sharing files, the native share sheet.
   Formats: Post 1080x1350, Story 1080x1920. Usage: shareStart({ kind: 'board' | 'insight' | 'insights', id, title, slug }). */

const SHARE_LIB = 'https://cdn.jsdelivr.net/npm/html-to-image@1.11.13/dist/html-to-image.js';
const SHARE_DIMS = { post: [1080, 1350], story: [1080, 1920] };
let shareLibP = null, shareNativeOk = null;
// warm the renderer while the browser is idle, so the first Share opens fast
function preloadShareLib() {
  const go = () => loadShareLib().catch(() => {});
  if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 4000 }); else setTimeout(go, 1500);
}
function loadShareLib() {
  if (window.htmlToImage) return Promise.resolve();
  shareLibP = shareLibP || new Promise((ok, bad) => {
    const s = document.createElement('script');
    s.src = SHARE_LIB; s.onload = ok; s.onerror = () => { shareLibP = null; bad(new Error('Could not load the image renderer')); };
    document.head.appendChild(s);
  });
  return shareLibP;
}

// images must load with CORS or html-to-image fails the whole render: test each once, swap blocked ones for the silhouette
const shareCors = new Map();
function shareImgOk(u) {
  if (!u || u.startsWith('data:') || new URL(u, location.href).origin === location.origin) return Promise.resolve(true);
  if (!shareCors.has(u)) shareCors.set(u, new Promise((r) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => r(true); i.onerror = () => r(false); i.src = u; }));
  return shareCors.get(u);
}

window.Share = {
  share: null, shareFmt: 'post', shareBusy: false, shareImg: null, shareBlob: null, shareErr: '', shareSeq: 0,

  get shareDims() { return SHARE_DIMS[this.shareFmt] || SHARE_DIMS.post; },
  get shareFile() {
    const s = this.share; if (!s) return 'share.png';
    const wk = !s.head && this.odds?.mp ? `-wk${this.odds.mp}` : '';
    return `${s.page || 'playoff-race'}${wk}-${s.slug || s.kind}-${this.shareFmt}.png`;
  },
  get shareCanNative() {
    if (shareNativeOk === null) {
      try { shareNativeOk = !!navigator.canShare && navigator.canShare({ files: [new File([new Blob()], 'x.png', { type: 'image/png' })] }); } catch (e) { shareNativeOk = false; }
    }
    return shareNativeOk;
  },
  shareStart(s) {
    this.share = s; this.shareImg = null; this.shareBlob = null; this.shareErr = '';
    this.shareRender();
  },
  // ---------- league tables -> ranked-rows / grid images (kind 'rows' | 'grid'); rows are a snapshot, so the image never changes under the sheet
  shareLeague(which) {
    const tone = (t) => (t === 'good' ? 'var(--good)' : t === 'bad' ? 'var(--bad)' : 'var(--ink)');
    const pill = (txt, bg, color) => ({ txt, style: `background: ${bg || 'var(--wash)'}; color: ${color || 'var(--ink2)'}` });
    const row = (r, season, o) => {  // o.ctx (points in wins) leads the sub-line: rows are too tight for a line under the value
      const x = { key: r.team_id, rank: r.rank, logo: this.logoOf(r.team_id, season), name: r.name || this.team(r.team_id, season)?.name || '', mine: this.isMine(r.team_id, season),
        sub: r.sub || '', pills: [], segs: [], marks: [], mid: false, txt: r.txt, color: tone(r.tone), ...o };
      if (x.ctx == null && r.ctxK) x.ctx = r.ctxK === 'tot' ? this.totWins(r.ctxV, r.ctxS, true) : r.ctxK === 'wk' ? this.wkWins(r.ctxV, r.ctxS, true) : this.ctxLabel(r);
      if (x.ctx) x.sub = [x.ctx.replace(' wins a season', ' wins/season'), x.sub].filter(Boolean).join(' · ');
      return x;
    };
    const S = this.season, sl = (s) => `${fmt.seasonLabel(s)} season`, hs = this.hSeason;
    // a "moment" row (a matchup or a player): team logo (or headshot) with a small badge (opponent / team), no bar
    const moment = (m) => ({ key: `${m.rank}-${m.tid ?? m.name}`, rank: m.rank, logo: m.logo || this.logoOf(m.tid, m.season), badge: m.badge || (m.opp != null ? this.logoOf(m.opp, m.season) : null),
      name: m.name || this.tname(m.tid, m.season), mine: m.tid != null && this.isMine(m.tid, m.season), nt: true,
      sub: [m.ctx ? m.ctx.replace(' wins', ' W') : '', m.sub].filter(Boolean).join(' · '),
      pills: m.pill ? [pill(m.pill[0], `color-mix(in srgb, var(--${m.pill[1]}) 18%, transparent)`, `var(--${m.pill[1]})`)] : [],
      segs: [], marks: [], txt: m.txt, color: m.color || 'var(--ink)' });
    // a page heat grid ({ mps, rows: [{ team_id, name, cells: [{ mp, txt, style }], sum }] }) as a share grid;
    // past 18 columns the oldest weeks drop off so cells stay readable
    const heat = (G, season, endLabel, max = 18) => { const k = Math.max(0, G.mps.length - max);
      return { dense: G.mps.length - k > 10, endLabel, trimmed: k,
        cols: G.mps.slice(k).map((mp) => ({ id: mp, label: mp === G.cur ? `${mp}*` : String(mp) })),
        rows: G.rows.map((r) => ({ id: r.team_id, logo: this.logoOf(r.team_id, season), name: r.name || this.team(r.team_id, season)?.name || '', end: r.sum,
          cells: r.cells.slice(k).map((c) => ({ id: c.mp, txt: c.txt, style: c.style })) })) }; };
    let o;
    if (which === 'wins') {
      o = { head: 'Actual vs expected wins', sub: `${sl(S)} · dot = actual, ring = what the scores earned`, note: this.tk('wins'),
        rows: this.vzWins.map((r) => row(r, S, { txt: fmt.rec(r), color: 'var(--ink)', sub: `scores earned ${fmt.n(r.exp_w, 1)} W`,
          pills: [pill(`${r.txt} luck`, `color-mix(in srgb, ${tone(r.tone)} 18%, transparent)`, tone(r.tone))],
          segs: [r.seg], marks: [{ cls: 'dot', style: r.act }, { cls: 'ring', style: r.exp }] })) };
    } else if (which === 'luck') {
      o = { head: 'Luck leaderboard', sub: `${sl(S)} · wins above or below what the scores earned`, note: this.tk('luck'),
        rows: this.vzLuck.map((r) => row(r, S, { segs: [r.bar], mid: true })) };
    } else if (which === 'power') {
      const k = this.pwKey, ps = this.powerData?.season, po = this.pwView === 'playoff';
      o = { head: po ? 'Playoff-week power' : 'Power rankings', note: po ? '' : this.tk('power'),
        sub: `${sl(ps)} · ` + (po ? 'expected pts per playoff week · shaded = upside' : 'who wins from here: pts/wk over the next 4 weeks vs average'),
        key: po ? null : [...this.pwParts.map((p) => [p[1], p[2]]), ['centre = average', 'var(--muted)']],
        rows: this.pwRows.map((r) => { const t = r.t, mv = this.pwMove(t), g = t.grades[k];
          return row({ ...t, rank: r.rank, txt: r.txt + (po ? '' : '/wk'), tone: r.tone }, ps, { mid: !po,
            ctx: po ? this.wkWinTxt(r.edge, ps) + ' vs avg' : this.wkWins(r.edge, ps, true),
            sub: `${this.pwRec(t)} · title ${this.pwPct(t.title)}` + (mv ? ` · ${mv > 0 ? '▲' : '▼'}${Math.abs(mv)}` : ''),
            pills: g ? [pill(`Grade ${g}`, `color-mix(in srgb, ${this.drGradeColor(g)} 20%, transparent)`, this.drGradeColor(g))] : [],
            segs: r.segs.map((sg) => sg.style + '; border-radius: 3px'), marks: r.marks.map((m) => ({ cls: 'tick', style: m.style })) }); }) };
    } else if (which === 'health') {
      const hs = this.hSeason, bad = (p) => `color-mix(in srgb, var(--bad) ${p}%, var(--surface))`;
      o = { head: 'Health vs normal', sub: `${sl(hs)} · points a week vs a normal injury load`, note: this.tk('health'),
        key: [['Long injuries', bad(78)], ['After a drop', bad(55)], ['Short', bad(35)], ['Normal', 'var(--ink)']],
        rows: this.vzHealth.map((r) => row(r, hs, { ctx: this.wkWins(r.vs, hs, true), sub: `lost ${fmt.n(r.cost_w, 0)}/wk vs ${fmt.n(r.normal_w, 0)} normal`,
          pills: r.pct != null ? [pill(`Healthier than ${Math.round(r.pct * 100)}%`, this.pctTone(r.pct).bg, this.pctTone(r.pct).color)] : [],
          segs: [`${r.long}; background: ${bad(78)}`, `${r.ghost}; background: ${bad(55)}`, `${r.short}; background: ${bad(35)}`],
          marks: [{ cls: 'tick', style: r.norm }] })) };
    } else if (which === 'decisions') {
      o = { head: 'Coaching vs decisions', sub: `${sl(S)} · decisions in pts a week vs league average`, note: this.tk('decisions'),
        key: [...this.vzDecKeys.map((k) => [k[1], k[2]]), ['centre = average', 'var(--muted)']],
        rows: this.vzDecisions.map((r) => row(r, S, { mid: true, ctx: this.wkWins(r.net, S, true), segs: r.segs.map((g) => g.style + '; border-radius: 3px'),
          pills: [r.effTxt && pill(r.effTxt, r.effTone.bg, r.effTone.color), r.decTxt && pill(r.decTxt, r.decTone.bg, r.decTone.color)].filter(Boolean) })) };
    } else if (which === 'difficulty') {
      o = { head: 'Decisions vs difficulty', sub: `${sl(S)} · pts a week vs a typical manager in the same spots`, note: this.tk('difficulty'),
        key: [...this.vzDifKeys.map((k) => [k[1], k[2]]), ['centre = typical manager', 'var(--muted)']],
        rows: this.vzDifficulty.map((r) => row(r, S, { mid: true, ctx: this.wkWins(r.net, S, true), segs: r.segs.map((g) => g.style + '; border-radius: 3px'),
          sub: `typical loses ${fmt.n(r.dif, 0)}/wk`,
          pills: r.level ? [pill(r.level.txt, r.level.bg, r.level.color)] : [] })) };
    } else if (which === 'draft') {
      o = { head: 'Draft grades', sub: `${sl(S)} · pts vs a typical pick at the same slot, by round`, note: this.tk('draft'),
        key: [['Rounds 1-3', '#e6e9ed'], ['Rounds 4-7', '#8d96a0'], ['Rounds 8+', '#48515b'], ['centre = typical pick', 'var(--muted)']],
        rows: this.vzDraft.map((r) => row(r, S, { mid: true, segs: r.segs.map((g) => g.style.replace('var(--k1)', '#e6e9ed').replace('var(--k3)', '#8d96a0').replace('var(--k5)', '#48515b') + '; border-radius: 3px') })) };
    } else if (which === 'waivers') {
      o = { head: 'Waiver leaders', sub: `${sl(S)} · pickup points above replacement vs league average`,
        rows: this.vzWaivers.map((r) => row(r, S, { segs: [r.bar.replace('var(--data-2)', 'var(--muted)')], mid: true })) };
    } else if (which === 'hweeks') {  // League › Health: points lost to missed games, week by week
      const G = this.vzHealthWeeks; if (!G) return;
      o = { kind: 'grid', head: 'Injuries, week by week', sub: `${sl(hs)} · points lost to missed games · green = healthier than normal for that roster`
          + (G.cur ? ` · *week ${G.cur} so far, ${this.thruTxt(G.thru)}` : ''),
        note: this.tk('hweeks'), grid: heat(G, hs, 'Per wk') };
    } else if (which === 'hthis') {  // League › Health: this week so far + rest of week
      const T = this.hThisWeek; if (!T) return;
      o = { head: `Injuries, week ${T.mp}`, sub: `${sl(hs)} · so far (${this.thruTxt(T.thru)}) + expected rest of week · vs a normal injury load`,
        key: [['So far', 'color-mix(in srgb, var(--bad) 78%, var(--surface))'], ['Rest of week (expected)', 'color-mix(in srgb, var(--bad) 32%, var(--surface))'], ['Normal', 'var(--ink)']],
        rows: T.rows.map((r) => row(r, hs, { txt: r.txt, color: tone(r.tone), sub: [`lost ${fmt.n(r.soCost, 0)} + ~${fmt.n(r.restCost, 0)} more`, r.vsTxt].filter(Boolean).join(' · '),
          segs: [`${r.a}; background: color-mix(in srgb, var(--bad) 78%, var(--surface))`, `${r.b}; background: color-mix(in srgb, var(--bad) 32%, var(--surface))`],
          marks: [{ cls: 'tick', style: r.norm }] })) };
    } else if (which === 'cweeks') {  // League › Coaching: coaching % or unused cap games, week by week
      const G = this.vzWeekGrid; if (!G) return;
      const mode = this.vzGridMode, eff = mode === 'eff', pr = mode === 'proc';
      o = { kind: 'grid', head: pr ? 'Process, week by week' : eff ? 'Coaching, week by week' : 'Unused games, week by week',
        sub: `${sl(S)} · ` + (pr ? 'lineup calls on projections known at the time · 50 = typical team-week' : eff ? 'share of the best possible lineup each team captured · greener = better' : 'cap games left unused · red = games given away')
          + (G.cur ? ` · *week ${G.cur} so far, ${G.thru}` + (mode === 'unused' ? ' (games left to play)' : '') : ''),
        note: this.tk(pr ? 'proc' : eff ? 'eff' : 'unused'), grid: heat(G, S, G.sumLabel) };
    } else if (which === 'scores') {  // every team's score every week, shaded by where it ranked that week
      const G = this.vzScoreGrid; if (!G) return;
      o = { kind: 'grid', head: 'Every score, every week', sub: `${sl(S)} · shaded by rank that week · outlined = week's high`,
        note: this.tk('scoregrid'), grid: heat(G, S, 'Avg', 10) };
    } else if (which === 'luckfr') {  // franchises x seasons: wins above what the scores earned
      const G = this.vzLuckFranchise; if (!G) return;
      o = { kind: 'grid', head: 'Luck by franchise', sub: 'Wins above what the scores earned, every regular season · dashed = season in progress', note: this.tk('luckfr'), grid: G };
    } else if (which === 'badbeats') {  // Luck: highest-ranked scores that still lost
      const B = this.badBeats; if (!B.length) return;
      o = { head: 'Worst bad beats', sub: `${sl(S)} · the best scores that still lost`, note: this.tk('badbeats'),
        rows: B.map((w, i) => moment({ rank: i + 1, tid: w.team_id, opp: w.opp_id, season: S, txt: fmt.n(w.pts), color: 'var(--bad)',
          pill: [`${fmt.ord(w.rank)} of ${w.n_others + 1} that week`, 'bad'], sub: `lost ${fmt.n(w.pts)}–${fmt.n(w.opp_pts)} to ${this.tname(w.opp_id)} · week ${w.mp}` })) };
    } else if (which === 'upsets') {  // Luck: winners with the lowest pregame chance
      const U = this.upsets; if (!U.length) return;
      const wkRow = (u) => (this.S?.weeks || []).find((w) => w.mp === u.mp && w.team_id === u.team_id);
      o = { head: 'Biggest upsets', sub: `${sl(S)} · winners with the lowest chance before the week`, note: this.tk('upsets'),
        rows: U.map((u, i) => { const w = wkRow(u);
          return moment({ rank: i + 1, tid: u.team_id, opp: u.opp_id, season: S, txt: fmt.pct(u.p, 0), color: 'var(--good)', pill: ['pregame chance', 'good'],
            sub: `beat ${this.tname(u.opp_id)}` + (w ? ` ${fmt.n(w.pts)}–${fmt.n(w.opp_pts)}` : '') + ` · week ${u.mp}` }); }) };
    } else if (which === 'closses') {  // Coaching: losses the team's own best lineup would have won
      const C = this.coachingLosses.slice(0, 6); if (!C.length) return;
      o = { head: 'Coaching losses', sub: `${sl(S)} · losses their own best lineup would have won · value = points left on the bench`, note: this.tk('closses'),
        rows: C.map((w, i) => moment({ rank: i + 1, tid: w.team_id, opp: w.opp_id, season: S, txt: fmt.n(w.opt_pts - w.pts, 0), color: 'var(--bad)',
          pill: [`best lineup ${fmt.n(w.opt_pts)}`, 'good'],
          sub: `lost ${fmt.n(w.pts)}–${fmt.n(w.opp_pts)} to ${this.tname(w.opp_id)} · week ${w.mp}${w.playoff ? ' (playoffs)' : ''}` + ((w.missed_starts || [])[0] ? ` · benched ${w.missed_starts[0].name}` : '') })) };
    } else if (which === 'gotaway') {  // Draft & waivers: league-wide drops that went on to produce
      const G = Object.entries(this.DR?.got_away || {}).flatMap(([tid, L]) => L.map((g) => ({ ...g, from: +tid }))).sort((a, b) => b.par - a.par).slice(0, 6);
      if (!G.length) return;
      o = { head: 'Ones that got away', sub: `${sl(S)} · dropped players vs replacement since, any team`, note: this.tk('gotaway'),
        rows: G.map((g, i) => moment({ rank: i + 1, logo: this.headshot(g.player_id), badge: this.logoOf(g.from, S), name: g.name, txt: fmt.signed(g.par, 0),
          color: g.par > 0 ? 'var(--bad)' : 'var(--ink2)', ctx: this.totWins(g.par, S, true),
          sub: `dropped by ${this.drName(g.from)} ${fmt.date(g.dropped)} · ${fmt.n(g.fpg, 1)}/g since` + (g.now_team ? ` · now ${this.drName(g.now_team)}` : ' · free agent') })) };
    } else if (which === 'injuries') {  // Health: costliest long absences
      const I = this.hInjuries.slice(0, 6); if (!I.length) return;
      o = { head: 'Costliest injuries', sub: `${sl(hs)} · lineup points lost while he was out`, note: this.tk('injuries'),
        rows: I.map((x, i) => moment({ rank: i + 1, logo: this.headshot(x.id), badge: this.hLogo(x.team_id), name: x.name, txt: fmt.n(x.pts, 0), color: 'var(--bad)',
          ctx: this.totWins(-x.pts, hs, true), pill: x.ongoing ? ['still out', 'bad'] : null,
          sub: `${this.hName(x.team_id)} · ${x.games} games · week ${x.first_mp}${x.last_mp !== x.first_mp ? '–' + x.last_mp : ''}` })) };
    } else if (which === 'injweeks') {  // Health: losses injuries most likely decided
      const B = this.hBig.slice(0, 6); if (!B.length) return;
      o = { head: 'Biggest injury weeks', sub: `${sl(hs)} · losses with heavier injuries than the opponent · value = chance normal injuries flip it`, note: this.tk('injweeks'),
        rows: B.map((b, i) => moment({ rank: i + 1, logo: this.hLogo(b.team_id), badge: this.hLogo(b.opp_id), name: this.hName(b.team_id), txt: fmt.pct(b.p_flip, 0), color: 'var(--bad)',
          pill: b.would ? [b.would.replace('A win here would have meant ', 'cost: '), 'bad'] : null,
          sub: `lost ${fmt.n(b.pts, 0)}–${fmt.n(b.opp_pts, 0)} to ${this.hName(b.opp_id)} · ${b.head.toLowerCase()} · out: ${b.own.slice(0, 2).map((x) => x.name).join(', ')}` })) };
    } else if (which === 'oppluck') {  // Luck: opponents' scoring vs the league average each week
      const R = this.vzPa; if (!R.length) return;
      o = { head: 'Opponent luck', sub: `${sl(S)} · opponents' points a week vs the league average · red = kept running into hot teams`, note: this.tk('pa'),
        rows: R.map((r) => row(r, S, { segs: [r.bar], mid: true })) };
    } else if (which === 'swap') {  // Luck: record with every other team's schedule
      const R = this.vzSwap; if (!R.length) return;
      o = { head: 'Schedule swap', sub: `${sl(S)} · bar = worst to best record with any other team's schedule · tick = real record`, note: this.tk('swap'),
        rows: R.map((r, i) => row({ ...r, rank: i + 1, txt: `${r.own[0]}–${r.own[1]}`, tone: 'neutral' }, S, { color: 'var(--ink)',
          sub: `best ${r.best.r[0]}–${r.best.r[1]} with ${r.best.b.name}'s · worst ${r.worst.r[0]}–${r.worst.r[1]} with ${r.worst.b.name}'s`,
          pills: r.better ? [pill(`${r.better} of ${r.n} schedules better`, 'color-mix(in srgb, var(--bad) 18%, transparent)', 'var(--bad)')] : [pill('no schedule better', 'color-mix(in srgb, var(--good) 18%, transparent)', 'var(--good)')],
          segs: [r.range + '; background: color-mix(in srgb, var(--s1) 45%, transparent)'], marks: [{ cls: 'tick', style: r.mark }] })) };
    } else if (which === 'wanted') {  // Trades: players asked for most in offers
      const W = this.ofWanted.slice(0, 7); if (!W.length) return;
      const scope = this.ofSeason === 'all' ? 'All seasons' : sl(+this.ofSeason);
      o = { head: 'Most-wanted players', sub: `${scope} · asked for most in trade offers`, note: this.tk('wanted'),
        rows: W.map((w, i) => moment({ rank: i + 1, logo: this.headshot(w.pid), name: w.name, txt: `${w.n}×`, color: 'var(--ink)',
          pill: w.acc ? ['traded', 'good'] : [`${w.refused} refused`, 'bad'],
          sub: `${w.askers} team${w.askers === 1 ? '' : 's'} asked · held by ${w.holders.join(', ')}` })) };
    } else if (which === 'offers') {  // Trades: who offers whom (rows send, columns receive)
      const M = this.ofMatrix; if (!M?.owners?.length) return;
      const scope = this.ofSeason === 'all' ? 'All seasons' : sl(+this.ofSeason);
      const O = M.owners.map((r) => ({ ...r, sent: M.owners.reduce((s, c) => s + (M.cell[r.id + '|' + c.id]?.n || 0), 0) })).sort((a, b) => b.sent - a.sent);
      o = { kind: 'grid', head: 'Who offers whom', sub: `${scope} · rows send, columns receive · ✓ = accepted`, note: this.tk('offers'),
        grid: { endLabel: 'Sent', dense: O.length > 10,
          cols: O.map((c) => ({ id: c.id, logo: this.ownerLogo(c.id) })),
          rows: O.map((r) => ({ id: r.id, logo: this.ownerLogo(r.id), name: r.name, end: String(r.sent),
            cells: O.map((c) => { const x = M.cell[r.id + '|' + c.id];
              return r.id === c.id ? { id: c.id, txt: '', style: 'background: var(--wash)' } : { id: c.id, txt: x?.n ? `${x.n}${x.acc ? '✓' : ''}` : '', style: this.ofCellStyle(x, M.max) }; }) })) } };
    } else if (which === 'records') {  // Records: the record book, one card per record
      const C = this.recordCards.map((rc) => ({ rc, R: this.recordRows(rc.key) })).filter((x) => x.R.length);
      if (!C.length) return;
      o = { kind: 'cards', compact: true, head: 'Record book', sub: 'All seasons since 2021-22 · single weeks', note: this.tk('records'),
        cards: C.map(({ rc, R }) => ({ id: rc.key, kicker: rc.title, logo: this.ownerLogo(R[0].owner_id), head: this.owner(R[0].owner_id), big: rc.val(R[0]),
          bigSub: (R[0].opp_owner_id ? 'vs ' + this.owner(R[0].opp_owner_id) + ' · ' : '') + this.recordLabel(R[0]),
          lines: R.slice(1, 3).map((r, i) => `${i + 2}. ${this.owner(r.owner_id)} ${rc.val(r)} (${fmt.seasonLabel(r.season)})`) })) };
    } else if (which === 'awards') {  // Swings: each team's signature win, most painful loss, Mr. Clutch
      let A = this.swAwards; if (!A.length) return;
      // short form for the image: "14% vs LA Complex · 25-26 W17" (Sunday-morning chance; clutch = player and points)
      const when = (m) => (this.swHist === 'all' ? `${fmt.seasonLabel(m.season).slice(2)} ` : '') + (m.playoff ? 'P' : 'W') + m.mp;
      const awardTxt = (m, k) => { const opp = this.swName(k === 'pain' ? m.winner : m.loser, m.season);
        return k === 'hero' ? `${m.sunday_hero[0]} ${m.sunday_hero[1]} pts vs ${opp} · ${when(m)}`
          : `${fmt.pct(k === 'pain' ? 1 - m.winner_sun : m.winner_sun, 0)} vs ${opp} · ${when(m)}`; };
      const last = Math.max(...A.map((a) => a.season)); A = A.filter((a) => a.season === last).slice(0, 8);
      const scope = this.swHist === 'all' ? 'All seasons' : sl(+this.swHist);
      o = { kind: 'cards', compact: true, head: 'Team awards', sub: `${scope} · % = win chance on Sunday morning · W = week, P = playoffs`, note: this.tk('awards'),
        cards: A.map((a) => ({ id: a.id, logo: this.logoOf(a.tid, a.season), head: a.name,
          lines: [['sig', 'Best win'], ['pain', 'Worst loss'], ['hero', 'Clutch']].filter(([k]) => a[k]).map(([k, l]) => ({ k: l, tone: k === 'sig' ? 'up' : k === 'pain' ? 'down' : '', t: awardTxt(a[k], k) })) })) };
    } else if (which === 'h2h') {
      const H = this.vzH2h; if (!H) return;
      o = { kind: 'grid', head: 'All-time head-to-head', sub: 'Row team vs column team · regular season + playoffs', note: this.tk('h2h'), grid: H };
    }
    if (!o) return;
    if (o.grid?.trimmed) o.sub += ` · last ${o.grid.cols.length} weeks`;
    this.shareStart({ kind: 'rows', slug: ['h2h', 'luckfr', 'records'].includes(which) || (['wanted', 'offers'].includes(which) && this.ofSeason === 'all') || (which === 'awards' && this.swHist === 'all') ? 'all-time' : fmt.seasonLabel(['health', 'hweeks', 'hthis', 'injuries', 'injweeks'].includes(which) ? this.hSeason : which === 'power' ? this.powerData?.season : this.season), page: { h2h: 'head-to-head', hweeks: 'injuries-by-week', hthis: 'injuries-this-week', cweeks: 'coaching-by-week', scores: 'scores-by-week', luckfr: 'luck-by-franchise' }[which] || which, title: o.head, ...o });
  },
  // ---------- matchups: one game (past or live) and the whole week
  shareMatchup() {
    const L = this.h2hLive, P = this.h2hPast, S = this.season;
    if (!L && !P) return;
    const wf = (bd) => (bd ? this.vzWaterfall(bd).map((r) => ({ label: r.label, txt: r.txt, kind: r.kind, bar: r.bar })) : []);
    const side = (x, win, score, stats, pill) => ({ logo: this.logoOf(x.team_id, S), name: this.tname(x.team_id) || x.name, fit: Math.min(1, 19 / Math.max(1, (this.tname(x.team_id) || x.name || '').length)), win, score: fmt.n(score), stats: stats.filter(Boolean), pill,
      wf: wf(L ? (x.expected_so_far?.games_used || x.expected_so_far?.in_progress ? x.expected_so_far : null) : x.missed ? x : null) });
    let o;
    if (L) {
      // nothing played yet: lead with the projected score, not 0 - 0
      const on = [L.home, L.away].some((x) => x.pts || x.gp_used), p = Math.round(L.home.win_prob * 100);
      // each player's games this week x his chance to play, for the top projected players
      const load = (x) => (x.players || []).map((q) => { const g = (q.days || []).filter((d) => d.state === 'game');
        return { hs: this.headshot(q.id), name: q.name, n: g.length, v: g.reduce((t, d) => t + d.p * d.fp, 0) }; });
      const top = (x) => load(x).sort((a, b) => b.v - a.v).slice(0, 4).map((q) => ({ ...q, sub: `${q.n} game${q.n === 1 ? '' : 's'}`, fit: Math.min(1, 17 / Math.max(1, String(q.name).length)), val: fmt.n(q.v) }));
      const sd = (x, y) => (!on ? { ...side(x, x.proj >= y.proj, x.proj, [`likely ${fmt.n(x.p10)}\u2013${fmt.n(x.p90)}`, `${load(x).reduce((t, q) => t + q.n, 0)} games for ${x.cap} spots`]), top: top(x) }
        : side(x, x.pts === y.pts ? x.proj >= y.proj : x.pts > y.pts, x.pts, [`proj ${fmt.n(x.proj)} (${fmt.n(x.p10)}–${fmt.n(x.p90)})`, `${fmt.n(x.gp_used)}/${x.cap} games · ${x.rem_cap} left`],
        this.luckChip(x.expected_so_far?.luck_w, x.expected_so_far?.pct?.luck, true)));
      o = { tag: on ? `Live · ${this.liveDayLabel}` : 'Projected final score', wpt: [`${p}%`, `${100 - p}%`], sides: [sd(L.home, L.away), sd(L.away, L.home)],
        wp: [L.home.win_prob, L.away.win_prob], wpc: [this.teamColor(L.home.team_id, S), this.teamColor(L.away.team_id, S)], note: this.favoredWhy(L), tags: [] };
    } else {
      const pg = (x) => this.pregameP(S, x.mp, x.team_id);
      const sd = (x) => side(x, x.result === 'W', x.pts, [pg(x) != null && `pregame ${fmt.pct(pg(x), 0)}`, `${fmt.n(x.gp)}/${x.cap} games · coaching ${fmt.pct(x.efficiency, 0)}`], this.luckChip(x.luck_w, x.pct?.luck));
      const m = Math.abs(P.a.pts - P.b.pts);
      o = { tag: 'Final', sides: [sd(P.a), sd(P.b)], tags: P.tags.map((t) => t.label),
        note: `${this.tname(P.a.team_id)} won by ${fmt.n(m)}` + (P.playoff ? ' in the playoffs.' : '.') };
    }
    this.shareStart({ kind: 'duel', page: 'matchup', slug: `${fmt.seasonLabel(S)}-wk${this.weekSel}`, title: 'Matchup',
      head: `Week ${this.weekSel}`, sub: `${fmt.seasonLabel(S)} season · ${this.wkDates(this.weekSel)}`, ...o });
  },
  // Before the first game: projected scores. During the week: the score, with where it's headed. After: the score vs the projection.
  shareWeek() {
    const S = this.season, P = this.previewGames, next = P.length > 0, mp = next ? this.nextWeek.mp : this.weekSel;
    const side = (x, big, label, sub, up) => { const name = this.tname(x.team_id) || x.name || '';
      return { logo: this.logoOf(x.team_id, S), name, fit: Math.min(1, 16.5 / Math.max(1, name.length)), big: fmt.n(big), label, sub, up }; };
    const bar = (m) => { const p = Math.round(m.home.win_prob * 100);  // the two sides always add to 100
      return { p: [p, 100 - p], w: m.home.win_prob * 100, c: [this.teamColor(m.home.team_id, S), this.teamColor(m.away.team_id, S)] }; };
    let games, tag, head;
    if (next || this.isLiveWeek) {
      const M = next ? P : this.live?.matchups || [];
      const on = !next && M.some((m) => m.home.pts || m.away.pts || m.home.gp_used || m.away.gp_used);
      head = on ? `Week ${mp} scoreboard` : `Week ${mp} projections`;
      tag = `${on ? `Live \u00b7 ${this.liveDayLabel}` : 'Projected final scores'} \u00b7 bar = win chance`;
      games = M.map((m) => {
        const sd = (x, y) => (on
          ? side(x, x.pts, '', `headed for ${fmt.n(x.proj)} \u00b7 ${x.rem_cap} game${x.rem_cap === 1 ? '' : 's'} left`, x.pts === y.pts ? x.proj >= y.proj : x.pts > y.pts)
          : side(x, x.proj, 'proj', x.p10 != null ? `likely ${fmt.n(x.p10)}\u2013${fmt.n(x.p90)}` : `${x.games} games for ${this.nextWeek.cap} spots`, x.proj >= y.proj));
        return { a: sd(m.home, m.away), b: sd(m.away, m.home), bar: bar(m) };
      });
    } else {
      head = `Week ${mp} results`; tag = 'Final';
      const sd = (x, up) => side(x, x.pts, '', x.e0 ? `projected ${fmt.n(x.e0)}` : '', up);
      games = this.gamesFor(mp).map((g) => ({ a: sd(g.a, true), b: sd(g.b, false),
        info: [`Won by ${fmt.n(Math.abs(g.a.pts - g.b.pts))}`, ...g.tags.map((t) => t.label)].join(' \u00b7 ') }));
    }
    if (!games.length) return;
    this.shareStart({ kind: 'week', page: 'week', slug: `${fmt.seasonLabel(S)}-wk${mp}`, title: `Week ${mp}`,
      head, sub: `${fmt.seasonLabel(S)} season \u00b7 ${this.wkDates(mp)}`, tag, games });
  },
  // ---------- moves: one trade's verdict card
  shareTrade(tr) {
    const T = this.vzTradeTug(tr), O = this.vzTradeOdds(tr);
    const pl = (p) => ({ hs: this.headshot(p.id), name: p.name, sub: p.since?.fpg != null ? `${fmt.n(p.since.fpg, 1)}/g since` : `${fmt.n(p.ros, 1)}/g rest of season` });
    const sides = tr.teams.map((s, i) => ({ logo: this.logoOf(s.team_id), name: s.name, color: this.tradeColor(i),
      grade: this.thGrade(this.thMatch(tr, s), 'total') || '–', gets: (s.in || []).map(pl), gives: (s.out || []).map(pl),
      score: s.so_far ? fmt.n(this.tradeScore(s), 0) : '–', weekly: fmt.signed(s.weekly, 0), title: this.pctPts(s.odds.title) }));
    this.shareStart({ kind: 'trade', page: 'trade', slug: tr.teams.map((s) => s.name).join('-').replace(/[^a-z0-9-]+/gi, '').slice(0, 40), title: 'Trade',
      head: 'Trade verdict', sub: `Agreed ${fmt.date(tr.date)}`, sides, tug: T, odds: O.map((x) => ({ name: x.s.name, color: x.color, rows: x.rows })),
      verdict: [tr.verdict.so_far, tr.even ? 'Going forward: close to even.' : tr.verdict.forward].filter(Boolean) });
  },
  // ---------- team card
  async shareTeam() {
    const T = this.T, S = this.season;
    if (!T) return;
    if (!this.ranksData) await this.loadRanks();
    const od = this.season === this.odds?.season ? this.oddsFor(T.team_id) : null;
    const dec = this.vzDecisions.find((r) => r.team_id === T.team_id), lc = this.luckChipFor(this.exTeamRow);
    const pills = [lc && { txt: lc.txt, style: lc.style }, dec?.effTxt && { txt: dec.effTxt, style: `background: ${dec.effTone.bg}; color: ${dec.effTone.color}` },
      dec?.decTxt && { txt: dec.decTxt, style: `background: ${dec.decTone.bg}; color: ${dec.decTone.color}` }].filter(Boolean);
    const dv = this.vzDifficulty.find((r) => r.team_id === T.team_id);
    if (dv) pills.push({ txt: `${dv.txt} vs typical` + (dv.level ? ` · ${dv.level.txt}` : ''), style: `background: color-mix(in srgb, var(--${dv.tone === 'bad' ? 'bad' : dv.tone === 'good' ? 'good' : 'ink2'}) 16%, transparent); color: var(--${dv.tone === 'bad' ? 'bad' : dv.tone === 'good' ? 'good' : 'ink2'})` });
    const stats = [[fmt.rec(T), 'Record'], T.champion ? ['🏆 1st', 'Finish'] : T.rank_final ? [fmt.ord(T.rank_final), 'Finish'] : T.seed ? [`#${T.seed}`, 'Seed'] : null, [fmt.n(T.pf), 'Points for']].filter(Boolean);
    const oddsT = od ? [['Playoffs', this.oddsPct(od.playoff, od.clinched_playoffs, od.eliminated)], ['Title', this.oddsPct(od.title)]] : [];
    const bars = (this.vzScoreBars || []).map((w) => ({ h: w.bar, cls: w.cls, faded: w.faded, wk: (w.playoff ? 'P' : '') + w.mp, v: fmt.n(w.pts) }));
    const top = this.teamPlayers.slice(0, 3).map((p) => ({ hs: this.headshot(p.player_id), name: p.name, sub: `${p.games} games · ${fmt.n(p.pts / Math.max(1, p.games), 1)}/g`, val: fmt.n(p.pts) }));
    this.shareStart({ kind: 'team', page: 'team', slug: `${String(T.name).replace(/[^a-z0-9]+/gi, '-').slice(0, 30)}-${fmt.seasonLabel(S)}`, title: T.name,
      head: T.name, sub: `${fmt.seasonLabel(S)} season`, logo: this.logoOf(T.team_id), color: this.colorOf(T.owner_id), stats, oddsT, pills, bars, top });
  },
  shareClose() { this.share = null; this.shareImg = null; this.shareBlob = null; },
  shareSetFmt(f) { if (this.shareFmt === f) return; this.shareFmt = f; this.shareRender(); },

  async shareRender() {
    const seq = ++this.shareSeq;
    this.shareBusy = true; this.shareErr = ''; this.shareImg = null; this.shareBlob = null;
    try {
      await loadShareLib();
      if (this.share?.prep) await this[this.share.prep](this.shareFmt);
      await this.$nextTick();
      await new Promise((r) => setTimeout(r, 80)); // let Alpine/Tailwind finish the frame
      const el = document.getElementById('share-frame');
      if (!el) throw new Error('Nothing to render');
      await Promise.all([...el.querySelectorAll('img')].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
      const [width, height] = this.shareDims;
      // includeQueryParams: player photos differ only after the '?', and its image cache ignores that part by default
      const opts = { width, height, pixelRatio: 1, includeQueryParams: true, style: { position: 'static', left: '0', top: '0', margin: '0' } };
      // render a clean copy: Alpine's :attr / @event attributes are invalid XML inside the SVG html-to-image builds
      const copy = el.cloneNode(true);
      copy.removeAttribute('id');
      [copy, ...copy.querySelectorAll('*')].forEach((n) => [...n.attributes].forEach((a) => { if (/^[:@]|^x-/.test(a.name)) n.removeAttribute(a.name); }));
      copy.querySelectorAll('template').forEach((t) => t.remove());
      await Promise.all([...copy.querySelectorAll('img')].map(async (i) => { if (!(await shareImgOk(i.getAttribute('src')))) i.src = SILHOUETTE; }));
      el.parentNode.appendChild(copy);
      let blob;
      try { blob = await window.htmlToImage.toBlob(copy, opts); } finally { copy.remove(); }
      if (seq !== this.shareSeq) return;
      this.shareBlob = blob;
      this.shareImg = URL.createObjectURL(blob);
    } catch (e) {
      if (seq === this.shareSeq) this.shareErr = e?.message || 'Could not make the image';
    } finally {
      if (seq === this.shareSeq) this.shareBusy = false;
    }
  },
  shareDownload() {
    if (!this.shareImg) return;
    const a = document.createElement('a');
    a.href = this.shareImg; a.download = this.shareFile;
    document.body.appendChild(a); a.click(); a.remove();
  },
  async shareNative() {
    if (!this.shareBlob) return;
    const file = new File([this.shareBlob], this.shareFile, { type: 'image/png' });
    try { await navigator.share({ files: [file], title: this.share?.title || 'Playoff race' }); } catch (e) { /* cancelled */ }
  },
};
