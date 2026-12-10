// Shift Management.
// Used two ways:
//   1. as its own page          -> mount(container)
//   2. inside Sales > Shifts tab -> renderShiftsPanel(target, opts) + openStartCloseModal(opts)
// Both share the same table (the "View" button opens a shift's report) and the same Start / Close modal.
// A shift opens on its own page: #shifts?id=<id> (back arrow returns to #shifts instantly from memory).
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { Modal } from '../components/Modal.js';
import { scoped } from '../tenant.js';
import { mountDateRangeFilter } from '../components/DateRangeFilter.js';

const pad = (n) => String(n).padStart(2, '0');
// LOCAL calendar date (toISOString would shift the day for users ahead of or behind UTC)
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const stamp = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '-');
const MANAGER_ROLES = ['admin', 'owner', 'manager'];

const isManager = () => MANAGER_ROLES.includes(String(globalState.role || '').toLowerCase());
const currencyCode = () => globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';
const personName = (p) => p?.full_name || p?.email || '';
// Not every shift has a sequence number recorded yet; fall back to a short, stable id fragment.
const shiftNumber = (s) => s.shift_number ?? (s.id ? String(s.id).replace(/-/g, '').slice(-6).toUpperCase() : '-');
const varianceTriangle = (n) => {
  if (!n) return '';
  const color = n > 0 ? 'var(--color-warning)' : 'var(--color-danger)';
  return `<i data-lucide="triangle-alert" class="variance-flag" style="color:${color};"></i>`;
};

// ====================================================================== data
async function fetchShifts({ from, to, status = 'all', cashierId = 'ALL' } = {}) {
  let query = supabase
    .from('shifts')
    .select('*, shops(name), opener:profiles!shifts_staff_id_fkey(full_name, email), closer:profiles!shifts_closed_by_fkey(full_name, email)')
    .order('opened_at', { ascending: false });

  // shifts that overlap the chosen days (a shift that started yesterday and is still open still counts as today)
  if (to) query = query.lte('opened_at', new Date(`${to}T23:59:59.999`).toISOString());
  if (from) query = query.or(`closed_at.is.null,closed_at.gte.${new Date(`${from}T00:00:00`).toISOString()}`);
  if (status !== 'all') query = query.eq('status', status);
  if (cashierId && cashierId !== 'ALL') query = query.eq('staff_id', cashierId);

  // the table follows the store picked in the app (same as the other Sales pages)
  query = scoped(query);

  const { data, error } = await query;
  if (error) return { rows: [], error };

  const rows = data || [];
  // open shifts have no saved totals yet: ask the database for the live figures
  await Promise.all(rows.filter((r) => r.status === 'open').map(async (r) => {
    const { data: live } = await supabase.rpc('shift_payload', { p_shift_id: r.id });
    if (live?.totals) {
      r.orders_count = live.totals.orders_count;
      r.total_sales = live.totals.total_sales;
      r.cash_sales = live.totals.cash_sales;
      r.expected_cash = live.totals.expected_cash;
    }
  }));
  // convenience fields (also used by the CSV / PDF export in Sales Reports)
  rows.forEach((r) => { r.staff = r.opener; r.shop_name = r.shops?.name || ''; });
  return { rows, error: null };
}

// ====================================================================== table (shared)
const panelCtx = new WeakMap();

function bindTable(target, reload) {
  panelCtx.set(target, { reload });
  if (target.dataset.shiftsBound) return;
  target.dataset.shiftsBound = '1';
  // One delegated listener per target: survives every re-render of the table.
  target.addEventListener('click', (e) => {
    const ctx = panelCtx.get(target);
    const closeBtn = e.target.closest('[data-shift-close]');
    if (closeBtn) { openCloseShift(closeBtn.dataset.shiftClose, { onDone: ctx?.reload }); return; }
    const viewBtn = e.target.closest('[data-shift-report]');
    if (viewBtn) { e.stopPropagation(); openShiftReportModal(viewBtn.dataset.shiftReport); return; }
    // Rows are no longer clickable - the "View" button/link is the only way to open a shift's report.
  });
  // start loading the shift as soon as the pointer is over its row, so the report modal opens instantly
  target.addEventListener('pointerover', (e) => {
    const tr = e.target.closest('tr[data-shift-id]');
    if (tr && tr !== target._lastHover) { target._lastHover = tr; prefetchShift(tr.dataset.shiftId); }
  });
}

