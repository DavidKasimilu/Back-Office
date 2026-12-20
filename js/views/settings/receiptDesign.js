import { isEmailEnabled } from '../../components/addons.js';
import { supabase } from '../../supabaseClient.js';
import { globalState } from '../../state.js';
import { Modal } from '../../components/Modal.js';
import { Toast } from '../../components/Toast.js';

// =========================================================================
// Design receipt
//   Left : receipt logo + e-receipt logo, then the settings in groups.
//   Right: "Receipt view": the PRINTED receipt (what the POS prints and shares as text / PDF) or the E-RECEIPT
//          (the email and the online link), updated live as the settings change.
//   Saved in receipt_templates (one row per shop). The POS app, the receipt email and the online receipt page all
//   read that row, so what you see on the right is what customers get.
// =========================================================================

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Same defaults as js/receipt-design.js in the POS app: a shop that never saved a design prints what it always did.
const DESIGN_DEFAULTS = {
  show_logo: true, show_address: true, show_phone: true, show_customer: true,
  product_code: false, product_name: true, line_number: false,
  total_products: false, total_quantity: false,
  item_remarks: true, payment_reference: true,
  receipt_comments: false, customer_signature: false,
  print_gross_total: false, hide_included_tax: false,
};

const BUCKET = 'receipt-logos';
const LOGO_LIMITS = { logo: { w: 384, h: 200, file: 'receipt.png' }, ereceipt: { w: 480, h: 160, file: 'ereceipt.png' } };

// sample sale for the previews
const SAMPLE = {
  receipt_no: '1-2112076', date: '13 Dec 2026, 1:38 PM', cashier: 'Alex Morgan',
  customer: { name: 'Jordan Lee', phone: '0712 345 678', email: 'jordan@example.com', address: 'Moi Avenue, Mombasa' },
  items: [
    { id: 'p1', name: 'Coca-Cola 500ml', code: '10001', qty: 2, price: 100, remark: 'Cold' },
    { id: 'p2', name: 'Chocolate Bar', code: '10002', qty: 1, price: 150, remark: '' },
  ],
  discount: 20, tax: 40,
  pay: { label: 'Mobile Money', ref: 'QWE123RTY' },
};
const money = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------
// the two previews (kept in step with the POS: js/receipt.js and receipt.html there, send-receipt here)
// ---------------------------------------------------------------------------
function sampleNumbers() {
  const gross = SAMPLE.items.reduce((s, i) => s + i.qty * i.price, 0);
  return { gross, subtotal: gross, total: gross - SAMPLE.discount };
}

function itemTitle(i, n, d) {
  const t = d.product_name === false && d.product_code ? i.code : i.name;
  return `${d.line_number ? `${n + 1}. ` : ''}${t}`;
}

function printedHtml(s, currency, shop) {
  const d = s.design;
  const nums = sampleNumbers();
  const showTax = s.show_tax_breakdown && !d.hide_included_tax;
  const row = (l, r, b) => `<div class="r${b ? ' b' : ''}"><span>${l}</span><span>${r}</span></div>`;
  const logo = d.show_logo !== false && s.logo_url ? `<img src="${esc(s.logo_url)}" alt="">` : '';
  const cust = d.show_customer !== false ? SAMPLE.customer : null;
  return `
    <div class="rd-slip">
      ${logo}
      <div class="c h">${esc(s.business_name || shop.name || 'Your shop')}</div>
      ${d.show_address !== false ? `<div class="c s">${esc(shop.address || 'Shop address')}</div>` : ''}
      ${d.show_phone !== false ? `<div class="c s">Tel: ${esc(shop.phone || '0700 000 000')}</div>` : ''}
      ${s.tax_pin ? `<div class="c s">PIN: ${esc(s.tax_pin)}</div>` : ''}
      ${s.header_text ? `<div class="c s">${esc(s.header_text)}</div>` : ''}
      <hr>
      ${row('Receipt', SAMPLE.receipt_no)}
      ${row('Date', SAMPLE.date)}
      ${s.show_cashier_name ? row('Served by', SAMPLE.cashier) : ''}
      ${cust ? `<hr>${row('Customer', esc(cust.name))}${row('Phone', esc(cust.phone))}<div class="s">Address: ${esc(cust.address)}</div>` : ''}
      <hr>
      ${SAMPLE.items.map((i, n) => `
        <div><strong>${esc(itemTitle(i, n, d))}</strong></div>
        ${d.product_code && d.product_name !== false ? `<div class="s">Code: ${esc(i.code)}</div>` : ''}
        ${d.item_remarks !== false && i.remark ? `<div class="s">Remark: ${esc(i.remark)}</div>` : ''}
        ${row(`${i.qty} x ${money(i.price)}`, money(i.qty * i.price))}`).join('')}
      <hr>
      ${d.print_gross_total ? row('Gross total', money(nums.gross)) : ''}
      ${row('Subtotal', money(nums.subtotal))}
      ${row('Discount', `-${money(SAMPLE.discount)}`)}
      ${showTax ? row('Tax', money(SAMPLE.tax)) : ''}
      ${row(`TOTAL (${esc(currency)})`, money(nums.total), true)}
      ${d.total_products || d.total_quantity ? `<hr>${d.total_products ? row('Total products', String(SAMPLE.items.length)) : ''}${d.total_quantity ? row('Total quantity', String(SAMPLE.items.reduce((a, i) => a + i.qty, 0))) : ''}` : ''}
      <hr>
      ${row(SAMPLE.pay.label, money(nums.total))}
      ${d.payment_reference !== false ? `<div class="s">Ref: ${SAMPLE.pay.ref}</div>` : ''}
      ${d.receipt_comments ? '<hr><div class="s">Comments:</div><div class="gap"></div>' : ''}
      ${d.customer_signature ? '<div class="sig s">Customer signature</div>' : ''}
      <hr>
      ${s.footer_text ? `<div class="c">${esc(s.footer_text)}</div>` : ''}
    </div>`;
}

