/**
 * PieChart.js
 * Lightweight, zero-dependency SVG Pie / Donut Chart component for QuickSell POS analytics.
 */

export const PieChart = {
  // Vibrant color palette for slices
  colors: [
    '#0d9488', // Teal primary
    '#0284c7', // Sky blue
    '#6366f1', // Indigo
    '#8b5cf6', // Purple
    '#ec4899', // Pink
    '#f59e0b', // Amber
    '#10b981', // Emerald
    '#64748b'  // Slate
  ],

  /**
   * Render SVG Donut/Pie Chart into container
   * @param {HTMLElement|string} target - Container element or element ID
   * @param {Array<{label: string, value: number}>} items - Data series
   * @param {Object} options - Custom options (title, currency, height)
   */
  render(target, items = [], options = {}) {
    const container = typeof target === 'string' ? document.getElementById(target) : target;
    if (!container) return;

    const currency = options.currency || '';
    const title = options.title || 'Data Distribution';
    
    // Filter non-zero values
    const validItems = items.filter(i => Number(i.value) > 0);
    const total = validItems.reduce((acc, i) => acc + Number(i.value), 0);

    if (!validItems.length || total === 0) {
      container.innerHTML = `
        <div class="chart-empty">
          <p>No distribution data available for current selection.</p>
        </div>
      `;
      return;
    }

    let cumulativePercent = 0;
    const slices = validItems.map((item, idx) => {
      const val = Number(item.value);
      const percent = val / total;
      const startAngle = cumulativePercent * 360;
      cumulativePercent += percent;
      const endAngle = cumulativePercent * 360;

      const color = this.colors[idx % this.colors.length];

      // SVG Arc Coordinates (Radius 80, Center 100, 100)
      const x1 = 100 + 80 * Math.cos((Math.PI * (startAngle - 90)) / 180);
      const y1 = 100 + 80 * Math.sin((Math.PI * (startAngle - 90)) / 180);
      const x2 = 100 + 80 * Math.cos((Math.PI * (endAngle - 90)) / 180);
      const y2 = 100 + 80 * Math.sin((Math.PI * (endAngle - 90)) / 180);

      const largeArcFlag = percent > 0.5 ? 1 : 0;
      const pathData = percent >= 0.999
        ? `M 100 20 A 80 80 0 1 1 99.99 20 Z` // Full circle
        : `M 100 100 L ${x1} ${y1} A 80 80 0 ${largeArcFlag} 1 ${x2} ${y2} Z`;

      return {
        ...item,
        percent: (percent * 100).toFixed(1),
        color,
        pathData
      };
    });

    const svgSlices = slices.map(s => `
      <path d="${s.pathData}" fill="${s.color}" style="stroke:var(--bg-card)" stroke-width="2">
        <title>${s.label}: ${s.value.toLocaleString()} ${currency} (${s.percent}%)</title>
      </path>
    `).join('');

    const legendItems = slices.map(s => `
      <div class="pie-legend-row">
        <div class="pie-legend-name">
          <span class="pie-dot" style="background:${s.color};"></span>
          <span class="pie-legend-label">${s.label}</span>
        </div>
        <div class="pie-legend-value">
          ${Number(s.value).toLocaleString()} ${currency} <span class="pie-legend-pct">(${s.percent}%)</span>
        </div>
      </div>
    `).join('');

    container.innerHTML = `
      <div class="card pie-card">
        <h4 class="pie-title">${title}</h4>
        <div class="pie-body">
          <!-- SVG Pie / Donut Canvas -->
          <div class="pie-chart">
            <svg class="pie-svg" viewBox="0 0 200 200">
              ${svgSlices}
              <!-- Inner cutout for donut chart style -->
              <circle cx="100" cy="100" r="48" style="fill:var(--bg-card)" />
            </svg>
            <div class="pie-center">
              <span class="pie-center-label">Total</span>
              <span class="pie-center-value">${total.toLocaleString()}</span>
            </div>
          </div>

          <!-- Color Coded Legend -->
          <div class="pie-legend">
            ${legendItems}
          </div>
        </div>
      </div>
    `;
  }
};