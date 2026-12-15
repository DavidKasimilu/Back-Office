import { mountDateRangeFilter } from '../components/DateRangeFilter.js';
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { Modal } from '../components/Modal.js';
import { scoped } from '../tenant.js';
import { reportPie, groupSum } from '../components/SimplePie.js';
import { setStats, money2, int } from '../components/ReportStats.js';
import { listToolbar, pager, esc, qtyFmt, dayStartISO, dayEndISO } from '../components/DocPage.js';

export async function mount(container, _tab, _query, cleanHash) {   // the router passes (container, tab, query, route hash)
  const currency = globalState.preferences?.currency || 'KES';
  // Every Inventory > Reports nav entry maps to its own tab here, so each opens the right report.
  const TAB_BY_ROUTE = {
    '#inventory-history-report': 'history',
    '#inventory-expiry-report': 'expiry',
    '#inventory-valuation-report': 'valuation',
    '#inventory-summary-report': 'summary',
    '#backdate-inventory-report': 'backdated',
    '#supplier-credit-settlements-report': 'supplier-settlements',
  };
  let activeTab = TAB_BY_ROUTE[cleanHash] || 'valuation';
  let movementsToolbar = null;
  let settlementsToolbar = null;
  let unsubs = [];

  container.innerHTML = `
    <div class="tabs">
      <button class="tab active" data-report-tab="valuation">Valuation</button>
      <button class="tab" data-report-tab="summary">Summary</button>
      <button class="tab" data-report-tab="expiry">Expiry</button>
      <button class="tab" data-report-tab="reorder">Low stock</button>
      <button class="tab" data-report-tab="history">History</button>
      <button class="tab" data-report-tab="backdated">Backdated</button>
      <button class="tab" data-report-tab="supplier-settlements">Supplier credit settlements</button>
      <div class="tabs-actions" id="report-actions"></div>
    </div>

    <div id="inventory-stats"></div>
    <div id="inventory-pie"></div>

    <div class="chart-box table-card">
      <div class="kpi-strip hidden" id="inventory-kpis">
        <div class="kpi-card">
          <div class="kpi-label">Total asset cost</div>
          <div class="kpi-value" id="kpi-total-cost">0 ${currency}</div>
          <span class="kpi-meta">Capital locked in stock</span>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Total retail value</div>
          <div class="kpi-value num-primary" id="kpi-total-retail">0 ${currency}</div>
          <span class="kpi-meta">Expected revenue if sold</span>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Projected margin</div>
          <div class="kpi-value num-primary" id="kpi-total-margin">0 ${currency}</div>
          <span class="kpi-meta" id="kpi-margin-pct"></span>
        </div>
      </div>
      <div id="inventory-report-table-content"></div>
    </div>
  `;

  // actions that belong to the selected tab sit beside the tabs
  function renderActions() {
    const area = document.getElementById('report-actions');
    if (!area) return;
    area.innerHTML = `
      <button class="btn btn-outline" id="btn-print-report"><i data-lucide="printer"></i> Print</button>
      ${activeTab === 'expiry' ? '<button class="btn btn-primary" id="btn-add-batch"><i data-lucide="calendar-plus"></i> Add expiry batch</button>' : ''}
      ${activeTab === 'supplier-settlements' ? '<button class="btn btn-primary" id="btn-goto-supplier-credit"><i data-lucide="credit-card"></i> Record a payment</button>' : ''}`;
    document.getElementById('btn-print-report').onclick = () => window.print();
    const add = document.getElementById('btn-add-batch');
    if (add) add.onclick = () => openBatchModal();
    const gotoCredit = document.getElementById('btn-goto-supplier-credit');
    if (gotoCredit) gotoCredit.onclick = () => { window.location.hash = '#supplier-credit-management'; };
  }

  // Bind tab switching
  container.querySelectorAll('[data-report-tab]').forEach((btn) => {
    btn.onclick = () => {
      container.querySelectorAll('[data-report-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeTab = btn.dataset.reportTab;
      loadActiveReportTab();
    };
  });

  const pie = (title, items) => reportPie(document.getElementById('inventory-pie'), title, items);
  const stats = (items) => setStats(document.getElementById('inventory-stats'), items);
  const total = (rows, fn) => (rows || []).reduce((t, r) => t + (Number(fn(r)) || 0), 0);

  async function loadActiveReportTab() {
    const tableArea = document.getElementById('inventory-report-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState('Loading report…');
    document.getElementById('inventory-pie').innerHTML = '';
    stats([]);
    renderActions();
    document.getElementById('inventory-kpis')?.classList.toggle('hidden', !['valuation', 'summary'].includes(activeTab));

    if (activeTab === 'valuation') {
      await renderValuationReport(tableArea);
    } else if (activeTab === 'summary') {
      await renderSummaryReport(tableArea);
    } else if (activeTab === 'expiry') {
      await renderExpiryReport(tableArea);
    } else if (activeTab === 'reorder') {
      await renderReorderReport(tableArea);
    } else if (activeTab === 'history') {
      await renderMovementsReport(tableArea);
    } else if (activeTab === 'backdated') {
      await renderBackdatedReport(tableArea);
    } else if (activeTab === 'supplier-settlements') {
      await renderSupplierSettlementsReport(tableArea);
    }

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // =========================================================================
  // 1. Valuation Report
  // =========================================================================
  async function renderValuationReport(target) {
    let query = supabase
      .from('inventory')
      .select('quantity_on_hand, min_stock_level, products(id, name, barcode, retail_price, cost_price, categories(name))')
      .eq('shop_id', globalState.activeShopId);

    const { data: items, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    let grandRetail = 0;
    let grandCost = 0;

    const reportData = (items || []).map((i) => {
      const qty = Number(i.quantity_on_hand || 0);
      const retailPrice = Number(i.products?.retail_price || 0);
      const costPrice = Number(i.products?.cost_price || 0);

      const totalRetail = qty * retailPrice;
      const totalCost = qty * costPrice;

      grandRetail += totalRetail;
      grandCost += totalCost;

      return {
        product_name: i.products?.name || 'Item',
        category: i.products?.categories?.name || 'General',
        qty: qty,
        retail_price: retailPrice,
        cost_price: costPrice,
        total_retail: totalRetail,
        total_cost: totalCost,
        potential_profit: totalRetail - totalCost,
        margin_pct: totalRetail > 0 ? Math.round(((totalRetail - totalCost) / totalRetail) * 100) : 0,
      };
    });

    // Update KPI Header Cards
    const kpiRetail = document.getElementById('kpi-total-retail');
    const kpiCost = document.getElementById('kpi-total-cost');
    const kpiMargin = document.getElementById('kpi-total-margin');

    if (kpiRetail) kpiRetail.textContent = `${grandRetail.toLocaleString()} ${currency}`;
    if (kpiCost) kpiCost.textContent = `${grandCost.toLocaleString()} ${currency}`;
    if (kpiMargin) kpiMargin.textContent = `${(grandRetail - grandCost).toLocaleString()} ${currency}`;
    const kpiPct = document.getElementById('kpi-margin-pct');
    if (kpiPct) kpiPct.textContent = `Estimated margin: ${grandRetail > 0 ? Math.round(((grandRetail - grandCost) / grandRetail) * 100) : 0}%`;

    pie('Stock sales value by category', groupSum(reportData, (r) => r.category, (r) => r.total_retail));

    renderDataTable({
      targetId: 'inventory-report-table-content',
      columns: [
        { label: 'Product Name', key: 'product_name', render: (val) => `<strong>${val}</strong>` },
        { label: 'Category', key: 'category' },
        { label: 'Stock On Hand', key: 'qty', render: (q) => `<strong>${q}</strong>` },
        { label: 'Unit Retail Price', key: 'retail_price', render: (v) => `${v.toLocaleString()} ${currency}` },
        { label: 'Unit Cost Price', key: 'cost_price', render: (v) => `${v.toLocaleString()} ${currency}` },
        { label: 'Total Asset Cost', key: 'total_cost', render: (v) => `<strong>${v.toLocaleString()} ${currency}</strong>` },
        { label: 'Total Sales Value', key: 'total_retail', render: (v) => `<strong class="num-primary">${v.toLocaleString()} ${currency}</strong>` },
        {
          label: 'Potential Margin',
          key: 'potential_profit',
          render: (m, row) => `<span class="${m < 0 ? 'num-danger' : 'num-primary'} fw-semibold">${m > 0 ? '+' : ''}${m.toLocaleString()} ${currency} (${row.margin_pct}%)</span>`,
        },
      ],
      data: reportData,
    });
  }

  // =========================================================================
  // 1b. Summary - the same stock, rolled up by category (Valuation is per-product)
  // =========================================================================
  async function renderSummaryReport(target) {
    let query = supabase
      .from('inventory')
      .select('quantity_on_hand, products(retail_price, cost_price, categories(name))')
      .eq('shop_id', globalState.activeShopId);

    const { data: items, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    let grandRetail = 0;
    let grandCost = 0;
    const byCategory = {};
    (items || []).forEach((i) => {
      const qty = Number(i.quantity_on_hand || 0);
      const retail = qty * Number(i.products?.retail_price || 0);
      const cost = qty * Number(i.products?.cost_price || 0);
      const cat = i.products?.categories?.name || 'Uncategorized';
      const row = (byCategory[cat] ||= { category: cat, sku_count: 0, qty: 0, total_cost: 0, total_retail: 0 });
      row.sku_count += 1;
      row.qty += qty;
      row.total_cost += cost;
      row.total_retail += retail;
      grandRetail += retail;
      grandCost += cost;
    });
    const rows = Object.values(byCategory)
      .map((r) => ({ ...r, potential_profit: r.total_retail - r.total_cost, margin_pct: r.total_retail > 0 ? Math.round(((r.total_retail - r.total_cost) / r.total_retail) * 100) : 0 }))
      .sort((a, b) => b.total_retail - a.total_retail);

    const kpiRetail = document.getElementById('kpi-total-retail');
    const kpiCost = document.getElementById('kpi-total-cost');
    const kpiMargin = document.getElementById('kpi-total-margin');
    if (kpiRetail) kpiRetail.textContent = `${grandRetail.toLocaleString()} ${currency}`;
    if (kpiCost) kpiCost.textContent = `${grandCost.toLocaleString()} ${currency}`;
    if (kpiMargin) kpiMargin.textContent = `${(grandRetail - grandCost).toLocaleString()} ${currency}`;
    const kpiPct = document.getElementById('kpi-margin-pct');
    if (kpiPct) kpiPct.textContent = `Estimated margin: ${grandRetail > 0 ? Math.round(((grandRetail - grandCost) / grandRetail) * 100) : 0}%`;

    pie('Stock sales value by category', rows.map((r) => ({ label: r.category, value: r.total_retail })));

    renderDataTable({
      targetId: 'inventory-report-table-content',
      showDefaultAction: false,
      columns: [
        { label: 'Category', key: 'category', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'SKUs', key: 'sku_count' },
        { label: 'Stock On Hand', key: 'qty' },
        { label: 'Total Asset Cost', key: 'total_cost', render: (v) => `${v.toLocaleString()} ${currency}` },
        { label: 'Total Sales Value', key: 'total_retail', render: (v) => `<strong class="num-primary">${v.toLocaleString()} ${currency}</strong>` },
        {
          label: 'Potential Margin', key: 'potential_profit',
          render: (m, row) => `<span class="${m < 0 ? 'num-danger' : 'num-primary'} fw-semibold">${m > 0 ? '+' : ''}${m.toLocaleString()} ${currency} (${row.margin_pct}%)</span>`,
        },
      ],
      data: rows,
    });
  }

  // =========================================================================
  // 2. Low Stock Alerts & Reorder Report
  // =========================================================================
  async function renderReorderReport(target) {
    let query = supabase
      .from('inventory')
      .select('quantity_on_hand, min_stock_level, products(name, barcode, cost_price, suppliers(name))')
      .eq('shop_id', globalState.activeShopId);

    const { data: items, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    const reorderData = (items || [])
      .filter((i) => Number(i.quantity_on_hand || 0) <= Number(i.min_stock_level || 5))
      .map((i) => {
        const qty = Number(i.quantity_on_hand || 0);
        const minLevel = Number(i.min_stock_level || 5);
        const reorderQty = Math.max(10, minLevel * 2 - qty);

        return {
          product_name: i.products?.name || 'Item',
          supplier: i.products?.suppliers?.name || 'General Supplier',
          qty: qty,
          min_level: minLevel,
          suggested_reorder: reorderQty,
          est_reorder_cost: reorderQty * Number(i.products?.cost_price || 0),
        };
      });

    pie('Estimated reorder cost by supplier', groupSum(reorderData, (r) => r.supplier, (r) => r.est_reorder_cost));
    stats([
      { label: 'Items to reorder', value: int(reorderData.length), tone: 'orange' },
      { label: 'Suggested reorder quantity', value: int(total(reorderData, (r) => r.suggested_reorder)), tone: 'slate' },
      { label: 'Estimated reorder cost', value: money2(total(reorderData, (r) => r.est_reorder_cost)), tone: 'pink' },
    ]);

    renderDataTable({
      targetId: 'inventory-report-table-content',
      columns: [
        { label: 'Low Stock Item', key: 'product_name', render: (val) => `<strong>${val}</strong>` },
        { label: 'Supplier', key: 'supplier' },
        { 
          label: 'Current Stock', 
          key: 'qty', 
          render: (q) => `<span class="badge text-danger" style="font-weight:bold;">${q} units</span>` 
        },
        { label: 'Threshold Level', key: 'min_level', render: (m) => `${m} units` },
        { label: 'Suggested Order Qty', key: 'suggested_reorder', render: (r) => `<strong style="color:var(--teal-600);">+${r} units</strong>` },
        { label: 'Est. Order Cost', key: 'est_reorder_cost', render: (c) => `<strong>${c.toLocaleString()} ${currency}</strong>` },
      ],
      data: reorderData,
    });
  }

  // =========================================================================
  // 3. Stock Movement Logs
  // =========================================================================
  const MOVE_TYPES = {
    sale: 'Sale', purchase: 'Goods received (GRN)', purchase_cancel: 'GRN cancelled',
    purchase_return: 'Returned to supplier', purchase_return_cancel: 'Return cancelled',
    adjustment_addition: 'Adjustment: addition', adjustment_deduction: 'Adjustment: deduction',
    adjustment_damage: 'Adjustment: damage', adjustment_loss: 'Adjustment: loss / theft',
    transfer_out: 'Transfer sent', transfer_in: 'Transfer received', transfer_shortfall_return: 'Transfer shortfall returned',
    transfer_cancel_return: 'Transfer cancelled (returned)', count_adjustment: 'Stock count',
  };
  // older rows written before the ledger was introduced use other names / unsigned numbers
  const LEGACY = { GRN: 'Goods received (old)', SA_DAMAGE: 'Damage (old)', SA_LOSS: 'Loss (old)', SA_ADDITION: 'Addition (old)', SA_DEDUCTION: 'Deduction (old)', SA_COUNT: 'Count (old)' };
  const signed = (r) => (['SA_DAMAGE', 'SA_LOSS', 'SA_DEDUCTION'].includes(r.transaction_type) ? -Math.abs(Number(r.quantity)) : Number(r.quantity));

  async function renderMovementsReport(target) {
    if (movementsToolbar) { movementsToolbar.destroy(); movementsToolbar = null; }
    const shop = globalState.activeShopId;
    target.innerHTML = `<div id="mv-toolbar"></div><div class="table-wrap"><div id="mv-table"></div></div><div id="mv-pager"></div>`;
    let page = 0;
    const PAGE = 50;
    movementsToolbar = listToolbar(target.querySelector('#mv-toolbar'), {
      searchPlaceholder: 'Product name',
      selects: [{ key: 'type', label: 'Movement', options: [['', 'All movements'], ...Object.entries(MOVE_TYPES)] }],
      onChange: () => { page = 0; load(); },
    });

    async function load() {
      const f = movementsToolbar.getValues();
      const tableEl = target.querySelector('#mv-table');
      tableEl.innerHTML = loadingState(`Loading...`);
      let ids = null;
      if (f.search) {
        const t = f.search.replace(/[%,()*]/g, ' ').trim();
        const { data: ps } = await supabase.from('products').select('id').eq('shop_id', shop).ilike('name', `%${t}%`).limit(300);
        ids = (ps || []).map((p) => p.id);
      }
      let q = supabase.from('inventory_transactions').select('*', { count: 'exact' }).eq('shop_id', shop).order('created_at', { ascending: false });
      if (ids) q = q.in('product_id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
      if (f.type) q = q.eq('transaction_type', f.type);
      if (f.from) q = q.gte('created_at', dayStartISO(f.from));
      if (f.to) q = q.lte('created_at', dayEndISO(f.to));
      q = q.range(page * PAGE, page * PAGE + PAGE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }

      const pIds = [...new Set((rows || []).map((r) => r.product_id))];
      const uIds = [...new Set((rows || []).map((r) => r.created_by).filter(Boolean))];
      const [{ data: prods }, { data: users }] = await Promise.all([
        pIds.length ? supabase.from('products').select('id, name').in('id', pIds) : { data: [] },
        uIds.length ? supabase.from('profiles').select('id, full_name').in('id', uIds) : { data: [] },
      ]);
      const pName = new Map((prods || []).map((p) => [p.id, p.name]));
      const uName = new Map((users || []).map((u) => [u.id, u.full_name]));

      stats([
        { label: 'Total movements', value: int(count ?? (rows || []).length), tone: 'slate' },
        { label: 'Products on this page', value: int(pIds.length), tone: 'green' },
        { label: 'Movement types on this page', value: int(new Set((rows || []).map((r) => r.transaction_type)).size), tone: 'pink' },
      ]);
      pie('Movements by type (this page)', groupSum(rows, (r) => MOVE_TYPES[r.transaction_type] || LEGACY[r.transaction_type] || r.transaction_type || 'Other', () => 1));

      renderDataTable({
        targetId: 'mv-table',
        showDefaultAction: false,
        columns: [
          { label: 'Date', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
          { label: 'Product', key: 'product_id', render: (pid) => `<strong>${esc(pName.get(pid) || 'Product')}</strong>` },
          { label: 'Movement', key: 'transaction_type', render: (t) => esc(MOVE_TYPES[t] || LEGACY[t] || t || '-') },
          { label: 'Change', key: 'quantity', align: 'right', render: (_, r) => { const v = signed(r); return `<strong style="color:${v >= 0 ? 'var(--teal-600)' : 'var(--color-danger)'};">${v > 0 ? '+' : ''}${qtyFmt(v)}</strong>`; } },
          { label: 'Stock after', key: 'balance_after', align: 'right', render: (b) => (b == null ? '-' : qtyFmt(b)) },
          { label: 'Document', key: 'reference', render: (r) => esc(r || '-') },
          { label: 'By', key: 'created_by', render: (u) => esc(uName.get(u) || '-') },
        ],
        data: rows || [],
      });
      pager(target.querySelector('#mv-pager'), { page, pageSize: PAGE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  // =========================================================================
  // 3b. Backdated stock - what was on hand at the end of a past day, reconstructed from the
  // inventory ledger (each movement's own balance_after is a running total, so the last movement
  // at or before that day's end is that day's closing stock - no movements yet means 0 on hand).
  // =========================================================================
  async function renderBackdatedReport(target) {
    const shop = globalState.activeShopId;
    const today = new Date().toISOString().slice(0, 10);
    target.innerHTML = `
      <div class="doc-toolbar">
        <div class="form-group"><label>As of date</label><div id="bd-picker"></div><input type="hidden" id="bd-date" value="${esc(today)}" /></div>
        <button type="button" class="btn btn-primary btn-sm" id="bd-run">Run</button>
      </div>
      <div id="bd-table"></div>
    `;

    async function run() {
      const asOf = target.querySelector('#bd-date').value;
      const tableEl = target.querySelector('#bd-table');
      if (!asOf) return;
      tableEl.innerHTML = loadingState('Reconstructing stock levels...');

      const cutoff = dayEndISO(asOf);
      const { data: products, error: pErr } = await supabase.from('products').select('id, name').eq('shop_id', shop).is('deleted_at', null).order('name').limit(500);
      if (pErr) { tableEl.innerHTML = errorState(pErr.message); return; }

      // The last ledger row at/before the cutoff, per product - one query per product keeps this
      // correct without needing a window function the client can't express through PostgREST.
      const results = await Promise.all((products || []).map(async (p) => {
        const { data } = await supabase.from('inventory_transactions')
          .select('balance_after').eq('shop_id', shop).eq('product_id', p.id)
          .lte('created_at', cutoff).order('created_at', { ascending: false }).limit(1).maybeSingle();
        return { product_name: p.name, stock_as_of: data ? Number(data.balance_after || 0) : 0, has_history: !!data };
      }));

      const withHistory = results.filter((r) => r.has_history);
      stats([
        { label: 'Products with history', value: int(withHistory.length), tone: 'green' },
        { label: 'Total stock on hand', value: int(total(withHistory, (r) => r.stock_as_of)), tone: 'slate' },
        { label: 'Products without history', value: int(results.length - withHistory.length), tone: 'orange' },
      ]);
      pie('Stock on hand by product', results.filter((r) => r.has_history).map((r) => ({ label: r.product_name, value: r.stock_as_of })));

      renderDataTable({
        targetId: 'bd-table',
        showDefaultAction: false,
        columns: [
          { label: 'Product', key: 'product_name', render: (v) => `<strong>${esc(v)}</strong>` },
          {
            label: `Stock as of ${esc(asOf)}`, key: 'stock_as_of', align: 'right',
            render: (v, row) => (row.has_history ? `<strong>${qtyFmt(v)}</strong>` : '<span class="text-muted">No movement by this date</span>'),
          },
        ],
        data: results.filter((r) => r.has_history).sort((a, b) => a.product_name.localeCompare(b.product_name)),
      });
      if ((products || []).length >= 500) tableEl.insertAdjacentHTML('beforeend', '<p class="shift-sub pt-2">Showing the first 500 products.</p>');
    }

    // the shared calendar (not the phone's own date input); a single day, so the end of the picked range is used
    target._asOf?.destroy();
    target._asOf = mountDateRangeFilter(target.querySelector('#bd-picker'), {
      initial: { start: today, end: today }, variant: 'field',
      onChange: (r) => { target.querySelector('#bd-date').value = r.end; },
    });
    target.querySelector('#bd-run').onclick = run;
    await run();
  }

  // =========================================================================
  // 3c. Supplier credit settlements - payments made against what the shop owes its suppliers
  // =========================================================================
  async function renderSupplierSettlementsReport(target) {
    if (settlementsToolbar) { settlementsToolbar.destroy(); settlementsToolbar = null; }
    target.innerHTML = `<div id="sc-toolbar"></div><div id="sc-table"></div>`;

    settlementsToolbar = listToolbar(target.querySelector('#sc-toolbar'), {
      searchPlaceholder: 'Supplier name',
      onChange: () => load(),
    });

    async function load() {
      const f = settlementsToolbar.getValues();
      const tableEl = target.querySelector('#sc-table');
      tableEl.innerHTML = loadingState('Loading...');

      let query = supabase.from('supplier_credit_settlements')
        .select('*, suppliers!inner(name), profiles(full_name)')
        .order('created_at', { ascending: false });
      query = scoped(query);
      if (f.search) query = query.ilike('suppliers.name', `%${f.search.replace(/[%,()*]/g, ' ').trim()}%`);
      if (f.from) query = query.gte('created_at', dayStartISO(f.from));
      if (f.to) query = query.lte('created_at', dayEndISO(f.to));

      const { data: settlements, error } = await query;
      if (error) { tableEl.innerHTML = errorState(error.message); return; }

      stats([
        { label: 'Total settlements', value: int((settlements || []).length), tone: 'green' },
        { label: 'Total amount paid', value: money2(total(settlements, (r) => r.amount_paid)), tone: 'slate' },
        { label: 'Suppliers', value: int(new Set((settlements || []).map((r) => r.suppliers?.name)).size), tone: 'pink' },
      ]);
      pie('Amount paid by supplier', groupSum(settlements, (r) => r.suppliers?.name || 'Supplier', (r) => r.amount_paid));

      renderDataTable({
        targetId: 'sc-table',
        showDefaultAction: false,
        columns: [
          { label: 'Supplier', key: 'suppliers', render: (s) => `<strong>${esc(s?.name || 'Supplier')}</strong>` },
          { label: 'Amount Paid', key: 'amount_paid', render: (v) => `<span class="fw-bold num-primary">${Number(v).toLocaleString()} ${currency}</span>` },
          { label: 'Payment Channel', key: 'payment_method', render: (m) => `<span class="badge">${esc((m || 'bank_transfer').toUpperCase())}</span>` },
          { label: 'Reference Code', key: 'reference_no', render: (ref) => (ref ? `<code>${esc(ref)}</code>` : '-') },
          { label: 'Paid By', key: 'profiles', render: (p) => esc(p?.full_name || 'Staff') },
          { label: 'Date Paid', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
        ],
        data: settlements || [],
      });
    }
    await load();
  }

  // =========================================================================
  // 4. Expiry tracking (moved here from Available inventory)
  // =========================================================================
  async function renderExpiryReport(target) {
    let query = supabase.from('inventory_batches').select('*, products(name), suppliers(name)').order('expiry_date');
    query = scoped(query);

    const { data: batches, error } = await query;
    if (error) {
      target.innerHTML = errorState(error.message);
      return;
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const daysLeftOf = (b) => Math.ceil((new Date(b.expiry_date) - today) / 86400000);
    stats([
      { label: 'Total batches', value: int((batches || []).length), tone: 'slate' },
      { label: 'Expired', value: int((batches || []).filter((b) => daysLeftOf(b) < 0).length), tone: 'pink' },
      { label: 'Expiring within 7 days', value: int((batches || []).filter((b) => { const d = daysLeftOf(b); return d >= 0 && d <= 7; }).length), tone: 'orange' },
    ]);
    pie('Batches by expiry status', groupSum(batches, (b) => { const d = daysLeftOf(b); return d < 0 ? 'Expired' : d <= 7 ? 'Expiring within 7 days' : 'In date'; }, () => 1));

    renderDataTable({
      targetId: 'inventory-report-table-content',
      showDefaultAction: false,
      columns: [
        { label: 'Product Name', key: 'products', render: (p) => `<strong>${esc(p?.name || 'Batch')}</strong>` },
        { label: 'Batch #', key: 'batch_number', render: (b) => `<code>${esc(b)}</code>` },
        { label: 'Supplier', key: 'suppliers', render: (s) => esc(s?.name || 'Direct procurement') },
        { label: 'Received', key: 'quantity_received' },
        { label: 'Remaining', key: 'quantity_remaining', render: (q) => `<strong>${q}</strong>` },
        {
          label: 'Expiration Status',
          key: 'expiry_date',
          render: (exp) => {
            const daysLeft = Math.ceil((new Date(exp) - today) / (1000 * 60 * 60 * 24));
            if (daysLeft < 0) return `<span class="badge badge-danger">EXPIRED (${Math.abs(daysLeft)}d ago)</span>`;
            if (daysLeft <= 7) return `<span class="badge badge-warning">URGENT: ${daysLeft}d left (${esc(exp)})</span>`;
            return `<span class="badge badge-teal">${esc(exp)} (${daysLeft}d remaining)</span>`;
          },
        },
      ],
      data: batches || [],
    });
  }

  function openBatchModal() {
    let pQuery = supabase.from('products').select('id, name');
    let sQuery = supabase.from('suppliers').select('id, name');
    pQuery = scoped(pQuery);
    sQuery = scoped(sQuery);

    Promise.all([pQuery, sQuery]).then(([{ data: prods }, { data: supps }]) => {
      const prodOpts = (prods || []).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
      const suppOpts = '<option value="">-- Optional supplier --</option>' + (supps || []).map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');

      Modal.open({
        title: 'Add expiry batch',
        content: `
          <form id="form-batch-save">
            <div class="form-group">
              <label>Product</label>
              <select name="product_id" required>${prodOpts}</select>
            </div>
            <div class="form-grid">
              <div class="form-group">
                <label>Batch / lot #</label>
                <input type="text" name="batch_number" required value="BATCH-${docStamp()}" />
              </div>
              <div class="form-group">
                <label>Quantity received</label>
                <input type="number" step="1" min="1" name="quantity_received" value="10" required />
              </div>
              <div class="form-group">
                <label>Expiry date</label>
                <input type="date" name="expiry_date" required />
              </div>
              <div class="form-group">
                <label>Supplier</label>
                <select name="supplier_id">${suppOpts}</select>
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-block mt-2">Save</button>
          </form>
        `,
        onSubmit: async (fd) => {
          const qty = parseFloat(fd.quantity_received) || 0;
          const { error } = await supabase.from('inventory_batches').insert([{
            shop_id: globalState.activeShopId,
            product_id: fd.product_id,
            batch_number: fd.batch_number,
            quantity_received: qty,
            quantity_remaining: qty,
            expiry_date: fd.expiry_date,
            supplier_id: fd.supplier_id || null,
          }]);
          if (error) {
            Toast.error(error.message);
            return false;
          }
          Toast.success('Expiry batch saved.');
          await loadActiveReportTab();
        },
      });
    });
  }

  container.querySelectorAll('[data-report-tab]').forEach((b) => b.classList.toggle('active', b.dataset.reportTab === activeTab));
  await loadActiveReportTab();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
    if (movementsToolbar) movementsToolbar.destroy();
    if (settlementsToolbar) settlementsToolbar.destroy();
  };
}

function docStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
}