function ereceiptHtml(s, currency, shop, format) {
  const d = s.design;
  const nums = sampleNumbers();
  const showTax = s.show_tax_breakdown && !d.hide_included_tax;
  const name = s.business_name || shop.name || 'Your shop';
  const logo = d.show_logo !== false && s.ereceipt_logo_url ? `<img src="${esc(s.ereceipt_logo_url)}" alt="">` : '';
  const cust = d.show_customer !== false ? SAMPLE.customer : null;
  const head = [
    d.show_address !== false ? esc(shop.address || 'Shop address') : '',
    d.show_phone !== false ? `Tel: ${esc(shop.phone || '0700 000 000')}` : '',
    s.tax_pin ? `PIN: ${esc(s.tax_pin)}` : '',
    s.header_text ? esc(s.header_text) : '',
  ].filter(Boolean).map((x) => `<div class="sub">${x}</div>`).join('');
  const sub = (i) => [d.product_code && d.product_name !== false ? `Code: ${esc(i.code)}` : '', d.item_remarks !== false && i.remark ? `Remark: ${esc(i.remark)}` : ''].filter(Boolean).join('<br>');
  const totals = `
    ${d.print_gross_total ? `<div class="row mut"><span>Gross total</span><span>${money(nums.gross)}</span></div>` : ''}
    <div class="row mut"><span>Subtotal</span><span>${money(nums.subtotal)}</span></div>
    <div class="row mut"><span>Discount</span><span>-${money(SAMPLE.discount)}</span></div>
    ${showTax ? `<div class="row mut"><span>Tax</span><span>${money(SAMPLE.tax)}</span></div>` : ''}`;
  const counts = `
    ${d.total_products ? `<div class="row mut"><span>Total products</span><span>${SAMPLE.items.length}</span></div>` : ''}
    ${d.total_quantity ? `<div class="row mut"><span>Total quantity</span><span>${SAMPLE.items.reduce((a, i) => a + i.qty, 0)}</span></div>` : ''}`;
  const tail = `
    ${d.receipt_comments ? '<div class="tag">COMMENTS</div><div class="gap"></div>' : ''}
    ${d.customer_signature ? '<div class="sig">Customer signature</div>' : ''}
    ${s.footer_text ? `<div class="thanks">${esc(s.footer_text)}</div>` : ''}`;

  if (format === 'professional') {
    return `
    <div class="rd-ereceipt pro">
      <div class="bar"></div>
      <div class="brand">${logo}<span class="nm">${esc(name)}</span></div>${head}
      <div class="meta"><div><span>Receipt no:</span> <b>${SAMPLE.receipt_no}</b></div>
        ${s.show_cashier_name ? `<div><span>Cashier:</span> <b>${SAMPLE.cashier}</b></div>` : ''}
        <div><span>Date:</span> <b>${SAMPLE.date}</b></div></div>
      ${cust ? `<div class="tag">INVOICED TO</div><div><b>${esc(cust.name)}</b></div><div class="sub">${esc(cust.address)}</div><div class="sub">${esc(cust.phone)}</div>` : ''}
      <table><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Total</th></tr></thead><tbody>
        ${SAMPLE.items.map((i, n) => `<tr><td>${esc(itemTitle(i, n, d))}${sub(i) ? `<small>${sub(i)}</small>` : ''}</td><td class="n">${i.qty}</td><td class="n">${money(i.price)}</td><td class="n">${money(i.qty * i.price)}</td></tr>`).join('')}
      </tbody></table>
      <div>${totals}${counts}</div>
      <div class="gt"><span>Grand total (${esc(currency)})</span><span>${money(nums.total)}</span></div>
      <div class="tag">PAYMENT</div>
      <div class="row"><span>${SAMPLE.pay.label}${d.payment_reference !== false ? ` (${SAMPLE.pay.ref})` : ''}</span><span>${money(nums.total)}</span></div>
      ${tail}
    </div>`;
  }
  return `
    <div class="rd-ereceipt">
      <div class="brand">${logo}<span class="nm">${esc(name)}</span></div>${head}
      <div class="big"><small>Total (${esc(currency)})</small><strong>${money(nums.total)}</strong></div>
      ${SAMPLE.items.map((i, n) => `<div class="item"><div>${esc(itemTitle(i, n, d))}<small>${i.qty} x ${money(i.price)}${sub(i) ? `<br>${sub(i)}` : ''}</small></div><span>${money(i.qty * i.price)}</span></div>`).join('')}
      <div>${totals}<div class="row grand"><span>Grand total</span><span>${money(nums.total)}</span></div>${counts}</div>
      <div class="charged"><div class="row"><span>Amount charged &middot; ${SAMPLE.pay.label}</span><strong>${esc(currency)} ${money(nums.total)}</strong></div>
        ${d.payment_reference !== false ? `<div class="sub">Ref: ${SAMPLE.pay.ref}</div>` : ''}</div>
      <div class="kv">
        <div class="row"><span>Receipt no</span><span>${SAMPLE.receipt_no}</span></div>
        ${cust ? `<div class="row"><span>Customer</span><span>${esc(cust.name)}</span></div>` : ''}
        ${s.show_cashier_name ? `<div class="row"><span>Cashier</span><span>${SAMPLE.cashier}</span></div>` : ''}
        <div class="row"><span>Date</span><span>${SAMPLE.date}</span></div>
      </div>
      ${tail}
    </div>`;
}

