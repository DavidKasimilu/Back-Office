// Customers: the list (#customers), the Add / Edit page (#customers?form=new | <id>) and the Import page (#customers?import=1).
// The customer code and the Active / Inactive switch need supabase/migrations/20261217_customers_code_status.sql.
// Without it the list, add, edit and delete still work; the code is not saved and the status switch cannot be changed.
import { confirmDialog } from '../components/Confirm.js';
import { loadingState, errorState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';
import { esc } from '../components/format.js';
import { isEmailEnabled } from '../components/addons.js';
import { createPager } from '../components/Pager.js';
import { parseCsv, norm, downloadCsv } from '../components/csv.js';

const goto = (hash) => { window.location.hash = hash; };
const lc = (v) => String(v || '').trim().toLowerCase();
const isMissingColumn = (error) => error && (error.code === 'PGRST204' || error.code === '42703' || /column|schema cache/i.test(error.message || ''));
const setTitle = (text) => {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
  document.title = `${text} - QuickSell POS`;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'N/A';
  return `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, '0')},${d.getFullYear()}`;
};
const money = (v) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

const COLS_KEY = 'qs.customers.columns';
const readCols = (defaults) => {
  try {
    const saved = JSON.parse(localStorage.getItem(COLS_KEY) || 'null');
    if (Array.isArray(saved)) return new Set(saved);
  } catch { /* storage can be blocked */ }
  return new Set(defaults);
};
const saveCols = (set) => { try { localStorage.setItem(COLS_KEY, JSON.stringify([...set])); } catch { /* ignore */ } };

// ====================================================================== shared data helpers
const liveCustomers = () => scoped(supabase.from('customers').select('*')).is('deleted_at', null);

/** Latest completed sale per customer (the "Last visit date" column). Looks through the most recent 5,000 sales. */
async function loadLastVisits() {
  const visits = new Map();
  for (let page = 0; page < 5; page += 1) {
    const { data, error } = await scoped(supabase.from('orders').select('customer_id, created_at'))
      .not('customer_id', 'is', null).eq('is_deleted', false).eq('order_status', 'completed')
      .order('created_at', { ascending: false }).range(page * 1000, page * 1000 + 999);
    if (error || !data?.length) break;
    data.forEach((o) => { if (!visits.has(o.customer_id)) visits.set(o.customer_id, o.created_at); });
    if (data.length < 1000) break;
  }
  return visits;
}

async function loadShopNames() {
  const { data } = await supabase.from('shops').select('id, name');
  return new Map((data || []).map((s) => [s.id, s.name]));
}

// ====================================================================== router entry
export async function mount(container, _tab, queryParams = new URLSearchParams()) {
  const form = queryParams.get('form');
  if (form) return mountForm(container, form);
  if (queryParams.get('import')) return mountImport(container);
  return mountList(container);
}

// ====================================================================== LIST
async function mountList(container) {
  const currency = globalState.preferences?.currency || 'KES';
  let customers = [];
  let visits = new Map();
  let shops = new Map();
  let search = '';

  const COLUMNS = [
    { key: 'name', label: 'Customer name', def: true, cell: (c) => esc(c.name) },
    { key: 'code', label: 'Code', def: true, cell: (c) => esc(c.code || '–') },
    { key: 'shop', label: 'Registered shop', def: false, cell: (c) => esc(shops.get(c.shop_id) || '–') },
    { key: 'contacts', label: 'Contacts', def: true, cell: (c) => { const mail = isEmailEnabled() ? c.email : ''; return ((c.phone || mail) ? `${esc(c.phone || '')}${c.phone && mail ? '<br>' : ''}${esc(mail || '')}` : '–'); } },
    { key: 'address', label: 'Address', def: false, cell: (c) => esc(c.address || '–') },
    { key: 'outstanding', label: 'Outstanding', def: true, cell: (c) => (Number(c.credit_balance) > 0 ? `${esc(currency)} ${money(c.credit_balance)}` : 'N/A') },
    { key: 'program', label: 'Loyalty programme', def: true, cell: (c) => esc(cap(c.loyalty_tier) || 'N/A') },
    { key: 'points', label: 'Available points', def: true, cell: (c) => money(c.loyalty_points) },
    { key: 'visit', label: 'Last visit date', def: true, cell: (c) => (visits.get(c.id) ? fmtDate(visits.get(c.id)) : 'N/A') },
    { key: 'status', label: 'Status', def: true, cell: (c) => `<label class="qs-switch" title="${c.is_active === false ? 'Inactive' : 'Active'}"><input type="checkbox" data-status="${esc(c.id)}" ${c.is_active === false ? '' : 'checked'} aria-label="Active" /><span class="qs-slider"></span></label>` },
  ];
  const visible = readCols(COLUMNS.filter((c) => c.def).map((c) => c.key));

  container.innerHTML = `
    <div class="lp-page lp-page--wide">
      <div class="st-card">
        <div class="st-toolbar">
          <div class="lp-actions">
            <button type="button" class="btn btn-primary" id="cu-add">Add customer</button>
            <div class="st-kebab-wrap">
              <button type="button" class="st-link-btn ink" id="cu-export" aria-haspopup="menu" aria-expanded="false">Export <i data-lucide="chevron-down"></i></button>
              <div class="st-menu hidden" id="cu-export-menu" role="menu">
                <button type="button" data-export="csv"><i data-lucide="file-spreadsheet"></i>Download CSV</button>
              </div>
            </div>
            <button type="button" class="st-link-btn ink" id="cu-import">Import</button>
          </div>
          <div class="st-tools">
            <input type="search" id="cu-search" class="hidden" placeholder="Search customers" aria-label="Search customers" />
            <button type="button" class="toolbar-icon-btn" id="cu-search-btn" aria-label="Search"><i data-lucide="search"></i></button>
            <button type="button" class="toolbar-icon-btn" id="cu-refresh" aria-label="Refresh"><i data-lucide="refresh-cw"></i></button>
            <div class="lp-cols-wrap">
              <button type="button" class="toolbar-icon-btn" id="cu-cols" aria-label="Choose columns" aria-haspopup="true" aria-expanded="false"><i data-lucide="columns-3"></i></button>
              <div class="lp-cols hidden" id="cu-cols-menu" role="group" aria-label="Columns">
                ${COLUMNS.map((c) => `<label class="lp-cols-row"><input type="checkbox" data-col="${c.key}" ${visible.has(c.key) ? 'checked' : ''} /><span>${c.label}</span></label>`).join('')}
              </div>
            </div>
          </div>
        </div>
        <div class="table-wrap" id="cu-table">${loadingState('Loading customers…')}</div>
        <div class="st-pager" id="cu-pager"></div>
      </div>
    </div>`;
  window.lucide?.createIcons({ root: container });

  const holder = container.querySelector('#cu-table');
  const searchEl = container.querySelector('#cu-search');
  const exportMenu = container.querySelector('#cu-export-menu');
  const colsMenu = container.querySelector('#cu-cols-menu');
  const pager = createPager(container.querySelector('#cu-pager'), { onChange: () => render() });

  const matching = () => {
    const q = lc(search);
    if (!q) return customers;
    return customers.filter((c) => [c.name, c.code, c.phone, c.email].some((v) => lc(v).includes(q)));
  };

  async function load() {
    holder.innerHTML = loadingState('Loading customers…');
    const [{ data, error }, v, s] = await Promise.all([
      liveCustomers().order('name', { ascending: true }),
      loadLastVisits().catch(() => new Map()),
      loadShopNames().catch(() => new Map()),
    ]);
    if (error) { holder.innerHTML = errorState(error.message); return; }
    customers = data || [];
    visits = v; shops = s;
    pager.reset();
    render();
  }

  function render() {
    const rows = matching();
    if (!rows.length) {
      holder.innerHTML = `<div class="st-empty">${customers.length ? 'No customers found.' : 'No customers yet. Add your first customer.'}</div>`;
      container.querySelector('#cu-pager').innerHTML = '';
      return;
    }
    const cols = COLUMNS.filter((c) => visible.has(c.key));
    const page = pager.slice(rows);
    holder.innerHTML = `
      <table class="st-table lp-table lp-table--plain">
        <thead><tr>${cols.map((c) => `<th>${c.label}</th>`).join('')}</tr></thead>
        <tbody>
          ${page.map((c) => `<tr data-id="${esc(c.id)}" tabindex="0">${cols.map((col) => `<td class="cu-${col.key}">${col.cell(c)}</td>`).join('')}</tr>`).join('')}
        </tbody>
      </table>`;
  }

  // ---- events
  const edit = (id) => goto(`#customers?form=${encodeURIComponent(id)}`);
  holder.addEventListener('click', (e) => {
    if (e.target.closest('.qs-switch')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) edit(tr.dataset.id);
  });
  holder.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.closest('.qs-switch')) return;
    const tr = e.target.closest('tr[data-id]');
    if (tr) edit(tr.dataset.id);
  });
  holder.addEventListener('change', async (e) => {
    const box = e.target.closest('[data-status]');
    if (!box) return;
    const c = customers.find((x) => x.id === box.dataset.status);
    if (!c) return;
    const want = box.checked;
    const { error } = await supabase.from('customers').update({ is_active: want, updated_at: new Date().toISOString() }).eq('id', c.id);
    if (error) {
      box.checked = !want;
      Toast.error(isMissingColumn(error)
        ? 'Status needs the database update (supabase/migrations/20261217_customers_code_status.sql).'
        : error.message);
      return;
    }
    c.is_active = want;
    Toast.success(want ? 'Customer activated.' : 'Customer set to inactive.');
  });

  container.querySelector('#cu-add').onclick = () => goto('#customers?form=new');
  container.querySelector('#cu-import').onclick = () => goto('#customers?import=1');
  container.querySelector('#cu-refresh').onclick = load;
  container.querySelector('#cu-search-btn').onclick = () => {
    searchEl.classList.toggle('hidden');
    if (!searchEl.classList.contains('hidden')) searchEl.focus();
    else if (search) { search = ''; searchEl.value = ''; pager.reset(); render(); }
  };
  searchEl.oninput = () => { search = searchEl.value; pager.reset(); render(); };

  const exportBtn = container.querySelector('#cu-export');
  exportBtn.onclick = (e) => {
    e.stopPropagation();
    colsMenu.classList.add('hidden');
    const open = exportMenu.classList.toggle('hidden') === false;
    exportBtn.setAttribute('aria-expanded', String(open));
  };
  exportMenu.onclick = (e) => {
    if (!e.target.closest('[data-export]')) return;
    const rows = matching();
    if (!rows.length) { Toast.error('There are no customers to export.'); return; }
    downloadCsv('customers.csv', [
      ['Customer name', 'Code', 'Phone', ...(isEmailEnabled() ? ['Email'] : []), 'Address', 'Outstanding', 'Loyalty programme', 'Available points', 'Last visit date', 'Status'],
      ...rows.map((c) => [c.name, c.code || '', c.phone || '', ...(isEmailEnabled() ? [c.email || ''] : []), c.address || '', Number(c.credit_balance || 0), cap(c.loyalty_tier), Number(c.loyalty_points || 0),
        visits.get(c.id) ? fmtDate(visits.get(c.id)) : '', c.is_active === false ? 'Inactive' : 'Active']),
    ]);
    exportMenu.classList.add('hidden');
  };

  const colsBtn = container.querySelector('#cu-cols');
  colsBtn.onclick = (e) => {
    e.stopPropagation();
    exportMenu.classList.add('hidden');
    const open = colsMenu.classList.toggle('hidden') === false;
    colsBtn.setAttribute('aria-expanded', String(open));
  };
  colsMenu.onclick = (e) => e.stopPropagation();
  colsMenu.onchange = (e) => {
    const box = e.target.closest('[data-col]');
    if (!box) return;
    if (box.checked) visible.add(box.dataset.col);
    else if (visible.size > 1) visible.delete(box.dataset.col);
    else box.checked = true;                       // keep at least one column
    saveCols(visible);
    render();
  };

  const closePops = () => {
    exportMenu.classList.add('hidden'); colsMenu.classList.add('hidden');
    exportBtn.setAttribute('aria-expanded', 'false'); colsBtn.setAttribute('aria-expanded', 'false');
  };
  const onKey = (e) => { if (e.key === 'Escape') closePops(); };
  document.addEventListener('click', closePops);
  document.addEventListener('keydown', onKey);

  await load();
  return () => { document.removeEventListener('click', closePops); document.removeEventListener('keydown', onKey); };
}

