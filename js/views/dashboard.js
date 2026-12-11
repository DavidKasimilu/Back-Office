import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { mountDateRangeFilter, startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';

// ---------------------------------------------------------------------------------------------
// Dashboard: four headline numbers, a collapsed breakdown, a real sales trend and the top 5 products.
// The date filter lives here in the page (not in the top bar).
// ---------------------------------------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localMidnight = (s) => new Date(`${s}T00:00:00`);
const addDays = (s, n) => { const d = localMidnight(s); d.setDate(d.getDate() + n); return ymd(d); };
const dayDiff = (a, b) => Math.round((localMidnight(b) - localMidnight(a)) / 864e5);   // whole local days, DST-safe
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const num = (v) => Number(v || 0);
const money = (v) => num(v).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const hourLabel = (h) => `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}`;

// Totals for a list of orders (completed = sales, refunded = refunds)
function summarize(orders) {
  const s = { gross: 0, net: 0, discounts: 0, cogs: 0, refunds: 0, count: 0 };
  (orders || []).forEach((o) => {
    if (o.order_status === 'refunded') { s.refunds += num(o.total); return; }
    if (o.order_status !== 'completed') return;
    s.count += 1;
    s.gross += num(o.total);
    s.discounts += num(o.discount_amount);
    s.net += num(o.subtotal);
    (o.order_items || []).forEach((i) => { s.cogs += num(i.cost_price) * num(i.quantity || 1); });
  });
  s.profit = s.net - s.cogs;
  s.avg = s.count ? s.net / s.count : 0;
  return s;
}

// How the trend is grouped: hours for a single day, days up to ~2 months, weeks beyond that
function bucketPlan(start, end) {
  const days = dayDiff(start, end) + 1;
  if (days <= 1) return { unit: 'hour', count: 24 };
  if (days <= 62) return { unit: 'day', count: days };
  return { unit: 'week', count: Math.ceil(days / 7) };
}

function bucketIndex(createdAt, start, unit) {
  const d = new Date(createdAt);
  if (unit === 'hour') return d.getHours();
  const idx = dayDiff(start, ymd(d));
  return unit === 'week' ? Math.floor(idx / 7) : idx;
}

function bucketSeries(orders, start, plan) {
  const out = new Array(plan.count).fill(0);
  (orders || []).forEach((o) => {
    if (o.order_status !== 'completed') return;
    const i = bucketIndex(o.created_at, start, plan.unit);
    if (i >= 0 && i < plan.count) out[i] += num(o.subtotal);
  });
  return out;
}

function bucketName(i, start, plan) {
  if (plan.unit === 'hour') return `${hourLabel(i)} – ${hourLabel((i + 1) % 24)}`;
  const d = localMidnight(addDays(start, plan.unit === 'week' ? i * 7 : i));
  const base = d.toLocaleDateString(undefined, { weekday: plan.unit === 'day' ? 'short' : undefined, day: 'numeric', month: 'short' });
  return plan.unit === 'week' ? `Week of ${base}` : base;
}

function axisLabel(i, start, plan) {
  if (plan.unit === 'hour') return hourLabel(i).replace(' ', '');
  const d = localMidnight(addDays(start, plan.unit === 'week' ? i * 7 : i));
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export async function mount(container) {
  const currency = globalState.preferences?.currency || 'KES';
  const unsubs = [];
  let alive = true;
  let loadToken = 0;
  let range = null;   // {start,end,label,startISO,endISO}

  container.innerHTML = `
    <div class="dash-toolbar">
      <span class="dash-updated" id="dash-updated"></span>
      <div class="date-controls" id="dashboard-date-controls"></div>
    </div>

    <div class="dash-kpis" id="dash-kpis">
      ${['Net sales', 'Gross profit', 'Transactions', 'Average sale'].map((l, i) => `
        <div class="kpi-card dash-kpi ${i === 0 ? 'dash-kpi--hero' : ''}">
          <div class="kpi-label">${l}</div>
          <div class="kpi-value" data-kpi="${i}"><span class="sk sk-line"></span></div>
          <div class="dash-delta-row" data-delta="${i}"></div>
        </div>`).join('')}
    </div>

    <details class="dash-breakdown">
      <summary><span>Breakdown</span><i data-lucide="chevron-down"></i></summary>
      <div class="dash-breakdown-grid">
        <div><span>Gross sales</span><strong id="val-gross-sales">-</strong></div>
        <div><span>Cost of sales</span><strong id="val-cogs">-</strong></div>
        <div><span>Discounts</span><strong id="val-discounts">-</strong></div>
        <div><span>Refunds</span><strong id="val-refunds" class="dash-neg">-</strong></div>
      </div>
    </details>

    <div class="dash-grid">
      <section class="chart-box dash-card">
        <div class="dash-card-head">
          <div>
            <h3>Sales trend</h3>
            <p class="dash-card-sub" id="trend-sub">&nbsp;</p>
          </div>
          <div class="dash-legend" id="trend-legend"></div>
        </div>
        <div id="sales-chart-body"><div class="sk sk-block"></div></div>
      </section>

      <section class="chart-box dash-card">
        <div class="dash-card-head">
          <div><h3>Top products</h3><p class="dash-card-sub">By sales value</p></div>
        </div>
        <div id="top-products-body"><div class="sk sk-block"></div></div>
      </section>
    </div>
  `;

  const $ = (sel) => container.querySelector(sel);

  // ---- date filter (in the page; today by default) -------------------------------------------
  const todayYmd = ymd(new Date());
  range = { start: todayYmd, end: todayYmd, label: 'Today', startISO: startOfDayISO(todayYmd), endISO: endOfDayISO(todayYmd) };
  mountDateRangeFilter($('#dashboard-date-controls'), {
    onChange: (r) => { if (!r) return; range = r; loadMetrics(); },
  });

  // ---- data ------------------------------------------------------------------------------------
  async function fetchOrders(startISO, endISO) {
    let q = supabase.from('orders')
      .select('id, subtotal, discount_amount, tax_amount, total, order_status, created_at, order_items ( cost_price, quantity )')
      .eq('is_deleted', false)
      .gte('created_at', startISO).lte('created_at', endISO);
    q = scoped(q);
    const { data, error } = await q;
    if (error) throw error;
    return data || [];
  }

  async function fetchTopProducts(startISO, endISO) {
    const { data, error } = await supabase.from('order_items')
      .select('product_name, quantity, total, orders!inner(shop_id, created_at, order_status, is_deleted)')
      .eq('orders.is_deleted', false)
      .eq('orders.order_status', 'completed')
      .eq('orders.shop_id', globalState.activeShopId || NIL_UUID)
      .gte('orders.created_at', startISO).lte('orders.created_at', endISO);
    if (error) throw error;
    const map = new Map();
    (data || []).forEach((i) => {
      const key = i.product_name || 'Unnamed item';
      const row = map.get(key) || { name: key, qty: 0, revenue: 0 };
      row.qty += num(i.quantity);
      row.revenue += num(i.total);
      map.set(key, row);
    });
    return [...map.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 5);
  }

  async function loadMetrics() {
    const token = ++loadToken;
    const { start, end, startISO, endISO } = range;

    // Previous period = the same number of days right before the selected range
    const days = dayDiff(start, end) + 1;
    const prevStart = addDays(start, -days);
    const prevEnd = addDays(start, -1);

    try {
      const [orders, prevOrders, top] = await Promise.all([
        fetchOrders(startISO, endISO),
        fetchOrders(startOfDayISO(prevStart), endOfDayISO(prevEnd)),
        fetchTopProducts(startISO, endISO),
      ]);
      if (!alive || token !== loadToken) return;

      const cur = summarize(orders);
      const prev = summarize(prevOrders);
      const prevName = days === 1 ? (start === todayYmd ? 'yesterday' : 'previous day') : 'previous period';

      renderKpis(cur, prev, prevName);
      renderBreakdown(cur);
      renderTrend(orders, prevOrders, { start, prevStart, days, prevName });
      renderTopProducts(top);

      const u = $('#dash-updated');
      if (u) u.textContent = `Updated ${new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
    } catch (err) {
      console.error('Failed to load dashboard metrics:', err);
      if (!alive || token !== loadToken) return;
      const msg = `<div class="dash-empty">Could not load figures. Check your connection and try again.</div>`;
      const a = $('#sales-chart-body'); if (a) a.innerHTML = msg;
      const b = $('#top-products-body'); if (b) b.innerHTML = '';
    }
  }

  // ---- renderers -------------------------------------------------------------------------------
  const withCur = (v) => `${money(v)}<small>${esc(currency)}</small>`;

  function deltaBadge(curV, prevV, prevName) {
    if (!prevV) return `<span class="dash-delta-note">No sales ${esc(prevName)}</span>`;
    const pct = ((curV - prevV) / Math.abs(prevV)) * 100;
    if (Math.abs(pct) < 0.05) return `<span class="dash-delta dash-delta--flat">0%</span><span class="dash-delta-note">vs ${esc(prevName)}</span>`;
    const up = pct > 0;
    const txt = `${up ? '▲' : '▼'} ${Math.abs(pct) >= 100 ? Math.round(Math.abs(pct)) : Math.abs(pct).toFixed(1)}%`;
    return `<span class="dash-delta ${up ? 'dash-delta--up' : 'dash-delta--down'}">${txt}</span><span class="dash-delta-note">vs ${esc(prevName)}</span>`;
  }

  function renderKpis(cur, prev, prevName) {
    const items = [
      { v: cur.net, p: prev.net, html: withCur(cur.net) },
      { v: cur.profit, p: prev.profit, html: withCur(cur.profit) },
      { v: cur.count, p: prev.count, html: String(cur.count) },
      { v: cur.avg, p: prev.avg, html: withCur(cur.avg) },
    ];
    items.forEach((it, i) => {
      const valEl = container.querySelector(`[data-kpi="${i}"]`);
      const delEl = container.querySelector(`[data-delta="${i}"]`);
      if (valEl) valEl.innerHTML = it.html;
      if (delEl) delEl.innerHTML = deltaBadge(it.v, it.p, prevName);
    });
  }

  function renderBreakdown(cur) {
    const set = (id, v) => { const el = $(id); if (el) el.textContent = `${money(v)} ${currency}`; };
    set('#val-gross-sales', cur.gross);
    set('#val-cogs', cur.cogs);
    set('#val-discounts', cur.discounts);
    set('#val-refunds', cur.refunds);
  }

  function renderTrend(orders, prevOrders, { start, prevStart, prevName }) {
    const body = $('#sales-chart-body');
    const sub = $('#trend-sub');
    const legend = $('#trend-legend');
    if (!body) return;

    const plan = bucketPlan(start, range.end);
    const cur = bucketSeries(orders, start, plan);
    const prv = bucketSeries(prevOrders, prevStart, plan);
    const total = cur.reduce((a, b) => a + b, 0);
    const hasPrev = prv.some((v) => v > 0);

    if (!total) {
      body.innerHTML = `<div class="dash-empty">No sales recorded for ${esc(range.label)}</div>`;
      sub.innerHTML = '&nbsp;'; legend.innerHTML = '';
      return;
    }

    const peakIdx = cur.indexOf(Math.max(...cur));
    sub.textContent = `Busiest: ${bucketName(peakIdx, start, plan)} · ${money(cur[peakIdx])} ${currency}`;
    legend.innerHTML = `<span><i class="dash-dot"></i>This period</span>${hasPrev ? `<span><i class="dash-dash"></i>${esc(prevName[0].toUpperCase() + prevName.slice(1))}</span>` : ''}`;

    const max = Math.max(...cur, ...(hasPrev ? prv : [0])) || 1;
    const n = plan.count;
    const step = n <= 12 ? 1 : n <= 24 ? 3 : n <= 31 ? 5 : Math.ceil(n / 8);

    const bars = cur.map((v, i) => `
      <div class="trend-col" data-i="${i}">
        <i class="trend-bar ${i === peakIdx ? 'is-peak' : ''}" style="height:${Math.max((v / max) * 100, v > 0 ? 2 : 0)}%"></i>
      </div>`).join('');

    const pts = prv.map((v, i) => `${((i + 0.5) / n * 100).toFixed(2)},${(100 - (v / max) * 100).toFixed(2)}`).join(' ');
    const axis = cur.map((_, i) => `<span style="left:${((i + 0.5) / n * 100).toFixed(2)}%">${i % step === 0 ? esc(axisLabel(i, start, plan)) : ''}</span>`).join('');

    body.innerHTML = `
      <div class="trend">
        <div class="trend-plot">
          ${bars}
          ${hasPrev ? `<svg class="trend-prev" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" vector-effect="non-scaling-stroke"/></svg>` : ''}
          <div class="trend-tip" hidden></div>
        </div>
        <div class="trend-axis">${axis}</div>
      </div>`;

    const plot = body.querySelector('.trend-plot');
    const tip = body.querySelector('.trend-tip');
    const show = (col) => {
      const i = Number(col.dataset.i);
      tip.innerHTML = `<strong>${esc(bucketName(i, start, plan))}</strong><br>${money(cur[i])} ${esc(currency)}${hasPrev ? `<br><span>${esc(prevName)}: ${money(prv[i])}</span>` : ''}`;
      tip.hidden = false;
      const pct = (i + 0.5) / n * 100;
      tip.style.left = `${pct}%`;
      tip.classList.toggle('flip', pct > 65);
    };
    plot.addEventListener('mouseover', (e) => { const c = e.target.closest('.trend-col'); if (c) show(c); });
    plot.addEventListener('click', (e) => { const c = e.target.closest('.trend-col'); if (c) show(c); });
    plot.addEventListener('mouseleave', () => { tip.hidden = true; });
  }

  function renderTopProducts(rows) {
    const body = $('#top-products-body');
    if (!body) return;
    if (!rows.length) { body.innerHTML = `<div class="dash-empty">No products sold for ${esc(range.label)}</div>`; return; }
    const top = rows[0].revenue || 1;
    body.innerHTML = `<ol class="top-list">${rows.map((r, i) => `
      <li>
        <span class="top-rank">${i + 1}</span>
        <div class="top-main">
          <div class="top-line"><span class="top-name" title="${esc(r.name)}">${esc(r.name)}</span><strong>${money(r.revenue)} <small>${esc(currency)}</small></strong></div>
          <div class="top-track"><i style="width:${Math.max((r.revenue / top) * 100, 3)}%"></i></div>
          <div class="top-units">${money(r.qty)} sold</div>
        </div>
      </li>`).join('')}</ol>
      <a class="dash-link" href="#sales-summary?tab=sales-by-product">View all products</a>`;
  }

  // Reactive refresh when orders change elsewhere
  unsubs.push(
    globalState.subscribeKey('orders', () => loadMetrics()),
    globalState.subscribeKey('datePeriod', () => loadMetrics())
  );

  if (window.lucide) window.lucide.createIcons({ root: container });
  await loadMetrics();

  return () => {
    alive = false;
    unsubs.forEach((u) => u && u());
  };
}
