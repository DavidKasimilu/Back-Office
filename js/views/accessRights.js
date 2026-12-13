import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { hasRight, myRights } from '../components/permissions.js';
import {
  RIGHT_GROUPS, POS_RIGHTS, POS_MENU_RIGHTS, POS_MENU_KEYS, BACKOFFICE_RIGHT_KEYS, POS_RIGHT_KEYS,
  fetchAccessRoles, expandRights, slugify,
} from '../components/rights.js';

// ---------------------------------------------------------------------------
// Roles & permissions
//   #access-rights              the list
//   #access-rights?new=1        create a role   (&back=employees%3Fnew%3D1 returns there afterwards)
//   #access-rights?edit=<id>    edit a role (system roles open read-only)
// A role = POS access and/or Back office access + the rights it carries.
// Every role can be changed except Administrator (it always has everything).
// ---------------------------------------------------------------------------

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function setTitle(text) {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
}

export async function mount(container, _tab, query) {
  const editId = query?.get('edit') || null;
  const isNew = query?.get('new') === '1';
  const back = query?.get('back') || 'access-rights';
  if (isNew || editId) return mountForm(container, editId, back);
  return mountList(container);
}

// ===========================================================================
// LIST
// ===========================================================================
async function mountList(container) {
  setTitle('Roles & permissions');
  const canManage = hasRight('roles.manage');
  let roles = [];
  let counts = {};
  let search = '';

  container.innerHTML = `
    <div class="chart-box flush">
      <div class="page-toolbar">
        <div>${canManage ? '<button class="btn btn-primary" id="btn-add-role">Add role</button>' : ''}</div>
        <div class="toolbar-icons">
          <input type="search" class="toolbar-search hidden" id="role-search" placeholder="Search roles" />
          <button type="button" class="toolbar-icon-btn" id="role-search-toggle" title="Search"><i data-lucide="search"></i></button>
          <button type="button" class="toolbar-icon-btn" id="role-refresh" title="Refresh"><i data-lucide="refresh-cw"></i></button>
        </div>
      </div>
      <div class="table-wrap" id="roles-table"></div>
    </div>`;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const tableEl = container.querySelector('#roles-table');
  const searchEl = container.querySelector('#role-search');

  const addBtn = container.querySelector('#btn-add-role');
  if (addBtn) addBtn.onclick = () => { window.location.hash = '#access-rights?new=1'; };
  container.querySelector('#role-refresh').onclick = () => load();
  container.querySelector('#role-search-toggle').onclick = () => {
    searchEl.classList.toggle('hidden');
    if (!searchEl.classList.contains('hidden')) searchEl.focus();
    else { search = ''; searchEl.value = ''; render(); }
  };
  searchEl.oninput = () => { search = searchEl.value.trim().toLowerCase(); render(); };

  async function load() {
    tableEl.innerHTML = loadingState(`Loading roles...`);
    const [{ roles: list, error }, profRes] = await Promise.all([
      fetchAccessRoles(),
      supabase.from('profiles').select('id, role, role_id').is('deleted_at', null),
    ]);
    if (error) {
      tableEl.innerHTML = errorState(`Roles are not set up yet. Run the 20261128 migration in Supabase first. (${esc(error.message)})`);
      return;
    }
    roles = list;
    counts = {};
    const keyOf = { admin: 'administrator', owner: 'administrator', manager: 'manager', cashier: 'cashier', staff: 'cashier' };
    (profRes.data || []).forEach((p) => {
      const r = roles.find((x) => x.id === p.role_id) || roles.find((x) => x.is_system && x.role_key === keyOf[p.role]);
      if (r) counts[r.id] = (counts[r.id] || 0) + 1;
    });
    render();
  }

  function render() {
    const items = roles.filter((r) => !search || r.name.toLowerCase().includes(search));
    if (!items.length) {
      tableEl.innerHTML = '<div style="padding:48px 24px; text-align:center; color:var(--text-subtle);">No roles found.</div>';
      return;
    }
    tableEl.innerHTML = `
      <table class="data-table">
        <thead><tr><th>User role</th><th>Access</th><th>Employees</th></tr></thead>
        <tbody>
          ${items.map((r) => `
            <tr class="row-clickable" data-role="${r.id}">
              <td><strong>${esc(r.name)}</strong>${r.is_system ? ' <span class="badge" style="margin-left:6px;">System</span>' : ''}</td>
              <td>
                ${r.pos_access ? '<span class="access-chip">POS</span>' : ''}
                ${r.backoffice_access ? '<span class="access-chip">BACKOFFICE</span>' : ''}
              </td>
              <td>${counts[r.id] || 0}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
    tableEl.querySelectorAll('tr[data-role]').forEach((tr) => {
      tr.onclick = () => { window.location.hash = `#access-rights?edit=${tr.dataset.role}`; };
    });
  }

  await load();
  return () => {};
}

