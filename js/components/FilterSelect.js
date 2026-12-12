// Underlined dropdown used by the filter cards (Receipts). A button that shows the chosen option and
// opens a menu under it, with an optional search box for long lists.
//
//   const sel = mountFilterSelect(host, {
//     options: [{ value, label, sub? }], value, icon?, search?: 'Search customers', align?: 'right',
//     onChange: (value) => {},
//   });
//   sel.setValue(v); sel.setOptions(options); sel.destroy();
//
// Looks come from the .dash-field / .dash-menu / .fs-* rules in css/components.css, so the menu
// matches the date and time dropdowns next to it.
import { esc } from './format.js';

export function mountFilterSelect(host, { options = [], value, icon = '', search = '', align = 'left', label = '', onChange } = {}) {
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
  function paint() { text.textContent = labelOf(current); paintList(); }

  function setOpen(on) {
    open = on;
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) {
      if (input) { input.value = ''; paintList(); input.focus(); }
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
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
    if (e.key === 'ArrowUp' && i === 0 && input) input.focus();
    else items[Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus();
  });
  const onDoc = (e) => { if (open && !host.contains(e.target)) setOpen(false); };
  const onKey = (e) => { if (open && e.key === 'Escape') { setOpen(false); btn.focus(); } };
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);

  paint();
  if (window.lucide) window.lucide.createIcons({ root: host });

  return {
    setValue(v) { current = v; paint(); },
    setOptions(next) { opts = next; if (!opts.some((o) => o.value === current)) current = opts[0]?.value; paint(); },
    destroy() { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey); },
  };
}
