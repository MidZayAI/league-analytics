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
    const row = (r, season, o) => ({ key: r.team_id, rank: r.rank, logo: this.logoOf(r.team_id, season), name: r.name || this.team(r.team_id, season)?.name || '', mine: this.isMine(r.team_id, season),
      sub: r.sub || '', pills: [], segs: [], marks: [], mid: false, txt: r.txt, color: tone(r.tone), ...o });
    const S = this.season, sl = (s) => `${fmt.seasonLabel(s)} season`;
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
      const k = this.pwKey, T = this.pwTeams, ps = this.powerData?.season, V = T.map((t) => t[k] || 0), hi = Math.max(...V), lo = Math.min(...V);
      const view = this.pwView === 'playoff' ? 'Playoff push' : this.pwRoster ? 'Roster only' : 'Now';
      o = { head: 'Power rankings', sub: `${sl(ps)} · ${view} · ${this.pwScoreLabel()}`,
        rows: T.map((t) => { const mv = this.pwMove(t), g = t.grades[k];
          return row({ ...t, rank: t.ranks[k] }, ps, { txt: fmt.n(t[k]), color: 'var(--ink)',
            sub: `${this.pwRec(t)} · title ${this.pwPct(t.title)}` + (mv ? ` · ${mv > 0 ? '▲' : '▼'}${Math.abs(mv)} ${this.pwMoveLabel()}` : ''),
            pills: g ? [pill(`Grade ${g}`, `color-mix(in srgb, ${this.drGradeColor(g)} 20%, transparent)`, this.drGradeColor(g))] : [],
            segs: [`left: 0; width: ${(12 + (88 * ((t[k] || 0) - lo)) / Math.max(1, hi - lo)).toFixed(1)}%; background: ${this.teamColor(t.team_id, ps)}`] }); }) };
    } else if (which === 'health') {
      const hs = this.hSeason, bad = (p) => `color-mix(in srgb, var(--bad) ${p}%, var(--surface))`;
      o = { head: 'Health vs normal', sub: `${sl(hs)} · points a week vs a normal injury load`, note: this.tk('health'),
        key: [['Long injuries', bad(78)], ['After a drop', bad(55)], ['Short', bad(35)], ['Normal', 'var(--ink)']],
        rows: this.vzHealth.map((r) => row(r, hs, { sub: `lost ${fmt.n(r.cost_w, 0)}/wk vs ${fmt.n(r.normal_w, 0)} normal`,
          pills: r.pct != null ? [pill(`Healthier than ${Math.round(r.pct * 100)}%`, this.pctTone(r.pct).bg, this.pctTone(r.pct).color)] : [],
          segs: [`${r.long}; background: ${bad(78)}`, `${r.ghost}; background: ${bad(55)}`, `${r.short}; background: ${bad(35)}`],
          marks: [{ cls: 'tick', style: r.norm }] })) };
    } else if (which === 'decisions') {
      o = { head: 'Coaching vs decisions', sub: `${sl(S)} · decisions in pts a week vs league average`, note: this.tk('decisions'),
        key: [...this.vzDecKeys.map((k) => [k[1], k[2]]), ['centre = average', 'var(--muted)']],
        rows: this.vzDecisions.map((r) => row(r, S, { mid: true, segs: r.segs.map((g) => g.style + '; border-radius: 3px'),
          pills: [r.effTxt && pill(r.effTxt, r.effTone.bg, r.effTone.color), r.decTxt && pill(r.decTxt, r.decTone.bg, r.decTone.color)].filter(Boolean) })) };
    } else if (which === 'h2h') {
      const H = this.vzH2h; if (!H) return;
      o = { kind: 'grid', head: 'All-time head-to-head', sub: 'Row team vs column team · regular season + playoffs', note: this.tk('h2h'), grid: H };
    }
    if (!o) return;
    this.shareStart({ kind: 'rows', slug: which === 'h2h' ? 'all-time' : fmt.seasonLabel(which === 'health' ? this.hSeason : which === 'power' ? this.powerData?.season : this.season), page: which === 'h2h' ? 'head-to-head' : which, title: o.head, ...o });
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
      const opts = { width, height, pixelRatio: 1, style: { position: 'static', left: '0', top: '0', margin: '0' } };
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