function renderShiftsTable(target, rows) {
  const canClose = isManager();
  const cur = esc(currencyCode());
  const columns = [
    {
      label: 'Staff Member', key: 'opener',
      render: (opener, row) => `<span data-sid="${esc(row.id)}" hidden></span><strong>${esc(personName(opener) || 'Staff')}</strong>` +
        (row.closer ? `<div class="sub-line">closed by ${esc(personName(row.closer))}</div>` : ''),
    },
    { label: 'Store', key: 'shop_name', render: (v) => esc(v || '-') },
    { label: 'Opened At', key: 'opened_at', render: (d) => esc(stamp(d)) },
    { label: 'Closed At', key: 'closed_at', render: (d) => (d ? esc(stamp(d)) : '<span class="badge badge-teal">OPEN</span>') },
    { label: 'Float', key: 'opening_cash', align: 'right', render: (v) => `${money(v)} ${cur}` },
    { label: 'Sales', key: 'total_sales', align: 'right', render: (v) => `<strong>${money(v)} ${cur}</strong>` },
    { label: 'Counted Cash', key: 'actual_cash', align: 'right', render: (v) => (v == null ? '-' : `${money(v)} ${cur}`) },
    {
      label: 'Difference', key: 'cash_variance', align: 'right',
      render: (v) => {
        if (v == null) return '-';
        const n = Number(v);
        return `<span class="fw-semibold ${n < 0 ? 'num-danger' : n > 0 ? 'num-primary' : ''}">${n > 0 ? '+' : ''}${money(n)} ${varianceTriangle(n)}</span>`;
      },
    },
    {
      label: 'View', key: 'id', align: 'right',
      render: (id) => `<button type="button" class="btn-link" data-shift-report="${esc(id)}">View</button>`,
    },
  ];
  if (canClose) {
    columns.push({
      label: 'Actions', key: 'id', align: 'right',
      render: (id, row) => (row.status === 'open'
        ? `<button type="button" class="btn btn-outline btn-sm text-danger" data-shift-close="${esc(id)}">Close</button>` : ''),
    });
  }
  renderDataTable({ targetId: target.id, columns, data: rows });

  // Rows aren't clickable (see bindTable) - this id is only so hovering can prefetch the report.
  target.querySelectorAll('tbody tr').forEach((tr) => {
    const marker = tr.querySelector('[data-sid]');
    if (marker) tr.dataset.shiftId = marker.dataset.sid;
  });
}

/**
 * Renders the shifts table (the "View" button/link opens a shift's report) into `target`.
 * opts: { from, to, status, cashierId, onRows(rows) }
 * Returns the rows that were loaded.
 */
export async function renderShiftsPanel(target, opts = {}) {
  if (!target) return [];
  if (!target.id) target.id = `shifts-panel-${Date.now()}`;
  const reload = () => renderShiftsPanel(target, opts);
  bindTable(target, reload);

  target.innerHTML = loadingState(`Loading shifts...`);
  const { rows, error } = await fetchShifts(opts);
  if (error) {
    target.innerHTML = errorState(`${esc(error.message)}`);
    opts.onRows?.([]);
    return [];
  }
  renderShiftsTable(target, rows);
  opts.onRows?.(rows);
  return rows;
}

// ====================================================================== shift detail (full page)
const bundleCache = new Map();      // shift id -> { at, data }
const bundleInflight = new Map();   // shift id -> Promise
const BUNDLE_TTL = 45000;

