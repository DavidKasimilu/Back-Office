// Underlined dropdown used by the filter cards (Receipts). A button that shows the chosen option and
// opens a menu under it, with an optional search box for long lists.
//
//   const sel = mountFilterSelect(host, {
//     options: [{ value, label, sub? }], value, icon?, search?: 'Search customers', align?: 'right',
//     onChange: (value) => {},
//   });
//   sel.setValue(v); sel.setOptions(options); sel.destroy();
//
// enhanceSelect(selectEl, { search? }) swaps an existing native <select> for the same dropdown, keeping
// the <select> in the DOM (hidden) so code that reads .value / sets .value / listens for "change" keeps
// working. This is what the filter bars on every page use, so Android never shows its own picker.
//
// Looks come from the .dash-field / .dash-menu / .fs-* rules in css/components.css, so the menu
// matches the date and time dropdowns next to it.
import { esc } from './format.js';

export function mountFilterSelect(host, { options = [], value, icon = '', search = '', searchMin = 0, align = 'left', label = '', onChange } = {}) {
  let opts = options;
  let current = value ?? opts[0]?.value;
  let open = false;

  host.classList.add('fs');
  host.innerHTML = `
    <button type="button" class="dash-field" aria-haspopup="listbox" aria-expanded="false"${label ? ` aria-label="${esc(label)}"` : ''}>
      ${icon ? `<i data-lucide="${esc(icon)}"></i>` : ''}<span class="dash-field-text"></span><i class="dash-caret"></i>
    </button>
    <div class="dash-menu fs-menu${align === 'right' ? ' fs-menu--right' : ''}" hidden>
      ${search ? `<input type="search" class="fs-search" placeholder="${esc(search)}" aria-label="${esc(search)}" autocomplete="off" />` : ''}
      <div class="fs-list" role="listbox"></div>
    </div>`;
  const btn = host.querySelector('.dash-field');
  const text = host.querySelector('.dash-field-text');
  const menu = host.querySelector('.fs-menu');
  const list = host.querySelector('.fs-list');
  const input = host.querySelector('.fs-search');

  const labelOf = (v) => opts.find((o) => o.value === v)?.label ?? '';

  function paintList() {
    const q = (input?.value || '').trim().toLowerCase();
    const shown = opts.filter((o) => !q || `${o.label} ${o.sub || ''}`.toLowerCase().includes(q));
    list.innerHTML = shown.length
      ? shown.map((o) => `<button type="button" role="option" class="fs-item" data-value="${esc(o.value)}" aria-selected="${o.value === current}">
          ${esc(o.label)}${o.sub ? `<span class="fs-sub">(${esc(o.sub)})</span>` : ''}</button>`).join('')
      : '<div class="fs-none">No matches</div>';
  }
  // the search box only shows once the list is long enough to need it (searchMin = 0: always)
  const syncSearch = () => { if (input) input.hidden = opts.length <= searchMin; };
  function paint() { text.textContent = labelOf(current); syncSearch(); paintList(); }

  // The menu is fixed-positioned against the button, so a card or table with overflow:hidden can never
  // clip it, and it opens upward when there is no room below (e.g. the per-page picker under a table).
  function place() {
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth; const vh = window.innerHeight;
    const w = Math.min(Math.max(r.width, align === 'right' ? 160 : 220), vw - 16);
    const left = Math.max(8, Math.min(align === 'right' ? r.right - w : r.left, vw - w - 8));
    const below = vh - r.bottom - 8; const above = r.top - 8;
    const up = below < 200 && above > below;
    Object.assign(menu.style, {
      position: 'fixed', left: `${left}px`, right: 'auto', width: `${w}px`,
      maxHeight: `${Math.max(120, Math.min(320, up ? above : below))}px`,
      top: up ? 'auto' : `${r.bottom + 2}px`, bottom: up ? `${vh - r.top + 2}px` : 'auto',
    });
  }
  const onMove = (e) => { if (open && !menu.contains(e.target)) place(); };

  function setOpen(on) {
    open = on;
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) {
      place();
      window.addEventListener('scroll', onMove, true);
      window.addEventListener('resize', onMove);
      if (input) { input.value = ''; paintList(); if (!input.hidden && window.matchMedia('(pointer: fine)').matches) input.focus(); }  // no keyboard pop-up on phones
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    } else {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
    }
  }
  function choose(v) {
    const changed = v !== current;
    current = v;
    paint();
    setOpen(false);
    btn.focus();
    if (changed) onChange?.(v);
  }

  btn.addEventListener('click', () => setOpen(!open));
  list.addEventListener('click', (e) => {
    const item = e.target.closest('.fs-item');
    if (item) choose(item.dataset.value);
  });
  input?.addEventListener('input', paintList);
  input?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const first = list.querySelector('.fs-item'); if (first) choose(first.dataset.value); }
    if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('.fs-item')?.focus(); }
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...list.querySelectorAll('.fs-item')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0 && input && !input.hidden) input.focus();
    else items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  });
  function cleanup() {
    document.removeEventListener('click', onDoc);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('scroll', onMove, true);
    window.removeEventListener('resize', onMove);
  }
  // pages re-render their HTML freely; a dropdown that is no longer on the page cleans itself up
  function onDoc(e) { if (!host.isConnected) { cleanup(); return; } if (open && !host.contains(e.target)) setOpen(false); }
  function onKey(e) { if (!host.isConnected) { cleanup(); return; } if (open && e.key === 'Escape') { setOpen(false); btn.focus(); } }
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);

  paint();
  if (window.lucide) window.lucide.createIcons({ root: host });

  return {
    setValue(v) { current = v; paint(); },
    setOptions(next) { opts = next; if (!opts.some((o) => o.value === current)) current = opts[0]?.value; paint(); },
    setDisabled(on) { btn.disabled = !!on; if (on && open) setOpen(false); },
    focus() { btn.focus(); },
    destroy: cleanup,
  };
}

