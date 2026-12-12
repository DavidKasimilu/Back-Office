// Sales > Reports > Sales by product: filters, headline totals, the top 5 items with a chart, and the full
// product table below. Opened through salesReports.js for the "sales-by-product" tab.
// Starts on the 1st of this month up to today.
//
// Per product:  gross sale = all lines sold (refunded ones included)      refunds = lines of refunded receipts
//               discounts  = the receipt's discount shared out by line value
//               net sales  = gross - refunds - discounts                  cost = cost of what was not refunded
//               gross profit = net sales - cost                           margin = gross profit / net sales
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { createReportTable } from '../components/ReportTable.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { mountFilterSelect } from '../components/FilterSelect.js';
import { mountChart, fmt2 } from '../components/DashCharts.js';
import { renderPie } from '../components/SimplePie.js';
import { esc, ymd, fetchAll } from '../components/format.js';

const personName = (p) => p?.full_name || p?.email || 'Staff';
const num = (v) => Number(v) || 0;

const STATS = [
  { key: 'gross', label: 'Total product gross sale', tone: 'slate' },
  { key: 'net', label: 'Total product net sale', tone: 'orange' },
  { key: 'cost', label: 'Total product cost', tone: 'pink' },
  { key: 'profit', label: 'Total product profit', tone: 'slate' },
];
const CHART_TYPES = [{ value: 'pie', label: 'Pie' }, { value: 'bar', label: 'Bar' }];
const m2 = (n) => fmt2(n);
const COLUMNS = [
  { key: 'name', label: 'Product name', text: (r) => r.name },
  { key: 'code', label: 'Product code', text: (r) => r.code },
  { key: 'category', label: 'Product category', text: (r) => r.category },
  { key: 'sub', label: 'Sub category', text: () => '' },
  { key: 'qty', label: 'Qty', align: 'right', text: (r) => String(r.qty) },
  { key: 'refQty', label: 'Refunded qty', align: 'right', hidden: true, text: (r) => String(r.refQty) },
  { key: 'gross', label: 'Product gross sale', align: 'right', text: (r) => m2(r.gross) },
  { key: 'refunds', label: 'Refunds', align: 'right', text: (r) => m2(r.refunds) },
  { key: 'discounts', label: 'Discounts', align: 'right', text: (r) => m2(r.discounts) },
  { key: 'net', label: 'Product net sales', align: 'right', text: (r) => m2(r.net) },
  { key: 'cost', label: 'Product cost', align: 'right', text: (r) => m2(r.cost) },
  { key: 'profit', label: 'Product gross profit', align: 'right', text: (r) => m2(r.profit) },
  { key: 'margin', label: 'Profit margin %', align: 'right', text: (r) => m2(r.margin) },
];

