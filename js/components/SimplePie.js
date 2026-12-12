// A plain pie chart with the percentage on each slice and a centred legend underneath.
//   renderPie(el, [{ label, value }], { minLabel })   - every item keeps its own colour and appears in the legend, even at 0;
//   only slices above minLabel (share of the total, default 6%) get a percentage written on them
import { esc } from './format.js';

const COLORS = ['#7cb5ec', '#f0f56e', '#f7a35c', '#90ed7d', '#c39bd3', '#ff4d4d', '#2b2a4c', '#5d4037', '#dc143c', '#4ecdc4'];

export function renderPie(el, items, { minLabel = 0.06 } = {}) {
  const data = items.map((i, n) => ({ ...i, color: COLORS[n % COLORS.length] })).filter((i) => Number(i.value) > 0);
  const total = data.reduce((a, i) => a + Number(i.value), 0);
  if (!total) { el.innerHTML = '<div class="chart-empty"><p>No data to display.</p></div>'; return; }

  const R = 100; const C = 110;
  let acc = 0;
  const pt = (frac, r) => [C + r * Math.cos(2 * Math.PI * frac - Math.PI / 2), C + r * Math.sin(2 * Math.PI * frac - Math.PI / 2)];
  const slices = data.map((d, i) => {
    const frac = Number(d.value) / total;
    const start = acc; acc += frac;
    const [x1, y1] = pt(start, R); const [x2, y2] = pt(acc, R); const [tx, ty] = pt(start + frac / 2, R * 0.68);
    const path = frac >= 0.999 ? `M ${C} ${C - R} A ${R} ${R} 0 1 1 ${C - 0.01} ${C - R} Z`
      : `M ${C} ${C} L ${x1} ${y1} A ${R} ${R} 0 ${frac > 0.5 ? 1 : 0} 1 ${x2} ${y2} Z`;
    const pct = `${(frac * 100).toFixed(1)}%`;
    return `<path d="${path}" fill="${d.color}" stroke="var(--bg-card)" stroke-width="1.5"><title>${esc(d.label)}: ${pct}</title></path>
      ${frac > minLabel ? `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" class="sp-pct" text-anchor="middle" dominant-baseline="middle">${pct}</text>` : ''}`;
  }).join('');
  el.innerHTML = `
    <div class="sp">
      <svg viewBox="0 0 ${C * 2} ${C * 2}" class="sp-svg" role="img" aria-label="Share of the total">${slices}</svg>
      <div class="sp-legend">${items.map((d, n) => `<span class="sp-key"><i style="background:${COLORS[n % COLORS.length]}"></i>${esc(d.label)}</span>`).join('')}</div>
    </div>`;
}
