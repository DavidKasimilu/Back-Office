// Units / measurements: the list (#measurements) and the Add / Edit page (#measurements?form=new | <id>).
// A unit can be flagged for weighing scales and can have conversions (a "Case" = 12 pieces).
// The two extra settings need supabase/migrations/20261216_categories_and_units_fields.sql; without it a unit still
// saves its name.
import { confirmDialog } from '../components/Confirm.js';
import { loadingState, errorState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';
import { esc } from '../components/format.js';
import { createPager } from '../components/Pager.js';

const goto = (hash) => { window.location.hash = hash; };
const MIGRATION = 'supabase/migrations/20261216_categories_and_units_fields.sql';
const isMissingColumn = (error) => error && (error.code === 'PGRST204' || error.code === '42703' || /column|schema cache/i.test(error.message || ''));
const lc = (v) => String(v || '').trim().toLowerCase();

const TIPS = {
  scale: 'At the moment support hardware.\n1. Web POS – Magellan 93000\n2. Android POS – Zebra MP 7000',
  conversion: 'Sell or stock this unit in other sizes, such as cases or bundles. Each conversion says how many of this unit it holds.',
};
const tip = (key) => `<span class="lp-tip" tabindex="0" role="button" aria-label="More information" data-tip="${esc(TIPS[key])}"><i data-lucide="info"></i></span>`;
const toggle = (name, on) => `<label class="qs-switch"><input type="checkbox" name="${name}" ${on ? 'checked' : ''} /><span class="qs-slider"></span></label>`;

export async function mount(container, _tab, queryParams = new URLSearchParams()) {
  const form = queryParams.get('form');
  if (form) return mountForm(container, form);
  return mountList(container);
}

// ====================================================================== LIST
async function mountList(container) {
  let units = [];
  let search = '';
  const unsubs = [];

  container.innerHTML = `
    <div class="lp-page lp-page--narrow">
      <div class="st-card">
        <div class="st-toolbar">
          <div class="lp-actions"><button type="button" class="btn btn-primary" id="uom-add">Add measurement</button></div>
          <div class="st-tools">
            <input type="search" id="uom-search" class="hidden" placeholder="Search units" aria-label="Search units" />
            <button type="button" class="toolbar-icon-btn" id="uom-search-btn" aria-label="Search"><i data-lucide="search"></i></button>
            <button type="button" class="toolbar-icon-btn" id="uom-refresh" aria-label="Refresh"><i data-lucide="refresh-cw"></i></button>
          </div>
        </div>
        <div class="table-wrap" id="uom-table">${loadingState('Loading measurements…')}</div>
        <div class="st-pager" id="uom-pager"></div>
      </div>
    </div>`;
  window.lucide?.createIcons({ root: container });

  const holder = container.querySelector('#uom-table');
  const searchEl = container.querySelector('#uom-search');
  const pager = createPager(container.querySelector('#uom-pager'), { onChange: () => render() });

  async function load() {
    holder.innerHTML = loadingState('Loading measurements…');
    const { data, error } = await scoped(supabase.from('measurement_units').select('*')).order('name', { ascending: true });
    if (error) { holder.innerHTML = errorState(error.message); return; }
    units = data || [];
    render();
  }

  function render() {
    const q = lc(search);
    const matches = units.filter((u) => !q || lc(u.name).includes(q) || lc(u.short_code).includes(q));
    const rows = pager.slice(matches);
    if (!matches.length) {
      holder.innerHTML = `<div class="st-empty">${units.length ? 'No measurements found.' : 'No units yet. Add the units you sell in, such as kg, litre or piece.'}</div>`;
      return;
    }
    holder.innerHTML = `
      <table class="st-table lp-table lp-table--plain">
        <thead><tr><th>Measurement</th></tr></thead>
        <tbody>${rows.map((u) => `<tr data-id="${esc(u.id)}" tabindex="0"><td>${esc(u.name)}</td></tr>`).join('')}</tbody>
      </table>`;
  }

  holder.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) goto(`#measurements?form=${tr.dataset.id}`);
  });
  holder.addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); goto(`#measurements?form=${tr.dataset.id}`); }
  });
  container.querySelector('#uom-add').onclick = () => goto('#measurements?form=new');
  container.querySelector('#uom-refresh').onclick = load;
  container.querySelector('#uom-search-btn').onclick = () => {
    const open = searchEl.classList.toggle('hidden') === false;
    if (open) searchEl.focus();
    else { search = ''; searchEl.value = ''; pager.reset(); render(); }
  };
  searchEl.oninput = () => { search = searchEl.value; pager.reset(); render(); };

  unsubs.push(globalState.subscribeKey('measurement_units', () => load()));
  await load();
  return () => unsubs.forEach((u) => u && u());
}

