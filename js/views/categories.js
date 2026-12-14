// Categories: the list (#categories), the Add / Edit page (#categories?form=new | <id>) and the Import page
// (#categories?import=1). A main category can hold sub categories; both can have a picture or a colour tile.
// Needs supabase/migrations/20261216_categories_and_units_fields.sql for sub categories, pictures, colours and order;
// without it the list and the plain add / rename / delete still work.
import { confirmDialog } from '../components/Confirm.js';
import { loadingState, errorState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';
import { esc } from '../components/format.js';
import { kebabHtml, bindKebabs } from '../components/Kebab.js';
import { createPager } from '../components/Pager.js';
import { parseCsv, norm, downloadCsv } from '../components/csv.js';

const goto = (hash) => { window.location.hash = hash; };
const SWATCHES = ['#e0e0e0', '#8080ff', '#80e5ac', '#d4ff6a', '#ffbf80', '#ff88c8', '#cf99dc', '#ff7d7d', '#ffff80'];
const MIGRATION = 'supabase/migrations/20261216_categories_and_units_fields.sql';
const isMissingColumn = (error) => error && (error.code === 'PGRST204' || error.code === '42703' || /column|schema cache/i.test(error.message || ''));
const lc = (v) => String(v || '').trim().toLowerCase();

// ====================================================================== shared data helpers
/** All live categories of the shop, in the saved order (falls back to A-Z before the database update). */
async function loadCategories() {
  const base = () => scoped(supabase.from('categories').select('*'))
    .or('is_deleted.eq.false,is_deleted.is.null')
    .is('deleted_at', null);
  let res = await base().order('sort_order', { ascending: true, nullsFirst: false }).order('name', { ascending: true });
  if (isMissingColumn(res.error)) res = await base().order('name', { ascending: true });
  return res;
}

/** Moves categories to Deleted items (restorable). Sub categories go with their main category. */
async function softDelete(ids) {
  const user = (await supabase.auth.getUser())?.data?.user;
  const patch = { is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: user?.id || null };
  const { error } = await supabase.from('categories').update(patch).in('id', ids);
  if (error) return error;
  await supabase.from('categories').update(patch).in('parent_id', ids); // no-op / ignored until parent_id exists
  return null;
}

const tile = (c) => {
  const inner = c.image_url
    ? `<img src="${esc(c.image_url)}" alt="" />`
    : '<i data-lucide="image"></i>';
  const bg = !c.image_url && c.tile_color ? ` style="background:${esc(c.tile_color)}"` : '';
  return `<span class="lp-thumb"><span class="lp-disc"${bg}>${inner}</span></span>`;
};

// ====================================================================== router entry
export async function mount(container, _tab, queryParams = new URLSearchParams()) {
  const form = queryParams.get('form');
  if (form) return mountForm(container, form);
  if (queryParams.get('import')) return mountImport(container);
  return mountList(container);
}

// ====================================================================== LIST
async function mountList(container) {
  let cats = [];
  let search = '';
  const selected = new Set();
  let unbindMenu = () => {};
  const unsubs = [];

  container.innerHTML = `
    <div class="lp-page">
      <div class="st-card">
        <div class="st-toolbar">
          <div class="lp-actions">
            <button type="button" class="btn btn-primary" id="cat-add">Add category</button>
            <div id="cat-menu">${kebabHtml('cat-menu', [{ act: 'order', icon: 'arrow-down-up', label: 'Change order' }])}</div>
            <button type="button" class="st-link-btn ink" id="cat-import">Import</button>
            <button type="button" class="st-link-btn danger hidden" id="cat-del-sel"></button>
          </div>
          <div class="st-tools">
            <input type="search" id="cat-search" class="hidden" placeholder="Search categories" aria-label="Search categories" />
            <button type="button" class="toolbar-icon-btn" id="cat-search-btn" aria-label="Search"><i data-lucide="search"></i></button>
            <button type="button" class="toolbar-icon-btn" id="cat-refresh" aria-label="Refresh"><i data-lucide="refresh-cw"></i></button>
          </div>
        </div>
        <div class="table-wrap" id="cat-table">${loadingState('Loading categories…')}</div>
        <div class="st-pager" id="cat-pager"></div>
      </div>
    </div>`;
  window.lucide?.createIcons({ root: container });

  const holder = container.querySelector('#cat-table');
  const searchEl = container.querySelector('#cat-search');
  const delBtn = container.querySelector('#cat-del-sel');
  const pager = createPager(container.querySelector('#cat-pager'), { onChange: () => render() });

  const mains = () => cats.filter((c) => !c.parent_id);
  const subsOf = (id) => cats.filter((c) => c.parent_id === id);

  async function load() {
    holder.innerHTML = loadingState('Loading categories…');
    const { data, error } = await loadCategories();
    if (error) { holder.innerHTML = errorState(error.message); return; }
    cats = data || [];
    selected.clear();
    render();
  }

  function syncDeleteButton() {
    delBtn.classList.toggle('hidden', selected.size === 0);
    delBtn.textContent = `Delete (${selected.size})`;
  }

  function render() {
    syncDeleteButton();
    const q = lc(search);
    const matches = mains().filter((m) => !q || lc(m.name).includes(q) || subsOf(m.id).some((s) => lc(s.name).includes(q)));
    const rows = pager.slice(matches);
    if (!matches.length) {
      holder.innerHTML = `<div class="st-empty">${cats.length ? 'No categories found.' : 'No categories yet. Add your first category to organise your products.'}</div>`;
      return;
    }
    const pageChecked = rows.length && rows.every((c) => selected.has(c.id));
    holder.innerHTML = `
      <table class="st-table lp-table lp-table--rich">
        <thead><tr>
          <th class="lp-check"><input type="checkbox" id="cat-all" aria-label="Select all categories" ${pageChecked ? 'checked' : ''} /></th>
          <th>Product category</th><th>Product sub categories</th><th class="lp-edit-col"><span class="sr-only">Edit</span></th>
        </tr></thead>
        <tbody>
          ${rows.map((c) => `
            <tr data-id="${esc(c.id)}">
              <td class="lp-check"><input type="checkbox" class="cat-chk" data-id="${esc(c.id)}" aria-label="Select ${esc(c.name)}" ${selected.has(c.id) ? 'checked' : ''} /></td>
              <td><div class="lp-name">${tile(c)}<span class="lp-name-text">${esc(c.name)}</span></div></td>
              <td class="muted">${esc(subsOf(c.id).map((s) => s.name).join(', '))}</td>
              <td class="lp-edit-col"><button type="button" class="lp-icon-btn" data-edit="${esc(c.id)}" aria-label="Edit ${esc(c.name)}"><i data-lucide="square-pen"></i></button></td>
            </tr>`).join('')}
        </tbody>
      </table>`;
    window.lucide?.createIcons({ root: holder });
  }

  holder.addEventListener('click', (e) => {
    if (e.target.closest('.lp-check')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) goto(`#categories?form=${tr.dataset.id}`);
  });
  holder.addEventListener('change', (e) => {
    if (e.target.id === 'cat-all') {
      holder.querySelectorAll('.cat-chk').forEach((chk) => {
        chk.checked = e.target.checked;
        if (e.target.checked) selected.add(chk.dataset.id); else selected.delete(chk.dataset.id);
      });
    } else if (e.target.classList.contains('cat-chk')) {
      if (e.target.checked) selected.add(e.target.dataset.id); else selected.delete(e.target.dataset.id);
      const all = holder.querySelector('#cat-all');
      if (all) all.checked = [...holder.querySelectorAll('.cat-chk')].every((c) => c.checked);
    }
    syncDeleteButton();
  });

  container.querySelector('#cat-add').onclick = () => goto('#categories?form=new');
  container.querySelector('#cat-import').onclick = () => goto('#categories?import=1');
  container.querySelector('#cat-refresh').onclick = load;
  container.querySelector('#cat-search-btn').onclick = () => {
    const open = searchEl.classList.toggle('hidden') === false;
    if (open) searchEl.focus();
    else { search = ''; searchEl.value = ''; pager.reset(); render(); }
  };
  searchEl.oninput = () => { search = searchEl.value; pager.reset(); render(); };

  unbindMenu = bindKebabs(container.querySelector('#cat-menu'), (act) => {
    if (act === 'order') openOrderModal();
  });

  delBtn.onclick = async () => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!(await confirmDialog({ title: 'Delete?', message: `Delete ${ids.length} selected ${ids.length === 1 ? 'category' : 'categories'}? They can be restored later in Deleted items.`, confirmLabel: 'Delete', danger: true }))) return;
    const error = await softDelete(ids);
    if (error) Toast.error(error.message);
    else { Toast.success(`${ids.length} ${ids.length === 1 ? 'category' : 'categories'} moved to deleted items.`); await load(); }
  };

  // ---- Change order -------------------------------------------------------------------------
  function openOrderModal() {
    const list = mains();
    if (list.length < 2) { Toast.info('Add at least two categories to change their order.'); return; }
    Modal.open({
      title: 'Change order',
      width: 480,
      className: 'lp-order-modal',
      content: `
        <form id="order-form">
          <p class="lp-order-note">Click the <i data-lucide="menu"></i> icon, then freely reposition it by dragging and dropping</p>
          <ul class="lp-order-list" id="order-list">
            ${list.map((c) => `<li class="lp-order-row" data-id="${esc(c.id)}"><span>${esc(c.name)}</span>
              <button type="button" class="lp-grip" aria-label="Move ${esc(c.name)}. Use the up and down arrow keys."><i data-lucide="menu"></i></button></li>`).join('')}
          </ul>
          <div class="lp-modal-actions">
            <button type="button" class="btn btn-outline" id="order-cancel">Cancel</button>
            <button type="submit" class="btn btn-primary">Save</button>
          </div>
        </form>`,
      onOpen: () => {
        const ul = document.getElementById('order-list');
        document.getElementById('order-cancel').onclick = () => Modal.close();
        bindReorder(ul);
      },
      onSubmit: async () => {
        const ids = [...document.querySelectorAll('#order-list .lp-order-row')].map((li) => li.dataset.id);
        const nowIso = new Date().toISOString();
        const results = await Promise.all(ids.map((id, i) => supabase.from('categories').update({ sort_order: i, updated_at: nowIso }).eq('id', id)));
        const failed = results.find((r) => r.error);
        if (failed) {
          Toast.error(isMissingColumn(failed.error) ? 'Changing the order needs the categories database update (see ' + MIGRATION + ').' : failed.error.message);
          return false;
        }
        Toast.success('Order saved.');
        await load();
        return true;
      },
    });
  }

  unsubs.push(globalState.subscribeKey('categories', () => load()));
  await load();

  return () => {
    unbindMenu();
    unsubs.forEach((u) => u && u());
  };
}

