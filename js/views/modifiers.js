// Modifiers
//   #modifiers              the list (or the "Create modifiers" start page when there are none)
//   #modifiers?new=1        create a modifier group
//   #modifiers?edit=<id>    edit one
// A group holds modifiers (name, cost, price) and is made available in one, several or all shops.
import { confirmDialog } from '../components/Confirm.js';
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';
import { enhanceSelects } from '../components/FilterSelect.js';
import { createReportTable } from '../components/ReportTable.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const priceOf = (m) => Number(m.price_delta ?? m.price_impact ?? 0) || 0;

export async function mount(container, _tab, query) {
  const editId = query?.get('edit') || null;
  if (query?.get('new') === '1' || editId) return mountForm(container, editId);
  return mountList(container);
}

// ---------------------------------------------------------------------------------------------
async function mountList(container) {
  let unsub = null;
  let table = null;
  let groups = [];

  container.innerHTML = '<div id="mod-body"></div>';
  const body = container.querySelector('#mod-body');

  async function load() {
    body.innerHTML = loadingState('Loading modifiers...');
    const { data, error } = await scoped(supabase.from('modifier_groups').select('*, modifiers(*)').order('name', { ascending: true }));
    if (error) { body.innerHTML = errorState(error.message); return; }
    groups = data || [];
    if (table) { table.destroy(); table = null; }

    if (!groups.length) {
      body.innerHTML = `
        <div class="form-card mod-empty">
          <span class="rc-empty-icon"><i data-lucide="file-check-2"></i></span>
          <h3>Modifiers</h3>
          <p>Create sets of options that can be applied to items.</p>
          <button type="button" class="btn btn-primary" id="btn-create-mods">Create modifiers</button>
        </div>`;
      body.querySelector('#btn-create-mods').onclick = () => { window.location.hash = '#modifiers?new=1'; };
      if (window.lucide) window.lucide.createIcons({ root: body });
      return;
    }

    body.innerHTML = `
      <div class="page-bar">
        <div class="page-bar-meta"></div>
        <div class="page-bar-actions"><button type="button" class="btn btn-primary" id="btn-add-group"><i data-lucide="plus"></i> Create modifiers</button></div>
      </div>
      <div data-table></div>`;
    body.querySelector('#btn-add-group').onclick = () => { window.location.hash = '#modifiers?new=1'; };
    table = createReportTable(body.querySelector('[data-table]'), {
      id: 'modifiers', exportName: 'modifiers', exportTitle: 'Modifiers', onRefresh: () => load(),
      columns: [
        { key: 'name', label: 'Modifier group', text: (g) => g.name, html: (g) => `<strong>${esc(g.name)}</strong>` },
        { key: 'count', label: 'Modifiers', align: 'right', text: (g) => String((g.modifiers || []).length) },
        { key: 'items', label: 'Modifier list', text: (g) => (g.modifiers || []).map((m) => `${m.name} (${money(priceOf(m))})`).join(', ') || '-' },
        { key: 'actions', label: 'Actions', text: () => '', html: () => '<button type="button" class="rt-view" data-view>Edit</button> <button type="button" class="rt-view text-danger" data-del>Delete</button>' },
      ],
      onView: (id) => { window.location.hash = `#modifiers?edit=${id}`; },
    });
    table.setRows(groups.map((g) => ({ ...g, id: g.id })));
    // delete buttons share the row click handler of the table
    body.querySelector('[data-table]').addEventListener('click', async (e) => {
      const del = e.target.closest('[data-del]');
      if (!del) return;
      const g = groups.find((x) => x.id === del.closest('tr').dataset.id);
      if (g) deleteGroup(g);
    });
    if (window.lucide) window.lucide.createIcons({ root: body });
  }

  async function deleteGroup(g) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Delete modifier group "${g.name}" and all its modifiers?`, confirmLabel: 'Delete', danger: true }))) return;
    await supabase.from('modifiers').delete().eq('group_id', g.id);
    const { error } = await supabase.from('modifier_groups').delete().eq('id', g.id);
    if (error) Toast.error(error.message);
    else { Toast.success(`Modifier group "${g.name}" deleted.`); load(); }
  }

  unsub = globalState.subscribeKey('modifiers', () => load());
  await load();
  return () => { unsub?.(); table?.destroy(); };
}

// ---------------------------------------------------------------------------------------------
async function mountForm(container, editId) {
  const isEdit = !!editId;
  container.innerHTML = loadingState('Loading...');

  const [shopsRes, groupRes] = await Promise.all([
    supabase.from('shops').select('id, name').order('name'),
    isEdit ? supabase.from('modifier_groups').select('*, modifiers(*)').eq('id', editId).maybeSingle() : Promise.resolve(null),
  ]);
  const shops = shopsRes.data || [];
  const group = groupRes?.data || null;
  if (isEdit && !group) {
    container.innerHTML = `<div class="form-card mod-page"><h3>Modifier group not found</h3><button class="btn btn-outline" onclick="window.location.hash='#modifiers'">Back to modifiers</button></div>`;
    return;
  }

  // working copy of the modifiers; ids that already exist are remembered so removed ones can be deleted
  let items = (group?.modifiers || []).map((m) => ({ id: m.id, name: m.name, cost: Number(m.cost) || 0, price: priceOf(m) }));
  const originalIds = items.map((i) => i.id);
  const selected = new Set(isEdit ? [group.shop_id] : shops.map((s) => s.id));
  let showShops = true;

  container.innerHTML = `
    <form id="mod-form" class="mod-page ef" novalidate>
      <div class="form-card">
        <h3>Modifier group information</h3>
        <p class="mod-sub">Set up a modifier group and its modifiers.</p>
        <div class="uf mod-name">
          <input type="text" id="mod-name" maxlength="120" placeholder=" " autocomplete="off" value="${esc(group?.name || '')}" />
          <label for="mod-name">Modifier group name <span class="req">*</span></label>
        </div>
        <div class="uf uf-select mod-name">
          <select id="mod-sel">
            <option value="multiple" ${group?.selection_type === 'multiple' || !group ? 'selected' : ''}>Choose any (multiple)</option>
            <option value="single" ${group?.selection_type === 'single' ? 'selected' : ''}>Choose one (single)</option>
          </select>
          <label for="mod-sel">Selection</label>
        </div>
      </div>

      <div class="form-card">
        <div class="mod-head">
          <div><h3>Modifiers</h3><p class="mod-sub">Add and manage modifiers in this group.</p></div>
          <button type="button" class="btn btn-primary" id="btn-add-mod"><i data-lucide="plus"></i> Add modifier</button>
        </div>
        <div class="table-wrap"><table class="data-table mod-table">
          <thead><tr><th>Modifier name</th><th class="text-right">Cost</th><th class="text-right">Price</th><th class="text-right">Actions</th></tr></thead>
          <tbody id="mod-rows"></tbody>
        </table></div>
      </div>

      <div class="form-card">
        <h3>Shop availability</h3>
        <p class="mod-sub">Choose which shops can use this modifier group.</p>
        <label class="mod-check"><input type="checkbox" id="mod-all" ${isEdit ? 'disabled' : ''} /> <span>Available in all shops</span></label>
        <div id="mod-shops"></div>
        ${isEdit ? '<p class="hint">A modifier group belongs to one shop. To use it in another shop, create it there.</p>' : ''}
      </div>

      <div class="form-card"><div class="form-footer">
        <button type="button" class="btn btn-outline" id="btn-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="btn-save">Save</button>
      </div></div>
    </form>`;
  const $ = (s) => container.querySelector(s);
  enhanceSelects(container);

  function paintRows() {
    $('#mod-rows').innerHTML = items.length
      ? items.map((m, i) => `<tr><td>${esc(m.name)}</td><td class="text-right">${money(m.cost)}</td><td class="text-right">${money(m.price)}</td>
          <td class="text-right"><button type="button" class="btn-icon" data-edit="${i}" title="Edit" aria-label="Edit"><i data-lucide="pencil"></i></button>
          <button type="button" class="btn-icon text-danger" data-rm="${i}" title="Remove" aria-label="Remove"><i data-lucide="trash-2"></i></button></td></tr>`).join('')
      : '<tr><td colspan="4" class="mod-none">No modifiers yet. Click "Add modifier" to add one.</td></tr>';
    if (window.lucide) window.lucide.createIcons({ root: $('#mod-rows') });
  }
  function paintShops() {
    const all = shops.length > 0 && shops.every((s) => selected.has(s.id));
    $('#mod-all').checked = all;
    $('#mod-shops').innerHTML = `
      ${showShops ? `<div class="table-wrap"><table class="data-table mod-table"><thead><tr><th class="mod-avail">Available</th><th>Shop</th></tr></thead><tbody>
        ${shops.map((s) => `<tr><td class="mod-avail"><input type="checkbox" data-shop="${s.id}" ${selected.has(s.id) ? 'checked' : ''} ${isEdit ? 'disabled' : ''} /></td><td>${esc(s.name)}</td></tr>`).join('')}
      </tbody></table></div>` : ''}
      <div class="mod-toggle"><button type="button" class="btn-link" id="btn-toggle-shops">${showShops ? 'Show less' : 'Show more'}</button></div>`;
  }
  paintRows();
  paintShops();
  if (window.lucide) window.lucide.createIcons({ root: container });

  $('#mod-all').onchange = (e) => { selected.clear(); if (e.target.checked) shops.forEach((s) => selected.add(s.id)); paintShops(); };
  $('#mod-shops').onclick = (e) => {
    if (e.target.id === 'btn-toggle-shops') { showShops = !showShops; paintShops(); return; }
    const cb = e.target.closest('[data-shop]');
    if (cb) { if (cb.checked) selected.add(cb.dataset.shop); else selected.delete(cb.dataset.shop); paintShops(); }
  };
  $('#mod-rows').onclick = (e) => {
    const ed = e.target.closest('[data-edit]'); const rm = e.target.closest('[data-rm]');
    if (ed) openModifierModal(Number(ed.dataset.edit));
    if (rm) { items.splice(Number(rm.dataset.rm), 1); paintRows(); }
  };
  $('#btn-add-mod').onclick = () => openModifierModal(-1);
  $('#btn-cancel').onclick = () => { window.location.hash = '#modifiers'; };

  function openModifierModal(index) {
    const cur = index >= 0 ? items[index] : { name: '', cost: 0, price: 0 };
    Modal.open({
      title: index >= 0 ? 'Edit modifier' : 'Add modifier',
      content: `
        <p class="mod-sub" style="margin-top:-6px;">${index >= 0 ? 'Change this modifier.' : 'Add a new modifier to this modifier group.'}</p>
        <form id="form-modifier" class="ef" novalidate>
          <div class="uf"><input type="text" name="name" id="m-name" maxlength="120" placeholder=" " autocomplete="off" value="${esc(cur.name)}" /><label for="m-name">Modifier name <span class="req">*</span></label></div>
          <h4 class="mod-pricing">Pricing</h4>
          <div class="mod-two">
            <div class="uf"><input type="number" step="0.01" min="0" name="cost" id="m-cost" placeholder=" " value="${cur.cost.toFixed(2)}" /><label for="m-cost">Cost</label></div>
            <div class="uf"><input type="number" step="0.01" min="0" name="price" id="m-price" placeholder=" " value="${cur.price.toFixed(2)}" /><label for="m-price">Price</label></div>
          </div>
          <div class="form-footer"><button type="button" class="btn btn-outline" id="m-cancel">Cancel</button><button type="submit" class="btn btn-primary">${index >= 0 ? 'Save' : 'Add modifier'}</button></div>
        </form>`,
      onSubmit: (fd) => {
        const name = String(fd.name || '').trim();
        if (!name) { Toast.error('Enter the modifier name.'); return false; }
        const next = { id: cur.id, name, cost: Math.max(0, parseFloat(fd.cost) || 0), price: Math.max(0, parseFloat(fd.price) || 0) };
        if (index >= 0) items[index] = next; else items.push(next);
        paintRows();
      },
      onOpen: () => { document.getElementById('m-cancel').onclick = () => Modal.close(); },
    });
  }

  // insert rows; "cost" may not exist in the table yet, so retry without it
  async function insertModifiers(rows) {
    let res = await supabase.from('modifiers').insert(rows);
    if (res.error && /cost/i.test(res.error.message || '')) {
      res = await supabase.from('modifiers').insert(rows.map(({ cost, ...r }) => r));
      if (!res.error) Toast.info('Modifiers were saved without cost: add a "cost" column to the modifiers table to keep it.');
    }
    return res;
  }
  const modRow = (m, g, shopId) => ({ shop_id: shopId, group_id: g.id, group_name: g.name, name: m.name, price_impact: m.price, price_delta: m.price, cost: m.cost });

  $('#mod-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('#mod-name').value.trim();
    const selection = $('#mod-sel').value;
    if (!name) { Toast.error('Enter the modifier group name.'); $('#mod-name').focus(); return; }
    if (!isEdit && selected.size === 0) { Toast.error('Choose at least one shop.'); return; }
    const btn = $('#btn-save');
    btn.disabled = true;
    try {
      if (isEdit) {
        const { error } = await supabase.from('modifier_groups').update({ name, selection_type: selection }).eq('id', group.id);
        if (error) { Toast.error(error.message); return; }
        const gone = originalIds.filter((id) => !items.some((i) => i.id === id));
        if (gone.length) await supabase.from('modifiers').delete().in('id', gone);
        for (const m of items.filter((i) => i.id)) {
          let res = await supabase.from('modifiers').update({ name: m.name, price_impact: m.price, price_delta: m.price, cost: m.cost, group_name: name }).eq('id', m.id);
          if (res.error && /cost/i.test(res.error.message || '')) res = await supabase.from('modifiers').update({ name: m.name, price_impact: m.price, price_delta: m.price, group_name: name }).eq('id', m.id);
          if (res.error) { Toast.error(res.error.message); return; }
        }
        const fresh = items.filter((i) => !i.id);
        if (fresh.length) {
          const res = await insertModifiers(fresh.map((m) => modRow(m, { id: group.id, name }, group.shop_id)));
          if (res.error) { Toast.error(res.error.message); return; }
        }
      } else {
        for (const shopId of selected) {
          const { data, error } = await supabase.from('modifier_groups').insert([{ shop_id: shopId, name, selection_type: selection }]).select('id').maybeSingle();
          if (error || !data) { Toast.error(error?.message || 'Could not create the modifier group.'); return; }
          if (items.length) {
            const res = await insertModifiers(items.map((m) => modRow(m, { id: data.id, name }, shopId)));
            if (res.error) { Toast.error(res.error.message); return; }
          }
        }
      }
      Toast.success(isEdit ? 'Modifier group updated.' : 'Modifier group created.');
      window.location.hash = '#modifiers';
    } finally {
      btn.disabled = false;
    }
  };
}
