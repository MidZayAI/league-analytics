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
const YW_GAP = 0.015;   // a rebuilt week that leaves more than this unexplained says so instead of guessing
const YW_CAUSE = 0.004; // a cause must be worth this much to be named (random-draw noise is about 0.0005, at most 0.0035)

window.OddsWhy = {
  ywData: null, ywOpen: null, ywSince: 'week', ywTeamOpen: false,
  ywPast: null, ywWeek: null, ywWeekOpen: null, // finished weeks (odds_why_weeks.json), the week picked on the chart, the team opened in it
  async ywLoad() {
    const r = await fetch('data/odds_why.json', { cache: 'no-cache' }).catch(() => null);
    this.ywData = r?.ok ? rawData(await r.json()) : null;
  },
  // ---------- finished weeks: tap one on the odds race chart
  get ywWeekList() { return this.ywOk ? this.ywData.weeks || [] : []; },
  async ywPickWeek(w) {
    this.ywWeekOpen = null;
    if (w === this.ywWeek || w === this.odds?.mp) { this.ywWeek = null; return; }
    if (!this.ywPast && this.ywWeekList.length) {
      const r = await fetch('data/odds_why_weeks.json', { cache: 'no-cache' }).catch(() => null);
      const d = r?.ok ? await r.json().catch(() => null) : null;
      if (d?.season === this.ywData?.season) this.ywPast = rawData(d.weeks);
    }
    this.ywWeek = w;
  },
  ywStory(key) { return !this.ywOk ? null : /^w\d+$/.test(key) ? this.ywPast?.[key.slice(1)] : this.ywData.since[key]; },
  // the picked week: every team, biggest move first
  get ywWeekRows() {
    const w = this.ywWeek, S = w != null && this.ywStory(`w${w}`);
    if (!S) return [];
    return this.ywData.teams.map((tid) => { const m = this.ywMoves(tid, `w${w}`); return { tid, name: this.raceName(tid), ...m, why: this.ywShort(m) }; })
      .sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
  },
  get ywWeekNote() {
    const w = this.ywWeek, S = w != null && this.ywStory(`w${w}`);
    if (!S) return w == null ? '' : w === 0 ? 'This is where every team started, so there is nothing to explain yet.'
      : `Week ${w} can’t be explained: the site wasn’t saving rosters early enough to compare with the week before.`;
    return (S.est ? 'Estimate, rebuilt from data saved at the time.' : 'From the site’s own saved data.')
      + (S.update ? ' The site’s projection formulas also changed this week, and that moved some numbers.' : '');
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
    if (w.nw) return this.ywNews(w.name, w.nw);
    const out = (s) => /OUT|INJURY|SUSP/i.test(s || ''), dtd = (s) => /DAY/i.test(s || '');
    if (w.v > 0) return out(w.st0) && !out(w.st1) ? (dtd(w.st1) ? `${w.name} close to returning` : w.sk >= 1 ? `${w.name} cleared to play` : `${w.name} back`) : out(w.st1) ? `${w.name} closer to returning` : `${w.name} likelier to play`;
    if (out(w.st1)) return out(w.st0) ? `${w.name} out longer` : `${w.name} hurt`;
    return dtd(w.st1) ? `${w.name} banged up` : w.sk >= 1 ? `${w.name} missing games` : `${w.name} likelier to sit`;
  },
  // new injury news behind a health change: "Jalen Johnson to be re-evaluated in 10–14 days, per Kevin Chouinard"
  ywNews(name, n) {
    if (n.k) {
      const span = n.lo != null ? this.injSpan(n.lo, n.hi) : '';
      const what = { reeval: `to be re-evaluated in ${span}`, miss: `expected out ${span}`, atleast: `out at least ${span}`,
                     season: 'out for the season', open: 'has no timetable to return' }[n.k];
      return `${name} ${what}${n.src ? `, per ${n.src.split(' (')[0]}` : ''}`;
    }
    const day = this.injDow(n.g);
    return { out: `${name} ruled out ${day}`, available: `${name} cleared to play`, doubtful: `${name} doubtful ${day}`,
             questionable: `${name} questionable ${day}`, probable: `${name} probable ${day}` }[n.w] || `${name} ${n.w}`;
  },
  // what happened to one team: its moves, health or projections in a few words
  ywWhat(c, n = 1) {
    const sign = Math.sign(c.ppw) || 1;
    let who = c.who || [];
    if (c.k === 'moves' && n > 1) { // "added A, B and 1 more; dropped C"
      const part = (how, verb, total) => { const L = who.filter((w) => w.how === how).slice(0, 2); const x = (total || 0) - L.length; return L.length ? `${verb} ${L.map((w) => w.name).join(x > 0 ? ', ' : ' and ')}${x > 0 ? ` and ${x} more` : ''}` : ''; };
      const t = [part('added', 'added', c.n?.[0]), part('gone', who.some((w) => w.how === 'gone' && w.trade) ? 'lost' : 'dropped', c.n?.[1])].filter(Boolean).join('; ');
      if (t) return t;
    }
    if (c.k === 'moves') { const add = who.filter((w) => w.how === 'added'), gone = who.filter((w) => w.how === 'gone'); who = [(sign > 0 ? add[0] || gone[0] : gone[0] || add[0])].filter(Boolean); }
    else who = who.filter((w) => Math.sign(w.v) === sign).slice(0, n);
    // the one-line version names the biggest player and counts the rest, so the number isn't pinned on one man
    const all = (c.n || [0, 0])[(c.k === 'moves' ? who[0]?.how === 'added' : sign > 0) ? 0 : 1];
    const more = who.length ? all - who.length : 0;
    if (c.k === 'proj' && who.length > 1) {
      const N = who.map((w) => w.name), v = sign > 0 ? 'better' : 'worse';
      return `${more > 0 ? `${N.join(', ')} and ${more} more` : `${N.slice(0, -1).join(', ')} and ${N[N.length - 1]}`} project ${v}`;
    }
    if (who.length) return who.map((w) => this.ywPlayer(c, w)).join(', ') + (more > 0 ? ` and ${more} more` : '');
    return { moves: 'roster moves', avail: sign > 0 ? 'better health' : 'worse health', proj: sign > 0 ? 'players projecting better' : 'players projecting worse', update: 'site update to projections' }[c.k];
  },
  ywGame(c, tid, full = false, wk = null) { // wk: the week already named by the sentence around it
    const nm = (t) => this.raceName(t), mine = c.a === tid || c.b === tid, o = c.a === tid ? c.b : c.a;
    if (c.pts) {
      const at = c.mp === wk ? '' : ` in week ${c.mp}`;
      const [pa, pb] = c.pts, me = c.a === tid ? pa : pb, op = c.a === tid ? pb : pa;
      if (mine) return `${me >= op ? 'beat' : 'lost to'} ${nm(o)}${at}`;
      return `${nm(pa >= pb ? c.a : c.b)} beat ${nm(pa >= pb ? c.b : c.a)}${at}`;
    }
    const [la, lb] = c.live, me = c.a === tid ? la : lb, op = c.a === tid ? lb : la;
    if (mine) return `${me >= op ? 'ahead of' : 'behind'} ${nm(o)} this week${full ? ` (projected ${fmt.n(me)}–${fmt.n(op)})` : ''}`;
    return `${nm(la >= lb ? c.a : c.b)} projected to beat ${nm(la >= lb ? c.b : c.a)} this week`;
  },
  // rows for the panel: own causes on their own line, every rival rolled into one line each
  ywMoves(tid, key = this.ywSince) {
    const S = this.ywStory(key), T = S && S.teams[String(tid)];
    if (!T) return null;
    const L = { moves: 'Roster moves', avail: 'Injuries and returns', proj: 'Player projections', update: 'Site update' };
    const lab = (c) => (c.u && c.k === 'proj' ? 'Projections and site update' : L[c.k]);
    const wk = /^w\d/.test(key) ? +key.slice(1) : null, rows = [], rival = {};
    let others = 0, tiny = 0;
    S.causes.forEach((c, i) => {
      const v = T.d[i];
      if ((c.t === tid || c.a === tid || c.b === tid) && Math.abs(v) < 0.0005) { tiny += v; return; } // would read as 0.0
      if (c.k === 'game') {
        if (c.a === tid || c.b === tid) rows.push({ id: `g${i}`, kind: 'mine', label: c.pts ? `Week ${c.mp} result` : 'This week’s game', sub: this.ywCap(this.ywGame(c, tid, true, wk)), short: this.ywGame(c, tid, false, wk), v });
        else others += v;
      } else if (c.t === tid) rows.push({ id: `${c.k}${i}`, kind: 'mine', label: lab(c), sub: this.ywCap(this.ywWhat(c, 3)), sub2: this.ywCap(this.ywWhat(c, 2)), short: this.ywWhat(c), v, ppw: c.ppw });
      else { const q = rival[c.t] = rival[c.t] || { t: c.t, v: 0, cs: [] }; q.v += v; q.cs.push({ c, v }); }
    });
    const gs = S.causes.map((c, i) => ({ c, v: T.d[i] })).filter((x) => x.c.k === 'game' && x.c.a !== tid && x.c.b !== tid).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
    if (gs.length) rows.push({ id: 'others', kind: 'other', label: 'Other teams’ games', sub: this.ywCap(this.ywGame(gs[0].c, tid, false, wk)), short: this.ywGame(gs[0].c, tid, false, wk), v: others });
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
    if (Math.abs(other) >= 0.0005) rows.push({ id: 'other', kind: 'small', label: 'Everything else', sub: wk != null && S.est ? 'Simulation luck, and details that weren’t saved then' : 'Time passing and simulation rounding', v: other });
    rows.sort((a, b) => (a.kind === 'small') - (b.kind === 'small') || Math.abs(b.v) - Math.abs(a.v));
    const max = Math.max(0.01, ...rows.map((r) => Math.abs(r.v)));
    return { from: T.from, to: T.to, v: T.to - T.from, gap: S.est && Math.abs(other) > YW_GAP ? other : 0, est: S.est, update: S.update, rows: rows.map((r) => ({ ...r, w: Math.abs(r.v) / max * 50 })) };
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
      note: this.injCap(this.injShortNote(w.id)) || (w.ret && new Date(`${w.ret}T23:59:00`) > new Date() ? `Expected back ${day(w.ret)}` : /OUT/i.test(w.st || '') ? 'Out' : /DAY/i.test(w.st || '') ? 'Day to day' : w.sk >= 1 ? 'Missing games lately' : 'Just back, so still less certain to play') })) };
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
    const since = key === 'day' ? 'since yesterday' : key === 'week' ? this.raceMoveTxt : `in week ${key.slice(1)}`;
    if (Math.abs(m.v) < YW_MIN) return `${Math.abs(m.v) < 0.005 ? 'No real change' : 'Barely moved'} ${since}.`;
    const head = `${m.v > 0 ? 'Up' : 'Down'} ${Math.abs(m.v * 100).toFixed(1)} ${since}`;
    const why = this.ywCauses(m);
    return why ? `${head}: ${why}.` : `${head}, from many small changes.`;
  },
  // "Luka hurt (−1.2), behind X this week (−0.5)": the causes that point the way the odds moved
  ywCauses(m) {
    const t = (m?.rows || []).filter((r) => r.short && Math.sign(r.v) === Math.sign(m.v) && Math.abs(r.v) >= YW_CAUSE).slice(0, 2).map((r) => `${r.short} (${this.ywPts(r.v)})`).join(', ');
    return m?.gap ? `${t ? `${t}; ` : ''}${this.ywPts(Math.abs(m.gap)).replace('+', '')} points unexplained` : t;
  },
  // the same without the number, for lists that already show it
  ywShort(m) { return Math.abs(m.v) < YW_MIN ? (Math.abs(m.v) < 0.005 ? 'No real change' : 'Barely moved') : this.ywCap(this.ywCauses(m)) || 'Many small changes'; },
  // ---------- share: the whole league, or one team's causes. key = 'week' (now) or 'w7'
  ywShare(key, tid = null) {
    const S = this.ywStory(key);
    if (!S) return;
    const when = key === 'week' ? this.raceMoveTxt : `in week ${key.slice(1)}`, sl = `${fmt.seasonLabel(this.raceSeason)} season`;
    const tone = (v) => (Math.abs(v) < 0.005 ? 'var(--muted)' : v > 0 ? 'var(--good)' : 'var(--bad)');
    const o = { kind: 'why', title: 'Why the title odds moved', slug: `title-odds-why${key === 'week' ? '' : `-wk${key.slice(1)}`}`, head: 'Why the title odds moved', sub: `${this.ywCap(when)} · ${sl}`,
      note: S.est ? (key === 'week' ? 'Last week’s starting point is an estimate.' : 'Estimate, rebuilt from data saved at the time.') + ' Numbers are points of title odds.' : 'Numbers are points of title odds.' };
    if (tid == null) {
      o.teams = this.ywData.teams.map((t) => ({ t, m: this.ywMoves(t, key) })).sort((a, b) => b.m.v - a.m.v).map(({ t, m }) => ({ key: t, logo: this.raceLogo(t), tc: this.raceColor(t), name: this.raceName(t), mine: this.isMine(t, this.raceSeason),
        line: this.ywShort(m),
        odds: `${fmt.pct(m.from, 1)} → ${fmt.pct(m.to, 1)}`, txt: this.ywPts(m.v) || '0.0', color: tone(m.v) }));
    } else {
      const m = this.ywMoves(tid, key), big = m.rows.filter((r) => r.kind !== 'small' && Math.abs(r.v) >= 0.002).slice(0, 6), rest = m.v - big.reduce((a, r) => a + r.v, 0);
      const rows = [...big, ...(Math.abs(rest) >= 0.0005 ? [{ id: 'rest', label: 'Everything else', sub: 'Smaller changes and simulation luck', v: rest }] : [])];
      const max = Math.max(0.01, ...rows.map((r) => Math.abs(r.v)));
      o.slug += `-${this.raceName(tid).replace(/[^a-z0-9]+/gi, '-')}`;
      o.one = { logo: this.raceLogo(tid), tc: this.raceColor(tid), name: this.raceName(tid), from: fmt.pct(m.from, 1), to: fmt.pct(m.to, 1), txt: this.ywPts(m.v) || '0.0', color: tone(m.v),
        rows: rows.map((r) => ({ key: r.id, label: r.label, sub: r.sub2 || r.sub, txt: this.ywPts(r.v) || '0.0', color: tone(r.v), bar: `width: ${Math.abs(r.v) / max * 50}%; ${r.v < 0 ? 'right' : 'left'}: 50%; background: ${r.v < 0 ? 'var(--bad)' : 'var(--good)'}` })) };
    }
    this.shareStart(o);
  },
};
