import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { hasRight } from '../components/permissions.js';
import { scoped } from '../tenant.js';

// ---------------------------------------------------------------------------
// Service staff: people who are NOT POS users (waiters, hairdressers, salespersons ...)
// They can be added to receipts, which feeds the Service staff commissions.
//   #other-staff             list (or the empty-state card)
//   #other-staff?new=1       create
//   #other-staff?edit=<id>   edit
// ---------------------------------------------------------------------------

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function setTitle(text) {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
}

export async function mount(container, _tab, query) {
  const editId = query?.get('edit') || null;
  if (query?.get('new') === '1' || editId) return mountForm(container, editId);
  return mountList(container);
}

// ===========================================================================
async function mountList(container) {
  setTitle('Service staff');
  const canManage = hasRight('employees.manage');
  container.innerHTML = loadingState(`Loading...`);

  const { data, error } = await scoped(
    supabase.from('store_staff').select('*').is('deleted_at', null).order('full_name')
  );
  if (error) {
    container.innerHTML = errorState(error.message);
    return;
  }
  const rows = data || [];

  if (!rows.length) {
    container.innerHTML = `<div class="chart-box">${emptyState({
      icon: 'users-round',
      title: 'No service staff yet',
      text: `The POS system defines 'Service Staff' as non-POS users (e.g., waiters, hairdressers, salespersons) engaged in business activities. Assigning them to receipts aids in commission report generation.`,
      actionHtml: canManage ? '<button class="btn btn-primary" id="btn-new-staff"><i data-lucide="plus"></i> Add service staff</button>' : '',
    })}</div>`;
    if (window.lucide) window.lucide.createIcons({ root: container });
    const b = container.querySelector('#btn-new-staff');
    if (b) b.onclick = () => { window.location.hash = '#other-staff?new=1'; };
    return;
  }

  let search = '';
  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <input type="search" class="page-search" id="staff-search" placeholder="Search service staff" aria-label="Search service staff" />
        <span class="badge badge-teal" id="staff-count">0 staff</span>
      </div>
      <div class="page-bar-actions">
        ${canManage ? '<button class="btn btn-primary" id="btn-new-staff"><i data-lucide="plus"></i> Add service staff</button>' : ''}
      </div>
    </div>
    <div class="chart-box table-card"><div id="staff-table"></div></div>`;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const tableEl = container.querySelector('#staff-table');
  const searchEl = container.querySelector('#staff-search');

  function render() {
    const items = rows.filter((r) => !search || [r.full_name, r.phone, r.staff_type, r.staff_no].some((v) => String(v ?? '').toLowerCase().includes(search)));
    tableEl.innerHTML = `
      <table class="data-table">
        <thead><tr><th>Staff ID</th><th>Name</th><th>Contact number</th><th>Type</th><th>Status</th></tr></thead>
        <tbody>
          ${items.map((r) => `
            <tr class="${canManage ? 'row-clickable' : ''}" data-id="${r.id}">
              <td>${esc(r.staff_no ?? '-')}</td>
              <td><strong>${esc(r.full_name)}</strong></td>
              <td>${esc(r.phone || '-')}</td>
              <td>${esc(r.staff_type || 'N/A')}</td>
              <td>${r.is_active !== false ? '<span class="badge badge-teal">Active</span>' : '<span class="badge">Inactive</span>'}</td>
            </tr>`).join('') || '<tr><td colspan="5" class="table-empty">No matching service staff.</td></tr>'}
        </tbody>
      </table>`;
    const countEl = container.querySelector('#staff-count');
    if (countEl) countEl.textContent = `${items.length} staff`;
    if (canManage) {
      tableEl.querySelectorAll('tr[data-id]').forEach((tr) => {
        tr.onclick = () => { window.location.hash = `#other-staff?edit=${tr.dataset.id}`; };
      });
    }
  }
  render();

  const nb = container.querySelector('#btn-new-staff');
  if (nb) nb.onclick = () => { window.location.hash = '#other-staff?new=1'; };
  searchEl.oninput = () => { search = searchEl.value.trim().toLowerCase(); render(); };
}

