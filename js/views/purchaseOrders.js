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

const BASE = '#purchase-orders';
const PAGE_SIZE = 25;
const ST = { draft: ['Draft', 'draft'], ordered: ['Ordered', 'transit'], received: ['Received', 'posted'], cancelled: ['Cancelled', 'cancelled'] };
const badge = (s) => statusBadge(ST, s);

export async function mount(container, activeTab, queryParams) {
  ensureDocStyles();
  const view = queryParams?.get('view') || 'list';
  const id = queryParams?.get('id');
  const cleanups = [];
  const icons = () => window.lucide && window.lucide.createIcons();
  const canManage = hasRight('inventory.manage');

  // =========================== LIST ===========================
  async function renderList() {
    container.innerHTML = `
      <div class="page-bar">
        <div class="page-bar-meta"><span class="badge badge-teal" id="po-count">0</span></div>
        <div class="page-bar-actions">${canManage ? `<a class="btn btn-primary" href="${BASE}?view=new"><i data-lucide="plus"></i> New purchase order</a>` : ''}</div>
      </div>
      <div class="chart-box flush">
        <div id="po-toolbar"></div><div class="table-wrap"><div id="po-table"></div></div><div id="po-pager"></div>
      </div>`;
    icons();
    const { data: suppliers } = await supabase.from('suppliers').select('id, name').eq('shop_id', globalState.activeShopId || NIL_UUID).order('name');
    let page = 0;
    const tb = listToolbar(container.querySelector('#po-toolbar'), {
      searchPlaceholder: 'PO number',
      selects: [
        { key: 'supplier', label: 'Supplier', options: [['', 'All suppliers'], ...(suppliers || []).map((s) => [s.id, s.name])] },
        { key: 'status', label: 'Status', options: [['', 'All'], ['draft', 'Draft'], ['ordered', 'Ordered'], ['received', 'Received'], ['cancelled', 'Cancelled']] },
      ],
      onChange: () => { page = 0; load(); },
    });
    cleanups.push(() => tb.destroy());

    async function load() {
      const f = tb.getValues();
      const tableEl = container.querySelector('#po-table');
      tableEl.innerHTML = loadingState('Loading purchase orders…');
      let q = supabase.from('purchase_orders').select('*, suppliers(name), profiles(full_name)', { count: 'exact' }).order('created_at', { ascending: false });
      q = scoped(q);
      if (f.search) { const s = f.search.replace(/[%,()*]/g, ' ').trim(); if (s) q = q.ilike('po_number', `%${s}%`); }
      if (f.supplier) q = q.eq('supplier_id', f.supplier);
      if (f.status) q = q.eq('status', f.status);
      if (f.from) q = q.gte('created_at', dayStartISO(f.from));
      if (f.to) q = q.lte('created_at', dayEndISO(f.to));
      q = q.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }
      const prog = {};
      if (rows?.length) {
        const { data: its } = await supabase.from('purchase_order_items').select('po_id, quantity_ordered, quantity_received').in('po_id', rows.map((r) => r.id));
        (its || []).forEach((i) => { const p = (prog[i.po_id] ||= { o: 0, r: 0 }); p.o += Number(i.quantity_ordered); p.r += Number(i.quantity_received || 0); });
      }
      container.querySelector('#po-count').textContent = plural(count ?? 0, 'purchase order');
      const open = (rid) => { window.location.hash = `${BASE}?view=detail&id=${rid}`; };
      renderDataTable({
        targetId: 'po-table',
        columns: [
          { label: 'PO #', key: 'po_number', render: (v) => `<strong>${esc(v)}</strong>` },
          { label: 'Created', key: 'created_at', render: (d) => fmtDateTime(d) },
          { label: 'Supplier', key: 'suppliers', render: (s) => esc(s?.name || '-') },
          { label: 'Expected', key: 'expected_date', render: (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString() : '-') },
          { label: 'Received', key: 'id', render: (rid) => (prog[rid] ? `${qtyFmt(prog[rid].r)} / ${qtyFmt(prog[rid].o)}` : '-') },
          { label: 'Total', key: 'total_amount', align: 'right', render: (v) => money(v) },
          { label: 'Status', key: 'status', render: (s) => badge(s) },
        ],
        data: rows || [], actionLabel: 'View', onRowClick: open, onAction: (a, rid) => open(rid),
      });
      pager(container.querySelector('#po-pager'), { page, pageSize: PAGE_SIZE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  // =========================== NEW ===========================
  async function renderEditor() {
    if (!canManage) { window.location.hash = BASE; return; }
    const shopId = globalState.activeShopId || NIL_UUID;
    container.innerHTML = loadingState(`Loading...`);
    const [{ data: suppliers }, { data: products }, { data: inv }, number] = await Promise.all([
      supabase.from('suppliers').select('id, name').eq('shop_id', shopId).order('name'),
      supabase.from('products').select('id, name, sku, barcode, cost_price, retail_price').eq('shop_id', shopId).eq('is_active', true).is('deleted_at', null).order('name').limit(5000),
      supabase.from('inventory').select('product_id, quantity_on_hand').eq('shop_id', shopId).limit(10000),
      peekDocNumber(globalState.activeShopId, 'PO'),
    ]);
    const onHand = new Map((inv || []).map((r) => [r.product_id, Number(r.quantity_on_hand || 0)]));
    container.innerHTML = `
      ${docHeader({ title: 'New purchase order', backHref: BASE })}
      <div class="doc-card"><div class="doc-grid">
        <div class="form-group"><label>PO number</label><input type="text" id="f-number" value="${esc(number)}" maxlength="40" title="Suggested automatically - you can edit it" /></div>
        <div class="form-group"><label>Supplier *</label><select id="f-supplier"><option value="">Select supplier...</option>${(suppliers || []).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
        <div class="form-group"><label>Expected delivery</label><input type="date" id="f-expected" /></div>
        <div class="form-group"><label>Notes</label><input type="text" id="f-notes" placeholder="e.g. Payment terms, delivery instructions" /></div>
      </div></div>
      <div class="doc-card"><h4>Items to order <small class="text-note">- products you don't stock yet can be added with "+ New product"</small></h4><div id="grid"></div></div>
      <div class="doc-footer">
        <div class="text-base" id="foot-totals">No items yet</div>
        <div class="row-sm wrap">
          <a class="btn btn-outline" href="${BASE}" id="btn-cancel">Cancel</a>
          <button class="btn btn-outline" id="btn-draft">Save as draft</button>
          <button class="btn btn-primary" id="btn-order">Save and mark as ordered</button>
        </div>
      </div>`;
    icons();
    const grid = createLineGrid({
      container: container.querySelector('#grid'), products: products || [], onHand, qtyLabel: 'Qty ordered', costLabel: 'Unit cost',
      onChange: () => { const t = grid.totals(); container.querySelector('#foot-totals').innerHTML = `<strong>${qtyFmt(t.units)}</strong> units &nbsp;|&nbsp; Total <strong>${money(t.amount)}</strong>`; },
    });
    grid.focusSearch();
    const guard = (e) => { if (grid.isDirty() && !confirm('Discard this purchase order? Nothing has been saved yet.')) e.preventDefault(); };
    container.querySelector('#doc-back-link').addEventListener('click', guard);
    container.querySelector('#btn-cancel').addEventListener('click', guard);

    const btns = [container.querySelector('#btn-draft'), container.querySelector('#btn-order')];
    async function save(ordered) {
      const supplierId = container.querySelector('#f-supplier').value;
      if (!supplierId) return Toast.error('Select the supplier.');
      const errs = grid.validate(); if (errs.length) return Toast.error(errs[0]);
      btns.forEach((b) => (b.disabled = true));
      const typed = container.querySelector('#f-number').value.trim();
      const lines = grid.getLines();
      const { data: po, error } = await supabase.from('purchase_orders').insert([{
        shop_id: globalState.activeShopId, po_number: typed === number ? null : typed, supplier_id: supplierId,
        status: ordered ? 'ordered' : 'draft', total_amount: grid.totals().amount,
        notes: container.querySelector('#f-notes').value.trim() || null, created_by: globalState.user?.id,
        expected_date: container.querySelector('#f-expected').value || null,
      }]).select().single();
      if (error) { btns.forEach((b) => (b.disabled = false)); return Toast.error(error.code === '23505' ? 'That PO number is already used.' : error.message); }
      const { error: iErr } = await supabase.from('purchase_order_items').insert(lines.map((l) => ({
        po_id: po.id, product_id: l.product_id, quantity_ordered: l.quantity, unit_cost: l.unit_cost, total_cost: l.quantity * l.unit_cost })));
      if (iErr) { await supabase.from('purchase_orders').delete().eq('id', po.id); btns.forEach((b) => (b.disabled = false)); return Toast.error(iErr.message); }
      Toast.success(`${po.po_number} ${ordered ? 'saved and marked as ordered' : 'saved as a draft'}.`);
      window.location.hash = `${BASE}?view=detail&id=${po.id}`;
    }
    btns[0].onclick = () => save(false);
    btns[1].onclick = () => save(true);
  }

  // =========================== DETAIL ===========================
  async function renderDetail() {
    container.innerHTML = loadingState(`Loading...`);
    const { data: po, error } = await supabase.from('purchase_orders').select('*, suppliers(name), profiles(full_name)').eq('id', id).maybeSingle();
    if (error || !po) {
      container.innerHTML = `${docHeader({ title: 'Purchase order not found', backHref: BASE })}<p class="text-danger">${esc(error?.message || 'Not found or no access.')}</p>`;
      return icons();
    }
    const [{ data: items }, { data: grns }] = await Promise.all([
      supabase.from('purchase_order_items').select('*, products(name, sku)').eq('po_id', id),
      supabase.from('goods_received_notes').select('id, grn_number, received_at, status').eq('po_id', id).order('received_at', { ascending: false }),
    ]);
    const rows = items || [];
    const ordered = rows.reduce((t, i) => t + Number(i.quantity_ordered), 0);
    const received = rows.reduce((t, i) => t + Number(i.quantity_received || 0), 0);
    const total = rows.reduce((t, i) => t + Number(i.total_cost || 0), 0);
    const st = po.status;
    container.innerHTML = `
      ${docHeader({
        title: esc(po.po_number), backHref: BASE, badgeHtml: badge(st),
        actionsHtml: `<button class="btn btn-outline" id="btn-print"><i data-lucide="printer"></i> Print</button>
          ${canManage && st === 'draft' ? `<button class="btn btn-primary" id="btn-order">Mark as ordered</button><button class="btn btn-outline text-danger" id="btn-cancel-po">Cancel PO</button>` : ''}
          ${canManage && st === 'ordered' ? `<a class="btn btn-primary" href="#goods-received-note?view=new&po=${po.id}">Receive goods</a>
            ${received > 0 ? `<button class="btn btn-outline" id="btn-close-po">Close PO</button>` : `<button class="btn btn-outline text-danger" id="btn-cancel-po">Cancel PO</button>`}` : ''}`,
      })}
      <div class="doc-card">${docMeta([
        ['Supplier', po.suppliers?.name], ['Created', fmtDateTime(po.created_at)], ['Created by', po.profiles?.full_name],
        ['Expected', po.expected_date ? new Date(`${po.expected_date}T00:00:00`).toLocaleDateString() : ''], ['Received so far', `${qtyFmt(received)} of ${qtyFmt(ordered)} units`], ['Notes', po.notes],
      ])}</div>
      <div class="doc-card"><h4>Items</h4><div class="table-wrap"><table class="doc-lines">
        <thead><tr><th>#</th><th>Product</th><th class="num">Ordered</th><th class="num">Received</th><th class="num">Outstanding</th><th class="num">Unit cost</th><th class="num">Line total</th></tr></thead>
        <tbody>${rows.map((i, n) => { const got = Number(i.quantity_received || 0); const left = Math.max(0, Number(i.quantity_ordered) - got); return `
          <tr><td>${n + 1}</td><td><strong>${esc(i.products?.name || 'Product')}</strong></td><td class="num">${qtyFmt(i.quantity_ordered)}</td><td class="num">${qtyFmt(got)}</td>
          <td class="num" style="${left ? 'color:var(--color-danger);' : ''}">${qtyFmt(left)}</td><td class="num">${money(i.unit_cost)}</td><td class="num">${money(i.total_cost)}</td></tr>`; }).join('')}</tbody>
        <tfoot><tr><td colspan="2">${rows.length} item(s)</td><td class="num">${qtyFmt(ordered)}</td><td class="num">${qtyFmt(received)}</td><td></td><td></td><td class="num">${money(total)}</td></tr></tfoot>
      </table></div></div>
      <div class="doc-card"><h4>Goods received against this order</h4>
        ${(grns || []).length ? `<ul style="margin:0;padding-left:18px;font-size:.875rem;line-height:1.9;">${grns.map((g) => `<li><a href="#goods-received-note?view=detail&id=${g.id}">${esc(g.grn_number)}</a> - ${fmtDateTime(g.received_at)}${g.status === 'cancelled' ? ' <em>(cancelled)</em>' : ''}</li>`).join('')}</ul>` : '<span style="color:var(--text-muted);font-size:.875rem;">Nothing received yet.</span>'}
      </div>`;
    icons();

    const setStatus = (status) => supabase.from('purchase_orders').update({ status, updated_at: new Date().toISOString() }).eq('id', id);
    const bind = (sel, fn) => { const b = container.querySelector(sel); if (b) b.onclick = () => fn(b); };
    bind('#btn-order', (b) => runAction(b, () => setStatus('ordered'), 'Marked as ordered.', renderDetail));
    bind('#btn-cancel-po', async (b) => { if (await confirmDialog({ title: 'Cancel?', message: 'Cancel this purchase order?', confirmLabel: 'Yes, cancel', cancelLabel: 'Go back', danger: true })) runAction(b, () => setStatus('cancelled'), 'Purchase order cancelled.', renderDetail); });
    bind('#btn-close-po', async (b) => { if (await confirmDialog({ title: 'Close?', message: 'Close this PO? The remaining quantities will no longer be expected.', confirmLabel: 'Close' })) runAction(b, () => setStatus('received'), 'Purchase order closed.', renderDetail); });
    container.querySelector('#btn-print').onclick = () => printDocument(`PO ${po.po_number}`, `
      <h2>Purchase Order ${esc(po.po_number)}</h2>
      <div class="meta"><div>Supplier: ${esc(po.suppliers?.name || '-')}</div><div>Date: ${esc(fmtDateTime(po.created_at))}</div>
      <div>Expected: ${esc(po.expected_date || '-')}</div><div>Status: ${esc((ST[st] || [st])[0])}</div></div>
      <table><thead><tr><th>#</th><th>Product</th><th class="r">Qty</th><th class="r">Unit cost</th><th class="r">Total</th></tr></thead><tbody>
      ${rows.map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.products?.name || '')}</td><td class="r">${qtyFmt(i.quantity_ordered)}</td><td class="r">${money(i.unit_cost)}</td><td class="r">${money(i.total_cost)}</td></tr>`).join('')}
      </tbody><tfoot><tr><td colspan="2">Total</td><td class="r">${qtyFmt(ordered)}</td><td></td><td class="r">${money(total)}</td></tr></tfoot></table>${po.notes ? `<p>Notes: ${esc(po.notes)}</p>` : ''}`);
  }

  if (view === 'new') await renderEditor(); else if (view === 'detail' && id) await renderDetail(); else await renderList();
  return () => cleanups.forEach((fn) => fn && fn());
}
