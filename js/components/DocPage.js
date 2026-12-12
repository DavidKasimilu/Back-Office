import { mountDateRangeFilter } from './DateRangeFilter.js';
import { Toast } from './Toast.js';
import { enhanceSelects } from './FilterSelect.js';
// Shared building blocks for full-page documents (GRN, PRN, PO, Transfers, ...):
// back-arrow header, list toolbar with filters, pager, print helper.
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const qtyFmt = (n) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 3 });

// The styles for document pages live in css/components.css ("Document pages").
// Kept as a no-op so the existing callers keep working.
export function ensureDocStyles() {}

// Header with a back arrow that is a real link (fast, works with the browser back button too).
export function docHeader({ title, backHref, badgeHtml = '', actionsHtml = '' }) {
  return `
    <div class="doc-head">
      <a href="${backHref}" class="doc-back" id="doc-back-link" title="Back to list" aria-label="Back to list"><i data-lucide="arrow-left"></i></a>
      <h3 class="doc-title">${title}</h3>
      ${badgeHtml}
      <div class="doc-actions">${actionsHtml}</div>
    </div>`;
}

// Search box + select filters + date range. Returns { getValues }.
export function listToolbar(el, { searchPlaceholder = 'Search...', selects = [], dates = true, onChange }) {
  el.innerHTML = `
    <div class="form-group doc-grow"><label>Search</label><input type="text" id="tb-search" placeholder="${esc(searchPlaceholder)}" /></div>
    ${selects.map((s) => `
      <div class="form-group"><label>${esc(s.label)}</label>
        <select data-filter="${s.key}">${s.options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>
      </div>`).join('')}
    ${dates ? `<div class="form-group"><label>Date</label><div id="tb-dates"></div></div>` : ''}
    <button type="button" class="btn btn-outline btn-sm" id="tb-clear">Clear</button>`;
  el.classList.add('doc-toolbar');
  enhanceSelects(el, 'select[data-filter]');        // the shared dropdown, not the phone's own picker

  let timer;
  const fire = () => onChange && onChange();
  el.querySelector('#tb-search').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(fire, 300); });
  el.querySelectorAll('select').forEach((x) => x.addEventListener('change', fire));
  // the SAME calendar picker the dashboard uses (shared component), starting with no date applied
  const dateCtl = dates
    ? mountDateRangeFilter(el.querySelector('#tb-dates'), { optional: true, variant: 'field', onChange: () => fire() })
    : null;
  el.querySelector('#tb-clear').onclick = () => {
    el.querySelector('#tb-search').value = '';
    el.querySelectorAll('select').forEach((s) => (s.selectedIndex = 0));
    if (dateCtl) dateCtl.setRange(null);
    fire();
  };
  return {
    getValues() {
      const v = { search: el.querySelector('#tb-search').value.trim(), from: '', to: '' };
      el.querySelectorAll('select[data-filter]').forEach((s) => (v[s.dataset.filter] = s.value));
      const r = dateCtl && dateCtl.getRange();
      if (r) { v.from = r.start; v.to = r.end; }
      return v;
    },
    destroy() { if (dateCtl) dateCtl.destroy(); },   // removes the calendar popover from <body>
  };
}

// Local start/end of a picked day as ISO strings (so the range matches the user's own day)
export const dayStartISO = (d) => new Date(`${d}T00:00:00`).toISOString();
export const dayEndISO = (d) => new Date(`${d}T23:59:59.999`).toISOString();

export function pager(el, { page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : page * pageSize + 1;
  const to = Math.min(total, (page + 1) * pageSize);
  el.className = 'doc-pager';
  el.innerHTML = `
    <span>${from}-${to} of ${total}</span>
    <span class="doc-pager-nav">
      <button class="btn btn-outline btn-sm" id="pg-prev" ${page <= 0 ? 'disabled' : ''}>Previous</button>
      <span>Page ${page + 1} / ${pages}</span>
      <button class="btn btn-outline btn-sm" id="pg-next" ${page + 1 >= pages ? 'disabled' : ''}>Next</button>
    </span>`;
  el.querySelector('#pg-prev').onclick = () => onPage(page - 1);
  el.querySelector('#pg-next').onclick = () => onPage(page + 1);
}

// Prints just the document (not the whole app) in a clean window
export function printDocument(title, bodyHtml) {
  const w = window.open('', '_blank');
  if (!w) { Toast.error('Allow pop-ups for this site to print.'); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>body{font-family:Arial,sans-serif;padding:24px;color:#111}h2{margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:16px}
    th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;font-size:13px}.r{text-align:right}.meta{display:grid;grid-template-columns:repeat(2,1fr);gap:4px 24px;font-size:13px;margin-top:12px}
    tfoot td{font-weight:bold;border-bottom:0}</style></head><body>${bodyHtml}</body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 250);
}

// map: { dbStatus: ['Label', 'css-class'] }
export const statusBadge = (map, s) => { const [l, c] = map[s] || [s, 'draft']; return `<span class="doc-status ${c}">${esc(l)}</span>`; };

// Runs a database action from a button: disables it, shows the error or success, then calls after().
export async function runAction(btn, fn, okMsg, after) {
  btn.disabled = true;
  const { error } = await fn();
  if (error) { btn.disabled = false; Toast.error(error.message); return false; }
  Toast.success(okMsg);
  if (after) await after();
  return true;
}
