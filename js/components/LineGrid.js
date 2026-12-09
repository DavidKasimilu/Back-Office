// Editable document lines with a fast product search (name / SKU / barcode), on-hand display,
// cost auto-fill from the product, and "+ New product" for items not in the catalogue yet.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from './Toast.js';
import { hasRight } from './permissions.js';
import { esc, money, qtyFmt, ensureDocStyles } from './DocPage.js';

export function createLineGrid({
  container, products, onHand = new Map(), qtyLabel = 'Qty', showCost = true, costLabel = 'Unit cost',
  showOnHand = true, limitToOnHand = false, allowNewProduct = true, onChange = () => {},
}) {
  ensureDocStyles();
  const lines = []; // { product, qty, cost }
  let limit = limitToOnHand;
  const byId = new Map(products.map((p) => [p.id, p]));
  const canCreate = allowNewProduct && hasRight('products.manage');
  const stock = (p) => Number(onHand.get(p.id) ?? 0);

  container.innerHTML = `
    <div class="doc-search-wrap">
      <input type="text" class="doc-search" id="lg-search" autocomplete="off"
        placeholder="Search product by name, SKU or barcode - Enter adds it (scan a barcode here too)" />
      <div class="doc-suggest" id="lg-suggest" style="display:none;"></div>
    </div>
    <div id="lg-newprod"></div>
    <div class="table-wrap mt-3">
      <table class="doc-lines">
        <thead><tr>
          <th>#</th><th>Product</th>${showOnHand ? '<th class="num">In stock</th>' : ''}
          <th class="num">${esc(qtyLabel)}</th>${showCost ? `<th class="num">${esc(costLabel)}</th><th class="num">Line total</th>` : ''}<th></th>
        </tr></thead>
        <tbody id="lg-body"></tbody>
        <tfoot id="lg-foot"></tfoot>
      </table>
    </div>`;

  const search = container.querySelector('#lg-search');
  const sugg = container.querySelector('#lg-suggest');
  const body = container.querySelector('#lg-body');
  const foot = container.querySelector('#lg-foot');
  let matches = [];
  let active = 0;

  const norm = (s) => String(s ?? '').toLowerCase().trim();
  function findMatches(text) {
    const t = norm(text);
    if (!t) return [];
    const scored = [];
    for (const p of products) {
      const name = norm(p.name), sku = norm(p.sku), bc = norm(p.barcode);
      let score = -1;
      if (bc && bc === t) score = 0;
      else if (sku && sku === t) score = 1;
      else if (name.startsWith(t)) score = 2;
      else if (name.includes(t) || (sku && sku.includes(t)) || (bc && bc.includes(t))) score = 3;
      if (score >= 0) scored.push([score, p]);
    }
    scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name));
    return scored.slice(0, 8).map((x) => x[1]);
  }

  function drawSuggestions() {
    const text = search.value;
    matches = findMatches(text);
    if (!text.trim()) { sugg.style.display = 'none'; return; }
    if (active >= matches.length) active = 0;
    const items = matches.map((p, i) => `
      <div class="doc-suggest-item ${i === active ? 'active' : ''}" data-id="${p.id}">
        <span><strong>${esc(p.name)}</strong><br><small>${esc([p.sku, p.barcode].filter(Boolean).join(' | ') || 'no SKU / barcode')}</small></span>
        <small class="text-right">${showOnHand ? `In stock: ${qtyFmt(stock(p))}<br>` : ''}${showCost ? `Cost: ${money(p.cost_price)}` : ''}</small>
      </div>`).join('');
    const newItem = canCreate
      ? `<div class="doc-suggest-item doc-suggest-new" data-new="1" ><strong>+ New product "${esc(text.trim())}"</strong></div>`
      : '';
    sugg.innerHTML = (items || `<div class="doc-suggest-item is-static"><small>No product found${canCreate ? '' : ' (ask a manager to add it to Products)'}</small></div>`) + newItem;
    sugg.style.display = 'block';
    sugg.querySelectorAll('[data-id]').forEach((el) => {
      el.onmousedown = (e) => { e.preventDefault(); pick(byId.get(el.dataset.id), false); };
    });
    const n = sugg.querySelector('[data-new]');
    if (n) n.onmousedown = (e) => { e.preventDefault(); openNewProduct(search.value.trim()); };
  }

  function pick(p, focusQty) {
    if (!p) return;
    addProduct(p, focusQty);
    search.value = '';
    sugg.style.display = 'none';
    if (!focusQty) search.focus();
  }

  search.addEventListener('input', () => { active = 0; drawSuggestions(); });
  search.addEventListener('blur', () => setTimeout(() => (sugg.style.display = 'none'), 120));
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, Math.max(0, matches.length - 1)); drawSuggestions(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(0, active - 1); drawSuggestions(); }
    else if (e.key === 'Escape') { sugg.style.display = 'none'; }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const text = search.value.trim();
      if (!text) return;
      if (matches.length) {
        const p = matches[active] || matches[0];
        const exact = norm(p.barcode) === norm(text) || norm(p.sku) === norm(text);
        pick(p, !exact); // scanned/typed exact code keeps focus here for the next scan; otherwise jump to Qty
      } else if (canCreate) {
        openNewProduct(text);
      }
    }
  });

  function addProduct(p, focusQty = false) {
    const existing = lines.find((l) => l.product.id === p.id);
    if (existing) existing.qty = Number(existing.qty) + 1;
    else lines.push({ product: p, qty: 1, cost: Number(p.cost_price || 0) });
    renderLines();
    onChange(api.getLines());
    if (focusQty) {
      const idx = lines.findIndex((l) => l.product.id === p.id);
      const input = body.querySelector(`tr[data-i="${idx}"] .lg-qty`);
      if (input) { input.focus(); input.select(); }
    }
  }

  function rowBad(l) {
    return !(Number(l.qty) > 0) || (showCost && !(Number(l.cost) >= 0)) || (limit && Number(l.qty) > stock(l.product));
  }

  function renderLines() {
    body.innerHTML = lines.map((l, i) => `
      <tr data-i="${i}" class="${rowBad(l) ? 'bad' : ''}">
        <td>${i + 1}</td>
        <td><strong>${esc(l.product.name)}</strong>${l.product.sku ? `<br><small class="text-muted">${esc(l.product.sku)}</small>` : ''}</td>
        ${showOnHand ? `<td class="num">${qtyFmt(stock(l.product))}</td>` : ''}
        <td class="col-120"><input type="number" class="lg-qty" min="0" step="any" value="${l.qty}" /></td>
        ${showCost ? `<td class="col-130"><input type="number" class="lg-cost" min="0" step="0.01" value="${l.cost}" /></td>
        <td class="num lg-total">${money(l.qty * l.cost)}</td>` : ''}
        <td><button type="button" class="btn btn-outline btn-sm lg-del text-danger" title="Remove">&times;</button></td>
      </tr>`).join('') || `<tr><td colspan="7" class="table-empty">No items yet - search or scan a product above.</td></tr>`;

    body.querySelectorAll('tr[data-i]').forEach((tr) => {
      const l = lines[Number(tr.dataset.i)];
      const refresh = () => {
        tr.classList.toggle('bad', rowBad(l));
        const t = tr.querySelector('.lg-total');
        if (t) t.textContent = money(l.qty * l.cost);
        drawFooter();
        onChange(api.getLines());
      };
      tr.querySelector('.lg-qty').oninput = (e) => { l.qty = e.target.value === '' ? '' : Number(e.target.value); refresh(); };
      tr.querySelector('.lg-qty').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); search.focus(); } };
      const c = tr.querySelector('.lg-cost');
      if (c) { c.oninput = (e) => { l.cost = e.target.value === '' ? '' : Number(e.target.value); refresh(); };
               c.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); search.focus(); } }; }
      tr.querySelector('.lg-del').onclick = () => { lines.splice(Number(tr.dataset.i), 1); renderLines(); onChange(api.getLines()); };
    });
    drawFooter();
  }

  function drawFooter() {
    const units = lines.reduce((t, l) => t + (Number(l.qty) || 0), 0);
    const total = lines.reduce((t, l) => t + (Number(l.qty) || 0) * (Number(l.cost) || 0), 0);
    const span = 2 + (showOnHand ? 1 : 0);
    foot.innerHTML = lines.length
      ? `<tr><td colspan="${span}">${lines.length} item(s)</td><td class="num">${qtyFmt(units)}</td>${showCost ? `<td></td><td class="num">${money(total)}</td>` : ''}<td></td></tr>`
      : '';
  }

  // ---- "+ New product" (item not in the catalogue yet) ----
  function openNewProduct(prefillName) {
    sugg.style.display = 'none';
    const host = container.querySelector('#lg-newprod');
    host.innerHTML = `
      <div class="doc-card doc-card-tint">
        <h4>New product</h4>
        <div class="doc-grid">
          <div class="form-group"><label>Name *</label><input type="text" id="np-name" value="${esc(prefillName)}" /></div>
          <div class="form-group"><label>Barcode</label><input type="text" id="np-barcode" /></div>
          <div class="form-group"><label>Cost price</label><input type="number" id="np-cost" min="0" step="0.01" value="0" /></div>
          <div class="form-group"><label>Selling price *</label><input type="number" id="np-retail" min="0" step="0.01" /></div>
        </div>
        <div class="row-sm mt-3">
          <button type="button" class="btn btn-primary btn-sm" id="np-save">Create and add</button>
          <button type="button" class="btn btn-outline btn-sm" id="np-cancel">Cancel</button>
        </div>
      </div>`;
    host.querySelector('#np-cancel').onclick = () => { host.innerHTML = ''; search.focus(); };
    host.querySelector('#np-save').onclick = async () => {
      const name = host.querySelector('#np-name').value.trim();
      const barcode = host.querySelector('#np-barcode').value.trim();
      const cost = Number(host.querySelector('#np-cost').value || 0);
      const retailRaw = host.querySelector('#np-retail').value;
      if (!name) return Toast.error('Enter the product name.');
      if (retailRaw === '' || Number(retailRaw) < 0) return Toast.error('Enter the selling price.');
      const dup = products.find((p) => (barcode && p.barcode && norm(p.barcode) === norm(barcode)) || norm(p.name) === norm(name));
      if (dup) return Toast.error(`"${dup.name}" already exists - search for it above instead of creating it again.`);
      const btn = host.querySelector('#np-save');
      btn.disabled = true;
      const { data, error } = await supabase.from('products')
        .insert([{ shop_id: globalState.activeShopId, name, barcode: barcode || null, cost_price: cost,
                   retail_price: Number(retailRaw), track_inventory: true, is_active: true }])
        .select('id, name, sku, barcode, cost_price, retail_price').single();
      btn.disabled = false;
      if (error) return Toast.error(error.message);
      products.push(data); byId.set(data.id, data); onHand.set(data.id, 0);
      host.innerHTML = '';
      Toast.success(`Product "${data.name}" created.`);
      addProduct(data, true);
    };
    host.querySelector('#np-name').focus();
  }

  const api = {
    getLines: () => lines.map((l) => ({ product_id: l.product.id, quantity: Number(l.qty), unit_cost: Number(l.cost) || 0 })),
    hasLines: () => lines.length > 0,
    isDirty: () => lines.length > 0,
    totals: () => ({
      units: lines.reduce((t, l) => t + (Number(l.qty) || 0), 0),
      amount: lines.reduce((t, l) => t + (Number(l.qty) || 0) * (Number(l.cost) || 0), 0),
    }),
    validate() {
      const errs = [];
      if (!lines.length) errs.push('Add at least one item.');
      lines.forEach((l) => {
        if (!(Number(l.qty) > 0)) errs.push(`${l.product.name}: quantity must be greater than zero.`);
        if (showCost && !(Number(l.cost) >= 0)) errs.push(`${l.product.name}: enter a valid cost.`);
        if (limit && Number(l.qty) > stock(l.product)) errs.push(`${l.product.name}: only ${qtyFmt(stock(l.product))} in stock.`);
      });
      return errs;
    },
    focusSearch: () => search.focus(),
    // replace all lines, e.g. from a purchase order; returns how many could not be added (unknown product)
    setLines(arr) {
      lines.length = 0;
      (arr || []).forEach((a) => {
        const p = byId.get(a.product_id);
        if (p) lines.push({ product: p, qty: Number(a.qty), cost: Number(a.cost ?? p.cost_price ?? 0) });
      });
      renderLines(); onChange(api.getLines());
      return (arr || []).filter((a) => !byId.has(a.product_id)).length;
    },
    setLimit(v) { limit = !!v; renderLines(); },
  };
  renderLines();
  return api;
}
