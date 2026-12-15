/* Why a team's title odds are what they are, and what moved them (odds_why.json, built by pipeline/odds_why.py).
   Points here are percentage points of title odds; names start with yw so they never clash with other mixins. */

const YW_PARTS = [
  { k: 'record', label: 'Record so far', tip: 'Wins, losses and points already banked.' },
  { k: 'roster', label: 'Roster when healthy', tip: 'How strong the roster projects against the league with nobody hurt.' },
  { k: 'injuries', label: 'Injuries', tip: 'What injuries cost this team compared with what they cost everyone else. A plus means rivals are hurt more.' },
  { k: 'schedule', label: 'Schedule left', tip: 'Remaining opponents and how many NBA games fall in the weeks that matter.' },
  { k: 'week', label: 'This week’s game', tip: 'How this week’s matchup is going compared with an average week for this team.' },
];
const YW_MIN = 0.01;    // a total move smaller than this (1 point) is not a story
const YW_CAUSE = 0.004; // a cause must be worth this much to be named (random-draw noise is about 0.0005, at most 0.0035)

window.OddsWhy = {
  ywData: null, ywOpen: null, ywSince: 'week', ywTeamOpen: false,
  async ywLoad() {
    const r = await fetch('data/odds_why.json', { cache: 'no-cache' }).catch(() => null);
    this.ywData = r?.ok ? rawData(await r.json()) : null;
  },
  // only explain the odds on screen: same season and week
  get ywOk() { return !!this.ywData && this.ywData.season === this.odds?.season && this.ywData.mp === this.odds?.mp; },
  // the panel's markup lives once in #yw-panel-tpl; every place that shows it (race page, team page) clones it and
  // provides ywTid in scope
  ywMount(el) {
    const node = document.importNode(document.getElementById('yw-panel-tpl').content, true).firstElementChild;
    Alpine.mutateDom(() => { el.appendChild(node); Alpine.initTree(node); });
  },
  ywToggle(tid) { this.ywOpen = this.ywOpen === tid ? null : tid; },
  ywPts(v, d = 1) { const x = Math.abs(v * 100), t = x.toFixed(d); return (+t === 0 ? '' : v > 0 ? '+' : '−') + t; },
  ywTone(v) { return Math.abs(v) < 0.0005 ? 'color: var(--muted)' : `color: var(${v > 0 ? '--good' : '--bad'})`; },
  ywSinceOk(key) { return !!this.ywData?.since?.[key]; },
  ywSinceTxt(key = this.ywSince) { return key === 'day' ? 'since yesterday' : this.raceMoveTxt; },

  // ---------- why: even share -> this team's odds
  ywWhy(tid) {
    const w = this.ywOk && this.ywData.why[String(tid)], r = this.oddsFor(tid);
    if (!w || !r) return null;
    const rows = YW_PARTS.filter((p) => w[p.k] != null).map((p) => ({ ...p, v: w[p.k] }));
    const max = Math.max(0.03, ...Object.values(this.ywData.why).flatMap((x) => YW_PARTS.map((p) => Math.abs(x[p.k] || 0))));
    const top = [...rows].sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    const N = { record: ['a strong record', 'a weak record'], roster: ['a strong healthy roster', 'a weaker healthy roster'], injuries: ['better health than rivals', 'injuries'],
      schedule: ['a kind schedule', 'a tough schedule'], week: ['this week’s game going well', 'this week’s game going badly'] };
    const up = top.filter((x) => x.v >= 0.01).slice(0, 2).map((x) => N[x.k][0]), dn = top.filter((x) => x.v <= -0.01).slice(0, 2).map((x) => N[x.k][1]);
    const list = (a) => a.join(' and ');
    const txt = up.length && dn.length ? `Helped by ${list(up)}, held back by ${list(dn)}.` : up.length ? `Lifted by ${list(up)}.` : dn.length ? `Held back by ${list(dn)}.` : 'Close to average on everything.';
    return { rows: rows.map((x) => ({ ...x, w: Math.abs(x.v) / max * 50 })), even: this.ywData.even, title: r.title, txt };
  },

  // ---------- changes: causes grouped the way a manager would say them
  ywPlayer(c, w) {
    if (c.k === 'moves') return w.how === 'added' ? `added ${w.name}` : w.trade ? `no longer has ${w.name}` : `dropped ${w.name}`;
    if (c.k === 'proj' || c.k === 'update') return `${w.name} projects ${w.v > 0 ? 'better' : 'worse'}`;
    const out = (s) => /OUT|INJURY|SUSP/i.test(s || ''), dtd = (s) => /DAY/i.test(s || '');
    if (w.v > 0) return out(w.st0) && !out(w.st1) ? (dtd(w.st1) ? `${w.name} close to returning` : w.sk >= 1 ? `${w.name} cleared to play` : `${w.name} back`) : out(w.st1) ? `${w.name} closer to returning` : `${w.name} likelier to play`;
    if (out(w.st1)) return out(w.st0) ? `${w.name} out longer` : `${w.name} hurt`;
    return dtd(w.st1) ? `${w.name} banged up` : w.sk >= 1 ? `${w.name} missing games` : `${w.name} likelier to sit`;
  },
  // what happened to one team: its moves, health or projections in a few words
  ywWhat(c, n = 1) {
    const sign = Math.sign(c.ppw) || 1;
    let who = c.who || [];
    if (c.k === 'moves') { const add = who.filter((w) => w.how === 'added'), gone = who.filter((w) => w.how === 'gone'); who = n > 1 ? who : [(sign > 0 ? add[0] || gone[0] : gone[0] || add[0])].filter(Boolean); }
    else who = who.filter((w) => Math.sign(w.v) === sign).slice(0, n);
    // the one-line version names the biggest player and counts the rest, so the number isn't pinned on one man
    const more = n === 1 && c.k !== 'moves' ? (c.who || []).filter((w) => Math.sign(w.v) === sign).length - 1 : 0;
    if (who.length) return who.map((w) => this.ywPlayer(c, w)).join(', ') + (more > 0 ? ` and ${more} more` : '');
    return { moves: 'roster moves', avail: sign > 0 ? 'better health' : 'worse health', proj: sign > 0 ? 'players projecting better' : 'players projecting worse', update: 'site update to projections' }[c.k];
  },
  ywGame(c, tid, full = false) {
    const nm = (t) => this.raceName(t), mine = c.a === tid || c.b === tid, o = c.a === tid ? c.b : c.a;
    if (c.pts) {
      const [pa, pb] = c.pts, me = c.a === tid ? pa : pb, op = c.a === tid ? pb : pa;
      if (mine) return `${me >= op ? 'beat' : 'lost to'} ${nm(o)} in week ${c.mp}`;
      return `${nm(pa >= pb ? c.a : c.b)} beat ${nm(pa >= pb ? c.b : c.a)} in week ${c.mp}`;
    }
    const [la, lb] = c.live, me = c.a === tid ? la : lb, op = c.a === tid ? lb : la;
    if (mine) return `${me >= op ? 'ahead of' : 'behind'} ${nm(o)} this week${full ? ` (projected ${fmt.n(me)}–${fmt.n(op)})` : ''}`;
    return `${nm(la >= lb ? c.a : c.b)} projected to beat ${nm(la >= lb ? c.b : c.a)} this week`;
  },
  // rows for the panel: own causes on their own line, every rival rolled into one line each
  ywMoves(tid, key = this.ywSince) {
    const S = this.ywOk && this.ywData.since[key], T = S && S.teams[String(tid)];
    if (!T) return null;
    const L = { moves: 'Roster moves', avail: 'Injuries and returns', proj: 'Player projections', update: 'Site update' };
    const rows = [], rival = {};
    let others = 0, tiny = 0;
    S.causes.forEach((c, i) => {
      const v = T.d[i];
      if ((c.t === tid || c.a === tid || c.b === tid) && Math.abs(v) < 0.0005) { tiny += v; return; } // would read as 0.0
      if (c.k === 'game') {
        if (c.a === tid || c.b === tid) rows.push({ id: `g${i}`, kind: 'mine', label: c.pts ? `Week ${c.mp} result` : 'This week’s game', sub: this.ywCap(this.ywGame(c, tid, true)), short: this.ywGame(c, tid), v });
        else others += v;
      } else if (c.t === tid) rows.push({ id: `${c.k}${i}`, kind: 'mine', label: L[c.k], sub: this.ywCap(this.ywWhat(c, 3)), short: this.ywWhat(c), v, ppw: c.ppw });
      else { const q = rival[c.t] = rival[c.t] || { t: c.t, v: 0, cs: [] }; q.v += v; q.cs.push({ c, v }); }
    });
    const gs = S.causes.map((c, i) => ({ c, v: T.d[i] })).filter((x) => x.c.k === 'game' && x.c.a !== tid && x.c.b !== tid).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    if (gs.length) rows.push({ id: 'others', kind: 'other', label: 'Other teams’ games', sub: this.ywCap(this.ywGame(gs[0].c, tid)), short: this.ywGame(gs[0].c, tid), v: others });
    const rv = Object.values(rival).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    let rest = 0;
    rv.forEach((q, n) => {
      if (n >= 3 || Math.abs(q.v) < YW_CAUSE) { rest += q.v; return; }
      // the cause that points the same way as the total, so the words match the number
      const m = q.cs.filter((x) => Math.sign(x.v) === Math.sign(q.v)).sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];
      const nm = this.raceName(q.t);
      rows.push({ id: `r${q.t}`, kind: 'rival', tid: q.t, label: `${nm} ${q.v < 0 ? 'got stronger' : 'got weaker'}`, sub: this.ywCap(this.ywWhat(m.c, 2)), short: `${nm} ${q.v < 0 ? 'got stronger' : 'got weaker'}`, v: q.v });
    });
    if (Math.abs(rest) >= 0.0005) rows.push({ id: 'rest', kind: 'small', label: 'Smaller changes at other teams', sub: '', v: rest });
    const other = T.other + tiny;
    if (Math.abs(other) >= 0.0005) rows.push({ id: 'other', kind: 'small', label: 'Everything else', sub: 'Time passing and simulation rounding', v: other });
    rows.sort((a, b) => (a.kind === 'small') - (b.kind === 'small') || Math.abs(b.v) - Math.abs(a.v));
    const max = Math.max(0.01, ...rows.map((r) => Math.abs(r.v)));
    return { from: T.from, to: T.to, v: T.to - T.from, est: S.est, update: S.update, rows: rows.map((r) => ({ ...r, w: Math.abs(r.v) / max * 50 })) };
  },
  // ---------- this week: title odds with a win and with a loss, and the other games worth rooting for
  ywNext(tid) {
    if (!this.ywOk || !this.ywData.stakes) return null;
    const i = this.ywData.teams.indexOf(tid), r = this.oddsFor(tid);
    if (i < 0 || !r) return null;
    const mine = this.ywData.stakes.find((g) => g.a === tid || g.b === tid), p = r.stakes?.p_win;
    let game = null;
    if (mine && p > 0.02 && p < 0.98) {
      const d = mine.a === tid ? mine.d[i] : -mine.d[i];
      game = { opp: mine.a === tid ? mine.b : mine.a, p, d, win: r.title + (1 - p) * d, lose: r.title - p * d };
    }
    const root = this.ywData.stakes.filter((g) => g !== mine).map((g) => ({ for: g.d[i] >= 0 ? g.a : g.b, over: g.d[i] >= 0 ? g.b : g.a, d: Math.abs(g.d[i]) }))
      .sort((x, y) => y.d - x.d);
    return { game, root: root.filter((g) => g.d >= 0.003), most: root[0]?.d || 0 };
  },
  // a rooting-guide game's worth in title odds for this team (the guide itself is about playoff odds)
  ywRootTxt(g, tid) {
    const i = this.ywOk ? this.ywData.teams.indexOf(tid) : -1, s = i >= 0 && this.ywData.stakes?.find((x) => x.a === g.a && x.b === g.b);
    const d = s ? (g.root_for === g.a ? 1 : -1) * s.d[i] : 0;
    return d >= 0.005 ? `title ${this.ywPts(d)}` : 'playoff odds';
  },

  // ---------- if healthy
  ywHealthy(tid) {
    const h = this.ywOk && this.ywData.healthy?.[String(tid)], r = this.oddsFor(tid);
    if (!h || !r) return null;
    const day = (s) => new Date(`${s}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return { title: r.title + Math.max(0, h.d), d: h.d, ppw: h.ppw, who: h.who.map((w) => ({ ...w,
      note: w.ret && new Date(`${w.ret}T23:59:00`) > new Date() ? `Expected back ${day(w.ret)}` : /OUT/i.test(w.st || '') ? 'Out' : /DAY/i.test(w.st || '') ? 'Day to day' : w.sk >= 1 ? 'Missing games lately' : 'Just back, so still less certain to play' })) };
  },

  // ---------- path: playoffs x reach the final x win it = title odds
  ywPath(tid) {
    const T = this.odds?.teams || [], r = this.oddsFor(tid);
    if (!r || !T.length) return null;
    const n = T.length, po = this.odds.n_playoff, A = [po / n, 2 / po, 0.5];
    const P = [r.playoff, r.playoff > 0 ? r.final / r.playoff : 0, r.final > 0 ? r.title / r.final : 0];
    const steps = [['Make the playoffs', `Top ${po} of ${n}`], ['Then reach the final', `A bye (${this.oddsPct(r.bye, r.clinched_bye)}) skips a round`], ['Then win it', 'One week, one opponent']]
      .map(([label, sub], i) => ({ label, sub, p: P[i], avg: A[i], lr: Math.log(Math.max(P[i], 0.001) / A[i]) }));
    const lo = [...steps].sort((a, b) => a.lr - b.lr)[0], hi = [...steps].sort((a, b) => b.lr - a.lr)[0];
    if (lo.lr < -0.05) lo.weak = true;
    const nm = { 'Make the playoffs': 'making the playoffs', 'Then reach the final': 'reaching the final', 'Then win it': 'winning the final' };
    return { steps, txt: lo.weak ? `The hardest step is ${nm[lo.label]}.` : `No weak step; the biggest edge is ${nm[hi.label]}.` };
  },
  ywCap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; },
  // one line for the board: the biggest one or two causes that explain the direction
  ywLine(tid, key = 'week') {
    const m = this.ywMoves(tid, key);
    if (!m) return '';
    const since = key === 'day' ? 'since yesterday' : this.raceMoveTxt;
    if (Math.abs(m.v) < YW_MIN) return `${Math.abs(m.v) < 0.005 ? 'No real change' : 'Barely moved'} ${since}.`;
    const same = m.rows.filter((r) => r.short && Math.sign(r.v) === Math.sign(m.v) && Math.abs(r.v) >= YW_CAUSE).slice(0, 2);
    const head = `${m.v > 0 ? 'Up' : 'Down'} ${Math.abs(m.v * 100).toFixed(1)} ${since}`;
    return same.length ? `${head}: ${same.map((r) => `${r.short} (${this.ywPts(r.v)})`).join(', ')}.` : `${head}, from many small changes.`;
  },
};
