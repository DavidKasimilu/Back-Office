import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { Modal } from '../components/Modal.js';
import { scoped } from '../tenant.js';
import { listToolbar, pager, esc, qtyFmt, money, dayStartISO, dayEndISO } from '../components/DocPage.js';

export async function mount(container, _tab, _query, cleanHash) {   // the router passes (container, tab, query, route hash)
  const currency = globalState.preferences?.currency || 'KES';
  // each menu entry opens its own tab; entries without a dedicated tab open Valuation
  const TAB_BY_ROUTE = { '#inventory-history-report': 'movements', '#inventory-expiry-report': 'expiry' };
  let activeTab = TAB_BY_ROUTE[cleanHash] || 'valuation'; // 'valuation' | 'expiry' | 'reorder' | 'movements'
  let movementsToolbar = null;
  let unsubs = [];

  container.innerHTML = `
    <div class="tabs">
      <button class="tab active" data-report-tab="valuation">Valuation</button>
      <button class="tab" data-report-tab="expiry">Expiry</button>
      <button class="tab" data-report-tab="reorder">Low stock</button>
      <button class="tab" data-report-tab="movements">Movements</button>
      <div class="tabs-actions" id="report-actions"></div>
    </div>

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
      ${activeTab === 'expiry' ? '<button class="btn btn-primary" id="btn-add-batch"><i data-lucide="calendar-plus"></i> Add expiry batch</button>' : ''}`;
    document.getElementById('btn-print-report').onclick = () => window.print();
    const add = document.getElementById('btn-add-batch');
    if (add) add.onclick = () => openBatchModal();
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

  async function loadActiveReportTab() {
    const tableArea = document.getElementById('inventory-report-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState('Loading report…');
    renderActions();
    document.getElementById('inventory-kpis')?.classList.toggle('hidden', activeTab !== 'valuation');

    if (activeTab === 'valuation') {
      await renderValuationReport(tableArea);
    } else if (activeTab === 'expiry') {
      await renderExpiryReport(tableArea);
    } else if (activeTab === 'reorder') {
      await renderReorderReport(tableArea);
    } else if (activeTab === 'movements') {
      await renderMovementsReport(tableArea);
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
  };
}

function docStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
}
