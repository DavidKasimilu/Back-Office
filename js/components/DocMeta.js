// Small "document header" block for detail modals (number, date, who, notes, totals).
// Values are HTML-escaped; empty values are skipped.
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function docMeta(pairs) {
  const cells = pairs
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([label, v]) => `
      <div>
        <div class="meta-label">${esc(label)}</div>
        <div class="meta-value">${esc(v)}</div>
      </div>`)
    .join('');
  return `<div class="meta-grid">${cells}</div>`;
}

export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString() : '');
export const sum = (arr, fn) => (arr || []).reduce((t, x) => t + (Number(fn(x)) || 0), 0);
