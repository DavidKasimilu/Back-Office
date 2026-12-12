import { enhanceSelect } from '../components/FilterSelect.js';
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

const BASE = '#inventory-counts';
const PAGE_SIZE = 25;
const MAX_ROWS = 300; // rows drawn at once on the counting sheet (use search / filter to reach the rest)
const ST = { in_progress: ['In progress', 'transit'], completed: ['Completed', 'posted'], cancelled: ['Cancelled', 'cancelled'] };
const badge = (s) => statusBadge(ST, s);
const varHtml = (v) => (v == null ? '<span class="text-muted">-</span>'
  : `<strong class="${v === 0 ? 'num-muted' : v > 0 ? 'num-primary' : 'num-danger'}">${v > 0 ? '+' : ''}${qtyFmt(v)}</strong>`);

export async function mount(container, activeTab, queryParams) {
  ensureDocStyles();
  const view = queryParams?.get('view') || 'list';
  const id = queryParams?.get('id');
  const cleanups = [];
  const icons = () => window.lucide && window.lucide.createIcons();
  const canManage = hasRight('inventory.manage');
  const loading = loadingState('Loading counts…');

  // =========================== LIST ===========================
  async function renderList() {
    container.innerHTML = `
      <div class="page-bar">
        <div class="page-bar-meta"><span class="badge badge-teal" id="ct-count">0</span></div>
        <div class="page-bar-actions">${canManage ? `<a class="btn btn-primary" href="${BASE}?view=new"><i data-lucide="plus"></i> New count</a>` : ''}</div>
      </div>
      <div class="chart-box flush"><div id="ct-toolbar"></div><div class="table-wrap"><div id="ct-table"></div></div><div id="ct-pager"></div></div>`;
    icons();
    let page = 0;
    const tb = listToolbar(container.querySelector('#ct-toolbar'), {
      searchPlaceholder: 'Count number',
      selects: [{ key: 'status', label: 'Status', options: [['', 'All'], ['in_progress', 'In progress'], ['completed', 'Completed'], ['cancelled', 'Cancelled']] }],
      onChange: () => { page = 0; load(); },
    });
    cleanups.push(() => tb.destroy());
    async function load() {
      const f = tb.getValues();
      const tableEl = container.querySelector('#ct-table');
      tableEl.innerHTML = loading;
      let q = supabase.from('inventory_audits').select('*, profiles(full_name)', { count: 'exact' }).order('created_at', { ascending: false });
      q = scoped(q);
      if (f.search) { const s = f.search.replace(/[%,()*]/g, ' ').trim(); if (s) q = q.ilike('audit_number', `%${s}%`); }
      if (f.status) q = q.eq('status', f.status);
      if (f.from) q = q.gte('created_at', dayStartISO(f.from));
      if (f.to) q = q.lte('created_at', dayEndISO(f.to));
      q = q.range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      const { data: rows, count, error } = await q;
      if (error) { tableEl.innerHTML = errorState(`${esc(error.message)}`); return; }
      const prog = {};
      if (rows?.length) {
        const { data: its } = await supabase.from('inventory_audit_items').select('audit_id, counted_qty, discrepancy').in('audit_id', rows.map((r) => r.id)).limit(20000);
        (its || []).forEach((i) => { const p = (prog[i.audit_id] ||= { n: 0, c: 0, v: 0 }); p.n += 1; if (i.counted_qty != null) { p.c += 1; if (Number(i.discrepancy) !== 0) p.v += 1; } });
      }
      container.querySelector('#ct-count').textContent = plural(count ?? 0, 'count');
      const open = (rid) => { window.location.hash = `${BASE}?view=detail&id=${rid}`; };
      renderDataTable({
        targetId: 'ct-table',
        columns: [
          { label: 'Count #', key: 'audit_number', render: (v) => `<strong>${esc(v)}</strong>` },
          { label: 'Started', key: 'created_at', render: (d) => fmtDateTime(d) },
          { label: 'Counted by', key: 'profiles', render: (p) => esc(p?.full_name || '-') },
          { label: 'Progress', key: 'id', render: (rid) => (prog[rid] ? `${prog[rid].c} / ${prog[rid].n} counted` : '-') },
          { label: 'With variance', key: 'id', render: (rid) => (prog[rid] ? prog[rid].v : '-') },
          { label: 'Status', key: 'status', render: (s) => badge(s) },
        ],
        data: rows || [], actionLabel: 'Open', onRowClick: open, onAction: (a, rid) => open(rid),
      });
      pager(container.querySelector('#ct-pager'), { page, pageSize: PAGE_SIZE, total: count || 0, onPage: (p) => { page = p; load(); } });
    }
    await load();
  }

  // =========================== START ===========================
  async function renderStart() {
    if (!canManage) { window.location.hash = BASE; return; }
    const shopId = globalState.activeShopId || NIL_UUID;
    container.innerHTML = loading;
    const [{ data: products }, number] = await Promise.all([
      supabase.from('products').select('id, name, barcode').eq('shop_id', shopId).eq('is_active', true).is('deleted_at', null).order('name').limit(5000),
      peekDocNumber(globalState.activeShopId, 'AUD'),
    ]);
    const chosen = new Set();
    container.innerHTML = `
      ${docHeader({ title: 'Start a stock count', backHref: BASE })}
      <div class="doc-card"><div class="doc-grid">
        <div class="form-group"><label>Count number</label><input type="text" id="f-number" value="${esc(number)}" maxlength="40" title="Suggested automatically - you can edit it" /></div>
        <div class="form-group span-2"><label>Notes</label><input type="text" id="f-notes" placeholder="e.g. Monthly full count, Aisle 3 only" /></div>
      </div></div>
      <div class="doc-card"><h4>What will be counted?</h4>
        <label style="display:block;margin-bottom:8px;"><input type="radio" name="scope" value="all" checked /> All active products (${(products || []).length})</label>
        <label style="display:block;"><input type="radio" name="scope" value="pick" /> Only the products I choose</label>
        <div id="pick-box" style="display:none;margin-top:12px;">
          <input type="text" class="doc-search" id="pick-search" placeholder="Search products..." />
          <div id="pick-list" style="max-height:280px;overflow:auto;margin-top:8px;border:1px solid var(--border-subtle);border-radius:8px;"></div>
          <div class="mt-2 text-note"><span id="pick-n">0</span> selected
            &nbsp;<a href="#" id="pick-all">select shown</a> &nbsp;<a href="#" id="pick-none">clear</a></div>
        </div>
        <p class="text-note note-block">The system quantity of each product is saved when you start, so sales made while you count do not disturb the result.</p>
      </div>
      <div class="doc-footer"><div></div><div class="row-sm"><a class="btn btn-outline" href="${BASE}">Cancel</a><button class="btn btn-primary" id="btn-start">Start counting</button></div></div>`;
    icons();
    const pickBox = container.querySelector('#pick-box');
    container.querySelectorAll('input[name=scope]').forEach((r) => (r.onchange = () => { pickBox.style.display = r.value === 'pick' && r.checked ? 'block' : 'none'; if (r.value === 'pick' && r.checked) drawPick(); }));
    let shown = [];
    function drawPick() {
      const t = container.querySelector('#pick-search').value.trim().toLowerCase();
      shown = (products || []).filter((p) => !t || p.name.toLowerCase().includes(t) || (p.barcode || '').toLowerCase().includes(t)).slice(0, 200);
      container.querySelector('#pick-list').innerHTML = shown.map((p) => `<label style="display:flex;gap:8px;padding:6px 10px;border-bottom:1px solid var(--border-subtle);font-size:.875rem;">
        <input type="checkbox" data-id="${p.id}" ${chosen.has(p.id) ? 'checked' : ''} /> <span>${esc(p.name)} <small class="text-muted">${esc(p.barcode || '')}</small></span></label>`).join('')
        || '<div style="padding:12px;color:var(--text-muted);">No products found.</div>';
      container.querySelectorAll('#pick-list input').forEach((c) => (c.onchange = () => { c.checked ? chosen.add(c.dataset.id) : chosen.delete(c.dataset.id); container.querySelector('#pick-n').textContent = chosen.size; }));
      container.querySelector('#pick-n').textContent = chosen.size;
    }
    container.querySelector('#pick-search').oninput = drawPick;
    container.querySelector('#pick-all').onclick = (e) => { e.preventDefault(); shown.forEach((p) => chosen.add(p.id)); drawPick(); };
    container.querySelector('#pick-none').onclick = (e) => { e.preventDefault(); chosen.clear(); drawPick(); };

    const btn = container.querySelector('#btn-start');
    btn.onclick = async () => {
      const pick = container.querySelector('input[name=scope]:checked').value === 'pick';
      if (pick && !chosen.size) return Toast.error('Choose at least one product, or count all products.');
      const typed = container.querySelector('#f-number').value.trim();
      btn.disabled = true;
      const { data: newId, error } = await supabase.rpc('start_stock_count', {
        p_shop_id: globalState.activeShopId, p_notes: container.querySelector('#f-notes').value.trim() || null,
        p_product_ids: pick ? [...chosen] : null, p_number: typed === number ? null : typed });
      if (error) { btn.disabled = false; return Toast.error(error.code === '23505' ? 'That count number is already used.' : error.message); }
      Toast.success('Count started. Enter what you count on the shelves.');
      window.location.hash = `${BASE}?view=detail&id=${newId}`;
    };
  }

  // =========================== DETAIL ===========================
  async function renderDetail() {
    container.innerHTML = loading;
    const { data: audit, error } = await supabase.from('inventory_audits').select('*, profiles(full_name)').eq('id', id).maybeSingle();
    if (error || !audit) {
      container.innerHTML = `${docHeader({ title: 'Count not found', backHref: BASE })}<p class="text-danger">${esc(error?.message || 'Not found or no access.')}</p>`;
      return icons();
    }
    const { data: raw } = await supabase.from('inventory_audit_items').select('*, products(name, barcode, cost_price)').eq('audit_id', id).limit(5000);
    const items = (raw || []).map((i) => ({
      id: i.id, name: i.products?.name || 'Product', barcode: i.products?.barcode || '', cost: Number(i.products?.cost_price || 0),
      system: Number(i.system_qty), counted: i.counted_qty == null ? null : Number(i.counted_qty),
    })).sort((a, b) => a.name.localeCompare(b.name));
    const open = audit.status === 'in_progress';
    const variance = (i) => (i.counted == null ? null : i.counted - i.system);

    const summary = () => {
      const c = items.filter((i) => i.counted != null);
      const v = c.filter((i) => variance(i) !== 0);
      const over = v.filter((i) => variance(i) > 0).reduce((t, i) => t + variance(i), 0);
      const short = v.filter((i) => variance(i) < 0).reduce((t, i) => t + variance(i), 0);
      const value = v.reduce((t, i) => t + variance(i) * i.cost, 0);
      return { total: items.length, counted: c.length, variances: v.length, over, short, value };
    };
    const summaryCards = () => { const s = summary(); return docMeta([
      ['Counted', `${s.counted} of ${s.total} products`], ['With variance', s.variances], ['Units over', `+${qtyFmt(s.over)}`],
      ['Units short', qtyFmt(s.short)], ['Net value (at cost)', money(s.value)]]); };

    // ---------- read-only (completed / cancelled) ----------
    if (!open) {
      container.innerHTML = `
        ${docHeader({ title: esc(audit.audit_number), backHref: BASE, badgeHtml: badge(audit.status),
          actionsHtml: `<button class="btn btn-outline" id="btn-print">Print</button>` })}
        ${audit.status === 'cancelled' ? `<div class="doc-banner">This count was cancelled. No stock was changed.</div>` : ''}
        <div class="doc-card">${docMeta([['Started', fmtDateTime(audit.created_at)], ['Counted by', audit.profiles?.full_name],
          ['Completed', audit.completed_at ? fmtDateTime(audit.completed_at) : ''], ['Notes', audit.notes]])}</div>
        ${audit.status === 'completed' ? `<div class="doc-card">${summaryCards()}</div>` : ''}
        <div class="doc-card"><h4>Products</h4>
          <label style="font-size:.8125rem;"><input type="checkbox" id="only-var" /> Show only products with a variance</label>
          <div style="overflow-x:auto;margin-top:8px;"><table class="doc-lines"><thead><tr><th>Product</th><th class="num">System</th><th class="num">Counted</th><th class="num">Variance</th><th class="num">Value</th></tr></thead><tbody id="ro-body"></tbody></table></div></div>`;
      icons();
      const draw = () => {
        const only = container.querySelector('#only-var').checked;
        container.querySelector('#ro-body').innerHTML = items.filter((i) => !only || (variance(i) || 0) !== 0).map((i) => `<tr>
          <td><strong>${esc(i.name)}</strong><br><small class="text-muted">${esc(i.barcode)}</small></td><td class="num">${qtyFmt(i.system)}</td>
          <td class="num">${i.counted == null ? '<span class="text-muted">not counted</span>' : qtyFmt(i.counted)}</td>
          <td class="num">${varHtml(variance(i))}</td><td class="num">${variance(i) == null ? '-' : money(variance(i) * i.cost)}</td></tr>`).join('');
      };
      container.querySelector('#only-var').onchange = draw; draw();
      container.querySelector('#btn-print').onclick = () => printDocument(`Count ${audit.audit_number}`, `
        <h2>Stock Count ${esc(audit.audit_number)}</h2><div class="meta"><div>Started: ${esc(fmtDateTime(audit.created_at))}</div><div>Status: ${esc((ST[audit.status] || [audit.status])[0])}</div></div>
        <table><thead><tr><th>Product</th><th class="r">System</th><th class="r">Counted</th><th class="r">Variance</th></tr></thead><tbody>
        ${items.map((i) => `<tr><td>${esc(i.name)}</td><td class="r">${qtyFmt(i.system)}</td><td class="r">${i.counted == null ? '-' : qtyFmt(i.counted)}</td><td class="r">${variance(i) == null ? '-' : qtyFmt(variance(i))}</td></tr>`).join('')}</tbody></table>`);
      return;
    }

    // ---------- open count: the counting sheet ----------
    const typed = new Map(items.map((i) => [i.id, i.counted == null ? '' : String(i.counted)])); // what is in the boxes
    const saved = new Map(typed);                                                                 // what the database has
    const dirty = () => [...typed].some(([k, v]) => v !== saved.get(k));
    const apply = () => items.forEach((i) => { const t = typed.get(i.id); i.counted = t === '' ? null : Number(t); });
    let mode = 'count';

    container.innerHTML = `
      ${docHeader({ title: esc(audit.audit_number), backHref: BASE, badgeHtml: badge(audit.status),
        actionsHtml: canManage ? `<button class="btn btn-outline" id="btn-sheet">Print sheet</button><button class="btn btn-outline text-danger" id="btn-cancel-count">Cancel count</button>` : '' })}
      <div class="doc-card">${docMeta([['Started', fmtDateTime(audit.created_at)], ['Counted by', audit.profiles?.full_name], ['Notes', audit.notes]])}</div>
      <div id="stage"></div>`;
    icons();
    const stage = container.querySelector('#stage');
    const guard = (e) => { if (dirty() && !confirm('You have counts that are not saved. Leave without saving?')) e.preventDefault(); };
    container.querySelector('#doc-back-link').addEventListener('click', guard);

    async function save() {
      const changed = [...typed].filter(([k, v]) => v !== saved.get(k)).map(([k, v]) => ({ item_id: k, qty: v }));
      if (!changed.length) return true;
      const { error: err } = await supabase.rpc('save_count_progress', { p_audit_id: id, p_items: changed });
      if (err) { Toast.error(err.message); return false; }
      changed.forEach((c) => saved.set(c.item_id, c.qty));
      return true;
    }

    function drawSheet() {
      mode = 'count';
      stage.innerHTML = `
        <div class="doc-card" id="sum-card"></div>
        <div class="doc-card flush">
          <div class="doc-toolbar">
            <div class="form-group doc-grow"><label>Find a product (scan a barcode, then Enter)</label><input type="text" id="c-search" placeholder="Name or barcode" /></div>
            <div class="form-group"><label>Show</label><select id="c-filter"><option value="all">All products</option><option value="blank">Not counted yet</option><option value="var">With variance</option></select></div>
          </div>
          <div class="table-wrap"><table class="doc-lines"><thead><tr><th>Product</th><th class="num">System qty</th><th class="num">Counted</th><th class="num">Variance</th></tr></thead><tbody id="c-body"></tbody></table></div>
          <div id="c-note" style="padding:8px 16px;font-size:.8125rem;color:var(--text-muted);"></div>
        </div>
        <div class="doc-footer"><div style="font-size:.85rem;color:var(--text-muted);">Products left blank are not changed.</div>
          <div class="row-sm"><button class="btn btn-outline" id="btn-save">Save progress</button><button class="btn btn-primary" id="btn-review">Review and apply</button></div></div>`;
      const body = stage.querySelector('#c-body');
      const refreshSummary = () => { apply(); stage.querySelector('#sum-card').innerHTML = summaryCards(); };
      function drawRows() {
        const t = stage.querySelector('#c-search').value.trim().toLowerCase(), f = stage.querySelector('#c-filter').value;
        const list = items.filter((i) => (!t || i.name.toLowerCase().includes(t) || i.barcode.toLowerCase().includes(t))
          && (f === 'all' || (f === 'blank' && typed.get(i.id) === '') || (f === 'var' && typed.get(i.id) !== '' && Number(typed.get(i.id)) !== i.system)));
        const part = list.slice(0, MAX_ROWS);
        stage.querySelector('#c-note').textContent = list.length > MAX_ROWS ? `Showing the first ${MAX_ROWS} of ${list.length}. Use the search or filter to reach the others.` : `${list.length} product(s)`;
        body.innerHTML = part.map((i) => `<tr data-id="${i.id}"><td><strong>${esc(i.name)}</strong><br><small class="text-muted">${esc(i.barcode)}</small></td>
          <td class="num">${qtyFmt(i.system)}</td><td class="col-140"><input type="number" class="c-in" min="0" step="any" value="${esc(typed.get(i.id))}" placeholder="-" /></td>
          <td class="num c-var">${varHtml(typed.get(i.id) === '' ? null : Number(typed.get(i.id)) - i.system)}</td></tr>`).join('');
        body.querySelectorAll('tr').forEach((tr, n) => {
          const it = items.find((x) => x.id === tr.dataset.id), inp = tr.querySelector('.c-in');
          inp.oninput = () => { typed.set(it.id, inp.value); tr.querySelector('.c-var').innerHTML = varHtml(inp.value === '' ? null : Number(inp.value) - it.system); refreshSummary(); };
          inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const next = body.querySelectorAll('.c-in')[n + 1]; (next || stage.querySelector('#c-search')).focus(); if (next) next.select(); } };
        });
      }
      stage.querySelector('#c-search').oninput = drawRows;
      stage.querySelector('#c-search').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); const f = body.querySelector('.c-in'); if (f) { f.focus(); f.select(); } } };
      enhanceSelect(stage.querySelector('#c-filter'));
      stage.querySelector('#c-filter').onchange = drawRows;
      stage.querySelector('#btn-save').onclick = async (e) => { e.target.disabled = true; if (await save()) Toast.success('Progress saved.'); e.target.disabled = false; };
      stage.querySelector('#btn-review').onclick = async (e) => {
        e.target.disabled = true;
        if (!(await save())) { e.target.disabled = false; return; }
        e.target.disabled = false; drawReview();
      };
      refreshSummary(); drawRows(); stage.querySelector('#c-search').focus();
    }

    function drawReview() {
      mode = 'review'; apply();
      const s = summary(), changes = items.filter((i) => variance(i) != null && variance(i) !== 0);
      const blank = s.total - s.counted;
      stage.innerHTML = `
        <div class="doc-card"><h4>Review before applying</h4>${summaryCards()}
          ${blank ? `<div class="doc-banner is-warn mt-3">${blank} product(s) were not counted and will stay exactly as they are.</div>` : ''}</div>
        <div class="doc-card"><h4>Stock that will change (${changes.length})</h4>
          ${changes.length ? `<div class="table-wrap"><table class="doc-lines"><thead><tr><th>Product</th><th class="num">System</th><th class="num">Counted</th><th class="num">Change</th><th class="num">Value</th></tr></thead><tbody>
          ${changes.map((i) => `<tr><td><strong>${esc(i.name)}</strong></td><td class="num">${qtyFmt(i.system)}</td><td class="num">${qtyFmt(i.counted)}</td><td class="num">${varHtml(variance(i))}</td><td class="num">${money(variance(i) * i.cost)}</td></tr>`).join('')}
          </tbody></table></div>` : '<p style="margin:0;color:var(--text-muted);">Everything counted matches the system. No stock will change.</p>'}
          <p class="text-note note-block">Each change is the counted quantity minus the system quantity at the start of the count. Sales made while counting are kept.</p></div>
        <div class="doc-footer"><div></div><div class="row-sm"><button class="btn btn-outline" id="btn-back-count">Back to counting</button>
          <button class="btn btn-primary" id="btn-apply" ${s.counted ? '' : 'disabled'}>Apply count and adjust stock</button></div></div>`;
      stage.querySelector('#btn-back-count').onclick = drawSheet;
      stage.querySelector('#btn-apply').onclick = async (e) => {
        if (!(await confirmDialog({ title: 'Apply count?', message: `Apply this count? Stock will change for ${changes.length} product(s). This cannot be undone.`, confirmLabel: 'Apply count', danger: true }))) return;
        runAction(e.target, () => supabase.rpc('complete_stock_count', { p_audit_id: id }), 'Count applied. Stock has been adjusted.', renderDetail);
      };
    }

    const cc = container.querySelector('#btn-cancel-count');
    if (cc) cc.onclick = async () => { if (await confirmDialog({ title: 'Cancel?', message: 'Cancel this count? Nothing will change in your stock.', confirmLabel: 'Yes, cancel', cancelLabel: 'Go back', danger: true })) runAction(cc,
      () => supabase.from('inventory_audits').update({ status: 'cancelled' }).eq('id', id).eq('status', 'in_progress'), 'Count cancelled.', renderDetail); };
    const sh = container.querySelector('#btn-sheet');
    if (sh) sh.onclick = () => printDocument(`Count sheet ${audit.audit_number}`, `
      <h2>Count sheet ${esc(audit.audit_number)}</h2><div class="meta"><div>Date: ${esc(fmtDateTime(audit.created_at))}</div><div>Counter: ______________</div></div>
      <table><thead><tr><th>Product</th><th>Barcode</th><th class="r">Counted</th></tr></thead><tbody>
      ${items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.barcode)}</td><td class="r col-110">&nbsp;</td></tr>`).join('')}</tbody></table>`);
    drawSheet();
  }

  if (view === 'new') await renderStart(); else if (view === 'detail' && id) await renderDetail(); else await renderList();
  return () => cleanups.forEach((fn) => fn && fn());
}
