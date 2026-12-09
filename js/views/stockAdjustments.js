import { plural } from '../components/plural.js';
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { hasRight } from '../components/permissions.js';
import { postStockMovement } from '../stock.js';
import { docMeta, fmtDateTime } from '../components/DocMeta.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { esc, qtyFmt, ensureDocStyles, docHeader, listToolbar, pager, dayStartISO, dayEndISO } from '../components/DocPage.js';
import { createLineGrid } from '../components/LineGrid.js';

const BASE = '#stock-adjustments';
const PAGE_SIZE = 25;
const TYPES = {
  addition: ['Addition (+)', 'Stock received or found'], deduction: ['Deduction (-)', 'Stock discrepancy'],
  damage: ['Damage (-)', 'Broken or expired goods'], loss: ['Loss / theft (-)', 'Missing stock'],
};
const label = (t) => (TYPES[t] ? TYPES[t][0] : t);
const delta = (d) => { const n = Number(d || 0); return `<strong class="${n >= 0 ? 'num-primary' : 'num-danger'}">${n > 0 ? '+' : ''}${qtyFmt(n)}</strong>`; };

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
        <div class="page-bar-meta"><span class="badge badge-teal" id="sa-count">0</span></div>
        <div class="page-bar-actions">${canManage ? `<a class="btn btn-primary" href="${BASE}?view=new"><i data-lucide="plus"></i> New adjustment</a>` : ''}</div>
      </div>
      <div class="chart-box flush"><div id="sa-toolbar"></div><div class="table-wrap"><div id="sa-table"></div></div><div id="sa-pager"></div></div>`;
    icons();
    let page = 0;
    const tb = listToolbar(container.querySelector('#sa-toolbar'), {
      searchPlaceholder: 'Reason / remarks',
      selects: [{ key: 'type', label: 'Type', options: [['', 'All types'], ...Object.entries(TYPES).map(([k, v]) => [k, v[0]])] }],
      onChange: () => { page = 0; load(); },
    });
    cleanups.push(() => tb.destroy());
    async function load() {
      const f = tb.getValues();
      const tableEl = container.querySelector('#sa-table');
      tableEl.innerHTML = loadingState('Loading adjustments…');
      let q = supabase.from('stock_adjustments').select('*, products(name, barcode), profiles(full_name)', { count: 'exact' }).order('created_at', { ascending: false });
      q = scoped(q);
      if (f.search) { const s = f.search.replace(/[%,()*]/g, ' ').trim(); if (s) q = q.ilike('reason', `%${s}%`); }
      if (f.type) q = q.eq('adjustment_type', f.type);
      if (f.from) q = q.gte('created_at', dayStartISO(f.from));
      if (f.to) q = q.lte('created_at', dayEndISO(f.to));
      q = q.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }
      container.querySelector('#sa-count').textContent = plural(count ?? 0, 'adjustment');
      const open = (rid) => { window.location.hash = `${BASE}?view=detail&id=${rid}`; };
      renderDataTable({
        targetId: 'sa-table',
        columns: [
          { label: 'Date', key: 'created_at', render: (d) => fmtDateTime(d) },
          { label: 'Product', key: 'products', render: (p) => `<strong>${esc(p?.name || 'Product')}</strong><div class="sub-line">${esc(p?.barcode || '')}</div>` },
          { label: 'Type', key: 'adjustment_type', render: (t) => esc(label(t)) },
          { label: 'Change', key: 'quantity_delta', align: 'right', render: (d) => delta(d) },
          { label: 'Reason', key: 'reason', render: (r) => esc(r || 'Manual adjustment') },
          { label: 'By', key: 'profiles', render: (p) => esc(p?.full_name || '-') },
        ],
        data: rows || [], actionLabel: 'View', onRowClick: open, onAction: (a, rid) => open(rid),
      });
      pager(container.querySelector('#sa-pager'), { page, pageSize: PAGE_SIZE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  async function renderEditor() {
    if (!canManage) { window.location.hash = BASE; return; }
    const shopId = globalState.activeShopId || NIL_UUID;
    container.innerHTML = loadingState(`Loading...`);
    const [{ data: products }, { data: inv }] = await Promise.all([
      supabase.from('products').select('id, name, sku, barcode, cost_price').eq('shop_id', shopId).eq('is_active', true).is('deleted_at', null).order('name').limit(5000),
      supabase.from('inventory').select('product_id, quantity_on_hand').eq('shop_id', shopId).limit(10000),
    ]);
    const onHand = new Map((inv || []).map((r) => [r.product_id, Number(r.quantity_on_hand || 0)]));
    container.innerHTML = `
      ${docHeader({ title: 'New stock adjustment', backHref: BASE })}
      <div class="doc-card"><div class="doc-grid">
        <div class="form-group"><label>Adjustment type *</label>
          <select id="f-type">${Object.entries(TYPES).map(([k, v]) => `<option value="${k}">${esc(v[0])} - ${esc(v[1])}</option>`).join('')}</select></div>
        <div class="form-group span-2"><label>Reason / remarks</label><input type="text" id="f-reason" placeholder="e.g. Stock count correction, broken in storage" /></div>
      </div></div>
      <div class="doc-card"><h4>Products <small class="text-note">- one record is saved for each product</small></h4><div id="grid"></div></div>
      <div class="doc-footer">
        <div class="text-base" id="foot-totals">No items yet</div>
        <div class="row-sm"><a class="btn btn-outline" href="${BASE}" id="btn-cancel">Cancel</a><button class="btn btn-primary" id="btn-save">Apply adjustment</button></div>
      </div>`;
    icons();
    const typeSel = container.querySelector('#f-type');
    const grid = createLineGrid({
      container: container.querySelector('#grid'), products: products || [], onHand, qtyLabel: 'Quantity', showCost: false,
      limitToOnHand: false, allowNewProduct: false,
      onChange: () => { container.querySelector('#foot-totals').innerHTML = `<strong>${qtyFmt(grid.totals().units)}</strong> units`; },
    });
    typeSel.onchange = () => grid.setLimit(typeSel.value !== 'addition');   // removing stock cannot exceed what is on hand
    typeSel.onchange();
    grid.focusSearch();
    const guard = (e) => { if (grid.isDirty() && !confirm('Discard this adjustment? Nothing has been saved yet.')) e.preventDefault(); };
    container.querySelector('#doc-back-link').addEventListener('click', guard);
    container.querySelector('#btn-cancel').addEventListener('click', guard);

    const saveBtn = container.querySelector('#btn-save');
    saveBtn.onclick = async () => {
      const errs = grid.validate(); if (errs.length) return Toast.error(errs[0]);
      const type = typeSel.value, reason = container.querySelector('#f-reason').value.trim();
      const lines = grid.getLines();
      saveBtn.disabled = true; saveBtn.textContent = 'Applying...';
      let done = 0;
      for (const l of lines) {
        const qtyDelta = type === 'addition' ? l.quantity : -l.quantity;
        const { data: row, error } = await supabase.from('stock_adjustments').insert([{
          shop_id: globalState.activeShopId, product_id: l.product_id, adjusted_by: globalState.user?.id,
          adjustment_type: type, quantity_delta: qtyDelta, reason: reason || null }]).select('id').single();
        if (error) { Toast.error(error.message); break; }
        try {
          await postStockMovement({ shopId: globalState.activeShopId, productId: l.product_id, qty: qtyDelta, type: `adjustment_${type}`,
            docType: 'STOCK_ADJ', docId: row.id, reference: reason || null });
        } catch (e) {
          await supabase.from('stock_adjustments').delete().eq('id', row.id);
          Toast.error(e.message); break;
        }
        done += 1;
      }
      if (done === lines.length) { Toast.success(`${done} adjustment(s) applied.`); window.location.hash = BASE; return; }
      saveBtn.disabled = false; saveBtn.textContent = 'Apply adjustment';
      if (done > 0) Toast.error(`${done} of ${lines.length} applied before the error. Remove those lines or check the list before saving again.`);
    };
  }

  async function renderDetail() {
    container.innerHTML = loadingState(`Loading...`);
    const { data: a, error } = await supabase.from('stock_adjustments').select('*, products(name, barcode), profiles(full_name)').eq('id', id).maybeSingle();
    if (error || !a) {
      container.innerHTML = `${docHeader({ title: 'Adjustment not found', backHref: BASE })}<p class="text-danger">${esc(error?.message || 'Not found or no access.')}</p>`;
      return icons();
    }
    const { data: led } = await supabase.from('inventory_transactions').select('balance_after').eq('doc_id', id).limit(1);
    const after = led && led[0] ? led[0].balance_after : null;
    container.innerHTML = `
      ${docHeader({ title: esc(a.products?.name || 'Stock adjustment'), backHref: BASE, badgeHtml: `<span class="doc-status draft">${esc(label(a.adjustment_type))}</span>` })}
      <div class="doc-card">${docMeta([
        ['Product', a.products?.name], ['Barcode', a.products?.barcode], ['Date', fmtDateTime(a.created_at)], ['Adjusted by', a.profiles?.full_name],
        ['Stock after', after == null ? '' : qtyFmt(after)],
      ])}
        <div class="row-between mt-4"><span>Quantity change</span><span style="font-size:1.4rem;">${delta(a.quantity_delta)}</span></div>
        <div style="margin-top:12px;font-size:.875rem;"><span class="text-muted">Reason / remarks</span><br><strong>${esc(a.reason || 'Manual adjustment')}</strong></div>
      </div>`;
    icons();
  }

  if (view === 'new') await renderEditor(); else if (view === 'detail' && id) await renderDetail(); else await renderList();
  return () => cleanups.forEach((fn) => fn && fn());
}
