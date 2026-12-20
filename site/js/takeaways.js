/* One plain-English sentence above each main chart: what to notice, computed from the same data.
   tk(key) returns '' when there isn't enough data, so the line hides. */
window.Takeaways = {
  tk(key) {
    try { return (this['_tk_' + key] && this['_tk_' + key]()) || ''; } catch (e) { return ''; }
  },
  _tkTeams() { return (this.S?.teams || []).filter((t) => t.w + t.l + t.t > 0); },
  _tkTop(rows, k, dir = -1) { return [...rows].filter((r) => r[k] != null).sort((a, b) => dir * (a[k] - b[k]))[0]; },
  _tkPoss(n) { return /s$/i.test(n) ? `${n}’` : `${n}’s`; },
  _tkW(v) { return `${fmt.signed(v, 1)} W`; },

  // Standings: actual vs expected wins
  _tk_wins() {
    const T = this._tkTeams(); if (T.length < 2) return '';
    const hi = this._tkTop(T, 'luck'), lo = this._tkTop(T, 'luck', 1);
    const fair = T.filter((t) => Math.abs(t.luck) < 0.5).length;
    return `${hi.name} has ${fmt.n(hi.luck, 1)} more wins than its scores earned; ${lo.name} is ${fmt.n(Math.abs(lo.luck), 1)} short. ${fair} of ${T.length} teams are within half a win of fair.`;
  },
  // Luck in detail: leaderboard
  _tk_luck() {
    const T = this._tkTeams(); if (T.length < 2) return '';
    const hi = this._tkTop(T, 'luck'), lo = this._tkTop(T, 'luck', 1);
    const spread = hi.luck - lo.luck;
    return `Luckiest: ${hi.name} (${this._tkW(hi.luck)}). Unluckiest: ${lo.name} (${this._tkW(lo.luck)}). That ${fmt.n(spread, 1)}-win gap is the schedule alone, not how well they scored.`;
  },
  // Weekly scores for the selected team
  _tk_records() {
    const hi = this.recordRows('highest_score')[0], lo = this.recordRows('biggest_blowout')[0];
    if (!hi) return '';
    return `Highest score ever: ${fmt.n(hi.pts)} by ${this.owner(hi.owner_id)} (${fmt.seasonLabel(hi.season)}, week ${hi.mp}).` + (lo ? ` Biggest blowout: ${this.owner(lo.owner_id)} by ${fmt.n(lo.margin)}.` : '');
  },
  _tk_awards() {
    const A = this.swAwards.filter((a) => a.sig); if (!A.length) return '';
    const a = A.reduce((x, y) => (y.sig.winner_sun < x.sig.winner_sun ? y : x));
    return `Most unlikely win: ${a.name} at ${fmt.pct(a.sig.winner_sun, 0)} on Sunday morning vs ${this.swName(a.sig.loser, a.sig.season)} (${this.swWeekLabel(a.sig)}).`;
  },
  _tk_wanted() {
    const W = this.ofWanted; if (!W.length) return '';
    const w = W[0];
    return `${w.name} has been asked for ${w.n} times by ${w.askers} team${w.askers === 1 ? '' : 's'}` + (w.acc ? ', and was eventually traded.' : `; never traded (${w.refused} refused).`);
  },
  _tk_offers() {
    const M = this.ofMatrix; if (!M?.owners?.length) return '';
    let best = null; Object.entries(M.cell).forEach(([k, c]) => { if (!best || c.n > best.c.n) best = { k, c }; });
    if (!best) return '';
    const [a, b] = best.k.split('|'), nm = (id) => M.owners.find((o) => o.id === id)?.name || '';
    return `Most persistent: ${nm(a)} has sent ${nm(b)} ${best.c.n} offers` + (best.c.acc ? ` (${best.c.acc} accepted).` : ', none accepted.');
  },
  _tk_badbeats() {
    const B = this.badBeats; if (!B.length) return '';
    const b = B[0];
    return `Cruelest: ${this.tname(b.team_id)} scored ${fmt.n(b.pts)} in week ${b.mp}, ${fmt.ord(b.rank)}-best in the league, and still lost to ${this.tname(b.opp_id)} (${fmt.n(b.opp_pts)}).`;
  },
  _tk_upsets() {
    const U = this.upsets; if (!U.length) return '';
    const u = U[0];
    return `Biggest shock: ${this.tname(u.team_id)} beat ${this.tname(u.opp_id)} in week ${u.mp} with a ${fmt.pct(u.p, 0)} chance before the week started.`;
  },
  _tk_closses() {
    const C = this.coachingLosses; if (!C.length) return '';
    const n = {}; C.forEach((w) => { n[w.team_id] = (n[w.team_id] || 0) + 1; });
    const [tid, k] = Object.entries(n).sort((a, b) => b[1] - a[1])[0];
    return `${C.length} loss${C.length > 1 ? 'es' : ''} this season the loser's own best lineup would have won` + (k > 1 ? `; ${this.tname(+tid)} has ${k}.` : '.');
  },
  _tk_gotaway() {
    const G = Object.entries(this.DR?.got_away || {}).flatMap(([tid, L]) => L.map((g) => ({ ...g, from: +tid })));
    if (!G.length) return '';
    const g = G.reduce((a, b) => (b.par > a.par ? b : a));
    return `${this.drName(g.from)} dropped ${g.name} on ${fmt.date(g.dropped)}; he has given ${fmt.signed(g.par, 0)} pts over replacement since (${this.totWins(g.par, this.season, true)})` + (g.now_team ? `, now for ${this.drName(g.now_team)}.` : '.');
  },
  _tk_injuries() {
    const I = this.hInjuries; if (!I.length) return '';
    const x = I[0];
    return `${x.name}'s ${x.games}-game absence has cost ${this.hName(x.team_id)} ${fmt.n(x.pts, 0)} lineup points (${this.totWins(-x.pts, this.hSeason, true)})${x.ongoing ? ', and he is still out' : ''}.`;
  },
  _tk_injweeks() {
    const B = this.hBig; if (!B.length) return '';
    const b = B[0];
    return `${this.hName(b.team_id)} lost ${fmt.n(b.pts, 0)}–${fmt.n(b.opp_pts, 0)} in week ${b.mp} with ${b.own.slice(0, 2).map((x) => x.name).join(' and ')} out: ${fmt.pct(b.p_flip, 0)} chance it flips with normal injuries.` + (b.would ? ` ${b.would}.` : '');
  },
  _tk_hweeks() {
    const G = this.vzHealthWeeks, W = this.hData?.week_rows || []; if (!G || W.length < 4) return '';
    const worst = W.reduce((a, b) => (b.cost - b.normal > a.cost - a.normal ? b : a));
    return `Worst injury week: ${this.hName(worst.team_id)} in week ${worst.mp}, ${fmt.n(worst.cost, 0)} pts lost (a roster like theirs normally loses ${fmt.n(worst.normal, 0)}).`;
  },
  _tk_scoregrid() {
    const W = this.regWeeks; if (W.length < 8) return '';
    const hi = this._tkTop(W, 'pts'), lo = this._tkTop(W, 'pts', 1);
    const tops = {}; W.forEach((w) => { if (w.rank === 1) tops[w.team_id] = (tops[w.team_id] || 0) + 1; });
    const most = Object.entries(tops).sort((a, b) => b[1] - a[1])[0];
    return `High: ${fmt.n(hi.pts)} by ${this.tname(hi.team_id)} (week ${hi.mp}). Low: ${fmt.n(lo.pts)} by ${this.tname(lo.team_id)} (week ${lo.mp}).` + (most && most[1] > 1 ? ` ${this.tname(+most[0])} has topped the week ${most[1]} times.` : '');
  },
  _tk_luckfr() {
    const R = this.vzLuckFranchise?.rows || []; if (R.length < 2) return '';
    const hi = R[0], lo = R[R.length - 1]; if (hi.tot <= 0 || lo.tot >= 0) return '';
    return `${hi.name} has won ${fmt.n(hi.tot, 1)} more games than its scores earned since 2021-22; ${lo.name} has lost ${fmt.n(Math.abs(lo.tot), 1)} it should have won.`;
  },
  _tk_scores() {
    const W = (this.S?.weeks || []).filter((w) => w.team_id === this.teamSel && w.result && w.week_avg != null);
    if (W.length < 2) return '';
    const above = W.filter((w) => w.pts > w.week_avg).length, best = this._tkTop(W, 'pts');
    const nm = this.tname(this.teamSel);
    return `${nm} beat the league average in ${above} of ${W.length} weeks. Best week: ${fmt.n(best.pts)} in week ${best.mp}.`;
  },
  // Team page: odds over the season
  _tk_odds() {
    const t = this.T, h = t && this.oddsSeries(t.team_id);
    if (!h || h.after.length < 2) return '';
    const P = h.playoff, n = P.length, first = P[0], last = P[n - 1];
    let lo = 0, hi = 0; P.forEach((p, i) => { if (p < P[lo]) lo = i; if (p > P[hi]) hi = i; });
    const pct = (p) => fmt.pct(p, 0), wk = (i) => (h.after[i] === 0 ? 'the start' : `week ${h.after[i]}`);
    const dir = last - first >= 0.05 ? 'climbed' : last - first <= -0.05 ? 'fell' : 'held steady';
    let s = `Playoff odds ${dir} from ${pct(first)} at ${wk(0)} to ${pct(last)} now.`;
    if (lo !== 0 && lo !== n - 1 && P[lo] < Math.min(first, last) - 0.05) s += ` Low point: ${pct(P[lo])} after ${wk(lo)}.`;
    else if (hi !== 0 && hi !== n - 1 && P[hi] > Math.max(first, last) + 0.05) s += ` Peak: ${pct(P[hi])} after ${wk(hi)}.`;
    return s;
  },
  // Coaching & style
  _tk_eff() {
    const T = this._tkTeams().filter((t) => t.efficiency != null); if (T.length < 2) return '';
    const hi = this._tkTop(T, 'efficiency'), lo = this._tkTop(T, 'efficiency', 1);
    const avg = T.reduce((s, t) => s + t.efficiency, 0) / T.length;
    return `${hi.name} captured the most of its best lineups (${fmt.pct(hi.efficiency)}); ${lo.name} the least (${fmt.pct(lo.efficiency)}). League average: ${fmt.pct(avg)}.`;
  },
  _tk_decisions() {
    const R = this.vzDecisions; if (R.length < 2) return '';
    const hi = R[0], lo = R[R.length - 1];
    const big = (r) => [...r.segs].sort((a, b) => Math.abs(b.v) - Math.abs(a.v))[0];
    const wn = (v) => this.wkWins(v, this.season, true);
    return `Best decisions: ${hi.name} (${hi.txt} vs average, ${wn(hi.net)}, mostly ${big(hi).label.toLowerCase()}). Worst: ${lo.name} (${lo.txt}, ${wn(lo.net)}, mostly ${big(lo).label.toLowerCase()}).`;
  },
  _tk_power() {
    const R = this.pwView === 'now' ? this.pwRows : []; if (R.length < 2) return '';
    const top = R[0], lab = Object.fromEntries(this.pwParts.map((p) => [p[0], p[1].toLowerCase()]));
    const big = (t, dir) => Object.entries(t.parts || {}).sort((a, b) => dir * (b[1] - a[1]))[0];
    const up = R.map((r) => ({ r, m: this.pwMove(r.t) })).filter((x) => x.m > 0).sort((a, b) => b.m - a.m)[0];
    const last = R[R.length - 1];
    const wn = (v) => this.wkWins(v, this.powerData?.season, true);
    let s = `${top.t.name} projects best from here (${top.txt}/wk vs average, ${wn(top.t.vs_avg)}), led by ${lab[big(top.t, 1)[0]]}.`;
    if (up) s += ` Biggest riser: ${up.r.t.name} (▲${up.m}${this.pwWhy(up.r.t) ? ': ' + this.pwWhy(up.r.t) : ''}).`;
    return s + ` ${last.t.name} trails (${wn(last.t.vs_avg)}), mostly on ${lab[big(last.t, -1)[0]]}.`;
  },
  _tk_difficulty() {
    const R = this.vzDifficulty.filter((r) => !r.inactive); if (R.length < 2) return '';
    const hi = R[0], lo = R[R.length - 1];
    const hard = [...R].sort((a, b) => b.dif - a.dif)[0], easy = [...R].sort((a, b) => a.dif - b.dif)[0];
    const wn = (v) => this.wkWins(v, this.season, true);
    let s = `${hi.name} beat a typical manager in the same spots by ${fmt.n(Math.abs(hi.net), 0)} pts a week (${wn(hi.net)}); ${lo.name} trailed by ${fmt.n(Math.abs(lo.net), 0)} (${wn(lo.net)}).`;
    s += ` Hardest calls: ${hard.name} (a typical manager loses ${fmt.n(hard.dif, 0)}/wk there; they came out ${hard.txt})`;
    return s + (easy.team_id !== hard.team_id ? `; easiest: ${easy.name} (${fmt.n(easy.dif, 0)}/wk).` : '.');
  },
  _tk_bench() {
    const T = this._tkTeams().filter((t) => t.bench_lost != null); if (T.length < 2) return '';
    const hi = this._tkTop(T, 'bench_lost'), lo = this._tkTop(T, 'bench_lost', 1);
    const wks = (t) => Math.max(1, t.w + t.l + t.t);
    return `${hi.name} left the most on the bench: ${fmt.n(hi.bench_lost)} pts, about ${fmt.n(hi.bench_lost / wks(hi))} a week. ${lo.name} left the least (${fmt.n(lo.bench_lost)}).`;
  },
  _tk_proc() {
    const R = this.processRows.filter((r) => r.pp != null); if (R.length < 2) return '';
    const hi = R.reduce((a, b) => (b.pp > a.pp ? b : a)), lo = R.reduce((a, b) => (b.pp < a.pp ? b : a));
    let s = `Best calls: ${hi.name} (better than ${Math.round(hi.pp * 100)}% of team-seasons). Shakiest: ${lo.name} (${Math.round(lo.pp * 100)}%).`;
    const gap = R.filter((r) => r.rp != null).map((r) => ({ r, d: r.pp - r.rp })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
    if (gap && Math.abs(gap.d) >= 0.25) s += ` ${gap.r.name}: process ${Math.round(gap.r.pp * 100)} vs Coaching % ${Math.round(gap.r.rp * 100)}, `
      + (gap.d > 0 ? 'good calls that hindsight makes look worse.' : 'results that look better than the calls behind them.');
    return s;
  },
  _tk_process() {
    const R = this.processRows; if (R.length < 2) return '';
    const unlucky = R.filter((r) => this.processQuad(r, R) === 'Good calls, bad breaks').map((r) => r.name);
    const lucky = R.filter((r) => this.processQuad(r, R) === 'Lucky breaks').map((r) => r.name);
    const out = [];
    if (unlucky.length) out.push(`Good calls that didn't pay off: ${unlucky.join(', ')}.`);
    if (lucky.length) out.push(`Results better than the calls: ${lucky.join(', ')}.`);
    return out.join(' ') || 'Every team’s results match its lineup calls: good calls paid off, rough ones didn’t.';
  },
  _tk_cap() {
    const C = this.S?.caps || []; if (C.length < 2) return '';
    const counts = {}; C.forEach((c) => { counts[c.cap] = (counts[c.cap] || 0) + 1; });
    const usual = +Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
    const lo = this._tkTop(C, 'cap', 1), hi = this._tkTop(C, 'cap');
    if (lo.cap === hi.cap) return `Every week so far has a ${usual}-game cap.`;
    return `Most weeks allow ${usual} games. The tightest is week ${lo.mp} (${lo.cap}); the roomiest week ${hi.mp} (${hi.cap}). More NBA game days = a bigger cap.`;
  },
  _tk_unused() {
    const W = this.regWeeks || []; if (!W.length) return '';
    const by = {}; W.forEach((w) => { by[w.team_id] = (by[w.team_id] || 0) + Math.max(0, (w.cap ?? 0) - (w.gp ?? 0)); });
    const R = Object.entries(by).map(([id, v]) => ({ name: this.tname(+id), v }));
    const hi = this._tkTop(R, 'v'), lo = this._tkTop(R, 'v', 1);
    if (!hi.v) return 'Every team used the full cap every week.';
    return `${hi.name} left the most games unused (${hi.v}); ${lo.name} the fewest (${lo.v}). Each unused game is roughly one player’s night of points given away.`;
  },
  _tk_var() {
    const R = this.varRows; if (R.length < 2) return '';
    const sw = this._tkTop(R, 'boom'), up = this._tkTop(R, 'vs_odds'), dn = this._tkTop(R, 'vs_odds', 1);
    return `Swingiest scorer: ${sw.name} (${sw.boom.toFixed(2)}× the league’s week-to-week swing). Most wins above the pregame odds: ${up.name} (${fmt.signed(up.vs_odds, 1)}); most below: ${dn.name} (${fmt.signed(dn.vs_odds, 1)}).`;
  },
  // Luck in detail
  _tk_pa() {
    const T = this._tkTeams().filter((t) => t.pa_vs_avg != null).map((t) => ({ ...t, pw: t.pa_vs_avg / Math.max(1, t.w + t.l + t.t) }));
    if (T.length < 2) return '';
    const hi = this._tkTop(T, 'pw'), lo = this._tkTop(T, 'pw', 1);
    return `${hi.name} has faced the hottest opponents (${fmt.signed(hi.pw, 0)} pts a week vs average); ${lo.name} the coldest (${fmt.signed(lo.pw, 0)}).`;
  },
  _tk_swap() {
    const M = this.S?.schedule_swap, T = this.teams || []; if (!M || T.length < 2) return '';
    let best = null;
    T.forEach((a) => T.forEach((b) => {
      const own = M[a.team_id]?.[a.team_id], r = M[a.team_id]?.[b.team_id];
      if (!own || !r || a.team_id === b.team_id) return;
      const d = r[0] - own[0];
      if (!best || Math.abs(d) > Math.abs(best.d)) best = { a, b, r, own, d };
    }));
    if (!best || !best.d) return 'No team’s record would change with anyone else’s schedule.';
    return `Biggest schedule effect: ${best.a.name} would be ${best.r[0]}–${best.r[1]} with ${this._tkPoss(best.b.name)} schedule, instead of ${best.own[0]}–${best.own[1]}.`;
  },
  _tk_absence() {
    const T = this._tkTeams().filter((t) => t.missed_pts != null); if (T.length < 2) return '';
    const hi = this._tkTop(T, 'missed_pts'), lo = this._tkTop(T, 'missed_pts', 1);
    return `${hi.name} lost the most to stars sitting out (${fmt.n(hi.missed_pts)} pts, ${this.totWins(-hi.missed_pts, this.season, true)}); ${lo.name} the least (${fmt.n(lo.missed_pts)}). The Health page has who and when.`;
  },
  _tk_components() {
    const T = this._tkTeams(); if (T.length < 2) return '';
    const L = { availability: 'who played', moves: 'roster moves', lineup: 'lineup & cap', breakouts: 'breakouts', hot_cold: 'hot/cold weeks' };
    const all = T.flatMap((t) => Object.keys(L).filter((k) => t[k] != null).map((k) => ({ name: t.name, k, v: t[k] })));
    if (!all.length) return '';
    const up = this._tkTop(all, 'v'), dn = this._tkTop(all, 'v', 1);
    const w = (v) => this.totWins(v, this.season, true);
    return `Biggest boost: ${this._tkPoss(up.name)} ${L[up.k]} (${fmt.signed(up.v, 0)} pts, ${w(up.v)}). Biggest drag: ${this._tkPoss(dn.name)} ${L[dn.k]} (${fmt.signed(dn.v, 0)} pts, ${w(dn.v)}).`;
  },
  // Records + team History tab
  _tk_finish() {
    const R = this.ownerSeasons.filter((s) => s.complete); if (!R.length) return '';
    const po = R.filter((s) => s.playoffs).length, ti = R.filter((s) => s.champion).length;
    const best = this._tkTop(R.filter((s) => s.rank_final), 'rank_final', 1);
    const nm = this.owner(this.ownerSel);
    return `${nm}: playoffs in ${po} of ${R.length} finished seasons${ti ? `, ${ti} title${ti > 1 ? 's' : ''}` : ''}. Best finish: ${fmt.ord(best.rank_final)} (${fmt.seasonLabel(best.season)}).`;
  },
  _tk_h2h() {
    const H = this.history?.h2h; if (!H) return '';
    let best = null;
    Object.entries(H).forEach(([a, row]) => Object.entries(row || {}).forEach(([b, r]) => {
      const g = r.w + r.l + r.t; if (a === b || g < 6) return;
      const p = (r.w + 0.5 * r.t) / g;
      if (!best || p > best.p || (p === best.p && g > best.g)) best = { a, b, r, p, g };
    }));
    if (!best) return '';
    return `Most one-sided rivalry: ${this.owner(best.a)} is ${best.r.w}–${best.r.l}${best.r.t ? '–' + best.r.t : ''} against ${this.owner(best.b)}.`;
  },
  // Draft grades
  _tk_draft() {
    const G = this.DR?.grades; if (!G?.length) return '';
    const hi = this._tkTop(G, 'vs_avg'), lo = this._tkTop(G, 'vs_avg', 1);
    const w = (v) => this.totWins(v, this.season, true);
    return `${this.drName(hi.team_id)} got the most out of its picks (${fmt.signed(hi.vs_avg, 0)} pts vs a typical pick at the same slots, ${w(hi.vs_avg)}); ${this.drName(lo.team_id)} the least (${fmt.signed(lo.vs_avg, 0)}, ${w(lo.vs_avg)}).`;
  },
};
