// Shared page for "Sales by product" and "Sales by category": filters, four headline totals, the top 5 with
// a chart, and the full table below. The two pages only differ in what a row stands for, see
// salesByProduct.js and salesByCategory.js.
//
// Per row:  gross sale = all lines sold (refunded ones included)      refunds = lines of refunded receipts
//           discounts  = the receipt's discount shared out by line value
//           net sales  = gross - refunds - discounts                  cost = cost of what was not refunded
//           gross profit = net sales - cost                           margin = gross profit / net sales
//
// cfg: { id, exportName, exportTitle, topTitle, stats: [label x4], tones: [x4], columns,
//        group(line) -> { key, init }, from: 'month' | 'today' }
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
const m2 = (n) => fmt2(n);
const KEYS = ['gross', 'net', 'cost', 'profit'];
const CHART_TYPES = [{ value: 'pie', label: 'Pie' }, { value: 'bar', label: 'Bar' }];

// the number columns every breakdown table ends with
export const numberColumns = (qtyLabel, prefix) => [
  { key: 'qty', label: qtyLabel, align: 'right', text: (r) => String(r.qty) },
  { key: 'refQty', label: 'Refunded qty', align: 'right', hidden: true, text: (r) => String(r.refQty) },
  { key: 'gross', label: `${prefix} gross sale${prefix === 'Product' ? '' : 's'}`, align: 'right', text: (r) => m2(r.gross) },
  { key: 'refunds', label: 'Refunds', align: 'right', text: (r) => m2(r.refunds) },
  { key: 'discounts', label: 'Discounts', align: 'right', text: (r) => m2(r.discounts) },
  { key: 'net', label: `${prefix} net sales`, align: 'right', text: (r) => m2(r.net) },
  { key: 'cost', label: `${prefix} cost`, align: 'right', text: (r) => m2(r.cost) },
  { key: 'profit', label: `${prefix} gross profit`, align: 'right', text: (r) => m2(r.profit) },
  { key: 'margin', label: 'Profit margin %', align: 'right', text: (r) => m2(r.margin) },
];

export async function mountSalesBreakdown(container, cfg) {
  const now = new Date();
  const today = ymd(now);
  const monthStart = ymd(new Date(now.getFullYear(), now.getMonth(), 1));   // opens on the 1st of this month up to today
  let alive = true;
  let seq = 0;
  let lines = [];                          // order lines loaded for the period / customer / cashier
  let rows = [];                           // one row per product / category after the time and category filters
  let chartType = 'pie';

  const staff = new Map();
  const [custRes, staffRes, catRes] = await Promise.all([
    scoped(supabase.from('customers').select('id, name, phone')).order('name'),
    scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null)).order('full_name'),
    scoped(supabase.from('categories').select('id, name').or('is_deleted.eq.false,is_deleted.is.null').is('deleted_at', null).order('name')),
  ]);
  (staffRes.data || []).forEach((p) => staff.set(p.id, personName(p)));

  container.innerHTML = `
    <div data-filters></div>
    <section class="dash-card rcpt-stats" aria-label="Totals">
      ${KEYS.map((k, i) => `
        <div class="rs-item">
          <span class="rs-icon rs-${cfg.tones[i]}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text">
            <div class="rs-label">${esc(cfg.stats[i])}</div>
            <div class="rs-value" data-stat="${k}"><span class="sk sk-line"></span></div>
          </div>
        </div>`).join('')}
    </section>
    <div class="sbp-grid">
      <section class="dash-card sbp-top" aria-label="${esc(cfg.topTitle)}">
        <div class="sbp-top-head"><span>${esc(cfg.topTitle)}</span><span>Net sales</span></div>
        <div data-top></div>
      </section>
      <section class="dash-card sbp-chart" aria-label="Net sales">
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
    id: cfg.id, columns: cfg.columns, exportName: cfg.exportName, exportTitle: cfg.exportTitle,
    onRefresh: () => load(),
  });

  function compute() {
    const { win, categoryId } = filters.state();
    const map = new Map();
    lines.forEach((l) => {
      const h = new Date(l.orders.created_at).getHours();
      if (h < win.from || h > win.to) return;
      if (categoryId !== 'ALL' && (l.products?.category_id || null) !== categoryId) return;
      const g = cfg.group(l);
      const r = map.get(g.key) || { id: String(g.key), ...g.init, qty: 0, refQty: 0, gross: 0, refunds: 0, discounts: 0, cost: 0 };
      const total = num(l.total);
      const base = num(l.orders.subtotal);
      r.qty += num(l.quantity);
      r.gross += total;
      if (l.orders.order_status === 'refunded') { r.refQty += num(l.quantity); r.refunds += total; }
      else r.cost += num(l.cost_price) * num(l.quantity);
      if (base > 0) r.discounts += (num(l.orders.discount_amount) * total) / base;
      map.set(g.key, r);
    });
    rows = [...map.values()].map((r) => {
      const net = r.gross - r.refunds - r.discounts;
      const profit = net - r.cost;
      return { ...r, net, profit, margin: net > 0 ? (profit / net) * 100 : 0 };
    }).sort((a, b) => b.net - a.net);
    paint();
  }

  const topFive = () => rows.filter((r) => r.net > 0).slice(0, 5);

  function paint() {
    const sum = (k) => rows.reduce((t, r) => t + r[k], 0);
    KEYS.forEach((k) => { q(`[data-stat="${k}"]`).textContent = m2(sum(k)); });
    const top = topFive();
    q('[data-top]').innerHTML = top.length
      ? top.map((r) => `<div class="sbp-row"><span>${esc(r.name)}</span><strong>${m2(r.net)}</strong></div>`).join('')
      : '<div class="st-empty">No data to display</div>';
    paintChart();
    table.setRows(rows);
  }

  function paintChart() {
    const top = topFive();
    q('[data-pie]').hidden = chartType !== 'pie';
    q('[data-bars]').hidden = chartType !== 'bar';
    if (chartType === 'pie') { renderPie(q('[data-pie]'), top.map((r) => ({ label: r.name, value: r.net }))); return; }
    if (!top.length) { q('[data-bars]').innerHTML = '<div class="chart-empty"><p>No data to display.</p></div>'; return; }
    bars.set({
      label: 'Net sales',
      categories: top.map((r) => ({ label: r.name, title: r.name })),
      series: [{ key: 'receipts', name: 'Net sales', values: top.map((r) => r.net) }],
      yTitle: 'Net sales',
    });
  }

  async function load() {
    const mine = ++seq;                    // a slower, older request must never overwrite a newer filter choice
    const st = filters.state();
    table.setLoading('Loading...');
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
