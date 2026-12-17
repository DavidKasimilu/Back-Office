// Shift Management: the Shifts list (this month by default, latest first), the shift report modal and
// the Start / Close dialog. Also used for Sales > Shifts.
import { enhanceSelect } from '../components/FilterSelect.js';
import { loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { Modal } from '../components/Modal.js';
import { scoped } from '../tenant.js';
import { mountDateRangeFilter, startOfDayISO, endOfDayISO } from '../components/DateRangeFilter.js';
import { createReportTable } from '../components/ReportTable.js';
import { loadTerminals, terminalName } from '../components/terminals.js';
import { esc, money, ymd, clock, dateTime, fetchAll } from '../components/format.js';
import { hasRight } from '../components/permissions.js';

// May close a shift that somebody else started (administrator, owner, or a role with the right ticked)
const canCloseOthers = () => hasRight('can_close_others_shift');
const myId = () => globalState.user?.id || null;
const openerOf = (s) => s?.opened_by || s?.staff_id || null;
const currencyCode = () => globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';
const personName = (p) => p?.full_name || p?.email || '';

// ====================================================================== data
async function fetchShifts({ from, to, status }) {
  const { data, error } = await fetchAll(() => {
    // shifts that overlap the chosen days (one opened last month and closed this month still counts)
    let query = supabase
      .from('shifts')
      .select('*, shops(name)')
      .lte('opened_at', endOfDayISO(to))
      .or(`closed_at.is.null,closed_at.gte.${startOfDayISO(from)}`)
      .order('opened_at', { ascending: false })
      .order('id');
    if (status !== 'all') query = query.eq('status', status);
    // the table follows the store picked in the app (same as the other Sales pages)
    return scoped(query);
  });
  if (error) return { rows: [], error };

  const terminals = await loadTerminals();
  await Promise.all(data.map(async (r) => {
    // open shifts have no saved totals yet: ask the database for the live figures
    if (r.status === 'open' || !('opened_device' in r)) {
      const { data: live } = await supabase.rpc('shift_payload', { p_shift_id: r.id });
      if (r.status === 'open' && live?.totals) r.expected_cash = live.totals.expected_cash;
      r.opened_device ??= live?.opened_device;
    }
    r.terminal = terminalName(terminals, r.opened_device, r.shop_id);
  }));
  // who opened and who closed: always taken from the people ids, never guessed
  const ids = [...new Set(data.flatMap((r) => [openerOf(r), r.closed_by]).filter(Boolean))];
  let people = {};
  if (ids.length) {
    const { data: ps } = await supabase.from('profiles').select('id, full_name, email').in('id', ids);
    people = Object.fromEntries((ps || []).map((p) => [p.id, personName(p)]));
  }
  data.forEach((r) => {
    r.opened_by_label = people[openerOf(r)] || r.opened_by_name || '-';
    r.closed_by_label = r.closed_at ? (people[r.closed_by] || r.closed_by_name || r.closed_by_user || '-') : '';
  });
  return { rows: data, error: null };
}

// ====================================================================== table
function differenceHtml(row) {
  if (row.cash_variance == null) return '-';
  const n = Number(row.cash_variance);
  if (!n) return money(n);
  const tone = n < 0 ? 'rt-short' : 'rt-over';
  return `<span class="${tone}">${money(n)} <i data-lucide="triangle-alert" class="variance-flag"></i></span>`;
}

const amount = (v) => (v == null ? '-' : money(v));

const COLUMNS = [
  { key: 'terminal', label: 'Terminal', text: (s) => s.terminal },
  { key: 'opened', label: 'Opening time', text: (s) => dateTime(s.opened_at) },
  { key: 'opened_by', label: 'Opened by', text: (s) => s.opened_by_label || '-' },
  {
    key: 'closed', label: 'Closing time', text: (s) => (s.closed_at ? dateTime(s.closed_at) : 'Open'),
    html: (s) => (s.closed_at ? esc(dateTime(s.closed_at)) : '<span class="badge badge-teal">Open</span>'),
  },
  { key: 'closed_by', label: 'Closed by', text: (s) => (s.closed_at ? (s.closed_by_label || '-') : '-') },
  { key: 'expected', label: 'Expected cash amount', align: 'right', text: (s) => amount(s.expected_cash) },
  { key: 'actual', label: 'Actual cash amount', align: 'right', text: (s) => amount(s.actual_cash) },
  { key: 'difference', label: 'Difference', align: 'right', text: (s) => amount(s.cash_variance), html: differenceHtml },
  { key: 'view', label: 'View', text: () => '', html: () => '<button type="button" class="rt-view" data-view>View</button>' },
];

// ====================================================================== shift detail data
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
  const ordersQ = fetchAll(() => supabase.from('orders')
    .select('id, total, discount_amount, order_status, payments(amount, payment_method)')
    .eq('shift_id', id).eq('is_deleted', false).order('id'));
  const cashQ = supabase.from('cash_transactions')
    .select('cashier_id, amount, action_type, note, created_at')
    .eq('shop_id', s.shop_id).gte('created_at', s.opened_at).lte('created_at', windowEnd);
  const settleQ = supabase.from('debtor_settlements')
    .select('amount_paid, payment_method')
    .eq('shop_id', s.shop_id).gte('created_at', s.opened_at).lte('created_at', windowEnd);
  const shopQ = supabase.from('shops').select('name').eq('id', s.shop_id).maybeSingle();
  // shifts without a stored number are numbered in the order they were opened in their shop
  const numberQ = s.shift_number != null || !s.opened_at ? Promise.resolve({ count: null })
    : supabase.from('shifts').select('id', { count: 'exact', head: true }).eq('shop_id', s.shop_id).lte('opened_at', s.opened_at);

  const [ordersRes, cashRes, settleRes, shopRes, numberRes, terminals] =
    await Promise.all([ordersQ, cashQ, settleQ, shopQ, numberQ, loadTerminals()]);

  // a money report with a missing part would show wrong totals, so fail loudly instead
  const failed = ordersRes.error || cashRes.error;
  if (failed) throw new Error(failed.message);
  if (settleRes.error) console.warn('[Shifts] credit settlements:', settleRes.error.message);

  // cash_transactions.cashier_id points at the auth user, so names are resolved separately
  const moves = cashRes.data || [];
  const cashierIds = [...new Set(moves.map((c) => c.cashier_id).filter(Boolean))];
  let names = {};
  if (cashierIds.length) {
    const { data } = await supabase.from('profiles').select('id, full_name, email').in('id', cashierIds);
    names = Object.fromEntries((data || []).map((n) => [n.id, n]));
  }

  // the report names the people from their ids (opened = shifts.staff_id, closed = shifts.closed_by)
  const whoIds = [openerOf(s), s.closed_by].filter(Boolean);
  if (whoIds.length) {
    const { data: ps } = await supabase.from('profiles').select('id, full_name, email').in('id', whoIds);
    const byId = Object.fromEntries((ps || []).map((p) => [p.id, personName(p)]));
    if (byId[openerOf(s)]) s.opened_by_name = byId[openerOf(s)];
    if (s.closed_by && byId[s.closed_by]) s.closed_by_name = byId[s.closed_by];
  }

  return {
    s,
    orders: ordersRes.data,
    moves: moves.map((c) => ({
      at: c.created_at,
      isIn: c.action_type === 'in',
      who: personName(names[c.cashier_id]) || 'Unknown',
      note: c.note || (c.action_type === 'in' ? 'Pay In' : 'Pay Out'),
      amount: Math.abs(Number(c.amount || 0)),
    })),
    settlements: settleRes.data || [],
    shopName: shopRes.data?.name || '',
    number: s.shift_number ?? numberRes.count ?? '-',
    terminal: terminalName(terminals, s.opened_device, s.shop_id),
  };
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
const sum = (list, pick) => list.reduce((a, x) => a + Number(pick(x) || 0), 0);

export function shiftTotals({ s, orders, moves, settlements }) {
  const byMethod = {};
  let cashSale = 0;
  let cashRefunds = 0;
  orders.forEach((o) => {
    const payments = o.payments || [];
    // money handed over above the total is change, not a sale
    let change = Math.max(0, sum(payments, (p) => p.amount) - Number(o.total || 0));
    payments.forEach((p) => {
      let value = Number(p.amount || 0);
      if (p.payment_method === 'cash') {
        const back = Math.min(change, value);
        value -= back;
        change -= back;
        cashSale += value;
        if (o.order_status === 'refunded') cashRefunds += value;
      }
      byMethod[p.payment_method] = (byMethod[p.payment_method] || 0) + value;
    });
  });

  const sold = orders.filter((o) => o.order_status === 'completed' || o.order_status === 'refunded');
  // order.total is already after discount, so gross adds the discount back
  const grossSales = sum(sold, (o) => Number(o.total || 0) + Number(o.discount_amount || 0));
  const refunds = sum(sold.filter((o) => o.order_status === 'refunded'), (o) => o.total);
  const discounts = sum(sold, (o) => o.discount_amount);
  const creditNote = 0; // not recorded in the database yet

  return {
    byMethod,
    cashSale,
    cashRefunds,
    advancePayment: 0, // not recorded in the database yet
    creditTopup: 0,    // not recorded in the database yet
    cashSettlement: sum(settlements.filter((x) => String(x.payment_method).toLowerCase() === 'cash'), (x) => x.amount_paid),
    paidIn: sum(moves.filter((m) => m.isIn), (m) => m.amount),
    paidOut: sum(moves.filter((m) => !m.isIn), (m) => m.amount),
    expected: s.expected_cash ?? s.totals?.expected_cash,
    grossSales,
    refunds,
    discounts,
    creditNote,
    netSales: grossSales - refunds - discounts - creditNote,
    totalTendered: Object.values(byMethod).reduce((a, v) => a + v, 0),
  };
}

const METHOD_LABELS = { cash: 'Cash', mpesa: 'M-PESA', card: 'Card', bank_transfer: 'Bank Transfer', cheque: 'Cheque', credit: 'Credit' };

function reportHtml(bundle) {
  const { s, moves, shopName, number, terminal } = bundle;
  const t = shiftTotals(bundle);
  const row = (label, value, strong) => `<div class="sr-row${strong ? ' sr-strong' : ''}"><span>${label}</span><span>${value}</span></div>`;
  const section = (title, rows) => `<section class="sr-section">${title ? `<h4>${title}</h4>` : ''}${rows.join('')}</section>`;
  const payRows = [
    { at: s.opened_at, who: s.opened_by_name || 'Staff', note: 'Open Balance', amount: Number(s.opening_cash || 0), isIn: true },
    ...moves,
  ].sort((a, b) => new Date(a.at) - new Date(b.at));

  return `
    <div class="shift-report">
      ${section('', [
        row(`Shift Number: ${esc(number)}`, ''),
        row(`Shop: ${esc(shopName || '-')}`, ''),
        row(`Terminal: ${esc(terminal)}`, ''),
        row(`Shift Opened: ${esc(s.opened_by_name || '-')}`, esc(dateTime(s.opened_at))),
        s.status === 'open'
          ? row('Shift Closed:', 'Still open')
          : row(`Shift Closed: ${esc(s.closed_by_name || '-')}`, esc(dateTime(s.closed_at))),
      ])}
      ${section('Cash Drawer', [
        row('Starting Cash', money(s.opening_cash)),
        row('Cash Sale', money(t.cashSale)),
        row('Advance Payment', money(t.advancePayment)),
        row('Credit Top-up', money(t.creditTopup)),
        row('Cash Credit Settlement', money(t.cashSettlement)),
        row('Cash Refunds', money(t.cashRefunds)),
        row('Paid In', money(t.paidIn)),
        row('Paid Out', money(t.paidOut)),
        row('Expected Cash Amount', t.expected == null ? '-' : money(t.expected)),
        row('Actual Cash Amount', amount(s.actual_cash)),
        row('Difference', amount(s.cash_variance), true),
      ])}
      ${section('Sales summary', [
        row('Gross Sales', money(t.grossSales), true),
        row('Refunds', money(t.refunds)),
        row('Discounts', money(t.discounts)),
        row('Credit Note', money(t.creditNote)),
        row('Net Sales', money(t.netSales), true),
        row('Total Tendered', money(t.totalTendered), true),
      ])}
      ${section('Payment Type Wise Sales', Object.keys(t.byMethod).length
        ? Object.entries(t.byMethod).map(([m, v]) => row(esc(METHOD_LABELS[m] || m), money(v)))
        : ['<p class="shift-empty">No payments recorded.</p>'])}
      ${section('Pay In / Pay Out', payRows.map((p) =>
        row(`<span class="sr-time">${esc(clock(p.at))}</span>${esc(p.who)} - ${esc(p.note)}`, `${p.isIn ? '' : '-'}${money(p.amount)}`)))}
    </div>`;
}

async function openShiftReportModal(id) {
  const open = (content) => Modal.open({ title: 'SHIFT REPORT', content, className: 'modal-report', width: 426 });
  open(`<div data-shift-loading="${esc(id)}">${loadingState('Loading shift report...')}</div>`);
  // the person may close the dialog (or open another one) while the figures are still loading
  const stillWaiting = () => document.querySelector(`#global-modal [data-shift-loading="${CSS.escape(id)}"]`);

  try {
    const bundle = await loadShiftBundle(id);
    if (stillWaiting()) open(reportHtml(bundle));
  } catch (err) {
    const holder = stillWaiting();
    if (holder) holder.innerHTML = `<p class="text-danger">${esc(err.message)}</p>`;
  }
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
          ${openerOf(live) && openerOf(live) !== myId() ? `You (<strong>${esc(personName(globalState.profile) || 'you')}</strong>) will be recorded as the person who closed it.<br>` : ''}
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
      // close_shift_as records the person who really closes it (you), and applies the "close a shift started by someone else" right
      const { error: closeErr } = await supabase.rpc('close_shift_as', { p_by: myId(), p_shift_id: id, p_actual_cash: counted, p_notes: fd.notes || null });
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
    const mine = (open || []).filter((s) => s.staff_id === myId());
    const closable = canCloseOthers() ? (open || []) : mine;
    if (!closable.length && (open || []).length) {
      body().innerHTML = `${backBtn}<p class="text-muted">You can only close a shift you started. Ask someone with the "Close a shift started by someone else" right to close the others.</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }
    if (!closable.length) {
      body().innerHTML = `${backBtn}<p class="text-muted">No shifts are currently open.</p>`;
      body().querySelector('#sc-back').onclick = showChoice;
      return;
    }

    body().innerHTML = `
      ${backBtn}
      <p class="text-note mb-3">Select the shift to close:</p>
      <div class="stack-sm scroll-320">
        ${closable.map((s) => `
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

// ====================================================================== page
// Remembers the chosen period and status while moving around the app.
const state = { range: null, status: 'all' };

export async function mount(container) {
  const now = new Date();
  // default: this month so far
  let range = state.range || { from: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), to: ymd(now) };
  let status = state.status;
  let alive = true;
  let seq = 0;

  container.innerHTML = `
    <div class="dash-card qs-filters">
      <div class="rf-field"><div data-range></div></div>
      <div class="rf-field"><select data-status aria-label="Status">
        <option value="all">All shifts</option><option value="open">Open</option><option value="closed">Closed</option>
      </select></div>
    </div>
    <div data-list></div>`;

  const table = createReportTable(container.querySelector('[data-list]'), {
    id: 'shifts', columns: COLUMNS, exportName: 'shifts', exportTitle: 'Shifts',
    actions: [{ name: 'shift', icon: 'key-round', title: 'Start / close shift', onClick: () => openStartCloseModal({ onDone: refresh }) }],
    onRefresh: () => refresh(),
    onView: openShiftReportModal,
    onHover: prefetchShift, // the report then opens instantly
  });

  async function load() {
    const mine = ++seq;
    table.setLoading('Loading shifts...');
    const { rows, error } = await fetchShifts({ ...range, status });
    if (!alive || mine !== seq) return;
    if (error) table.setError(error.message);
    else table.setRows(rows);
  }

  function refresh() {
    bundleCache.clear();
    load();
  }

  const picker = mountDateRangeFilter(container.querySelector('[data-range]'), {
    initial: { start: range.from, end: range.to },
    variant: 'field',
    onChange: (r) => { range = { from: r.start, to: r.end }; state.range = range; load(); },
  });
  const statusEl = container.querySelector('[data-status]');
  enhanceSelect(statusEl);
  statusEl.value = status;
  statusEl.onchange = () => { status = statusEl.value; state.status = status; load(); };

  load();
  return () => {
    alive = false;
    picker.destroy();
    table.destroy();
  };
}