async function fetchShiftBundle(id) {
  const { data: s, error } = await supabase.rpc('shift_payload', { p_shift_id: id });
  if (error) throw new Error(error.message);
  if (!s) throw new Error('This shift could not be found.');
  const windowEnd = s.closed_at || new Date().toISOString();

  // Filtered by shift / store id only (not the sidebar's active shop) so a shift from any store opens correctly.
  // Row-level security still limits everything to what this user may see.
  const ordersQ = supabase.from('orders')
    .select('id, receipt_no, total, discount_amount, created_at, order_status, is_deleted, cashier:profiles!orders_cashier_id_fkey(full_name, email)')
    .eq('shift_id', id).order('created_at', { ascending: false }).limit(300);
  const payQ = supabase.from('payments').select('amount, payment_method, orders!inner(shift_id)').eq('orders.shift_id', id);
  const cashQ = supabase.from('cash_transactions')
    .select('cashier_id, amount, action_type, note, created_at')
    .eq('shop_id', s.shop_id).gte('created_at', s.opened_at).lte('created_at', windowEnd);
  const voidQ = supabase.from('deleted_order_items')
    .select('product_name, quantity, unit_price, reason, created_at, removed_by:profiles!deleted_order_items_removed_by_fkey(full_name, email)')
    .eq('shop_id', s.shop_id).gte('created_at', s.opened_at).lte('created_at', windowEnd);
  const shopQ = supabase.from('shops').select('name').eq('id', s.shop_id).maybeSingle();

  // one query failing must not blank out the whole page
  const [ordersRes, payRes, cashRes, voidRes, shopRes] = await Promise.allSettled([ordersQ, payQ, cashQ, voidQ, shopQ]);
  const settled = (res, label) => {
    if (res.status === 'rejected') { console.error(`[Shifts] ${label} query threw:`, res.reason); return []; }
    if (res.value?.error) { console.error(`[Shifts] ${label} query error:`, res.value.error.message); return []; }
    return res.value?.data || [];
  };
  const orders = settled(ordersRes, 'orders');
  const pays = settled(payRes, 'payments');
  const cashMovesRaw = settled(cashRes, 'cash_transactions');
  const voids = settled(voidRes, 'deleted_order_items');
  const shopName = shopRes.status === 'fulfilled' ? shopRes.value?.data?.name : '';

  const byMethod = {};
  pays.forEach((p) => { byMethod[p.payment_method] = (byMethod[p.payment_method] || 0) + Number(p.amount || 0); });

  // cash_transactions.cashier_id points at the auth user, so names are resolved separately
  const cashierIds = [...new Set(cashMovesRaw.map((c) => c.cashier_id).filter(Boolean))];
  let cashierNames = {};
  if (cashierIds.length) {
    const { data: names } = await supabase.from('profiles').select('id, full_name, email').in('id', cashierIds);
    cashierNames = Object.fromEntries((names || []).map((n) => [n.id, n]));
  }

  // cash movements and removed items (sales are listed separately as receipts)
  const events = [
    ...cashMovesRaw.map((c) => ({
      at: c.created_at, kind: c.action_type === 'in' ? 'cash-in' : 'cash-out',
      text: `Cash ${c.action_type === 'in' ? 'added' : 'removed'} by ${esc(personName(cashierNames[c.cashier_id]) || 'Unknown')}${c.note ? ` - ${esc(c.note)}` : ''}`,
      amount: c.action_type === 'in' ? Number(c.amount) : -Number(c.amount),
    })),
    ...voids.map((v) => ({
      at: v.created_at, kind: 'voided-item',
      text: `Removed ${esc(v.quantity)} x ${esc(v.product_name)} by ${esc(personName(v.removed_by) || 'Unknown')}${v.reason ? ` - ${esc(v.reason)}` : ''}`,
      amount: null,
    })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));

  return { s, orders, byMethod, events, shopName };
}

function loadShiftBundle(id, { force = false } = {}) {
  const hit = bundleCache.get(id);
  if (!force && hit && Date.now() - hit.at < BUNDLE_TTL) return Promise.resolve(hit.data);
  if (bundleInflight.has(id)) return bundleInflight.get(id);
  const p = fetchShiftBundle(id)
    .then((data) => { bundleCache.set(id, { at: Date.now(), data }); return data; })
    .finally(() => bundleInflight.delete(id));
  bundleInflight.set(id, p);
  return p;
}

function prefetchShift(id) {
  loadShiftBundle(id).catch(() => {});
}

