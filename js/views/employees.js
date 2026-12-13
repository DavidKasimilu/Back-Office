import { enhanceSelect } from '../components/FilterSelect.js';
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { confirmDialog } from '../components/Confirm.js';
import { hasRight, isAdmin } from '../components/permissions.js';
import { fetchAccessRoles } from '../components/rights.js';
import { pinBoxesHtml, bindPinBoxes, isWeakPin, PIN_HELP, ensureOwnPin } from '../components/PinInput.js';
import { shopSelectHtml, bindShopSelect } from '../components/ShopSelect.js';

// ---------------------------------------------------------------------------
// Employees
//   #employees              the list
//   #employees?new=1        create an employee
//   #employees?edit=<id>    edit an employee
// Roles live on their own page (Employees > Roles & permissions).
// ---------------------------------------------------------------------------

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Employees created without an email get a private placeholder address (the login system needs one)
const isPlaceholderEmail = (e) => /@noemail\.quicksell\.invalid$/i.test(String(e || ''));

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const TIER_LABEL = { admin: 'Administrator', owner: 'Administrator', manager: 'Manager', cashier: 'Cashier', staff: 'Cashier' };
const TIER_ROLE_KEY = { admin: 'administrator', owner: 'administrator', manager: 'manager', cashier: 'cashier', staff: 'cashier' };

// Used until the roles migration has been run: the old fixed roles
const LEGACY_ROLES = [
  { id: 'tier:cashier', name: 'Cashier', role_key: 'cashier', base_role: 'cashier', pos_access: true, backoffice_access: false, legacy: true },
  { id: 'tier:manager', name: 'Manager', role_key: 'manager', base_role: 'manager', pos_access: true, backoffice_access: true, legacy: true },
  { id: 'tier:admin', name: 'Administrator', role_key: 'administrator', base_role: 'admin', pos_access: true, backoffice_access: true, legacy: true },
];

function setTitle(text) {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
}

async function loadRoles() {
  const { roles } = await fetchAccessRoles();
  return roles.length ? { roles, legacy: false } : { roles: LEGACY_ROLES, legacy: true };
}

function roleForMember(member, roles) {
  if (!member) return null;
  return (
    roles.find((r) => r.id === member.role_id) ||
    roles.find((r) => r.id === `tier:${member.role}`) ||
    roles.find((r) => r.is_system && r.role_key === TIER_ROLE_KEY[member.role]) ||
    roles.find((r) => r.role_key === TIER_ROLE_KEY[member.role]) ||
    null
  );
}

export async function mount(container, _tab, query) {
  const editId = query?.get('edit') || null;
  const isNew = query?.get('new') === '1';
  if (isNew || editId) return mountForm(container, editId);
  return mountList(container);
}

// ===========================================================================
// Shared: one-time credentials dialog, password reset, delete
// ===========================================================================
function showCredentialsModal(title, fullName, email, password, pin = '') {
  Modal.open({
    title,
    content: `
      <p style="margin-bottom:10px;">Share these sign-in details with <strong>${esc(fullName)}</strong>. Copy it now.</p>
      <div style="background:var(--bg-subtle); border:1px solid var(--border-subtle); border-radius:6px; padding:12px; font-family:monospace; user-select:all;">
        Email: ${esc(email)}<br/>
        ${password ? `Password: <strong>${esc(password)}</strong>` : ''}${pin ? `<br/>POS PIN: <strong>${esc(pin)}</strong>` : ''}
      </div>
      <button type="button" id="btn-copy-credentials" class="btn btn-outline btn-sm" style="margin-top:10px;">Copy details</button>
      <p style="margin-top:10px; font-size:0.8rem; color:var(--text-muted);">The password is for the back office; on the POS they sign in with their 4-digit PIN. Passwords are case-sensitive; ask them to change it from their profile after the first sign-in. Administrators can view these again on the employee page until the employee changes them.</p>
    `,
  });
  setTimeout(() => {
    const copyBtn = document.getElementById('btn-copy-credentials');
    if (!copyBtn) return;
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText([`Email: ${email}`, password && `Password: ${password}`, pin && `POS PIN: ${pin}`].filter(Boolean).join('\n'));
        Toast.success('Copied to clipboard.');
      } catch (e) {
        Toast.error('Could not copy. Select the text and copy it manually.');
      }
    };
  }, 50);
}

// Talks to the staff-vault edge function (email change, password reset, viewing stored PIN / password)
async function callVault(body) {
  const { data, error } = await supabase.functions.invoke('staff-vault', {
    body: { ...body, shop_id: globalState.activeShopId || null },
  });
  if (data?.error) return { error: data.error };
  if (error || !data) return { error: 'The sign-in details service did not respond. Make sure the staff-vault function is deployed.' };
  return { data };
}

// The create call may not return the new id, so fall back to looking the person up
async function findNewEmployeeId(data, email, fullName) {
  const direct = data?.id || data?.user_id || data?.user?.id || data?.profile?.id || data?.employee?.id;
  if (direct) return direct;
  try {
    let q = supabase.from('profiles').select('id');
    q = email ? q.eq('email', email) : q.eq('full_name', fullName).order('created_at', { ascending: false });
    const { data: rows } = await q.limit(1);
    return rows?.[0]?.id || null;
  } catch (e) {
    return null;
  }
}