// ===========================================================================
async function mountForm(container, editId) {
  const isEdit = !!editId;
  setTitle(isEdit ? 'Edit service staff' : 'Add service staff');

  if (!hasRight('employees.manage')) {
    container.innerHTML = '<div class="form-card form-page"><h3>No access</h3><p class="text-note">Your role does not include the right to manage staff.</p></div>';
    return;
  }
  container.innerHTML = loadingState(`Loading...`);

  const [typesRes, itemRes, maxRes] = await Promise.all([
    scoped(supabase.from('service_staff_types').select('id, name').order('name')),
    isEdit ? supabase.from('store_staff').select('*').eq('id', editId).maybeSingle() : Promise.resolve(null),
    scoped(supabase.from('store_staff').select('staff_no').order('staff_no', { ascending: false, nullsFirst: false }).limit(1)),
  ]);
  let types = typesRes.data || [];
  const item = itemRes?.data || null;
  if (isEdit && !item) {
    container.innerHTML = '<div class="form-card form-page"><h3>Not found</h3><button class="btn btn-outline" onclick="window.location.hash=\'#other-staff\'">Back</button></div>';
    return;
  }
  const nextNo = Math.max(999, Number(maxRes.data?.[0]?.staff_no || 999)) + 1;

  const st = { type: item?.staff_type || '' };

  container.innerHTML = `
    <form id="staff-form" class="form-page" novalidate>
      <div class="form-card">
        <h3>${isEdit ? 'Edit service staff' : 'Create service staff'}</h3>
        <div class="form-group">
          <label>Name <span class="req">*</span></label>
          <input type="text" id="ss-name" maxlength="120" value="${esc(item?.full_name || '')}" autocomplete="off" />
        </div>
        <div class="form-group">
          <label>Contact number</label>
          <input type="tel" id="ss-phone" value="${esc(item?.phone || '')}" placeholder="+254 7..." autocomplete="off" />
        </div>
        <div class="form-group">
          <label>Type</label>
          <div class="select-search" id="type-picker">
            <button type="button" class="select-search-btn" id="type-btn"><i data-lucide="users-round"></i><span class="label" id="type-label"></span><i data-lucide="chevron-down"></i></button>
            <div class="select-search-panel hidden" id="type-panel"><div class="select-search-list" id="type-list"></div></div>
          </div>
        </div>
        <div class="form-group">
          <label>Staff ID</label>
          <input type="text" id="ss-no" inputmode="numeric" value="${esc(item?.staff_no ?? nextNo)}" />
        </div>
        ${isEdit ? `
        <div class="access-toggle-row" style="padding-bottom:0;">
          <div><strong style="font-size:0.9375rem;">Active</strong><span>Inactive staff cannot be added to new receipts.</span></div>
          <label class="switch"><input type="checkbox" id="ss-active" ${item.is_active !== false ? 'checked' : ''} /><span class="switch-slider"></span></label>
        </div>` : ''}
      </div>
      <div class="form-card">
        <div class="form-footer">
          ${isEdit ? '<div class="footer-left"><button type="button" class="btn btn-outline text-danger" id="btn-del">Delete</button></div>' : ''}
          <button type="button" class="btn btn-outline" id="btn-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="btn-save" ${isEdit ? '' : 'disabled'}>Save</button>
        </div>
      </div>
    </form>`;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const $ = (s) => container.querySelector(s);
  const nameEl = $('#ss-name');
  const saveBtn = $('#btn-save');
  nameEl.oninput = () => { saveBtn.disabled = !nameEl.value.trim(); };

  // ---- type picker ----
  const panel = $('#type-panel');
  const list = $('#type-list');
  function renderTypes() {
    $('#type-label').textContent = st.type || 'N/A';
    list.innerHTML =
      `<button type="button" class="select-search-option ${!st.type ? 'selected' : ''}" data-type=""><span>N/A</span></button>` +
      types.map((t) => `<button type="button" class="select-search-option ${st.type === t.name ? 'selected' : ''}" data-type="${esc(t.name)}"><span>${esc(t.name)}</span></button>`).join('') +
      '<button type="button" class="select-search-option create-link" data-new-type><span>Create new type</span></button>';
    list.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => { st.type = b.dataset.type; panel.classList.add('hidden'); renderTypes(); };
    });
    list.querySelector('[data-new-type]').onclick = () => { panel.classList.add('hidden'); openNewType(); };
  }
  $('#type-btn').onclick = (e) => { e.stopPropagation(); panel.classList.toggle('hidden'); };
  panel.onclick = (e) => e.stopPropagation();
  const outside = () => panel.classList.add('hidden');
  document.addEventListener('click', outside);
  renderTypes();

  function openNewType() {
    Modal.open({
      title: 'Create new type',
      content: `<form id="form-new-type"><div class="form-group"><label>Type name</label><input type="text" name="name" required maxlength="60" placeholder="e.g. Waiter" /></div>
        <button type="submit" class="btn btn-primary btn-block">Create type</button></form>`,
      onSubmit: async (fd) => {
        const name = String(fd.name || '').trim();
        if (!name) return false;
        const { data, error } = await supabase.from('service_staff_types')
          .insert([{ shop_id: globalState.activeShopId, name }]).select('id, name').single();
        if (error) { Toast.error(error.code === '23505' ? 'That type already exists.' : error.message); return false; }
        types = [...types, data].sort((a, b) => a.name.localeCompare(b.name));
        st.type = data.name;
        renderTypes();
      },
    });
  }

  $('#btn-cancel').onclick = () => { window.location.hash = '#other-staff'; };

  const del = $('#btn-del');
  if (del) {
    del.onclick = async () => {
      if (!window.confirm(`Delete ${item.full_name}?`)) return;
      const { error } = await supabase.from('store_staff')
        .update({ deleted_at: new Date().toISOString(), deleted_by: globalState.user?.id }).eq('id', item.id);
      if (error) { Toast.error(error.message); return; }
      Toast.success('Service staff deleted.');
      window.location.hash = '#other-staff';
    };
  }

  $('#staff-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = nameEl.value.trim();
    if (!name) return;
    const payload = {
      full_name: name,
      phone: $('#ss-phone').value.trim() || null,
      staff_type: st.type || null,
      staff_no: parseInt($('#ss-no').value, 10) || nextNo,
      updated_at: new Date().toISOString(),
    };
    if (isEdit) payload.is_active = $('#ss-active').checked;
    saveBtn.disabled = true;
    const { error } = isEdit
      ? await supabase.from('store_staff').update(payload).eq('id', item.id)
      : await supabase.from('store_staff').insert([{ ...payload, shop_id: globalState.activeShopId }]);
    saveBtn.disabled = false;
    if (error) { Toast.error(error.message); return; }
    Toast.success(isEdit ? 'Service staff updated.' : 'Service staff created.');
    window.location.hash = '#other-staff';
  };

  return () => document.removeEventListener('click', outside);
}
