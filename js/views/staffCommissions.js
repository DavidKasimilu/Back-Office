import { loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { hasRight, isAdmin } from '../components/permissions.js';
import { shopSelectHtml, bindShopSelect } from '../components/ShopSelect.js';
import { scoped } from '../tenant.js';

// ---------------------------------------------------------------------------
// Service staff commissions
//   #staff-commissions              saved calculations (or the empty-state card)
//   #staff-commissions?new=1        calculate sales commission
//   #staff-commissions?view=<id>    a saved calculation
// Receipt(s) total = what the service staff sold in the period (staff_commission_logs).
// ---------------------------------------------------------------------------

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
const today = () => new Date().toISOString().split('T')[0];

function setTitle(text) {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
}

export async function mount(container, _tab, query) {
  if (query?.get('new') === '1') return mountForm(container);
  if (query?.get('view')) return mountView(container, query.get('view'));
  return mountList(container);
}

// ===========================================================================
async function mountList(container) {
  setTitle('Service staff commissions');
  const canManage = hasRight('employees.manage');
  const currency = globalState.preferences?.currency || 'KES';
  container.innerHTML = loadingState(`Loading...`);

  const { data, error } = await scoped(supabase.from('sales_commission_runs').select('*').order('created_at', { ascending: false }));
  if (error) {
    container.innerHTML = `<div class="form-card"><p class="text-danger">${esc(error.message)}</p><p style="color:var(--text-muted); font-size:0.85rem;">Run the 20261129 migration in Supabase first.</p></div>`;
    return;
  }
  const runs = data || [];

  if (!runs.length) {
    container.innerHTML = `
      <div class="chart-box flush">
        <div class="empty-state">
          <div class="empty-icon"><i data-lucide="list"></i></div>
          <h4>Sales commission</h4>
          <p>Calculate sales commission for the sales done by service staff.</p>
          ${canManage ? '<button class="btn btn-primary" id="btn-calc">Calculate sales commission</button>' : ''}
        </div>
      </div>`;
  } else {
    container.innerHTML = `
      <div class="chart-box flush">
        <div class="page-toolbar">
          <div>${canManage ? '<button class="btn btn-primary" id="btn-calc">Calculate sales commission</button>' : ''}</div>
          <div class="toolbar-icons"><button type="button" class="toolbar-icon-btn" id="btn-refresh" title="Refresh"><i data-lucide="refresh-cw"></i></button></div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Name</th><th>Period</th><th>Shops</th><th>Commission total</th></tr></thead>
            <tbody>
              ${runs.map((r) => `
                <tr class="row-clickable" data-id="${r.id}">
                  <td><strong>${esc(r.name)}</strong></td>
                  <td>${esc(r.start_date)} to ${esc(r.end_date)}</td>
                  <td>${r.all_shops ? 'All shops' : `${(r.shop_ids || []).length || 1} shop(s)`}</td>
                  <td><strong style="color:var(--teal-600);">${money(r.total_value)} ${esc(currency)}</strong></td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
    container.querySelectorAll('tr[data-id]').forEach((tr) => {
      tr.onclick = () => { window.location.hash = `#staff-commissions?view=${tr.dataset.id}`; };
    });
    container.querySelector('#btn-refresh').onclick = () => mountList(container);
  }
  if (window.lucide) window.lucide.createIcons({ root: container });
  const calc = container.querySelector('#btn-calc');
  if (calc) calc.onclick = () => { window.location.hash = '#staff-commissions?new=1'; };
}

// ===========================================================================
async function mountView(container, id) {
  setTitle('Service staff commissions');
  const currency = globalState.preferences?.currency || 'KES';
  const [runRes, linesRes] = await Promise.all([
    supabase.from('sales_commission_runs').select('*').eq('id', id).maybeSingle(),
    supabase.from('sales_commission_lines').select('*, store_staff(full_name)').eq('run_id', id),
  ]);
  const run = runRes.data;
  if (!run) {
    container.innerHTML = '<div class="form-card form-page"><h3>Not found</h3><button class="btn btn-outline" onclick="window.location.hash=\'#staff-commissions\'">Back</button></div>';
    return;
  }
  const lines = linesRes.data || [];
  container.innerHTML = `
    <div class="form-card" style="max-width:900px;">
      <h3>${esc(run.name)}</h3>
      <p class="hint" style="margin-top:-8px; margin-bottom:14px;">${esc(run.start_date)} to ${esc(run.end_date)} &middot; Receipt(s) total &middot; Percentage</p>
      <table class="line-table">
        <thead><tr><th>Employee</th><th>Receipt(s) total</th><th>Commission rate</th><th>Commission value</th></tr></thead>
        <tbody>
          ${lines.map((l) => `<tr><td>${esc(l.store_staff?.full_name || '-')}</td><td>${money(l.receipts_total)} ${esc(currency)}</td><td>${Number(l.rate)}%</td><td><strong>${money(l.commission_value)} ${esc(currency)}</strong></td></tr>`).join('')}
          <tr><td class="text-right" colspan="3"><strong>Total</strong></td><td><strong>${money(run.total_value)} ${esc(currency)}</strong></td></tr>
        </tbody>
      </table>
      <div class="form-footer" style="margin-top:18px;"><button class="btn btn-outline" id="btn-back">Back</button></div>
    </div>`;
  container.querySelector('#btn-back').onclick = () => { window.location.hash = '#staff-commissions'; };
}

// ===========================================================================
async function mountForm(container) {
  setTitle('Service staff commissions');
  if (!hasRight('employees.manage')) {
    container.innerHTML = '<div class="form-card form-page"><h3>No access</h3></div>';
    return;
  }
  const currency = globalState.preferences?.currency || 'KES';
  container.innerHTML = loadingState(`Loading...`);

  const [shopsRes, staffRes, typesRes] = await Promise.all([
    supabase.from('shops').select('id, name').order('name'),
    supabase.from('store_staff').select('id, full_name, shop_id, staff_type').is('deleted_at', null).eq('is_active', true).order('full_name'),
    supabase.from('service_staff_types').select('name').order('name'),
  ]);
  const shops = shopsRes.data || [];
  const allStaff = staffRes.data || [];
  const typeNames = [...new Set((typesRes.data || []).map((t) => t.name))];
  const lines = []; // { staff, receipts, rate }

  container.innerHTML = `
    <form id="comm-form" style="max-width:900px;" novalidate>
      <div class="form-card">
        <div class="form-grid-2">
          <div class="form-group"><label>Sales commission name <span class="req">*</span></label><input type="text" id="sc-name" maxlength="80" autocomplete="off" /></div>
          <div class="form-group"><label>Shops</label>${shopSelectHtml('sc-shops')}</div>
          <div class="form-group"><label>Start date</label><input type="date" id="sc-start" value="${today()}" /></div>
          <div class="form-group"><label>End date</label><input type="date" id="sc-end" value="${today()}" /></div>
          <div class="form-group"><label>Commission method</label>
            <select id="sc-method"><option value="receipts_total">Receipt(s) total</option></select></div>
          <div class="form-group"><label>Sales commission type</label>
            <input type="text" value="Percentage" disabled /></div>
        </div>
      </div>

      <div class="form-card">
        <div class="form-group" style="max-width:260px;">
          <label>Employee type</label>
          <select id="sc-type"><option value="">All employee types</option>${typeNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select>
        </div>
        <table class="line-table">
          <thead><tr><th style="width:34%;">Employee list</th><th>Receipt(s) total</th><th style="width:20%;">Commission rate (%)</th><th>Commission value</th><th style="width:48px;"></th></tr></thead>
          <tbody id="sc-lines"></tbody>
        </table>
        <p class="hint" id="sc-empty" style="text-align:center; margin-top:16px;">No employees added. Select employees above and click Add.</p>
      </div>

      <div class="form-card">
        <div class="form-footer">
          <button type="button" class="btn btn-outline" id="btn-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary" id="btn-save">Save</button>
        </div>
      </div>
    </form>`;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const $ = (s) => container.querySelector(s);
  const picker = bindShopSelect(container, 'sc-shops', {
    shops,
    value: { all: isAdmin() || shops.length > 1, ids: shops.length === 1 ? [shops[0].id] : [] },
    allowAll: true,
    onChange: () => { lines.length = 0; renderLines(); },
  });

  const eligibleStaff = () => {
    const sel = picker.getValue();
    const type = $('#sc-type').value;
    return allStaff.filter((s) =>
      (sel.all || sel.ids.includes(s.shop_id)) &&
      (!type || s.staff_type === type) &&
      !lines.find((l) => l.staff.id === s.id));
  };

  function shopFilterIds() {
    const sel = picker.getValue();
    return sel.all ? shops.map((s) => s.id) : sel.ids;
  }

  async function receiptsFor(staffId) {
    const start = $('#sc-start').value;
    const end = $('#sc-end').value;
    if (!start || !end) return 0;
    const { data } = await supabase.from('staff_commission_logs')
      .select('sale_amount')
      .eq('staff_id', staffId)
      .in('shop_id', shopFilterIds())
      .gte('created_at', `${start}T00:00:00`)
      .lte('created_at', `${end}T23:59:59.999`);
    return (data || []).reduce((sum, r) => sum + Number(r.sale_amount || 0), 0);
  }

  function renderLines() {
    const rows = lines.map((l, i) => `
      <tr>
        <td>${esc(l.staff.full_name)}</td>
        <td>${money(l.receipts)} ${esc(currency)}</td>
        <td><input type="number" min="0" max="100" step="0.1" value="${l.rate}" data-rate="${i}" /></td>
        <td><strong>${money(l.receipts * l.rate / 100)} ${esc(currency)}</strong></td>
        <td><button type="button" class="toolbar-icon-btn" data-remove="${i}" title="Remove"><i data-lucide="x"></i></button></td>
      </tr>`).join('');
    const options = eligibleStaff();
    const addRow = `
      <tr>
        <td><select id="sc-pick"><option value="">Select employees</option>${options.map((s) => `<option value="${s.id}">${esc(s.full_name)}</option>`).join('')}</select></td>
        <td>-</td>
        <td><input type="number" min="0" max="100" step="0.1" id="sc-new-rate" placeholder="0" /></td>
        <td>-</td>
        <td><button type="button" class="icon-add-btn" id="sc-add" title="Add"><i data-lucide="plus"></i></button></td>
      </tr>`;
    $('#sc-lines').innerHTML = addRow + rows;
    $('#sc-empty').classList.toggle('hidden', lines.length > 0);
    if (window.lucide) window.lucide.createIcons({ root: container });

    $('#sc-add').onclick = async () => {
      const id = $('#sc-pick').value;
      const rate = parseFloat($('#sc-new-rate').value);
      if (!id) return Toast.error('Select an employee first.');
      if (!(rate >= 0 && rate <= 100)) return Toast.error('Enter a commission rate between 0 and 100.');
      const staff = allStaff.find((s) => s.id === id);
      lines.push({ staff, receipts: await receiptsFor(id), rate });
      renderLines();
    };
    container.querySelectorAll('[data-rate]').forEach((inp) => {
      inp.onchange = () => { lines[inp.dataset.rate].rate = Math.min(100, Math.max(0, parseFloat(inp.value) || 0)); renderLines(); };
    });
    container.querySelectorAll('[data-remove]').forEach((b) => {
      b.onclick = () => { lines.splice(Number(b.dataset.remove), 1); renderLines(); };
    });
  }
  renderLines();

  $('#sc-type').onchange = () => renderLines();
  const recalc = async () => {
    for (const l of lines) l.receipts = await receiptsFor(l.staff.id);
    renderLines();
  };
  $('#sc-start').onchange = recalc;
  $('#sc-end').onchange = recalc;

  $('#btn-cancel').onclick = () => { window.location.hash = '#staff-commissions'; };

  $('#comm-form').onsubmit = async (e) => {
    e.preventDefault();
    const name = $('#sc-name').value.trim();
    const start = $('#sc-start').value;
    const end = $('#sc-end').value;
    if (!name) return Toast.error('Enter a name for this commission.');
    if (!start || !end || end < start) return Toast.error('Check the start and end dates.');
    if (!lines.length) return Toast.error('Add at least one employee.');

    const sel = picker.getValue();
    const total = lines.reduce((sum, l) => sum + l.receipts * l.rate / 100, 0);
    const saveBtn = $('#btn-save');
    saveBtn.disabled = true;

    const { data: run, error } = await supabase.from('sales_commission_runs').insert([{
      shop_id: globalState.activeShopId, name, shop_ids: sel.ids, all_shops: sel.all,
      start_date: start, end_date: end, method: 'receipts_total', rate_type: 'percentage',
      total_value: Math.round(total * 100) / 100, created_by: globalState.user?.id,
    }]).select('id').single();
    if (error) { saveBtn.disabled = false; return Toast.error(error.message); }

    const { error: lineErr } = await supabase.from('sales_commission_lines').insert(lines.map((l) => ({
      run_id: run.id, shop_id: globalState.activeShopId, staff_id: l.staff.id,
      receipts_total: l.receipts, rate: l.rate, commission_value: Math.round(l.receipts * l.rate) / 100,
    })));
    saveBtn.disabled = false;
    if (lineErr) return Toast.error(lineErr.message);

    Toast.success('Sales commission saved.');
    window.location.hash = '#staff-commissions';
  };

  return () => picker.destroy();
}
