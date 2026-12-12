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
import { mountFilterSelect } from '../components/FilterSelect.js';
import { mountTimeFilter, hourText } from '../components/TimeFilter.js';
import { mountChart, fmt2 } from '../components/DashCharts.js';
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

// ---- headline numbers + chart ---------------------------------------------------------------------
const STATS = [
  { key: 'receipts', label: 'Total number of receipts', tone: 'green' },
  { key: 'refunds', label: 'Total number of refunds', tone: 'orange' },
  { key: 'customers', label: 'Total unique customers', tone: 'pink' },
  { key: 'amount', label: 'Total amount', tone: 'slate' },
];
const TYPE_OPTIONS = [
  { value: 'ALL', label: 'All receipts (Default)' },
  { value: 'TAX', label: 'Tax / charge receipts' },
  { value: 'NONTAX', label: 'Non-tax / charge receipts' },
];
const CHART_TYPES = [{ value: 'line', label: 'Line' }, { value: 'bar', label: 'Bar' }];
const GROUPS = [
  { value: 'hour', label: 'Hours' }, { value: 'day', label: 'Days' },
  { value: 'week', label: 'Weeks' }, { value: 'month', label: 'Months' },
];

const pad2 = (n) => String(n).padStart(2, '0');
const localMidnight = (s) => new Date(`${s}T00:00:00`);
const dayDiff = (a, b) => Math.round((localMidnight(b) - localMidnight(a)) / 864e5);   // whole local days, DST-safe
const addDays = (s, n) => { const d = localMidnight(s); d.setDate(d.getDate() + n); return ymd(d); };
const monthIndex = (s) => { const [y, m] = s.split('-').map(Number); return y * 12 + (m - 1); };
const monthName = (i) => new Date(Math.floor(i / 12), i % 12, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

// Buckets for the chart: hour of day (over the whole range), each day, each 7 days from the start, each month.
function bucketPlan(group, start, end, win) {
  if (group === 'hour') return { unit: 'hour', first: win.from, count: win.to - win.from + 1 };
  if (group === 'week') return { unit: 'week', count: Math.floor(dayDiff(start, end) / 7) + 1 };
  if (group === 'month') return { unit: 'month', count: monthIndex(end) - monthIndex(start) + 1 };
  return { unit: 'day', count: dayDiff(start, end) + 1 };
}
function bucketOf(createdAt, start, plan) {
  const d = new Date(createdAt);
  if (plan.unit === 'hour') return d.getHours() - plan.first;
  if (plan.unit === 'month') return monthIndex(ymd(d)) - monthIndex(start);
  const i = dayDiff(start, ymd(d));
  return plan.unit === 'week' ? Math.floor(i / 7) : i;
}
function bucketLabels(start, plan) {
  return Array.from({ length: plan.count }, (_, i) => {
    if (plan.unit === 'hour') { const h = plan.first + i; return { label: hourText(h), title: `${hourText(h)} - ${hourText((h + 1) % 24)}` }; }
    if (plan.unit === 'month') { const t = monthName(monthIndex(start) + i); return { label: t, title: t }; }
    const day = addDays(start, plan.unit === 'week' ? i * 7 : i);
    return { label: day, title: plan.unit === 'week' ? `Week of ${day}` : day };
  });
}

export async function mountReceipts(container, queryParams = new URLSearchParams()) {
  const today = ymd(new Date());
  let from = today;
  let to = today;
  let customerId = 'ALL';
  let cashierId = 'ALL';
  let win = { from: 0, to: 23 };       // time-of-day filter, hours inclusive
  let receiptType = 'ALL';
  let chartType = 'line';
  let group = null;                    // null = pick for the range (hours for one day, days otherwise)
  let all = [];                        // everything the server returned for the date / customer / employee
  let shown = [];                      // ... after the time and receipt-type filters: what every part below uses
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
    <div class="dash-card rcpt-filters">
      <div class="rf-field" data-range></div>
      <div class="rf-field" data-time></div>
      <div class="rf-field" data-customer></div>
      <div class="rf-field" data-cashier></div>
      <div class="rf-field" data-type></div>
    </div>

    <section class="dash-card rcpt-stats" aria-label="Receipt totals">
      ${STATS.map((t) => `
        <div class="rs-item">
          <span class="rs-icon rs-${t.tone}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text">
            <div class="rs-label">${t.label}</div>
            <div class="rs-value" data-stat="${t.key}"><span class="sk sk-line"></span></div>
          </div>
        </div>`).join('')}
    </section>

    <section class="dash-card rcpt-chart" aria-label="Receipts over time">
      <div class="rc-empty" data-chart-empty hidden>
        <span class="rc-empty-icon"><i data-lucide="clipboard-list"></i></span>
        <div>No data to display</div>
      </div>
      <div data-chart-body hidden>
        <div class="rc-head">
          <div class="rf-field rc-sel" data-chart-type></div>
          <div class="rf-field rc-sel" data-chart-group></div>
        </div>
        <div data-chart></div>
        <div class="dash-legend rc-legend">
          <span class="dash-legend-item"><i class="dc-key dc-receipts"></i>Receipt(s) count</span>
          <span class="dash-legend-item"><i class="dc-key dc-customers"></i>Unique customers</span>
        </div>
      </div>
    </section>

    <div data-list></div>`;

  const customerOptions = () => [
    { value: 'ALL', label: 'All customers' },
    { value: 'NONE', label: 'No customer' },
    ...customers.map((c) => ({ value: c.id, label: c.name || 'Unnamed', sub: c.phone || '' })),
  ];
  const cashierOptions = () => [
    { value: 'ALL', label: 'All employees' },
    ...[...staff].map(([id, name]) => ({ value: id, label: name })),
  ];
  const q = (sel) => container.querySelector(sel);

  const timeFilter = mountTimeFilter(q('[data-time]'), {
    onChange: (w) => { win = w; applyFilters(); },
  });
  const customerSel = mountFilterSelect(q('[data-customer]'), {
    options: customerOptions(), value: customerId, search: 'Search customers', label: 'Customer',
    onChange: (v) => { customerId = v; load(); },
  });
  const cashierSel = mountFilterSelect(q('[data-cashier]'), {
    options: cashierOptions(), value: cashierId, search: 'Search employees', label: 'Employee',
    onChange: (v) => { cashierId = v; load(); },
  });
  const typeSel = mountFilterSelect(q('[data-type]'), {
    options: TYPE_OPTIONS, value: receiptType, label: 'Receipt type',
    onChange: (v) => { receiptType = v; applyFilters(); },
  });
  const chartTypeSel = mountFilterSelect(q('[data-chart-type]'), {
    options: CHART_TYPES, value: chartType, label: 'Chart type',
    onChange: (v) => { chartType = v; remountChart(); paintChart(); },
  });
  const groupSel = mountFilterSelect(q('[data-chart-group]'), {
    options: GROUPS, value: 'day', label: 'Group by',
    onChange: (v) => { group = v; paintChart(); },
  });
  const effectiveGroup = () => group || (from === to ? 'hour' : 'day');

  let chart = mountChart(q('[data-chart]'), chartType);
  function remountChart() { chart.destroy(); chart = mountChart(q('[data-chart]'), chartType); }

  function fillStaff() {
    cashierSel.setOptions(cashierOptions());
  }

  function paintStats() {
    const sold = shown.filter((o) => o.order_status !== 'refunded');
    const refunds = shown.length - sold.length;
    const unique = new Set(sold.map((o) => o.customer_id).filter(Boolean)).size;
    const amount = sold.reduce((t, o) => t + Number(o.total || 0), 0);
    const vals = { receipts: sold.length.toLocaleString('en-US'), refunds: refunds.toLocaleString('en-US'), customers: unique.toLocaleString('en-US'), amount: fmt2(amount) };
    STATS.forEach((t) => { q(`[data-stat="${t.key}"]`).textContent = vals[t.key]; });
  }

  function paintChart() {
    const g = effectiveGroup();
    groupSel.setValue(g);
    const empty = !shown.length;
    q('[data-chart-empty]').hidden = !empty;
    q('[data-chart-body]').hidden = empty;
    if (window.lucide) window.lucide.createIcons({ root: q('[data-chart-empty]') });
    if (empty) return;

    const plan = bucketPlan(g, from, to, win);
    const counts = new Array(plan.count).fill(0);
    const people = Array.from({ length: plan.count }, () => new Set());
    shown.forEach((o) => {
      if (o.order_status === 'refunded') return;
      const i = bucketOf(o.created_at, from, plan);
      if (i < 0 || i >= plan.count) return;
      counts[i] += 1;
      if (o.customer_id) people[i].add(o.customer_id);
    });
    chart.set({
      label: 'Receipts and unique customers',
      categories: bucketLabels(from, plan),
      series: [
        { key: 'receipts', name: 'Receipt(s) count', values: counts },
        { key: 'customers', name: 'Unique customers', values: people.map((p) => p.size) },
      ],
      yTitle: 'Count',
      integer: true,
    });
  }

  // Time-of-day and receipt-type are worked out here, so changing them never needs another request.
  function applyFilters() {
    shown = all.filter((o) => {
      const h = new Date(o.created_at).getHours();
      if (h < win.from || h > win.to) return false;
      if (receiptType === 'TAX') return Number(o.tax_amount) > 0;
      if (receiptType === 'NONTAX') return !(Number(o.tax_amount) > 0);
      return true;
    });
    paintStats();
    paintChart();
    table.setRows(shown);
  }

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
      if (customerId === 'NONE') query = query.is('customer_id', null);
      else if (customerId !== 'ALL') query = query.eq('customer_id', customerId);
      if (cashierId !== 'ALL') query = query.eq('cashier_id', cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { all = []; shown = []; paintStats(); paintChart(); table.setError(error.message); return; }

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
    all = orders;
    applyFilters();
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

  const range = mountDateRangeFilter(q('[data-range]'), {
    initial: { start: from, end: to },
    variant: 'field',
    onChange: (r) => { from = r.start; to = r.end; load(); },
  });
  const unsubscribe = globalState.subscribeKey('orders', () => load());

  load();
  // "Copy Link" on a receipt points here
  const linked = queryParams.get('receipt');
  if (linked) openReceiptDetail(linked, { onChanged: () => load() });

  return () => {
    alive = false;
    unsubscribe?.();
    range.destroy();
    [timeFilter, customerSel, cashierSel, typeSel, chartTypeSel, groupSel].forEach((c) => c.destroy());
    chart.destroy();
    table.destroy();
  };
}