// ====================================================================== SHIFT REPORT (modal)
// The "View" button/link in the shifts table opens this - a compact, printable-style summary.
async function openShiftReportModal(id) {
  Modal.open({ title: 'SHIFT REPORT', content: loadingState('Loading shift report...') });

  let bundle;
  try {
    bundle = await loadShiftBundle(id);
  } catch (err) {
    const body = document.querySelector('#global-modal .modal-body-content');
    if (body) body.innerHTML = `<p class="text-danger">${esc(err.message)}</p>`;
    return;
  }

  const { s, orders, byMethod, events, shopName } = bundle;
  const cur = esc(currencyCode());
  const t = s.totals || {};

  const cashSale = Number(byMethod.cash || 0);
  const cashRefunds = orders.filter((o) => o.order_status === 'refunded').reduce((a, o) => a + Number(o.total || 0), 0);
  const paidIn = events.filter((e) => e.kind === 'cash-in').reduce((a, e) => a + Number(e.amount || 0), 0);
  const paidOut = events.filter((e) => e.kind === 'cash-out').reduce((a, e) => a + Math.abs(Number(e.amount || 0)), 0);
  // Not modeled yet in this schema - shown as 0 until a dedicated field/flow exists for each.
  const advancePayment = 0;
  const creditTopup = 0;
  const cashCreditSettlement = 0;
  const creditNote = 0;

  const expectedCash = s.expected_cash ?? t.expected_cash;
  const actualCash = s.actual_cash;
  const difference = s.cash_variance;

  const grossSales = orders.filter((o) => o.order_status === 'completed' && !o.is_deleted).reduce((a, o) => a + Number(o.total || 0), 0);
  const discounts = orders.reduce((a, o) => a + Number(o.discount_amount || 0), 0);
  const netSales = grossSales - cashRefunds - discounts - creditNote;

  const row = (label, value, opts = {}) => `<div class="shift-row${opts.strong ? ' fw-bold' : ''}"><span>${label}</span><span>${value}</span></div>`;

  const payInOutRows = [
    { at: s.opened_at, text: `${esc(s.opened_by_name || 'Staff')} - Open Balance`, amount: Number(s.opening_cash || 0) },
    ...events.filter((e) => e.kind === 'cash-in' || e.kind === 'cash-out').map((e) => ({
      at: e.at, text: e.text, amount: e.amount,
    })),
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  Modal.open({
    title: 'SHIFT REPORT',
    content: `
      <div class="shift-report">
        ${row('Shift Number:', esc(shiftNumber({ id, shift_number: s.shift_number })))}
        ${row('Shop:', esc(shopName || '-'))}
        ${row('Terminal:', esc(s.opened_device || '-'))}
        ${row('Shift Opened:', `${esc(s.opened_by_name || '-')} &nbsp; ${esc(stamp(s.opened_at))}`)}
        ${row('Shift Closed:', s.status === 'open' ? 'Still open' : `${esc(s.closed_by_name || '-')} &nbsp; ${esc(stamp(s.closed_at))}`)}

        <h4 class="rcpt-h4-report">Cash Drawer</h4>
        ${row('Starting Cash', money(s.opening_cash))}
        ${row('Cash Sale', money(cashSale))}
        ${row('Advance Payment', money(advancePayment))}
        ${row('Credit Top-up', money(creditTopup))}
        ${row('Cash Credit Settlement', money(cashCreditSettlement))}
        ${row('Cash Refunds', money(cashRefunds))}
        ${row('Paid In', money(paidIn))}
        ${row('Paid Out', money(paidOut))}
        ${row('Expected Cash Amount', money(expectedCash), { strong: true })}
        ${row('Actual Cash Amount', actualCash == null ? '-' : money(actualCash))}
        ${row('Difference', difference == null ? '-' : `${Number(difference) > 0 ? '+' : ''}${money(difference)}`, { strong: true })}

        <h4 class="rcpt-h4-report">Sales summary</h4>
        ${row('Gross Sales', money(grossSales))}
        ${row('Refunds', money(cashRefunds))}
        ${row('Discounts', money(discounts))}
        ${row('Credit Note', money(creditNote))}
        ${row('Net Sales', money(netSales), { strong: true })}

        <h4 class="rcpt-h4-report">Pay In / Pay Out</h4>
        ${payInOutRows.length ? payInOutRows.map((p) => `
          <div class="shift-row">
            <span>${esc(new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))} &nbsp; ${p.text}</span>
            <span>${p.amount < 0 ? '-' : ''}${money(Math.abs(p.amount))}</span>
          </div>`).join('') : '<p class="shift-empty">None recorded.</p>'}
      </div>
    `,
  });
  if (window.lucide) window.lucide.createIcons();
}