// ===========================================================================
// CREATE / EDIT
// ===========================================================================
async function mountForm(container, editId, back) {
  const isEdit = !!editId;
  setTitle(isEdit ? 'Edit role' : 'Create role');
  const goBack = () => { window.location.hash = `#${back}`; };

  if (!hasRight('roles.manage') && !isEdit) {
    container.innerHTML = '<div class="form-card form-page"><h3>No access</h3><p style="color:var(--text-muted); font-size:0.875rem;">Your role does not include the right to create roles.</p></div>';
    return;
  }

  container.innerHTML = loadingState(`Loading...`);

  let role = null;
  let employeeCount = 0;
  if (isEdit) {
    const [{ roles }, cnt] = await Promise.all([
      fetchAccessRoles(),
      supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role_id', editId).is('deleted_at', null),
    ]);
    role = roles.find((r) => r.id === editId) || null;
    employeeCount = cnt.count || 0;
    if (!role) {
      container.innerHTML = '<div class="form-card form-page"><h3>Role not found</h3><button class="btn btn-outline" onclick="window.location.hash=\'#access-rights\'">Back to roles</button></div>';
      return;
    }
  }

  const isAdminRole = role?.base_role === 'admin';
  const readOnly = isAdminRole || !hasRight('roles.manage');
  const own = myRights();
  const ownAll = own.includes('*');
  const ownExpanded = expandRights(own);
  const canGrant = (key) => ownAll || ownExpanded.includes(key);

  const st = {
    pos: role ? role.pos_access : true,
    back: role ? role.backoffice_access : false,
    rights: new Set(role ? (role.rights.includes('*') ? [...BACKOFFICE_RIGHT_KEYS, ...POS_RIGHT_KEYS] : expandRights(role.rights)) : ['pos.sales', 'pos.manage_sales', 'pos.shift']),
  };
  // a role saved before the POS menu rights existed could open every menu item: show it that way
  if (role && !role.rights.includes('*') && !role.rights.some((k) => k.startsWith('pos.'))) POS_MENU_KEYS.forEach((k) => st.rights.add(k));

  const dis = readOnly ? 'disabled' : '';

  container.innerHTML = `
    <form id="role-form" class="form-page" novalidate>
      ${isAdminRole ? '<div class="notice-bar"><i data-lucide="info"></i><span>The Administrator role always has every right and cannot be changed.</span></div>' : ''}
      ${role?.is_system && !isAdminRole ? '<div class="notice-bar"><i data-lucide="info"></i><span>This is a built-in role. You can change what it can do; its name stays.</span></div>' : ''}

      <div class="form-card">
        <h3>${isEdit ? 'Role' : 'Create role'}</h3>
        <div class="form-group">
          <label>User role</label>
          <input type="text" id="role-name" maxlength="60" value="${esc(role?.name || '')}" placeholder="e.g. Supervisor" autocomplete="off" ${dis || (role?.is_system ? 'disabled' : '')} />
        </div>

        <div class="access-toggle-row">
          <div><strong>POS</strong><span>Employees can log in to the app using their personal PIN code</span></div>
          <label class="switch"><input type="checkbox" id="role-pos" ${st.pos ? 'checked' : ''} ${dis} /><span class="switch-slider"></span></label>
        </div>
        <div class="access-toggle-row">
          <div><strong>Back office</strong><span>Employees can log in to the back office using their email and password</span></div>
          <label class="switch"><input type="checkbox" id="role-back" ${st.back ? 'checked' : ''} ${dis} /><span class="switch-slider"></span></label>
        </div>
      </div>

      <div class="form-card hidden" id="back-rights-card">
        <h3>Back office rights</h3>
        <p class="hint" style="margin-top:-8px; margin-bottom:12px;">View opens the pages. Manage also allows creating, editing and deleting.</p>
        <table class="rights-table">
          <thead><tr><th>Module</th><th>View</th><th>Manage</th></tr></thead>
          <tbody>
            ${RIGHT_GROUPS.map((g) => `
              <tr>
                <td>${esc(g.label)}<small>${esc(g.hint)}</small></td>
                <td><input type="checkbox" data-right="${g.view}" ${st.rights.has(g.view) ? 'checked' : ''} ${dis || (canGrant(g.view) ? '' : 'disabled')} /></td>
                <td>${g.manage ? `<input type="checkbox" data-right="${g.manage}" ${st.rights.has(g.manage) ? 'checked' : ''} ${dis || (canGrant(g.manage) ? '' : 'disabled')} />` : ''}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>

      <div class="form-card hidden" id="pos-rights-card">
        <h3>Mobile POS menu</h3>
        <p class="hint" style="margin-top:-8px; margin-bottom:8px;">Menu items that are not ticked are greyed out in the POS app for this role.</p>
        ${POS_MENU_RIGHTS.map((r) => `
          <label class="pos-right-row">
            <input type="checkbox" data-right="${r.key}" ${st.rights.has(r.key) ? 'checked' : ''} ${dis || (canGrant(r.key) ? '' : 'disabled')} />
            ${esc(r.label)}
          </label>`).join('')}
        <h3 style="margin-top:18px;">POS actions</h3>
        ${POS_RIGHTS.map((r) => `
          <label class="pos-right-row">
            <input type="checkbox" data-right="${r.key}" ${st.rights.has(r.key) ? 'checked' : ''} ${dis || (canGrant(r.key) ? '' : 'disabled')} />
            ${esc(r.label)}
          </label>`).join('')}
      </div>

      <div class="form-card">
        <div class="form-footer">
          ${isEdit && !role.is_system && hasRight('roles.manage') ? `<div class="footer-left"><button type="button" class="btn btn-outline text-danger" id="btn-delete-role">Delete</button></div>` : ''}
          <button type="button" class="btn btn-outline" id="btn-cancel">${readOnly ? 'Back' : 'Cancel'}</button>
          ${readOnly ? '' : `<button type="submit" class="btn btn-primary" id="btn-save">${isEdit ? 'Save' : 'Create'}</button>`}
        </div>
      </div>
    </form>`;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const $ = (s) => container.querySelector(s);
  const boxes = () => [...container.querySelectorAll('input[data-right]')];

  function syncCards() {
    $('#back-rights-card').classList.toggle('hidden', !st.back);
    $('#pos-rights-card').classList.toggle('hidden', !st.pos);
  }
  $('#role-pos').onchange = (e) => { st.pos = e.target.checked; syncCards(); };
  $('#role-back').onchange = (e) => { st.back = e.target.checked; syncCards(); };
  syncCards();

  // Manage implies View
  boxes().forEach((cb) => {
    cb.onchange = () => {
      const key = cb.dataset.right;
      if (cb.checked) st.rights.add(key); else st.rights.delete(key);
      if (key.endsWith('.manage') && cb.checked) {
        const viewKey = key.replace(/\.manage$/, '.view');
        st.rights.add(viewKey);
        const v = container.querySelector(`input[data-right="${viewKey}"]`);
        if (v) v.checked = true;
      }
      if (key.endsWith('.view') && !cb.checked) {
        const manageKey = key.replace(/\.view$/, '.manage');
        st.rights.delete(manageKey);
        const m = container.querySelector(`input[data-right="${manageKey}"]`);
        if (m) m.checked = false;
      }
    };
  });

  $('#btn-cancel').onclick = goBack;

  const del = $('#btn-delete-role');
  if (del) {
    del.onclick = async () => {
      if (employeeCount > 0) {
        Toast.error(`${employeeCount} employee(s) still have this role. Move them to another role first.`);
        return;
      }
      if (!window.confirm(`Delete the role "${role.name}"?`)) return;
      const { error } = await supabase.from('access_roles').update({ deleted_at: new Date().toISOString() }).eq('id', role.id);
      if (error) { Toast.error(error.message); return; }
      Toast.success('Role deleted.');
      window.location.hash = '#access-rights';
    };
  }

  $('#role-form').onsubmit = async (e) => {
    e.preventDefault();
    if (readOnly) return;

    const name = role?.is_system ? role.name : $('#role-name').value.trim();
    if (!name) { Toast.error('Enter a name for the role.'); $('#role-name').focus(); return; }
    if (!st.pos && !st.back) { Toast.error('Turn on POS, Back office or both.'); return; }

    // keep only the rights that belong to the access that is switched on
    const rights = [...st.rights].filter((k) =>
      (st.back && BACKOFFICE_RIGHT_KEYS.includes(k)) || (st.pos && POS_RIGHT_KEYS.includes(k)));

    // Security level: people who manage employees work at manager level, everyone else at cashier level
    const baseRole = st.back && rights.includes('employees.manage') ? 'manager' : 'cashier';
    // a built-in role keeps its name and security level; only what it can do changes
    const payload = role?.is_system
      ? { pos_access: st.pos, backoffice_access: st.back, rights }
      : { name, role_key: slugify(name), base_role: baseRole, pos_access: st.pos, backoffice_access: st.back, rights };

    const saveBtn = $('#btn-save');
    saveBtn.disabled = true;
    const { error } = isEdit
      ? await supabase.from('access_roles').update(payload).eq('id', role.id)
      : await supabase.from('access_roles').insert([{ ...payload, organization_id: globalState.profile?.organization_id }]);
    saveBtn.disabled = false;

    if (error) {
      Toast.error(error.code === '23505' ? 'A role with this name already exists.' : error.message);
      return;
    }
    Toast.success(isEdit ? 'Role saved.' : 'Role created.');
    goBack();
  };

  return () => {};
}
