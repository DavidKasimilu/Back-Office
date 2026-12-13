// Design receipt: one design per shop that drives the printed receipt, the POS app printout and the
// e-receipt email. Saved in receipt_templates (see supabase/migrations/20261214_*.sql).
import { supabase } from '../../supabaseClient.js';
import { globalState } from '../../state.js';
import { Modal } from '../../components/Modal.js';
import { Toast } from '../../components/Toast.js';
import { mountFilterSelect } from '../../components/FilterSelect.js';
import { esc } from '../../components/format.js';

export const RECEIPT_DEFAULTS = {
  logo_url: '', e_logo_url: '', header_text: '', print_header: true, footer_text: '',
  e_receipt_format: 'standard', attach_pdf: false,
  print_product_code: false, print_product_name: true, print_line_number: true,
  print_total_products: false, print_total_quantity: false, print_combo_items: true, print_card_details: false,
  receipt_comments: false, customer_signature: false, e_signature: false,
  print_gross_total: false, hide_included_tax: false,
};

const SECTIONS = [
  { id: 'items', title: 'Item & payment details', rows: [
    { k: 'print_product_code', t: 'Print product code' },
    { k: 'print_product_name', t: 'Print product name' },
    { k: 'print_line_number', t: 'Print line number', d: 'Print a sequence number for each product line on the receipt.' },
    { group: 'Print number of products qty', rows: [
      { k: 'print_total_products', t: 'Print total number of products' },
      { k: 'print_total_quantity', t: 'Print total quantity' } ] },
    { k: 'print_combo_items', t: 'Print combo items', d: 'Display combo items under their main product on the receipt.' },
    { k: 'print_card_details', t: 'Print card transaction details', d: 'Print card details such as the last 4 digits, transaction ID, card type, and authorization code.' },
  ] },
  { id: 'sign', title: 'Comments & sign-off', rows: [
    { k: 'receipt_comments', t: 'Receipt comments', d: 'Add space for notes or comments on the receipt you can type in the billing window.' },
    { k: 'customer_signature', t: 'Customer signature', d: 'Add space for the customer to sign the receipt.' },
    { k: 'e_signature', t: 'E-signature', d: 'Allow customers to provide an electronic signature for supported payment methods during the billing.' },
  ] },
  { id: 'totals', title: 'Totals & taxes', rows: [
    { k: 'print_gross_total', t: 'Print gross total', d: 'Print the total value of all products before discounts and taxes.' },
    { k: 'hide_included_tax', t: 'Hide included tax amount', d: 'Hide included tax amount from receipts' },
  ] },
];

const FOOTER_TEMPLATES = [
  'Thank you for shopping with us!',
  'Thank you! Please come again.',
  'Goods once sold are not returnable without a valid receipt.',
  'Prices include VAT where applicable. Keep this receipt as proof of purchase.',
];

const money = (n) => Number(n).toFixed(2);
const nl2br = (s) => esc(s).replace(/\n/g, '<br>');

function sampleLines(t) {
  const items = [{ n: 'Item 1', code: 'SKU-001', q: 1, p: 1.5 }, { n: 'Item 2', code: 'SKU-002', q: 2, p: 1.0 }];
  return items.map((i, idx) => `<tr><td>${t.print_line_number ? `${idx + 1}. ` : ''}${t.print_product_code ? `${i.code} ` : ''}${t.print_product_name ? i.n : ''}</td><td>${i.q}</td><td>${money(i.q * i.p)}</td></tr>`).join('');
}