// ---------------------------------------------------------------------------
// logo: shrink in the browser, flatten on white, upload to the public bucket
// ---------------------------------------------------------------------------
function readImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not a picture we can read.')); };
    img.src = url;
  });
}

async function shrinkLogo(file, kind) {
  if (!/^image\//.test(file.type)) throw new Error('Choose a picture (PNG or JPG).');
  if (file.size > 6 * 1024 * 1024) throw new Error('That picture is too large. Use one under 6 MB.');
  const img = await readImage(file);
  const lim = LOGO_LIMITS[kind];
  const scale = Math.min(1, lim.w / img.naturalWidth, lim.h / img.naturalHeight);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * scale));
  c.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';                    // transparent logos print / email on white
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not prepare the picture.'))), 'image/png'));
}

// ---------------------------------------------------------------------------
// the page
// ---------------------------------------------------------------------------
export async function renderReceiptDesignerPane(target, ctx = {}) {
  const shopId = globalState.activeShopId;
  const shop = globalState.activeShop || {};
  const currency = globalState.preferences?.currency || shop.currency || 'KES';
  const canManage = ctx.canManage !== false;

  const { data: row, error: loadErr } = await supabase.from('receipt_templates').select('*').eq('shop_id', shopId).maybeSingle();
  const missingSql = !!loadErr && /column|schema|receipt_templates/i.test(loadErr.message || '');

  const state = {
    business_name: row?.business_name ?? shop.name ?? '',
    tax_pin: row?.tax_pin ?? '',
    header_text: row?.header_text ?? '',
    footer_text: row ? (row.footer_text ?? '') : 'Thank you for shopping with us!',
    show_tax_breakdown: row ? row.show_tax_breakdown !== false : true,
    show_cashier_name: row ? row.show_cashier_name !== false : true,
    logo_url: row?.logo_url || '',
    ereceipt_logo_url: row?.ereceipt_logo_url || '',
    ereceipt_format: row?.ereceipt_format === 'professional' ? 'professional' : 'standard',
    ereceipt_attach_pdf: !!row?.ereceipt_attach_pdf,
    design: { ...DESIGN_DEFAULTS, ...(row?.design || {}) },
  };
  let view = 'printed';                      // printed | ereceipt
  let dirty = false;

  const toggle = (scope, key, title, desc) => {
    const on = scope === 'design' ? state.design[key] !== false && !!state.design[key] : !!state[key];
    return `
      <div class="rd-row">
        <div><div class="rd-title">${title}</div>${desc ? `<div class="rd-desc">${desc}</div>` : ''}</div>
        <label class="qs-switch" title="${esc(title)}"><input type="checkbox" data-scope="${scope}" data-key="${key}" ${on ? 'checked' : ''} /><span class="qs-slider"></span></label>
      </div>`;
  };
  const textField = (key, label, ph, area) => `
    <div class="rd-field"><label>${label}</label>
      ${area ? `<textarea data-text="${key}" rows="2" maxlength="240" placeholder="${esc(ph)}">${esc(state[key])}</textarea>`
        : `<input type="text" data-text="${key}" maxlength="80" value="${esc(state[key])}" placeholder="${esc(ph)}" />`}</div>`;
  const acc = (key, title, body, open) => `
    <div class="rd-acc ${open ? 'open' : ''}" data-acc="${key}">
      <button type="button" class="rd-acc-head" data-acc-head="${key}"><span>${title}</span><i data-lucide="chevron-down"></i></button>
      <div class="rd-acc-body">${body}</div>
    </div>`;
  const logoBox = (kind, title, hint) => `
    <div class="rd-logo">
      <div class="rd-logo-label">${title} <i data-lucide="info" title="${esc(hint)}"></i></div>
      <div class="rd-logo-box">
        <div class="rd-logo-img" data-logo-img="${kind}"></div>
        <div class="rd-logo-actions">
          <button type="button" class="rd-upload" data-upload="${kind}">Upload</button>
          <button type="button" class="rd-remove" data-remove="${kind}" title="Remove logo" aria-label="Remove logo"><i data-lucide="trash-2"></i></button>
        </div>
      </div>
      <input type="file" accept="image/*" class="hidden" data-file="${kind}" />
    </div>`;

  target.innerHTML = `
    <h2 class="st-card-title">Design receipt</h2>
    <div class="st-card-sub">What you set here is printed by the POS app and sent in receipt emails for <strong>${esc(shop.name || 'this shop')}</strong>.</div>
    ${missingSql ? '<div class="st-empty text-danger">The receipt design columns are missing. Run <code>20261213_receipt_design.sql</code> in the Supabase SQL editor first.</div>' : ''}
    <div class="rd-shell">
      <div class="rd-left">
        <div class="rd-logos">
          ${logoBox('logo', 'Receipt logo', 'Printed at the top of the receipt. A simple black-and-white logo prints best on thermal paper.')}
          ${logoBox('ereceipt', 'E-receipt logo', 'Shown on the receipt email and the online receipt link. Colour is fine.')}
        </div>
        ${acc('head', 'Header &amp; footer', `
          ${textField('business_name', 'Business name on receipt', 'Shop name')}
          ${textField('tax_pin', 'Tax PIN / VAT registration no.', 'e.g. KRA PIN')}
          ${textField('header_text', 'Note under the shop details', 'e.g. Karibu!')}
          ${textField('footer_text', 'Note at the bottom', 'e.g. Goods once sold are not returnable without a receipt.', true)}
          ${toggle('design', 'show_logo', 'Print logo', 'Show the logos above on receipts.')}
          ${toggle('design', 'show_address', 'Print shop address')}
          ${toggle('design', 'show_phone', 'Print shop phone')}
          ${toggle('state', 'show_cashier_name', 'Print cashier name', 'Shows "Served by" with the person who made the sale.')}
          ${toggle('design', 'show_customer', 'Print customer details', 'When a customer is attached to the sale.')}`, true)}
        ${acc('items', 'Item &amp; payment details', `
          ${toggle('design', 'product_code', 'Print product code')}
          ${toggle('design', 'product_name', 'Print product name')}
          ${toggle('design', 'line_number', 'Print line number', 'Print a sequence number for each product line on the receipt.')}
          <div class="rd-group"><div class="rd-group-title">Print number of products &amp; qty</div>
            ${toggle('design', 'total_products', 'Print total number of products', 'Print the total number of different products on the receipt.')}
            ${toggle('design', 'total_quantity', 'Print total quantity', 'Print the total quantity of all products on the receipt.')}
          </div>
          ${toggle('design', 'item_remarks', 'Print item remarks', 'Notes typed on a line while selling, for example "Extra hot".')}
          ${toggle('design', 'payment_reference', 'Print payment reference details', 'Mobile money / card reference code of each payment.')}`)}
        ${acc('sign', 'Comments &amp; sign-off', `
          ${toggle('design', 'receipt_comments', 'Receipt comments', 'Add space for notes or comments on the receipt.')}
          ${toggle('design', 'customer_signature', 'Customer signature', 'Add space for the customer to sign the receipt.')}`)}
        ${acc('totals', 'Totals &amp; taxes', `
          ${toggle('design', 'print_gross_total', 'Print gross total', 'Print the total value of all products before discounts and taxes.')}
          ${toggle('state', 'show_tax_breakdown', 'Print tax amount', 'Show the tax line on receipts when the sale has tax.')}
          ${toggle('design', 'hide_included_tax', 'Hide included tax amount', 'Hide included tax amount from receipts.')}`)}
        ${canManage ? '<div class="rd-actions"><button type="button" class="btn btn-primary" id="rd-save" disabled>Update</button></div>' : ''}
      </div>
      <div class="rd-right">
        <div class="rd-panel">
          <div class="rd-panel-head">
            <div class="rd-panel-title">Receipt view</div>
            <div class="rd-type"><label for="rd-view">Receipt type</label>
              <select id="rd-view"><option value="printed">Printed receipt</option><option value="ereceipt">E-receipt</option></select></div>
          </div>
          <div class="rd-stage" id="rd-stage"></div>
          <button type="button" class="btn btn-outline rd-format-btn hidden" id="rd-format-btn">E-receipt format</button>
        </div>
      </div>
    </div>`;
  if (!canManage) target.classList.add('st-readonly');

  const $ = (sel) => target.querySelector(sel);
  const stage = $('#rd-stage');
  const saveBtn = $('#rd-save');
  const markDirty = () => { dirty = true; if (saveBtn) saveBtn.disabled = false; };

  function paintLogos() {
    [['logo', state.logo_url], ['ereceipt', state.ereceipt_logo_url]].forEach(([kind, url]) => {
      const holder = target.querySelector(`[data-logo-img="${kind}"]`);
      holder.innerHTML = url ? `<img src="${esc(url)}" alt="" />` : '<i data-lucide="image"></i>';
      target.querySelector(`[data-remove="${kind}"]`).classList.toggle('hidden', !url);
    });
    if (window.lucide) window.lucide.createIcons({ root: target });
  }

  function paintPreview() {
    stage.innerHTML = view === 'printed' ? printedHtml(state, currency, shop) : ereceiptHtml(state, currency, shop, state.ereceipt_format);
    $('#rd-format-btn').classList.toggle('hidden', view !== 'ereceipt');
  }

  // ---- accordions, switches and text fields ---------------------------------
  target.querySelectorAll('[data-acc-head]').forEach((b) => {
    b.onclick = () => b.closest('.rd-acc').classList.toggle('open');
  });
  target.querySelectorAll('input[data-key]').forEach((input) => {
    input.onchange = () => {
      if (input.dataset.scope === 'design') state.design[input.dataset.key] = input.checked;
      else state[input.dataset.key] = input.checked;
      markDirty(); paintPreview();
    };
  });
  target.querySelectorAll('[data-text]').forEach((input) => {
    input.oninput = () => { state[input.dataset.text] = input.value; markDirty(); paintPreview(); };
  });
  $('#rd-view').onchange = (e) => { view = e.target.value; paintPreview(); };

  // ---- logos -------------------------------------------------------------------
  target.querySelectorAll('[data-upload]').forEach((btn) => {
    const kind = btn.dataset.upload;
    const file = target.querySelector(`[data-file="${kind}"]`);
    btn.onclick = () => file.click();
    file.onchange = async () => {
      const f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      btn.disabled = true; btn.textContent = 'Uploading...';
      try {
        const blob = await shrinkLogo(f, kind);
        const path = `${shopId}/${LOGO_LIMITS[kind].file}`;
        const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: 'image/png', cacheControl: '3600' });
        if (error) throw new Error(/not found|bucket/i.test(error.message) ? 'The logo storage is not set up yet. Run 20261213_receipt_design.sql in Supabase.' : error.message);
        const url = `${supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl}?v=${Date.now()}`;
        if (kind === 'logo') state.logo_url = url; else state.ereceipt_logo_url = url;
        paintLogos(); paintPreview(); markDirty();
        Toast.success('Logo uploaded. Click Update to use it on receipts.');
      } catch (err) {
        Toast.error(err.message || 'Could not upload the logo.');
      } finally {
        btn.disabled = false; btn.textContent = 'Upload';
      }
    };
  });
  target.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.remove === 'logo') state.logo_url = ''; else state.ereceipt_logo_url = '';
      paintLogos(); paintPreview(); markDirty();
    };
  });

  // ---- e-receipt format dialog ---------------------------------------------------
  $('#rd-format-btn').onclick = () => {
    let pick = state.ereceipt_format;
    let attach = state.ereceipt_attach_pdf;
    const body = () => `
      <div class="rd-formats">
        ${['standard', 'professional'].map((f) => `
          <div class="rd-format ${pick === f ? 'on' : ''}" data-pick="${f}">
            ${ereceiptHtml(state, currency, shop, f)}
            <div class="rd-format-name"><input type="radio" name="rd-fmt" ${pick === f ? 'checked' : ''} /> ${f === 'standard' ? 'Standard' : 'Professional'}</div>
          </div>`).join('')}
      </div>
      ${isEmailEnabled() ? `<label class="rd-attach"><input type="checkbox" id="rd-attach" ${attach ? 'checked' : ''} /> Attach PDF to the receipt email</label>` : ''}
      <div class="rd-dialog-actions">
        <button type="button" class="btn btn-outline" id="rd-fmt-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="rd-fmt-save">Save</button>
      </div>`;
    const wire = () => {
      const root = document.querySelector('#global-modal .modal-body-content');
      if (!root) return;
      root.querySelectorAll('[data-pick]').forEach((el) => {
        el.onclick = () => { pick = el.dataset.pick; attach = root.querySelector('#rd-attach').checked; root.innerHTML = body(); wire(); };
      });
      root.querySelector('#rd-fmt-cancel').onclick = () => Modal.close();
      root.querySelector('#rd-fmt-save').onclick = () => {
        state.ereceipt_format = pick;
        state.ereceipt_attach_pdf = root.querySelector('#rd-attach').checked;
        Modal.close();
        paintPreview(); markDirty();
      };
    };
    Modal.open({ title: 'E-receipt format', content: body(), width: 640, onOpen: () => setTimeout(wire, 0) });
  };

  // ---- save --------------------------------------------------------------------------
  if (saveBtn) {
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      const payload = {
        shop_id: shopId,
        business_name: state.business_name.trim() || shop.name || 'Receipt',
        tax_pin: state.tax_pin.trim(),
        header_text: state.header_text.trim(),
        footer_text: state.footer_text.trim(),
        show_tax_breakdown: state.show_tax_breakdown,
        show_cashier_name: state.show_cashier_name,
        logo_url: state.logo_url || null,
        ereceipt_logo_url: state.ereceipt_logo_url || null,
        ereceipt_format: state.ereceipt_format,
        ereceipt_attach_pdf: state.ereceipt_attach_pdf,
        design: state.design,
        updated_at: new Date().toISOString(),
      };
      const { error } = await supabase.from('receipt_templates').upsert([payload], { onConflict: 'shop_id' });
      if (error) {
        saveBtn.disabled = false;
        Toast.error(/column|schema/i.test(error.message) ? 'Run 20261213_receipt_design.sql in Supabase first.' : error.message);
        return;
      }
      dirty = false;
      Toast.success('Receipt design saved. POS devices pick it up the next time they are online.');
    };
  }

  paintLogos();
  paintPreview();
  if (window.lucide) window.lucide.createIcons({ root: target });

  // leaving with unsaved changes is only warned about, never blocked
  return () => { if (dirty) Toast.info('Receipt design changes were not saved.'); };
}
