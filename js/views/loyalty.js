// Loyalty: the programme list (#loyalty), Add / Edit programme (#loyalty?form=new | <id>),
// Add loyalty points (#loyalty?points=1) and the points activity log (#loyalty?view=log).
// A programme is one row of loyalty_rules: "bill value to earn one point" = spend_amount_per_point,
// "percentage from the bill value" = point_redemption_value / spend_amount_per_point x 100 (what one point is worth).
import { confirmDialog } from '../components/Confirm.js';
import { loadingState, errorState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';
import { esc } from '../components/format.js';
import { createPager } from '../components/Pager.js';
import { tipHtml, bindTips } from '../components/InfoTip.js';

const goto = (hash) => { window.location.hash = hash; };
const lc = (v) => String(v || '').trim().toLowerCase();
const setTitle = (text) => {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
  document.title = `${text} - QuickSell POS`;
};
const money = (v) => Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pctOf = (rule) => {
  const spend = Number(rule.spend_amount_per_point) || 0;
  return spend > 0 ? (Number(rule.point_redemption_value) || 0) / spend * 100 : 0;
};
const fmtPct = (n) => `${+Number(n).toFixed(4)}%`;
const mfield = (label, inner, extra = '') => `<div class="mf ${extra}">${inner}<label>${label}</label></div>`;

const loadRules = () => scoped(supabase.from('loyalty_rules').select('*')).order('created_at', { ascending: false });

// ====================================================================== router entry
export async function mount(container, _tab, queryParams = new URLSearchParams()) {
  const form = queryParams.get('form');
  if (form) return mountForm(container, form);
  if (queryParams.get('points')) return mountPoints(container);
  if (queryParams.get('view') === 'log') return mountLog(container);
  return mountList(container);
}

// ====================================================================== LIST
async function mountList(container) {
  let rules = [];
  let search = '';

  const COLUMNS = [
    { key: 'name', label: 'Program name', cell: (r) => esc(r.rule_name) },
    { key: 'bill', label: `Required bill value to earn one point`, cell: (r) => money(r.spend_amount_per_point) },
    { key: 'pct', label: 'Percentage from the bill value', cell: (r) => fmtPct(pctOf(r)) },
    { key: 'status', label: 'Status', cell: (r) => `<label class="qs-switch" title="${r.is_active === false ? 'Inactive' : 'Active'}"><input type="checkbox" data-status="${esc(r.id)}" ${r.is_active === false ? '' : 'checked'} aria-label="Active" /><span class="qs-slider"></span></label>` },
  ];
  const visible = new Set(COLUMNS.map((c) => c.key));

  container.innerHTML = `<div class="lp-page lp-page--wide"><div class="st-card">${loadingState('Loading loyalty…')}</div></div>`;
  const { data, error } = await loadRules();
  if (error) { container.innerHTML = `<div class="lp-page lp-page--wide"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
  rules = data || [];

  // ---- no programme yet: the welcome card
  if (!rules.length) {
    container.innerHTML = `
      <div class="lp-page lp-page--wide">
        <div class="st-card lp-empty">
          <span class="lp-empty-disc"><i data-lucide="hand-coins"></i></span>
          <h3>Loyalty</h3>
          <p>Reward your loyal customers to regularly visit your store. Increase the frequency of customer visits to your business by offering them the best service.</p>
          <div class="lp-empty-actions">
            <button type="button" class="btn btn-primary" id="ly-add-program">Add program</button>
            <button type="button" class="btn btn-primary" id="ly-add-points">Add points</button>
          </div>
        </div>
      </div>`;
    window.lucide?.createIcons({ root: container });
    container.querySelector('#ly-add-program').onclick = () => goto('#loyalty?form=new');
    container.querySelector('#ly-add-points').onclick = () => goto('#loyalty?points=1');
    return null;
  }

  container.innerHTML = `
    <div class="lp-page lp-page--wide">
      <div class="st-card">
        <div class="st-toolbar">
          <div class="lp-actions">
            <button type="button" class="btn btn-primary" id="ly-add-points">Add points</button>
            <button type="button" class="btn btn-outline" id="ly-add-program">Add program</button>
            <button type="button" class="st-link-btn ink" id="ly-log">Points activity</button>
          </div>
          <div class="st-tools">
            <input type="search" id="ly-search" class="hidden" placeholder="Search programs" aria-label="Search programs" />
            <button type="button" class="toolbar-icon-btn" id="ly-search-btn" aria-label="Search"><i data-lucide="search"></i></button>
            <button type="button" class="toolbar-icon-btn" id="ly-refresh" aria-label="Refresh"><i data-lucide="refresh-cw"></i></button>
            <div class="lp-cols-wrap">
              <button type="button" class="toolbar-icon-btn" id="ly-cols" aria-label="Choose columns" aria-haspopup="true" aria-expanded="false"><i data-lucide="columns-3"></i></button>
              <div class="lp-cols hidden" id="ly-cols-menu" role="group" aria-label="Columns">
                ${COLUMNS.map((c) => `<label class="lp-cols-row"><input type="checkbox" data-col="${c.key}" checked /><span>${esc(c.label)}</span></label>`).join('')}
              </div>
            </div>
          </div>
        </div>
        <div class="table-wrap" id="ly-table"></div>
        <div class="st-pager" id="ly-pager"></div>
      </div>
    </div>`;
  window.lucide?.createIcons({ root: container });

  const holder = container.querySelector('#ly-table');
  const searchEl = container.querySelector('#ly-search');
  const colsMenu = container.querySelector('#ly-cols-menu');
  const colsBtn = container.querySelector('#ly-cols');
  const pager = createPager(container.querySelector('#ly-pager'), { onChange: () => render() });

  function render() {
    const q = lc(search);
    const rows = rules.filter((r) => !q || lc(r.rule_name).includes(q));
    if (!rows.length) { holder.innerHTML = '<div class="st-empty">No programs found.</div>'; container.querySelector('#ly-pager').innerHTML = ''; return; }
    const cols = COLUMNS.filter((c) => visible.has(c.key));
    const page = pager.slice(rows);
    holder.innerHTML = `
      <table class="st-table lp-table lp-table--plain">
        <thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>
        <tbody>${page.map((r) => `<tr data-id="${esc(r.id)}" tabindex="0">${cols.map((c) => `<td>${c.cell(r)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>`;
  }
  render();

  const edit = (id) => goto(`#loyalty?form=${encodeURIComponent(id)}`);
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
    const r = rules.find((x) => x.id === box.dataset.status);
    if (!r) return;
    const want = box.checked;
    const { error: upErr } = await supabase.from('loyalty_rules').update({ is_active: want }).eq('id', r.id);
    if (upErr) { box.checked = !want; Toast.error(upErr.message); return; }
    r.is_active = want;
    Toast.success(want ? 'Program activated.' : 'Program set to inactive.');
  });

  container.querySelector('#ly-add-points').onclick = () => goto('#loyalty?points=1');
  container.querySelector('#ly-add-program').onclick = () => goto('#loyalty?form=new');
  container.querySelector('#ly-log').onclick = () => goto('#loyalty?view=log');
  container.querySelector('#ly-refresh').onclick = async () => {
    const res = await loadRules();
    if (res.error) { Toast.error(res.error.message); return; }
    rules = res.data || [];
    render();
  };
  container.querySelector('#ly-search-btn').onclick = () => {
    searchEl.classList.toggle('hidden');
    if (!searchEl.classList.contains('hidden')) searchEl.focus();
    else if (search) { search = ''; searchEl.value = ''; pager.reset(); render(); }
  };
  searchEl.oninput = () => { search = searchEl.value; pager.reset(); render(); };

  colsBtn.onclick = (e) => {
    e.stopPropagation();
    const open = colsMenu.classList.toggle('hidden') === false;
    colsBtn.setAttribute('aria-expanded', String(open));
  };
  colsMenu.onclick = (e) => e.stopPropagation();
  colsMenu.onchange = (e) => {
    const box = e.target.closest('[data-col]');
    if (!box) return;
    if (box.checked) visible.add(box.dataset.col);
    else if (visible.size > 1) visible.delete(box.dataset.col);
    else box.checked = true;
    render();
  };
  const closePop = () => { colsMenu.classList.add('hidden'); colsBtn.setAttribute('aria-expanded', 'false'); };
  const onKey = (e) => { if (e.key === 'Escape') closePop(); };
  document.addEventListener('click', closePop);
  document.addEventListener('keydown', onKey);
  return () => { document.removeEventListener('click', closePop); document.removeEventListener('keydown', onKey); };
}

// ====================================================================== ADD / EDIT PROGRAMME
async function mountForm(container, formId) {
  const currency = globalState.preferences?.currency || 'KES';
  const isEdit = formId !== 'new';
  container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${loadingState('Loading…')}</div></div>`;

  let rule = null;
  if (isEdit) {
    const { data, error } = await scoped(supabase.from('loyalty_rules').select('*')).eq('id', formId).maybeSingle();
    if (error) { container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
    rule = data;
    if (!rule) {
      container.innerHTML = '<div class="lp-page lp-page--narrow"><div class="st-card"><div class="st-empty">This program could not be found. It may have been deleted.</div></div></div>';
      return null;
    }
  }
  setTitle(isEdit ? 'Edit loyalty program' : 'Add loyalty program');

  container.innerHTML = `
    <form id="ly-form" class="lp-page lp-page--narrow" novalidate>
      <section class="pf-card">
        <h3 class="lp-h">Loyalty program details</h3>
        ${mfield('Program name', `<input type="text" name="rule_name" placeholder=" " maxlength="80" value="${esc(rule?.rule_name || '')}" required />`)}
        <div class="lp-mf-tip">
          ${mfield(`Required bill value to earn one point (${esc(currency)})`, `<input type="number" name="spend" min="0" step="0.01" placeholder=" " value="${rule ? esc(rule.spend_amount_per_point) : ''}" required />`)}
          ${tipHtml('The amount a customer has to spend in one bill to earn a single loyalty point.')}
        </div>
        ${mfield('Percentage from the bill value (%)', `<input type="number" name="pct" min="0" max="100" step="any" placeholder=" " value="${rule ? esc(+pctOf(rule).toFixed(4)) : ''}" required />`)}
        <p class="lp-note" id="ly-preview" aria-live="polite"></p>
      </section>
      <section class="pf-card pf-actions">
        ${isEdit ? '<button type="button" class="btn btn-outline lp-delete" id="ly-delete">Delete</button>' : ''}
        <button type="button" class="btn btn-outline" id="ly-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="ly-save">Save</button>
      </section>
    </form>`;
  window.lucide?.createIcons({ root: container });
  const unbindTips = bindTips(container);

  const formEl = container.querySelector('#ly-form');
  const preview = container.querySelector('#ly-preview');
  const showPreview = () => {
    const spend = parseFloat(formEl.elements.spend.value);
    const pct = parseFloat(formEl.elements.pct.value);
    preview.textContent = spend > 0 && pct > 0
      ? `Customers earn 1 point for every ${currency} ${money(spend)} spent, and each point is worth ${currency} ${money(spend * pct / 100)}.`
      : '';
  };
  formEl.elements.spend.oninput = showPreview;
  formEl.elements.pct.oninput = showPreview;
  showPreview();
  container.querySelector('#ly-cancel').onclick = () => goto('#loyalty');

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    const f = formEl.elements;
    const name = f.rule_name.value.trim();
    const spend = parseFloat(f.spend.value);
    const pct = parseFloat(f.pct.value);
    if (!name) { Toast.error('Enter the program name.'); f.rule_name.focus(); return; }
    if (!(spend > 0)) { Toast.error('Enter the bill value needed to earn one point.'); f.spend.focus(); return; }
    if (!(pct > 0 && pct <= 100)) { Toast.error('The percentage must be above 0 and at most 100.'); f.pct.focus(); return; }
    const saveBtn = container.querySelector('#ly-save');
    saveBtn.disabled = true;

    const payload = {
      rule_name: name,
      spend_amount_per_point: spend,
      point_redemption_value: Math.round(spend * pct / 100 * 1e6) / 1e6,
    };
    if (!isEdit) { payload.shop_id = globalState.activeShopId; payload.is_active = true; }
    const { error } = isEdit
      ? await supabase.from('loyalty_rules').update(payload).eq('id', rule.id)
      : await supabase.from('loyalty_rules').insert([payload]);
    if (error) { Toast.error(error.message); saveBtn.disabled = false; return; }
    Toast.success('Loyalty program saved.');
    goto('#loyalty');
  };

  const del = container.querySelector('#ly-delete');
  if (del) {
    del.onclick = async () => {
      if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete the program "${rule.rule_name}"?`, confirmLabel: 'Delete', danger: true }))) return;
      const { error } = await supabase.from('loyalty_rules').delete().eq('id', rule.id);
      if (error) { Toast.error(error.message); return; }
      Toast.success('Program removed.');
      goto('#loyalty');
    };
  }
  return unbindTips;
}

