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
  esc, money, qtyFmt, ensureDocStyles, docHeader, listToolbar, pager, printDocument, dayStartISO, dayEndISO,
} from '../components/DocPage.js';
import { createLineGrid } from '../components/LineGrid.js';

const BASE = '#goods-received-note';
const PAGE_SIZE = 25;

export async function mount(container, activeTab, queryParams) {
  ensureDocStyles();
  const view = queryParams?.get('view') || 'list';
  const id = queryParams?.get('id');
  const cleanups = [];
  const icons = () => window.lucide && window.lucide.createIcons();

  const statusBadge = (s) => `<span class="doc-status ${s === 'cancelled' ? 'cancelled' : 'posted'}">${s === 'cancelled' ? 'Cancelled' : 'Posted'}</span>`;
  const canManage = hasRight('inventory.manage');

  // =========================== LIST ===========================
  async function renderList() {
    container.innerHTML = `
      <div class="page-bar">
        <div class="page-bar-meta"><span class="badge badge-teal" id="grn-count">0</span></div>
        <div class="page-bar-actions">
          ${canManage ? `<a class="btn btn-primary" href="${BASE}?view=new"><i data-lucide="plus"></i> New GRN</a>` : ''}
        </div>
      </div>
      <div class="chart-box flush">
        <div id="grn-toolbar"></div>
        <div class="table-wrap"><div id="grn-table"></div></div>
        <div id="grn-pager"></div>
      </div>`;
    icons();

    const { data: suppliers } = await supabase.from('suppliers').select('id, name')
      .eq('shop_id', globalState.activeShopId || NIL_UUID).order('name');
    let page = 0;
    const tb = listToolbar(container.querySelector('#grn-toolbar'), {
      searchPlaceholder: 'GRN number or delivery note #',
      selects: [
        { key: 'supplier', label: 'Supplier', options: [['', 'All suppliers'], ...(suppliers || []).map((s) => [s.id, s.name])] },
        { key: 'status', label: 'Status', options: [['', 'All'], ['posted', 'Posted'], ['cancelled', 'Cancelled']] },
      ],
      onChange: () => { page = 0; load(); },
    });
    cleanups.push(() => tb.destroy());

    async function load() {
      const f = tb.getValues();
      const tableEl = container.querySelector('#grn-table');
      tableEl.innerHTML = loadingState('Loading goods received notes…');
      let q = supabase.from('goods_received_notes')
        .select('*, purchase_orders(po_number), suppliers(name), profiles(full_name)', { count: 'exact' })
        .order('received_at', { ascending: false });
      q = scoped(q);
      if (f.search) { const s = f.search.replace(/[%,()*]/g, ' ').trim(); if (s) q = q.or(`grn_number.ilike.%${s}%,delivery_note_no.ilike.%${s}%`); }
      if (f.supplier) q = q.eq('supplier_id', f.supplier);
      if (f.status) q = q.eq('status', f.status);
      if (f.from) q = q.gte('received_at', dayStartISO(f.from));
      if (f.to) q = q.lte('received_at', dayEndISO(f.to));
      q = q.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }

      // totals per GRN (separate query: does not depend on a foreign key being declared)
      const totals = {};
      if (rows?.length) {
        const { data: items } = await supabase.from('grn_items').select('grn_id, quantity_received, unit_cost').in('grn_id', rows.map((r) => r.id));
        (items || []).forEach((i) => { totals[i.grn_id] = (totals[i.grn_id] || 0) + Number(i.quantity_received) * Number(i.unit_cost); });
      }
      container.querySelector('#grn-count').textContent = plural(count ?? 0, 'GRN');
      const open = (rid) => { window.location.hash = `${BASE}?view=detail&id=${rid}`; };
      renderDataTable({
        targetId: 'grn-table',
        columns: [
          { label: 'GRN #', key: 'grn_number', render: (v) => `<strong>${esc(v)}</strong>` },
          { label: 'Date', key: 'received_at', render: (d) => fmtDateTime(d) },
          { label: 'Supplier', key: 'suppliers', render: (s) => esc(s?.name || '-') },
          { label: 'PO', key: 'purchase_orders', render: (p) => (p?.po_number ? `<code>${esc(p.po_number)}</code>` : '-') },
          { label: 'Delivery note', key: 'delivery_note_no', render: (v) => esc(v || '-') },
          { label: 'Received by', key: 'profiles', render: (p) => esc(p?.full_name || '-') },
          { label: 'Total', key: 'id', align: 'right', render: (rid) => money(totals[rid] || 0) },
          { label: 'Status', key: 'status', render: (s) => statusBadge(s) },
        ],
        data: rows || [],
        actionLabel: 'View',
        onRowClick: open,
        onAction: (a, rid) => open(rid),
      });
      pager(container.querySelector('#grn-pager'), { page, pageSize: PAGE_SIZE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  // =========================== NEW (editor) ===========================
  async function renderEditor() {
    if (!canManage) { window.location.hash = BASE; return; }
    const shopId = globalState.activeShopId || NIL_UUID;
    container.innerHTML = loadingState(`Loading...`);
    const [{ data: suppliers }, { data: pos }, { data: products }, { data: inv }, grnNumber] = await Promise.all([
      supabase.from('suppliers').select('id, name').eq('shop_id', shopId).order('name'),
      supabase.from('purchase_orders').select('id, po_number, supplier_id').eq('shop_id', shopId).eq('status', 'ordered').order('created_at', { ascending: false }).limit(200),
      supabase.from('products').select('id, name, sku, barcode, cost_price, retail_price').eq('shop_id', shopId).eq('is_active', true).is('deleted_at', null).order('name').limit(5000),
      supabase.from('inventory').select('product_id, quantity_on_hand').eq('shop_id', shopId).limit(10000),
      peekDocNumber(globalState.activeShopId, 'GRN'),
    ]);
    const onHand = new Map((inv || []).map((r) => [r.product_id, Number(r.quantity_on_hand || 0)]));
    const nowLocal = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

    container.innerHTML = `
      ${docHeader({ title: 'New Goods Received Note', backHref: BASE })}
      <div class="doc-card">
        <div class="doc-grid">
          <div class="form-group"><label>GRN number</label><input type="text" id="f-number" value="${esc(grnNumber)}" maxlength="40" title="Suggested automatically - you can edit it" /></div>
          <div class="form-group"><label>Date received</label><input type="datetime-local" id="f-date" value="${nowLocal}" /></div>
          <div class="form-group"><label>Supplier *</label>
            <select id="f-supplier"><option value="">Select supplier...</option>${(suppliers || []).map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label>Purchase order (optional)</label>
            <select id="f-po"><option value="">Direct receipt (no PO)</option>${(pos || []).map((p) => `<option value="${p.id}" data-sup="${p.supplier_id || ''}">${esc(p.po_number)}</option>`).join('')}</select></div>
          <div class="form-group"><label>Delivery note #</label><input type="text" id="f-dn" placeholder="e.g. DN-9011" /></div>
          <div class="form-group"><label>Notes</label><input type="text" id="f-notes" placeholder="e.g. Goods inspected and intact" /></div>
        </div>
      </div>
      <div class="doc-card"><h4>Items received</h4><div id="grid"></div></div>
      <div class="doc-footer">
        <div class="text-base" id="foot-totals"></div>
        <div class="row-sm">
          <a class="btn btn-outline" href="${BASE}" id="btn-cancel">Cancel</a>
          <button class="btn btn-primary" id="btn-save">Post GRN and add stock</button>
        </div>
      </div>`;
    icons();

    const grid = createLineGrid({
      container: container.querySelector('#grid'), products: products || [], onHand,
      qtyLabel: 'Qty received', costLabel: 'Unit cost',
      onChange: () => {
        const t = grid.totals();
        container.querySelector('#foot-totals').innerHTML = `<strong>${qtyFmt(t.units)}</strong> units &nbsp;|&nbsp; Total cost <strong>${money(t.amount)}</strong>`;
      },
    });
    container.querySelector('#foot-totals').innerHTML = 'No items yet';
    grid.focusSearch();

    // choosing a PO fills the supplier and the items still outstanding (ordered minus already received)
    async function fillFromPO(poId) {
      const opt = container.querySelector(`#f-po option[value="${poId}"]`);
      if (opt?.dataset.sup) container.querySelector('#f-supplier').value = opt.dataset.sup;
      const { data: pitems } = await supabase.from('purchase_order_items')
        .select('product_id, quantity_ordered, quantity_received, unit_cost').eq('po_id', poId);
      const lines = (pitems || []).map((i) => ({ product_id: i.product_id, qty: Number(i.quantity_ordered) - Number(i.quantity_received || 0), cost: i.unit_cost }))
        .filter((l) => l.qty > 0);
      const skipped = grid.setLines(lines);
      if (!lines.length) Toast.error('Everything on this purchase order has already been received.');
      else Toast.success('Items filled in from the purchase order. Change the quantities to what actually arrived.');
      if (skipped) Toast.error(`${skipped} item(s) on the PO could not be added (inactive or removed products).`);
    }
    container.querySelector('#f-po').onchange = async (e) => {
      const v = e.target.value;
      if (!v) return;
      if (grid.hasLines() && !(await confirmDialog({ title: 'Replace items?', message: 'Replace the current items with the outstanding items of this purchase order?', confirmLabel: 'Replace' }))) { e.target.value = ''; return; }
      await fillFromPO(v);
    };
    const presetPO = queryParams?.get('po');
    if (presetPO && container.querySelector(`#f-po option[value="${presetPO}"]`)) {
      container.querySelector('#f-po').value = presetPO;
      await fillFromPO(presetPO);
    }
    // leaving with unsaved lines asks first
    const guard = (e) => { if (grid.isDirty() && !confirm('Discard this GRN? Nothing has been saved yet.')) e.preventDefault(); };
    container.querySelector('#doc-back-link').addEventListener('click', guard);
    container.querySelector('#btn-cancel').addEventListener('click', guard);

    const saveBtn = container.querySelector('#btn-save');
    saveBtn.onclick = async () => {
      const supplierId = container.querySelector('#f-supplier').value;
      if (!supplierId) return Toast.error('Select the supplier.');
      const errs = grid.validate();
      if (errs.length) return Toast.error(errs[0]);

      saveBtn.disabled = true; saveBtn.textContent = 'Posting...';
      const typed = container.querySelector('#f-number').value.trim();
      const dateVal = container.querySelector('#f-date').value;
      const { data: grn, error } = await supabase.from('goods_received_notes').insert([{
        shop_id: globalState.activeShopId,
        grn_number: typed === grnNumber ? null : typed, // unchanged -> database assigns the real next number
        po_id: container.querySelector('#f-po').value || null,
        supplier_id: supplierId,
        delivery_note_no: container.querySelector('#f-dn').value.trim() || null,
        notes: container.querySelector('#f-notes').value.trim() || null,
        received_by: globalState.user?.id,
        received_at: dateVal ? new Date(dateVal).toISOString() : new Date().toISOString(),
      }]).select().single();
      if (error) {
        saveBtn.disabled = false; saveBtn.textContent = 'Post GRN and add stock';
        return Toast.error(error.code === '23505' ? 'That GRN number is already used. Change it or clear it to get the next one.' : error.message);
      }
      // stock is added by the database for each line (trigger) - same step, with ledger entries
      const { error: itemsErr } = await supabase.from('grn_items').insert(grid.getLines().map((l) => ({
        grn_id: grn.id, product_id: l.product_id, quantity_received: l.quantity, unit_cost: l.unit_cost,
      })));
      if (itemsErr) {
        await supabase.from('goods_received_notes').delete().eq('id', grn.id);
        saveBtn.disabled = false; saveBtn.textContent = 'Post GRN and add stock';
        return Toast.error(itemsErr.message);
      }
      Toast.success(`${grn.grn_number} posted and stock updated.`);
      window.location.hash = `${BASE}?view=detail&id=${grn.id}`;
    };
  }

  // =========================== DETAIL ===========================
  async function renderDetail() {
    container.innerHTML = loadingState(`Loading...`);
    const { data: grn, error } = await supabase.from('goods_received_notes')
      .select('*, purchase_orders(po_number), suppliers(name), profiles(full_name)').eq('id', id).maybeSingle();
    if (error || !grn) {
      container.innerHTML = `${docHeader({ title: 'GRN not found', backHref: BASE })}<p class="text-danger">${esc(error?.message || 'This GRN does not exist or you do not have access.')}</p>`;
      return icons();
    }
    const [{ data: items }, { data: ledger }] = await Promise.all([
      supabase.from('grn_items').select('*, products(name, sku)').eq('grn_id', id),
      supabase.from('inventory_transactions').select('product_id, balance_after, transaction_type').eq('doc_id', id).eq('transaction_type', 'purchase'),
    ]);
    const after = new Map((ledger || []).map((r) => [r.product_id, r.balance_after]));
    const status = grn.status || 'posted';
    const total = (items || []).reduce((t, i) => t + Number(i.quantity_received) * Number(i.unit_cost), 0);
    const units = (items || []).reduce((t, i) => t + Number(i.quantity_received), 0);
    const cancellable = status !== 'cancelled' && canManage;

    container.innerHTML = `
      ${docHeader({
        title: esc(grn.grn_number), backHref: BASE, badgeHtml: statusBadge(status),
        actionsHtml: `<button class="btn btn-outline" id="btn-print"><i data-lucide="printer"></i> Print</button>
                      ${cancellable ? `<button class="btn btn-outline text-danger" id="btn-cancel-grn">Cancel GRN</button>` : ''}`,
      })}
      ${status === 'cancelled' ? `<div class="doc-banner">Cancelled ${grn.cancelled_at ? fmtDateTime(grn.cancelled_at) : ''}${grn.cancel_reason ? ` - ${esc(grn.cancel_reason)}` : ''}. The stock it added was removed again.</div>` : ''}
      <div class="doc-card">${docMeta([
        ['Supplier', grn.suppliers?.name], ['Received', fmtDateTime(grn.received_at)], ['Received by', grn.profiles?.full_name],
        ['Purchase order', grn.purchase_orders?.po_number], ['Delivery note', grn.delivery_note_no], ['Notes', grn.notes],
      ])}</div>
      <div class="doc-card"><h4>Items</h4>
        <div class="table-wrap"><table class="doc-lines">
          <thead><tr><th>#</th><th>Product</th><th class="num">Qty received</th><th class="num">Unit cost</th><th class="num">Line total</th><th class="num">Stock after</th></tr></thead>
          <tbody>${(items || []).map((i, n) => `
            <tr><td>${n + 1}</td><td><strong>${esc(i.products?.name || 'Product')}</strong>${i.products?.sku ? `<br><small class="text-muted">${esc(i.products.sku)}</small>` : ''}</td>
            <td class="num">${qtyFmt(i.quantity_received)}</td><td class="num">${money(i.unit_cost)}</td>
            <td class="num">${money(i.quantity_received * i.unit_cost)}</td><td class="num">${after.has(i.product_id) ? qtyFmt(after.get(i.product_id)) : '-'}</td></tr>`).join('')}
          </tbody>
          <tfoot><tr><td colspan="2">${(items || []).length} item(s)</td><td class="num">${qtyFmt(units)}</td><td></td><td class="num">${money(total)}</td><td></td></tr></tfoot>
        </table></div>
      </div>`;
    icons();

    container.querySelector('#btn-print').onclick = () => printDocument(`GRN ${grn.grn_number}`, `
      <h2>Goods Received Note ${esc(grn.grn_number)}</h2>
      <div class="meta"><div>Supplier: ${esc(grn.suppliers?.name || '-')}</div><div>Date: ${esc(fmtDateTime(grn.received_at))}</div>
      <div>Delivery note: ${esc(grn.delivery_note_no || '-')}</div><div>PO: ${esc(grn.purchase_orders?.po_number || '-')}</div>
      <div>Received by: ${esc(grn.profiles?.full_name || '-')}</div><div>Status: ${esc(status)}</div></div>
      <table><thead><tr><th>#</th><th>Product</th><th class="r">Qty</th><th class="r">Unit cost</th><th class="r">Total</th></tr></thead><tbody>
      ${(items || []).map((i, n) => `<tr><td>${n + 1}</td><td>${esc(i.products?.name || '')}</td><td class="r">${qtyFmt(i.quantity_received)}</td><td class="r">${money(i.unit_cost)}</td><td class="r">${money(i.quantity_received * i.unit_cost)}</td></tr>`).join('')}
      </tbody><tfoot><tr><td colspan="2">Total</td><td class="r">${qtyFmt(units)}</td><td></td><td class="r">${money(total)}</td></tr></tfoot></table>
      ${grn.notes ? `<p>Notes: ${esc(grn.notes)}</p>` : ''}`);

    const cancelBtn = container.querySelector('#btn-cancel-grn');
    if (cancelBtn) cancelBtn.onclick = async () => {
      const reason = prompt('Why is this GRN being cancelled? The stock it added will be removed again.');
      if (reason === null) return;
      cancelBtn.disabled = true;
      const { error: err } = await supabase.rpc('cancel_grn', { p_grn_id: id, p_reason: reason.trim() || null });
      if (err) { cancelBtn.disabled = false; return Toast.error(err.message); }
      Toast.success('GRN cancelled and stock reversed.');
      renderDetail();
    };
  }

  if (view === 'new') await renderEditor();
  else if (view === 'detail' && id) await renderDetail();
  else await renderList();

  return () => cleanups.forEach((fn) => fn && fn());
}
