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
  esc, money, qtyFmt, ensureDocStyles, docHeader, listToolbar, pager, printDocument, dayStartISO, dayEndISO, statusBadge, runAction,
} from '../components/DocPage.js';
import { createLineGrid } from '../components/LineGrid.js';

const BASE = '#purchase-return-note';
const PAGE_SIZE = 25;
const ST = { draft: ['Draft', 'draft'], dispatched: ['Dispatched', 'transit'], credited: ['Credited', 'posted'], cancelled: ['Cancelled', 'cancelled'] };
const badge = (s) => statusBadge(ST, s);

export async function mount(container, activeTab, queryParams) {
  ensureDocStyles();
  const view = queryParams?.get('view') || 'list';
  const id = queryParams?.get('id');
  const cleanups = [];
  const icons = () => window.lucide && window.lucide.createIcons();
  const canManage = hasRight('inventory.manage');

  async function renderList() {
    container.innerHTML = `
      <div class="page-bar">
        <div class="page-bar-meta"><span class="badge badge-teal" id="prn-count">0</span></div>
        <div class="page-bar-actions">${canManage ? `<a class="btn btn-primary" href="${BASE}?view=new"><i data-lucide="plus"></i> New return</a>` : ''}</div>
      </div>
      <div class="chart-box flush"><div id="prn-toolbar"></div><div class="table-wrap"><div id="prn-table"></div></div><div id="prn-pager"></div></div>`;
    icons();
    const { data: suppliers } = await supabase.from('suppliers').select('id, name').eq('shop_id', globalState.activeShopId || NIL_UUID).order('name');
    let page = 0;
    const tb = listToolbar(container.querySelector('#prn-toolbar'), {
      searchPlaceholder: 'PRN number or reason',
      selects: [
        { key: 'supplier', label: 'Supplier', options: [['', 'All suppliers'], ...(suppliers || []).map((s) => [s.id, s.name])] },
        { key: 'status', label: 'Status', options: [['', 'All'], ['draft', 'Draft'], ['dispatched', 'Dispatched'], ['credited', 'Credited'], ['cancelled', 'Cancelled']] },
      ],
      onChange: () => { page = 0; load(); },
    });
    cleanups.push(() => tb.destroy());
    async function load() {
      const f = tb.getValues();
      const tableEl = container.querySelector('#prn-table');
      tableEl.innerHTML = loadingState('Loading purchase returns…');
      let q = supabase.from('purchase_return_notes').select('*, suppliers(name), profiles(full_name)', { count: 'exact' }).order('created_at', { ascending: false });
      q = scoped(q);
      if (f.search) { const s = f.search.replace(/[%,()*]/g, ' ').trim(); if (s) q = q.or(`prn_number.ilike.%${s}%,return_reason.ilike.%${s}%`); }
      if (f.supplier) q = q.eq('supplier_id', f.supplier);
      if (f.status) q = q.eq('status', f.status);
      if (f.from) q = q.gte('created_at', dayStartISO(f.from));
      if (f.to) q = q.lte('created_at', dayEndISO(f.to));
      q = q.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }
      const totals = {};
      if (rows?.length) {
        const { data: its } = await supabase.from('prn_items').select('prn_id, quantity, unit_cost').in('prn_id', rows.map((r) => r.id));
        (its || []).forEach((i) => { totals[i.prn_id] = (totals[i.prn_id] || 0) + Number(i.quantity) * Number(i.unit_cost); });
      }
      container.querySelector('#prn-count').textContent = plural(count ?? 0, 'return');
      const open = (rid) => { window.location.hash = `${BASE}?view=detail&id=${rid}`; };
      renderDataTable({
        targetId: 'prn-table',
        columns: [
          { label: 'PRN #', key: 'prn_number', render: (v) => `<strong>${esc(v)}</strong>` },
          { label: 'Created', key: 'created_at', render: (d) => fmtDateTime(d) },
          { label: 'Supplier', key: 'suppliers', render: (s) => esc(s?.name || '-') },
          { label: 'Reason', key: 'return_reason', render: (r) => esc(r || '-') },
          { label: 'Value', key: 'id', align: 'right', render: (rid) => money(totals[rid] || 0) },
          { label: 'Status', key: 'status', render: (s) => badge(s) },
        ],
        data: rows || [], actionLabel: 'View', onRowClick: open, onAction: (a, rid) => open(rid),
      });
      pager(container.querySelector('#prn-pager'), { page, pageSize: PAGE_SIZE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  async function renderEditor() {
    if (!canManage) { window.location.hash = BASE; return; }
    const shopId = globalState.activeShopId || NIL_UUID;
    container.innerHTML = loadingState(`Loading...`);
    const [{ data: suppliers }, { data: products }, { data: inv }, number] = await Promise.all([
      supabase.from('suppliers').select('id, name').eq('shop_id', shopId).order('name'),
      supabase.from('products').select('id, name, sku, barcode, cost_price').eq('shop_id', shopId).eq('is_active', true).is('deleted_at', null).order('name').limit(5000),
      supabase.from('inventory').select('product_id, quantity_on_hand').eq('shop_id', shopId).limit(10000),
      peekDocNumber(globalState.activeShopId, 'PRN'),
    ]);
    const onHand = new Map((inv || []).map((r) => [r.product_id, Number(r.quantity_on_hand || 0)]));
    container.innerHTML = `
      ${docHeader({ title: 'New purchase return', backHref: BASE })}
      <div class="doc-card"><div class="doc-grid">
        <div class="form-group"><label>PRN number</label><input type="text" id="f-number" value="${esc(number)}" maxlength="40" title="Suggested automatically - you can edit it" /></div>
        <div class="form-group"><label>Supplier *</label><select id="f-supplier"><option value="">Select supplier...</option>${(suppliers || []).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div class="form-group span-2"><label>Return reason *</label><input type="text" id="f-reason" placeholder="e.g. Damaged goods / Expired items / Wrong specification" /></div>
      </div></div>
      <div class="doc-card"><h4>Items to return</h4><div id="grid"></div></div>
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
      container: container.querySelector('#grid'), products: products || [], onHand, qtyLabel: 'Qty to return', costLabel: 'Unit cost',
      limitToOnHand: true, allowNewProduct: false,
      onChange: () => { const t = grid.totals(); container.querySelector('#foot-totals').innerHTML = `<strong>${qtyFmt(t.units)}</strong> units &nbsp;|&nbsp; Value <strong>${money(t.amount)}</strong>`; },
    });
    grid.focusSearch();
    const guard = (e) => { if (grid.isDirty() && !confirm('Discard this return? Nothing has been saved yet.')) e.preventDefault(); };
    container.querySelector('#doc-back-link').addEventListener('click', guard);
    container.querySelector('#btn-cancel').addEventListener('click', guard);
    const btns = [container.querySelector('#btn-draft'), container.querySelector('#btn-dispatch')];
    async function save(dispatchNow) {
      const supplierId = container.querySelector('#f-supplier').value;
      const reason = container.querySelector('#f-reason').value.trim();
      if (!supplierId) return Toast.error('Select the supplier.');
      if (!reason) return Toast.error('Enter the reason for the return.');
      const errs = grid.validate(); if (errs.length) return Toast.error(errs[0]);
      btns.forEach((b) => (b.disabled = true));
      const typed = container.querySelector('#f-number').value.trim();
      const { data: prn, error } = await supabase.from('purchase_return_notes').insert([{
        shop_id: globalState.activeShopId, prn_number: typed === number ? null : typed, supplier_id: supplierId,
        return_reason: reason, status: 'draft', created_by: globalState.user?.id }]).select().single();
      if (error) { btns.forEach((b) => (b.disabled = false)); return Toast.error(error.code === '23505' ? 'That PRN number is already used.' : error.message); }
      const { error: iErr } = await supabase.from('prn_items').insert(grid.getLines().map((l) => ({ prn_id: prn.id, product_id: l.product_id, quantity: l.quantity, unit_cost: l.unit_cost })));
      if (iErr) { await supabase.from('purchase_return_notes').delete().eq('id', prn.id); btns.forEach((b) => (b.disabled = false)); return Toast.error(iErr.message); }
      if (dispatchNow) {
        const { error: dErr } = await supabase.from('purchase_return_notes').update({ status: 'dispatched', dispatched_at: new Date().toISOString() }).eq('id', prn.id);
        if (dErr) Toast.error(`Saved as a draft, but it could not be dispatched: ${dErr.message}`);
        else Toast.success(`${prn.prn_number} dispatched. Stock has been deducted.`);
      } else Toast.success(`${prn.prn_number} saved as a draft. No stock has moved yet.`);
      window.location.hash = `${BASE}?view=detail&id=${prn.id}`;
    }
    btns[0].onclick = () => save(false);
    btns[1].onclick = () => save(true);
  }

  async function renderDetail() {
    container.innerHTML = loadingState(`Loading...`);
    const { data: prn, error } = await supabase.from('purchase_return_notes').select('*, suppliers(name), profiles(full_name)').eq('id', id).maybeSingle();
    if (error || !prn) {
      container.innerHTML = `${docHeader({ title: 'Return note not found', backHref: BASE })}<p class="text-danger">${esc(error?.message || 'Not found or no access.')}</p>`;
      return icons();
    }
    const { data: items } = await supabase.from('prn_items').select('*, products(name, sku)').eq('prn_id', id);
    const rows = items || [];
    const units = rows.reduce((t, i) => t + Number(i.quantity), 0);
    const total = rows.reduce((t, i) => t + Number(i.quantity) * Number(i.unit_cost), 0);
    const st = prn.status;
    container.innerHTML = `
      ${docHeader({
        title: esc(prn.prn_number), backHref: BASE, badgeHtml: badge(st),
        actionsHtml: `<button class="btn btn-outline" id="btn-print"><i data-lucide="printer"></i> Print</button>
          ${canManage && st === 'draft' ? `<button class="btn btn-primary" id="btn-dispatch">Dispatch</button><button class="btn btn-outline text-danger" id="btn-cancel-prn">Cancel draft</button>` : ''}
          ${canManage && st === 'dispatched' ? `<button class="btn btn-primary" id="btn-credit">Mark as credited</button><button class="btn btn-outline text-danger" id="btn-cancel-prn">Cancel and restore stock</button>` : ''}`,
      })}
      ${st === 'cancelled' ? `<div class="doc-banner">This return was cancelled.</div>` : ''}
      <div class="doc-card">${docMeta([
        ['Supplier', prn.suppliers?.name], ['Created', fmtDateTime(prn.created_at)], ['Created by', prn.profiles?.full_name],
        ['Dispatched', prn.dispatched_at ? fmtDateTime(prn.dispatched_at) : ''], ['Reason', prn.return_reason],
      ])}</div>
      <div class="doc-card"><h4>Items</h4><div class="table-wrap"><table class="doc-lines">
        <thead><tr><th>#</th><th>Product</th><th class="num">Qty returned</th><th class="num">Unit cost</th><th class="num">Line total</th></tr></thead>
        <tbody>${rows.map((i, n) => `<tr><td>${n + 1}</td><td><strong>${esc(i.products?.name || 'Product')}</strong></td><td class="num">${qtyFmt(i.quantity)}</td><td class="num">${money(i.unit_cost)}</td><td class="num">${money(i.quantity * i.unit_cost)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td colspan="2">${rows.length} item(s)</td><td class="num">${qtyFmt(units)}</td><td></td><td class="num">${money(total)}</td></tr></tfoot>
      </table></div>
      ${st === 'draft' ? `<p class="text-note note-block">Stock is removed when you dispatch this return.</p>` : ''}</div>`;
    icons();
    const update = (patch) => supabase.from('purchase_return_notes').update(patch).eq('id', id);
    const bind = (sel, fn) => { const b = container.querySelector(sel); if (b) b.onclick = () => fn(b); };
    bind('#btn-dispatch', async (b) => { if (await confirmDialog({ title: 'Dispatch?', message: `Dispatch ${prn.prn_number}? ${qtyFmt(units)} unit(s) will be deducted from stock now.`, confirmLabel: 'Dispatch' })) runAction(b, () => update({ status: 'dispatched', dispatched_at: new Date().toISOString() }), 'Dispatched. Stock deducted.', renderDetail); });
    bind('#btn-credit', async (b) => { if (await confirmDialog({ title: 'Please confirm', message: 'Mark this return as credited by the supplier?', confirmLabel: 'Mark as credited' })) runAction(b, () => update({ status: 'credited' }), 'Marked as credited.', renderDetail); });
    bind('#btn-cancel-prn', async (b) => {
      const msg = st === 'draft' ? 'Cancel this draft?' : 'Cancel this return? The stock will be put back.';
      if (await confirmDialog({ title: 'Are you sure?', message: msg, confirmLabel: 'Confirm' })) runAction(b, () => update({ status: 'cancelled' }), 'Return cancelled.', renderDetail);
    });
    container.querySelector('#btn-print').onclick = () => printDocument(`PRN ${prn.prn_number}`, `
      <h2>Purchase Return Note ${esc(prn.prn_number)}</h2>
      <div class="meta"><div>Supplier: ${esc(prn.suppliers?.name || '-')}</div><div>Date: ${esc(fmtDateTime(prn.created_at))}</div>
      <div>Reason: ${esc(prn.return_reason || '-')}</div><div>Status: ${esc((ST[st] || [st])[0])}</div></div>
      <table><thead><tr><th>#</th><th>Product</th><th class="r">Qty</th><th class="r">Unit cost</th><th class="r">Total</th></tr></thead><tbody>
      ${rows.map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.products?.name || '')}</td><td class="r">${qtyFmt(i.quantity)}</td><td class="r">${money(i.unit_cost)}</td><td class="r">${money(i.quantity * i.unit_cost)}</td></tr>`).join('')}
      </tbody><tfoot><tr><td colspan="2">Total</td><td class="r">${qtyFmt(units)}</td><td></td><td class="r">${money(total)}</td></tr></tfoot></table>`);
  }

  if (view === 'new') await renderEditor(); else if (view === 'detail' && id) await renderDetail(); else await renderList();
  return () => cleanups.forEach((fn) => fn && fn());
}