async function resetEmployeePassword(member, onNewPassword) {
  if (member.id === globalState.user?.id) return;
  if (isPlaceholderEmail(member.email)) {
    Toast.error('Add an email address for this employee and save first. The back office password goes with the email.');
    return;
  }
  const name = member.full_name || member.email;
  const ok = await confirmDialog({
    title: 'Reset password',
    message: `Create a new temporary password for ${name}? Their current password will stop working.`,
    confirmLabel: 'Reset password',
    danger: true,
  });
  if (!ok) return;
  const res = await callVault({ action: 'reset_password', id: member.id });
  if (res.error) {
    Toast.error(res.error);
    return;
  }
  showCredentialsModal('New temporary password', name, member.email, res.data.temp_password);
  if (onNewPassword) onNewPassword(res.data.temp_password);
}

function confirmDeleteEmployee(member, onDone) {
  if (member.id === globalState.user?.id) {
    Toast.error('You cannot delete your currently signed-in account.');
    return;
  }

  Modal.open({
    title: 'Delete employee',
    content: `
      <form id="form-employee-delete">
        <p style="font-size:0.875rem; color:var(--text-main); margin-bottom:12px;">
          Delete <strong>${esc(member.full_name || member.email)}</strong>?
        </p>
        <p style="font-size:0.8rem; color:var(--text-muted); background:var(--color-danger-bg); border:1px solid var(--color-danger-border); padding:10px 12px; border-radius:6px; margin-bottom:18px;">
          Their POS and back office access stops immediately. They move to <strong>Deleted items</strong> for 30 days, where you can restore them. After that they are removed for good. Past sales stay intact.
        </p>
        <div style="display:flex; gap:10px; justify-content:flex-end;">
          <button type="button" class="btn btn-outline" id="btn-cancel-emp-del">Cancel</button>
          <button type="submit" class="btn btn-danger">Delete employee</button>
        </div>
      </form>
    `,
    onSubmit: async () => {
      const { data, error } = await supabase.functions.invoke('staff-admin', {
        body: { action: 'remove', id: member.id },
      });
      if (error || data?.error) {
        Toast.error(data?.error || error.message || 'Could not remove this employee.');
        return;
      }
      Toast.success(`"${member.full_name || member.email}" moved to Deleted items. You can restore them for 30 days.`);
      if (onDone) onDone();
    },
  });

  setTimeout(() => {
    const cancelBtn = document.getElementById('btn-cancel-emp-del');
    if (cancelBtn) cancelBtn.onclick = () => Modal.close();
  }, 30);
}