// ====================================================================== ADD LOYALTY POINTS
async function mountPoints(container) {
  setTitle('Add loyalty points');
  container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${loadingState('Loading…')}</div></div>`;

  const { data: customers, error } = await scoped(supabase.from('customers').select('id, name, phone, loyalty_points')).is('deleted_at', null).order('name');
  if (error) { container.innerHTML = `<div class="lp-page lp-page--narrow"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
  const list = customers || [];

  container.innerHTML = `
    <form id="pt-form" class="lp-page lp-page--narrow" novalidate>
      <section class="pf-card">
        <h3 class="lp-h">Add loyalty points</h3>
        ${mfield('Action', `<select name="transaction_type">
            <option value="earned">Add points</option>
            <option value="redeemed">Redeem points</option>
          </select>`, 'mf-select')}
        <div class="lp-mf-tip">
          ${mfield('Amount of points', '<input type="number" name="points" min="1" step="1" placeholder=" " required />')}
          ${tipHtml('The number of points to add to, or take off, the selected customer\'s balance.')}
        </div>
        ${mfield('Customers', `<select name="customer_id">
            <option value="">Select customer</option>
            ${list.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.phone ? ` · ${esc(c.phone)}` : ''} (${Number(c.loyalty_points || 0).toLocaleString()} pts)</option>`).join('')}
          </select>`, 'mf-select')}
        ${mfield('Reason (optional)', '<input type="text" name="description" placeholder=" " maxlength="140" />')}
      </section>
      <section class="pf-card pf-actions">
        <button type="button" class="btn btn-outline" id="pt-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="pt-save">Add points</button>
      </section>
    </form>`;
  window.lucide?.createIcons({ root: container });
  const unbindTips = bindTips(container);

  const formEl = container.querySelector('#pt-form');
  const saveBtn = container.querySelector('#pt-save');
  formEl.elements.transaction_type.onchange = () => {
    saveBtn.textContent = formEl.elements.transaction_type.value === 'earned' ? 'Add points' : 'Redeem points';
  };
  container.querySelector('#pt-cancel').onclick = () => goto('#loyalty');

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    const f = formEl.elements;
    const pts = parseInt(f.points.value, 10);
    const isEarn = f.transaction_type.value === 'earned';
    if (!(pts >= 1)) { Toast.error('Enter the amount of points.'); f.points.focus(); return; }
    if (!f.customer_id.value) { Toast.error('Select a customer.'); return; }
    saveBtn.disabled = true;

    const { data: cust, error: custErr } = await supabase.from('customers').select('loyalty_points').eq('id', f.customer_id.value).single();
    if (custErr || !cust) { Toast.error(custErr?.message || 'Customer not found.'); saveBtn.disabled = false; return; }
    const current = parseInt(cust.loyalty_points || 0, 10);
    if (!isEarn && pts > current) { Toast.error(`This customer only has ${current.toLocaleString()} points.`); saveBtn.disabled = false; return; }

    const { error: logErr } = await supabase.from('loyalty_point_logs').insert([{
      shop_id: globalState.activeShopId,
      customer_id: f.customer_id.value,
      transaction_type: f.transaction_type.value,
      points: pts,
      description: f.description.value.trim() || (isEarn ? 'Points added manually' : 'Points redeemed manually'),
      created_by: globalState.user?.id,
      created_at: new Date().toISOString(),
    }]);
    if (logErr) { Toast.error(logErr.message); saveBtn.disabled = false; return; }

    const { error: upErr } = await supabase.from('customers').update({ loyalty_points: isEarn ? current + pts : current - pts }).eq('id', f.customer_id.value);
    if (upErr) { Toast.error(upErr.message); saveBtn.disabled = false; return; }

    Toast.success(isEarn ? 'Loyalty points added.' : 'Loyalty points redeemed.');
    goto('#loyalty');
  };
  return unbindTips;
}

// ====================================================================== POINTS ACTIVITY
async function mountLog(container) {
  setTitle('Points activity');
  container.innerHTML = `<div class="lp-page lp-page--wide"><div class="st-card">${loadingState('Loading points activity…')}</div></div>`;

  const { data, error } = await scoped(supabase.from('loyalty_point_logs').select('*, customers(name), profiles(full_name)')).order('created_at', { ascending: false });
  if (error) { container.innerHTML = `<div class="lp-page lp-page--wide"><div class="st-card">${errorState(error.message)}</div></div>`; return null; }
  const logs = data || [];

  container.innerHTML = `
    <div class="lp-page lp-page--wide">
      <div class="st-card">
        <div class="st-toolbar">
          <div class="lp-actions"><button type="button" class="btn btn-outline" id="lg-back">Back to loyalty</button></div>
        </div>
        <div class="table-wrap" id="lg-table"></div>
        <div class="st-pager" id="lg-pager"></div>
      </div>
    </div>`;
  container.querySelector('#lg-back').onclick = () => goto('#loyalty');
  const holder = container.querySelector('#lg-table');
  const pager = createPager(container.querySelector('#lg-pager'), { onChange: () => render() });

  function render() {
    if (!logs.length) { holder.innerHTML = '<div class="st-empty">No points have been added or redeemed yet.</div>'; container.querySelector('#lg-pager').innerHTML = ''; return; }
    const page = pager.slice(logs);
    holder.innerHTML = `
      <table class="st-table lp-table lp-table--plain">
        <thead><tr><th>Customer</th><th>Type</th><th>Points</th><th>Description</th><th>Processed by</th><th>Date</th></tr></thead>
        <tbody>${page.map((l) => {
          const earn = l.transaction_type === 'earned';
          return `<tr>
            <td>${esc(l.customers?.name || 'Customer')}</td>
            <td>${earn ? 'Added' : 'Redeemed'}</td>
            <td class="${earn ? '' : 'num-danger'}">${earn ? '+' : '-'}${Number(l.points || 0).toLocaleString()}</td>
            <td>${esc(l.description || '–')}</td>
            <td>${esc(l.profiles?.full_name || 'System')}</td>
            <td>${esc(new Date(l.created_at).toLocaleString())}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>`;
  }
  render();
  return null;
}
