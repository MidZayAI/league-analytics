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

window.Share = {
  share: null, shareFmt: 'post', shareBusy: false, shareImg: null, shareBlob: null, shareErr: '', shareSeq: 0,

  get shareDims() { return SHARE_DIMS[this.shareFmt] || SHARE_DIMS.post; },
  get shareFile() {
    const s = this.share; if (!s) return 'share.png';
    const wk = this.odds?.mp ? `-wk${this.odds.mp}` : '';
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
