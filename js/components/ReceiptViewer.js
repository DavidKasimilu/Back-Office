// Shared "view a single receipt" panel: slides in from the right (like the till's own receipt
// screen), with the invoice header, the customer it was billed to (when one is attached), the
// line items, and the totals/payment breakdown. A dropdown in the header switches the layout between
// "Modern" (the default) and "Professional"; the "..." menu holds Print, Delete, Send email,
// Download pdf and Copy Link.
// Used by Sales Management (salesReports.js) and Shift Management (shifts.js) so there is one
// place that implements this, instead of two copies that can drift apart.
import { isEmailEnabled } from './addons.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped } from '../tenant.js';
import { Toast } from './Toast.js';
import { Exporter } from './Exporter.js';
import { PrinterDriver } from './PrinterDriver.js';
import { confirmDialog } from './Confirm.js';
import { canPerformAction } from './permissions.js';
import { kebabHtml, bindKebabs } from './Kebab.js';
import { mountFilterSelect } from './FilterSelect.js';
import { shortDate, clock } from './format.js';
import { makeQr, qrSvg, qrContent } from './qr.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const METHOD_LABELS = { cash: 'Cash', mpesa: 'Mpesa', card: 'Card' };

let drawer = null;
let unbindKebab = null;
let tplSelect = null;

const TEMPLATES = [{ value: 'modern', label: 'Modern' }, { value: 'professional', label: 'Professional' }];

function ensureDrawer() {
  if (drawer) return drawer;
  drawer = document.createElement('aside');
  drawer.id = 'rcpt-drawer';
  drawer.className = 'drawer-panel hidden';
  drawer.innerHTML = `
    <div class="drawer-content">
      <div class="drawer-header">
        <button type="button" class="btn-icon" id="rcpt2-close" title="Close"><i data-lucide="x"></i></button>
        <div class="rcpt2-head-right">
          <div class="rcpt-tpl" id="rcpt2-tpl"></div>
          <div id="rcpt2-kebab-slot"></div>
        </div>
      </div>
      <div class="drawer-form" id="rcpt2-body"></div>
    </div>`;
  document.body.appendChild(drawer);

  const close = () => drawer.classList.add('hidden');
  drawer.querySelector('#rcpt2-close').onclick = close;
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !drawer.classList.contains('hidden')) close(); });
  return drawer;
}

/**
 * Opens the receipt detail panel for one order.
 * @param {string} orderId - the order's id. Always re-fetched fresh (never trust data passed in from
 *   a list that may be stale), and row-level security limits this to the caller's own shop(s).
 * @param {{ onChanged?: () => void }} [opts] - onChanged fires after a delete, so the list behind it can reload.
 */
