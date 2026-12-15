// Sales > Reports > Sales by payment types: filters, the totals per payment method beside a pie / bar chart.
// Opens on the 1st of this month up to today.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { mountFilterSelect } from '../components/FilterSelect.js';
import { mountChart, fmt2 } from '../components/DashCharts.js';
import { setStats, money2, int } from '../components/ReportStats.js';
import { renderPie } from '../components/SimplePie.js';
import { Exporter } from '../components/Exporter.js';
import { errorState } from '../components/States.js';
import { esc, ymd, fetchAll } from '../components/format.js';

const num = (v) => Number(v) || 0;
const m2 = (n) => fmt2(n);
const LABELS = { cash: 'Cash', mpesa: 'Mpesa', card: 'Card', bank_transfer: 'Bank transfer', credit: 'Credit' };
const label = (m) => LABELS[String(m).toLowerCase()] || String(m || 'Cash').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const CHART_TYPES = [{ value: 'pie', label: 'Pie' }, { value: 'bar', label: 'Bar' }];

export async function mountSalesPayments(container) {
  const now = new Date();
  const today = ymd(now);
  const monthStart = ymd(new Date(now.getFullYear(), now.getMonth(), 1));
  let alive = true;
  let seq = 0;
  let payments = [];
  let list = [];
  let chartType = 'pie';

  const staff = new Map();
  const staffRes = await scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null)).order('full_name');
  (staffRes.data || []).forEach((p) => staff.set(p.id, p.full_name || p.email || 'Staff'));

  container.innerHTML = `
    <div data-filters></div>
    <div data-stats></div>
    <div class="sbp-grid">
      <section class="dash-card sbp-top" aria-label="Payment totals">
        <div class="rt-pop-wrap sbp-export">
          <button type="button" class="rt-export" data-export-btn>Export <i data-lucide="chevron-down"></i></button>
          <div class="st-menu rt-menu-left hidden" data-export-menu>
            <button type="button" data-export="csv"><i data-lucide="file-spreadsheet"></i>CSV</button>
            <button type="button" data-export="pdf"><i data-lucide="file-text"></i>PDF</button>
          </div>
        </div>
        <div data-list></div>
      </section>
      <section class="dash-card sbp-chart" aria-label="Payment chart">
        <div class="rc-head"><div class="rf-field rc-sel" data-chart-type></div></div>
        <div data-pie></div>
        <div data-bars hidden></div>
      </section>
    </div>`;
  const q = (s) => container.querySelector(s);
  if (window.lucide) window.lucide.createIcons({ root: container });

  const filters = mountReportFilters(q('[data-filters]'), {
    from: monthStart, to: today, showCustomer: false, cashiers: [...staff].map(([id, name]) => ({ id, name })),
    onChange: (state, kind) => { if (kind === 'server') load(); else compute(); },
  });
  mountFilterSelect(q('[data-chart-type]'), { options: CHART_TYPES, value: chartType, label: 'Chart type', onChange: (v) => { chartType = v; paintChart(); } });
  const bars = mountChart(q('[data-bars]'), 'bar');

  const menu = q('[data-export-menu]');
  q('[data-export-btn]').onclick = (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); };
  const outside = () => menu.classList.add('hidden');
  document.addEventListener('click', outside);
  menu.onclick = (e) => {
    const b = e.target.closest('[data-export]');
    if (!b) return;
    const data = list.map((r) => ({ Name: r.name, Amount: m2(r.value) }));
    const defs = [{ label: 'Name', key: 'Name' }, { label: 'Amount', key: 'Amount' }];
    if (b.dataset.export === 'csv') Exporter.exportToCSV('sales_by_payment_types.csv', data, defs);
    else Exporter.exportToPDF('Sales by payment types', data.map((r) => ({ Name: esc(r.Name), Amount: r.Amount })), defs);
  };

  function compute() {
    const { win } = filters.state();
    const by = new Map();
    let total = 0;
    payments.forEach((p) => {
      const h = new Date(p.orders.created_at).getHours();
      if (h < win.from || h > win.to) return;
      const m = label(p.payment_method);
      const r = by.get(m) || { name: m, paid: 0, refund: 0 };
      const a = num(p.amount);
      r.paid += a;
      if (p.orders.order_status === 'refunded') r.refund += a;
      total += a;
      by.set(m, r);
    });
    const methods = [...by.values()].sort((a, b) => b.paid - a.paid);
    const refunds = methods.filter((r) => r.refund > 0);
    list = [
      { name: 'Total sales', value: total, total: true },
      ...refunds.map((r) => ({ name: `${r.name} refund`, value: r.refund })),
      ...methods.map((r) => ({ name: r.name, value: r.paid, method: true })),
    ];
    const refundTotal = methods.reduce((t, r) => t + r.refund, 0);
    setStats(q('[data-stats]'), [
      { label: 'Total payments', value: money2(total), tone: 'slate' },
      { label: 'Total refunds', value: money2(refundTotal), tone: 'orange' },
      { label: 'Net payments', value: money2(total - refundTotal), tone: 'green' },
      { label: 'Payment types', value: int(methods.length), tone: 'pink' },
    ]);
    q('[data-list]').innerHTML = list.map((r) => `<div class="sbp-row"><span>${esc(r.name)}</span><strong>${m2(r.value)}</strong></div>`).join('');
    paintChart();
  }

  function paintChart() {
    const items = list.filter((r) => r.method && r.value > 0).map((r) => ({ label: r.name, value: r.value }));
    q('[data-pie]').hidden = chartType !== 'pie';
    q('[data-bars]').hidden = chartType !== 'bar';
    if (chartType === 'pie') { renderPie(q('[data-pie]'), items, { minLabel: 0.03 }); return; }
    if (!items.length) { q('[data-bars]').innerHTML = '<div class="chart-empty"><p>No data to display.</p></div>'; return; }
    bars.set({ label: 'Amount', categories: items.map((i) => ({ label: i.label, title: i.label })), series: [{ key: 'receipts', name: 'Amount', values: items.map((i) => i.value) }], yTitle: 'Amount' });
  }

  async function load() {
    const mine = ++seq;                    // a slower, older request must never overwrite a newer filter choice
    const st = filters.state();
    const { data, error } = await fetchAll(() => {
      let query = supabase.from('payments')
        .select('id, amount, payment_method, orders!inner(shop_id, created_at, cashier_id, is_deleted, order_status)')
        .eq('orders.is_deleted', false)
        .in('orders.order_status', ['completed', 'refunded'])
        .eq('orders.shop_id', globalState.activeShopId || NIL_UUID)
        .gte('orders.created_at', startOfDayISO(st.from))
        .lte('orders.created_at', endOfDayISO(st.to))
        .order('id');
      if (st.cashierId !== 'ALL') query = query.eq('orders.cashier_id', st.cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { q('[data-list]').innerHTML = errorState(error.message); return; }
    payments = data;
    compute();
  }

  load();
  return () => { alive = false; document.removeEventListener('click', outside); filters.destroy(); };
}
