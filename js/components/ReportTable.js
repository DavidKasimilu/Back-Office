// The list card used by Receipts and Shifts: actions on the left, search / refresh / column icons on
// the right, a plain table and a "Per page" footer.
//
// columns: [{ key, label, align, hidden, text(row), html?(row) }]
//   text() feeds search and export, html() (already escaped) is what the cell shows.
import { enhanceSelects } from './FilterSelect.js';
import { esc } from './format.js';
import { loadingState, errorState } from './States.js';
import { Exporter } from './Exporter.js';
import { Toast } from './Toast.js';

const PER_PAGE = [10, 25, 50, 100];

const iconBtn = (name, icon, title) =>
  `<button type="button" class="rt-icon" data-rt="${name}" title="${esc(title)}" aria-label="${esc(title)}"><i data-lucide="${icon}"></i></button>`;

/**
 * @param {HTMLElement} root
 * @param {object} opts - { id, columns, exportName, exportTitle, actions: [{ name, icon, title, onClick }],
 *   onRefresh, onView(rowId), onHover(rowId), onRowClick(rowId),
 *   header (html shown above the icons; may hold its own .rt-pop-wrap menus: data-rt + data-rt-menu, data-export),
 *   exportMenu (false hides the built-in Export dropdown; call exportAs() yourself), emptyText }
 */