// ====================================================================== close (manager / admin)
// Works for any shift id (from the table, the detail view or the Start/Close list); the expected
// cash is always fetched fresh.
export async function openCloseShift(id, opts = {}) {
  const { data: live, error } = await supabase.rpc('shift_payload', { p_shift_id: id });
  if (error || !live) { Toast.error(error?.message || 'This shift could not be found.'); return; }
  if (live.status && live.status !== 'open') { Toast.error('This shift is already closed.'); opts.onDone?.(); return; }

  let shopName = '';
  if (live.shop_id) {
    const { data: shop } = await supabase.from('shops').select('name').eq('id', live.shop_id).maybeSingle();
    shopName = shop?.name || '';
  }
  const expected = live.expected_cash ?? live.totals?.expected_cash;
  const cur = esc(currencyCode());

  Modal.open({
    title: `Close shift${shopName ? `: ${esc(shopName)}` : ''}`,
    content: `
      <form>
        <p class="text-note mb-3">
          Opened by <strong>${esc(live.opened_by_name || '-')}</strong> on ${esc(stamp(live.opened_at))}.<br>
          Expected cash in the drawer: <strong>${money(expected)} ${cur}</strong>.
          Make sure every terminal has synced its sales before closing.
        </p>
        <div class="form-group"><label>Cash counted (${cur})</label>
          <input type="number" name="counted" min="0" step="0.01" required /></div>
        <div class="form-group"><label>Note (optional)</label>
          <input type="text" name="notes" maxlength="200" /></div>
        <button type="submit" class="btn btn-primary btn-block">Close shift</button>
      </form>`,
    onSubmit: async (fd) => {
      const counted = parseFloat(fd.counted);
      if (Number.isNaN(counted) || counted < 0) { Toast.error('Enter the counted cash.'); return false; }
      const { error: closeErr } = await supabase.rpc('close_shift', { p_shift_id: id, p_actual_cash: counted, p_notes: fd.notes || null });
      if (closeErr) { Toast.error(closeErr.message); return false; }
      Toast.success('Shift closed.');
      opts.onDone?.();
    },
  });
}

