/* History › When luck matters: why the same player-luck percentile can be worth very different wins
   (luck_study.json, built by pipeline/luck_study.py). */
window.LuckStudy = {
  lkData: null, lkSort: 'timing',
  async loadLuckStudy() {
    if (!this.lkData) this.lkData = await fetch('data/luck_study.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json().then(rawData) : null)).catch(() => null);
  },
  get lkTeams() {
    const T = [...(this.lkData?.teams || [])];
    const k = this.lkSort;
    return T.sort((a, b) => (k === 'net' ? b.net - a.net : k === 'w' ? b.w - a.w : b.timing - a.timing));
  },
  lkWeekTxt(r) { return `${r.season - 1}-${String(r.season).slice(2)} · Wk ${r.mp}`; },
  lkHref(r) { return r.matchup_id != null ? `#/matchup/${r.season}/${r.mp}/${r.matchup_id}` : null; },
  lkWhy(r) {
    return r.near40 >= 2 ? `${r.near40} teams within 40 pts of ${fmt.n(r.pts)}` : r.near40 === 1 ? `nearest score ${fmt.n(r.gap, 0)} pts away`
      : `nearest score ${fmt.n(r.gap, 0)} pts away (spread out)`;
  },
  lkCrowdChart() {
    void this.themeTick;
    const C = this.lkData?.crowd || [];
    if (!C.length) return null;
    return {
      option: {
        ...base(), grid: { ...base().grid, top: 16, left: 8, right: 16, bottom: 36 },
        tooltip: { ...base().tooltip, trigger: 'item', formatter: (p) => { const x = C[p.dataIndex];
          return `<b>${x.label} other team${x.label === '1' ? '' : 's'} within 60 pts</b>` + tipRow('Avg luck worth', `±${fmt.n(x.w, 2)} W`)
            + tipRow('Avg luck points', `±${fmt.n(x.pts, 0)}`) + tipRow('Weeks', x.n); } },
        xAxis: catAxis(C.map((x) => x.label), { name: 'Other teams within 60 pts of your score', nameLocation: 'middle', nameGap: 24, nameTextStyle: { color: TOK('--muted'), fontSize: 11 } }),
        yAxis: axis({ type: 'value', axisLabel: { color: TOK('--muted'), fontSize: 11, formatter: (v) => `${v} W` } }),
        series: [{ type: 'bar', barWidth: 26, data: C.map((x) => ({ value: x.w, itemStyle: { color: TOK('--s1') } })),
          label: { show: true, position: 'top', color: TOK('--ink2'), fontSize: 11, formatter: (p) => `±${fmt.n(p.value, 2)}` } }],
      },
      table: { cols: [{ label: 'Teams within 60' }, { label: 'Avg luck worth (W)', num: 1 }, { label: 'Avg luck pts', num: 1 }, { label: 'Weeks', num: 1 }],
               rows: C.map((x) => [x.label, `±${fmt.n(x.w, 2)}`, `±${fmt.n(x.pts, 0)}`, x.n]) },
    };
  },
};