// ---- drop-in replacement for a native <select> -------------------------------------------------------
const valueProp = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const indexProp = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');

export function enhanceSelect(sel, { search } = {}) {
  if (!sel || sel._fs) return sel?._fs;
  const read = () => [...sel.options].map((o) => ({ value: o.value, label: o.textContent.trim() }));
  const host = document.createElement('div');
  host.className = 'fs-enh';
  sel.classList.add('fs-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  if (sel.required) {
    // A required select must stay "visible" to the browser or the form can never be submitted ("not focusable").
    // It is hidden by sight only, inside a wrapper so the browser's message appears next to the dropdown.
    const wrap = document.createElement('div');
    wrap.className = 'fs-wrap';
    sel.before(wrap);
    wrap.append(sel);
    sel.classList.add('fs-native--req');
    wrap.after(host);
  } else {
    sel.after(host);
  }

  const label = sel.getAttribute('aria-label')
    || sel.closest('.form-group, .filter-field, label')?.querySelector('label, .field-label')?.textContent?.trim() || '';
  const opts = read();
  const fs = mountFilterSelect(host, {
    options: opts, value: sel.value, label,
    search: search ?? `Search ${label.toLowerCase().replace(/\s*\*$/, '') || 'options'}`,
    searchMin: search === undefined ? 10 : 0,    // by default only long lists get a search box
    onChange: (v) => { valueProp.set.call(sel, v); sel.dispatchEvent(new Event('change', { bubbles: true })); },
  });
  const sync = () => { fs.setOptions(read()); fs.setValue(valueProp.get.call(sel)); fs.setDisabled(sel.disabled); };
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  fs.setDisabled(sel.disabled);
  sel.addEventListener('invalid', () => fs.focus());   // required and empty: point at the visible dropdown
  // code that sets sel.value = ... or sel.selectedIndex = ... repaints the dropdown too
  Object.defineProperty(sel, 'value', { get() { return valueProp.get.call(this); }, set(v) { valueProp.set.call(this, v); fs.setValue(valueProp.get.call(this)); } });
  Object.defineProperty(sel, 'selectedIndex', { get() { return indexProp.get.call(this); }, set(i) { indexProp.set.call(this, i); fs.setValue(valueProp.get.call(this)); } });
  sel._fs = fs;
  return fs;
}

// enhance every native select inside a root that is not already enhanced (optionally only those matching a selector)
export function enhanceSelects(root, selector = 'select') {
  root.querySelectorAll(selector).forEach((s) => enhanceSelect(s));
}

// Every native <select> on the platform becomes the shared dropdown, including ones a page builds later
// (dialogs, forms, table rows). Opt out of one select with data-native, or use multiple / size > 1.
const wanted = (s) => s instanceof HTMLSelectElement && s.isConnected && !s._fs
  && !s.multiple && !(s.size > 1) && !s.hasAttribute('data-native') && !s.closest('.fs-enh');
let autoOn = false;
export function autoEnhanceSelects(root = document.body) {
  if (autoOn || !root) return;
  autoOn = true;
  const scan = (node) => {
    if (node.nodeType !== 1) return;
    if (node.matches('select') && wanted(node)) enhanceSelect(node);
    node.querySelectorAll('select').forEach((s) => { if (wanted(s)) enhanceSelect(s); });
  };
  scan(root);
  new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach(scan))).observe(root, { childList: true, subtree: true });
}