/** Drag a row by its grip (mouse or touch), or focus the grip and use the arrow keys. */
function bindReorder(list) {
  let drag = null;
  list.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.lp-grip');
    if (!grip) return;
    drag = grip.closest('.lp-order-row');
    drag.classList.add('is-dragging');
    grip.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  });
  list.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.lp-order-row');
    if (!over || over === drag || !list.contains(over)) return;
    const r = over.getBoundingClientRect();
    list.insertBefore(drag, e.clientY < r.top + r.height / 2 ? over : over.nextSibling);
  });
  const end = () => { drag?.classList.remove('is-dragging'); drag = null; };
  list.addEventListener('pointerup', end);
  list.addEventListener('pointercancel', end);
  list.addEventListener('keydown', (e) => {
    const grip = e.target.closest('.lp-grip');
    if (!grip || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const row = grip.closest('.lp-order-row');
    if (e.key === 'ArrowUp' && row.previousElementSibling) list.insertBefore(row, row.previousElementSibling);
    if (e.key === 'ArrowDown' && row.nextElementSibling) list.insertBefore(row.nextElementSibling, row);
    grip.focus();
  });
}

// ====================================================================== ADD / EDIT PAGE
const mfield = (label, inner, extra = '') => `<div class="mf ${extra}">${inner}<label>${label}</label></div>`;

