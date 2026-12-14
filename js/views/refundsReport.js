// Sales > Refunds: filters, headline numbers and a chart on top, the list of refunds below.
// Opened through salesReports.js for the "refunds" tab. Starts on today.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped } from '../tenant.js';
import { openReceiptDetail } from '../components/ReceiptViewer.js';
import { startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { createReportTable } from '../components/ReportTable.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { mountFilterSelect } from '../components/FilterSelect.js';
import { mountChart, fmt2 } from '../components/DashCharts.js';
import { renderPie, topSlices } from '../components/SimplePie.js';
import { bucketPlan, bucketOf, bucketLabels } from '../components/ReportBuckets.js';
import { esc, money, ymd, shortDate, clock, dateTime, fetchAll } from '../components/format.js';

const personName = (p) => p?.full_name || p?.email || 'Staff';

const STATS = [
  { key: 'amount', label: 'Total amount of refunds', tone: 'green' },
  { key: 'count', label: 'Total number of refunds', tone: 'orange' },
  { key: 'customers', label: 'Total unique customers', tone: 'pink' },
];
const CHART_TYPES = [{ value: 'line', label: 'Line' }, { value: 'bar', label: 'Bar' }, { value: 'pie', label: 'Pie' }];
const GROUPS = [
  { value: 'hour', label: 'Hours' }, { value: 'day', label: 'Days' },
  { value: 'week', label: 'Weeks' }, { value: 'month', label: 'Months' },
];
const COLUMNS = [
  { key: 'number', label: 'Refund receipt', text: (o) => o.receipt_no },
  {
    key: 'date', label: 'Date/time', text: (o) => dateTime(o.created_at),
    html: (o) => `${esc(shortDate(o.created_at))}<br>${esc(clock(o.created_at))}`,
  },
  { key: 'customer', label: 'Customer', text: (o) => o.customers?.name || 'N/A' },
  { key: 'employee', label: 'Issued by', text: (o) => personName(o.cashier) },
  { key: 'total', label: 'Refund amount', align: 'right', text: (o) => money(o.total) },
  { key: 'view', label: 'View', text: () => '', html: () => '<button type="button" class="rt-view" data-view>View</button>' },
];

export async function mountRefunds(container) {
  const today = ymd(new Date());
  let alive = true;
  const staff = new Map();
  const [custRes, staffRes] = await Promise.all([
    scoped(supabase.from('customers').select('id, name, phone')).order('name'),
    scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null)).order('full_name'),
  ]);
  const customers = custRes.data || [];
  (staffRes.data || []).forEach((p) => staff.set(p.id, personName(p)));
  let seq = 0;
  let all = [];
  let shown = [];
  let chartType = 'line';
  let group = null;                        // null = hours for a single day, days otherwise

  container.innerHTML = `
    <div data-filters></div>
    <section class="dash-card rcpt-stats" style="--cols:3" aria-label="Refund totals">
      ${STATS.map((t) => `
        <div class="rs-item">
          <span class="rs-icon rs-${t.tone}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text">
            <div class="rs-label">${t.label}</div>
            <div class="rs-value" data-stat="${t.key}"><span class="sk sk-line"></span></div>
          </div>
        </div>`).join('')}
    </section>
    <section class="dash-card rcpt-chart" aria-label="Refunds over time">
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
        <div data-pie hidden></div>
        <div class="dash-legend rc-legend">
          <span class="dash-legend-item"><i class="dc-key dc-refund"></i>Refund amount</span>
        </div>
      </div>
    </section>
    <div data-list></div>`;
  const q = (s) => container.querySelector(s);

  // ---- filters ---------------------------------------------------------------------------------------
  const filters = mountReportFilters(q('[data-filters]'), {
    from: today, to: today, customers, cashiers: [...staff].map(([id, name]) => ({ id, name })),
    onChange: (state, kind) => { if (kind === 'server') load(); else applyFilters(); },
  });
  const state = () => filters.state();

  // ---- chart -----------------------------------------------------------------------------------------
  const typeSel = mountFilterSelect(q('[data-chart-type]'), {
    options: CHART_TYPES, value: chartType, label: 'Chart type',
    onChange: (v) => { chartType = v; remountChart(); paintChart(); },
  });
  const groupSel = mountFilterSelect(q('[data-chart-group]'), {
    options: GROUPS, value: 'hour', label: 'Group by',
    onChange: (v) => { group = v; paintChart(); },
  });
  let chart = mountChart(q('[data-chart]'), chartType);
  function remountChart() { if (chartType === 'pie') return; chart.destroy(); chart = mountChart(q('[data-chart]'), chartType); }   // the pie has its own box

  function paintStats() {
    const amount = shown.reduce((t, o) => t + Number(o.total || 0), 0);
    const unique = new Set(shown.map((o) => o.customer_id).filter(Boolean)).size;
    const vals = { amount: fmt2(amount), count: shown.length.toLocaleString('en-US'), customers: unique.toLocaleString('en-US') };
    STATS.forEach((t) => { q(`[data-stat="${t.key}"]`).textContent = vals[t.key]; });
  }

  function paintChart() {
    const st = state();
    const g = group || (st.from === st.to ? 'hour' : 'day');
    groupSel.setValue(g);
    const empty = !shown.length;
    q('[data-chart-empty]').hidden = !empty;
    q('[data-chart-body]').hidden = empty;
    if (window.lucide) window.lucide.createIcons({ root: q('[data-chart-empty]') });
    if (empty) return;
    const plan = bucketPlan(g, st.from, st.to, st.win);
    const sums = new Array(plan.count).fill(0);
    shown.forEach((o) => {
      const i = bucketOf(o.created_at, st.from, plan);
      if (i >= 0 && i < plan.count) sums[i] += Number(o.total || 0);
    });
    // Pie: each period's share of the refunded amount; the line / bar chart and its legend step aside
    const asPie = chartType === 'pie';
    q('[data-chart]').hidden = asPie;
    q('[data-pie]').hidden = !asPie;
    q('.rc-legend').hidden = asPie;
    if (asPie) {
      const names = bucketLabels(st.from, plan);
      renderPie(q('[data-pie]'), topSlices(names.map((label, i) => ({ label, value: sums[i] })), 8), { minLabel: 0.04 });
      return;
    }
    chart.set({
      label: 'Refund amount over time',
      categories: bucketLabels(st.from, plan),
      series: [{ key: 'refund', name: 'Refund amount', values: sums }],
      yTitle: 'Amount',
    });
  }

  // ---- list ------------------------------------------------------------------------------------------
  const table = createReportTable(q('[data-list]'), {
    id: 'refunds', columns: COLUMNS, exportName: 'refunds', exportTitle: 'Refunds',
    onRefresh: () => load(),
    onView: (id) => openReceiptDetail(id, { onChanged: () => load() }),
  });

  // time of day is worked out here, so changing it never needs another request
  function applyFilters() {
    const { win } = state();
    shown = all.filter((o) => { const h = new Date(o.created_at).getHours(); return h >= win.from && h <= win.to; });
    paintStats();
    paintChart();
    table.setRows(shown);
  }

  async function load() {
    const mine = ++seq;                    // a slower, older request must never overwrite a newer filter choice
    const st = state();
    table.setLoading('Loading refunds...');
    const { data, error } = await fetchAll(() => {
      let query = scoped(supabase.from('orders')
        .select('*, customers(name, phone), cashier:profiles!orders_cashier_id_fkey(full_name, email)')
        .eq('is_deleted', false).eq('order_status', 'refunded'))
        .gte('created_at', startOfDayISO(st.from))
        .lte('created_at', endOfDayISO(st.to))
        .order('created_at', { ascending: false })
        .order('id');
      if (st.customerId === 'NONE') query = query.is('customer_id', null);
      else if (st.customerId !== 'ALL') query = query.eq('customer_id', st.customerId);
      if (st.cashierId !== 'ALL') query = query.eq('cashier_id', st.cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { all = []; shown = []; paintStats(); paintChart(); table.setError(error.message); return; }
    data.forEach((o) => { if (o.cashier_id && !staff.has(o.cashier_id)) staff.set(o.cashier_id, personName(o.cashier)); });
    filters.setCashiers([...staff].map(([id, name]) => ({ id, name })));
    all = data;
    applyFilters();
  }

  const unsubscribe = globalState.subscribeKey('orders', () => load());
  load();

  return () => {
    alive = false;
    unsubscribe?.();
    filters.destroy();
    typeSel.destroy(); groupSel.destroy();
    chart.destroy();
    table.destroy();
  };
}
