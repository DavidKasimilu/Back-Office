import { plural } from '../components/plural.js';
import { confirmDialog } from '../components/Confirm.js';
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { hasRight } from '../components/permissions.js';
import { peekDocNumber } from '../docNumbers.js';
import { docMeta, fmtDateTime } from '../components/DocMeta.js';
import { scoped, NIL_UUID } from '../tenant.js';
import {
  esc, qtyFmt, ensureDocStyles, docHeader, listToolbar, pager, printDocument, dayStartISO, dayEndISO,
} from '../components/DocPage.js';
import { createLineGrid } from '../components/LineGrid.js';

const BASE = '#transfer-of-goods';
const PAGE_SIZE = 25;
// database status -> label + colour
const ST = {
  pending: ['Draft', 'draft'], in_transit: ['In transit', 'transit'],
  completed: ['Received', 'posted'], cancelled: ['Cancelled', 'cancelled'],
};
const badge = (s) => { const [l, c] = ST[s] || [s, 'draft']; return `<span class="doc-status ${c}">${l}</span>`; };

export async function mount(container, activeTab, queryParams) {
  ensureDocStyles();
  const view = queryParams?.get('view') || 'list';
  const id = queryParams?.get('id');
  const cleanups = [];
  const icons = () => window.lucide && window.lucide.createIcons();
  const canManage = hasRight('inventory.manage');
  const activeShop = globalState.activeShopId;

  // =========================== LIST ===========================
  async function renderList() {
    container.innerHTML = `
      <div class="page-bar">
        <div class="page-bar-meta"><span class="badge badge-teal" id="tog-count">0</span></div>
        <div class="page-bar-actions">
          ${canManage ? `<a class="btn btn-primary" href="${BASE}?view=new"><i data-lucide="plus"></i> New transfer</a>` : ''}
        </div>
      </div>
      <div class="chart-box flush">
        <div id="tog-toolbar"></div>
        <div class="table-wrap"><div id="tog-table"></div></div>
        <div id="tog-pager"></div>
      </div>`;
    icons();
    let page = 0;
    const tb = listToolbar(container.querySelector('#tog-toolbar'), {
      searchPlaceholder: 'Transfer number',
      selects: [
        { key: 'direction', label: 'Direction', options: [['', 'All'], ['out', 'Sent from this shop'], ['in', 'Coming to this shop']] },
        { key: 'status', label: 'Status', options: [['', 'All'], ['pending', 'Draft'], ['in_transit', 'In transit'], ['completed', 'Received'], ['cancelled', 'Cancelled']] },
      ],
      onChange: () => { page = 0; load(); },
    });
    cleanups.push(() => tb.destroy());

    async function load() {
      const f = tb.getValues();
      const tableEl = container.querySelector('#tog-table');
      tableEl.innerHTML = loadingState('Loading transfers…');
      const sid = activeShop || NIL_UUID;
      let q = supabase.from('stock_transfers')
        .select('*, source_shop:shops!source_shop_id(name), target_shop:shops!target_shop_id(name), profiles(full_name)', { count: 'exact' })
        .or(`source_shop_id.eq.${sid},target_shop_id.eq.${sid}`)
        .order('created_at', { ascending: false });
      if (f.search) { const s = f.search.replace(/[%,()*]/g, ' ').trim(); if (s) q = q.ilike('transfer_number', `%${s}%`); }
      if (f.direction === 'out') q = q.eq('source_shop_id', sid);
      if (f.direction === 'in') q = q.eq('target_shop_id', sid);
      if (f.status) q = q.eq('status', f.status);
      if (f.from) q = q.gte('created_at', dayStartISO(f.from));
      if (f.to) q = q.lte('created_at', dayEndISO(f.to));
      q = q.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }
      container.querySelector('#tog-count').textContent = plural(count ?? 0, 'transfer');
      const open = (rid) => { window.location.hash = `${BASE}?view=detail&id=${rid}`; };
      renderDataTable({
        targetId: 'tog-table',
        columns: [
          { label: 'Transfer #', key: 'transfer_number', render: (v) => `<strong>${esc(v)}</strong>` },
          { label: 'Created', key: 'created_at', render: (d) => fmtDateTime(d) },
          { label: 'From', key: 'source_shop', render: (s) => esc(s?.name || '-') },
          { label: 'To', key: 'target_shop', render: (s) => esc(s?.name || '-') },
          { label: 'Direction', key: 'source_shop_id', render: (v) => (v === activeShop ? 'Outgoing' : 'Incoming') },
          { label: 'Created by', key: 'profiles', render: (p) => esc(p?.full_name || '-') },
          { label: 'Status', key: 'status', render: (s) => badge(s) },
        ],
        data: rows || [], actionLabel: 'View', onRowClick: open, onAction: (a, rid) => open(rid),
      });
      pager(container.querySelector('#tog-pager'), { page, pageSize: PAGE_SIZE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  // =========================== NEW ===========================
  async function renderEditor() {
    if (!canManage) { window.location.hash = BASE; return; }
    const shopId = activeShop || NIL_UUID;
    container.innerHTML = loadingState(`Loading...`);
    const [{ data: shops }, { data: products }, { data: inv }, number] = await Promise.all([
      supabase.from('shops').select('id, name').order('name'),
      supabase.from('products').select('id, name, sku, barcode, cost_price').eq('shop_id', shopId).eq('is_active', true).is('deleted_at', null).order('name').limit(5000),
      supabase.from('inventory').select('product_id, quantity_on_hand').eq('shop_id', shopId).limit(10000),
      peekDocNumber(activeShop, 'TOG'),
    ]);
    const mine = (shops || []).find((s) => s.id === activeShop);
    const others = (shops || []).filter((s) => s.id !== activeShop);
    if (!others.length) {
      container.innerHTML = `${docHeader({ title: 'New transfer', backHref: BASE })}<div class="doc-card">You need at least one other shop in your organisation to transfer goods to.</div>`;
      return icons();
    }
    const onHand = new Map((inv || []).map((r) => [r.product_id, Number(r.quantity_on_hand || 0)]));

    container.innerHTML = `
      ${docHeader({ title: 'New transfer of goods', backHref: BASE })}
      <div class="doc-card"><div class="doc-grid">
        <div class="form-group"><label>Transfer number</label><input type="text" id="f-number" value="${esc(number)}" maxlength="40" title="Suggested automatically - you can edit it" /></div>
        <div class="form-group"><label>From (this shop)</label><input type="text" value="${esc(mine?.name || 'This shop')}" disabled /></div>
        <div class="form-group"><label>To *</label><select id="f-target"><option value="">Select shop...</option>${others.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div class="form-group"><label>Notes</label><input type="text" id="f-notes" placeholder="e.g. Restock for weekend" /></div>
      </div></div>
      <div class="doc-card"><h4>Items to send</h4><div id="grid"></div></div>
      <div class="doc-footer">
        <div class="text-base" id="foot-totals">No items yet</div>
        <div class="row-sm wrap">
          <a class="btn btn-outline" href="${BASE}" id="btn-cancel">Cancel</a>
          <button class="btn btn-outline" id="btn-draft">Save as draft</button>
          <button class="btn btn-primary" id="btn-dispatch">Save and dispatch now</button>
        </div>
      </div>`;
    icons();
    const grid = createLineGrid({
      container: container.querySelector('#grid'), products: products || [], onHand,
      qtyLabel: 'Qty to send', showCost: false, limitToOnHand: true, allowNewProduct: false,
      onChange: () => { const t = grid.totals(); container.querySelector('#foot-totals').innerHTML = `<strong>${qtyFmt(t.units)}</strong> units`; },
    });
    grid.focusSearch();
    const guard = (e) => { if (grid.isDirty() && !confirm('Discard this transfer? Nothing has been saved yet.')) e.preventDefault(); };
    container.querySelector('#doc-back-link').addEventListener('click', guard);
    container.querySelector('#btn-cancel').addEventListener('click', guard);

    const btns = [container.querySelector('#btn-draft'), container.querySelector('#btn-dispatch')];
    async function save(dispatchNow) {
      const target = container.querySelector('#f-target').value;
      if (!target) return Toast.error('Select the shop you are sending to.');
      const errs = grid.validate();
      if (errs.length) return Toast.error(errs[0]);
      btns.forEach((b) => (b.disabled = true));
      const typed = container.querySelector('#f-number').value.trim();
      const { data: t, error } = await supabase.from('stock_transfers').insert([{
        source_shop_id: activeShop, target_shop_id: target, status: 'pending',
        transfer_number: typed === number ? null : typed,
        initiated_by: globalState.user?.id, notes: container.querySelector('#f-notes').value.trim() || null,
      }]).select().single();
      if (error) { btns.forEach((b) => (b.disabled = false)); return Toast.error(error.code === '23505' ? 'That transfer number is already used.' : error.message); }
      const { error: itemsErr } = await supabase.from('stock_transfer_items').insert(
        grid.getLines().map((l) => ({ transfer_id: t.id, product_id: l.product_id, quantity: l.quantity })));
      if (itemsErr) {
        await supabase.from('stock_transfers').delete().eq('id', t.id);
        btns.forEach((b) => (b.disabled = false));
        return Toast.error(itemsErr.message);
      }
      if (dispatchNow) {
        const { error: dErr } = await supabase.rpc('dispatch_transfer', { p_transfer_id: t.id });
        if (dErr) Toast.error(`Saved as a draft, but it could not be dispatched: ${dErr.message}`);
        else Toast.success(`${t.transfer_number} dispatched. Stock has left this shop.`);
      } else {
        Toast.success(`${t.transfer_number} saved as a draft. No stock has moved yet.`);
      }
      window.location.hash = `${BASE}?view=detail&id=${t.id}`;
    }
    btns[0].onclick = () => save(false);
    btns[1].onclick = () => save(true);
  }

  // =========================== DETAIL ===========================
  async function renderDetail() {
    container.innerHTML = loadingState(`Loading...`);
    const { data: t, error } = await supabase.from('stock_transfers')
      .select('*, source_shop:shops!source_shop_id(name), target_shop:shops!target_shop_id(name), profiles(full_name)')
      .eq('id', id).maybeSingle();
    if (error || !t) {
      container.innerHTML = `${docHeader({ title: 'Transfer not found', backHref: BASE })}<p class="text-danger">${esc(error?.message || 'This transfer does not exist or you do not have access.')}</p>`;
      return icons();
    }
    const { data: items } = await supabase.from('stock_transfer_items').select('*, products(name, sku, barcode)').eq('transfer_id', id);
    const rows = items || [];
    const nameOf = (i) => i.product_name || i.products?.name || 'Product';
    const isSource = t.source_shop_id === activeShop;
    const isTarget = t.target_shop_id === activeShop;
    const units = rows.reduce((s, i) => s + Number(i.quantity), 0);
    const showRecv = t.status === 'completed';
    const canReceive = canManage && isTarget && t.status === 'in_transit';
    const canDispatch = canManage && isSource && t.status === 'pending';
    const canCancel = canManage && isSource && (t.status === 'pending' || t.status === 'in_transit');

    container.innerHTML = `
      ${docHeader({
        title: esc(t.transfer_number), backHref: BASE, badgeHtml: badge(t.status),
        actionsHtml: `<button class="btn btn-outline" id="btn-print"><i data-lucide="printer"></i> Print</button>
          ${canDispatch ? `<button class="btn btn-primary" id="btn-dispatch">Dispatch</button>` : ''}
          ${canCancel ? `<button class="btn btn-outline text-danger" id="btn-cancel-t">${t.status === 'pending' ? 'Cancel draft' : 'Cancel and return stock'}</button>` : ''}`,
      })}
      ${t.status === 'cancelled' ? `<div class="doc-banner">Cancelled ${t.cancelled_at ? fmtDateTime(t.cancelled_at) : ''}${t.cancel_reason ? ` - ${esc(t.cancel_reason)}` : ''}.</div>` : ''}
      ${t.status === 'in_transit' && isTarget ? `<div class="doc-banner is-warn">These goods are on their way to you. Check them below and confirm what you received.</div>` : ''}
      <div class="doc-card">${docMeta([
        ['From', t.source_shop?.name], ['To', t.target_shop?.name], ['Created', fmtDateTime(t.created_at)], ['Created by', t.profiles?.full_name],
        ['Dispatched', t.dispatched_at ? fmtDateTime(t.dispatched_at) : ''], ['Received', t.status === 'completed' ? fmtDateTime(t.completed_at) : ''], ['Notes', t.notes],
      ])}</div>
      <div class="doc-card"><h4>Items</h4>
        <div class="table-wrap"><table class="doc-lines">
          <thead><tr><th>#</th><th>Product</th><th class="num">Sent</th>${showRecv ? '<th class="num">Received</th><th class="num">Short</th>' : ''}${canReceive ? '<th class="num">Receive</th>' : ''}</tr></thead>
          <tbody>${rows.map((i, n) => `<tr data-item="${i.id}"><td>${n + 1}</td>
            <td><strong>${esc(nameOf(i))}</strong>${i.product_barcode || i.products?.barcode ? `<br><small class="text-muted">${esc(i.product_barcode || i.products?.barcode)}</small>` : ''}</td>
            <td class="num">${qtyFmt(i.quantity)}</td>
            ${showRecv ? `<td class="num">${i.received_quantity == null ? qtyFmt(i.quantity) : qtyFmt(i.received_quantity)}</td><td class="num">${qtyFmt(i.quantity - (i.received_quantity ?? i.quantity))}</td>` : ''}
            ${canReceive ? `<td class="col-130"><input type="number" class="rc-qty" min="0" max="${i.quantity}" step="any" value="${i.quantity}" /></td>` : ''}</tr>`).join('')}
          </tbody>
          <tfoot><tr><td colspan="2">${rows.length} item(s)</td><td class="num">${qtyFmt(units)}</td>${showRecv ? '<td></td><td></td>' : ''}${canReceive ? '<td></td>' : ''}</tr></tfoot>
        </table></div>
        ${canReceive ? `<div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:14px;flex-wrap:wrap;">
          <small class="text-muted">Anything you do not receive is returned to ${esc(t.source_shop?.name || 'the sending shop')}'s stock.</small>
          <button class="btn btn-primary" id="btn-receive">Confirm receipt and add to stock</button></div>` : ''}
      </div>`;
    icons();

    const run = async (btn, fn, okMsg) => {
      btn.disabled = true;
      const { error: err } = await fn();
      if (err) { btn.disabled = false; return Toast.error(err.message); }
      Toast.success(okMsg);
      renderDetail();
    };
    container.querySelector('#btn-print').onclick = () => printDocument(`Transfer ${t.transfer_number}`, `
      <h2>Transfer of Goods ${esc(t.transfer_number)}</h2>
      <div class="meta"><div>From: ${esc(t.source_shop?.name || '-')}</div><div>To: ${esc(t.target_shop?.name || '-')}</div>
      <div>Created: ${esc(fmtDateTime(t.created_at))}</div><div>Status: ${esc((ST[t.status] || [t.status])[0])}</div></div>
      <table><thead><tr><th>#</th><th>Product</th><th class="r">Sent</th>${showRecv ? '<th class="r">Received</th>' : ''}</tr></thead><tbody>
      ${rows.map((i, n) => `<tr><td>${n + 1}</td><td>${esc(nameOf(i))}</td><td class="r">${qtyFmt(i.quantity)}</td>${showRecv ? `<td class="r">${qtyFmt(i.received_quantity ?? i.quantity)}</td>` : ''}</tr>`).join('')}
      </tbody><tfoot><tr><td colspan="2">Total</td><td class="r">${qtyFmt(units)}</td>${showRecv ? '<td></td>' : ''}</tr></tfoot></table>
      ${t.notes ? `<p>Notes: ${esc(t.notes)}</p>` : ''}`);

    const dBtn = container.querySelector('#btn-dispatch');
    if (dBtn) dBtn.onclick = async () => {
      if (!(await confirmDialog({ title: 'Dispatch?', message: `Dispatch ${t.transfer_number}? ${qtyFmt(units)} unit(s) will be removed from ${t.source_shop?.name || 'this shop'} now.`, confirmLabel: 'Dispatch' }))) return;
      run(dBtn, () => supabase.rpc('dispatch_transfer', { p_transfer_id: id }), 'Dispatched. Stock has left this shop.');
    };
    const cBtn = container.querySelector('#btn-cancel-t');
    if (cBtn) cBtn.onclick = () => {
      const reason = prompt(t.status === 'pending' ? 'Reason for cancelling this draft?' : 'Reason for cancelling? The stock will be put back in this shop.');
      if (reason === null) return;
      run(cBtn, () => supabase.rpc('cancel_transfer', { p_transfer_id: id, p_reason: reason.trim() || null }), 'Transfer cancelled.');
    };
    const rBtn = container.querySelector('#btn-receive');
    if (rBtn) rBtn.onclick = async () => {
      const received = [...container.querySelectorAll('tr[data-item]')].map((tr) => ({
        item_id: tr.dataset.item, qty: Number(tr.querySelector('.rc-qty').value),
      }));
      const bad = received.find((r) => !(r.qty >= 0));
      if (bad) return Toast.error('Enter a valid received quantity for every item.');
      const short = rows.filter((i) => (received.find((r) => r.item_id === i.id)?.qty ?? i.quantity) < i.quantity).length;
      if (short && !(await confirmDialog({ title: 'Continue?', message: `${short} item(s) are short. The missing quantity goes back to the sending shop. Continue?`, confirmLabel: 'Continue' }))) return;
      run(rBtn, () => supabase.rpc('receive_transfer', { p_transfer_id: id, p_received: received }), 'Received. Stock added to this shop.');
    };
  }

  if (view === 'new') await renderEditor();
  else if (view === 'detail' && id) await renderDetail();
  else await renderList();
  return () => cleanups.forEach((fn) => fn && fn());
}