async function mountForm(container, formId) {
  const isEdit = formId !== 'new';
  container.innerHTML = `<div class="lp-page"><div class="st-card">${loadingState('Loading…')}</div></div>`;

  const { data, error } = await loadCategories();
  if (error) { container.innerHTML = `<div class="lp-page"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
  const all = data || [];
  const cat = isEdit ? all.find((c) => c.id === formId) : null;
  if (isEdit && !cat) {
    container.innerHTML = '<div class="lp-page"><div class="st-card"><div class="st-empty">This category could not be found. It may have been deleted.</div></div></div>';
    return null;
  }

  const hasSubs = isEdit && all.some((c) => c.parent_id === formId);
  const parents = all.filter((c) => !c.parent_id && c.id !== formId);
  let isSub = !!cat?.parent_id;
  let mode = cat?.tile_color && !cat?.image_url ? 'color' : 'image';
  let pickedColor = cat?.tile_color || SWATCHES[0];
  let file = null;

  container.innerHTML = `
    <form id="cat-form" class="lp-page" novalidate>
      <section class="pf-card">
        ${mfield('Category type', `<select name="type" ${hasSubs ? 'disabled title="This category has sub categories"' : ''}>
            <option value="main" ${isSub ? '' : 'selected'}>Main category</option>
            <option value="sub" ${isSub ? 'selected' : ''}>Sub category</option></select>`, 'mf-select')}
        <div id="cat-parent-wrap" class="${isSub ? '' : 'hidden'}">
          ${mfield('Main category', `<select name="parent_id">${parents.length ? '' : '<option value="">No main category yet</option>'}${parents.map((p) => `<option value="${esc(p.id)}" ${cat?.parent_id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`, 'mf-select')}
        </div>
        ${mfield('Category name', `<input type="text" name="name" placeholder=" " maxlength="120" value="${esc(cat?.name || '')}" required />`)}

        <h4 class="lp-subtitle">Upload image</h4>
        <div class="pf-image-row lp-image-row">
          <div>
            <label class="check-row"><input type="radio" name="img_mode" value="image" ${mode === 'image' ? 'checked' : ''} /> Image</label>
            <button type="button" class="pf-imgbox" id="cat-imgbox" aria-label="Choose an image">
              ${cat?.image_url ? `<img src="${esc(cat.image_url)}" alt="" />` : '<i data-lucide="image"></i>'}
            </button>
            <input type="file" id="cat-file" accept="image/*" class="hidden" />
          </div>
          <div>
            <label class="check-row"><input type="radio" name="img_mode" value="color" ${mode === 'color' ? 'checked' : ''} /> Choose a color</label>
            <div class="pf-swatches" id="cat-swatches">
              ${SWATCHES.map((c) => `<button type="button" class="pf-swatch${c === pickedColor ? ' is-picked' : ''}" data-color="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}
            </div>
          </div>
        </div>
      </section>

      <section class="pf-card pf-actions">
        ${isEdit ? '<button type="button" class="btn btn-outline lp-delete" id="cat-delete">Delete</button>' : ''}
        <button type="button" class="btn btn-outline" id="cat-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="cat-save">${isEdit ? 'Save' : 'Add'}</button>
      </section>
    </form>`;
  window.lucide?.createIcons({ root: container });

  const formEl = container.querySelector('#cat-form');
  const imgbox = container.querySelector('#cat-imgbox');
  const fileInput = container.querySelector('#cat-file');
  const chooseMode = (m) => { mode = m; formEl.querySelector(`input[name=img_mode][value=${m}]`).checked = true; };

  formEl.elements.type.onchange = () => {
    isSub = formEl.elements.type.value === 'sub';
    container.querySelector('#cat-parent-wrap').classList.toggle('hidden', !isSub);
  };
  imgbox.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    file = fileInput.files[0] || null;
    if (!file) return;
    imgbox.innerHTML = '';
    const img = document.createElement('img');
    img.alt = '';
    img.src = URL.createObjectURL(file);
    imgbox.appendChild(img);
    chooseMode('image');
  };
  formEl.querySelectorAll('input[name=img_mode]').forEach((r) => { r.onchange = () => { mode = r.value; }; });
  container.querySelector('#cat-swatches').onclick = (e) => {
    const sw = e.target.closest('[data-color]');
    if (!sw) return;
    pickedColor = sw.dataset.color;
    container.querySelectorAll('.pf-swatch').forEach((b) => b.classList.toggle('is-picked', b === sw));
    chooseMode('color');
  };
  container.querySelector('#cat-cancel').onclick = () => goto('#categories');

  const del = container.querySelector('#cat-delete');
  if (del) {
    del.onclick = async () => {
      const extra = hasSubs ? ' Its sub categories are deleted with it.' : '';
      if (!(await confirmDialog({ title: 'Delete?', message: `Delete "${cat.name}"? It can be restored later in Deleted items.${extra}`, confirmLabel: 'Delete', danger: true }))) return;
      const err = await softDelete([cat.id]);
      if (err) { Toast.error(err.message); return; }
      Toast.success(`Category "${cat.name}" moved to deleted items.`);
      goto('#categories');
    };
  }

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    const name = String(formEl.elements.name.value || '').trim();
    const saveBtn = container.querySelector('#cat-save');
    const fail = (msg) => { Toast.error(msg); saveBtn.disabled = false; };
    if (!name) { Toast.error('Enter the category name.'); formEl.elements.name.focus(); return; }
    const type = hasSubs ? 'main' : formEl.elements.type.value;
    const parentId = type === 'sub' ? formEl.elements.parent_id.value : null;
    if (type === 'sub' && !parentId) { Toast.error('Choose the main category, or create one first.'); return; }
    if (all.some((c) => c.id !== cat?.id && (c.parent_id || null) === (parentId || null) && lc(c.name) === lc(name))) {
      Toast.error(parentId ? 'That main category already has a sub category with this name.' : 'A category with this name already exists.');
      return;
    }

    saveBtn.disabled = true;
    let imageUrl = mode === 'color' ? null : (cat?.image_url || null);
    if (mode === 'image' && file) {
      const path = `${globalState.activeShopId || 'common'}/categories/${Date.now()}.${file.name.split('.').pop()}`;
      const { error: upErr } = await supabase.storage.from('product-images').upload(path, file, { cacheControl: '3600', upsert: true });
      if (upErr) Toast.error(`Image upload failed: ${upErr.message}`);
      else imageUrl = supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl;
    }

    const nowIso = new Date().toISOString();
    const core = { shop_id: globalState.activeShopId, name, updated_at: nowIso };
    const extra = {
      parent_id: parentId,
      image_url: imageUrl,
      tile_color: mode === 'color' ? pickedColor : null,
    };
    if (!isEdit) extra.sort_order = Math.max(-1, ...all.filter((c) => !c.parent_id).map((c) => (Number.isFinite(c.sort_order) ? c.sort_order : -1))) + 1;

    const write = (row) => (isEdit
      ? supabase.from('categories').update(row).eq('id', cat.id)
      : supabase.from('categories').insert([{ ...row, is_deleted: false, created_at: nowIso }]));
    let { error: saveErr } = await write({ ...core, ...extra });
    let partial = false;
    if (isMissingColumn(saveErr)) {
      if (parentId) { fail('Sub categories need the categories database update (' + MIGRATION + ').'); return; }
      partial = true;
      ({ error: saveErr } = await write(core));
    }
    if (saveErr) { fail(saveErr.message); return; }
    if (partial) Toast.info('Saved. Pictures, colours and sub categories need the categories database update to be stored.');
    else Toast.success(isEdit ? 'Category saved.' : 'Category added.');
    goto('#categories');
  };

  return null;
}

// ====================================================================== IMPORT PAGE
const TEMPLATE = [
  ['Category', 'Sub category'],
  ['Hair products', 'Shampoo'],
  ['Hair products', 'Conditioner'],
  ['Body lotion', ''],
];

async function mountImport(container) {
  let file = null;
  container.innerHTML = `
    <div class="lp-page">
      <section class="pf-card">
        <h3 class="lp-h">Import categories</h3>
        <p class="imp-line"><a href="#" class="imp-link" data-template>Download template file</a> <strong>with</strong> sample data</p>
        <p class="imp-line">If you are using another language, save your file as <a href="#" class="imp-link" data-template>CSV UTF-8 (Comma delimited) (.csv)</a> template.</p>
        <p class="text-note">Leave "Sub category" empty to add a main category. A category that already exists is skipped. Delete the sample rows before you upload.</p>
        <div class="imp-drop" id="imp-drop" tabindex="0" role="button" aria-label="Choose a CSV file">
          <strong>Drag &amp; drop file</strong>
          <span id="imp-hint">or <b>click to browse</b> your computer</span>
          <input type="file" id="imp-file" accept=".csv,text/csv" class="hidden" />
        </div>
      </section>
      <section class="pf-card pf-actions">
        <button type="button" class="btn btn-outline" id="imp-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="imp-upload" disabled>Upload</button>
      </section>
    </div>`;

  const drop = container.querySelector('#imp-drop');
  const input = container.querySelector('#imp-file');
  const uploadBtn = container.querySelector('#imp-upload');
  const pick = (f) => {
    if (!f) return;
    if (!/\.csv$/i.test(f.name)) { Toast.error('Choose a .csv file.'); return; }
    file = f;
    container.querySelector('#imp-hint').innerHTML = `<b>${esc(f.name)}</b> is ready to upload`;
    uploadBtn.disabled = false;
  };
  container.querySelectorAll('[data-template]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); downloadCsv('categories-template.csv', TEMPLATE); }; });
  drop.onclick = () => input.click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  input.onchange = () => pick(input.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('is-over'); pick(e.dataTransfer.files[0]); };
  container.querySelector('#imp-cancel').onclick = () => goto('#categories');

  uploadBtn.onclick = async () => {
    uploadBtn.disabled = true;
    uploadBtn.textContent = 'Uploading...';
    try {
      showResult(await runImport(file));
    } catch (err) {
      Toast.error(err.message || 'The import failed.');
      uploadBtn.disabled = false;
      uploadBtn.textContent = 'Upload';
    }
  };

  function showResult({ created, skipped, errors }) {
    container.innerHTML = `
      <div class="lp-page">
        <section class="pf-card">
          <h3 class="lp-h">Import finished</h3>
          <p class="imp-line"><strong>${created}</strong> added, <strong>${skipped}</strong> already existed, <strong>${errors.length}</strong> skipped with a problem.</p>
          ${errors.length ? `<ul class="imp-errors">${errors.slice(0, 20).map((m) => `<li>${esc(m)}</li>`).join('')}${errors.length > 20 ? `<li>and ${errors.length - 20} more</li>` : ''}</ul>` : ''}
        </section>
        <section class="pf-card pf-actions"><button type="button" class="btn btn-primary" id="imp-done">Back to categories</button></section>
      </div>`;
    container.querySelector('#imp-done').onclick = () => goto('#categories');
  }
  return null;
}

/** Adds one category; returns { id } or { error }. Main categories still import before the database update. */
async function insertCategory(row) {
  let res = await supabase.from('categories').insert([row]).select('id').single();
  if (isMissingColumn(res.error) && !row.parent_id) {
    const { sort_order: _order, ...core } = row;
    res = await supabase.from('categories').insert([core]).select('id').single();
  }
  return res.error ? { error: res.error } : { id: res.data?.id };
}

async function runImport(file) {
  const table = parseCsv(await file.text());
  if (table.length < 2) throw new Error('The file has no category rows.');
  const header = table[0].map(norm);
  const find = (names) => header.findIndex((h) => names.includes(h));
  const iMain = find(['category', 'categoryname', 'maincategory', 'productcategory', 'name']);
  const iSub = find(['subcategory', 'subcategoryname', 'productsubcategory']);
  if (iMain < 0) throw new Error('The file needs a "Category" column. Download the template to see the format.');

  const { data: existing, error } = await loadCategories();
  if (error) throw new Error(error.message);
  const mainByName = new Map((existing || []).filter((c) => !c.parent_id).map((c) => [lc(c.name), c]));
  const subKeys = new Set((existing || []).filter((c) => c.parent_id).map((c) => `${c.parent_id}|${lc(c.name)}`));
  let order = Math.max(-1, ...(existing || []).filter((c) => !c.parent_id).map((c) => (Number.isFinite(c.sort_order) ? c.sort_order : -1))) + 1;

  const base = () => ({ shop_id: globalState.activeShopId, is_deleted: false, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  let created = 0;
  let skipped = 0;
  const errors = [];

  for (let i = 1; i < table.length; i += 1) {
    const r = table[i];
    const line = i + 1;
    const name = String(r[iMain] || '').trim();
    const sub = iSub >= 0 ? String(r[iSub] || '').trim() : '';
    if (!name) { errors.push(`Row ${line}: the category name is empty.`); continue; }

    let main = mainByName.get(lc(name));
    if (!main) {
      const made = await insertCategory({ ...base(), name, sort_order: order });
      if (made.error) { errors.push(`Row ${line}: ${made.error.message}`); continue; }
      main = { id: made.id, name };
      order += 1;
      mainByName.set(lc(name), main);
      created += 1;
    } else if (!sub) {
      skipped += 1;
    }

    if (sub) {
      const key = `${main.id}|${lc(sub)}`;
      if (subKeys.has(key)) { skipped += 1; continue; }
      const made = await insertCategory({ ...base(), name: sub, parent_id: main.id });
      if (made.error) {
        errors.push(isMissingColumn(made.error) ? `Row ${line}: sub categories need the categories database update (${MIGRATION}).` : `Row ${line}: ${made.error.message}`);
        continue;
      }
      subKeys.add(key);
      created += 1;
    }
  }
  return { created, skipped, errors };
}
