// Small dependency-free SVG charts for the dashboard: grouped bars, smooth lines and sparklines.
// Colours are never set here. Each series carries a class (dc-gross, dc-net, dc-cost, dc-profit,
// dc-discount, dc-refund) that css/layout.css maps to a --chart-* token, so both themes work.
//
//   const chart = mountChart(el, 'bar' | 'line');
//   chart.set({ label, categories: [{ label, title }], series: [{ key, name, values }], yTitle?, integer? });
//   (yTitle = rotated axis caption; integer = whole-number gridlines, for counts)
//   chart.destroy();
//
// The SVG is redrawn at the real pixel width of `el`, so text stays sharp and the chart follows
// window resizes and phone rotation.

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt2 = (v) => (Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const PHONE = 640;

// ---------------------------------------------------------------------------------------------
// Scale
// ---------------------------------------------------------------------------------------------
function niceStep(raw) {
  const exp = Math.floor(Math.log10(raw));
  const f = raw / 10 ** exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * 10 ** exp;
}

/** Round axis for the data. Always includes 0. With no data it is 0 to 5, like an empty chart should look. */
export function niceScale(minV, maxV, intervals = 5, integer = false) {
  if (!(maxV > 0) && !(minV < 0)) return { min: 0, max: 5, ticks: [0, 1, 2, 3, 4, 5] };
  const lo = Math.min(0, minV);
  const hi = Math.max(0, maxV);
  let step = niceStep((hi - lo) / intervals);
  if (integer) step = Math.max(1, Math.round(step));       // counts never get 0.5 gridlines
  const max = hi > 0 ? (Math.floor(hi / step) + 1) * step : 0;     // always a little headroom above the tallest bar
  const min = lo < 0 ? (Math.ceil(lo / step) - 1) * step : 0;
  const count = Math.round((max - min) / step);
  const ticks = Array.from({ length: count + 1 }, (_, i) => Number((min + i * step).toFixed(10)));
  return { min, max, ticks };
}

// Monotone cubic curve through the points: smooth, and never dips below 0 between two zeros.
function curve(pts) {
  const n = pts.length;
  if (!n) return '';
  if (n === 1) return `M${pts[0][0]},${pts[0][1]}`;
  const dx = []; const m = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0];
    m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
  }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) { t[i] = 0; t[i + 1] = 0; continue; }
    const a = t[i] / m[i]; const b = t[i + 1] / m[i];
    const s = a * a + b * b;
    if (s > 9) { const k = 3 / Math.sqrt(s); t[i] = k * a * m[i]; t[i + 1] = k * b * m[i]; }
  }
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${pts[i][0] + h},${pts[i][1] + t[i] * h} ${pts[i + 1][0] - h},${pts[i + 1][1] - t[i + 1] * h} ${pts[i + 1][0]},${pts[i + 1][1]}`;
  }
  return d;
}

// Bar with rounded outer end. Handles bars that go up (normal) or down (a negative value).
function barPath(x, base, tip, w) {
  let h = Math.abs(tip - base);
  if (!h) return '';
  h = Math.max(h, 2);                                   // a tiny value is still visible
  const end = tip < base ? base - h : base + h;
  const r = Math.min(5, w / 2, h);
  const up = tip < base;
  const e = up ? end + r : end - r;
  return `M${x},${base}V${e}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${e}V${base}Z`;
}

// ---------------------------------------------------------------------------------------------
// Frame (margins, axes, labels) shared by both chart types
// ---------------------------------------------------------------------------------------------
function frame(W, cfg, intervals) {
  const all = cfg.series.flatMap((s) => s.values);
  const scale = niceScale(Math.min(0, ...all), Math.max(0, ...all), intervals, cfg.integer);
  const widest = Math.max(...scale.ticks.map((v) => fmt2(v).length));
  const longest = Math.max(1, ...cfg.categories.map((c) => c.label.length));
  const m = {
    t: 12, r: 16,
    l: Math.max(48, Math.round(widest * 7.2 + 20)) + (cfg.yTitle ? 22 : 0),
    b: Math.round(longest * 6.4 * 0.72 + 22),            // room for labels turned 45 degrees
  };
  const H = cfg.height || (W < PHONE ? 290 : 360);
  const plotW = Math.max(40, W - m.l - m.r);
  const plotH = H - m.t - m.b;
  const n = cfg.categories.length;
  const band = plotW / n;
  const y = (v) => m.t + ((scale.max - v) / (scale.max - scale.min)) * plotH;
  return { W, H, m, scale, plotW, plotH, n, band, y, bottom: m.t + plotH };
}

function axes(f, cfg, { horizontalGrid }) {
  const { m, scale, band, n, y, bottom, W } = f;
  let out = '';
  scale.ticks.forEach((v) => {
    const yy = y(v).toFixed(1);
    if (horizontalGrid) out += `<line class="dc-grid" x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}"/>`;
    out += `<line class="dc-base" x1="${m.l - 6}" x2="${m.l}" y1="${yy}" y2="${yy}"/>`;
    out += `<text x="${m.l - 10}" y="${yy}" dy="4" text-anchor="end">${fmt2(v)}</text>`;
  });
  const step = Math.max(1, Math.ceil(18 / band));        // skip labels that would collide
  for (let i = 0; i <= n; i++) {
    const x = (m.l + i * band).toFixed(1);
    if (!horizontalGrid) out += `<line class="dc-vgrid" x1="${x}" x2="${x}" y1="${m.t}" y2="${bottom}"/>`;
    if (band >= 5 || i % step === 0) out += `<line class="dc-base" x1="${x}" x2="${x}" y1="${bottom}" y2="${bottom + 6}"/>`;
  }
  cfg.categories.forEach((c, i) => {
    if (i % step) return;
    const x = m.l + (i + 0.5) * band + 4;
    out += `<text x="${x.toFixed(1)}" y="${bottom + 16}" text-anchor="end" transform="rotate(-45 ${x.toFixed(1)} ${bottom + 16})">${esc(c.label)}</text>`;
  });
  out += `<line class="dc-base" x1="${m.l}" x2="${W - m.r}" y1="${bottom}" y2="${bottom}"/>`;
  if (cfg.yTitle) {
    const cy = ((m.t + bottom) / 2).toFixed(1);
    out += `<text class="dc-ytitle" x="12" y="${cy}" text-anchor="middle" transform="rotate(-90 12 ${cy})">${esc(cfg.yTitle)}</text>`;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Bars
// ---------------------------------------------------------------------------------------------
function drawBars(cfg, W) {
  const f = frame(W, cfg, W < PHONE ? 4 : 5);
  const { m, band, n, y, plotH } = f;
  const k = cfg.series.length;
  const gap = 3;
  const groupW = Math.min(band * 0.72, k * 22 + (k - 1) * gap);
  const barW = Math.max(2, (groupW - (k - 1) * gap) / k);
  const base = y(0);

  let bars = '';
  for (let i = 0; i < n; i++) {
    const x0 = m.l + i * band + (band - (barW * k + gap * (k - 1))) / 2;
    cfg.series.forEach((s, j) => {
      const d = barPath(x0 + j * (barW + gap), base, y(s.values[i] || 0), barW);
      if (d) bars += `<path class="dc-bar dc-${esc(s.key)}" d="${d}"/>`;
    });
  }
  const svg = `<svg class="dc-svg" width="${W}" height="${f.H}" viewBox="0 0 ${W} ${f.H}" role="img" aria-label="${esc(cfg.label)}">
    <rect class="dc-hoverband" x="0" y="${m.t}" width="${band}" height="${plotH}" hidden/>
    ${axes(f, cfg, { horizontalGrid: true })}${bars}</svg>`;
  return { svg, geo: { ...f, type: 'bar' } };
}

// ---------------------------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------------------------
function drawLines(cfg, W) {
  const f = frame(W, cfg, W < PHONE ? 4 : 5);
  const { m, band, n, y, bottom } = f;
  const px = (i) => m.l + (i + 0.5) * band;

  let lines = '';
  cfg.series.forEach((s) => {
    const pts = s.values.map((v, i) => [Number(px(i).toFixed(1)), Number(y(v).toFixed(1))]);
    lines += `<path class="dc-line dc-${esc(s.key)}" d="${curve(pts)}"/>`;
  });
  const dots = cfg.series.map((s) => `<circle class="dc-dot dc-${esc(s.key)}" r="4.5" hidden/>`).join('');
  const svg = `<svg class="dc-svg" width="${W}" height="${f.H}" viewBox="0 0 ${W} ${f.H}" role="img" aria-label="${esc(cfg.label)}">
    ${axes(f, cfg, { horizontalGrid: false })}${lines}
    <line class="dc-cross" y1="${m.t}" y2="${bottom}" hidden/>${dots}</svg>`;
  return { svg, geo: { ...f, type: 'line', px, n } };
}

// ---------------------------------------------------------------------------------------------
// Mount: draw at the real width, redraw on resize, show a tooltip on hover / touch
// ---------------------------------------------------------------------------------------------
export function mountChart(el, type) {
  let cfg = null; let W = 0; let geo = null; let raf = 0;

  const draw = () => {
    raf = 0;
    if (!cfg) return;
    W = W || Math.floor(el.clientWidth);
    if (!W) return;
    const out = type === 'bar' ? drawBars(cfg, W) : drawLines(cfg, W);
    geo = out.geo;
    el.innerHTML = `<div class="dc-wrap">${out.svg}<div class="dc-tip" hidden></div></div>`;
  };
  const schedule = () => { if (!raf) raf = requestAnimationFrame(draw); };

  const ro = new ResizeObserver(() => {
    const w = Math.floor(el.clientWidth);
    if (w && w !== W) { W = w; schedule(); }
  });
  ro.observe(el);

  const hide = () => {
    el.querySelectorAll('.dc-hoverband, .dc-cross, .dc-dot').forEach((n) => n.setAttribute('hidden', ''));
    el.querySelector('.dc-tip')?.setAttribute('hidden', '');
  };

  function show(e) {
    const svg = el.querySelector('.dc-svg');
    const tip = el.querySelector('.dc-tip');
    if (!svg || !tip || !geo || !cfg) return;
    const r = svg.getBoundingClientRect();
    const x = e.clientX - r.left;
    if (x < geo.m.l || x > geo.m.l + geo.plotW) { hide(); return; }
    const i = Math.max(0, Math.min(geo.n - 1, Math.floor((x - geo.m.l) / geo.band)));
    const cx = geo.m.l + (i + 0.5) * geo.band;

    if (geo.type === 'bar') {
      const band = svg.querySelector('.dc-hoverband');
      band.setAttribute('x', geo.m.l + i * geo.band);
      band.removeAttribute('hidden');
    } else {
      const cross = svg.querySelector('.dc-cross');
      cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.removeAttribute('hidden');
      svg.querySelectorAll('.dc-dot').forEach((d, j) => {
        d.setAttribute('cx', cx); d.setAttribute('cy', geo.y(cfg.series[j].values[i] || 0)); d.removeAttribute('hidden');
      });
    }

    tip.innerHTML = `<div class="dc-tip-title">${esc(cfg.categories[i].title || cfg.categories[i].label)}</div>${cfg.series.map((s) =>
      `<div class="dc-tip-row"><i class="dc-key dc-${esc(s.key)}"></i><span>${esc(s.name)}</span><strong>${fmt2(s.values[i])}</strong></div>`).join('')}`;
    tip.removeAttribute('hidden');
    const wrap = tip.parentElement.getBoundingClientRect();
    const tw = tip.offsetWidth; const th = tip.offsetHeight;
    const left = cx + 14 + tw > geo.W ? cx - 14 - tw : cx + 14;
    const top = Math.max(0, Math.min(e.clientY - wrap.top - th / 2, geo.H - th - 8));
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${top}px`;
  }

  el.addEventListener('pointermove', show);
  el.addEventListener('pointerdown', show);
  el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  const outside = (e) => { if (!el.contains(e.target)) hide(); };   // a tap elsewhere closes the touch tooltip
  document.addEventListener('pointerdown', outside);

  return {
    set(next) { cfg = next; schedule(); },
    destroy() {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown', outside);
      el.innerHTML = '';
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Sparklines (inside the headline cards)
// ---------------------------------------------------------------------------------------------

/** Smooth trend line. With no data it is a flat line, so an empty card still looks intentional. */
export function sparkline(values, { key, area = false } = {}) {
  const cls = `dc-${key}`;
  const hasData = values.length > 1 && values.some((v) => v !== 0);
  if (!hasData) return `<svg class="dc-spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true"><line class="dc-spark-line ${cls}" x1="0" x2="100" y1="18" y2="18"/></svg>`;
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const pts = values.map((v, i) => [Number(((i / (values.length - 1)) * 100).toFixed(2)), Number((32 - ((v - lo) / (hi - lo)) * 28).toFixed(2))]);
  const d = curve(pts);
  const fill = area ? `<path class="dc-spark-area ${cls}" d="${d}L100,36L0,36Z"/>` : '';
  return `<svg class="dc-spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">${fill}<path class="dc-spark-line ${cls}" d="${d}"/></svg>`;
}

/** A few small rounded bars: the latest periods that had a value. Empty string when there are none. */
export function sparkBars(values, { key } = {}) {
  const v = values.filter((x) => x > 0).slice(-6);
  if (!v.length) return '';
  const hi = Math.max(...v);
  const w = 7; const gap = 4; const H = 36;
  const bars = v.map((x, i) => {
    const h = Math.max(8, (x / hi) * H);
    return `<rect class="dc-spark-bar dc-${key}" x="${i * (w + gap)}" y="${H - h}" width="${w}" height="${h}" rx="3.5"/>`;
  }).join('');
  const W = v.length * w + (v.length - 1) * gap;
  return `<svg class="dc-spark dc-spark--bars" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true">${bars}</svg>`;
}