// ====================================================================== ADD / EDIT PAGE
async function mountForm(container, formId) {
  const isEdit = formId !== 'new';
  container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${loadingState('Loading…')}</div></div>`;

  const { data, error } = await scoped(supabase.from('measurement_units').select('*')).order('name', { ascending: true });
  if (error) { container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
  const all = data || [];
  const unit = isEdit ? all.find((u) => u.id === formId) : null;
  if (isEdit && !unit) {
    container.innerHTML = '<div class="lp-page lp-page--narrow"><div class="st-card"><div class="st-empty">This measurement could not be found.</div></div></div>';
    return null;
  }

  const conversions = Array.isArray(unit?.conversions) ? unit.conversions.map((c) => ({ name: c.name || '', value: c.value ?? '', is_default: !!c.is_default })) : [];
  let convOn = conversions.length > 0;
  if (convOn === false) conversions.push({ name: '', value: '', is_default: false });

  container.innerHTML = `
    <form id="uom-form" class="lp-page lp-page--narrow" novalidate>
      <section class="pf-card">
        <h3 class="lp-h">Unit measurement details</h3>
        <div class="mf"><input type="text" name="name" placeholder=" " maxlength="60" value="${esc(unit?.name || '')}" required /><label>Measurement name</label></div>
        <div class="pf-toggle lp-toggle"><span>Weight scale status ${tip('scale')}</span>${toggle('weight_scale', !!unit?.weight_scale)}</div>
        <div class="pf-toggle lp-toggle"><span>Measurement conversion ${tip('conversion')}</span>${toggle('conv_on', convOn)}</div>
      </section>

      <section class="pf-card ${convOn ? '' : 'hidden'}" id="conv-card">
        <h3 class="lp-h">Unit measurement conversion details</h3>
        <div class="lp-conv" id="conv-grid"></div>
        <button type="button" class="st-link-btn lp-add" id="conv-add"><i data-lucide="circle-plus"></i> Add new</button>
        <p class="lp-note">*If you want to add products to the inventory with custom measurements (Ex: cases, bundle) you can use this option</p>
      </section>

      <section class="pf-card pf-actions">
        ${isEdit ? '<button type="button" class="btn btn-outline lp-delete" id="uom-delete">Delete</button>' : ''}
        <button type="button" class="btn btn-outline" id="uom-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="uom-save">${isEdit ? 'Save' : 'Create'}</button>
      </section>
    </form>`;

  const formEl = container.querySelector('#uom-form');
  const grid = container.querySelector('#conv-grid');

  // ---- conversion rows -------------------------------------------------------------------
  function drawConversions() {
    grid.innerHTML = `
      <span class="lp-conv-head">Name</span><span class="lp-conv-head">Value</span><span class="lp-conv-head">Default</span><span></span>
      ${conversions.map((c, i) => `
        <input type="text" data-f="name" data-i="${i}" placeholder="Name" maxlength="40" value="${esc(c.name)}" aria-label="Conversion name" />
        <input type="number" data-f="value" data-i="${i}" placeholder="Value" min="0" step="any" value="${esc(c.value)}" aria-label="Conversion value" />
        <input type="checkbox" data-f="is_default" data-i="${i}" ${c.is_default ? 'checked' : ''} aria-label="Default conversion" />
        <button type="button" class="lp-icon-btn" data-del="${i}" aria-label="Remove conversion"><i data-lucide="trash-2"></i></button>`).join('')}`;
    window.lucide?.createIcons({ root: grid });
  }
  grid.addEventListener('input', (e) => {
    const i = Number(e.target.dataset.i);
    if (Number.isNaN(i) || !conversions[i]) return;
    if (e.target.dataset.f === 'name' || e.target.dataset.f === 'value') conversions[i][e.target.dataset.f] = e.target.value;
  });
  grid.addEventListener('change', (e) => {
    if (e.target.dataset.f !== 'is_default') return;
    const i = Number(e.target.dataset.i);
    conversions.forEach((c, n) => { c.is_default = e.target.checked && n === i; }); // only one default
    drawConversions();
  });
  grid.addEventListener('click', (e) => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    conversions.splice(Number(b.dataset.del), 1);
    if (!conversions.length) conversions.push({ name: '', value: '', is_default: false });
    drawConversions();
  });
  container.querySelector('#conv-add').onclick = () => { conversions.push({ name: '', value: '', is_default: false }); drawConversions(); grid.querySelector(`[data-f="name"][data-i="${conversions.length - 1}"]`)?.focus(); };
  formEl.elements.conv_on.onchange = () => {
    convOn = formEl.elements.conv_on.checked;
    container.querySelector('#conv-card').classList.toggle('hidden', !convOn);
  };

  // ---- info bubbles: hover / focus on a computer, tap on a phone -------------------------
  container.querySelectorAll('.lp-tip').forEach((t) => {
    t.onclick = (e) => { e.preventDefault(); const open = !t.classList.contains('is-open'); container.querySelectorAll('.lp-tip').forEach((o) => o.classList.remove('is-open')); t.classList.toggle('is-open', open); };
    t.onkeydown = (e) => { if (e.key === 'Escape') t.classList.remove('is-open'); if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); } };
  });
  document.addEventListener('click', closeTips);
  function closeTips(e) { if (!e.target.closest?.('.lp-tip')) container.querySelectorAll('.lp-tip.is-open').forEach((t) => t.classList.remove('is-open')); }

  drawConversions();
  window.lucide?.createIcons({ root: container });
  container.querySelector('#uom-cancel').onclick = () => goto('#measurements');

  const del = container.querySelector('#uom-delete');
  if (del) {
    del.onclick = async () => {
      if (!(await confirmDialog({ title: 'Delete?', message: `Delete the measurement "${unit.name}"? Products sold by it keep their sales history but lose this unit.`, confirmLabel: 'Delete', danger: true }))) return;
      const { error: delErr } = await supabase.from('measurement_units').delete().eq('id', unit.id);
      if (delErr) { Toast.error(delErr.message); return; }
      Toast.success(`Measurement "${unit.name}" deleted.`);
      goto('#measurements');
    };
  }

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    const saveBtn = container.querySelector('#uom-save');
    const name = String(formEl.elements.name.value || '').trim();
    if (!name) { Toast.error('Enter the measurement name.'); formEl.elements.name.focus(); return; }
    if (all.some((u) => u.id !== unit?.id && lc(u.name) === lc(name))) { Toast.error('A measurement with this name already exists.'); return; }

    let conv = [];
    if (convOn) {
      conv = conversions.filter((c) => String(c.name).trim() || String(c.value).trim());
      const bad = conv.find((c) => !String(c.name).trim() || !(Number(c.value) > 0));
      if (bad || !conv.length) { Toast.error('Give every conversion a name and a value above 0, or turn conversions off.'); return; }
      if (new Set(conv.map((c) => lc(c.name))).size !== conv.length) { Toast.error('Conversion names must be different.'); return; }
      conv = conv.map((c) => ({ name: String(c.name).trim(), value: Number(c.value), is_default: !!c.is_default }));
    }

    saveBtn.disabled = true;
    const core = { shop_id: globalState.activeShopId, name, short_code: unit?.short_code || name, is_active: true };
    const extra = { weight_scale: formEl.elements.weight_scale.checked, conversions: conv };
    const write = (row) => (isEdit
      ? supabase.from('measurement_units').update(row).eq('id', unit.id)
      : supabase.from('measurement_units').insert([row]));
    let { error: saveErr } = await write({ ...core, ...extra });
    let partial = false;
    if (isMissingColumn(saveErr)) { partial = true; ({ error: saveErr } = await write(core)); }
    if (saveErr) { Toast.error(saveErr.message); saveBtn.disabled = false; return; }
    if (partial && (extra.weight_scale || conv.length)) Toast.info('Saved. Weight scale and conversions need the units database update to be stored.');
    else Toast.success(isEdit ? 'Measurement saved.' : 'Measurement created.');
    goto('#measurements');
  };

  return () => document.removeEventListener('click', closeTips);
}
