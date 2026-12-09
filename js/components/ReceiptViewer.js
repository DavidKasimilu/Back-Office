// Shared "view a single receipt" panel: slides in from the right (like the till's own receipt
// screen), with the invoice header, the customer it was billed to (when one is attached), the
// line items, and the totals/payment breakdown. A single "..." menu holds Print, Delete, Send
// email, Download pdf and Copy Link - no template picker, just the receipt itself.
// Used by Sales Management (salesReports.js) and Shift Management (shifts.js) so there is one
// place that implements this, instead of two copies that can drift apart.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { scoped } from '../tenant.js';
import { Toast } from './Toast.js';
import { Exporter } from './Exporter.js';
import { PrinterDriver } from './PrinterDriver.js';
import { confirmDialog } from './Confirm.js';
import { canPerformAction } from './permissions.js';
import { kebabHtml, bindKebabs } from './Kebab.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (Number(n) || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const METHOD_LABELS = { cash: 'Cash', mpesa: 'Mpesa', card: 'Card' };

let drawer = null;
let unbindKebab = null;

function ensureDrawer() {
  if (drawer) return drawer;
  drawer = document.createElement('aside');
  drawer.id = 'rcpt-drawer';
  drawer.className = 'drawer-panel hidden';
  drawer.innerHTML = `
    <div class="drawer-content">
      <div class="drawer-header">
        <button type="button" class="btn-icon" id="rcpt2-close" title="Close"><i data-lucide="x"></i></button>
        <div id="rcpt2-kebab-slot"></div>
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
    .select('*, customers(name, phone, email, address), cashier:profiles!orders_cashier_id_fkey(full_name, email)')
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

  const itemsRows = (items || []).map((i) => `
      <tr>
        <td>${esc(i.product_name)}</td>
        <td class="text-right">${esc(i.quantity)}</td>
        <td class="text-right">${money(i.unit_price)}</td>
        <td class="text-right fw-semibold">${money(i.total)}</td>
      </tr>`).join('');

  const totalPaid = (payments || []).reduce((a, p) => a + Number(p.amount || 0), 0);
  // A cash tender that exceeds the order total is recorded as paid in full; the excess is change.
  const change = Math.max(0, totalPaid - Number(order.total || 0));
  const balanceDue = Number(order.total || 0) - totalPaid;

  const paymentsRows = (payments || []).map((p) => `
      <tr>
        <td colspan="3">${esc(METHOD_LABELS[p.payment_method] || p.payment_method)}${p.reference_code ? ` (${esc(p.reference_code)})` : ''}</td>
        <td class="text-right">${money(p.amount)}</td>
      </tr>`).join('');

  const customer = order.customers;

  body.innerHTML = `
    <div class="rcpt2-meta">
      <p><strong>Invoice no:</strong> ${esc(order.receipt_no)}</p>
      <p><strong>Employee:</strong> ${esc(order.cashier?.full_name || '-')}</p>
      <p><strong>Date:</strong> ${esc(new Date(order.created_at).toLocaleDateString(undefined, { year: 'numeric', month: '2-digit', day: '2-digit' }))}</p>
      <p><strong>Time:</strong> ${esc(new Date(order.created_at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</p>
      ${order.is_deleted ? '<p><span class="badge text-danger">VOIDED</span></p>' : ''}
    </div>

    ${customer?.name ? `
    <div class="rcpt2-to">
      <h4>Invoiced To</h4>
      <p>${esc(customer.name)}</p>
      ${customer.address ? `<p>${esc(customer.address)}</p>` : ''}
      ${customer.phone ? `<p>${esc(customer.phone)}</p>` : ''}
      ${customer.email ? `<p>${esc(customer.email)}</p>` : ''}
    </div>` : ''}

    <table class="rcpt2-table">
      <thead>
        <tr><th>Item</th><th class="text-right">Qty</th><th class="text-right">Price(${esc(currency)})</th><th class="text-right">Line Total(${esc(currency)})</th></tr>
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
  `;

  const canDelete = canPerformAction('can_void_receipts') && !order.is_deleted;
  kebabSlot.innerHTML = kebabHtml(order.id, [
    { act: 'print', label: 'Print', icon: 'printer' },
    ...(canDelete ? [{ act: 'delete', label: 'Delete', icon: 'trash-2', danger: true }] : []),
    { act: 'email', label: 'Send email', icon: 'mail' },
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
