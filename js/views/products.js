// Products: the list (#products), the Add / Edit page (#products?form=new | <id>) and the Import page
// (#products?import=1). The product code (SKU) and the barcode are generated automatically.
import { enhanceSelect } from '../components/FilterSelect.js';
import { confirmDialog } from '../components/Confirm.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { scoped, NIL_UUID } from '../tenant.js';
import { BarcodeGenerator } from '../components/BarcodeGenerator.js';
import { createReportTable } from '../components/ReportTable.js';
import { esc, money, fetchAll } from '../components/format.js';

const goto = (hash) => { window.location.hash = hash; };
const setTitle = (text) => {
  const el = document.getElementById('current-view-title');
  if (el) el.textContent = text;
  document.title = `${text} - QuickSell POS`;
};

// ====================================================================== shared data helpers
/** Next free product code: the highest plain number already used in this shop, plus one (first code: 10001). */
async function nextProductCode() {
  const { data } = await fetchAll(() => scoped(supabase.from('products').select('sku')).order('id'));
  const used = (data || []).map((r) => String(r.sku || '')).filter((v) => /^\d{1,9}$/.test(v)).map(Number);
  return String(Math.max(10000, ...used) + 1);
}

// Saves that include the newer product fields (description, colour, options) fall back to the core
// fields when the database does not have those columns yet (see supabase/migrations/20261211_product_form_fields.sql).
const isMissingColumn = (error) => error && (error.code === 'PGRST204' || error.code === '42703' || /column|schema cache/i.test(error.message || ''));

// ====================================================================== router entry
export async function mount(container, _tab, queryParams = new URLSearchParams()) {
  const form = queryParams.get('form');
  if (form) return mountForm(container, form);
  if (queryParams.get('import')) return mountImport(container);
  return mountList(container);
}

// ====================================================================== LIST
const SORTS = {
  name: 'Product name',
  code: 'Product code',
  category: 'Category',
  created: 'Recently created',
};

const COLUMNS = [
  {
    key: 'name', label: 'Product name', text: (p) => p.name,
    html: (p) => {
      const pic = p.image_url
        ? `<img src="${esc(p.image_url)}" alt="" class="pl-thumb" />`
        : `<span class="pl-thumb pl-thumb-empty"${p.tile_color ? ` style="background:${esc(p.tile_color)}"` : ''}><i data-lucide="image"></i></span>`;
      return `<span class="pl-name">${pic}<span>${esc(p.name)}</span></span>`;
    },
  },
  { key: 'code', label: 'Product code', text: (p) => p.sku || p.barcode || '-' },
  { key: 'category', label: 'Category', text: (p) => p.categories?.name || '-' },
  { key: 'sub', label: 'Sub category', hidden: true, text: () => '-' },
  { key: 'price', label: 'Price', text: (p) => money(p.retail_price) },
  { key: 'cost', label: 'Cost', text: (p) => money(p.cost_price) },
  { key: 'stockControl', label: 'Stock control', hidden: true, text: (p) => (p.track_inventory === false ? 'No' : 'Yes') },
  { key: 'stock', label: 'In stock', text: (p) => (p.track_inventory === false ? '-' : String(p.in_stock ?? 0)) },
  { key: 'variants', label: 'No of variants', text: () => '-' },
];