// ===========================================================================
// LIST
// ===========================================================================
async function mountList(container) {
  setTitle('Employees');
  const canManage = hasRight('employees.manage');

  const COLUMNS = [
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Phone' },
    { key: 'role', label: 'Role' },
    { key: 'shop', label: 'Shop' },
    { key: 'pin', label: 'POS PIN' },
    { key: 'commission', label: 'Commission' },
    { key: 'status', label: 'Status' },
  ];
  const visible = new Set(['name', 'email', 'phone', 'role', 'shop', 'pin', 'status']);

  let rows = [];
  let roles = [];
  let pinSet = null; // null = unknown (migration not applied)
  let shopNames = new Map(); // employee id -> names of the shops they work in
  let search = '';
  let page = 1;
  let perPage = 10;

  container.innerHTML = `
    <div class="chart-box flush">
      <div class="page-toolbar">
        <div>
          ${canManage ? '<button class="btn btn-primary" id="btn-create-employee">Create employee</button>' : ''}
        </div>
        <div class="toolbar-icons">
          <input type="search" class="toolbar-search hidden" id="emp-search" placeholder="Search employees" />
          <button type="button" class="toolbar-icon-btn" id="emp-search-toggle" title="Search"><i data-lucide="search"></i></button>
          <button type="button" class="toolbar-icon-btn" id="emp-refresh" title="Refresh"><i data-lucide="refresh-cw"></i></button>
          <button type="button" class="toolbar-icon-btn" id="emp-columns" title="Columns"><i data-lucide="columns-3"></i></button>
          <div class="column-menu hidden" id="emp-column-menu">
            ${COLUMNS.map(
              (c) => `<label><input type="checkbox" data-col="${c.key}" ${visible.has(c.key) ? 'checked' : ''} /> ${c.label}</label>`
            ).join('')}
          </div>
        </div>
      </div>
      <div class="table-wrap" id="emp-table"></div>
      <div class="table-footer" id="emp-footer"></div>
    </div>
  `;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const tableEl = container.querySelector('#emp-table');
  const footerEl = container.querySelector('#emp-footer');
  const searchEl = container.querySelector('#emp-search');
  const menuEl = container.querySelector('#emp-column-menu');

  // ---- toolbar -------------------------------------------------------------
  const createBtn = container.querySelector('#btn-create-employee');
  if (createBtn) {
    createBtn.onclick = async () => {
      // First time: everyone who adds employees needs a PIN of their own first
      if (!(await ensureOwnPin())) return;
      window.location.hash = '#employees?new=1';
    };
  }

  container.querySelector('#emp-search-toggle').onclick = () => {
    searchEl.classList.toggle('hidden');
    if (!searchEl.classList.contains('hidden')) searchEl.focus();
    else { search = ''; searchEl.value = ''; page = 1; render(); }
  };
  searchEl.oninput = () => { search = searchEl.value.trim().toLowerCase(); page = 1; render(); };
  container.querySelector('#emp-refresh').onclick = () => load();

  container.querySelector('#emp-columns').onclick = (e) => {
    e.stopPropagation();
    menuEl.classList.toggle('hidden');
  };
  menuEl.onclick = (e) => e.stopPropagation();
  menuEl.querySelectorAll('[data-col]').forEach((cb) => {
    cb.onchange = () => {
      if (cb.checked) visible.add(cb.dataset.col);
      else visible.delete(cb.dataset.col);
      if (!visible.size) { visible.add('name'); cb.checked = cb.dataset.col === 'name'; }
      render();
    };
  });
  const closeMenu = () => menuEl.classList.add('hidden');
  document.addEventListener('click', closeMenu);

  // ---- data ----------------------------------------------------------------
  async function load() {
    tableEl.innerHTML = loadingState(`Loading employees...`);

    // the database already limits this to the shops the person works in
    const q = supabase.from('profiles').select('*, shops!shop_id(name)').is('deleted_at', null).order('full_name');

    const [staffRes, rolesRes, pinRes, esRes, shopsRes] = await Promise.all([
      q, loadRoles(), supabase.rpc('staff_pin_status'),
      supabase.from('employee_shops').select('user_id, shop_id'),
      supabase.from('shops').select('id, name'),
    ]);
    const shopName = new Map((shopsRes.data || []).map((s) => [s.id, s.name]));
    shopNames = new Map();
    (esRes.data || []).forEach((r) => {
      if (!shopNames.has(r.user_id)) shopNames.set(r.user_id, []);
      if (shopName.get(r.shop_id)) shopNames.get(r.user_id).push(shopName.get(r.shop_id));
    });

    if (staffRes.error) {
      tableEl.innerHTML = errorState(`${esc(staffRes.error.message)}`);
      footerEl.innerHTML = '';
      return;
    }
    rows = (staffRes.data || []).filter((m) => !m.deleted_at);      // binned employees live under Deleted items
    roles = rolesRes.roles;
    pinSet = pinRes.error ? null : new Set(pinRes.data || []);
    render();
  }

  // ---- table ---------------------------------------------------------------
  function render() {
    const filtered = rows.filter((m) => {
      if (!search) return true;
      const roleName = roleForMember(m, roles)?.name || '';
      return [m.full_name, m.email, m.phone, roleName].some((v) => String(v || '').toLowerCase().includes(search));
    });

    if (!filtered.length) {
      tableEl.innerHTML = `
        <div style="padding:48px 24px; text-align:center; color:var(--text-subtle);">
          <p style="font-size:0.9rem; margin-bottom:8px;">${search ? 'No employees match your search.' : 'No employees yet.'}</p>
          ${!search && canManage ? '<button class="btn btn-primary btn-sm" id="btn-empty-add">Create the first employee</button>' : ''}
        </div>`;
      footerEl.innerHTML = '';
      const emptyBtn = tableEl.querySelector('#btn-empty-add');
      if (emptyBtn) emptyBtn.onclick = () => createBtn && createBtn.click();
      return;
    }

    const pages = Math.max(1, Math.ceil(filtered.length / perPage));
    page = Math.min(page, pages);
    const slice = filtered.slice((page - 1) * perPage, page * perPage);
    const cols = COLUMNS.filter((c) => visible.has(c.key));

    const cell = (m, key) => {
      const role = roleForMember(m, roles);
      const isSelf = m.id === globalState.user?.id;
      switch (key) {
        case 'name':
          return `<strong>${esc(m.full_name || 'Unnamed')}</strong>${isSelf ? ' <span class="badge badge-teal" style="margin-left:6px;">YOU</span>' : ''}`;
        case 'email':
          return esc(isPlaceholderEmail(m.email) ? '-' : m.email || '-');
        case 'phone':
          return esc(m.phone || '-');
        case 'role':
          return esc(role?.name || TIER_LABEL[m.role] || m.role || '-');
        case 'shop': {
          if (m.all_shops || (!m.shop_id && !(shopNames.get(m.id) || []).length)) return 'All shops';
          const names = shopNames.get(m.id) || (m.shops?.name ? [m.shops.name] : []);
          return esc(names.length ? names.join(', ') : m.shops?.name || '-');
        }
        case 'pin': {
          if (role && role.pos_access === false) return '<span style="color:var(--text-subtle);">Not used</span>';
          if (pinSet === null) return '<span style="color:var(--text-subtle);">-</span>';
          return pinSet.has(m.id)
            ? '<span class="badge badge-teal">PIN set</span>'
            : '<span class="badge" style="background:var(--color-warning-bg); color:var(--color-warning-text); border-color:var(--color-warning-border);">No PIN</span>';
        }
        case 'commission':
          return `${Number(m.commission_rate || 0)}%`;
        case 'status':
          return `<label class="switch" title="${m.is_active !== false ? 'Active' : 'Inactive'}">
                    <input type="checkbox" data-toggle="${m.id}" ${m.is_active !== false ? 'checked' : ''} ${isSelf || !canManage ? 'disabled' : ''} />
                    <span class="switch-slider"></span>
                  </label>`;
        default:
          return '';
      }
    };

    tableEl.innerHTML = `
      <table class="data-table">
        <thead><tr>${cols.map((c) => `<th>${c.label}</th>`).join('')}</tr></thead>
        <tbody>
          ${slice
            .map(
              (m) => `<tr class="${canManage ? 'row-clickable' : ''}" data-row="${m.id}">
                ${cols.map((c) => `<td>${cell(m, c.key)}</td>`).join('')}
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;

    footerEl.innerHTML = `
      <span>Per page
        <select id="emp-per-page">
          ${[10, 25, 50].map((n) => `<option value="${n}" ${n === perPage ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </span>
      <span>Page ${page} of ${pages}</span>
      <span>
        <button class="pager-btn" id="emp-prev" ${page <= 1 ? 'disabled' : ''} title="Previous page"><i data-lucide="chevron-left"></i></button>
        <button class="pager-btn" id="emp-next" ${page >= pages ? 'disabled' : ''} title="Next page"><i data-lucide="chevron-right"></i></button>
      </span>`;

    enhanceSelect(footerEl.querySelector('#emp-per-page'));
    footerEl.querySelector('#emp-per-page').onchange = (e) => { perPage = Number(e.target.value); page = 1; render(); };
    footerEl.querySelector('#emp-prev').onclick = () => { page -= 1; render(); };
    footerEl.querySelector('#emp-next').onclick = () => { page += 1; render(); };

    tableEl.querySelectorAll('[data-toggle]').forEach((cb) => {
      cb.onclick = (e) => e.stopPropagation();
      cb.onchange = () => toggleActive(cb.dataset.toggle, cb);
    });
    tableEl.querySelectorAll('label.switch').forEach((l) => { l.onclick = (e) => e.stopPropagation(); });

    if (canManage) {
      tableEl.querySelectorAll('tr[data-row]').forEach((tr) => {
        tr.onclick = () => { window.location.hash = `#employees?edit=${tr.dataset.row}`; };
      });
    }
    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  async function toggleActive(id, checkbox) {
    const next = checkbox.checked;
    const { data, error } = await supabase.functions.invoke('staff-admin', {
      body: { action: 'update', id, is_active: next },
    });
    if (error || data?.error) {
      checkbox.checked = !next;
      Toast.error(data?.error || error?.message || 'Could not change the status.');
      return;
    }
    const row = rows.find((r) => r.id === id);
    if (row) row.is_active = next;
    Toast.success(next ? 'Employee activated.' : 'Employee deactivated. They can no longer sign in.');
  }

  await load();
  return () => document.removeEventListener('click', closeMenu);
}