export function createReportTable(root, { id, columns, exportName, exportTitle, actions = [], onRefresh, onView, onHover, onRowClick, header = '', exportMenu = true, emptyText = '' }) {
  const storeKey = `qs-columns-${id}`;
  let visible = new Set(columns.filter((c) => !c.hidden).map((c) => c.key));
  try {
    const saved = JSON.parse(localStorage.getItem(storeKey));
    const known = (saved || []).filter((k) => columns.some((c) => c.key === k));
    if (known.length) visible = new Set(known);
  } catch { /* storage unavailable: use the defaults */ }

  let rows = [];
  let search = '';
  let page = 1;
  let perPage = PER_PAGE[0];
  let selecting = false;
  let onSelection = null;
  const selected = new Set();

  root.innerHTML = `
    <div class="chart-box rt-card">
      ${header}
      <div class="rt-toolbar">
        <div class="rt-left">
          ${exportMenu ? `<div class="rt-pop-wrap">
            <button type="button" class="rt-export" data-rt="export">Export <i data-lucide="chevron-down"></i></button>
            <div class="st-menu rt-menu-left hidden" data-rt-menu="export">
              <button type="button" data-export="csv"><i data-lucide="file-spreadsheet"></i>CSV</button>
              <button type="button" data-export="pdf"><i data-lucide="file-text"></i>PDF</button>
            </div>
          </div>` : ''}
          ${actions.map((a) => iconBtn(a.name, a.icon, a.title)).join('')}
        </div>
        <div class="rt-right">
          <input type="search" class="rt-search hidden" placeholder="Search" aria-label="Search" />
          ${iconBtn('search', 'search', 'Search')}
          ${iconBtn('refresh', 'refresh-cw', 'Refresh')}
          <div class="rt-pop-wrap">
            ${iconBtn('columns', 'columns-3', 'Show or hide columns')}
            <div class="st-menu rt-columns hidden" data-rt-menu="columns">
              ${columns.map((c) => `<label><input type="checkbox" value="${c.key}" ${visible.has(c.key) ? 'checked' : ''} />${esc(c.label)}</label>`).join('')}
            </div>
          </div>
        </div>
      </div>
      <div class="table-wrap" data-rt-body></div>
      <div class="rt-footer" data-rt-footer></div>
    </div>`;

  const q = (s) => root.querySelector(s);
  const body = q('[data-rt-body]');
  const footer = q('[data-rt-footer]');
  const searchEl = q('.rt-search');
  const menus = [...root.querySelectorAll('[data-rt-menu]')];
  const shown = () => columns.filter((c) => visible.has(c.key));
  const textOf = (c, r) => String(c.text(r) ?? '');
  const matching = () => (!search ? rows : rows.filter((r) => columns.some((c) => textOf(c, r).toLowerCase().includes(search))));
  const icons = (el) => window.lucide?.createIcons({ root: el });
  const closeMenus = (except) => menus.forEach((m) => { if (m !== except) m.classList.add('hidden'); });
  const notify = () => onSelection?.([...selected]);

  function render() {
    const list = matching();
    const pages = Math.max(1, Math.ceil(list.length / perPage));
    page = Math.min(page, pages);
    const slice = list.slice((page - 1) * perPage, page * perPage);
    const cols = shown();
    const alignClass = { right: 'rt-a-right', center: 'rt-a-center' };
    const align = (c) => (alignClass[c.align] ? ` class="${alignClass[c.align]}"` : '');

    if (!list.length) {
      body.innerHTML = `<div class="st-empty">${rows.length ? 'Nothing matches your search.' : (emptyText || 'No records for these filters.')}</div>`;
    } else {
      const allOn = slice.every((r) => selected.has(r.id));
      body.innerHTML = `
        <table class="rt-table">
          <thead><tr>
            ${selecting ? `<th class="dt-check-col"><input type="checkbox" data-check-all aria-label="Select all on this page" ${allOn ? 'checked' : ''} /></th>` : ''}
            ${cols.map((c) => `<th${align(c)}>${esc(c.label)}</th>`).join('')}
          </tr></thead>
          <tbody>${slice.map((r) => `
            <tr data-id="${esc(r.id)}"${onRowClick ? ' class="rt-clickable"' : ''}>
              ${selecting ? `<td class="dt-check-col"><input type="checkbox" data-check aria-label="Select row" ${selected.has(r.id) ? 'checked' : ''} /></td>` : ''}
              ${cols.map((c) => `<td${align(c)}>${c.html ? c.html(r) : esc(textOf(c, r))}</td>`).join('')}
            </tr>`).join('')}
          </tbody>
        </table>`;
    }

    footer.innerHTML = `
      <label>Per page <select data-per-page>${PER_PAGE.map((n) => `<option ${n === perPage ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <span>Page ${page} of ${pages}</span>
      <button type="button" class="rt-icon" data-page="-1" aria-label="Previous page" ${page <= 1 ? 'disabled' : ''}><i data-lucide="chevron-left"></i></button>
      <button type="button" class="rt-icon" data-page="1" aria-label="Next page" ${page >= pages ? 'disabled' : ''}><i data-lucide="chevron-right"></i></button>`;
    enhanceSelects(footer, 'select[data-per-page]');
    icons(body);
    icons(footer);
  }

  function exportAs(type) {
    const list = matching();
    const cols = shown().filter((c) => c.key !== 'view');
    if (!list.length) { Toast.error('No data available to export.'); return; }
    // the PDF window builds HTML from these values, so they are escaped for it
    const clean = type === 'pdf' ? esc : (v) => v;
    const data = list.map((r) => Object.fromEntries(cols.map((c) => [c.label, clean(textOf(c, r))])));
    const defs = cols.map((c) => ({ label: c.label, key: c.label }));
    if (type === 'csv') Exporter.exportToCSV(`${exportName}.csv`, data, defs);
    else Exporter.exportToPDF(exportTitle, data, defs);
  }

  root.firstElementChild.addEventListener('click', (e) => {
    if (e.target.closest('.st-menu button')) closeMenus();
    const view = e.target.closest('[data-view]');
    if (view) { onView?.(view.closest('tr').dataset.id); return; }
    const tr = e.target.closest('tbody tr[data-id]');
    if (tr && onRowClick && !e.target.closest('input, button, a, label, select')) { onRowClick(tr.dataset.id); return; }
    const exp = e.target.closest('[data-export]');
    if (exp) { closeMenus(); exportAs(exp.dataset.export); return; }
    const pager = e.target.closest('[data-page]');
    if (pager) { page += Number(pager.dataset.page); render(); return; }

    const name = e.target.closest('[data-rt]')?.dataset.rt;
    if (!name) return;
    const menu = q(`[data-rt-menu="${name}"]`);
    if (menu) {
      closeMenus(menu);
      menu.classList.toggle('hidden');
    } else if (name === 'search') {
      searchEl.classList.toggle('hidden');
      if (!searchEl.classList.contains('hidden')) searchEl.focus();
      else { search = ''; searchEl.value = ''; page = 1; render(); }
    } else if (name === 'refresh') {
      onRefresh?.();
    } else {
      actions.find((a) => a.name === name)?.onClick();
    }
  });

  root.firstElementChild.addEventListener('change', (e) => {
    const t = e.target;
    if (t.matches('[data-per-page]')) { perPage = Number(t.value); page = 1; render(); return; }
    if (t.closest('[data-rt-menu="columns"]')) {
      if (t.checked) visible.add(t.value);
      else if (visible.size > 1) visible.delete(t.value);
      else { t.checked = true; return; }
      try { localStorage.setItem(storeKey, JSON.stringify([...visible])); } catch { /* not saved */ }
      render();
      return;
    }
    if (t.matches('[data-check-all]')) {
      body.querySelectorAll('tr[data-id]').forEach((tr) => (t.checked ? selected.add(tr.dataset.id) : selected.delete(tr.dataset.id)));
    } else if (t.matches('[data-check]')) {
      const rowId = t.closest('tr').dataset.id;
      if (t.checked) selected.add(rowId); else selected.delete(rowId);
    } else return;
    render();
    notify();
  });

  searchEl.addEventListener('input', () => {
    search = searchEl.value.trim().toLowerCase();
    page = 1;
    selected.clear(); // never keep rows selected that the person can no longer see
    notify();
    render();
  });

  if (onHover) {
    let last = null;
    body.addEventListener('pointerover', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr && tr !== last) { last = tr; onHover(tr.dataset.id); }
    });
  }

  const outside = (e) => { if (!e.target.closest?.('.rt-pop-wrap')) closeMenus(); };
  document.addEventListener('click', outside);
  icons(root);

  return {
    exportAs,
    setLoading(text) { body.innerHTML = loadingState(text); footer.innerHTML = ''; },
    setError(msg) { rows = []; body.innerHTML = errorState(esc(msg)); footer.innerHTML = ''; },
    setRows(next, { keepPage = false } = {}) {
      rows = next;
      if (!keepPage) page = 1;
      selected.clear();
      notify();
      render();
    },
    setSelecting(on, listener) {
      selecting = on;
      selected.clear();
      onSelection = on ? listener : null;
      render();
      notify();
    },
    destroy() { document.removeEventListener('click', outside); },
  };
}