// ====================================================================== Start / Close modal
// Step 1: choose Start or Close.
//   Start -> list of the admin's stores (stores that already have an open shift are disabled).
//   Close -> list of every open shift with its store name.
// Both lists are deliberately org-wide (not limited to the active store); RLS limits them to the
// stores this user can reach.
export function openStartCloseModal(opts = {}) {
  Modal.open({
    title: 'Start / close shift',
    content: '<div id="sc-body"></div>',
  });
  const body = () => document.getElementById('sc-body');
  const backBtn = '<button type="button" id="sc-back" class="btn btn-outline btn-sm mb-3">\u2190 Back</button>';

  function showChoice() {
    body().innerHTML = `
      <p class="text-note mb-3">What would you like to do?</p>
      <div class="stack">
        <button type="button" id="sc-choose-start" class="chart-box choice-card">
          <div class="fw-bold">Start a shift</div>
          <div class="text-note">Pick a store and enter the opening cash</div>
        </button>
        <button type="button" id="sc-choose-close" class="chart-box choice-card">
          <div class="fw-bold">Close a shift</div>
          <div class="text-note">Choose from the shifts that are currently open</div>
        </button>
      </div>`;
    body().querySelector('#sc-choose-start').onclick = showStart;
    body().querySelector('#sc-choose-close').onclick = showClose;
  }

  async function showStart() {
    body().innerHTML = `${backBtn}<p class="text-note">Loading your stores...</p>`;
    body().querySelector('#sc-back').onclick = showChoice;

    const [{ data: shops, error: shopsErr }, { data: openShifts, error: openErr }] = await Promise.all([
      supabase.from('shops').select('id, name').order('name'),
      supabase.from('shifts').select('shop_id').eq('status', 'open'),
    ]);
    if (!body()) return;
    if (shopsErr || openErr) {
      body().innerHTML = `${backBtn}<p class="text-danger">${esc(shopsErr?.message || openErr?.message)}</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }
    if (!shops || !shops.length) {
      body().innerHTML = `${backBtn}<p class="text-muted">No stores found for your account.</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }
    const openShopIds = new Set((openShifts || []).map((s) => s.shop_id));
    const firstFree = shops.find((s) => !openShopIds.has(s.id));

    body().innerHTML = `
      ${backBtn}
      <div class="form-group"><label>Choose a store</label>
        <div class="stack-sm scroll-220">
          ${shops.map((s) => {
            const busy = openShopIds.has(s.id);
            return `
            <label class="pick-row${busy ? ' is-disabled' : ''}">
              <input type="radio" name="sc-shop" value="${esc(s.id)}" ${busy ? 'disabled' : ''} ${firstFree && firstFree.id === s.id ? 'checked' : ''} />
              <span class="fw-semibold">${esc(s.name)}</span>
              ${busy ? '<span class="badge ml-auto">Shift already open</span>' : ''}
            </label>`;
          }).join('')}
        </div>
      </div>
      <div class="form-group"><label>Opening cash</label>
        <input type="number" id="sc-start-cash" min="0" step="0.01" value="0" /></div>
      <div class="form-group"><label>Note (optional)</label>
        <input type="text" id="sc-start-notes" maxlength="200" /></div>
      ${!firstFree ? '<p class="text-note mb-3">Every store already has an open shift.</p>' : ''}
      <button type="button" id="sc-start-btn" class="btn btn-primary btn-block" ${!firstFree ? 'disabled' : ''}>Start shift</button>`;

    body().querySelector('#sc-back').onclick = showChoice;
    body().querySelector('#sc-start-btn').onclick = async () => {
      const btn = body().querySelector('#sc-start-btn');
      const picked = body().querySelector('input[name="sc-shop"]:checked');
      const cash = parseFloat(body().querySelector('#sc-start-cash').value);
      if (!picked) { Toast.error('Choose a store.'); return; }
      if (Number.isNaN(cash) || cash < 0) { Toast.error('Enter the opening cash (0 or more).'); return; }
      btn.disabled = true; btn.textContent = 'Starting...';
      const { data, error } = await supabase.rpc('open_shift', {
        p_shop_id: picked.value, p_opening_cash: cash,
        p_notes: body().querySelector('#sc-start-notes').value.trim() || null,
        p_device: 'Back office',
      });
      if (error) { Toast.error(error.message); btn.disabled = false; btn.textContent = 'Start shift'; return; }
      Toast.success(data?.created === false ? 'A shift was already running for that store - joined it.' : 'Shift started.');
      Modal.close();
      opts.onDone?.();
    };
  }

  async function showClose() {
    body().innerHTML = `${backBtn}<p class="text-note">Loading open shifts...</p>`;
    body().querySelector('#sc-back').onclick = showChoice;

    const { data: open, error } = await supabase
      .from('shifts')
      .select('id, shop_id, staff_id, opened_at, opening_cash, shops(name), opener:profiles!shifts_staff_id_fkey(full_name, email)')
      .eq('status', 'open')
      .order('opened_at', { ascending: false });
    if (!body()) return;
    if (error) {
      body().innerHTML = `${backBtn}<p class="text-danger">${esc(error.message)}</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }
    if (!isManager()) {
      body().innerHTML = `${backBtn}<p class="text-muted">Only an admin, owner or manager can close a shift.</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }
    if (!open || !open.length) {
      body().innerHTML = `${backBtn}<p class="text-muted">No shifts are currently open.</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }

    body().innerHTML = `
      ${backBtn}
      <p class="text-note mb-3">Select the shift to close:</p>
      <div class="stack-sm scroll-320">
        ${open.map((s) => `
          <button type="button" class="chart-box choice-card" data-close-shift="${esc(s.id)}">
            <div class="fw-bold">${esc(s.shops?.name || 'Unknown store')}</div>
            <div class="sub-line">
              Opened ${esc(stamp(s.opened_at))} by ${esc(personName(s.opener) || '-')} - float ${money(s.opening_cash)}
            </div>
          </button>`).join('')}
      </div>`;
    body().querySelector('#sc-back').onclick = showChoice;
    body().querySelectorAll('[data-close-shift]').forEach((btn) => {
      btn.onclick = () => openCloseShift(btn.dataset.closeShift, { onDone: opts.onDone });
    });
  }

  showChoice();
}

// ====================================================================== standalone page
// Remembers the list, its period and status, so coming back from a shift is instant.
const state = { rows: null, key: '', range: null, label: 'Today', status: 'all' };

export async function mount(container, _tab, _query) {
  return mountList(container);
}

async function mountList(container) {
  const today = ymd(new Date());
  let range = state.range || { from: today, to: today };   // default: today only
  let status = state.status || 'all';
  let rows = [];
  let alive = true;
  let seq = 0;

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="shift-count-badge">0 shifts</span>
        <span class="text-note">Showing: <strong id="shift-range-label">${esc(state.label)}</strong></span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-primary" id="btn-start-close-shift">Start / close shift</button>
        <button class="btn btn-outline" id="btn-shifts-export">Export CSV</button>
        <button class="btn btn-outline" id="btn-shifts-refresh">Refresh</button>
      </div>
    </div>

    <div class="filter-bar">
      <div class="filter-field"><label class="field-label">Period</label><div id="shift-daterange"></div></div>
      <div class="filter-field"><label class="field-label" for="shift-status">Status</label>
        <select id="shift-status"><option value="all">All</option><option value="open">Open</option><option value="closed">Closed</option></select></div>
    </div>

    <div id="shift-summary" class="summary-grid"></div>

    <div class="chart-box table-card">
      <div id="shifts-table-content"></div>
    </div>
  `;

  const tableArea = container.querySelector('#shifts-table-content');
  container.querySelector('#shift-status').value = status;

  function renderSummary() {
    const closed = rows.filter((r) => r.status === 'closed');
    const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const variance = closed.reduce((a, r) => a + (Number(r.cash_variance) || 0), 0);
    const cur = esc(currencyCode());
    const card = (label, value, color) => `
      <div class="kpi-card">
        <div class="kpi-label">${label}</div>
        <div class="kpi-value"${color ? ` style="color:${color};"` : ''}>${value}</div>
      </div>`;
    const el = container.querySelector('#shift-summary');
    if (!el) return;
    el.innerHTML =
      card('Shifts', rows.length) +
      card('Orders', sum('orders_count')) +
      card('Total sales', `${money(sum('total_sales'))} ${cur}`) +
      card('Cash sales', `${money(sum('cash_sales'))} ${cur}`) +
      card('Cash difference (closed)', `${variance > 0 ? '+' : ''}${money(variance)} ${cur}`, variance < 0 ? 'var(--color-danger)' : variance > 0 ? 'var(--teal-600)' : '');
  }

  const keyNow = () => `${range.from}|${range.to}|${status}|${globalState.activeShopId}`;

  function paint(list) {
    rows = list;
    const badge = container.querySelector('#shift-count-badge');
    if (badge) badge.textContent = `${list.length} shift${list.length === 1 ? '' : 's'}`;
    renderSummary();
    renderShiftsTable(tableArea, list);
  }

  async function load({ quiet = false } = {}) {
    const mine = ++seq;
    if (!quiet) tableArea.innerHTML = loadingState(`Loading shifts...`);
    const { rows: fresh, error } = await fetchShifts({ from: range.from, to: range.to, status });
    if (!alive || mine !== seq) return;
    if (error) { tableArea.innerHTML = errorState(`${esc(error.message)}`); return; }
    state.rows = fresh; state.key = keyNow();
    paint(fresh);
  }

  function exportCsv() {
    if (!rows.length) return Toast.error('Nothing to export.');
    const head = ['Store', 'Opened', 'Closed', 'Opened by', 'Closed by', 'Status', 'Opening cash', 'Orders', 'Total sales', 'Cash sales', 'Expected cash', 'Counted cash', 'Difference'];
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = rows.map((r) => [
      r.shop_name, r.opened_at, r.closed_at || '', personName(r.opener), personName(r.closer),
      r.status, r.opening_cash, r.orders_count, r.total_sales, r.cash_sales, r.expected_cash ?? '', r.actual_cash ?? '', r.cash_variance ?? '',
    ].map(q).join(','));
    const blob = new Blob([[head.map(q).join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `shifts_${range.from}_to_${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  bindTable(tableArea, () => load({ quiet: true }));

  mountDateRangeFilter(container.querySelector('#shift-daterange'), {
    initial: { start: range.from, end: range.to },
    onChange: (r) => {
      range = { from: r.start, to: r.end };
      state.range = range;
      state.label = r.label;
      const lbl = container.querySelector('#shift-range-label');
      if (lbl) lbl.textContent = r.label;
      load();
    },
  });
  container.querySelector('#shift-status').onchange = (e) => { status = e.target.value; state.status = status; load(); };
  container.querySelector('#btn-shifts-refresh').onclick = () => load({ quiet: true });
  container.querySelector('#btn-shifts-export').onclick = exportCsv;
  container.querySelector('#btn-start-close-shift').onclick = () => openStartCloseModal({ onDone: () => { state.rows = null; load({ quiet: true }); } });

  // coming back from a shift: show the list from memory straight away, refresh quietly behind it
  if (state.rows && state.key === keyNow()) {
    paint(state.rows);
    load({ quiet: true });
  } else {
    load();
  }
  return () => { alive = false; };
}
