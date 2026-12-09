// Global "Search pages, reports and settings" modal.
// Opened from the top-bar search icon (app.js) or Ctrl/Cmd+K.
// The index is built once from the same config the sidebar (nav.js) and Settings (settings.js)
// already use, so a new nav entry or settings pane is searchable automatically - nothing to
// maintain twice.
import { NAV } from '../nav.js';
import { GROUPS as SETTINGS_GROUPS } from '../views/settings.js';
import { ROUTE_RIGHT } from './rights.js';
import { hasRight } from './permissions.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// A handful of the most-used destinations, shown before the person has typed anything.
const SUGGESTED_HREFS = [
  '#dashboard', '#sales-summary?tab=sales-summary', '#sales-summary?tab=receipts', '#shifts',
  '#products', '#settings?section=sales-ops', '#settings?section=payment-tax', '#settings?section=business',
];

let index = null;

function buildIndex() {
  const out = [];
  const baseOf = (href) => href.split('?')[0];
  const allowed = (href) => { const r = ROUTE_RIGHT[baseOf(href)]; return !r || hasRight(r); };

  // ---- sidebar pages (Page / Report) ----
  NAV.forEach((node) => {
    if (node.href) {
      out.push({ title: node.label, breadcrumb: '', type: 'Page', icon: node.icon, href: node.href });
      return;
    }
    const type = node.key === 'reports' ? 'Report' : 'Page';
    if (node.items) {
      node.items.forEach((item) => out.push({ title: item.label, breadcrumb: node.label, type, icon: node.icon, href: item.href }));
    }
    if (node.sections) {
      node.sections.forEach((section) => section.items.forEach((item) => out.push({
        title: item.label, breadcrumb: `${node.label} \u203a ${section.label}`, type, icon: node.icon, href: item.href,
      })));
    }
  });

  // Settings itself
  out.push({ title: 'Settings', breadcrumb: '', type: 'Page', icon: 'sliders-horizontal', href: '#settings?section=shops' });

  // ---- settings panes (Setting) ----
  SETTINGS_GROUPS.forEach((group) => {
    const groupHref = `#settings?section=${group.items[0].key}`;
    out.push({ title: group.label, breadcrumb: 'Settings', type: 'Setting', icon: group.icon, href: groupHref });
    if (group.items.length > 1) {
      group.items.forEach((item) => out.push({
        title: item.label, breadcrumb: `Settings \u203a ${group.label}`, type: 'Setting', icon: item.icon,
        href: `#settings?section=${item.key}`,
      }));
    }
  });

  return out.filter((e) => allowed(e.href));
}

function getIndex() {
  // Rebuilt every time the modal opens (not cached across logins) so role changes are reflected.
  index = buildIndex();
  return index;
}

const TYPE_BADGE = { Page: 'Page', Report: 'Report', Setting: 'Setting' };

function rowHtml(entry, active) {
  return `
    <button type="button" class="cp-row ${active ? 'active' : ''}" data-cp-href="${esc(entry.href)}" role="option" aria-selected="${active}">
      <span class="cp-row-icon"><i data-lucide="${esc(entry.icon || 'file')}"></i></span>
      <span class="cp-row-body">
        <span class="cp-row-title">${esc(entry.title)}</span>
        ${entry.breadcrumb ? `<span class="cp-row-sub">${esc(entry.breadcrumb)}</span>` : ''}
      </span>
      <span class="cp-row-end">
        <span class="cp-type-badge">${esc(TYPE_BADGE[entry.type] || entry.type)}</span>
        ${active ? '<i data-lucide="corner-down-left" class="cp-enter-hint"></i>' : ''}
      </span>
    </button>`;
}

export function openSearchModal() {
  const entries = getIndex();
  let query = '';
  let results = SUGGESTED_HREFS.map((h) => entries.find((e) => e.href === h)).filter(Boolean);
  let activeIdx = 0;

  const backdrop = document.createElement('div');
  backdrop.className = 'cp-backdrop';
  backdrop.innerHTML = `
    <div class="cp-card" role="dialog" aria-modal="true" aria-label="Search">
      <div class="cp-input-row">
        <i data-lucide="search" class="cp-search-icon"></i>
        <input type="text" class="cp-input" id="cp-input" placeholder="Search pages, reports and settings" autocomplete="off" />
        <span class="cp-kbd">Esc</span>
        <button type="button" class="btn-icon" id="cp-close" aria-label="Close search"><i data-lucide="x"></i></button>
      </div>
      <div class="cp-results" id="cp-results" role="listbox"></div>
      <div class="cp-footer">
        <span><i data-lucide="arrow-up"></i><i data-lucide="arrow-down"></i> to move</span>
        <span><i data-lucide="corner-down-left"></i> to open</span>
        <span>Esc to close</span>
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  const input = backdrop.querySelector('#cp-input');
  const resultsEl = backdrop.querySelector('#cp-results');

  function paint() {
    const label = query ? '' : '<div class="cp-section-label">SUGGESTED</div>';
    resultsEl.innerHTML = label + (results.length
      ? results.map((e, i) => rowHtml(e, i === activeIdx)).join('')
      : '<div class="cp-empty">No matches. Try a different word.</div>');
    if (window.lucide) window.lucide.createIcons({ root: resultsEl });
    resultsEl.querySelector('.cp-row.active')?.scrollIntoView({ block: 'nearest' });
  }

  function runSearch() {
    const q = query.trim().toLowerCase();
    if (!q) { results = SUGGESTED_HREFS.map((h) => entries.find((e) => e.href === h)).filter(Boolean); }
    else {
      results = entries.filter((e) => e.title.toLowerCase().includes(q) || e.breadcrumb.toLowerCase().includes(q)).slice(0, 30);
    }
    activeIdx = 0;
    paint();
  }

  function go(href) {
    close();
    window.location.hash = href;
  }

  function close() {
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
  }

  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); if (results.length) { activeIdx = (activeIdx + 1) % results.length; paint(); } return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); if (results.length) { activeIdx = (activeIdx - 1 + results.length) % results.length; paint(); } return; }
    if (e.key === 'Enter') { e.preventDefault(); const picked = results[activeIdx]; if (picked) go(picked.href); }
  }

  input.oninput = (e) => { query = e.target.value; runSearch(); };
  backdrop.querySelector('#cp-close').onclick = close;
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  resultsEl.addEventListener('click', (e) => {
    const row = e.target.closest('[data-cp-href]');
    if (row) go(row.dataset.cpHref);
  });
  resultsEl.addEventListener('mousemove', (e) => {
    const row = e.target.closest('[data-cp-href]');
    if (!row) return;
    const i = [...resultsEl.querySelectorAll('[data-cp-href]')].indexOf(row);
    if (i !== -1 && i !== activeIdx) { activeIdx = i; paint(); }
  });

  document.addEventListener('keydown', onKey, true);
  if (window.lucide) window.lucide.createIcons({ root: backdrop });
  paint();
  input.focus();
}