// ====================================================================== ADD / EDIT
const mfield = (label, inner, extra = '') => `<div class="mf ${extra}">${inner}<label>${label}</label></div>`;

async function mountForm(container, formId) {
  const currency = globalState.preferences?.currency || 'KES';
  const isEdit = formId !== 'new';
  container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${loadingState('Loading…')}</div></div>`;

  let customer = null;
  if (isEdit) {
    const { data, error } = await liveCustomers().eq('id', formId).maybeSingle();
    if (error) { container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
    customer = data;
    if (!customer) {
      container.innerHTML = '<div class="lp-page lp-page--narrow"><div class="st-card"><div class="st-empty">This customer could not be found. It may have been deleted.</div></div></div>';
      return null;
    }
  }
  setTitle(isEdit ? 'Edit customer' : 'Add customer');

  // suggest the next free code (001, 002 ...) for a new customer
  let nextCode = '';
  if (!isEdit) {
    const { data } = await scoped(supabase.from('customers').select('code')).is('deleted_at', null);
    const top = (data || []).map((r) => parseInt(r.code, 10)).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
    nextCode = String(top + 1).padStart(3, '0');
  }

  container.innerHTML = `
    <form id="cu-form" class="lp-page lp-page--narrow" novalidate>
      <section class="pf-card">
        <h3 class="lp-h">Customer details</h3>
        ${mfield('Customer name', `<input type="text" name="name" placeholder=" " maxlength="120" value="${esc(customer?.name || '')}" required />`)}
        ${mfield('Code', `<input type="text" name="code" placeholder=" " maxlength="30" value="${esc(customer?.code ?? nextCode)}" />`)}
        ${mfield('Phone number', `<input type="tel" name="phone" placeholder=" " maxlength="40" value="${esc(customer?.phone || '')}" />`)}
        ${isEmailEnabled() ? mfield('Email address', `<input type="email" name="email" placeholder=" " maxlength="120" value="${esc(customer?.email || '')}" />`) : ''}
        ${mfield('Address', `<input type="text" name="address" placeholder=" " maxlength="200" value="${esc(customer?.address || '')}" />`)}
        ${mfield(`Credit limit (${esc(currency)})`, `<input type="number" name="credit_limit" step="0.01" min="0" placeholder=" " value="${esc(customer?.credit_limit ?? 0)}" />`)}
        ${mfield('Loyalty programme tier', `<select name="loyalty_tier">
            ${['bronze', 'silver', 'gold'].map((t) => `<option value="${t}" ${(customer?.loyalty_tier || 'bronze') === t ? 'selected' : ''}>${cap(t)}</option>`).join('')}
          </select>`, 'mf-select')}
      </section>
      <section class="pf-card pf-actions">
        ${isEdit ? '<button type="button" class="btn btn-outline lp-delete" id="cu-delete">Delete</button>' : ''}
        <button type="button" class="btn btn-outline" id="cu-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="cu-save">${isEdit ? 'Save' : 'Add'}</button>
      </section>
    </form>`;
  window.lucide?.createIcons({ root: container });

  const formEl = container.querySelector('#cu-form');
  container.querySelector('#cu-cancel').onclick = () => goto('#customers');

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    const f = formEl.elements;
    const name = f.name.value.trim();
    if (!name) { Toast.error('Enter the customer name.'); f.name.focus(); return; }
    const saveBtn = container.querySelector('#cu-save');
    saveBtn.disabled = true;

    const payload = {
      name,
      code: f.code.value.trim() || null,
      phone: f.phone.value.trim() || null,
      ...(f.email ? { email: f.email.value.trim() || null } : {}),   // no email field = the Email add-on is off: leave the saved address alone
      address: f.address.value.trim() || null,
      credit_limit: parseFloat(f.credit_limit.value) || 0,
      loyalty_tier: f.loyalty_tier.value || 'bronze',
      updated_at: new Date().toISOString(),
    };
    if (!isEdit) { payload.shop_id = globalState.activeShopId; payload.created_at = payload.updated_at; }

    const send = (row) => (isEdit
      ? supabase.from('customers').update(row).eq('id', customer.id)
      : supabase.from('customers').insert([row]));
    let { error } = await send(payload);
    let codeSkipped = false;
    if (isMissingColumn(error)) {                         // database not updated yet: save without the code
      const { code: _code, ...core } = payload;
      codeSkipped = true;
      ({ error } = await send(core));
    }
    if (error) { Toast.error(error.message); saveBtn.disabled = false; return; }

    Toast.success(isEdit ? 'Customer updated.' : 'Customer added.');
    if (codeSkipped && payload.code) Toast.info('The code was not saved: run supabase/migrations/20261217_customers_code_status.sql.');
    goto('#customers');
  };

  const del = container.querySelector('#cu-delete');
  if (del) {
    del.onclick = async () => {
      if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete customer "${customer.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
      const userId = globalState.user?.id || (await supabase.auth.getUser())?.data?.user?.id || null;
      const { error } = await supabase.from('customers').update({ deleted_at: new Date().toISOString(), deleted_by: userId }).eq('id', customer.id);
      if (error) { Toast.error(error.message); return; }
      Toast.success(`Customer "${customer.name}" removed.`);
      goto('#customers');
    };
  }
  return null;
}

// ====================================================================== IMPORT
const TEMPLATE = [
  ['Customer name', 'Code', 'Phone', 'Email', 'Address'],
  ['Jane Wanjiku', '001', '0712345678', 'jane@example.com', 'Nairobi'],
];
// the same template without the Email column, for a business that has the Email add-on off
const TEMPLATE_NO_EMAIL = TEMPLATE.map((r) => r.filter((_, i) => i !== 3));

async function mountImport(container) {
  setTitle('Import customers');
  let file = null;
  container.innerHTML = `
    <div class="lp-page">
      <section class="pf-card">
        <h3 class="lp-h">Import customers</h3>
        <p class="imp-line"><a href="#" class="imp-link" data-template>Download template file</a> <strong>with</strong> sample data</p>
        <p class="imp-line">If you are using another language, save your file as <a href="#" class="imp-link" data-template>CSV UTF-8 (Comma delimited) (.csv)</a> template.</p>
        <p class="text-note">Only "Customer name" is required. A customer whose phone number or name already exists is skipped. Delete the sample row before you upload.</p>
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
  container.querySelectorAll('[data-template]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); downloadCsv('customers-template.csv', isEmailEnabled() ? TEMPLATE : TEMPLATE_NO_EMAIL); }; });
  drop.onclick = () => input.click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  input.onchange = () => pick(input.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('is-over'); pick(e.dataTransfer.files[0]); };
  container.querySelector('#imp-cancel').onclick = () => goto('#customers');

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
        <section class="pf-card pf-actions"><button type="button" class="btn btn-primary" id="imp-done">Back to customers</button></section>
      </div>`;
    container.querySelector('#imp-done').onclick = () => goto('#customers');
  }
  return null;
}

async function runImport(file) {
  const rows = parseCsv(await file.text()).filter((r) => r.some((c) => String(c).trim()));
  if (rows.length < 2) throw new Error('The file has no customer rows.');
  const head = rows[0].map(norm);
  const col = (...names) => head.findIndex((h) => names.includes(h));
  const iName = col('customername', 'name', 'customer');
  if (iName < 0) throw new Error('The first row must have a "Customer name" column. Download the template to see the layout.');
  const iCode = col('code'); const iPhone = col('phone', 'phonenumber', 'contact'); const iEmail = col('email', 'emailaddress'); const iAddr = col('address');

  const { data: existing, error } = await liveCustomers();
  if (error) throw new Error(error.message);
  const names = new Set((existing || []).map((c) => lc(c.name)));
  const phones = new Set((existing || []).map((c) => String(c.phone || '').replace(/\s+/g, '')).filter(Boolean));

  const errors = []; const toAdd = []; let skipped = 0;
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const name = String(r[iName] || '').trim();
    if (!name) { errors.push(`Row ${line}: the customer name is empty.`); return; }
    const phone = iPhone >= 0 ? String(r[iPhone] || '').trim() : '';
    const phoneKey = phone.replace(/\s+/g, '');
    if (names.has(lc(name)) || (phoneKey && phones.has(phoneKey))) { skipped += 1; return; }
    names.add(lc(name)); if (phoneKey) phones.add(phoneKey);
    const now = new Date().toISOString();
    toAdd.push({
      shop_id: globalState.activeShopId, name,
      code: iCode >= 0 ? (String(r[iCode] || '').trim() || null) : null,
      phone: phone || null,
      email: isEmailEnabled() && iEmail >= 0 ? (String(r[iEmail] || '').trim() || null) : null,
      address: iAddr >= 0 ? (String(r[iAddr] || '').trim() || null) : null,
      created_at: now, updated_at: now,
    });
  });

  let created = 0;
  for (let i = 0; i < toAdd.length; i += 100) {
    let chunk = toAdd.slice(i, i + 100);
    let res = await supabase.from('customers').insert(chunk);
    if (isMissingColumn(res.error)) {                       // database not updated yet: import without the code
      chunk = chunk.map(({ code: _code, ...core }) => core);
      res = await supabase.from('customers').insert(chunk);
    }
    if (res.error) errors.push(`Rows ${i + 2}-${i + chunk.length + 1}: ${res.error.message}`);
    else created += chunk.length;
  }
  return { created, skipped, errors };
}
