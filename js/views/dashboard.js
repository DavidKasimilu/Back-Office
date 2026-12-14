import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped } from '../tenant.js';
import { fetchAll } from '../components/format.js';
import { mountDateRangeFilter, startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { mountChart, sparkline, sparkBars, fmt2 } from '../components/DashCharts.js';

// ---------------------------------------------------------------------------------------------
// Dashboard: date + time filters, four headline cards (Gross sales, Net sales, Cost of sales,
// Gross profit), the Sales summary bars, and Discount / Cash refund with the Sales deduction lines.
//
// The numbers are worked out exactly like Sales > Sales summary, so both pages always agree:
//   Gross sales  = total of completed and refunded receipts
//   Net sales    = Gross sales - Cash refund - Discount
//   Cost of sales= cost of the items on completed receipts
//   Gross profit = Net sales - Cost of sales
// ---------------------------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localMidnight = (s) => new Date(`${s}T00:00:00`);
const addDays = (s, n) => { const d = localMidnight(s); d.setDate(d.getDate() + n); return ymd(d); };
const dayDiff = (a, b) => Math.round((localMidnight(b) - localMidnight(a)) / 864e5);   // whole local days, DST-safe
const fieldDay = (iso) => localMidnight(iso).toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' });
const num = (v) => Number(v || 0);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const hourText = (h) => `${pad(h % 12 || 12)}:00 ${h < 12 ? 'AM' : 'PM'}`;

const CARDS = [
  { key: 'gross', title: 'Gross sales' },
  { key: 'net', title: 'Net sales' },
  { key: 'cost', title: 'Cost of sales' },
  { key: 'profit', title: 'Gross profit' },
];
const legendItem = (key, name) => `<span class="dash-legend-item"><i class="dc-key dc-${key}"></i>${name}</span>`;

// ---- how the charts are grouped: hours for one day, days up to ~2 months, weeks beyond ------------
function bucketPlan(start, end, win) {
  const days = dayDiff(start, end) + 1;
  if (days <= 1) return { unit: 'hour', first: win.from, count: win.to - win.from + 1 };
  if (days <= 62) return { unit: 'day', count: days };
  return { unit: 'week', count: Math.ceil(days / 7) };
}

function bucketIndex(createdAt, start, plan) {
  const d = new Date(createdAt);
  if (plan.unit === 'hour') return d.getHours() - plan.first;
  const idx = dayDiff(start, ymd(d));
  return plan.unit === 'week' ? Math.floor(idx / 7) : idx;
}

function categories(start, plan) {
  return Array.from({ length: plan.count }, (_, i) => {
    if (plan.unit === 'hour') {
      const h = plan.first + i;
      return { label: hourText(h), title: `${hourText(h)} - ${hourText((h + 1) % 24)}` };
    }
    const d = localMidnight(addDays(start, plan.unit === 'week' ? i * 7 : i));
    const md = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return { label: md, title: plan.unit === 'week' ? `Week of ${md}` : md };
  });
}

function aggregate(orders, start, plan) {
  const zeros = () => new Array(plan.count).fill(0);
  const b = { gross: zeros(), discount: zeros(), refund: zeros(), cost: zeros() };
  orders.forEach((o) => {
    const i = bucketIndex(o.created_at, start, plan);
    if (i < 0 || i >= plan.count) return;
    b.gross[i] += num(o.total);
    b.discount[i] += num(o.discount_amount);
    if (o.order_status === 'refunded') {
      b.refund[i] += num(o.total);
    } else {
      (o.order_items || []).forEach((it) => { b.cost[i] += num(it.cost_price) * num(it.quantity || 1); });
    }
  });
  b.net = b.gross.map((g, i) => g - b.refund[i] - b.discount[i]);
  b.profit = b.net.map((n, i) => n - b.cost[i]);
  return b;
}

// ---- "All day / Custom period" dropdown ---------------------------------------------------------
function mountTimeFilter(host, { onChange }) {
  let custom = false; let from = 0; let to = 23; let open = false;

  host.innerHTML = `
    <button type="button" class="dash-field" aria-haspopup="true" aria-expanded="false">
      <i data-lucide="clock"></i><span class="dash-field-text"></span><i class="dash-caret"></i>
    </button>
    <div class="dash-menu" hidden></div>`;
  const btn = host.querySelector('.dash-field');
  const text = host.querySelector('.dash-field-text');
  const menu = host.querySelector('.dash-menu');

  const options = (selected) => Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === selected ? ' selected' : ''}>${hourText(h)}</option>`).join('');

  function paint() {
    text.textContent = custom ? `${hourText(from)} - ${hourText(to)}` : 'All day';
    menu.innerHTML = `
      <label class="dash-radio"><input type="radio" name="dash-time-mode" value="all"${custom ? '' : ' checked'}><span>All day</span></label>
      <label class="dash-radio"><input type="radio" name="dash-time-mode" value="custom"${custom ? ' checked' : ''}><span>Custom period</span></label>
      ${custom ? `<div class="dash-time-pick">
        <label class="dash-time-sel"><span>Start time</span><select data-time="from">${options(from)}</select></label>
        <label class="dash-time-sel"><span>End time</span><select data-time="to">${options(to)}</select></label>
      </div>` : ''}`;
  }
  function setOpen(on) {
    open = on;
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
  }
  const fire = () => onChange(custom ? { from, to } : { from: 0, to: 23 });

  btn.addEventListener('click', () => setOpen(!open));
  menu.addEventListener('change', (e) => {
    if (e.target.name === 'dash-time-mode') {
      custom = e.target.value === 'custom';
      paint();
      if (!custom) setOpen(false);
      fire();
      return;
    }
    const which = e.target.dataset.time;
    if (!which) return;
    if (which === 'from') { from = Number(e.target.value); if (to < from) to = from; }
    else { to = Number(e.target.value); if (from > to) from = to; }
    paint();
    menu.querySelector(`[data-time="${which}"]`)?.focus();
    fire();
  });
  const onDoc = (e) => { if (open && !e.composedPath().includes(host)) setOpen(false); };   // composedPath: the menu re-renders on a pick
  const onKey = (e) => { if (open && e.key === 'Escape') { setOpen(false); btn.focus(); } };
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);

  paint();
  if (window.lucide) window.lucide.createIcons({ root: host });
  return { destroy() { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey); } };
}

export async function mount(container) {
  const unsubs = [];
  let alive = true;
  let loadToken = 0;
  let loaded = false;
  const todayYmd = ymd(new Date());
  let range = { start: todayYmd, end: todayYmd, startISO: startOfDayISO(todayYmd), endISO: endOfDayISO(todayYmd) };
  let win = { from: 0, to: 23 };

  container.innerHTML = `
    <div class="dash-filters">
      <div class="dash-filter" id="dash-date"></div>
      <div class="dash-filter dash-filter--time" id="dash-time"></div>
    </div>

    <div class="dash-kpis">
      ${CARDS.map((c) => `
        <section class="dash-card dash-kpi" aria-label="${c.title}">
          <div class="dash-kpi-main">
            <h3 class="dash-card-title">${c.title}</h3>
            <div class="dash-big" data-value="${c.key}"><span class="sk sk-line"></span></div>
            <div class="dash-period" data-period></div>
          </div>
          <div class="dash-kpi-spark" data-spark="${c.key}"></div>
        </section>`).join('')}
    </div>

    <section class="dash-card dash-panel" aria-label="Sales summary">
      <div class="dash-panel-head">
        <div>
          <h3 class="dash-panel-title">Sales summary</h3>
          <div class="dash-period" data-period></div>
        </div>
        <div class="dash-legend">${legendItem('profit', 'Gross profit')}${legendItem('net', 'Net sales')}${legendItem('cost', 'Cost of sales')}${legendItem('gross', 'Gross sales')}</div>
      </div>
      <div id="dash-bars"></div>
    </section>

    <div class="dash-bottom">
      <section class="dash-card dash-totals" aria-label="Discount and cash refund">
        <div class="dash-total">
          <div class="dash-total-main">
            <h3 class="dash-card-title">Discount</h3>
            <div class="dash-big" data-value="discount"><span class="sk sk-line"></span></div>
            <div class="dash-period" data-period></div>
          </div>
          <div class="dash-total-spark" data-spark="discount"></div>
        </div>
        <div class="dash-total">
          <div class="dash-total-main">
            <h3 class="dash-card-title">Cash refund</h3>
            <div class="dash-big" data-value="refund"><span class="sk sk-line"></span></div>
            <div class="dash-period" data-period></div>
          </div>
          <div class="dash-total-spark" data-spark="refund"></div>
        </div>
      </section>

      <section class="dash-card dash-panel" aria-label="Sales deduction">
        <div class="dash-panel-head">
          <div>
            <h3 class="dash-panel-title">Sales deduction</h3>
            <div class="dash-period" data-period></div>
          </div>
          <div class="dash-legend">${legendItem('discount', 'Discount')}${legendItem('refund', 'Cash refund')}</div>
        </div>
        <div id="dash-lines"></div>
      </section>
    </div>
  `;

  const $$ = (sel) => container.querySelectorAll(sel);
  const barChart = mountChart(container.querySelector('#dash-bars'), 'bar');
  const lineChart = mountChart(container.querySelector('#dash-lines'), 'line');

  const periodText = () => {
    const day = range.start === range.end ? (range.start === todayYmd ? 'Today' : fieldDay(range.start)) : `${fieldDay(range.start)} - ${fieldDay(range.end)}`;
    return win.from === 0 && win.to === 23 ? day : `${day}, ${hourText(win.from)} - ${hourText(win.to)}`;
  };
  const paintPeriod = () => { const t = periodText(); $$('[data-period]').forEach((e) => { e.textContent = t; }); };
  paintPeriod();

  // ---- filters -------------------------------------------------------------------------------
  const dateFilter = mountDateRangeFilter(container.querySelector('#dash-date'), {
    variant: 'dash',
    onChange: (r) => { if (!r) return; range = r; paintPeriod(); load(); },
  });
  const timeFilter = mountTimeFilter(container.querySelector('#dash-time'), {
    onChange: (w) => { win = w; paintPeriod(); load(); },
  });

  // ---- data ----------------------------------------------------------------------------------
  async function fetchOrders({ startISO, endISO }) {
    const { data, error } = await fetchAll(() => scoped(supabase.from('orders')
      .select('id, created_at, total, discount_amount, order_status, order_items ( cost_price, quantity )')
      .eq('is_deleted', false)
      .in('order_status', ['completed', 'refunded'])
      .gte('created_at', startISO).lte('created_at', endISO))
      .order('created_at', { ascending: true }).order('id', { ascending: true }));
    if (error) throw error;
    return data;
  }

  async function load() {
    const token = ++loadToken;
    try {
      const all = await fetchOrders(range);
      if (!alive || token !== loadToken) return;
      const orders = all.filter((o) => { const h = new Date(o.created_at).getHours(); return h >= win.from && h <= win.to; });
      render(orders);
      loaded = true;
    } catch (err) {
      console.error('Failed to load dashboard figures:', err);
      if (!alive || token !== loadToken) return;
      if (!loaded) {
        $$('[data-value]').forEach((e) => { e.textContent = '-'; });
        const msg = '<div class="dash-error">Could not load figures. Check your connection and try again.</div>';
        container.querySelector('#dash-bars').innerHTML = msg;
        container.querySelector('#dash-lines').innerHTML = msg;
      }
    }
  }

  // ---- render --------------------------------------------------------------------------------
  function render(orders) {
    const plan = bucketPlan(range.start, range.end, win);
    const b = aggregate(orders, range.start, plan);
    const cats = categories(range.start, plan);

    const put = (key, v) => { container.querySelector(`[data-value="${key}"]`).textContent = fmt2(v); };
    ['gross', 'net', 'cost', 'profit', 'discount', 'refund'].forEach((k) => put(k, sum(b[k])));

    CARDS.forEach((c) => {
      container.querySelector(`[data-spark="${c.key}"]`).innerHTML = sparkline(b[c.key], { key: c.key, area: c.key === 'gross' });
    });
    container.querySelector('[data-spark="discount"]').innerHTML = sparkBars(b.discount, { key: 'discount' });
    container.querySelector('[data-spark="refund"]').innerHTML = sparkBars(b.refund, { key: 'refund' });

    barChart.set({
      label: 'Gross profit, net sales, cost of sales and gross sales',
      categories: cats,
      series: [
        { key: 'profit', name: 'Gross profit', values: b.profit },
        { key: 'net', name: 'Net sales', values: b.net },
        { key: 'cost', name: 'Cost of sales', values: b.cost },
        { key: 'gross', name: 'Gross sales', values: b.gross },
      ],
    });
    lineChart.set({
      label: 'Discount and cash refund',
      categories: cats,
      series: [
        { key: 'discount', name: 'Discount', values: b.discount },
        { key: 'refund', name: 'Cash refund', values: b.refund },
      ],
    });
  }

  // Refresh when orders change elsewhere
  unsubs.push(
    globalState.subscribeKey('orders', () => load()),
    globalState.subscribeKey('datePeriod', () => load()),
  );

  await load();

  return () => {
    alive = false;
    unsubs.forEach((u) => u && u());
    barChart.destroy();
    lineChart.destroy();
    timeFilter.destroy();
    dateFilter.destroy();
  };
}