export async function openReceiptDetail(orderId, opts = {}) {
  const currency = globalState.activeShop?.currency || globalState.preferences?.currency || 'KES';

  let orderQ = supabase.from('orders')
    .select('*, customers(*), cashier:profiles!orders_cashier_id_fkey(full_name, email)')
    .eq('id', orderId);
  orderQ = scoped(orderQ);
  const { data: order, error: orderErr } = await orderQ.maybeSingle();
  if (orderErr || !order) {
    Toast.error(orderErr?.message || 'This receipt could not be found.');
    return;
  }

  const { data: items } = await supabase.from('order_items').select('*').eq('order_id', orderId);
  const { data: payments } = await supabase.from('payments').select('*').eq('order_id', orderId);

  const panel = ensureDrawer();
  const body = panel.querySelector('#rcpt2-body');
  const kebabSlot = panel.querySelector('#rcpt2-kebab-slot');

  const totalPaid = (payments || []).reduce((a, p) => a + Number(p.amount || 0), 0);
  // A cash tender that exceeds the order total is recorded as paid in full; the excess is change.
  const change = Math.max(0, totalPaid - Number(order.total || 0));
  const balanceDue = Number(order.total || 0) - totalPaid;
  const shopName = globalState.activeShop?.name || 'QuickSell POS';
  const customer = order.customers;
  const methodLabel = (p) => `${METHOD_LABELS[p.payment_method] || p.payment_method}${p.reference_code ? ` (${p.reference_code})` : ''}`;
  const productCount = (items || []).length;
  const qtyCount = (items || []).reduce((a, i) => a + Number(i.quantity || 0), 0);

  // Variant / modifier text under an item, when the line has any ("Black")
  const lineNote = (i) => {
    const m = i.variant_name || i.variation_name || i.variant || i.modifiers || i.modifier_names || i.notes || '';
    return Array.isArray(m) ? m.map((x) => x?.name ?? x).join(', ') : (typeof m === 'string' ? m : '');
  };
  // "David Kasimilu (002)" - the customer code, when the customer has one
  const customerName = customer?.name ? `${customer.name}${customer.code || customer.customer_code ? ` (${customer.code || customer.customer_code})` : ''}` : '';

  const modernHtml = () => {
    const lines = (items || []).map((i) => `
      <div class="rm-item">
        <div class="rm-item-name">${esc(i.product_name)}</div>
        <div class="rm-row"><span class="rm-qty">${esc(i.quantity)} x ${money(i.unit_price)}</span><span>${money(i.total)}</span></div>
        ${lineNote(i) ? `<div class="rm-note">${esc(lineNote(i))}</div>` : ''}
      </div>`).join('');
    const info = [
      ['Receipt no', order.receipt_no],
      customerName && ['Customer', customerName],
      customer?.address && ['Customer address', customer.address],
      customer?.city && ['Customer city', customer.city],
      customer?.region && ['Customer region', customer.region],
      (customer?.postal_code || customer?.zip_code || customer?.zip) && ['Zip code / Postal code', customer.postal_code || customer.zip_code || customer.zip],
      customer?.phone && ['Customer phone', customer.phone],
      isEmailEnabled() && customer?.email && ['Customer email', customer.email],
      ['Employee', order.cashier?.full_name || '-'],
      ['Date', shortDate(order.created_at)],
      ['Time', clock(order.created_at)],
    ].filter(Boolean);
    return `
      <div class="rm">
        <div class="rm-head"><h2>${esc(shopName)}</h2></div>
        <div class="rm-pad">
          ${order.is_deleted ? '<p><span class="badge text-danger">VOIDED</span></p>' : ''}
          <div class="rm-total"><span>Total</span><span>(${esc(currency)}) ${money(order.total)}</span></div>
          <hr />
          ${lines || '<div class="rcpt-empty">No items recorded.</div>'}
          <hr />
          <div class="rm-row rm-bold"><span>Subtotal</span><span>${money(order.subtotal)}</span></div>
          ${Number(order.discount_amount) ? `<div class="rm-row"><span>Discount</span><span>-${money(order.discount_amount)}</span></div>` : ''}
          ${Number(order.tax_amount) ? `<div class="rm-row"><span>Tax</span><span>${money(order.tax_amount)}</span></div>` : ''}
          <hr />
          <div class="rm-counts"><span>${productCount === 1 ? 'Product' : 'Products'}: ${productCount}</span><span>Qty: ${qtyCount}</span></div>
          <hr />
          <div class="rm-row rm-bold"><span>Grand total</span><span>${money(order.total)}</span></div>
          <hr />
          <div class="rm-pays">
            ${(payments || []).map((p) => `<div class="rm-row"><span>${esc(methodLabel(p))}</span><span>${esc(currency)} ${money(p.amount)}</span></div>`).join('')}
            ${change > 0.009 ? `<div class="rm-row"><span>Change</span><span>${esc(currency)} ${money(change)}</span></div>` : ''}
            ${balanceDue > 0.009 ? `<div class="rm-row rcpt-due"><span>Balance due</span><span>${esc(currency)} ${money(balanceDue)}</span></div>` : ''}
          </div>
        </div>
        <div class="rm-info">${info.map(([k, v]) => `<p>${esc(k)} : ${esc(v)}</p>`).join('')}</div>
        <div class="rm-foot"></div>
      </div>`;
  };

  const professionalHtml = () => {
    const itemsRows = (items || []).map((i) => `
      <tr>
        <td>${esc(i.product_name)}${lineNote(i) ? `<div class="rm-note">${esc(lineNote(i))}</div>` : ''}</td>
        <td class="text-right">${esc(i.quantity)}</td>
        <td class="text-right">${money(i.unit_price)}</td>
        <td class="text-right fw-semibold">${money(i.total)}</td>
      </tr>`).join('');
    const paymentsRows = (payments || []).map((p) => `
      <tr><td colspan="3">${esc(methodLabel(p))}</td><td class="text-right">${money(p.amount)}</td></tr>`).join('');
    return `
      <div class="rp">
        <h2 class="rp-name">${esc(shopName)}</h2>
        <div class="rcpt2-meta">
          <p><strong>Invoice no:</strong> ${esc(order.receipt_no)}</p>
          <p><strong>Employee:</strong> ${esc(order.cashier?.full_name || '-')}</p>
          <p><strong>Date:</strong> ${esc(shortDate(order.created_at))}</p>
          <p><strong>Time:</strong> ${esc(clock(order.created_at))}</p>
          ${order.is_deleted ? '<p><span class="badge text-danger">VOIDED</span></p>' : ''}
        </div>

        ${customer?.name ? `
        <div class="rcpt2-to">
          <h4>Invoiced To</h4>
          <p>${esc(customerName)}</p>
          ${[customer.address, customer.city, customer.region, customer.postal_code || customer.zip_code || customer.zip, customer.phone, isEmailEnabled() ? customer.email : '']
            .filter(Boolean).map((v) => `<p>${esc(v)}</p>`).join('')}
        </div>` : ''}

        <table class="rcpt2-table">
          <thead>
            <tr><th>Item</th><th>Qty</th><th>Price(${esc(currency)})</th><th>Line Total(${esc(currency)})</th></tr>
          </thead>
          <tbody>${itemsRows || '<tr><td colspan="4" class="rcpt-empty">No items recorded.</td></tr>'}</tbody>
          <tfoot>
            <tr><td colspan="3">Subtotal</td><td class="text-right">${money(order.subtotal)}</td></tr>
            ${Number(order.discount_amount) ? `<tr><td colspan="3">Discount</td><td class="text-right">-${money(order.discount_amount)}</td></tr>` : ''}
            ${Number(order.tax_amount) ? `<tr><td colspan="3">Tax</td><td class="text-right">${money(order.tax_amount)}</td></tr>` : ''}
            <tr class="rcpt2-grand"><td colspan="3">Grand total</td><td class="text-right">${money(order.total)}</td></tr>
            ${paymentsRows}
            ${change > 0.009 ? `<tr><td colspan="3">Change</td><td class="text-right">${money(change)}</td></tr>` : ''}
            ${balanceDue > 0.009 ? `<tr><td colspan="3" class="rcpt-due">Balance due</td><td class="text-right rcpt-due">${money(balanceDue)}</td></tr>` : ''}
          </tfoot>
        </table>
      </div>`;
  };

  // Business settings > Print QR code in receipt (shown only when switched on and a valid link exists)
  let qrBlock = '';
  try {
    const { data: ss } = await supabase.from('store_settings').select('qr_receipt_config').eq('shop_id', order.shop_id || globalState.activeShopId).maybeSingle();
    const cfg = ss?.qr_receipt_config;
    const url = qrContent(cfg, order);
    const qr = url ? makeQr(url) : null;
    if (qr) qrBlock = `<div class="rcpt-qr" style="text-align:center;margin:14px 0 4px;">${qrSvg(qr, Number(cfg.qr_size) || 120)}${cfg.label_text ? `<div style="font-size:.75rem;margin-top:4px;">${esc(cfg.label_text)}</div>` : ''}</div>`;
  } catch { /* the receipt still shows without it */ }

  const paintReceipt = (tpl) => {
    body.innerHTML = (tpl === 'professional' ? professionalHtml() : modernHtml()) + qrBlock;
    body.scrollTop = 0;
  };
  paintReceipt('modern');                 // Modern is what opens by default
  if (tplSelect) tplSelect.destroy();
  tplSelect = mountFilterSelect(panel.querySelector('#rcpt2-tpl'), {
    options: TEMPLATES, value: 'modern', align: 'right', label: 'Receipt layout', onChange: paintReceipt,
  });

  const canDelete = canPerformAction('can_void_receipts') && !order.is_deleted;
  kebabSlot.innerHTML = kebabHtml(order.id, [
    { act: 'print', label: 'Print', icon: 'printer' },
    ...(canDelete ? [{ act: 'delete', label: 'Delete', icon: 'trash-2', danger: true }] : []),
    ...(isEmailEnabled() ? [{ act: 'email', label: 'Send email', icon: 'mail' }] : []),
    { act: 'pdf', label: 'Download pdf', icon: 'file-down' },
    { act: 'link', label: 'Copy Link', icon: 'link' },
  ]);

  if (unbindKebab) unbindKebab();
  unbindKebab = bindKebabs(panel, async (act) => {
    if (act === 'print') {
      PrinterDriver.printFallbackSlip({
        shopName: globalState.activeShop?.name || 'QuickSell POS',
        receiptNo: order.receipt_no,
        items: (items || []).map((i) => ({ name: i.product_name, quantity: i.quantity, price: Number(i.unit_price) })),
        subtotal: Number(order.subtotal || 0),
        discount: Number(order.discount_amount || 0),
        tax: Number(order.tax_amount || 0),
        total: Number(order.total || 0),
        currency,
      });
    } else if (act === 'pdf') {
      const pdfCols = [
        { label: 'Item Name', key: 'product_name' },
        { label: 'Quantity', key: 'quantity' },
        { label: 'Unit Price', key: 'unit_price' },
        { label: 'Total', key: 'total' },
      ];
      Exporter.exportToPDF(`Receipt ${order.receipt_no}`, items || [], pdfCols, {
        'Receipt No': order.receipt_no,
        'Total Amount': `${money(order.total)} ${currency}`,
      });
    } else if (act === 'link') {
      const link = `${window.location.origin}${window.location.pathname}#sales-summary?tab=receipts&receipt=${order.id}`;
      try {
        await navigator.clipboard.writeText(link);
        Toast.success('Link copied to clipboard.');
      } catch {
        Toast.error('Could not copy the link.');
      }
    } else if (act === 'email') {
      const email = window.prompt('Send this receipt to:', customer?.email || '');
      if (!email) return;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { Toast.error('Enter a valid email address.'); return; }
      try {
        const { data, error } = await supabase.functions.invoke('send-receipt', { body: { order_id: orderId, email } });
        if (error || data?.error) throw new Error(data?.error || error.message);
        Toast.success(`Receipt sent to ${email}.`);
      } catch (err) {
        Toast.error(err.message || 'The email could not be sent.');
      }
    } else if (act === 'delete') {
      const ok = await confirmDialog({
        title: 'Delete this receipt?',
        message: `Receipt ${order.receipt_no} will be marked as deleted. This cannot be undone from here.`,
        confirmLabel: 'Delete', danger: true,
      });
      if (!ok) return;
      const { error } = await supabase.from('orders').update({
        is_deleted: true, deleted_at: new Date().toISOString(), deleted_by: globalState.user?.id,
      }).eq('id', orderId);
      if (error) { Toast.error(error.message); return; }
      Toast.success('Receipt deleted.');
      drawer.classList.add('hidden');
      opts.onChanged?.();
    }
  });

  drawer.classList.remove('hidden');
  if (window.lucide) window.lucide.createIcons({ root: drawer });
}
