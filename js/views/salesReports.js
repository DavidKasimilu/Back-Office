import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { Exporter } from '../components/Exporter.js';
import { openReceiptDetail } from '../components/ReceiptViewer.js';
import { mount as mountShifts } from './shifts.js';
import { mountReceipts } from './receipts.js';
import { mountRefunds } from './refundsReport.js';
import { mountSalesByProduct } from './salesByProduct.js';
import { mountSalesByCategory } from './salesByCategory.js';
import { mountSalesSummary } from './salesSummary.js';
import { mountSalesDiscounts } from './salesDiscounts.js';
import { mountSalesPayments } from './salesPayments.js';
import { mountSalesModifiers } from './salesModifiers.js';
import { reportPie, groupSum } from '../components/SimplePie.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { setStats, emptyCardHtml, money2, int } from '../components/ReportStats.js';
import { esc, ymd } from '../components/format.js';
import { openChargeSettings } from './settings/systemModules.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';

export async function mount(container, activeTab = 'sales-summary', queryParams = new URLSearchParams()) {
  // Receipts and Shifts have their own page layout
  if (activeTab === 'receipts') return mountReceipts(container, queryParams);
  if (activeTab === 'shifts') return mountShifts(container);
  if (activeTab === 'refunds') return mountRefunds(container);
  if (activeTab === 'sales-by-product') return mountSalesByProduct(container);
  if (activeTab === 'sales-by-category') return mountSalesByCategory(container);
  if (activeTab === 'sales-by-discount') return mountSalesDiscounts(container);
  if (activeTab === 'sales-summary') return mountSalesSummary(container);
  if (activeTab === 'sales-by-payment-type') return mountSalesPayments(container);
  if (activeTab === 'sales-by-modifiers') return mountSalesModifiers(container);

  const currency = globalState.preferences?.currency || 'KES';
  let unsubs = [];
  let alive = true;

  // Default: the 1st of this month up to today. The calendar picks a single day or a range.
  const now = new Date();
  const monthStartYmd = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
  const todayYmd = ymd(now);

  let dateStart = monthStartYmd;
  let dateEnd = todayYmd;
  let selectedCustomerId = 'ALL';
  let selectedCashierId = 'ALL';
  let win = { from: 0, to: 23 };           // time of day, hours inclusive
  let statusFilter = 'ALL';

  // Active report data for the exports
  let currentReportData = [];
  let currentReportColumns = [];
  let currentReportTitle = 'Sales Report';
  let currentSummaryMeta = null;

  // Which filters each report shows: every report has a period and a time of day; the ones built on sales
  // also filter by customer and cashier, and the order lists by status.
  const PEOPLE = new Set(['sales-by-trends', 'order-type-wise-sales', 'manual-receipts', 'sales-by-orders', 'product-wise-orders', 'ecommerce-sales']);
  const WITH_STATUS = new Set(['manual-receipts', 'sales-by-orders', 'product-wise-orders']);
  const showPeople = PEOPLE.has(activeTab);

  let customersList = [];
  let cashiersList = [];
  if (showPeople) {
    try {
      const [custRes, staffRes] = await Promise.all([
        scoped(supabase.from('customers').select('id, name, phone').order('name')),
        scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null).order('full_name')),
      ]);
      customersList = custRes.data || [];
      cashiersList = staffRes.data || [];
    } catch (e) {
      console.warn('Failed to load filter options:', e);
    }
  }

  container.innerHTML = `
    <div data-filters></div>
    <div id="sales-stats-container"></div>
    <div id="sales-chart-container"></div>
    <div class="chart-box flush" id="sales-table-card">
      <div class="rpt-tools" id="sales-tools">
        <div id="sales-action-container"></div>
        <div class="st-kebab-wrap">
          <button type="button" class="btn btn-outline btn-sm" id="btn-export-menu">EXPORT <i data-lucide="chevron-down"></i></button>
          <div class="st-menu hidden" id="export-menu">
            <button type="button" id="btn-export-csv"><i data-lucide="file-spreadsheet"></i>CSV</button>
            <button type="button" id="btn-export-pdf"><i data-lucide="file-text"></i>PDF</button>
          </div>
        </div>
      </div>
      <div id="sales-table-content"></div>
    </div>
  `;
  const filtersHost = container.querySelector('[data-filters]');
  const statsArea = container.querySelector('#sales-stats-container');
  const toolsBar = container.querySelector('#sales-tools');

  // Helper function to flatten nested export data safely
  function prepareExportData(data, columns) {
    return data.map((row) => {
      const formattedRow = {};
      columns.forEach((col) => {
        let val = row[col.key];
        if (typeof val === 'object' && val !== null) {
          val = val.full_name || val.name || val.receipt_no || JSON.stringify(val);
        }
        formattedRow[col.label] = val ?? '-';
      });
      return formattedRow;
    });
  }

  // EXPORT dropdown (CSV / PDF)
  const exportMenu = container.querySelector('#export-menu');
  container.querySelector('#btn-export-menu').onclick = (e) => {
    e.stopPropagation();
    exportMenu.classList.toggle('hidden');
  };
  const closeExport = () => exportMenu.classList.add('hidden');
  document.addEventListener('click', closeExport);
  unsubs.push(() => document.removeEventListener('click', closeExport));

  container.querySelector('#btn-export-csv').onclick = () => {
    if (!currentReportData.length) { Toast.error('No data available to export.'); return; }
    Exporter.exportToCSV(`${activeTab}_report.csv`, prepareExportData(currentReportData, currentReportColumns));
    Toast.success('CSV Report exported successfully.');
  };
  container.querySelector('#btn-export-pdf').onclick = () => {
    if (!currentReportData.length) { Toast.error('No data available to export.'); return; }
    const exportFormatted = prepareExportData(currentReportData, currentReportColumns);
    const pdfCols = currentReportColumns.map((c) => ({ label: c.label, key: c.label }));
    Exporter.exportToPDF(currentReportTitle, exportFormatted, pdfCols, currentSummaryMeta);
  };

  const filters = mountReportFilters(filtersHost, {
    from: dateStart, to: dateEnd,
    customers: customersList, showCustomer: showPeople, showCashier: showPeople,
    cashiers: cashiersList.map((s) => ({ id: s.id, name: s.full_name || s.email })),
    statuses: WITH_STATUS.has(activeTab) ? [{ value: 'completed', label: 'Completed' }, { value: 'refunded', label: 'Refunded' }] : null,
    onChange: (st) => {
      dateStart = st.from; dateEnd = st.to; win = st.win;
      selectedCustomerId = st.customerId; selectedCashierId = st.cashierId; statusFilter = st.status;
      loadView();
    },
  });
  unsubs.push(() => filters.destroy());
  unsubs.push(globalState.subscribeKey('orders', () => loadView()));
  unsubs.push(() => { alive = false; });

  // ---- shared helpers for the loaders ---------------------------------------------------------------
  const inWin = (iso) => { if (!iso) return true; const h = new Date(iso).getHours(); return h >= win.from && h <= win.to; };
  const byWin = (rows, at = (r) => r.created_at) => (rows || []).filter((r) => inWin(at(r)));
  const byStatus = (rows) => (statusFilter === 'ALL' ? rows : rows.filter((o) => o.order_status === statusFilter));
  const sum = (rows, fn) => (rows || []).reduce((t, r) => t + (Number(fn(r)) || 0), 0);
  const stats = (items) => setStats(statsArea, items);
  const pie = (chartTarget, title, items) => { if (items.some((i) => Number(i.value) > 0)) reportPie(chartTarget, title, items); else chartTarget.innerHTML = ''; };
  /** No rows: the "No data to display" card in place of the pie and table. */
  function empty(chartTarget, target) {
    chartTarget.innerHTML = '';
    // the charges gear stays so charges can still be set up when there is nothing to report yet
    const gear = toolsBar.querySelector('#btn-charge-settings');
    toolsBar.classList.toggle('hidden', !gear);
    toolsBar.querySelector('.st-kebab-wrap')?.classList.toggle('hidden', !!gear);
    target.innerHTML = emptyCardHtml();
    currentReportData = [];
  }
  const dayOf = (o) => ymd(new Date(o.created_at));

  function applyBaseOrderFilters(query) {
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));
    if (selectedCustomerId !== 'ALL') query = selectedCustomerId === 'NONE' ? query.is('customer_id', null) : query.eq('customer_id', selectedCustomerId);
    if (selectedCashierId !== 'ALL') query = query.eq('cashier_id', selectedCashierId);
    return query;
  }

  async function loadView() {
    const tableArea = document.getElementById('sales-table-content');
    const chartArea = document.getElementById('sales-chart-container');
    const actionArea = document.getElementById('sales-action-container');
    if (!tableArea || !actionArea || !alive) return;

    actionArea.innerHTML = '';
    chartArea.innerHTML = '';
    statsArea.innerHTML = '';
    toolsBar.classList.remove('hidden');
    toolsBar.querySelector('.st-kebab-wrap')?.classList.remove('hidden');
    toolsBar.querySelector('#btn-charge-settings')?.remove();
    tableArea.innerHTML = loadingState('Loading report…');

    const RENDERERS = {
      taxes: ['Tax Breakdown Report', renderTaxesReport],
      charges: ['Store Charges & Service Fees', renderStoreChargesReport],
      'product-wise-receipts': ['Product Wise Receipts', renderProductWiseReceipts],
      'sales-by-trends': ['24-Hour Trading Trends', renderSalesByTrends],
      'deleted-receipts': ['Audit: Deleted & Voided Receipts', renderDeletedReceipts],
      'order-type-wise-sales': ['Order Type Channel Distribution', renderOrderTypeWiseSales],
      'product-wise-tax': ['Product Wise Tax Generated', renderProductWiseTax],
      'manual-receipts': ['Manual & Offline Synced Receipts', renderManualReceipts],
      'sales-by-orders': ['Sales by Orders', renderSalesByOrders],
      'product-wise-orders': ['Sales by Orders', renderSalesByOrders],
      'product-sales-by-other-staff': ['Auxiliary Staff Attributed Sales', renderAuxiliaryStaffSales],
      'ecommerce-sales': ['E-Commerce & Delivery Sales', renderEcommerceSales],
      'product-wise-deleted-receipts': ['Suspicious: Product Wise Deleted Line Items', renderProductWiseDeletedReceipts],
      'refund-and-credit-notes': ['Suspicious: Debt Settlement & Credit Notes', renderRefundAndCreditNotes],
      'deleted-products-in-open-orders': ['Suspicious: Discarded Cart Items', renderDeletedProductsInOpenOrders],
    };
    const entry = RENDERERS[activeTab];
    if (entry) {
      currentReportTitle = entry[0];
      await entry[1](tableArea, chartArea);
    } else {
      tableArea.innerHTML = '';
    }

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // =========================================================================
  // VIEW RENDERERS
  // =========================================================================

  async function renderTaxesReport(target, chartTarget) {
    const query = applyBaseOrderFilters(supabase.from('orders').select('receipt_no, subtotal, tax_amount, total, order_status, created_at').eq('is_deleted', false).in('order_status', ['completed', 'refunded']));
    const { data, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }

    const orders = byWin(data);
    const taxed = orders.filter((o) => Number(o.tax_amount) > 0);
    const base = (o) => (o.subtotal ?? o.total);
    const taxable = sum(taxed, base);
    const refundTaxable = sum(taxed.filter((o) => o.order_status === 'refunded'), base);
    stats([
      { label: 'Taxable sales', value: money2(taxable), tone: 'slate' },
      { label: 'Non-taxable sales', value: money2(sum(orders.filter((o) => !(Number(o.tax_amount) > 0) && o.order_status === 'completed'), base)), tone: 'green' },
      { label: 'Refund taxable sale', value: money2(refundTaxable), tone: 'orange' },
      { label: 'Net taxable sale', value: money2(taxable - refundTaxable), tone: 'pink' },
    ]);

    currentReportData = taxed;
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' }, { label: 'Taxable Amount', key: 'subtotal' },
      { label: 'Tax Collected', key: 'tax_amount' }, { label: 'Grand Total', key: 'total' },
    ];
    if (!taxed.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Tax collected by day', groupSum(taxed, dayOf, (o) => o.tax_amount));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'receipt_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Taxable Amount', key: 'subtotal', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Tax Billed', key: 'tax_amount', render: (v) => `<span class="num-primary fw-semibold">${Number(v).toLocaleString()} ${currency}</span>` },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: taxed,
    });
  }

  // Charges added to receipts. Receipts keep the amount in a charge column when the shop uses charges.
  async function renderStoreChargesReport(target, chartTarget) {
    // small gear: how charges behave in this business (also in Settings > Taxes / charges)
    if (!toolsBar.querySelector('#btn-charge-settings')) {
      const g = document.createElement('button');
      g.type = 'button'; g.id = 'btn-charge-settings'; g.className = 'btn btn-outline btn-sm';
      g.title = 'Charge settings'; g.setAttribute('aria-label', 'Charge settings');
      g.innerHTML = '<i data-lucide="settings"></i>';
      g.onclick = () => openChargeSettings();
      toolsBar.prepend(g);
      window.lucide?.createIcons({ root: toolsBar });
    }
    const query = applyBaseOrderFilters(supabase.from('orders').select('*').eq('is_deleted', false).in('order_status', ['completed', 'refunded']));
    const { data, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }

    const chargeOf = (o) => Number(o.charge_amount ?? o.charges_amount ?? o.charges ?? o.service_charge ?? 0) || 0;
    const orders = byWin(data);
    const charged = orders.filter((o) => chargeOf(o) > 0);
    const total = sum(charged, chargeOf);
    const refund = sum(charged.filter((o) => o.order_status === 'refunded'), chargeOf);
    stats([
      { label: 'Total charges', value: money2(total), tone: 'slate' },
      { label: 'Total refund charges', value: money2(refund), tone: 'green' },
      { label: 'Total net charges', value: money2(total - refund), tone: 'green' },
      { label: 'No of charges', value: int(charged.length), tone: 'green' },
    ]);

    currentReportData = charged;
    currentReportColumns = [{ label: 'Receipt #', key: 'receipt_no' }, { label: 'Charge', key: 'charge_amount' }, { label: 'Date', key: 'created_at' }];
    if (!charged.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Charges by day', groupSum(charged, dayOf, chargeOf));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'receipt_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Charge', key: 'receipt_no', render: (_v, r) => `${chargeOf(r).toLocaleString()} ${currency}` },
        { label: 'Status', key: 'order_status', render: (v) => (v === 'refunded' ? 'Refunded' : 'Completed') },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: charged,
    });
  }

  async function renderProductWiseReceipts(target, chartTarget) {
    let query = supabase.from('order_items').select('product_name, quantity, unit_price, total, orders!inner(receipt_no, created_at, shop_id)').order('id', { ascending: false });
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw, (r) => r.orders?.created_at);

    stats([
      { label: 'Total number of receipts', value: int(new Set(data.map((r) => r.orders?.receipt_no)).size), tone: 'green' },
      { label: 'Total quantity', value: int(sum(data, (r) => r.quantity)), tone: 'orange' },
      { label: 'Total amount', value: money2(sum(data, (r) => r.total)), tone: 'slate' },
    ]);

    currentReportData = data;
    currentReportColumns = [
      { label: 'Receipt #', key: 'orders' }, { label: 'Product Name', key: 'product_name' }, { label: 'Qty', key: 'quantity' },
      { label: 'Unit Price', key: 'unit_price' }, { label: 'Line Total', key: 'total' },
    ];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Sales by product', groupSum(data, (r) => r.product_name, (r) => r.total));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'orders', render: (o) => `<strong>${esc(o?.receipt_no)}</strong>` },
        { label: 'Product Name', key: 'product_name' },
        { label: 'Qty', key: 'quantity' },
        { label: 'Unit Price', key: 'unit_price', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Line Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data,
    });
  }

  async function renderSalesByTrends(target, chartTarget) {
    const query = applyBaseOrderFilters(supabase.from('orders').select('created_at, total').eq('order_status', 'completed'));
    const { data, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const orders = byWin(data);

    const hourly = new Array(24).fill(0);
    orders.forEach((o) => { hourly[new Date(o.created_at).getHours()] += Number(o.total || 0); });
    const peak = hourly.indexOf(Math.max(...hourly));
    const hourText = (h) => `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`;
    stats([
      { label: 'Total number of receipts', value: int(orders.length), tone: 'green' },
      { label: 'Total amount', value: money2(sum(orders, (o) => o.total)), tone: 'slate' },
      { label: 'Busiest hour', value: orders.length ? hourText(peak) : 'N/A', tone: 'pink' },
    ]);

    currentReportData = hourly.map((v, h) => ({ hour: `${h}:00`, total: v }));
    currentReportColumns = [{ label: 'Hour', key: 'hour' }, { label: 'Sales', key: 'total' }];
    if (!orders.length) { empty(chartTarget, target); return; }

    const band = (from, to) => hourly.slice(from, to + 1).reduce((t, v) => t + v, 0);
    pie(chartTarget, 'Sales by time of day', [
      { label: 'Night (00:00 - 05:59)', value: band(0, 5) }, { label: 'Morning (06:00 - 11:59)', value: band(6, 11) },
      { label: 'Afternoon (12:00 - 17:59)', value: band(12, 17) }, { label: 'Evening (18:00 - 23:59)', value: band(18, 23) },
    ]);

    const max = Math.max(...hourly, 1);
    const bars = hourly.map((v, h) => `
      <div class="bar-col">
        <div class="bar-track"><div class="bar-fill" style="height:${Math.round((v / max) * 100)}%;"></div></div>
        <span class="bar-label">${h}:00</span>
      </div>
    `).join('');
    target.innerHTML = `<div class="pad-6"><h4 class="mb-4">Sales by hour</h4><div class="bar-chart">${bars}</div></div>`;
  }

  async function renderDeletedReceipts(target, chartTarget) {
    let query = supabase.from('orders').select('*, deleted_by_user:profiles!orders_deleted_by_fkey(full_name, email)').eq('is_deleted', true).order('deleted_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('deleted_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('deleted_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw, (r) => r.deleted_at);

    stats([
      { label: 'Total deleted receipts', value: int(data.length), tone: 'orange' },
      { label: 'Total amount', value: money2(sum(data, (r) => r.total)), tone: 'slate' },
    ]);

    currentReportData = data;
    currentReportColumns = [
      { label: 'Voided Receipt #', key: 'receipt_no' }, { label: 'Amount', key: 'total' },
      { label: 'Reason', key: 'deleted_reason' }, { label: 'Deleted At', key: 'deleted_at' },
    ];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Voided amount by reason', groupSum(data, (r) => r.deleted_reason || 'No reason given', (r) => r.total));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Voided Receipt #', key: 'receipt_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Amount Voided', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Reason', key: 'deleted_reason' },
        { label: 'Deleted At', key: 'deleted_at', render: (d) => (d ? new Date(d).toLocaleString() : '-') },
      ],
      data,
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  async function renderOrderTypeWiseSales(target, chartTarget) {
    const query = applyBaseOrderFilters(supabase.from('orders').select('service_type, total, created_at').eq('order_status', 'completed'));
    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw);

    const map = {};
    data.forEach((o) => {
      const type = (o.service_type || 'walk_in').toUpperCase();
      map[type] = (map[type] || 0) + Number(o.total || 0);
    });
    const rows = Object.entries(map).map(([type, total]) => ({ type, total }));

    stats([
      { label: 'Total number of orders', value: int(data.length), tone: 'green' },
      { label: 'Total amount', value: money2(sum(data, (o) => o.total)), tone: 'slate' },
      { label: 'Order types', value: int(rows.length), tone: 'pink' },
    ]);

    currentReportData = rows;
    currentReportColumns = [{ label: 'Order Type', key: 'type' }, { label: 'Total Volume', key: 'total' }];
    if (!rows.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Order channel revenue share', rows.map((r) => ({ label: r.type, value: r.total })));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Order Type Channel', key: 'type', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Total Sales Volume', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  // This page has no numbers card (it is just the filters and the list).
  async function renderProductWiseTax(target, chartTarget) {
    let query = supabase.from('order_items').select('product_name, tax_rate, total, orders!inner(shop_id, created_at, is_deleted)').eq('orders.is_deleted', false);
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw, (r) => r.orders?.created_at);

    const map = {};
    data.forEach((i) => {
      const taxBilled = (Number(i.total || 0) * Number(i.tax_rate || 0)) / 100;
      if (!taxBilled) return;                                   // products with no tax are not listed
      if (!map[i.product_name]) map[i.product_name] = { name: i.product_name, taxRate: i.tax_rate, totalTax: 0 };
      map[i.product_name].totalTax += taxBilled;
    });
    const rows = Object.values(map);

    currentReportData = rows;
    currentReportColumns = [{ label: 'Product Name', key: 'name' }, { label: 'Tax Rate', key: 'taxRate' }, { label: 'Total Tax', key: 'totalTax' }];
    if (!rows.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Tax generated by product', rows.map((r) => ({ label: r.name, value: r.totalTax })));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Product Name', key: 'name', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Tax Rate', key: 'taxRate', render: (v) => `${v}%` },
        { label: 'Total Tax Generated', key: 'totalTax', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderManualReceipts(target, chartTarget) {
    const query = applyBaseOrderFilters(supabase.from('orders').select('*').eq('synced_from_offline', true));
    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byStatus(byWin(raw));

    stats([
      { label: 'Total number of tickets', value: int(data.length), tone: 'slate' },
      { label: 'Total amount', value: money2(sum(data, (o) => o.total)), tone: 'green' },
      { label: 'Total discount', value: money2(sum(data, (o) => o.discount_amount)), tone: 'pink' },
    ]);

    currentReportData = data;
    currentReportColumns = [{ label: 'Receipt #', key: 'receipt_no' }, { label: 'Total', key: 'total' }, { label: 'Synced Date', key: 'created_at' }];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Manual receipts by day', groupSum(data, dayOf, (o) => o.total));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Manual Receipt #', key: 'receipt_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Synced At', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data,
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  async function renderSalesByOrders(target, chartTarget) {
    const query = applyBaseOrderFilters(supabase.from('orders')
      .select('*, customers(name), cashier:profiles!orders_cashier_id_fkey(full_name, email)')
      .eq('is_deleted', false).order('created_at', { ascending: false }));
    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const orders = byStatus(byWin(raw));

    // advance payments / balances are not recorded on receipts yet, so they read 0.00 until they are
    stats([
      { label: 'Total number of receipts', value: int(orders.length), tone: 'slate' },
      { label: 'Total advance payment', value: money2(sum(orders, (o) => o.advance_payment)), tone: 'green' },
      { label: 'Total amount', value: money2(sum(orders, (o) => o.total)), tone: 'pink' },
      { label: 'Total balance payment', value: money2(sum(orders, (o) => o.balance_due)), tone: 'slate' },
    ]);

    currentReportData = orders;
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' }, { label: 'Date', key: 'created_at' }, { label: 'Total', key: 'total' },
      { label: 'Customer', key: 'customers' }, { label: 'Employee', key: 'cashier' },
    ];
    if (!orders.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Sales by employee', groupSum(orders, (o) => o.cashier?.full_name || 'Staff', (o) => o.total));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'receipt_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
        { label: 'Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Customer', key: 'customers', render: (c) => esc(c?.name || 'N/A') },
        { label: 'Employee', key: 'cashier', render: (p) => esc(p?.full_name || 'Staff') },
      ],
      data: orders,
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  async function renderAuxiliaryStaffSales(target, chartTarget) {
    // Sales attributed to the service staff who worked them (e.g. a stylist), separate from the
    // cashier who rang them up - recorded in staff_commission_logs, not on the order itself.
    let query = supabase.from('staff_commission_logs').select('staff_id, sale_amount, created_at');
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(error.message); return; }
    const logs = byWin(raw);

    const staffIds = [...new Set(logs.map((l) => l.staff_id).filter(Boolean))];
    let namesById = {};
    if (staffIds.length) {
      const { data: staff } = await supabase.from('store_staff').select('id, full_name').in('id', staffIds);
      namesById = Object.fromEntries((staff || []).map((s) => [s.id, s.full_name]));
    }

    const byStaff = {};
    logs.forEach((l) => {
      const row = (byStaff[l.staff_id] ||= { staffId: l.staff_id, name: namesById[l.staff_id] || 'Unassigned', entries: 0, total: 0 });
      row.entries += 1;
      row.total += Number(l.sale_amount || 0);
    });
    const rows = Object.values(byStaff).sort((a, b) => b.total - a.total);

    stats([
      { label: 'Total staff', value: int(rows.length), tone: 'slate' },
      { label: 'Total number of receipts', value: int(logs.length), tone: 'green' },
      { label: 'Total attributed sales', value: money2(sum(rows, (r) => r.total)), tone: 'pink' },
    ]);

    currentReportData = rows;
    currentReportColumns = [{ label: 'Staff', key: 'name' }, { label: 'Receipts', key: 'entries' }, { label: 'Attributed Sales', key: 'total' }];
    if (!rows.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Attributed sales by staff', rows.map((r) => ({ label: r.name, value: r.total })));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Staff', key: 'name', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Receipts', key: 'entries' },
        { label: 'Attributed Sales', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderEcommerceSales(target, chartTarget) {
    const query = applyBaseOrderFilters(supabase.from('orders').select('*').eq('service_type', 'delivery'));
    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw);

    const total = sum(data, (o) => o.total);
    stats([
      { label: 'Total number of orders', value: int(data.length), tone: 'green' },
      { label: 'Total amount', value: money2(total), tone: 'slate' },
      { label: 'Average order value', value: money2(data.length ? total / data.length : 0), tone: 'pink' },
    ]);

    currentReportData = data;
    currentReportColumns = [{ label: 'Order #', key: 'receipt_no' }, { label: 'Total', key: 'total' }, { label: 'Date', key: 'created_at' }];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Delivery sales by day', groupSum(data, dayOf, (o) => o.total));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Order #', key: 'receipt_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data,
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  // SUSPICIOUS AUDIT REPORTS
  async function renderProductWiseDeletedReceipts(target, chartTarget) {
    let query = supabase.from('deleted_order_items').select('*, removed_by_user:profiles!deleted_order_items_removed_by_fkey(full_name, email)').order('created_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw);

    stats([
      { label: 'Total deleted items', value: int(data.length), tone: 'orange' },
      { label: 'Total quantity', value: int(sum(data, (r) => r.quantity)), tone: 'slate' },
      { label: 'Products affected', value: int(new Set(data.map((r) => r.product_name)).size), tone: 'pink' },
    ]);

    currentReportData = data;
    currentReportColumns = [
      { label: 'Product Name', key: 'product_name' }, { label: 'Qty', key: 'quantity' },
      { label: 'Staff', key: 'removed_by_user' }, { label: 'Reason', key: 'reason' },
    ];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Deleted quantity by product', groupSum(data, (r) => r.product_name, (r) => r.quantity));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Deleted Item', key: 'product_name', render: (p) => `<strong class="text-danger">${esc(p)}</strong>` },
        { label: 'Qty', key: 'quantity' },
        { label: 'Removed By', key: 'removed_by_user', render: (p) => esc(p?.full_name || 'Staff') },
        { label: 'Reason', key: 'reason' },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data,
    });
  }

  async function renderRefundAndCreditNotes(target, chartTarget) {
    let query = supabase.from('debtor_settlements').select('*, customers(name)').order('created_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw);

    stats([
      { label: 'Total settlements', value: int(data.length), tone: 'green' },
      { label: 'Total credit amount', value: money2(sum(data, (r) => r.amount)), tone: 'slate' },
      { label: 'Customers', value: int(new Set(data.map((r) => r.customers?.name || r.customer_id)).size), tone: 'pink' },
    ]);

    currentReportData = data;
    currentReportColumns = [{ label: 'Settlement #', key: 'settlement_no' }, { label: 'Customer', key: 'customers' }, { label: 'Credit Amount', key: 'amount' }];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Credit amount by customer', groupSum(data, (r) => r.customers?.name || 'Customer', (r) => r.amount));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Settlement #', key: 'settlement_no', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Customer', key: 'customers', render: (c) => esc(c?.name || 'Customer') },
        { label: 'Credit Amount', key: 'amount', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data,
    });
  }

  async function renderDeletedProductsInOpenOrders(target, chartTarget) {
    let query = supabase.from('cart_discard_logs').select('*, cashier:profiles!cart_discard_logs_cashier_id_fkey(full_name, email)').order('created_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data: raw, error } = await query;
    if (error) { target.innerHTML = errorState(`${error.message}`); return; }
    const data = byWin(raw);

    stats([
      { label: 'Total discarded entries', value: int(data.length), tone: 'orange' },
      { label: 'Total quantity', value: int(sum(data, (r) => r.quantity)), tone: 'slate' },
      { label: 'Total value', value: money2(sum(data, (r) => Number(r.quantity) * Number(r.unit_price))), tone: 'pink' },
    ]);

    currentReportData = data;
    currentReportColumns = [
      { label: 'Discarded Item', key: 'product_name' }, { label: 'Qty', key: 'quantity' }, { label: 'Unit Retail', key: 'unit_price' },
      { label: 'Cashier', key: 'cashier' }, { label: 'Reason', key: 'reason' },
    ];
    if (!data.length) { empty(chartTarget, target); return; }

    pie(chartTarget, 'Discarded quantity by product', groupSum(data, (r) => r.product_name, (r) => r.quantity));
    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Discarded Item', key: 'product_name', render: (p) => `<strong class="text-danger">${esc(p)}</strong>` },
        { label: 'Qty Dropped', key: 'quantity' },
        { label: 'Unit Retail', key: 'unit_price', render: (u) => `${Number(u).toLocaleString()} ${currency}` },
        { label: 'Cashier', key: 'cashier', render: (c) => esc(c?.full_name || 'Staff') },
        { label: 'Reason', key: 'reason' },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data,
    });
  }

  // Initial View Load
  await loadView();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}