// ===========================================================================
// CREATE / EDIT
// ===========================================================================
async function mountForm(container, editId) {
  const isEdit = !!editId;
  setTitle(isEdit ? 'Edit employee' : 'Create employee');

  if (!hasRight('employees.manage')) {
    container.innerHTML = `
      <div class="form-card form-page"><h3>No access</h3>
        <p style="color:var(--text-muted); font-size:0.875rem;">Your role does not include the right to manage employees.</p></div>`;
    return;
  }

  container.innerHTML = loadingState(`Loading...`);

  const [rolesRes, shopsRes, memberRes, pinRes, esRes] = await Promise.all([
    loadRoles(),
    supabase.from('shops').select('id, name').order('name'),
    isEdit ? supabase.from('profiles').select('*').eq('id', editId).maybeSingle() : Promise.resolve(null),
    isEdit ? supabase.rpc('staff_pin_status') : Promise.resolve(null),
    isEdit ? supabase.from('employee_shops').select('shop_id').eq('user_id', editId) : Promise.resolve(null),
  ]);

  let { roles, legacy } = rolesRes;
  const shops = shopsRes.data || [];
  const member = memberRes?.data || null;

  if (isEdit && !member) {
    container.innerHTML = `
      <div class="form-card form-page"><h3>Employee not found</h3>
        <button class="btn btn-outline" onclick="window.location.hash='#employees'">Back to employees</button></div>`;
    return;
  }

  const isSelf = isEdit && member.id === globalState.user?.id;
  const hasPin = isEdit && pinRes && !pinRes.error ? new Set(pinRes.data || []).has(member.id) : null;
  const actorIsAdmin = isAdmin();
  const canCreateRole = hasRight('roles.manage') && !legacy;

  // Managers may only hand out cashier-level roles
  const getAssignable = () => {
    const list = actorIsAdmin ? roles.slice() : roles.filter((r) => r.base_role === 'cashier');
    const cur = isEdit ? roleForMember(member, roles) : null;
    if (cur && !list.find((r) => r.id === cur.id)) list.unshift(cur);
    return list;
  };
  const currentRole = isEdit ? roleForMember(member, roles) : null;
  // Only an administrator can change another person's sign-in email
  const canEditEmail = !isEdit || (actorIsAdmin && !isSelf);
  let origEmail = isEdit && !isPlaceholderEmail(member.email) ? String(member.email || '').toLowerCase() : '';

  // Where the employee works now
  const memberShopIds = isEdit
    ? [...new Set([...(esRes?.data || []).map((r) => r.shop_id), ...(member.shop_id ? [member.shop_id] : [])])]
    : [];
  const initialShops = isEdit
    ? { all: !!member.all_shops || (!member.shop_id && !memberShopIds.length), ids: memberShopIds }
    : { all: false, ids: globalState.activeShopId ? [globalState.activeShopId] : [] };

  const st = { roleId: currentRole?.id || '' };
  const roleById = (id) => roles.find((r) => r.id === id) || null;

  // creating: any manager can type a password; editing: only an administrator, for someone else (own password: profile page)
  const showPwField = !isEdit || (actorIsAdmin && !isSelf);

  // A manager adds people to his own shop only
  const shopsLocked = isSelf || !actorIsAdmin;

  container.innerHTML = `
    <form id="employee-form" class="form-page ef" novalidate>
      <div class="form-card">
        <h3>${isEdit ? 'Edit employee' : 'Create employee'}</h3>

        <div class="uf">
          <input type="text" id="emp-name" maxlength="120" value="${esc(member?.full_name || '')}" placeholder=" " autocomplete="off" />
          <label for="emp-name">Name <span class="req">*</span></label>
        </div>

        <div class="ef-row">
          <i data-lucide="users-round" class="ef-ico"></i>
          <div class="form-group ef-grow">
            <label class="ef-cap">User role <span class="req">*</span></label>
            <div class="select-search" id="role-picker">
              <button type="button" class="select-search-btn" id="role-btn" ${isSelf ? 'disabled' : ''}>
                <span class="label" id="role-label"></span>
                <i data-lucide="chevron-down"></i>
              </button>
              <div class="select-search-panel hidden" id="role-panel">
                <input type="text" class="select-search-input" id="role-search" placeholder="Search" autocomplete="off" />
                <div class="select-search-list" id="role-list"></div>
              </div>
            </div>
            ${isSelf ? '<p class="hint">You cannot change your own role.</p>' : ''}
          </div>
        </div>

        <div class="ef-row hidden" id="pin-block">
          <i data-lucide="lock" class="ef-ico"></i>
          <div class="form-group ef-grow">
            <label class="ef-cap">POS login PIN <span class="req">*</span></label>
            ${pinBoxesHtml('emp-pin')}
            <div class="mt-2">
              <button type="button" class="btn btn-outline btn-sm" id="btn-suggest-pin"><i data-lucide="wand-sparkles"></i> Suggest a PIN</button>
            </div>
            <p class="hint" id="pin-hint"></p>
          </div>
        </div>

        <div class="ef-row">
          <i data-lucide="mail" class="ef-ico"></i>
          <div class="ef-grow">
            <div class="uf">
              <input type="email" id="emp-email" value="${esc(isPlaceholderEmail(member?.email) ? '' : member?.email || '')}" placeholder=" " autocomplete="off" ${canEditEmail ? '' : 'readonly'} />
              <label for="emp-email">Email <span class="req hidden" id="email-req">*</span><span class="opt" id="email-opt"> (optional)</span></label>
            </div>
            <p class="hint ef-hint" id="email-hint">${isEdit ? (canEditEmail ? 'Changing this changes the email they sign in to the back office with. Tell them the new address.' : isSelf ? 'You cannot change your own sign-in email here.' : 'Only an administrator can change the sign-in email.') : ''}</p>
          </div>
        </div>

        <div class="ef-row">
          <i data-lucide="phone" class="ef-ico"></i>
          <div class="ef-grow">
            <div class="uf">
              <input type="tel" id="emp-phone" value="${esc(member?.phone || '')}" placeholder=" " autocomplete="off" />
              <label for="emp-phone">Phone <span class="req hidden" id="phone-req">*</span><span class="opt" id="phone-opt"> (optional)</span></label>
            </div>
          </div>
        </div>

        ${showPwField ? `
        <div class="ef-row hidden" id="pw-block">
          <i data-lucide="key-round" class="ef-ico"></i>
          <div class="ef-grow">
            <div class="uf">
              <input type="text" id="emp-password" minlength="8" maxlength="72" autocomplete="new-password" placeholder=" " spellcheck="false" autocapitalize="off" />
              <label for="emp-password">Back office password${isEdit ? '' : ' (optional)'}</label>
              <button type="button" class="uf-eye" id="btn-pw-eye" aria-label="Hide password"><i data-lucide="eye"></i></button>
            </div>
            <p class="hint ef-hint" id="pw-hint">${isEdit ? 'Shows the password an administrator last set. Type a new one (at least 8 characters) and save to change it.' : 'Leave empty to generate a temporary password. At least 8 characters.'}</p>
            ${isEdit ? '<div class="mt-2"><button type="button" class="btn btn-outline btn-sm" id="btn-reset-pw"><i data-lucide="refresh-cw"></i> Generate a new password</button></div>' : ''}
          </div>
        </div>` : ''}
      </div>

      <div class="form-card">
        <h3>Shop information</h3>
        <div class="form-group">
          <label>Shops <span class="req">*</span></label>
          ${shopSelectHtml('emp-shops')}
          <p class="hint">${actorIsAdmin ? 'Choose one shop, several shops, or all shops. The employee can sign in to the POS of each of them.' : 'You can add employees to your own shop.'}</p>
        </div>
        <div class="form-group">
          <label>Sales commission (%)</label>
          <input type="number" id="emp-commission" step="0.1" min="0" max="100" value="${Number(member?.commission_rate ?? 0)}" ${isSelf ? 'disabled' : ''} />
        </div>
        ${isEdit ? `
        <div class="access-toggle-row" style="padding-bottom:0;">
          <div><strong style="font-size:0.9375rem;">Account active</strong><span>Inactive employees cannot sign in to the POS or the back office.</span></div>
          <label class="switch"><input type="checkbox" id="emp-active" ${member.is_active !== false ? 'checked' : ''} ${isSelf ? 'disabled' : ''} /><span class="switch-slider"></span></label>
        </div>` : ''}
      </div>

      <div class="form-card">
        <div class="form-footer">
          ${isEdit && !isSelf ? `
          <div class="footer-left">
            <button type="button" class="btn btn-outline text-danger btn-icon-only" id="btn-delete" title="Delete employee" aria-label="Delete employee"><i data-lucide="trash-2"></i></button>
          </div>` : ''}
          <button type="button" class="btn btn-outline" id="btn-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="btn-save">${isEdit ? 'Save' : 'Create'}</button>
        </div>
      </div>
    </form>
  `;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const $ = (sel) => container.querySelector(sel);
  const pin = bindPinBoxes(container, 'emp-pin');
  let pinTouched = false;
  pin.onUserInput(() => { pinTouched = true; });

  const shopPicker = bindShopSelect(container, 'emp-shops', {
    shops,
    value: initialShops,
    allowAll: actorIsAdmin,
    locked: shopsLocked,
    onChange: () => { if (!isEdit && !pinTouched) suggestPin(); },
  });

  // ---- PIN suggestion: a free PIN for the chosen shops; the person can type another one ----
  let suggesting = false;
  async function suggestPin() {
    if (suggesting) return;
    suggesting = true;
    const sel = shopPicker.getValue();
    const { data, error } = await supabase.rpc('suggest_staff_pin', { p_shop_ids: sel.ids, p_all: sel.all || sel.ids.length === 0 });
    suggesting = false;
    if (error) {
      Toast.error(error.message || 'Could not suggest a PIN.');
      return;
    }
    pin.setValue(data);
    pinTouched = false;
    if (typeof refreshSave === 'function') refreshSave();
  }
  $('#btn-suggest-pin').onclick = () => suggestPin();

  // ---- role picker ---------------------------------------------------------
  const picker = $('#role-picker');
  const panel = $('#role-panel');
  const searchInput = $('#role-search');
  const listEl = $('#role-list');

  function updateRoleLabel() {
    const role = roleById(st.roleId);
    const label = $('#role-label');
    label.textContent = role ? role.name : 'Select user role';
    label.className = role ? 'label' : 'label placeholder';
  }

  function renderRoleList(filter = '') {
    const f = filter.trim().toLowerCase();
    const items = getAssignable().filter((r) => r.name.toLowerCase().includes(f));
    listEl.innerHTML =
      (canCreateRole
        ? '<button type="button" class="select-search-option create-link" data-create-role><span>Create user role</span><i data-lucide="plus"></i></button>'
        : '') +
      (items.length
        ? items
            .map((r) => `<button type="button" class="select-search-option ${r.id === st.roleId ? 'selected' : ''}" data-role-id="${r.id}"><span>${esc(r.name)}</span></button>`)
            .join('')
        : '<div class="select-search-empty">No roles found.</div>');
    if (window.lucide) window.lucide.createIcons({ root: listEl });

    listEl.querySelectorAll('[data-role-id]').forEach((b) => {
      b.onclick = () => {
        st.roleId = b.dataset.roleId;
        closePanel();
        updateRoleLabel();
        applyRole();
      };
    });
    const createLink = listEl.querySelector('[data-create-role]');
    if (createLink) {
      createLink.onclick = () => {
        window.location.hash = `#access-rights?new=1&back=${encodeURIComponent(isEdit ? `employees?edit=${editId}` : 'employees?new=1')}`;
      };
    }
  }

  async function openPanel() {
    panel.classList.remove('hidden');
    picker.classList.add('open');
    searchInput.value = '';
    renderRoleList();
    searchInput.focus();
    // pick up roles created a moment ago (in another tab, or just now)
    const fresh = await loadRoles();
    if (fresh.roles.length) {
      roles = fresh.roles;
      legacy = fresh.legacy;
      if (!panel.classList.contains('hidden')) renderRoleList(searchInput.value);
    }
  }
  function closePanel() {
    panel.classList.add('hidden');
    picker.classList.remove('open');
  }
  $('#role-btn').onclick = (e) => {
    e.stopPropagation();
    if (panel.classList.contains('hidden')) openPanel();
    else closePanel();
  };
  panel.onclick = (e) => e.stopPropagation();
  searchInput.oninput = () => renderRoleList(searchInput.value);
  const outsideClick = () => closePanel();
  document.addEventListener('click', outsideClick);

  // ---- what the chosen role shows ------------------------------------------
  function applyRole() {
    const role = roleById(st.roleId);
    const wantsPin = !!(role && role.pos_access);
    $('#pin-block').classList.toggle('hidden', !wantsPin);
    const pw = $('#pw-block');
    if (pw) pw.classList.toggle('hidden', !(role && role.backoffice_access));

    // Email and phone are a must only for administrators (email also for roles that use the back office)
    const emailRequired = !!role && (role.base_role === 'admin' || role.backoffice_access);
    const phoneRequired = !!role && role.base_role === 'admin';
    $('#email-req').classList.toggle('hidden', !emailRequired);
    $('#email-opt').classList.toggle('hidden', emailRequired);
    $('#phone-req').classList.toggle('hidden', !phoneRequired);
    $('#phone-opt').classList.toggle('hidden', phoneRequired);
    if (!isEdit) {
      $('#email-hint').textContent = emailRequired
        ? 'This role signs in to the back office with email and password.'
        : 'Not needed for POS-only employees: they sign in with their PIN.';
    }

    const hint = $('#pin-hint');
    if (isEdit) {
      hint.textContent =
        hasPin === false
          ? 'This employee has no PIN yet. Enter one (or suggest one) so they can sign in to the POS.'
          : hasPin === true
            ? 'The current PIN is shown. Change the digits to set a new one.'
            : 'Enter 4 new digits to change the PIN, or leave empty to keep it.';
    } else {
      hint.textContent = 'Suggested so that nobody on the same POS shares a PIN. You can type a different one.';
    }

    // administrators are company-wide by default
    if (!isEdit && role?.base_role === 'admin' && actorIsAdmin && shopPicker.getValue().ids.length === 0) {
      shopPicker.setValue({ all: true, ids: [] }, true);
    }
    if (!isEdit && wantsPin && !pinTouched && pin.value === '') suggestPin();
    if (typeof refreshSave === 'function') refreshSave();
  }

  // Create stays greyed out until the required fields are filled in
  const saveBtnEl = $('#btn-save');
  function refreshSave() {
    if (isEdit) return;
    const role = roleById(st.roleId);
    const email = $('#emp-email').value.trim();
    const ok = !!$('#emp-name').value.trim() && !!role
      && (!role.pos_access || pin.value.length === 4)
      && (!(role.base_role === 'admin' || role.backoffice_access) || EMAIL_RE.test(email))
      && (role.base_role !== 'admin' || !!$('#emp-phone').value.trim());
    saveBtnEl.disabled = !ok;
  }
  $('#employee-form').addEventListener('input', refreshSave);

  updateRoleLabel();
  applyRole();
  refreshSave();

  // ---- cancel / delete / reset --------------------------------------------
  $('#btn-cancel').onclick = () => { window.location.hash = '#employees'; };
  const delBtn = $('#btn-delete');
  if (delBtn) delBtn.onclick = () => confirmDeleteEmployee(member, () => { window.location.hash = '#employees'; });

  // ---- admin: the saved PIN and password appear in their fields ------------------------------
  // (each view is recorded in the access log by the staff-vault function)
  const pwInput = $('#emp-password');
  const orig = { pin: '', password: '' };
  const canReveal = isEdit && !isSelf && actorIsAdmin;
  const eye = $('#btn-pw-eye');
  if (eye) {
    eye.onclick = () => {
      const hide = pwInput.type === 'text';
      pwInput.type = hide ? 'password' : 'text';
      eye.setAttribute('aria-label', hide ? 'Show password' : 'Hide password');
      eye.innerHTML = `<i data-lucide="${hide ? 'eye-off' : 'eye'}"></i>`;
      if (window.lucide) window.lucide.createIcons({ root: eye });
    };
  }
  if (canReveal) {
    callVault({ action: 'reveal', id: member.id }).then((res) => {
      if (res.error) { Toast.info(res.error); return; }
      const d = res.data || {};
      if (d.pin && /^\d{4}$/.test(d.pin)) { orig.pin = d.pin; pin.setValue(d.pin); }
      if (d.password) { orig.password = d.password; if (pwInput) pwInput.value = d.password; }
      else if (pwInput) $('#pw-hint').textContent = 'No viewable password is stored for this employee. Type a new one (at least 8 characters) and save, or generate one.';
      if (!d.pin && hasPin) $('#pin-hint').textContent = 'A PIN is set but no viewable copy is stored. Enter 4 new digits to change it.';
    });
  }

  const resetBtn = $('#btn-reset-pw');
  if (resetBtn) {
    resetBtn.onclick = () => resetEmployeePassword(member, (pw) => {
      orig.password = pw;
      if (pwInput) pwInput.value = pw;
    });
  }

  // ---- save ----------------------------------------------------------------
  const form = $('#employee-form');
  form.onsubmit = async (e) => {
    e.preventDefault();

    const role = roleById(st.roleId);
    const fullName = $('#emp-name').value.trim();
    const email = $('#emp-email').value.trim().toLowerCase();
    const phone = $('#emp-phone').value.trim();
    const commission = parseFloat($('#emp-commission').value) || 0;
    const pinValue = pin ? pin.value : '';
    const password = $('#emp-password')?.value || '';
    const sel = shopPicker.getValue();

    const problem = (msg, field) => {
      Toast.error(msg);
      if (field) field.focus();
      return false;
    };

    if (!fullName) return problem('Enter the employee name.', $('#emp-name'));
    if (!role) return problem('Choose a user role.');

    const isAdminRole = role.base_role === 'admin';
    if (!isEdit) {
      if ((isAdminRole || role.backoffice_access) && !EMAIL_RE.test(email)) return problem('Enter a valid email address for this role.', $('#emp-email'));
      if (email && !EMAIL_RE.test(email)) return problem('Enter a valid email address.', $('#emp-email'));
    }
    if (isAdminRole && !phone) return problem('Phone number is required for administrators.', $('#emp-phone'));

    if (role.pos_access) {
      if (!isEdit && pinValue.length !== 4) {
        pin?.setInvalid(true);
        return problem('Enter a 4-digit POS PIN, or press "Suggest a PIN".');
      }
      if (pinValue && pinValue.length !== 4) {
        pin?.setInvalid(true);
        return problem('The PIN must be exactly 4 digits.');
      }
      if (pinValue && pinValue !== orig.pin && isWeakPin(pinValue)) {
        pin?.setInvalid(true);
        return problem(PIN_HELP);
      }
    }
    pin?.setInvalid(false);

    if (!isAdminRole && !sel.all && sel.ids.length === 0) return problem('Choose at least one shop for this employee.');
    const pwChanged = isEdit && showPwField && !!password && password !== orig.password;
    if ((isEdit ? pwChanged : !!password) && (password.length < 8 || password.length > 72)) return problem('The password must be at least 8 characters (72 at most).', $('#emp-password'));

    let emailChanged = false;
    if (isEdit && canEditEmail && email !== origEmail) {
      if (!email) return problem('The sign-in email cannot be removed. Enter the new address instead.', $('#emp-email'));
      if (!EMAIL_RE.test(email)) return problem('Enter a valid email address.', $('#emp-email'));
      emailChanged = true;
    }

    const roleFields = role.legacy ? { role: role.base_role } : { role_id: role.id };
    const shopFields = { shop_ids: sel.ids, all_shops: sel.all };
    const saveBtn = $('#btn-save');
    saveBtn.disabled = true;

    try {
      if (isEdit) {
        if (emailChanged) {
          const res = await callVault({ action: 'update_email', id: member.id, email });
          if (res.error) {
            Toast.error(res.error);
            return;
          }
          member.email = email;
          origEmail = email;
        }
        const body = {
          action: 'update',
          id: member.id,
          full_name: fullName,
          phone: phone || null,
          pos_pin: role.pos_access && pinValue && pinValue !== orig.pin ? pinValue : null,
        };
        if (!isSelf) {
          Object.assign(body, roleFields, shopFields, {
            commission_rate: commission,
            is_active: $('#emp-active') ? $('#emp-active').checked : true,
          });
        }
        const { data, error } = await supabase.functions.invoke('staff-admin', { body });
        if (error || data?.error) {
          Toast.error(data?.error || error?.message || 'Could not save the employee.');
          return;
        }
        Toast.success(body.pos_pin ? 'Employee details and PIN updated.' : emailChanged ? 'Employee details and email updated.' : 'Employee details updated.');
        // keep an encrypted copy of the new PIN so an administrator can view it later
        if (body.pos_pin && !isSelf) {
          const kept = await callVault({ action: 'store_secret', id: member.id, kind: 'pin', value: body.pos_pin });
          if (kept.error) Toast.info('The PIN was saved, but a viewable copy could not be kept: ' + kept.error);
        }
        if (pwChanged) {
          const r = await callVault({ action: 'reset_password', id: member.id, password });
          if (r.error) {
            Toast.error('The employee was saved, but the password was not changed: ' + r.error);
            return;
          }
          const gen = r.data?.temp_password;
          if (gen && gen !== password) {
            // an older staff-vault function ignores the typed password and makes its own
            showCredentialsModal('New temporary password', fullName, member.email, gen);
            Toast.info('The sign-in service generated a password instead of using yours. Redeploy the updated staff-vault function.');
          } else {
            const kept = await callVault({ action: 'store_secret', id: member.id, kind: 'password', value: password });
            if (kept.error) Toast.info('The password was changed, but a viewable copy could not be kept: ' + kept.error);
            Toast.success('Password changed.');
            setTimeout(() => showCredentialsModal('Sign-in details updated', fullName, member.email, password, body.pos_pin || ''), 250);
          }
        }
        window.location.hash = '#employees';
      } else {
        const { data, error } = await supabase.functions.invoke('staff-admin', {
          body: {
            action: 'create',
            full_name: fullName,
            email: email || null,
            phone: phone || null,
            commission_rate: commission,
            is_active: true,
            pos_pin: role.pos_access ? pinValue : null,
            password: password || null,
            ...shopFields,
            ...roleFields,
          },
        });
        if (error || data?.error) {
          Toast.error(data?.error || error?.message || 'Could not create the employee.');
          return;
        }
        Toast.success(`Employee "${fullName}" added.`);
        // keep encrypted copies of the PIN / password so an administrator can view them later
        const newId = await findNewEmployeeId(data, email, fullName);
        if (newId) {
          const keep = [];
          if (role.pos_access && pinValue) keep.push(callVault({ action: 'store_secret', id: newId, kind: 'pin', value: pinValue }));
          const pw = password || data.temp_password;
          if (pw && (role.backoffice_access || isAdminRole)) keep.push(callVault({ action: 'store_secret', id: newId, kind: 'password', value: pw }));
          const results = await Promise.all(keep);
          if (results.some((r) => r.error)) Toast.info('The employee was added, but a viewable copy of the sign-in details could not be kept.');
        }
        window.location.hash = '#employees';
        // show what was set (the typed password, or the generated one)
        const shownPw = password || data.temp_password || '';
        const wantsModal = (shownPw && (role.backoffice_access || isAdminRole)) || (role.pos_access && pinValue);
        if (wantsModal) {
          setTimeout(() => showCredentialsModal('Employee created', fullName, email || 'No email (signs in with PIN)', role.backoffice_access || isAdminRole ? shownPw : '', role.pos_access ? pinValue : ''), 250);
        }
      }
    } finally {
      saveBtn.disabled = false;
      refreshSave();
    }
  };

  // First time: the person adding employees needs a PIN of their own. The form stays behind the dialog.
  if (!isEdit) {
    ensureOwnPin().then((ok) => {
      if (!ok) window.location.hash = '#employees';
    });
  }

  return () => {
    document.removeEventListener('click', outsideClick);
    clearTimeout(cred.timer);
    shopPicker.destroy();
  };
}
