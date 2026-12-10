import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { Exporter } from '../components/Exporter.js';
import { openReceiptDetail } from '../components/ReceiptViewer.js';
import { renderShiftsPanel, openStartCloseModal } from './shifts.js';
import { PieChart } from '../components/PieChart.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { mountDateRangeFilter, startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { canPerformAction } from '../components/permissions.js';
import { confirmDialog } from '../components/Confirm.js';

export async function mount(container, activeTab = 'sales-summary', queryParams = new URLSearchParams()) {
  const currency = globalState.preferences?.currency || 'KES';
  let unsubs = [];

  // Default: Today. The calendar button next to it picks a single day or a range.
  const todayLocal = new Date();
  const pad2 = (n) => String(n).padStart(2, '0');
  const todayYmd = `${todayLocal.getFullYear()}-${pad2(todayLocal.getMonth() + 1)}-${pad2(todayLocal.getDate())}`;

  let dateStart = todayYmd;
  let dateEnd = todayYmd;
  let selectedCustomerId = 'ALL';
  let selectedCashierId = 'ALL';

  let customersList = [];
  let cashiersList = [];

  // Active Report Data Buffer for Exports
  let currentReportData = [];
  let currentReportColumns = [];
  let currentReportTitle = 'Sales Report';
  let currentSummaryMeta = null;

  // Fetch Customers & Cashiers for Filter Dropdowns
  try {
    let custQuery = supabase.from('customers').select('id, name, phone').order('name');
    let staffQuery = supabase.from('profiles').select('id, full_name, email').order('full_name');

    custQuery = scoped(custQuery);
    staffQuery = scoped(staffQuery);

    const [custRes, staffRes] = await Promise.all([custQuery, staffQuery]);
    customersList = custRes.data || [];
    cashiersList = staffRes.data || [];
  } catch (e) {
    console.warn('Failed to load filter options:', e);
  }

  // Render Page Layout
  container.innerHTML = `
    <!-- Filters on the left, exports and the selected report's action on the right -->
    <div class="filter-bar">
      <div class="filter-field">
        <label class="field-label">Period</label>
        <div id="sales-daterange"></div>
      </div>
      <div class="filter-field">
        <label class="field-label" for="filter-customer-select">Customer</label>
        <select id="filter-customer-select" class="input-field">
          <option value="ALL" selected>All customers</option>
          ${customersList.map((c) => `<option value="${c.id}">${c.name || 'Unnamed'}</option>`).join('')}
        </select>
      </div>
      <div class="filter-field">
        <label class="field-label" for="filter-cashier-select">Cashier / staff</label>
        <select id="filter-cashier-select" class="input-field">
          <option value="ALL" selected>All cashiers</option>
          ${cashiersList.map((s) => `<option value="${s.id}">${s.full_name || s.email}</option>`).join('')}
        </select>
      </div>
      <div class="filter-actions">
        <div class="st-kebab-wrap">
          <button type="button" class="btn btn-outline btn-sm" id="btn-export-menu">EXPORT <i data-lucide="chevron-down"></i></button>
          <div class="st-menu hidden" id="export-menu">
            <button type="button" id="btn-export-csv"><i data-lucide="file-spreadsheet"></i>CSV</button>
            <button type="button" id="btn-export-pdf"><i data-lucide="file-text"></i>PDF</button>
          </div>
        </div>
        <div id="sales-action-container"></div>
      </div>
    </div>

    <!-- Interactive Visual Analytics -->
    <div id="sales-chart-container"></div>

    <!-- Main Table Data Area -->
    <div class="chart-box flush">
      <div id="sales-table-content"></div>
    </div>
  `;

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

  // Bind Export dropdown (EXPORT ▾ : CSV / PDF)
  const exportMenu = container.querySelector('#export-menu');
  container.querySelector('#btn-export-menu').onclick = (e) => {
    e.stopPropagation();
    exportMenu.classList.toggle('hidden');
  };
  document.addEventListener('click', () => exportMenu.classList.add('hidden'));

  container.querySelector('#btn-export-csv').onclick = () => {
    if (!currentReportData.length) {
      Toast.error('No data available to export.');
      return;
    }
    const exportFormatted = prepareExportData(currentReportData, currentReportColumns);
    Exporter.exportToCSV(`${activeTab}_report.csv`, exportFormatted);
    Toast.success('CSV Report exported successfully.');
  };

  container.querySelector('#btn-export-pdf').onclick = () => {
    if (!currentReportData.length) {
      Toast.error('No data available to export.');
      return;
    }
    const exportFormatted = prepareExportData(currentReportData, currentReportColumns);
    const pdfCols = currentReportColumns.map(c => ({ label: c.label, key: c.label }));
    Exporter.exportToPDF(currentReportTitle, exportFormatted, pdfCols, currentSummaryMeta);
  };

  // Bind Preset Filter Chips
  const custSelect = container.querySelector('#filter-customer-select');
  const cashierSelect = container.querySelector('#filter-cashier-select');

  mountDateRangeFilter(container.querySelector('#sales-daterange'), {
    initial: { start: dateStart, end: dateEnd },
    onChange: (range) => { dateStart = range.start; dateEnd = range.end; loadView(); },
  });

  // customer and cashier apply as soon as they change, like the period does
  custSelect.onchange = () => { selectedCustomerId = custSelect.value; loadView(); };
  cashierSelect.onchange = () => { selectedCashierId = cashierSelect.value; loadView(); };

  unsubs.push(globalState.subscribeKey('orders', () => loadView()));

  function applyBaseOrderFilters(query) {
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));
    if (selectedCustomerId !== 'ALL') query = query.eq('customer_id', selectedCustomerId);
    if (selectedCashierId !== 'ALL') query = query.eq('cashier_id', selectedCashierId);
    return query;
  }

  async function loadView() {
    const tableArea = document.getElementById('sales-table-content');
    const chartArea = document.getElementById('sales-chart-container');
    const actionArea = document.getElementById('sales-action-container');
    if (!tableArea || !actionArea) return;

    actionArea.innerHTML = '';
    chartArea.innerHTML = '';
    tableArea.innerHTML = loadingState('Loading report…');

    switch (activeTab) {
      case 'sales-summary':
        currentReportTitle = 'Sales Summary Overview';
        await renderSalesSummary(tableArea, chartArea);
        break;

      case 'receipts':
        currentReportTitle = 'Completed Receipts';
        await renderReceipts(tableArea, chartArea);
        break;

      case 'refunds':
        currentReportTitle = 'Refunds & Credit Notes Log';
        await renderRefunds(tableArea, chartArea);
        break;

      case 'sales-by-product':
        currentReportTitle = 'Sales Distribution by Product';
        await renderSalesByProduct(tableArea, chartArea);
        break;

      case 'sales-by-category':
        currentReportTitle = 'Sales Distribution by Category';
        await renderSalesByCategory(tableArea, chartArea);
        break;

      case 'sales-by-discount':
        currentReportTitle = 'Discounts & Promotions Report';
        await renderSalesByDiscount(tableArea, chartArea);
        break;

      case 'sales-by-payment-type':
        currentReportTitle = 'Sales Volume by Payment Method';
        await renderSalesByPaymentType(tableArea, chartArea);
        break;

      case 'taxes':
        currentReportTitle = 'Tax Breakdown Report';
        await renderTaxesReport(tableArea, chartArea);
        break;

      case 'charges':
        currentReportTitle = 'Store Charges & Service Fees';
        await renderStoreChargesReport(tableArea, chartArea);
        break;

      case 'shifts':
        currentReportTitle = 'Cashier Shift Audit Log';
        actionArea.innerHTML = `
          <button class="btn btn-primary" id="btn-open-shift">
            <i data-lucide="key-round"></i> Start / Close Shift
          </button>
        `;
        document.getElementById('btn-open-shift').onclick = () => openStartCloseModal({ onDone: () => loadView() });
        await renderShiftsPanel(tableArea, {
          from: dateStart,
          to: dateEnd,
          cashierId: selectedCashierId,
          onRows: (rows) => {
            currentReportData = rows;
            currentReportColumns = [
              { label: 'Cashier', key: 'staff' },
              { label: 'Store', key: 'shop_name' },
              { label: 'Opened At', key: 'opened_at' },
              { label: 'Closed At', key: 'closed_at' },
              { label: 'Opening Float', key: 'opening_cash' },
              { label: 'Total Sales', key: 'total_sales' },
              { label: 'Expected Cash', key: 'expected_cash' },
              { label: 'Counted Cash', key: 'actual_cash' },
              { label: 'Difference', key: 'cash_variance' },
            ];
          },
        });
        break;

      case 'product-wise-receipts':
        currentReportTitle = 'Product Wise Receipts';
        await renderProductWiseReceipts(tableArea, chartArea);
        break;

      case 'sales-by-trends':
        currentReportTitle = '24-Hour Trading Trends';
        await renderSalesByTrends(tableArea, chartArea);
        break;

      case 'deleted-receipts':
        currentReportTitle = 'Audit: Deleted & Voided Receipts';
        await renderDeletedReceipts(tableArea, chartArea);
        break;

      case 'order-type-wise-sales':
        currentReportTitle = 'Order Type Channel Distribution';
        await renderOrderTypeWiseSales(tableArea, chartArea);
        break;

      case 'product-wise-tax':
        currentReportTitle = 'Product Wise Tax Generated';
        await renderProductWiseTax(tableArea, chartArea);
        break;

      case 'manual-receipts':
        currentReportTitle = 'Manual & Offline Synced Receipts';
        await renderManualReceipts(tableArea, chartArea);
        break;

      case 'sales-by-orders':
      case 'product-wise-orders':
        currentReportTitle = 'Sales by Orders';
        await renderSalesByOrders(tableArea, chartArea);
        break;

      case 'sales-by-modifiers':
        currentReportTitle = 'Sales by Modifiers & Variants';
        await renderSalesByModifiers(tableArea, chartArea);
        break;

      case 'product-sales-by-other-staff':
        currentReportTitle = 'Auxiliary Staff Attributed Sales';
        await renderAuxiliaryStaffSales(tableArea, chartArea);
        break;

      case 'ecommerce-sales':
        currentReportTitle = 'E-Commerce & Delivery Sales';
        await renderEcommerceSales(tableArea, chartArea);
        break;

      case 'product-wise-deleted-receipts':
        currentReportTitle = 'Suspicious: Product Wise Deleted Line Items';
        await renderProductWiseDeletedReceipts(tableArea, chartArea);
        break;

      case 'refund-and-credit-notes':
        currentReportTitle = 'Suspicious: Debt Settlement & Credit Notes';
        await renderRefundAndCreditNotes(tableArea, chartArea);
        break;

      case 'deleted-products-in-open-orders':
        currentReportTitle = 'Suspicious: Discarded Cart Items';
        await renderDeletedProductsInOpenOrders(tableArea, chartArea);
        break;

      default:
        currentReportTitle = 'Sales Summary Overview';
        await renderSalesSummary(tableArea, chartArea);
        break;
    }

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // =========================================================================
  // VIEW RENDERERS WITH EXPLICIT FOREIGN KEY RELATIONS
  // =========================================================================

  async function renderSalesSummary(target, chartTarget) {
    let query = supabase.from('orders')
      .select('created_at, subtotal, discount_amount, tax_amount, total, order_status, order_items(cost_price, quantity)')
      .eq('is_deleted', false).in('order_status', ['completed', 'refunded']);
    query = applyBaseOrderFilters(query);

    const { data: orders, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    // Per-day rollup first (drives both the totals and the breakdown table below)
    const byDay = {};
    (orders || []).forEach((o) => {
      const day = new Date(o.created_at).toISOString().slice(0, 10);
      const d = (byDay[day] ||= { date: day, grossSales: 0, refunds: 0, discount: 0, taxes: 0, charges: 0, productCost: 0 });
      d.grossSales += Number(o.total || 0);
      d.discount += Number(o.discount_amount || 0);
      d.taxes += Number(o.tax_amount || 0);
      if (o.order_status === 'refunded') {
        d.refunds += Number(o.total || 0);
      } else {
        (o.order_items || []).forEach((i) => { d.productCost += Number(i.cost_price || 0) * Number(i.quantity || 1); });
      }
    });

    const dayRows = Object.values(byDay).sort((a, b) => b.date.localeCompare(a.date)).map((d) => {
      const netSales = d.grossSales - d.refunds - d.discount;
      const grossProfit = netSales - d.productCost;
      return { ...d, netSales, grossProfit };
    });

    const totals = dayRows.reduce((a, d) => ({
      grossSales: a.grossSales + d.grossSales, refunds: a.refunds + d.refunds, discount: a.discount + d.discount,
      taxes: a.taxes + d.taxes, charges: a.charges + d.charges, productCost: a.productCost + d.productCost,
      netSales: a.netSales + d.netSales, grossProfit: a.grossProfit + d.grossProfit,
    }), { grossSales: 0, refunds: 0, discount: 0, taxes: 0, charges: 0, productCost: 0, netSales: 0, grossProfit: 0 });

    const operatingExpenses = 0; // not modeled yet - awaiting an expenses feature
    const operatingProfit = totals.grossProfit - operatingExpenses;
    const netProfit = operatingProfit - totals.taxes;

    const fmt = (n) => Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    currentReportData = dayRows;
    currentReportColumns = [
      { label: 'Date', key: 'date' },
      { label: 'Gross sales', key: 'grossSales' },
      { label: 'Refunds', key: 'refunds' },
      { label: 'Discount', key: 'discount' },
      { label: 'Net sales', key: 'netSales' },
      { label: 'Taxes', key: 'taxes' },
      { label: 'Charges', key: 'charges' },
      { label: 'Product cost', key: 'productCost' },
      { label: 'Gross profit', key: 'grossProfit' },
    ];
    currentSummaryMeta = {
      'Gross Sales': `${fmt(totals.grossSales)} ${currency}`,
      'Net Sales': `${fmt(totals.netSales)} ${currency}`,
      'Gross Profit': `${fmt(totals.grossProfit)} ${currency}`,
      'Net Profit': `${fmt(netProfit)} ${currency}`,
    };

    const summaryList = [
      ['Gross sales', totals.grossSales], ['Refunds', totals.refunds], ['Discount', totals.discount],
      ['Net sales', totals.netSales], ['Product cost', totals.productCost], ['Gross profit', totals.grossProfit],
      ['Operating expenses', operatingExpenses], ['Operating profit', operatingProfit],
      ['Taxes', totals.taxes], ['Net profit', netProfit],
    ];

    target.innerHTML = `
      <div class="sales-summary-grid">
        <div class="sales-summary-list">
          ${summaryList.map(([label, value]) => `
            <div class="ss-row"><span>${label}</span><strong>${fmt(value)} ${currency}</strong></div>
          `).join('')}
        </div>
        <div id="sales-summary-pie"></div>
      </div>
      <div class="chart-box" style="margin-top:20px;">
        <div id="sales-summary-daily"></div>
      </div>
    `;

    PieChart.render(document.getElementById('sales-summary-pie'), summaryList.map(([label, value]) => ({ label, value })), { title: '', currency });

    renderDataTable({
      targetId: 'sales-summary-daily',
      columns: [
        { label: 'Date', key: 'date', render: (d) => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' }) },
        { label: 'Gross sales', key: 'grossSales', render: (v) => fmt(v) },
        { label: 'Refunds', key: 'refunds', render: (v) => fmt(v) },
        { label: 'Discount', key: 'discount', render: (v) => fmt(v) },
        { label: 'Net sales', key: 'netSales', render: (v) => fmt(v) },
        { label: 'Taxes', key: 'taxes', render: (v) => fmt(v) },
        { label: 'Charges', key: 'charges', render: (v) => fmt(v) },
        { label: 'Product cost', key: 'productCost', render: (v) => fmt(v) },
        { label: 'Gross profit', key: 'grossProfit', render: (v) => fmt(v) },
      ],
      data: dayRows,
    });
  }

  async function renderReceipts(target, chartTarget) {
    const canDeleteReceipts = canPerformAction('can_void_receipts');
    let selectedIds = [];

    // FIXED: Explicit foreign key relationship 'cashier:profiles!orders_cashier_id_fkey'
    let query = supabase.from('orders')
      .select('*, customers(name, phone), cashier:profiles!orders_cashier_id_fkey(full_name, email), payments(payment_method)')
      .eq('is_deleted', false).order('created_at', { ascending: false });
    query = applyBaseOrderFilters(query);

    const { data: orders, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const paymentTypeOf = (o) => {
      const methods = [...new Set((o.payments || []).map((p) => p.payment_method).filter(Boolean))];
      if (!methods.length) return '-';
      if (methods.length > 1) return 'Split';
      return methods[0].charAt(0).toUpperCase() + methods[0].slice(1);
    };

    (orders || []).forEach((o) => { o.payment_type = paymentTypeOf(o); });
    currentReportData = orders || [];
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' },
      { label: 'Date', key: 'created_at' },
      { label: 'Total', key: 'total' },
      { label: 'Payment type', key: 'payment_type' },
      { label: 'Customer', key: 'customers' },
      { label: 'Employee', key: 'cashier' },
      { label: 'Refund/CN', key: 'order_status' },
    ];

    // Receipts-specific actions, next to the shared EXPORT dropdown
    const actionArea = document.getElementById('sales-action-container');
    if (actionArea) {
      actionArea.innerHTML = `
        ${canDeleteReceipts ? '<button type="button" id="btn-delete-multi-receipts" class="btn btn-danger btn-sm" disabled>DELETE MULTIPLE RECEIPTS</button>' : ''}
        <button type="button" id="btn-import-receipts" class="btn btn-outline btn-sm"><i data-lucide="upload"></i> Import</button>
      `;
      if (window.lucide) window.lucide.createIcons({ root: actionArea });

      document.getElementById('btn-import-receipts').onclick = () => openImportReceiptsModal(() => renderReceipts(target, chartTarget));

      const deleteBtn = document.getElementById('btn-delete-multi-receipts');
      if (deleteBtn) {
        deleteBtn.onclick = async () => {
          if (!selectedIds.length) return;
          const ok = await confirmDialog({
            title: 'Delete selected receipts?',
            message: `${selectedIds.length} receipt(s) will be marked as deleted. This cannot be undone from here.`,
            confirmLabel: 'Delete', danger: true,
          });
          if (!ok) return;
          const { error: delErr } = await supabase.from('orders').update({
            is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: globalState.user?.id,
          }).in('id', selectedIds);
          if (delErr) { Toast.error(delErr.message); return; }
          Toast.success(`${selectedIds.length} receipt(s) deleted.`);
          renderReceipts(target, chartTarget);
        };
      }
    }

    renderDataTable({
      targetId: 'sales-table-content',
      selectable: canDeleteReceipts,
      onSelectionChange: (ids) => {
        selectedIds = ids;
        const deleteBtn = document.getElementById('btn-delete-multi-receipts');
        if (deleteBtn) deleteBtn.disabled = ids.length === 0;
      },
      columns: [
        { label: 'Receipt #', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
        { label: 'Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Payment type', key: 'payments', render: (_v, row) => paymentTypeOf(row) },
        { label: 'Customer', key: 'customers', render: (c) => c?.name || 'N/A' },
        { label: 'Employee', key: 'cashier', render: (p) => p?.full_name || 'Staff' },
        { label: 'Refund/CN', key: 'order_status', render: (s) => (s === 'refunded' ? 'Yes' : 'No') },
      ],
      data: orders || [],
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id, { onChanged: () => renderReceipts(target, chartTarget) }),
    });
  }

  // CSV import for receipts recorded elsewhere (e.g. a till that was offline) - expects a header
  // row of: receipt_no,total,payment_method,customer_name,created_at
  function openImportReceiptsModal(onImported) {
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
        </div>
      `,
    });

    document.getElementById('btn-run-import').onclick = async () => {
      const fileInput = document.getElementById('import-receipts-file');
      const file = fileInput.files?.[0];
      if (!file) { Toast.error('Choose a CSV file first.'); return; }

      const text = await file.text();
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      if (lines.length < 2) { Toast.error('The file has no data rows.'); return; }

      const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
      const rows = lines.slice(1).map((line) => {
        const cells = line.split(',').map((c) => c.trim());
        const row = {};
        headers.forEach((h, i) => { row[h] = cells[i]; });
        return row;
      });

      let customerIdByName = {};
      if (customersList.length) customerIdByName = Object.fromEntries(customersList.map((c) => [c.name?.toLowerCase(), c.id]));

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

      const { error: importErr } = await supabase.from('orders').insert(payload);
      if (importErr) { Toast.error(importErr.message); return; }
      Toast.success(`Imported ${payload.length} receipt(s).`);
      Modal.close();
      onImported?.();
    };
  }

  async function renderRefunds(target, chartTarget) {
    // FIXED: Explicit foreign key relationship 'cashier:profiles!orders_cashier_id_fkey'
    let query = supabase.from('orders').select('*, customers(name), cashier:profiles!orders_cashier_id_fkey(full_name, email)').eq('order_status', 'refunded').order('created_at', { ascending: false });
    query = applyBaseOrderFilters(query);

    const { data: refunds, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = refunds || [];
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' },
      { label: 'Date', key: 'created_at' },
      { label: 'Customer', key: 'customers' },
      { label: 'Staff', key: 'cashier' },
      { label: 'Refund Total', key: 'total' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Refund Receipt', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
        { label: 'Customer', key: 'customers', render: (c) => c?.name || 'Walk-in' },
        { label: 'Issued By', key: 'cashier', render: (p) => p?.full_name || 'Staff' },
        { label: 'Refund Amount', key: 'total', render: (v) => `<span class="num-danger fw-semibold">-${Number(v).toLocaleString()} ${currency}</span>` },
      ],
      data: refunds || [],
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  async function renderSalesByProduct(target, chartTarget) {
    let query = supabase.from('order_items').select('product_name, quantity, total, orders!inner(shop_id, created_at, customer_id, cashier_id, is_deleted)').eq('orders.is_deleted', false);
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const map = {};
    data?.forEach((i) => {
      if (!map[i.product_name]) map[i.product_name] = { name: i.product_name, qty: 0, revenue: 0 };
      map[i.product_name].qty += Number(i.quantity || 0);
      map[i.product_name].revenue += Number(i.total || 0);
    });

    const rows = Object.values(map);
    currentReportData = rows;
    currentReportColumns = [
      { label: 'Product Name', key: 'name' },
      { label: 'Units Sold', key: 'qty' },
      { label: 'Revenue', key: 'revenue' }
    ];

    const chartSeries = rows.sort((a, b) => b.revenue - a.revenue).slice(0, 6).map(r => ({ label: r.name, value: r.revenue }));
    PieChart.render(chartTarget, chartSeries, { title: 'Top Products Revenue Contribution', currency });

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Product Name', key: 'name', render: (v) => `<strong>${v}</strong>` },
        { label: 'Units Sold', key: 'qty' },
        { label: 'Total Revenue', key: 'revenue', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderSalesByCategory(target, chartTarget) {
    let query = supabase.from('order_items').select('quantity, total, products(categories(name)), orders!inner(shop_id, created_at, is_deleted)').eq('orders.is_deleted', false);
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const map = {};
    data?.forEach((i) => {
      const cat = i.products?.categories?.name || 'Uncategorized';
      if (!map[cat]) map[cat] = { category: cat, qty: 0, revenue: 0 };
      map[cat].qty += Number(i.quantity || 0);
      map[cat].revenue += Number(i.total || 0);
    });

    const rows = Object.values(map);
    currentReportData = rows;
    currentReportColumns = [
      { label: 'Category', key: 'category' },
      { label: 'Units Sold', key: 'qty' },
      { label: 'Total Revenue', key: 'revenue' }
    ];

    const chartSeries = rows.map(r => ({ label: r.category, value: r.revenue }));
    PieChart.render(chartTarget, chartSeries, { title: 'Sales Volume by Category', currency });

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Category', key: 'category', render: (v) => `<strong>${v}</strong>` },
        { label: 'Units Sold', key: 'qty' },
        { label: 'Total Sales', key: 'revenue', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderSalesByDiscount(target, chartTarget) {
    let query = supabase.from('orders').select('receipt_no, subtotal, discount_amount, total, created_at').gt('discount_amount', 0).eq('is_deleted', false);
    query = applyBaseOrderFilters(query);

    const { data: orders, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = orders || [];
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' },
      { label: 'Original Subtotal', key: 'subtotal' },
      { label: 'Discount Amount', key: 'discount_amount' },
      { label: 'Billed Total', key: 'total' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Original Subtotal', key: 'subtotal', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Discount Applied', key: 'discount_amount', render: (v) => `<span class="num-danger fw-semibold">-${Number(v).toLocaleString()} ${currency}</span>` },
        { label: 'Final Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: orders || [],
    });
  }

  async function renderSalesByPaymentType(target, chartTarget) {
    let query = supabase.from('payments').select('amount, payment_method, orders!inner(shop_id, created_at, customer_id, cashier_id)').eq('orders.is_deleted', false);
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const map = {};
    data?.forEach((p) => {
      const m = (p.payment_method || 'CASH').toUpperCase();
      map[m] = (map[m] || 0) + Number(p.amount || 0);
    });

    const rows = Object.entries(map).map(([m, val]) => ({ method: m, total: val }));
    currentReportData = rows;
    currentReportColumns = [
      { label: 'Payment Method', key: 'method' },
      { label: 'Total Volume', key: 'total' }
    ];

    const chartSeries = rows.map(r => ({ label: r.method, value: r.total }));
    PieChart.render(chartTarget, chartSeries, { title: 'Payment Channel Breakdown', currency });

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Payment Method', key: 'method', render: (v) => `<strong>${v}</strong>` },
        { label: 'Total Volume', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderTaxesReport(target, chartTarget) {
    let query = supabase.from('orders').select('receipt_no, subtotal, tax_amount, total, created_at').gt('tax_amount', 0).eq('is_deleted', false);
    query = applyBaseOrderFilters(query);

    const { data: orders, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = orders || [];
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' },
      { label: 'Taxable Amount', key: 'subtotal' },
      { label: 'Tax Collected', key: 'tax_amount' },
      { label: 'Grand Total', key: 'total' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Taxable Amount', key: 'subtotal', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Tax Billed', key: 'tax_amount', render: (v) => `<span class="num-primary fw-semibold">${Number(v).toLocaleString()} ${currency}</span>` },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: orders || [],
    });
  }

  async function renderStoreChargesReport(target, chartTarget) {
    let query = supabase.from('store_charges').select('*');
    query = scoped(query);

    const { data: charges, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = charges || [];
    currentReportColumns = [
      { label: 'Charge Name', key: 'name' },
      { label: 'Rate Type', key: 'rate_type' },
      { label: 'Amount/Rate', key: 'amount' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Charge Name', key: 'name', render: (v) => `<strong>${v}</strong>` },
        { label: 'Type', key: 'rate_type', render: (v) => (v || '').toUpperCase() },
        { label: 'Value / Rate', key: 'amount', render: (v, r) => r.rate_type === 'percentage' ? `${v}%` : `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Active', key: 'is_active', render: (v) => v ? '<span class="badge badge-teal">ACTIVE</span>' : '<span class="badge">DISABLED</span>' },
      ],
      data: charges || [],
    });
  }

  async function renderProductWiseReceipts(target, chartTarget) {
    let query = supabase.from('order_items').select('product_name, quantity, unit_price, total, orders!inner(receipt_no, created_at, shop_id)').order('id', { ascending: false });
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Receipt #', key: 'orders' },
      { label: 'Product Name', key: 'product_name' },
      { label: 'Qty', key: 'quantity' },
      { label: 'Unit Price', key: 'unit_price' },
      { label: 'Line Total', key: 'total' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Receipt #', key: 'orders', render: (o) => `<strong>${o?.receipt_no}</strong>` },
        { label: 'Product Name', key: 'product_name' },
        { label: 'Qty', key: 'quantity' },
        { label: 'Unit Price', key: 'unit_price', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Line Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: data || [],
    });
  }

  async function renderSalesByTrends(target, chartTarget) {
    let query = supabase.from('orders').select('created_at, total').eq('order_status', 'completed');
    query = applyBaseOrderFilters(query);

    const { data: orders, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const hourly = new Array(24).fill(0);
    orders?.forEach((o) => {
      const h = new Date(o.created_at).getHours();
      hourly[h] += Number(o.total || 0);
    });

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
    // FIXED: Deleted by profiles relation
    let query = supabase.from('orders').select('*, deleted_by_user:profiles!orders_deleted_by_fkey(full_name, email)').eq('is_deleted', true).order('deleted_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('deleted_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('deleted_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Voided Receipt #', key: 'receipt_no' },
      { label: 'Amount', key: 'total' },
      { label: 'Reason', key: 'deleted_reason' },
      { label: 'Deleted At', key: 'deleted_at' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Voided Receipt #', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Amount Voided', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Reason', key: 'deleted_reason' },
        { label: 'Deleted At', key: 'deleted_at', render: (d) => d ? new Date(d).toLocaleString() : '-' },
      ],
      data: data || [],
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  async function renderOrderTypeWiseSales(target, chartTarget) {
    let query = supabase.from('orders').select('service_type, total').eq('order_status', 'completed');
    query = applyBaseOrderFilters(query);

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const map = {};
    data?.forEach((o) => {
      const type = (o.service_type || 'walk_in').toUpperCase();
      map[type] = (map[type] || 0) + Number(o.total || 0);
    });

    const rows = Object.entries(map).map(([type, total]) => ({ type, total }));
    currentReportData = rows;
    currentReportColumns = [
      { label: 'Order Type', key: 'type' },
      { label: 'Total Volume', key: 'total' }
    ];

    const chartSeries = rows.map(r => ({ label: r.type, value: r.total }));
    PieChart.render(chartTarget, chartSeries, { title: 'Order Channel Revenue Share', currency });

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Order Type Channel', key: 'type', render: (v) => `<strong>${v}</strong>` },
        { label: 'Total Sales Volume', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderProductWiseTax(target, chartTarget) {
    let query = supabase.from('order_items').select('product_name, tax_rate, total, orders!inner(shop_id, created_at, is_deleted)').eq('orders.is_deleted', false);
    query = query.eq('orders.shop_id', globalState.activeShopId || NIL_UUID);
    if (dateStart) query = query.gte('orders.created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('orders.created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const map = {};
    data?.forEach((i) => {
      const name = i.product_name;
      const taxBilled = (Number(i.total || 0) * Number(i.tax_rate || 0)) / 100;
      if (!map[name]) map[name] = { name, taxRate: i.tax_rate, totalTax: 0 };
      map[name].totalTax += taxBilled;
    });

    const rows = Object.values(map);
    currentReportData = rows;
    currentReportColumns = [
      { label: 'Product Name', key: 'name' },
      { label: 'Tax Rate', key: 'taxRate' },
      { label: 'Total Tax', key: 'totalTax' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Product Name', key: 'name', render: (v) => `<strong>${v}</strong>` },
        { label: 'Tax Rate', key: 'taxRate', render: (v) => `${v}%` },
        { label: 'Total Tax Generated', key: 'totalTax', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderManualReceipts(target, chartTarget) {
    let query = supabase.from('orders').select('*').eq('synced_from_offline', true);
    query = applyBaseOrderFilters(query);

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Receipt #', key: 'receipt_no' },
      { label: 'Total', key: 'total' },
      { label: 'Synced Date', key: 'created_at' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Manual Receipt #', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Synced At', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: data || [],
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  async function renderSalesByOrders(target, chartTarget) {
    await renderReceipts(target, chartTarget);
  }

  async function renderSalesByModifiers(target, chartTarget) {
    currentReportData = [];
    currentReportColumns = [];
    // There is no order <-> modifier linkage in the schema yet (order_items has no modifier
    // reference, and there's no order_item_modifiers table) - so this can't be computed from real
    // data. Say so plainly instead of implying zero modifier sales happened in the period.
    target.innerHTML = emptyState({
      icon: 'puzzle',
      title: 'Not available yet',
      text: 'Sales can\'t be broken down by modifier until orders record which modifiers were applied to each item - that link doesn\'t exist in the data yet.',
    });
  }

  async function renderAuxiliaryStaffSales(target, chartTarget) {
    // Sales attributed to the service staff who worked them (e.g. a stylist), separate from the
    // cashier who rang them up - recorded in staff_commission_logs, not on the order itself.
    let query = supabase.from('staff_commission_logs').select('staff_id, sale_amount, created_at');
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data: logs, error } = await query;
    if (error) {
      target.innerHTML = errorState(error.message);
      return;
    }

    const staffIds = [...new Set((logs || []).map((l) => l.staff_id).filter(Boolean))];
    let namesById = {};
    if (staffIds.length) {
      const { data: staff } = await supabase.from('store_staff').select('id, full_name').in('id', staffIds);
      namesById = Object.fromEntries((staff || []).map((s) => [s.id, s.full_name]));
    }

    const byStaff = {};
    (logs || []).forEach((l) => {
      const row = (byStaff[l.staff_id] ||= { staffId: l.staff_id, name: namesById[l.staff_id] || 'Unassigned', entries: 0, total: 0 });
      row.entries += 1;
      row.total += Number(l.sale_amount || 0);
    });
    const rows = Object.values(byStaff).sort((a, b) => b.total - a.total);

    currentReportData = rows;
    currentReportColumns = [
      { label: 'Staff', key: 'name' },
      { label: 'Receipts', key: 'entries' },
      { label: 'Attributed Sales', key: 'total' },
    ];

    PieChart.render(chartTarget, rows.map((r) => ({ label: r.name, value: r.total })), { title: 'Attributed Sales by Staff', currency });

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Staff', key: 'name', render: (v) => `<strong>${v}</strong>` },
        { label: 'Receipts', key: 'entries' },
        { label: 'Attributed Sales', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
      ],
      data: rows,
    });
  }

  async function renderEcommerceSales(target, chartTarget) {
    let query = supabase.from('orders').select('*').eq('service_type', 'delivery');
    query = applyBaseOrderFilters(query);

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Order #', key: 'receipt_no' },
      { label: 'Total', key: 'total' },
      { label: 'Date', key: 'created_at' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Order #', key: 'receipt_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Total', key: 'total', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: data || [],
      actionLabel: 'View',
      onAction: (a, id) => openReceiptDetail(id),
    });
  }

  // SUSPICIOUS AUDIT REPORTS
  async function renderProductWiseDeletedReceipts(target, chartTarget) {
    // FIXED: Explicit profile foreign key
    let query = supabase.from('deleted_order_items').select('*, removed_by_user:profiles!deleted_order_items_removed_by_fkey(full_name, email)').order('created_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Product Name', key: 'product_name' },
      { label: 'Qty', key: 'quantity' },
      { label: 'Staff', key: 'removed_by_user' },
      { label: 'Reason', key: 'reason' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Deleted Item', key: 'product_name', render: (p) => `<strong class="text-danger">${p}</strong>` },
        { label: 'Qty', key: 'quantity' },
        { label: 'Removed By', key: 'removed_by_user', render: (p) => p?.full_name || 'Staff' },
        { label: 'Reason', key: 'reason' },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: data || [],
    });
  }

  async function renderRefundAndCreditNotes(target, chartTarget) {
    let query = supabase.from('debtor_settlements').select('*, customers(name)').order('created_at', { ascending: false });
    query = scoped(query);
    if (dateStart) query = query.gte('created_at', startOfDayISO(dateStart));
    if (dateEnd) query = query.lte('created_at', endOfDayISO(dateEnd));

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Settlement #', key: 'settlement_no' },
      { label: 'Customer', key: 'customers' },
      { label: 'Credit Amount', key: 'amount' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Settlement #', key: 'settlement_no', render: (v) => `<strong>${v}</strong>` },
        { label: 'Customer', key: 'customers', render: (c) => c?.name || 'Customer' },
        { label: 'Credit Amount', key: 'amount', render: (v) => `${Number(v).toLocaleString()} ${currency}` },
        { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: data || [],
    });
  }

  async function renderDeletedProductsInOpenOrders(target, chartTarget) {
    // FIXED: Cashier profile relation
    let query = supabase.from('cart_discard_logs').select('*, cashier:profiles!cart_discard_logs_cashier_id_fkey(full_name, email)').order('created_at', { ascending: false });
    query = scoped(query);

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    currentReportData = data || [];
    currentReportColumns = [
      { label: 'Discarded Item', key: 'product_name' },
      { label: 'Qty', key: 'quantity' },
      { label: 'Unit Retail', key: 'unit_price' },
      { label: 'Cashier', key: 'cashier' },
      { label: 'Reason', key: 'reason' }
    ];

    renderDataTable({
      targetId: 'sales-table-content',
      columns: [
        { label: 'Discarded Item', key: 'product_name', render: (p) => `<strong class="text-danger">${p}</strong>` },
        { label: 'Qty Dropped', key: 'quantity' },
        { label: 'Unit Retail', key: 'unit_price', render: (u) => `${Number(u).toLocaleString()} ${currency}` },
        { label: 'Cashier', key: 'cashier', render: (c) => c?.full_name || 'Staff' },
        { label: 'Reason', key: 'reason' },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: data || [],
    });
  }

  // Modal Views

  // Initial View Load
  await loadView();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}