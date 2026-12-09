// Multi-select for shops: "All shops" or any number of chosen shops.
//   const picker = bindShopSelect(root, { shops, value: { all, ids }, allowAll, locked, onChange });
//   picker.getValue() -> { all: boolean, ids: string[] }

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function shopSelectHtml(id) {
  return `
    <div class="select-search" data-shop-select="${id}">
      <button type="button" class="select-search-btn" data-shop-btn>
        <i data-lucide="store"></i>
        <span class="label" data-shop-label></span>
        <i data-lucide="chevron-down"></i>
      </button>
      <div class="select-search-panel hidden" data-shop-panel></div>
    </div>`;
}

export function bindShopSelect(root, id, { shops = [], value = { all: false, ids: [] }, allowAll = true, locked = false, onChange } = {}) {
  const wrap = root.querySelector(`[data-shop-select="${id}"]`);
  const btn = wrap.querySelector('[data-shop-btn]');
  const label = wrap.querySelector('[data-shop-label]');
  const panel = wrap.querySelector('[data-shop-panel]');

  const state = { all: !!value.all && allowAll, ids: new Set(value.ids || []), allowAll };
  btn.disabled = locked;

  function summary() {
    if (state.all) return 'All shops selected';
    const names = shops.filter((s) => state.ids.has(s.id)).map((s) => s.name);
    if (!names.length) return '<span class="placeholder">Select shops</span>';
    if (names.length <= 2) return esc(names.join(', '));
    return `${names.length} shops selected`;
  }

  function renderPanel() {
    panel.innerHTML =
      (state.allowAll
        ? `<label class="select-search-option"><span>All shops</span><input type="checkbox" data-all ${state.all ? 'checked' : ''} /></label>`
        : '') +
      shops
        .map(
          (s) => `<label class="select-search-option"><span>${esc(s.name)}</span>
                    <input type="checkbox" data-shop="${s.id}" ${state.all || state.ids.has(s.id) ? 'checked' : ''} ${state.all ? 'disabled' : ''} /></label>`
        )
        .join('');

    const allBox = panel.querySelector('[data-all]');
    if (allBox) {
      allBox.onchange = () => {
        state.all = allBox.checked;
        if (state.all) state.ids = new Set();
        refresh();
      };
    }
    panel.querySelectorAll('[data-shop]').forEach((cb) => {
      cb.onchange = () => {
        if (cb.checked) state.ids.add(cb.dataset.shop);
        else state.ids.delete(cb.dataset.shop);
        refresh();
      };
    });
  }

  function refresh(silent = false) {
    label.innerHTML = summary();
    label.className = state.all || state.ids.size ? 'label' : 'label placeholder';
    renderPanel();
    if (!silent && onChange) onChange(api.getValue());
  }

  btn.onclick = (e) => {
    e.stopPropagation();
    panel.classList.toggle('hidden');
    wrap.classList.toggle('open', !panel.classList.contains('hidden'));
  };
  panel.onclick = (e) => e.stopPropagation();
  const outside = () => { panel.classList.add('hidden'); wrap.classList.remove('open'); };
  document.addEventListener('click', outside);

  const api = {
    getValue: () => ({ all: state.all, ids: state.all ? [] : [...state.ids] }),
    setValue(v, silent = true) {
      state.all = !!v.all && state.allowAll;
      state.ids = new Set(state.all ? [] : v.ids || []);
      refresh(silent);
    },
    setAllowAll(on) {
      state.allowAll = on;
      if (!on) state.all = false;
      refresh(true);
    },
    destroy: () => document.removeEventListener('click', outside),
  };
  refresh(true);
  if (window.lucide) window.lucide.createIcons({ root: wrap });
  return api;
}
