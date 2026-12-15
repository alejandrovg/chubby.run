// Dependency-free SVG charts for the performance lab (index2.html).
// Extends the js/charts.js approach to what the lab needs: several series on
// one shared axis, a baseline band, diverging bars, a reference/plan line,
// shaded travel spans, a crosshair tooltip that lists every series at the
// hovered day (keyboard: focus + ←/→), and a table-view twin for each chart.
// Two measures with different scales never share a plot — callers stack panels.
const ChubbyPerfCharts = (() => {
  const NS = 'http://www.w3.org/2000/svg';
  const PAD_L = 44, PAD_R = 18;

  // The viewBox is as wide as the mount in CSS pixels, so tick text renders at its
  // real size in full-width and half-width cards alike. Charts redraw on resize.
  const widthOf = (mount) => { const w = Math.round(mount.clientWidth); return w >= 200 ? w : 720; };
  const live = new Map(); // mount -> { w, redraw }
  function track(mount, w, redraw) { live.set(mount, { w, redraw }); }
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      live.forEach((entry, mount) => {
        if (!mount.isConnected) { live.delete(mount); return; }
        if (widthOf(mount) !== entry.w) entry.redraw();
      });
    }, 150);
  });

  function el(tag, attrs = {}) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  }
  const isNum = (v) => typeof v === 'number' && isFinite(v);

  function niceTicks(min, max, count = 4) {
    if (min === max) { min -= 1; max += 1; }
    const span = max - min;
    const raw = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 0.5) || 10 * mag;
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = [];
    for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
    return { lo, hi, ticks };
  }

  function barPath(x, y0, w, y1, r) { // grows from the baseline y0 toward y1; rounded data end, square base
    const up = y1 < y0, h = Math.abs(y1 - y0);
    if (h < 0.5) return '';
    const rad = Math.max(0, Math.min(r, w / 2, h));
    if (up) return `M${x},${y0} L${x},${y1 + rad} Q${x},${y1} ${x + rad},${y1} L${x + w - rad},${y1} Q${x + w},${y1} ${x + w},${y1 + rad} L${x + w},${y0} Z`;
    return `M${x},${y0} L${x},${y1 - rad} Q${x},${y1} ${x + rad},${y1} L${x + w - rad},${y1} Q${x + w},${y1} ${x + w},${y1 - rad} L${x + w},${y0} Z`;
  }

  function tipFor(host) {
    let tip = host.querySelector(':scope > .pc-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'pc-tip';
      tip.setAttribute('role', 'status');
      host.appendChild(tip);
    }
    return tip;
  }

  function fillTip(tip, title, rows, extra) {
    tip.replaceChildren();
    const h = document.createElement('div');
    h.className = 'h';
    h.textContent = title;
    tip.appendChild(h);
    rows.forEach(({ color, value, label, dash }) => {
      const r = document.createElement('div');
      r.className = 'r';
      const key = document.createElement('i');
      key.style.background = dash ? 'none' : color;
      if (dash) key.style.borderTop = `2px dashed ${color}`;
      const b = document.createElement('b');
      b.textContent = value;
      const em = document.createElement('em');
      em.textContent = label;
      r.append(key, b, em);
      tip.appendChild(r);
    });
    if (extra) {
      const x = document.createElement('div');
      x.className = 'x';
      x.textContent = extra;
      tip.appendChild(x);
    }
  }

  function placeTip(tip, host, mount, VB_W, svgX, svgY) {
    const hr = host.getBoundingClientRect(), mr = mount.getBoundingClientRect();
    const scale = mr.width / VB_W;
    let left = mr.left - hr.left + svgX * scale;
    const half = Math.max(90, tip.offsetWidth / 2);
    left = Math.max(half, Math.min(hr.width - half, left));
    tip.style.left = `${left}px`;
    tip.style.top = `${mr.top - hr.top + svgY * scale}px`;
    tip.classList.add('is-visible');
  }

  function buildTable(wrap, caption, columns, rows) {
    if (!wrap) return;
    const table = document.createElement('table');
    const cap = document.createElement('caption');
    cap.textContent = caption;
    table.appendChild(cap);
    const thead = document.createElement('thead');
    const tr = document.createElement('tr');
    columns.forEach((c) => { const th = document.createElement('th'); th.textContent = c; tr.appendChild(th); });
    thead.appendChild(tr);
    table.appendChild(thead);
    const tbody = document.createElement('tbody');
    rows.forEach((r) => {
      const row = document.createElement('tr');
      r.forEach((c) => { const td = document.createElement('td'); td.textContent = c; row.appendChild(td); });
      tbody.appendChild(row);
    });
    table.appendChild(tbody);
    wrap.replaceChildren(table);
  }

  function empty(mount, msg, height = 160) {
    const VB_W = widthOf(mount);
    const svg = el('svg', { viewBox: `0 0 ${VB_W} ${height}` });
    const t = el('text', { x: VB_W / 2, y: height / 2, 'text-anchor': 'middle', class: 'pc-empty' });
    t.textContent = msg;
    svg.appendChild(t);
    mount.replaceChildren(svg);
  }

  /**
   * cfg: {
   *   x: [keys], tickLabel(key, i) -> string|null, tipTitle(key, i) -> string, extra(i) -> string|null,
   *   height, padB, y: { min, max, zero, fmt, ticks }, band: { lo:[], hi:[], label },
   *   shade: [[i0, i1], ...], refs: [{ value, label }],
   *   series: [{ label, values:[], color, type:'line'|'bar'|'dot'|'plan'|'diverge', fmt, pos, neg }],
   *   caption, table: { columns, rows } (optional override), endLabel: bool
   * }
   */
  function plot(mount, tableWrap, cfg) {
    const VB_W = widthOf(mount);
    track(mount, VB_W, () => plot(mount, null, cfg));
    const n = cfg.x.length;
    const hasData = cfg.series.some((s) => s.values.some(isNum));
    if (!n || !hasData) return empty(mount, cfg.emptyText || 'No data in this range yet.', cfg.height || 180);

    const H = cfg.height || 220, padT = 14, padB = cfg.padB ?? 26;
    const padR = cfg.endLabel ? 64 : PAD_R;
    const plotW = VB_W - PAD_L - padR, plotH = H - padT - padB;
    const slot = plotW / n;
    const xc = (i) => PAD_L + slot * (i + 0.5);

    const vals = [];
    cfg.series.forEach((s) => s.values.forEach((v) => isNum(v) && vals.push(v)));
    if (cfg.band) [...cfg.band.lo, ...cfg.band.hi].forEach((v) => isNum(v) && vals.push(v));
    (cfg.refs || []).forEach((r) => vals.push(r.value));
    let min = cfg.y?.min ?? Math.min(...vals), max = cfg.y?.max ?? Math.max(...vals);
    if (cfg.y?.zero !== false && cfg.series.some((s) => s.type === 'bar' || s.type === 'diverge')) { min = Math.min(0, min); max = Math.max(0, max); }
    if (cfg.y?.pad) { const p = (max - min) * cfg.y.pad; min -= p; max += p; }
    const { lo, hi, ticks } = niceTicks(min, max, cfg.y?.ticks || 4);
    const yFor = (v) => padT + plotH - ((v - lo) / (hi - lo || 1)) * plotH;
    const fmtY = cfg.y?.fmt || ((v) => String(Math.round(v * 10) / 10));

    const svg = el('svg', { viewBox: `0 0 ${VB_W} ${H}`, role: 'img', 'aria-label': cfg.caption, tabindex: '0' });

    // shaded spans (e.g. days away from home) sit behind everything
    (cfg.shade || []).forEach(([a, b]) => {
      svg.appendChild(el('rect', { x: PAD_L + slot * a, y: padT, width: Math.max(1, slot * (b - a + 1)), height: plotH, class: 'pc-shade' }));
    });

    ticks.forEach((t) => {
      const y = yFor(t);
      svg.appendChild(el('line', { x1: PAD_L, x2: VB_W - padR, y1: y, y2: y, class: t === 0 ? 'pc-axis' : 'pc-grid' }));
      const lab = el('text', { x: PAD_L - 8, y: y + 3, 'text-anchor': 'end', class: 'pc-tick' });
      lab.textContent = fmtY(t);
      svg.appendChild(lab);
    });
    svg.appendChild(el('line', { x1: PAD_L, x2: VB_W - padR, y1: padT + plotH, y2: padT + plotH, class: 'pc-axis' }));

    // x ticks
    let lastTickX = -Infinity;
    cfg.x.forEach((key, i) => {
      const label = cfg.tickLabel ? cfg.tickLabel(key, i) : null;
      if (!label || padB < 20) return; // stacked upper panels share the lower panel's axis labels
      const x = xc(i);
      if (x - lastTickX < 46) return;
      lastTickX = x;
      svg.appendChild(el('line', { x1: x, x2: x, y1: padT + plotH, y2: padT + plotH + 4, class: 'pc-axis' }));
      const t = el('text', { x, y: H - padB + 17, 'text-anchor': 'middle', class: 'pc-tick' });
      t.textContent = label;
      svg.appendChild(t);
    });

    // baseline band
    if (cfg.band) {
      let d = '', open = false, segStart = [];
      const flush = () => { if (segStart.length) { d += segStart.reverse().join(' ') + ' Z '; segStart = []; } open = false; };
      cfg.x.forEach((_, i) => {
        const l = cfg.band.lo[i], h = cfg.band.hi[i];
        if (!isNum(l) || !isNum(h)) { flush(); return; }
        d += `${open ? 'L' : 'M'}${xc(i)},${yFor(h)} `;
        segStart.push(`L${xc(i)},${yFor(l)}`);
        open = true;
      });
      flush();
      svg.appendChild(el('path', { d, fill: 'var(--band)' }));
    }

    (cfg.refs || []).forEach((r) => {
      const y = yFor(r.value);
      svg.appendChild(el('line', { x1: PAD_L, x2: VB_W - padR, y1: y, y2: y, stroke: 'var(--s-gray)', 'stroke-width': 1 }));
      const t = el('text', { x: VB_W - padR, y: y - 5, 'text-anchor': 'end', class: 'pc-tick pc-reflabel' });
      t.textContent = r.label;
      svg.appendChild(t);
    });

    const zeroY = yFor(Math.max(lo, Math.min(hi, 0)));
    const barW = Math.max(1, Math.min(24, slot - (slot > 4 ? 2 : 0.4)));
    const markers = [];

    cfg.series.forEach((s) => {
      if (s.type === 'bar' || s.type === 'diverge') {
        s.values.forEach((v, i) => {
          if (!isNum(v) || v === 0) return;
          const color = s.type === 'diverge' ? (v >= 0 ? s.pos : s.neg) : s.color;
          const d = barPath(xc(i) - barW / 2, zeroY, barW, yFor(v), barW >= 6 ? 4 : 0);
          if (d) svg.appendChild(el('path', { d, fill: color, opacity: s.opacity ?? 1 }));
        });
      } else if (s.type === 'dot') {
        s.values.forEach((v, i) => {
          if (!isNum(v)) return;
          svg.appendChild(el('circle', { cx: xc(i), cy: yFor(v), r: 4.5, fill: s.color, stroke: 'var(--bg)', 'stroke-width': 2 }));
        });
      } else {
        let d = '', pen = false;
        s.values.forEach((v, i) => {
          if (!isNum(v)) { if (!s.bridge) pen = false; return; }
          d += `${pen ? 'L' : 'M'}${xc(i).toFixed(1)},${yFor(v).toFixed(1)} `;
          pen = true;
        });
        const attrs = { d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' };
        if (s.type === 'plan') Object.assign(attrs, { 'stroke-dasharray': '5 5', 'stroke-width': 1.5 });
        svg.appendChild(el('path', attrs));
        const m = el('circle', { r: 4.5, fill: s.color, stroke: 'var(--bg)', 'stroke-width': 2, visibility: 'hidden' });
        svg.appendChild(m);
        markers.push({ s, m });
        if (cfg.endLabel && s === cfg.series.find((x) => x.type === 'line' || !x.type)) {
          let li = -1; s.values.forEach((v, i) => { if (isNum(v)) li = i; });
          if (li >= 0) {
            svg.appendChild(el('circle', { cx: xc(li), cy: yFor(s.values[li]), r: 4, fill: s.color, stroke: 'var(--bg)', 'stroke-width': 2 }));
            const t = el('text', { x: xc(li) + 9, y: yFor(s.values[li]) + 4, class: 'pc-endlabel' });
            t.textContent = (s.fmt || fmtY)(s.values[li]);
            svg.appendChild(t);
          }
        }
      }
    });

    // hover layer: crosshair snaps to the nearest day, tooltip lists every series
    const cross = el('line', { y1: padT, y2: padT + plotH, class: 'pc-cross', visibility: 'hidden' });
    svg.appendChild(cross);
    const hit = el('rect', { x: PAD_L, y: padT, width: plotW, height: plotH, fill: 'transparent' });
    svg.appendChild(hit);
    const host = mount.closest('.v2-card') || mount.parentElement;
    const tip = tipFor(host);
    let active = n - 1;

    function show(i) {
      active = Math.max(0, Math.min(n - 1, i));
      const x = xc(active);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
      let topY = padT + plotH;
      markers.forEach(({ s, m }) => {
        const v = s.values[active];
        if (isNum(v)) { m.setAttribute('cx', x); m.setAttribute('cy', yFor(v)); m.setAttribute('visibility', 'visible'); topY = Math.min(topY, yFor(v)); }
        else m.setAttribute('visibility', 'hidden');
      });
      const rows = [];
      cfg.series.forEach((s) => {
        const v = s.values[active];
        if (!isNum(v)) return;
        const color = s.type === 'diverge' ? (v >= 0 ? s.pos : s.neg) : s.color;
        rows.push({ color, value: (s.fmt || fmtY)(v), label: s.label, dash: s.type === 'plan' });
        if (s.type === 'bar' || s.type === 'diverge' || s.type === 'dot') topY = Math.min(topY, yFor(v));
      });
      if (cfg.band && isNum(cfg.band.lo[active])) {
        rows.push({ color: 'rgba(242,242,240,.25)', value: `${fmtY(cfg.band.lo[active])}–${fmtY(cfg.band.hi[active])}`, label: cfg.band.label });
      }
      fillTip(tip, cfg.tipTitle ? cfg.tipTitle(cfg.x[active], active) : String(cfg.x[active]), rows, cfg.extra ? cfg.extra(active) : null);
      placeTip(tip, host, mount, VB_W, x, Math.max(padT + 10, topY));
    }
    function hide() {
      cross.setAttribute('visibility', 'hidden');
      markers.forEach(({ m }) => m.setAttribute('visibility', 'hidden'));
      tip.classList.remove('is-visible');
    }
    const idxFromEvent = (e) => {
      const r = svg.getBoundingClientRect();
      const sx = ((e.clientX - r.left) / r.width) * VB_W;
      return Math.floor((sx - PAD_L) / slot);
    };
    hit.addEventListener('pointermove', (e) => show(idxFromEvent(e)));
    hit.addEventListener('pointerdown', (e) => show(idxFromEvent(e)));
    hit.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => show(active));
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft') { show(active - 1); e.preventDefault(); }
      if (e.key === 'ArrowRight') { show(active + 1); e.preventDefault(); }
      if (e.key === 'Home') { show(0); e.preventDefault(); }
      if (e.key === 'End') { show(n - 1); e.preventDefault(); }
    });

    mount.replaceChildren(svg);

    if (tableWrap) {
      if (cfg.table) buildTable(tableWrap, cfg.caption, cfg.table.columns, cfg.table.rows);
      else {
        const cols = ['Date', ...cfg.series.map((s) => s.label)];
        if (cfg.band) cols.push(cfg.band.label);
        const rows = [];
        for (let i = n - 1; i >= 0; i--) {
          if (!cfg.series.some((s) => isNum(s.values[i]))) continue;
          const r = [cfg.tipTitle ? cfg.tipTitle(cfg.x[i], i) : String(cfg.x[i]), ...cfg.series.map((s) => (isNum(s.values[i]) ? (s.fmt || fmtY)(s.values[i]) : '—'))];
          if (cfg.band) r.push(isNum(cfg.band.lo[i]) ? `${fmtY(cfg.band.lo[i])}–${fmtY(cfg.band.hi[i])}` : '—');
          rows.push(r);
        }
        buildTable(tableWrap, cfg.caption, cols, rows);
      }
    }
  }

  /** Thin home/away strip aligned with plot()'s x-axis. cfg: { x, cls(i), tip(i) -> [title, text], label } */
  function strip(mount, cfg) {
    const n = cfg.x.length;
    if (!n) { mount.replaceChildren(); return; }
    const VB_W = widthOf(mount);
    track(mount, VB_W, () => strip(mount, cfg));
    const H = 30, padR = cfg.endLabel ? 64 : PAD_R;
    const plotW = VB_W - PAD_L - padR, slot = plotW / n;
    const svg = el('svg', { viewBox: `0 0 ${VB_W} ${H}`, class: 'pc-strip', role: 'img', 'aria-label': cfg.label });
    const lab = el('text', { x: PAD_L - 8, y: 15, 'text-anchor': 'end', class: 'pc-tick' });
    lab.textContent = 'Away';
    svg.appendChild(lab);
    // merge runs of the same class into one rect (a 2px gap reads as noise at day scale)
    let i = 0;
    while (i < n) {
      const c = cfg.cls(i);
      let j = i; while (j + 1 < n && cfg.cls(j + 1) === c) j++;
      svg.appendChild(el('rect', { x: PAD_L + slot * i, y: 6, width: Math.max(0.8, slot * (j - i + 1)), height: 12, class: c }));
      i = j + 1;
    }
    const hit = el('rect', { x: PAD_L, y: 0, width: plotW, height: H, fill: 'transparent' });
    svg.appendChild(hit);
    const host = mount.closest('.v2-card') || mount.parentElement;
    const tip = tipFor(host);
    hit.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      const k = Math.max(0, Math.min(n - 1, Math.floor((((e.clientX - r.left) / r.width) * VB_W - PAD_L) / slot)));
      const [title, text] = cfg.tip(k);
      fillTip(tip, title, [], text);
      placeTip(tip, host, mount, VB_W, PAD_L + slot * (k + 0.5), 6);
    });
    hit.addEventListener('pointerleave', () => tip.classList.remove('is-visible'));
    mount.replaceChildren(svg);
  }

  /** Mini sparkline for a stat tile (de-emphasis gray, latest point in the accent). */
  function spark(svgEl, values, color) {
    const pts = values.map((v, i) => [i, v]).filter(([, v]) => isNum(v));
    svgEl.replaceChildren();
    if (pts.length < 2) return;
    const W = 120, H = 28, min = Math.min(...pts.map((p) => p[1])), max = Math.max(...pts.map((p) => p[1]));
    const x = (i) => 4 + (i / (values.length - 1)) * (W - 8);
    const y = (v) => 4 + (1 - (v - min) / (max - min || 1)) * (H - 8);
    svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svgEl.setAttribute('preserveAspectRatio', 'none');
    svgEl.appendChild(el('path', { d: pts.map(([i, v], k) => `${k ? 'L' : 'M'}${x(i)},${y(v)}`).join(' '), 'vector-effect': 'non-scaling-stroke' }));
    const [li, lv] = pts[pts.length - 1];
    svgEl.appendChild(el('circle', { cx: x(li), cy: y(lv), r: 3, fill: color }));
  }

  return { plot, strip, spark };
})();