export function previewHtml(t, kind, shopName) {
  const sig = (t.customer_signature ? '<div class="rd-sig">Customer signature</div>' : '')
    + (t.e_signature ? '<div class="rd-sig">E-signature</div>' : '');
  const comments = t.receipt_comments ? '<div class="rd-note">Comments: ________________</div>' : '';
  const footer = t.footer_text ? `<div class="rd-c">${nl2br(t.footer_text)}</div>` : '';
  if (kind === 'e') {
    const logo = t.e_logo_url || t.logo_url;
    const logoImg = logo ? `<img src="${esc(logo)}" alt="" />` : '<div class="rd-logo-ph"></div>';
    if (t.e_receipt_format === 'professional') {
      return `<div class="rd-paper rd-pro">
        <div class="rd-pro-bar">${logo ? `<img src="${esc(logo)}" alt="" />` : ''}<b>${esc(shopName)}</b></div>
        ${t.print_header && t.header_text ? `<div class="rd-c rd-small">${nl2br(t.header_text)}</div>` : ''}
        <div class="rd-small"><b>INVOICED TO</b><br>Walk-in customer</div>
        <table class="rd-tbl"><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Total</th></tr></thead><tbody>
          <tr><td>Item 1</td><td>1</td><td>1.50</td><td>1.50</td></tr><tr><td>Item 2</td><td>2</td><td>1.00</td><td>2.00</td></tr></tbody></table>
        <div class="rd-row"><span>Sub total</span><span>3.50</span></div>
        ${t.print_gross_total ? '<div class="rd-row"><span>Gross total</span><span>3.50</span></div>' : ''}
        <div class="rd-row rd-b"><span>Grand total</span><span>3.50</span></div>
        ${comments}${sig}${footer}</div>`;
    }
    return `<div class="rd-paper rd-std">
      <div class="rd-c">${logoImg}<div class="rd-b">${esc(shopName)}</div></div>
      ${t.print_header && t.header_text ? `<div class="rd-c rd-small">${nl2br(t.header_text)}</div>` : ''}
      <div class="rd-c rd-small">Total ($)</div><div class="rd-c rd-big">3.50</div>
      <table class="rd-tbl"><tbody>${sampleLines(t)}</tbody></table>
      <div class="rd-row"><span>Sub total</span><span>3.50</span></div>
      ${t.print_gross_total ? '<div class="rd-row"><span>Gross total</span><span>3.50</span></div>' : ''}
      <div class="rd-row rd-b"><span>Grand total</span><span>3.50</span></div>
      <div class="rd-row"><span>Amount charged</span><span>Cash</span></div>
      <div class="rd-grey"><div class="rd-row"><span>Receipt No</span><span>1001</span></div><div class="rd-row"><span>Customer</span><span>Walk-in</span></div><div class="rd-row"><span>Cashier</span><span>Cashier</span></div></div>
      ${comments}${sig}${footer}</div>`;
  }
  const logo = t.logo_url ? `<img src="${esc(t.logo_url)}" alt="" />` : '<div class="rd-logo-ph"></div>';
  return `<div class="rd-paper rd-mono">
    <div class="rd-c">${logo}<div class="rd-b">${esc(shopName)}</div>${t.print_header && t.header_text ? `<div class="rd-small">${nl2br(t.header_text)}</div>` : ''}</div>
    <hr><div class="rd-row"><span>Receipt #</span><span>1001</span></div><div class="rd-row"><span>Cashier</span><span>Cashier</span></div>
    <div class="rd-row"><span>Date</span><span>13/12/2026</span></div><hr>
    <table class="rd-tbl"><thead><tr><th>Product price</th><th>Qty</th><th>Total($)</th></tr></thead><tbody>${sampleLines(t)}</tbody></table><hr>
    ${t.print_total_products ? '<div class="rd-row"><span>Total products</span><span>2</span></div>' : ''}
    ${t.print_total_quantity ? '<div class="rd-row"><span>Total quantity</span><span>3</span></div>' : ''}
    ${t.print_gross_total ? '<div class="rd-row"><span>Gross total</span><span>3.50</span></div>' : ''}
    <div class="rd-row"><span>Sub total</span><span>3.50</span></div>
    ${t.hide_included_tax ? '' : '<div class="rd-row"><span>Tax incl.</span><span>0.48</span></div>'}
    <div class="rd-row rd-b"><span>Grand total</span><span>3.50</span></div>
    <div class="rd-row"><span>Cash</span><span>5.00</span></div><div class="rd-row"><span>Balance</span><span>1.50</span></div>
    ${t.print_card_details ? '<div class="rd-small">Card: **** 1234 / Auth 889122</div>' : ''}
    ${comments}${sig}<hr>${footer}</div>`;
}

function toBlob(file) {
  // shrink big logos (thermal printers only need ~400px) and flatten to PNG
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 480 / img.width);
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the image.'))), 'image/png');
    };
    img.onerror = () => reject(new Error('That file is not a valid image.'));
    img.src = url;
  });
}

