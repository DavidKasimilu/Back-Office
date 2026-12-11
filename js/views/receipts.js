// Receipts list (Sales > Receipts). Opened through salesReports.js for the "receipts" tab.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped } from '../tenant.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { confirmDialog } from '../components/Confirm.js';
import { canPerformAction } from '../components/permissions.js';
import { openReceiptDetail } from '../components/ReceiptViewer.js';
import { mountDateRangeFilter, startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { createReportTable } from '../components/ReportTable.js';
import { loadTerminals, terminalName } from '../components/terminals.js';
import { esc, money, ymd, shortDate, clock, dateTime, fetchAll } from '../components/format.js';

const personName = (p) => p?.full_name || p?.email || 'Staff';

function paymentTypeOf(o) {
  const methods = [...new Set((o.payments || []).map((p) => p.payment_method).filter(Boolean))];
  if (!methods.length) return '-';
  if (methods.length > 1) return 'Split';
  return methods[0].charAt(0).toUpperCase() + methods[0].slice(1);
}

const COLUMNS = [
  { key: 'shop', label: 'Shop name', hidden: true, text: (o) => o.shop_name },
  { key: 'terminal', label: 'Terminal', hidden: true, text: (o) => o.terminal },
  { key: 'number', label: 'Receipt number', text: (o) => o.receipt_no },
  {
    key: 'date', label: 'Receipt date/time', text: (o) => dateTime(o.created_at),
    html: (o) => `${esc(shortDate(o.created_at))}<br>${esc(clock(o.created_at))}`,
  },
  { key: 'discount', label: 'Discounts', align: 'right', hidden: true, text: (o) => money(o.discount_amount) },
  { key: 'total', label: 'Grand total', align: 'right', text: (o) => money(o.total) },
  { key: 'payment', label: 'Payment type', align: 'center', text: paymentTypeOf },
  { key: 'customer', label: 'Customer', text: (o) => o.customers?.name || 'N/A' },
  { key: 'employee', label: 'Employee', text: (o) => personName(o.cashier) },
  { key: 'refund', label: 'Refund/CN', text: (o) => (o.order_status === 'refunded' ? 'Yes' : 'No') },
  { key: 'view', label: 'View', text: () => '', html: () => '<button type="button" class="rt-view" data-view>View</button>' },
];

export async function mountReceipts(container, queryParams = new URLSearchParams()) {
  const today = ymd(new Date());
  let from = today;
  let to = today;
  let customerId = 'ALL';
  let cashierId = 'ALL';
  let selectedIds = [];
  let selecting = false;
  let seq = 0;
  let alive = true;

  const [custRes, staffRes] = await Promise.all([
    scoped(supabase.from('customers').select('id, name').order('name')),
    scoped(supabase.from('profiles').select('id, full_name, email').order('full_name')),
  ]);
  const customers = custRes.data || [];
  const staff = new Map((staffRes.data || []).map((s) => [s.id, s.full_name || s.email]));

  container.innerHTML = `
    <div class="filter-bar rt-filters">
      <div class="filter-field"><div data-range></div></div>
      <div class="filter-field"><select data-customer aria-label="Customer">
        <option value="ALL">All customers</option>
        ${customers.map((c) => `<option value="${esc(c.id)}">${esc(c.name || 'Unnamed')}</option>`).join('')}
      </select></div>
      <div class="filter-field"><select data-cashier aria-label="Employee"></select></div>
    </div>
    <div data-list></div>`;

  const cashierSelect = container.querySelector('[data-cashier]');
  function fillStaff() {
    cashierSelect.innerHTML = '<option value="ALL">All employees</option>' +
      [...staff].map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`).join('');
    cashierSelect.value = cashierId;
  }
  fillStaff();

  const canDelete = canPerformAction('can_void_receipts');
  const actions = [];
  if (canDelete) {
    actions.push({ name: 'delete', icon: 'trash-2', title: 'Delete multiple receipts', onClick: onDelete });
    actions.push({ name: 'cancel', icon: 'x', title: 'Cancel selection', onClick: () => setSelecting(false) });
  }
  actions.push({ name: 'import', icon: 'upload', title: 'Import receipts', onClick: openImportModal });

  const listEl = container.querySelector('[data-list]');
  const table = createReportTable(listEl, {
    id: 'receipts', columns: COLUMNS, exportName: 'receipts', exportTitle: 'Receipts', actions,
    onRefresh: () => load(),
    onView: (id) => openReceiptDetail(id, { onChanged: () => load() }),
  });
  const cancelBtn = listEl.querySelector('[data-rt="cancel"]');
  cancelBtn?.classList.add('hidden');

  function setSelecting(on) {
    selecting = on;
    cancelBtn?.classList.toggle('hidden', !on);
    table.setSelecting(on, (ids) => { selectedIds = ids; });
  }

  async function onDelete() {
    if (!selecting) { setSelecting(true); return; }
    if (!selectedIds.length) { Toast.error('Tick the receipts to delete.'); return; }
    const ids = [...selectedIds];
    const ok = await confirmDialog({
      title: 'Delete selected receipts?',
      message: `${ids.length} receipt(s) will be marked as deleted. This cannot be undone from here.`,
      confirmLabel: 'Delete', danger: true,
    });
    if (!ok) return;
    const { error } = await supabase.from('orders').update({
      is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: globalState.user?.id,
    }).in('id', ids);
    if (error) { Toast.error(error.message); return; }
    Toast.success(`${ids.length} receipt(s) deleted.`);
    setSelecting(false);
    load();
  }

  async function load() {
    const mine = ++seq; // a slower, older request must never overwrite a newer filter choice
    table.setLoading('Loading receipts...');

    const { data: orders, error } = await fetchAll(() => {
      let query = scoped(supabase.from('orders')
        .select('*, customers(name, phone), shops(name), cashier:profiles!orders_cashier_id_fkey(full_name, email), payments(payment_method)')
        .eq('is_deleted', false))
        .gte('created_at', startOfDayISO(from))
        .lte('created_at', endOfDayISO(to))
        .order('created_at', { ascending: false })
        .order('id');
      if (customerId !== 'ALL') query = query.eq('customer_id', customerId);
      if (cashierId !== 'ALL') query = query.eq('cashier_id', cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { table.setError(error.message); return; }

    // terminal = the device of the shift the receipt was sold in
    const shiftIds = [...new Set(orders.map((o) => o.shift_id).filter(Boolean))];
    const devices = new Map();
    const terminals = await loadTerminals();
    for (let i = 0; i < shiftIds.length; i += 100) {
      const { data } = await supabase.from('shifts').select('*').in('id', shiftIds.slice(i, i + 100));
      (data || []).forEach((s) => devices.set(s.id, s.opened_device));
    }
    if (!alive || mine !== seq) return;

    orders.forEach((o) => {
      o.shop_name = o.shops?.name || '-';
      o.terminal = o.shift_id ? terminalName(terminals, devices.get(o.shift_id), o.shop_id) : '-';
      if (o.cashier_id && !staff.has(o.cashier_id)) staff.set(o.cashier_id, personName(o.cashier));
    });
    fillStaff();
    table.setRows(orders);
  }

  // CSV import for receipts recorded elsewhere (e.g. a till that was offline) - expects a header
  // row of: receipt_no,total,payment_method,customer_name,created_at
  function openImportModal() {
    Modal.open({
      title: 'Import receipts',
      content: `
        <div class="form-group">
          <label>CSV file</label>
          <input type="file" id="import-receipts-file" accept=".csv" />
          <span class="form-hint">Columns: receipt_no, total, payment_method, customer_name, created_at (YYYY-MM-DD HH:MM)</span>
        </div>
        <div class="form-actions">
          <button type="button" class="btn btn-primary" id="btn-run-import">Import</button>
        </div>`,
    });

    document.getElementById('btn-run-import').onclick = async () => {
      const file = document.getElementById('import-receipts-file').files?.[0];
      if (!file) { Toast.error('Choose a CSV file first.'); return; }

      const lines = (await file.text()).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) { Toast.error('The file has no data rows.'); return; }

      const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
      const rows = lines.slice(1).map((line) => {
        const cells = line.split(',').map((c) => c.trim());
        return Object.fromEntries(headers.map((h, i) => [h, cells[i]]));
      });
      const customerIdByName = Object.fromEntries(customers.map((c) => [c.name?.toLowerCase(), c.id]));

      const payload = rows.map((r) => ({
        receipt_no: r.receipt_no || `IMP-${Date.now()}-${Math.round(Math.random() * 9999)}`,
        total: Number(r.total || 0),
        subtotal: Number(r.total || 0),
        order_status: 'completed',
        service_type: 'walk_in',
        customer_id: r.customer_name ? (customerIdByName[r.customer_name.toLowerCase()] || null) : null,
        created_at: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
        shop_id: globalState.activeShop?.id,
        cashier_id: globalState.user?.id,
        synced_from_offline: true,
      }));

      const { error } = await supabase.from('orders').insert(payload);
      if (error) { Toast.error(error.message); return; }
      Toast.success(`Imported ${payload.length} receipt(s).`);
      Modal.close();
      load();
    };
  }

  const range = mountDateRangeFilter(container.querySelector('[data-range]'), {
    initial: { start: from, end: to },
    variant: 'field',
    onChange: (r) => { from = r.start; to = r.end; load(); },
  });
  container.querySelector('[data-customer]').onchange = (e) => { customerId = e.target.value; load(); };
  cashierSelect.onchange = () => { cashierId = cashierSelect.value; load(); };
  const unsubscribe = globalState.subscribeKey('orders', () => load());

  load();
  // "Copy Link" on a receipt points here
  const linked = queryParams.get('receipt');
  if (linked) openReceiptDetail(linked, { onChanged: () => load() });

  return () => {
    alive = false;
    unsubscribe?.();
    range.destroy();
    table.destroy();
  };
}
