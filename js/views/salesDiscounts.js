// Sales > Reports > Sales by discount: filters, three headline numbers, and the discounted receipts.
// Opens on today. A receipt's discount is shared out over its lines by value, so the category filter
// counts only the discount that belongs to that category's lines.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { openReceiptDetail } from '../components/ReceiptViewer.js';
import { startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { createReportTable } from '../components/ReportTable.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { fmt2 } from '../components/DashCharts.js';
import { reportPie, groupSum } from '../components/SimplePie.js';
import { esc, ymd, shortDate, clock, dateTime, fetchAll } from '../components/format.js';

const personName = (p) => p?.full_name || p?.email || 'Staff';
const num = (v) => Number(v) || 0;
const m2 = (n) => fmt2(n);

const STATS = [
  { key: 'receipts', label: 'Total number of receipts', tone: 'green' },
  { key: 'discount', label: 'Total discount', tone: 'orange' },
  { key: 'qty', label: 'Total sold quantity', tone: 'pink' },
];
const COLUMNS = [
  { key: 'number', label: 'Receipt number', text: (r) => r.receipt_no },
  { key: 'date', label: 'Receipt date/time', text: (r) => dateTime(r.created_at), html: (r) => `${esc(shortDate(r.created_at))}<br>${esc(clock(r.created_at))}` },
  { key: 'employee', label: 'Employee', text: (r) => r.employee },
  { key: 'qty', label: 'Sold qty', align: 'right', text: (r) => String(r.qty) },
  { key: 'gross', label: 'Gross sales', align: 'right', text: (r) => m2(r.gross) },
  { key: 'discount', label: 'Discount', align: 'right', text: (r) => m2(r.discount) },
  { key: 'net', label: 'Net sales', align: 'right', text: (r) => m2(r.gross - r.discount) },
  { key: 'view', label: 'View', text: () => '', html: () => '<button type="button" class="rt-view" data-view>View</button>' },
];

export async function mountSalesDiscounts(container) {
  const today = ymd(new Date());
  let alive = true;
  let seq = 0;
  let lines = [];
  let rows = [];

  const staff = new Map();
  const [staffRes, catRes] = await Promise.all([
    scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null)).order('full_name'),
    scoped(supabase.from('categories').select('id, name').or('is_deleted.eq.false,is_deleted.is.null').is('deleted_at', null).order('name')),
  ]);
  (staffRes.data || []).forEach((p) => staff.set(p.id, personName(p)));

  container.innerHTML = `
    <div data-filters></div>
    <section class="dash-card rcpt-stats" style="--cols:3" aria-label="Discount totals">
      ${STATS.map((t) => `
        <div class="rs-item">
          <span class="rs-icon rs-${t.tone}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text">
            <div class="rs-label">${t.label}</div>
            <div class="rs-value" data-stat="${t.key}"><span class="sk sk-line"></span></div>
          </div>
        </div>`).join('')}
    </section>
    <div data-pie-card></div>
    <section class="dash-card rcpt-chart" data-empty hidden aria-label="No discounts">
      <div class="rc-empty">
        <span class="rc-empty-icon"><i data-lucide="clipboard-list"></i></span>
        <div>No data to display</div>
      </div>
    </section>
    <div data-list></div>`;
  const q = (s) => container.querySelector(s);

  const filters = mountReportFilters(q('[data-filters]'), {
    from: today, to: today, showCustomer: false,
    cashiers: [...staff].map(([id, name]) => ({ id, name })), categories: catRes.data || [],
    onChange: (state, kind) => { if (kind === 'server') load(); else compute(); },
  });
  const table = createReportTable(q('[data-list]'), {
    id: 'sales-by-discount', columns: COLUMNS, exportName: 'sales_by_discount', exportTitle: 'Sales by discount',
    onRefresh: () => load(),
    onView: (id) => openReceiptDetail(id, { onChanged: () => load() }),
  });

  function compute() {
    const { win, categoryId } = filters.state();
    const map = new Map();
    lines.forEach((l) => {
      const o = l.orders;
      const h = new Date(o.created_at).getHours();
      if (h < win.from || h > win.to) return;
      if (categoryId !== 'ALL' && (l.products?.category_id || null) !== categoryId) return;
      const base = num(o.subtotal);
      const share = base > 0 ? (num(o.discount_amount) * num(l.total)) / base : 0;
      const r = map.get(o.id) || { id: o.id, receipt_no: o.receipt_no, created_at: o.created_at, employee: staff.get(o.cashier_id) || 'Staff', qty: 0, gross: 0, discount: 0 };
      r.qty += num(l.quantity);
      r.gross += num(l.total);
      r.discount += share;
      map.set(o.id, r);
    });
    rows = [...map.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));
    q('[data-stat="receipts"]').textContent = rows.length.toLocaleString('en-US');
    q('[data-stat="discount"]').textContent = m2(rows.reduce((t, r) => t + r.discount, 0));
    q('[data-stat="qty"]').textContent = rows.reduce((t, r) => t + r.qty, 0).toLocaleString('en-US');
    if (rows.length) reportPie(q('[data-pie-card]'), 'Discount by employee', groupSum(rows, (r) => r.employee, (r) => r.discount));
    else q('[data-pie-card]').innerHTML = '';
    q('[data-empty]').hidden = rows.length > 0;
    q('[data-list]').hidden = rows.length === 0;
    if (window.lucide) window.lucide.createIcons({ root: q('[data-empty]') });
    table.setRows(rows);
  }

  async function load() {
    const mine = ++seq;                    // a slower, older request must never overwrite a newer filter choice
    const st = filters.state();
    table.setLoading('Loading...');
    const { data, error } = await fetchAll(() => {
      let query = supabase.from('order_items')
        .select('id, quantity, total, products(category_id), orders!inner(id, receipt_no, shop_id, created_at, cashier_id, is_deleted, order_status, discount_amount, subtotal)')
        .eq('orders.is_deleted', false)
        .eq('orders.order_status', 'completed')
        .gt('orders.discount_amount', 0)
        .eq('orders.shop_id', globalState.activeShopId || NIL_UUID)
        .gte('orders.created_at', startOfDayISO(st.from))
        .lte('orders.created_at', endOfDayISO(st.to))
        .order('id');
      if (st.cashierId !== 'ALL') query = query.eq('orders.cashier_id', st.cashierId);
      return query;
    });
    if (!alive || mine !== seq) return;
    if (error) { lines = []; compute(); table.setError(error.message); return; }
    lines = data;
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