export async function renderReceiptDesign(target) {
  const shopsRes = await supabase.from('shops').select('id,name').order('name');
  const shops = shopsRes.data?.length ? shopsRes.data : [{ id: globalState.activeShopId, name: globalState.activeShop?.name || 'Shop' }];
  let shopId = shops.some((s) => s.id === globalState.activeShopId) ? globalState.activeShopId : shops[0].id;
  let t = { ...RECEIPT_DEFAULTS };
  let saved = '';
  let kind = 'p';
  let applyAll = false;
  const shopName = () => shops.find((s) => s.id === shopId)?.name || 'Shop Name';

  target.innerHTML = `
    <div class="rd-page">
      <div class="rd-form form-card">
        <button class="rd-back" type="button" id="rd-back"><i data-lucide="arrow-left"></i> Go back</button>
        <h2 class="rd-title">Design receipt</h2>
        <div class="rd-field"><label>Select shops</label><div id="rd-shop"></div></div>
        <div class="rd-logos">
          <div class="rd-field"><label>Receipt logo</label><div class="rd-logo" id="rd-logo-p"></div></div>
          <div class="rd-field"><label>E-receipt logo</label><div class="rd-logo" id="rd-logo-e"></div></div>
        </div>
        <div class="rd-field"><label>Header</label>
          <textarea id="rd-header" rows="4" placeholder="The daily grind&#10;Kramgasse 18, 3011 Bern, Switzerland&#10;Tel: ...&#10;Tax / VAT no: ..."></textarea>
          <label class="rd-check"><input type="checkbox" id="rd-print-header" /> Print header</label></div>
        <div class="rd-field"><label>Footer</label>
          <textarea id="rd-footer" rows="3" placeholder="Thank you for shopping with us!"></textarea>
          <button type="button" class="rd-link" id="rd-templates">Add from templates</button></div>
        <div class="rd-fmt"><div class="rd-fmt-thumb"><i data-lucide="mail"></i></div>
          <div class="rd-fmt-main"><b id="rd-fmt-name">Standard</b><span>Choose how the e-receipt looks</span></div>
          <button type="button" class="btn btn-outline btn-sm" id="rd-fmt-change">Change</button></div>
        <div id="rd-sections"></div>
        <label class="rd-check rd-all"><input type="checkbox" id="rd-all" /> Apply this design to all shops</label>
        <div class="rd-actions"><button type="button" class="btn btn-primary" id="rd-save" disabled>Update</button></div>
      </div>
      <div class="rd-view form-card">
        <h3 class="rd-view-title">Receipt view</h3>
        <div class="rd-field"><label>Receipt type</label><div id="rd-kind"></div></div>
        <div class="rd-view-body" id="rd-preview"></div>
      </div>
    </div>`;

  const $ = (s) => target.querySelector(s);
  const refreshIcons = () => window.lucide?.createIcons?.();
  const dirty = () => JSON.stringify(t) !== saved;
  const paint = () => {
    $('#rd-preview').innerHTML = previewHtml(t, kind, shopName());
    $('#rd-fmt-name').textContent = t.e_receipt_format === 'professional' ? 'Professional' : 'Standard';
    $('#rd-save').disabled = !dirty();
  };

  function logoTile(host, field, kindKey) {
    const url = t[field];
    host.innerHTML = `<div class="rd-logo-img">${url ? `<img src="${esc(url)}" alt="" />` : '<i data-lucide="image"></i>'}</div>
      <label class="rd-upload">${url ? 'Change' : 'Upload'}<input type="file" accept="image/*" hidden /></label>
      ${url ? '<button type="button" class="rd-remove">Remove</button>' : ''}`;
    host.querySelector('input').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const blob = await toBlob(f);
        const path = `${shopId}/${kindKey}-${Date.now()}.png`;
        const up = await supabase.storage.from('receipt-logos').upload(path, blob, { contentType: 'image/png', upsert: true });
        if (up.error) throw up.error;
        t[field] = supabase.storage.from('receipt-logos').getPublicUrl(path).data.publicUrl;
        logoTile(host, field, kindKey); paint(); refreshIcons();
      } catch (err) { Toast.error(err.message || 'Logo upload failed.'); }
    };
    const rm = host.querySelector('.rd-remove');
    if (rm) rm.onclick = () => { t[field] = ''; logoTile(host, field, kindKey); paint(); refreshIcons(); };
  }

  function paintSections() {
    const row = (r) => `<div class="rd-trow"><div><b>${r.t}</b>${r.d ? `<span>${esc(r.d)}</span>` : ''}</div>
      <label class="qs-switch"><input type="checkbox" data-k="${r.k}" ${t[r.k] ? 'checked' : ''} /><span class="qs-slider"></span></label></div>`;
    $('#rd-sections').innerHTML = SECTIONS.map((s, i) => `
      <details class="rd-acc" ${i === 0 ? 'open' : ''}><summary>${s.title}<i data-lucide="chevron-down"></i></summary>
        ${s.rows.map((r) => (r.group ? `<div class="rd-group"><div class="rd-group-t">${r.group}</div>${r.rows.map(row).join('')}</div>` : row(r))).join('')}
      </details>`).join('');
    $('#rd-sections').querySelectorAll('input[data-k]').forEach((cb) => {
      cb.onchange = () => { t[cb.dataset.k] = cb.checked; paint(); };
    });
    refreshIcons();
  }

  async function loadShop() {
    const { data } = await supabase.from('receipt_templates').select('*').eq('shop_id', shopId).maybeSingle();
    t = { ...RECEIPT_DEFAULTS };
    if (data) Object.keys(RECEIPT_DEFAULTS).forEach((k) => { if (data[k] !== null && data[k] !== undefined) t[k] = data[k]; });
    // older designs stored the greeting in header_text and the policy in footer_text, which still fit
    saved = JSON.stringify(t);
    $('#rd-header').value = t.header_text; $('#rd-footer').value = t.footer_text; $('#rd-print-header').checked = !!t.print_header;
    logoTile($('#rd-logo-p'), 'logo_url', 'logo'); logoTile($('#rd-logo-e'), 'e_logo_url', 'elogo');
    paintSections(); paint(); refreshIcons();
  }

  mountFilterSelect($('#rd-shop'), { options: shops.map((s) => ({ value: s.id, label: s.name })), value: shopId,
    onChange: async (v) => { shopId = v; await loadShop(); } });
  mountFilterSelect($('#rd-kind'), { options: [{ value: 'p', label: 'Paper receipt' }, { value: 'e', label: 'E-receipt' }], value: 'p',
    onChange: (v) => { kind = v; paint(); } });

  $('#rd-header').oninput = (e) => { t.header_text = e.target.value; paint(); };
  $('#rd-footer').oninput = (e) => { t.footer_text = e.target.value; paint(); };
  $('#rd-print-header').onchange = (e) => { t.print_header = e.target.checked; paint(); };
  $('#rd-all').onchange = (e) => { applyAll = e.target.checked; };
  $('#rd-back').onclick = () => { location.hash = '#settings?section=business'; };

  $('#rd-templates').onclick = () => {
    Modal.open({ title: 'Footer templates', width: 460, content: `<div class="rd-tpls">${FOOTER_TEMPLATES.map((x, i) => `<button type="button" class="rd-tpl" data-i="${i}">${esc(x)}</button>`).join('')}</div>`,
      onOpen: () => document.querySelectorAll('#global-modal .rd-tpl').forEach((b) => { b.onclick = () => {
        t.footer_text = FOOTER_TEMPLATES[Number(b.dataset.i)]; $('#rd-footer').value = t.footer_text; paint(); Modal.close(); }; }) });
  };

  $('#rd-fmt-change').onclick = () => {
    let fmt = t.e_receipt_format; let pdf = !!t.attach_pdf;
    const thumb = (id, name) => `<label class="rd-fmt-opt"><div class="rd-fmt-prev">${previewHtml({ ...t, e_receipt_format: id }, 'e', shopName())}</div>
      <span><input type="radio" name="rd-fmt" value="${id}" ${fmt === id ? 'checked' : ''} /> ${name}</span></label>`;
    Modal.open({ title: 'E-receipt format', width: 560,
      content: `<form><div class="rd-fmt-grid">${thumb('standard', 'Standard')}${thumb('professional', 'Professional')}</div>
        <label class="rd-check"><input type="checkbox" id="rd-pdf" ${pdf ? 'checked' : ''} /> Attach with PDF</label>
        <div class="rd-actions"><button type="button" class="btn btn-outline" id="rd-fmt-cancel">Cancel</button><button type="submit" class="btn btn-primary">Save</button></div></form>`,
      onOpen: () => {
        const root = document.getElementById('global-modal');
        root.querySelector('#rd-fmt-cancel').onclick = () => Modal.close();
        root.querySelectorAll('input[name="rd-fmt"]').forEach((r) => { r.onchange = () => { fmt = r.value; }; });
        root.querySelector('#rd-pdf').onchange = (e) => { pdf = e.target.checked; };
      },
      onSubmit: () => { t.e_receipt_format = fmt; t.attach_pdf = pdf; paint(); Modal.close(); } });
  };

  $('#rd-save').onclick = async () => {
    const btn = $('#rd-save'); btn.disabled = true;
    const row = { ...t, header_text: t.header_text || null, footer_text: t.footer_text || null, logo_url: t.logo_url || null, e_logo_url: t.e_logo_url || null, updated_at: new Date().toISOString() };
    const ids = applyAll ? shops.map((s) => s.id) : [shopId];
    const { error } = await supabase.from('receipt_templates').upsert(ids.map((id) => ({ ...row, shop_id: id, business_name: shops.find((s) => s.id === id)?.name })), { onConflict: 'shop_id' });
    if (error) { Toast.error(error.message.includes('column') ? 'Run the 20261214 receipt design SQL in Supabase first.' : error.message); btn.disabled = false; return; }
    saved = JSON.stringify(t); paint();
    Toast.success(applyAll ? 'Receipt design updated for all shops.' : 'Receipt design updated.');
  };

  await loadShop();
}