export async function mountSalesByProduct(container) {
  const now = new Date();
  const today = ymd(now);
  const monthStart = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
  let alive = true;
  let seq = 0;
  let lines = [];                          // order lines loaded for the period / customer / cashier
  let rows = [];                           // one row per product after the time and category filters
  let chartType = 'pie';

  const staff = new Map();
  const [custRes, staffRes, catRes] = await Promise.all([
    scoped(supabase.from('customers').select('id, name, phone')).order('name'),
    scoped(supabase.from('profiles').select('id, full_name, email')).order('full_name'),
    scoped(supabase.from('categories').select('id, name').or('is_deleted.eq.false,is_deleted.is.null').is('deleted_at', null).order('name')),
  ]);
  (staffRes.data || []).forEach((p) => staff.set(p.id, personName(p)));
  if (!alive) return () => {};

  container.innerHTML = `
    <div data-filters></div>
    <section class="dash-card rcpt-stats" aria-label="Product totals">
      ${STATS.map((t) => `
        <div class="rs-item">
          <span class="rs-icon rs-${t.tone}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text">
            <div class="rs-label">${t.label}</div>
            <div class="rs-value" data-stat="${t.key}"><span class="sk sk-line"></span></div>
          </div>
        </div>`).join('')}
    </section>
    <div class="sbp-grid">
      <section class="dash-card sbp-top" aria-label="Top 5 items">
        <div class="sbp-top-head"><span>Top 5 items</span><span>Net sales</span></div>
        <div data-top></div>
      </section>
      <section class="dash-card sbp-chart" aria-label="Net sales by product">
        <div class="rc-head"><div class="rf-field rc-sel" data-chart-type></div></div>
        <div data-pie></div>
        <div data-bars hidden></div>
      </section>
    </div>
    <div data-list></div>`;
  const q = (s) => container.querySelector(s);

  const filters = mountReportFilters(q('[data-filters]'), {
    from: monthStart, to: today, customers: custRes.data || [], cashiers: [...staff].map(([id, name]) => ({ id, name })),
    categories: catRes.data || [],
    onChange: (state, kind) => { if (kind === 'server') load(); else compute(); },
  });

  const typeSel = mountFilterSelect(q('[data-chart-type]'), {
    options: CHART_TYPES, value: chartType, label: 'Chart type',
    onChange: (v) => { chartType = v; paintChart(); },
  });
  const bars = mountChart(q('[data-bars]'), 'bar');

  const table = createReportTable(q('[data-list]'), {
    id: 'sales-by-product', columns: COLUMNS, exportName: 'sales_by_product', exportTitle: 'Sales by product',
    onRefresh: () => load(),
  });

  // ---- numbers ---------------------------------------------------------------------------------------
  function compute() {
    const { win, categoryId } = filters.state();
    const map = new Map();
    lines.forEach((l) => {
      const h = new Date(l.orders.created_at).getHours();
      if (h < win.from || h > win.to) return;
      const catId = l.products?.category_id || null;
      if (categoryId !== 'ALL' && catId !== categoryId) return;
      const key = l.product_id || l.product_name;
      const r = map.get(key) || {
        id: String(key), name: l.product_name, code: l.products?.sku || l.products?.barcode || '-',
        category: l.products?.categories?.name || '-', qty: 0, refQty: 0, gross: 0, refunds: 0, discounts: 0, cost: 0,
      };
      const total = num(l.total);
      const orderBase = num(l.orders.subtotal);
      const refunded = l.orders.order_status === 'refunded';
      r.qty += num(l.quantity);
      r.gross += total;
      if (refunded) { r.refQty += num(l.quantity); r.refunds += total; }
      else r.cost += num(l.cost_price) * num(l.quantity);
      if (orderBase > 0) r.discounts += (num(l.orders.discount_amount) * total) / orderBase;
      map.set(key, r);
    });
    rows = [...map.values()].map((r) => {
      const net = r.gross - r.refunds - r.discounts;
      const profit = net - r.cost;
      return { ...r, net, profit, margin: net > 0 ? (profit / net) * 100 : 0 };
    }).sort((a, b) => b.net - a.net);
    paint();
  }

  function paint() {
    const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
    const vals = { gross: m2(sum('gross')), net: m2(sum('net')), cost: m2(sum('cost')), profit: m2(sum('profit')) };
    STATS.forEach((t) => { q(`[data-stat="${t.key}"]`).textContent = vals[t.key]; });

    const top = rows.filter((r) => r.net > 0).slice(0, 5);
    q('[data-top]').innerHTML = top.length
      ? top.map((r) => `<div class="sbp-row"><span>${esc(r.name)}</span><strong>${m2(r.net)}</strong></div>`).join('')
      : '<div class="st-empty">No data to display</div>';
    paintChart();
    table.setRows(rows);
  }

  function paintChart() {
    const top = rows.filter((r) => r.net > 0).slice(0, 5);
    q('[data-pie]').hidden = chartType !== 'pie';
    q('[data-bars]').hidden = chartType !== 'bar';
    if (chartType === 'pie') { renderPie(q('[data-pie]'), top.map((r) => ({ label: r.name, value: r.net }))); return; }
    if (!top.length) { q('[data-bars]').innerHTML = '<div class="chart-empty"><p>No data to display.</p></div>'; return; }
    bars.set({
      label: 'Net sales by product',
      categories: top.map((r) => ({ label: r.name, title: r.name })),
      series: [{ key: 'receipts', name: 'Net sales', values: top.map((r) => r.net) }],
      yTitle: 'Net sales',
    });
  }

  // ---- data ------------------------------------------------------------------------------------------
  async function load() {
    const mine = ++seq;                    // a slower, older request must never overwrite a newer filter choice
    const st = filters.state();
    table.setLoading('Loading products...');
    const { data, error } = await fetchAll(() => {
      let query = supabase.from('order_items')
        .select('id, product_id, product_name, quantity, total, cost_price, products(sku, barcode, category_id, categories(name)), orders!inner(shop_id, created_at, customer_id, cashier_id, is_deleted, order_status, discount_amount, subtotal)')
        .eq('orders.is_deleted', false)
        .in('orders.order_status', ['completed', 'refunded'])
        .eq('orders.shop_id', globalState.activeShopId || NIL_UUID)
        .gte('orders.created_at', startOfDayISO(st.from))
        .lte('orders.created_at', endOfDayISO(st.to))
        .order('id');
      if (st.customerId === 'NONE') query = query.is('orders.customer_id', null);
      else if (st.customerId !== 'ALL') query = query.eq('orders.customer_id', st.customerId);
      if (st.cashierId !== 'ALL') query = query.eq('orders.cashier_id', st.cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { lines = []; rows = []; paint(); table.setError(error.message); return; }
    lines = data;
    compute();
  }

  const unsubscribe = globalState.subscribeKey('orders', () => load());
  load();

  return () => {
    alive = false;
    unsubscribe?.();
    filters.destroy();
    typeSel.destroy();
    bars.destroy();
    table.destroy();
  };
}