async function mountList(container) {
  let products = [];
  let categories = [];
  let category = 'ALL';
  let sort = 'created';
  let selected = [];
  let alive = true;
  let seq = 0;

  const header = `
    <div class="pl-head">
      <div class="pl-actions">
        <button type="button" class="btn btn-primary" data-act="add">Add product</button>
        <div class="rt-pop-wrap">
          <button type="button" class="rt-export" data-rt="export">Export <i data-lucide="chevron-down"></i></button>
          <div class="st-menu rt-menu-left hidden" data-rt-menu="export">
            <button type="button" data-export="csv">CSV</button>
            <button type="button" data-export="pdf">PDF</button>
            <button type="button" data-act="import">Import CSV</button>
          </div>
        </div>
        <button type="button" class="rt-export" data-act="import">Import</button>
        <div class="rt-pop-wrap">
          <button type="button" class="rt-icon" data-rt="more" title="More" aria-label="More"><i data-lucide="more-vertical"></i></button>
          <div class="st-menu rt-menu-left hidden" data-rt-menu="more">
            <button type="button" data-act="labels">Print labels</button>
          </div>
        </div>
        <button type="button" class="rt-icon pl-delete hidden" data-act="delete" title="Delete selected" aria-label="Delete selected"><i data-lucide="trash-2"></i></button>
      </div>
      <div class="pl-filters">
        <label class="pl-select">Categories<select data-category aria-label="Categories"><option value="ALL">All</option></select></label>
        <label class="pl-select">Sort by<select data-sort aria-label="Sort by">
          ${Object.entries(SORTS).map(([k, l]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${l}</option>`).join('')}
        </select></label>
      </div>
    </div>`;

  const table = createReportTable(container, {
    id: 'products', columns: COLUMNS, exportName: 'products', exportTitle: 'Products',
    header, exportMenu: false, emptyText: 'No products yet. Click "Add product" to create your first one.',
    onRefresh: () => load(),
    onRowClick: (id) => goto(`#products?form=${id}`),
  });
  table.setSelecting(true, (ids) => {
    selected = ids;
    const del = container.querySelector('.pl-delete');
    del.classList.toggle('hidden', !ids.length);
    del.title = `Delete selected (${ids.length})`;
  });

  const catSelect = container.querySelector('[data-category]');
  enhanceSelect(catSelect, { search: 'Search categories' });
  enhanceSelect(container.querySelector('[data-sort]'));
  const visibleRows = () => {
    const list = category === 'ALL' ? products : products.filter((p) => p.category_id === category);
    const by = {
      name: (a, b) => a.name.localeCompare(b.name),
      code: (a, b) => String(a.sku || '').localeCompare(String(b.sku || ''), undefined, { numeric: true }),
      category: (a, b) => String(a.categories?.name || '~').localeCompare(String(b.categories?.name || '~')) || a.name.localeCompare(b.name),
      created: (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')),
    }[sort];
    return [...list].sort(by);
  };
  const paint = () => table.setRows(visibleRows());

  async function load() {
    const mine = ++seq;
    table.setLoading('Loading products...');
    const [prodRes, invRes, catRes] = await Promise.all([
      fetchAll(() => scoped(supabase.from('products')
        .select('*, categories(name), measurement_units(name, short_code)')
        .eq('is_active', true).is('deleted_at', null)).order('created_at', { ascending: false }).order('id')),
      fetchAll(() => scoped(supabase.from('inventory').select('product_id, quantity_on_hand')).order('product_id')),
      scoped(supabase.from('categories').select('id, name').or('is_deleted.eq.false,is_deleted.is.null').is('deleted_at', null).order('name')),
    ]);
    if (!alive || mine !== seq) return;
    if (prodRes.error) { table.setError(prodRes.error.message); return; }

    const stock = new Map((invRes.data || []).map((r) => [r.product_id, Number(r.quantity_on_hand || 0)]));
    products = prodRes.data.map((p) => ({ ...p, in_stock: stock.get(p.id) ?? 0 }));
    categories = catRes.data || [];
    catSelect.innerHTML = '<option value="ALL">All</option>' + categories.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    catSelect.value = categories.some((c) => c.id === category) ? category : 'ALL';
    category = catSelect.value;
    paint();
  }

  // ---- delete selected
  async function deleteSelected() {
    if (!selected.length) return;
    const ids = [...selected];
    if (!(await confirmDialog({ title: 'Delete products?', message: `${ids.length} selected product(s) will be moved to Deleted Items. You can restore them later.`, confirmLabel: 'Delete', danger: true }))) return;
    const user = (await supabase.auth.getUser())?.data?.user;
    const { error } = await supabase.from('products')
      .update({ is_active: false, deleted_at: new Date().toISOString(), deleted_by: user?.id || null })
      .in('id', ids);
    if (error) { Toast.error(error.message); return; }
    Toast.success(`${ids.length} product(s) moved to deleted items.`);
    load();
  }

  // ---- print labels (3-dot menu)
  async function openPrintLabels() {
    const { data: list } = await fetchAll(() => scoped(supabase.from('products')
      .select('id, name, barcode, sku, retail_price').eq('is_active', true).is('deleted_at', null)).order('name').order('id'));
    if (!list.length) { Toast.error('No products available for barcode generation.'); return; }
    const currency = globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';
    const preset = selected[0];
    Modal.open({
      title: 'Print labels',
      content: `
        <form id="form-print-barcodes">
          <div class="form-group"><label>Product</label>
            <select id="barcode-select-product" required>
              ${list.map((p) => `<option value="${esc(p.id)}" ${p.id === preset ? 'selected' : ''}>${esc(p.name)} (${esc(p.barcode || p.sku || 'No code')})</option>`).join('')}
            </select></div>
          <div class="form-group"><label>Number of labels</label>
            <input type="number" id="barcode-print-count" value="1" min="1" max="100" required /></div>
          ${BarcodeGenerator.sizePickerHtml('print-label-size')}
          <button type="submit" class="btn btn-primary btn-block"><i data-lucide="printer"></i> Print</button>
        </form>`,
      onOpen: () => BarcodeGenerator.bindSizePicker('print-label-size'),
      onSubmit: async () => {
        const prod = list.find((p) => p.id === document.getElementById('barcode-select-product').value);
        if (!prod) return false;
        const count = parseInt(document.getElementById('barcode-print-count').value, 10) || 1;
        BarcodeGenerator.printLabels(prod, count, currency, BarcodeGenerator.readSizePicker('print-label-size'));
      },
    });
  }

  container.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'add') goto('#products?form=new');
    else if (act === 'import') goto('#products?import=1');
    else if (act === 'labels') openPrintLabels();
    else if (act === 'delete') deleteSelected();
  });
  catSelect.onchange = () => { category = catSelect.value; paint(); };
  container.querySelector('[data-sort]').onchange = (e) => { sort = e.target.value; paint(); };
  const unsubscribe = globalState.subscribeKey('products', () => load());

  load();
  return () => { alive = false; unsubscribe?.(); table.destroy(); };
}

