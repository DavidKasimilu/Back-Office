// Sales > Sales summary (also the second item under Dashboard in the menu): filters, the summary figures
// beside a pie chart, and the day-by-day table below. Opens on the 1st of this month up to today.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped } from '../tenant.js';
import { startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { createReportTable } from '../components/ReportTable.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { fmt2 } from '../components/DashCharts.js';
import { renderPie } from '../components/SimplePie.js';
import { esc, ymd, fetchAll } from '../components/format.js';

const personName = (p) => p?.full_name || p?.email || 'Staff';
const num = (v) => Number(v) || 0;
const m2 = (n) => fmt2(n);
const dayText = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });

const COLUMNS = [
  { key: 'date', label: 'Date', text: (r) => dayText(r.date) },
  { key: 'grossSales', label: 'Gross sales', align: 'right', text: (r) => m2(r.grossSales) },
  { key: 'refunds', label: 'Refunds', align: 'right', text: (r) => m2(r.refunds) },
  { key: 'discount', label: 'Discount', align: 'right', text: (r) => m2(r.discount) },
  { key: 'netSales', label: 'Net sales', align: 'right', text: (r) => m2(r.netSales) },
  { key: 'taxes', label: 'Taxes', align: 'right', text: (r) => m2(r.taxes) },
  { key: 'charges', label: 'Charges', align: 'right', text: (r) => m2(r.charges) },
  { key: 'productCost', label: 'Product cost', align: 'right', text: (r) => m2(r.productCost) },
  { key: 'grossProfit', label: 'Gross profit', align: 'right', text: (r) => m2(r.grossProfit) },
];

export async function mountSalesSummary(container) {
  const now = new Date();
  const today = ymd(now);
  const monthStart = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
  let alive = true;
  let seq = 0;
  let orders = [];

  const staff = new Map();
  const [custRes, staffRes] = await Promise.all([
    scoped(supabase.from('customers').select('id, name, phone')).order('name'),
    scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null)).order('full_name'),
  ]);
  (staffRes.data || []).forEach((p) => staff.set(p.id, personName(p)));

  container.innerHTML = `
    <div data-filters></div>
    <div class="sbp-grid sbp-grid--summary">
      <section class="dash-card sbp-top sbp-list" data-list-card aria-label="Summary"></section>
      <section class="dash-card sbp-chart" aria-label="Summary chart"><div data-pie></div></section>
    </div>
    <div data-table></div>`;
  const q = (s) => container.querySelector(s);

  const filters = mountReportFilters(q('[data-filters]'), {
    from: monthStart, to: today, customers: custRes.data || [], cashiers: [...staff].map(([id, name]) => ({ id, name })),
    onChange: (state, kind) => { if (kind === 'server') load(); else compute(); },
  });
  const table = createReportTable(q('[data-table]'), {
    id: 'sales-summary', columns: COLUMNS, exportName: 'sales_summary', exportTitle: 'Sales summary',
    onRefresh: () => load(),
  });

  // time of day is worked out here, so changing it never needs another request
  function compute() {
    const { win } = filters.state();
    const byDay = {};
    orders.forEach((o) => {
      const h = new Date(o.created_at).getHours();
      if (h < win.from || h > win.to) return;
      const day = ymd(new Date(o.created_at));          // the local day, so late-night sales land on the right date
      const d = (byDay[day] ||= { id: day, date: day, grossSales: 0, refunds: 0, discount: 0, taxes: 0, charges: 0, productCost: 0 });
      d.grossSales += num(o.total);
      d.discount += num(o.discount_amount);
      d.taxes += num(o.tax_amount);
      if (o.order_status === 'refunded') d.refunds += num(o.total);
      else (o.order_items || []).forEach((i) => { d.productCost += num(i.cost_price) * (num(i.quantity) || 1); });
    });
    const dayRows = Object.values(byDay).sort((a, b) => b.date.localeCompare(a.date)).map((d) => {
      const netSales = d.grossSales - d.refunds - d.discount;
      return { ...d, netSales, grossProfit: netSales - d.productCost };
    });
    const t = dayRows.reduce((a, d) => ({
      grossSales: a.grossSales + d.grossSales, refunds: a.refunds + d.refunds, discount: a.discount + d.discount,
      taxes: a.taxes + d.taxes, productCost: a.productCost + d.productCost, netSales: a.netSales + d.netSales, grossProfit: a.grossProfit + d.grossProfit,
    }), { grossSales: 0, refunds: 0, discount: 0, taxes: 0, productCost: 0, netSales: 0, grossProfit: 0 });

    const operatingExpenses = 0;             // not modeled yet - awaiting an expenses feature
    const operatingProfit = t.grossProfit - operatingExpenses;
    const netProfit = operatingProfit - t.taxes;
    const list = [
      ['Gross sales', t.grossSales], ['Refunds', t.refunds], ['Discount', t.discount], ['Net sales', t.netSales],
      ['Product cost', t.productCost], ['Gross profit', t.grossProfit], ['Operating expenses', operatingExpenses],
      ['Operating profit', operatingProfit], ['Taxes', t.taxes], ['Net profit', netProfit],
    ];
    q('[data-list-card]').innerHTML = list.map(([label, v]) => `<div class="sbp-row"><span>${esc(label)}</span><strong>${m2(v)}</strong></div>`).join('');
    renderPie(q('[data-pie]'), list.map(([label, value]) => ({ label, value })), { minLabel: 0.06 });
    table.setRows(dayRows);
  }

  async function load() {
    const mine = ++seq;                    // a slower, older request must never overwrite a newer filter choice
    const st = filters.state();
    table.setLoading('Loading report...');
    const { data, error } = await fetchAll(() => {
      let query = scoped(supabase.from('orders')
        .select('id, created_at, subtotal, discount_amount, tax_amount, total, order_status, order_items(cost_price, quantity)')
        .eq('is_deleted', false).in('order_status', ['completed', 'refunded']))
        .gte('created_at', startOfDayISO(st.from))
        .lte('created_at', endOfDayISO(st.to))
        .order('id');
      if (st.customerId === 'NONE') query = query.is('customer_id', null);
      else if (st.customerId !== 'ALL') query = query.eq('customer_id', st.customerId);
      if (st.cashierId !== 'ALL') query = query.eq('cashier_id', st.cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { orders = []; compute(); table.setError(error.message); return; }
    orders = data;
    compute();
  }

  const unsubscribe = globalState.subscribeKey('orders', () => load());
  load();

  return () => {
    alive = false;
    unsubscribe?.();
    filters.destroy();
    table.destroy();
  };
}