// ====================================================================== ADD / EDIT PAGE
const SWATCHES = ['#e0e0e0', '#8080ff', '#80e5ac', '#d4ff6a', '#ffbf80', '#ff88c8', '#cf99dc', '#ff7d7d', '#ffff80'];
const INFO = {
  soldBy: 'How the item is counted at the till, for example each, kg or litre.',
  price: 'The normal selling price of one unit.',
  priceChange: 'Lets the cashier change the price while selling.',
  quantityChange: 'Lets the cashier enter a quantity while selling.',
  composite: 'An item made up of other items from your stock.',
  combo: 'A bundle of items sold together at one price.',
  variant: 'The same item in different sizes, colours or other options.',
  ingredient: 'An item used to make other products.',
};
const info = (key) => `<i data-lucide="info" class="pf-info" title="${esc(INFO[key])}"></i>`;
const toggle = (name, on) => `<label class="qs-switch"><input type="checkbox" name="${name}" ${on ? 'checked' : ''} /><span class="qs-slider"></span></label>`;
const mfield = (label, inner, extra = '') => `<div class="mf ${extra}">${inner}<label>${label}</label></div>`;

async function mountForm(container, formId) {
  const isEdit = formId !== 'new';
  const currency = globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';
  setTitle(isEdit ? 'Edit product' : 'Add product');

  container.innerHTML = '<div class="chart-box"><div class="st-empty">Loading...</div></div>';
  const [catRes, unitRes, prodRes, code] = await Promise.all([
    supabase.from('categories').select('id, name').eq('shop_id', globalState.activeShopId || NIL_UUID)
      .or('is_deleted.eq.false,is_deleted.is.null').is('deleted_at', null).order('name'),
    supabase.from('measurement_units').select('id, name, short_code').eq('is_active', true).order('name'),
    isEdit ? scoped(supabase.from('products').select('*').eq('id', formId)).maybeSingle() : Promise.resolve({ data: null }),
    isEdit ? Promise.resolve('') : nextProductCode(),
  ]);
  const prod = prodRes.data;
  if (isEdit && !prod) {
    container.innerHTML = '<div class="chart-box"><div class="st-empty">This product could not be found.</div></div>';
    return null;
  }

  const categories = catRes.data || [];
  const units = unitRes.data || [];
  const defaultUnit = prod?.unit_id || units.find((u) => /^each$/i.test(u.name))?.id || units[0]?.id || '';
  const prefilledBarcode = prod?.barcode || BarcodeGenerator.generateEan13();
  const color = prod?.tile_color || '';
  let mode = color && !prod?.image_url ? 'color' : 'image';
  let pickedColor = color || SWATCHES[0];
  let file = null;

  container.innerHTML = `
    <form id="product-form" novalidate>
      <section class="pf-card">
        <h3>Product information</h3>
        <div class="pf-grid">
          ${mfield('Product name', `<input type="text" name="name" placeholder=" " maxlength="120" value="${esc(prod?.name || '')}" required />`)}
          ${mfield(`Sold by ${info('soldBy')}`, `<select name="unit_id">${units.length ? units.map((u) => `<option value="${esc(u.id)}" ${u.id === defaultUnit ? 'selected' : ''}>${esc(u.name)}</option>`).join('') : '<option value="">Each</option>'}</select>`, 'mf-select')}
          ${mfield('Category', `<select name="category_id"><option value="">No category</option>${categories.map((c) => `<option value="${esc(c.id)}" ${prod?.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`, 'mf-select')}
          <div></div>
          ${mfield('Product code', `<input type="text" name="sku" placeholder=" " maxlength="40" value="${esc(prod?.sku || code)}" />`)}
          ${mfield('Barcode (Optional)', `<input type="text" name="barcode" placeholder=" " maxlength="40" value="${esc(prefilledBarcode)}" />`)}
          ${mfield('Description (Optional)', `<input type="text" name="description" placeholder=" " maxlength="500" value="${esc(prod?.description || '')}" />`, 'pf-wide')}
        </div>
      </section>

      <section class="pf-card">
        <h3>Price information</h3>
        <div class="pf-grid pf-grid-center">
          ${mfield(`Regular unit price (${esc(currency)}) ${info('price')}`, `<input type="number" name="retail_price" step="0.01" min="0" placeholder=" " value="${prod ? Number(prod.retail_price || 0) : ''}" required />`)}
          <div class="pf-toggle"><span>Price change ${info('priceChange')}</span>${toggle('allow_price_change', prod?.allow_price_change !== false)}</div>
          ${mfield(`Regular unit cost (${esc(currency)})`, `<input type="number" name="cost_price" step="0.01" min="0" placeholder=" " value="${prod ? Number(prod.cost_price || 0) : '0.00'}" />`)}
          <div class="pf-toggle"><span>Quantity change ${info('quantityChange')}</span>${toggle('allow_quantity_change', !!prod?.allow_quantity_change)}</div>
        </div>
      </section>

      <section class="pf-card">
        <h3>Inventory</h3>
        <div class="pf-toggle pf-inline"><span>Stock control</span>${toggle('track_inventory', prod?.track_inventory !== false && !!prod)}</div>
      </section>

      <section class="pf-card pf-collapse" id="pf-more">
        <button type="button" class="pf-collapse-head" aria-expanded="false"><h3>Additional options</h3><i data-lucide="chevron-down"></i></button>
        <div class="pf-grid pf-options hidden">
          <label class="check-row"><input type="checkbox" name="is_composite" ${prod?.is_composite ? 'checked' : ''} /> Composite product ${info('composite')}</label>
          <label class="check-row"><input type="checkbox" name="is_combo" ${prod?.is_combo ? 'checked' : ''} /> Combo product ${info('combo')}</label>
          <label class="check-row"><input type="checkbox" name="has_variants" ${prod?.has_variants ? 'checked' : ''} /> Variant product ${info('variant')}</label>
          <label class="check-row"><input type="checkbox" name="is_ingredient" ${prod?.is_ingredient ? 'checked' : ''} /> Ingredient product ${info('ingredient')}</label>
        </div>
      </section>

      <section class="pf-card">
        <h3>Upload image</h3>
        <div class="pf-image-row">
          <div>
            <label class="check-row"><input type="radio" name="img_mode" value="image" ${mode === 'image' ? 'checked' : ''} /> Image</label>
            <button type="button" class="pf-imgbox" id="pf-imgbox" aria-label="Choose an image">
              ${prod?.image_url ? `<img src="${esc(prod.image_url)}" alt="" />` : '<i data-lucide="image"></i>'}
            </button>
            <input type="file" id="pf-file" accept="image/*" class="hidden" />
          </div>
          <div>
            <label class="check-row"><input type="radio" name="img_mode" value="color" ${mode === 'color' ? 'checked' : ''} /> Choose a color</label>
            <div class="pf-swatches" id="pf-swatches">
              ${SWATCHES.map((c) => `<button type="button" class="pf-swatch${c === pickedColor ? ' is-picked' : ''}" data-color="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}
            </div>
          </div>
        </div>
      </section>

      <section class="pf-card pf-actions">
        <button type="button" class="btn btn-outline" id="pf-cancel">Cancel</button>
        <button type="submit" class="btn btn-primary" id="pf-save">Save</button>
      </section>
    </form>`;

  const formEl = container.querySelector('#product-form');
  const imgbox = container.querySelector('#pf-imgbox');
  const fileInput = container.querySelector('#pf-file');
  const chooseMode = (m) => { mode = m; formEl.querySelector(`input[name=img_mode][value=${m}]`).checked = true; };
  window.lucide?.createIcons({ root: container });

  container.querySelector('.pf-collapse-head').onclick = (e) => {
    const head = e.currentTarget;
    const open = head.getAttribute('aria-expanded') !== 'true';
    head.setAttribute('aria-expanded', String(open));
    container.querySelector('.pf-options').classList.toggle('hidden', !open);
    head.classList.toggle('is-open', open);
  };
  imgbox.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    file = fileInput.files[0] || null;
    if (!file) return;
    imgbox.innerHTML = '';
    const img = document.createElement('img');
    img.alt = '';
    img.src = URL.createObjectURL(file);
    imgbox.appendChild(img);
    chooseMode('image');
  };
  formEl.querySelectorAll('input[name=img_mode]').forEach((r) => { r.onchange = () => { mode = r.value; }; });
  container.querySelector('#pf-swatches').onclick = (e) => {
    const sw = e.target.closest('[data-color]');
    if (!sw) return;
    pickedColor = sw.dataset.color;
    container.querySelectorAll('.pf-swatch').forEach((b) => b.classList.toggle('is-picked', b === sw));
    chooseMode('color');
  };
  container.querySelector('#pf-cancel').onclick = () => goto('#products');

  formEl.onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(formEl).entries());
    const checked = (n) => formEl.elements[n].checked;
    const saveBtn = container.querySelector('#pf-save');

    const name = String(fd.name || '').trim();
    if (!name) { Toast.error('Enter the product name.'); formEl.elements.name.focus(); return; }
    const price = parseFloat(fd.retail_price);
    if (Number.isNaN(price) || price < 0) { Toast.error('Enter the regular unit price.'); formEl.elements.retail_price.focus(); return; }

    saveBtn.disabled = true;
    const fail = (msg) => { Toast.error(msg); saveBtn.disabled = false; };

    // product code and barcode are automatic when left empty (or when the prefilled code was taken meanwhile)
    let sku = String(fd.sku || '').trim();
    if (!sku || (!isEdit && sku === code)) sku = await nextProductCode();
    const barcode = String(fd.barcode || '').trim() || BarcodeGenerator.generateEan13();

    for (const [field, value, label] of [['sku', sku, 'product code'], ['barcode', barcode, 'barcode']]) {
      let dup = scoped(supabase.from('products').select('id').eq(field, value).is('deleted_at', null)).limit(1);
      if (isEdit) dup = dup.neq('id', prod.id);
      const { data: clash } = await dup;
      if (clash?.length) { fail(`That ${label} is already used by another product.`); return; }
    }

    let imageUrl = mode === 'color' ? null : (prod?.image_url || null);
    if (mode === 'image' && file) {
      const path = `${globalState.activeShopId || 'common'}/${Date.now()}.${file.name.split('.').pop()}`;
      const { error: upErr } = await supabase.storage.from('product-images').upload(path, file, { cacheControl: '3600', upsert: true });
      if (upErr) Toast.error(`Image upload failed: ${upErr.message}`);
      else imageUrl = supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl;
    }

    const nowIso = new Date().toISOString();
    const core = {
      shop_id: globalState.activeShopId,
      name, sku, barcode,
      image_url: imageUrl,
      retail_price: price,
      cost_price: parseFloat(fd.cost_price) || 0,
      category_id: fd.category_id || null,
      unit_id: fd.unit_id || null,
      track_inventory: checked('track_inventory'),
      is_active: true,
      updated_at: nowIso,
    };
    const extra = {
      description: String(fd.description || '').trim() || null,
      allow_price_change: checked('allow_price_change'),
      allow_quantity_change: checked('allow_quantity_change'),
      is_composite: checked('is_composite'),
      is_combo: checked('is_combo'),
      has_variants: checked('has_variants'),
      is_ingredient: checked('is_ingredient'),
      tile_color: mode === 'color' ? pickedColor : null,
    };

    const id = isEdit ? prod.id : crypto.randomUUID();
    const write = (row) => (isEdit
      ? supabase.from('products').update(row).eq('id', id)
      : supabase.from('products').insert([{ ...row, id, created_at: nowIso }]));
    let { error } = await write({ ...core, ...extra });
    let partial = false;
    if (isMissingColumn(error)) { partial = true; ({ error } = await write(core)); }
    if (error) { fail(error.message); return; }

    if (!isEdit && globalState.activeShopId) {
      await supabase.from('inventory').insert([{ shop_id: globalState.activeShopId, product_id: id, quantity_on_hand: 0, min_stock_level: 5.0, updated_at: nowIso }]);
    }
    if (partial) Toast.info('Saved. Description, colour and options need the product-fields database update to be stored.');
    else Toast.success('Product saved.');
    goto('#products');
  };

  return null;
}

// ====================================================================== IMPORT PAGE
const TEMPLATE = [
  ['Product name', 'Product code', 'Barcode', 'Category', 'Sold by', 'Price', 'Cost', 'In stock', 'Description'],
  ['Sample hair band', '', '', 'Hair dressing', 'Each', '35.00', '20.00', '50', 'Delete these two sample rows'],
  ['Sample body lotion', '', '', 'Body lotion', 'Each', '500.00', '420.00', '10', ''],
];
const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES = {
  name: ['productname', 'name', 'itemname', 'product'],
  sku: ['productcode', 'sku', 'code', 'itemcode'],
  barcode: ['barcode', 'ean'],
  category: ['category'],
  unit: ['soldby', 'unit', 'uom'],
  price: ['price', 'retailprice', 'regularunitprice', 'sellingprice'],
  cost: ['cost', 'costprice', 'regularunitcost'],
  stock: ['instock', 'stock', 'quantity', 'qty'],
  description: ['description'],
};

/** RFC 4180 style CSV reader: quoted cells, doubled quotes, commas and line breaks inside quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

function downloadTemplate() {
  const blob = new Blob(['\uFEFF' + TEMPLATE.map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'products-template.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

async function mountImport(container) {
  let file = null;
  container.innerHTML = `
    <section class="pf-card">
      <h3>Import products</h3>
      <p class="imp-line"><a href="#" class="imp-link" data-template>Download template file</a> <strong>with</strong> sample data</p>
      <p class="imp-line">If you are using another language, save your file as <a href="#" class="imp-link" data-template>CSV UTF-8 (Comma delimited) (.csv)</a> template.</p>
      <p class="text-note">Product code and barcode are created for you when left empty. A product code that already exists updates that product. Opening stock is only set for new products.</p>
      <div class="imp-drop" id="imp-drop" tabindex="0" role="button" aria-label="Choose a CSV file">
        <strong>Drag &amp; drop file</strong>
        <span id="imp-hint">or <b>click to browse</b> your computer</span>
        <input type="file" id="imp-file" accept=".csv,text/csv" class="hidden" />
      </div>
    </section>
    <section class="pf-card pf-actions" id="imp-actions">
      <button type="button" class="btn btn-outline" id="imp-cancel">Cancel</button>
      <button type="button" class="btn btn-primary" id="imp-upload" disabled>Upload</button>
    </section>`;

  const drop = container.querySelector('#imp-drop');
  const input = container.querySelector('#imp-file');
  const uploadBtn = container.querySelector('#imp-upload');
  const pick = (f) => {
    if (!f) return;
    if (!/\.csv$/i.test(f.name)) { Toast.error('Choose a .csv file.'); return; }
    file = f;
    container.querySelector('#imp-hint').innerHTML = `<b>${esc(f.name)}</b> is ready to upload`;
    uploadBtn.disabled = false;
  };
  container.querySelectorAll('[data-template]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); downloadTemplate(); }; });
  drop.onclick = () => input.click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  input.onchange = () => pick(input.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('is-over'); };
  drop.ondragleave = () => drop.classList.remove('is-over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('is-over'); pick(e.dataTransfer.files[0]); };
  container.querySelector('#imp-cancel').onclick = () => goto('#products');

  uploadBtn.onclick = async () => {
    uploadBtn.disabled = true;
    uploadBtn.textContent = 'Uploading...';
    try {
      showResult(await runImport(file));
    } catch (err) {
      Toast.error(err.message || 'The import failed.');
      uploadBtn.disabled = false;
      uploadBtn.textContent = 'Upload';
    }
  };

  function showResult({ created, updated, errors }) {
    container.innerHTML = `
      <section class="pf-card">
        <h3>Import finished</h3>
        <p class="imp-line"><strong>${created}</strong> added, <strong>${updated}</strong> updated, <strong>${errors.length}</strong> skipped.</p>
        ${errors.length ? `<ul class="imp-errors">${errors.slice(0, 20).map((m) => `<li>${esc(m)}</li>`).join('')}${errors.length > 20 ? `<li>and ${errors.length - 20} more</li>` : ''}</ul>` : ''}
      </section>
      <section class="pf-card pf-actions"><button type="button" class="btn btn-primary" id="imp-done">Back to products</button></section>`;
    container.querySelector('#imp-done').onclick = () => goto('#products');
  }
  return null;
}

async function runImport(file) {
  const table = parseCsv(await file.text());
  if (table.length < 2) throw new Error('The file has no product rows.');

  const header = table[0].map(norm);
  const col = {};
  Object.entries(ALIASES).forEach(([key, names]) => { col[key] = header.findIndex((h) => names.includes(h)); });
  if (col.name < 0) throw new Error('The file needs a "Product name" column. Download the template to see the layout.');
  const cell = (r, key) => (col[key] >= 0 ? String(r[col[key]] ?? '').trim() : '');

  const shopId = globalState.activeShopId;
  if (!shopId) throw new Error('No active store is selected.');
  const nowIso = new Date().toISOString();

  const [existingRes, catRes, unitRes] = await Promise.all([
    fetchAll(() => scoped(supabase.from('products').select('id, sku, barcode').is('deleted_at', null)).order('id')),
    scoped(supabase.from('categories').select('id, name').or('is_deleted.eq.false,is_deleted.is.null').is('deleted_at', null)),
    supabase.from('measurement_units').select('id, name, short_code').eq('is_active', true),
  ]);
  if (existingRes.error) throw new Error(existingRes.error.message);
  const bySku = new Map(existingRes.data.filter((p) => p.sku).map((p) => [p.sku, p.id]));
  const usedBarcodes = new Set(existingRes.data.map((p) => p.barcode).filter(Boolean));
  const usedSkus = new Set(bySku.keys());
  const cats = new Map((catRes.data || []).map((c) => [c.name.toLowerCase(), c.id]));
  const units = new Map();
  (unitRes.data || []).forEach((u) => { units.set(String(u.name).toLowerCase(), u.id); if (u.short_code) units.set(String(u.short_code).toLowerCase(), u.id); });

  let counter = Number(await nextProductCode());
  const freshSku = () => { while (usedSkus.has(String(counter))) counter += 1; const v = String(counter); usedSkus.add(v); counter += 1; return v; };
  const freshBarcode = () => { let b; do { b = BarcodeGenerator.generateEan13(); } while (usedBarcodes.has(b)); usedBarcodes.add(b); return b; };

  const errors = [];
  const toCreate = [];
  const toUpdate = [];
  const seenInFile = new Set();

  for (let i = 1; i < table.length; i += 1) {
    const r = table[i];
    const line = i + 1;
    const name = cell(r, 'name');
    if (!name) { errors.push(`Row ${line}: no product name.`); continue; }
    const price = cell(r, 'price') === '' ? 0 : Number(cell(r, 'price').replace(/,/g, ''));
    const cost = cell(r, 'cost') === '' ? 0 : Number(cell(r, 'cost').replace(/,/g, ''));
    const stock = cell(r, 'stock') === '' ? 0 : Number(cell(r, 'stock').replace(/,/g, ''));
    if ([price, cost, stock].some((n) => Number.isNaN(n) || n < 0)) { errors.push(`Row ${line} (${name}): price, cost and stock must be numbers of 0 or more.`); continue; }

    let sku = cell(r, 'sku');
    if (sku && seenInFile.has(sku)) { errors.push(`Row ${line} (${name}): the product code ${sku} appears twice in the file.`); continue; }
    if (sku) seenInFile.add(sku);

    // categories that do not exist yet are created
    let categoryId = null;
    const catName = cell(r, 'category');
    if (catName) {
      categoryId = cats.get(catName.toLowerCase()) || null;
      if (!categoryId) {
        const { data: made, error } = await supabase.from('categories')
          .insert([{ shop_id: shopId, name: catName, is_deleted: false, created_at: nowIso, updated_at: nowIso }]).select('id').single();
        if (error) { errors.push(`Row ${line} (${name}): could not create the category "${catName}" (${error.message}).`); continue; }
        categoryId = made.id;
        cats.set(catName.toLowerCase(), categoryId);
      }
    }

    const base = {
      shop_id: shopId, name,
      retail_price: price, cost_price: cost,
      category_id: categoryId,
      unit_id: units.get(cell(r, 'unit').toLowerCase()) || null,
      is_active: true, updated_at: nowIso,
    };
    if (sku && bySku.has(sku)) {
      toUpdate.push({ id: bySku.get(sku), row: { ...base, ...(cell(r, 'barcode') ? { barcode: cell(r, 'barcode') } : {}) } });
    } else {
      if (!sku) sku = freshSku();
      const barcode = cell(r, 'barcode') || freshBarcode();
      toCreate.push({ row: { ...base, id: crypto.randomUUID(), sku, barcode, track_inventory: true, created_at: nowIso }, stock });
    }
  }

  let created = 0;
  for (let i = 0; i < toCreate.length; i += 100) {
    const chunk = toCreate.slice(i, i + 100);
    const { error } = await supabase.from('products').insert(chunk.map((c) => c.row));
    if (error) { errors.push(`Products ${i + 1} to ${i + chunk.length} of the new ones were not added: ${error.message}`); continue; }
    created += chunk.length;
    await supabase.from('inventory').insert(chunk.map((c) => ({
      shop_id: shopId, product_id: c.row.id, quantity_on_hand: c.stock, min_stock_level: 5.0, updated_at: nowIso,
    })));
  }

  let updated = 0;
  for (let i = 0; i < toUpdate.length; i += 10) {
    await Promise.all(toUpdate.slice(i, i + 10).map(async (u) => {
      const { error } = await supabase.from('products').update(u.row).eq('id', u.id);
      if (error) errors.push(`${u.row.name}: ${error.message}`); else updated += 1;
    }));
  }
  return { created, updated, errors };
}
