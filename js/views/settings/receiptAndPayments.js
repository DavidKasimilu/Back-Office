import { errorState } from '../../components/States.js';
import { confirmDialog } from '../../components/Confirm.js';
import { supabase } from '../../supabaseClient.js';
import { globalState } from '../../state.js';
import { Modal } from '../../components/Modal.js';
import { renderDataTable } from '../../components/DataTable.js';
import { Toast } from '../../components/Toast.js';
import { scoped } from '../../tenant.js';
import { makeQr, qrSvg, qrContent, QR_MAX_BYTES } from '../../components/qr.js';

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// =========================================================================
// 1. DESIGN RECEIPT: moved to receiptDesign.js (logos, settings groups, live printed / e-receipt preview)
// =========================================================================
export { renderReceiptDesignerPane } from './receiptDesign.js';

// =========================================================================
// 2. PRINT QR CODE IN RECEIPT
// =========================================================================
export async function renderQrReceiptPane(target, settingsRow) {
  const qrCfg = {
    enabled: false,
    qr_type: 'etims_or_url',
    custom_url: '',
    label_text: 'Scan to verify digital receipt',
    qr_size: 120,
    ...(settingsRow?.qr_receipt_config || {}),
  };

  target.innerHTML = `
    <div class="settings-pane-header">
      <h2>Print QR code in receipt</h2>
    </div>
    <div class="notice-bar" style="margin:16px 24px 0;"><i data-lucide="info"></i><span>When enabled, the QR code prints on POS receipts, shows on the receipt in Back Office and is included in emailed receipts. Use <code>{receipt_no}</code> in the link to point each receipt to its own page. The KRA eTIMS option uses the sale's own eTIMS link once eTIMS is connected, and the link below until then.</span></div>
    <div style="display:flex; gap:24px; padding:24px; flex-wrap:wrap;">
      <form id="form-qr-receipt" style="flex:1; min-width:300px; max-width:500px;">
        <div class="form-group">
          <label style="display:flex; align-items:center; gap:10px; cursor:pointer; font-weight:600;">
            <input type="checkbox" name="enabled" ${qrCfg.enabled ? 'checked' : ''} />
            Enable QR Code printing at bottom of thermal receipts
          </label>
        </div>

        <div class="form-group">
          <label>QR Payload Source</label>
          <select name="qr_type">
            <option value="etims_or_url" ${qrCfg.qr_type === 'etims_or_url' ? 'selected' : ''}>KRA eTIMS Verification URL / Receipt Hash</option>
            <option value="receipt_link" ${qrCfg.qr_type === 'receipt_link' ? 'selected' : ''}>Digital Receipt Lookup Link</option>
            <option value="custom_url" ${qrCfg.qr_type === 'custom_url' ? 'selected' : ''}>Custom Store Website / Feedback Form URL</option>
          </select>
        </div>

        <div class="form-group">
          <label>Link the QR code opens</label>
          <input type="text" name="custom_url" value="${esc(qrCfg.custom_url || '')}" placeholder="https://yourstore.co.ke/r/{receipt_no}" />
          <div id="qr-url-msg" style="font-size:.75rem;margin-top:4px;color:var(--text-muted);">Must start with https:// (or http://) and be under ${QR_MAX_BYTES} characters.</div>
        </div>

        <div class="form-row row">
          <div class="form-group" style="flex:2;">
            <label>Caption Below QR Code</label>
            <input type="text" name="label_text" value="${esc(qrCfg.label_text || '')}" placeholder="Scan to verify receipt" />
          </div>
          <div class="form-group grow">
            <label>QR Size (px)</label>
            <select name="qr_size">
              <option value="96" ${Number(qrCfg.qr_size) === 96 ? 'selected' : ''}>Small (96px)</option>
              <option value="120" ${Number(qrCfg.qr_size) === 120 ? 'selected' : ''}>Medium (120px)</option>
              <option value="150" ${Number(qrCfg.qr_size) === 150 ? 'selected' : ''}>Large (150px)</option>
            </select>
          </div>
        </div>

        <button type="submit" class="btn btn-primary">Save QR Code Settings</button>
      </form>

      <div class="paper" style="width:240px; border-style:dashed; border-color:var(--paper-line); border-radius:8px; padding:20px; text-align:center; height:fit-content;">
        <div class="paper-muted" style="font-size:0.7rem; margin-bottom:10px; font-family:monospace;">RECEIPT QR PREVIEW</div>
        <div id="qr-prev-code" style="margin:0 auto 10px; display:flex; align-items:center; justify-content:center; min-height:96px;"></div>
        <div id="qr-prev-caption" style="font-family:monospace; font-size:0.75rem; color:var(--paper-ink);">${esc(qrCfg.label_text || '')}</div>
      </div>
    </div>
  `;

  const form = target.querySelector('#form-qr-receipt');
  const SAMPLE = { receipt_no: 'SAMPLE-0001', id: 'sample' };
  const readCfg = () => {
    const fd = new FormData(form);
    return { enabled: fd.get('enabled') === 'on', qr_type: fd.get('qr_type'), custom_url: String(fd.get('custom_url') || '').trim(),
      label_text: fd.get('label_text'), qr_size: parseInt(fd.get('qr_size'), 10) || 120 };
  };
  const refreshPreview = () => {
    const c = readCfg();
    const url = qrContent({ ...c, enabled: true }, SAMPLE);   // preview even while switched off
    const qr = url ? makeQr(url) : null;
    const box = target.querySelector('#qr-prev-code');
    box.innerHTML = qr ? qrSvg(qr, c.qr_size) : '<span class="paper-muted" style="font-size:.75rem;">Enter a valid link to see the code</span>';
    target.querySelector('#qr-prev-caption').textContent = c.label_text || '';
    const msg = target.querySelector('#qr-url-msg');
    if (c.custom_url && !url) { msg.textContent = 'This link is not valid: it must start with https:// and fit in a QR code.'; msg.classList.add('text-danger'); }
    else if (c.enabled && !c.custom_url && c.qr_type !== 'etims_or_url') { msg.textContent = 'Add the link the QR code should open, or no code will print.'; msg.classList.add('text-danger'); }
    else { msg.textContent = `Must start with https:// (or http://) and be under ${QR_MAX_BYTES} characters.`; msg.classList.remove('text-danger'); }
  };
  form.addEventListener('input', refreshPreview);
  form.addEventListener('change', refreshPreview);
  refreshPreview();

  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const qr_receipt_config = {
      enabled: fd.get('enabled') === 'on',
      qr_type: fd.get('qr_type'),
      custom_url: String(fd.get('custom_url') || '').trim(),
      label_text: fd.get('label_text'),
      qr_size: parseInt(fd.get('qr_size'), 10) || 120,
    };
    if (qr_receipt_config.custom_url && !qrContent({ ...qr_receipt_config, enabled: true }, SAMPLE)) {
      Toast.error('The link must start with https:// and be short enough for a QR code.'); return;
    }
    if (qr_receipt_config.enabled && !qr_receipt_config.custom_url && qr_receipt_config.qr_type !== 'etims_or_url') {
      Toast.error('Add the link the QR code should open.'); return;
    }

    const { error } = await supabase
      .from('store_settings')
      .upsert([{ shop_id: globalState.activeShopId, qr_receipt_config, updated_at: new Date().toISOString() }], { onConflict: 'shop_id' });

    if (error) Toast.error(error.message);
    else Toast.success('QR receipt settings saved.');
  };
}

// =========================================================================
// 3. PAYMENT TYPES
// =========================================================================
// The three payment methods the POS has built in. Keys match what the POS saves on a sale (payments.payment_method).
const POS_METHODS = [
  { key: 'cash', icon: 'banknote', title: 'Cash', desc: 'Take cash and give change.' },
  { key: 'mpesa', icon: 'smartphone', title: 'Mobile Money', desc: 'M-PESA and other mobile money, saved with a reference.' },
  { key: 'card', icon: 'credit-card', title: 'Card', desc: 'Card payments taken on a card machine, saved with a reference.' },
];

export async function renderPaymentTypesPane(target) {
  target.innerHTML = `
    <div class="settings-pane-header row-between">
      <div>
        <h2>Payment types</h2>
        <p style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">Choose what your cashiers can accept, and keep your Till / Paybill details.</p>
      </div>
    </div>
    <div id="pos-methods-card" style="padding:0 24px 8px;"></div>
    <div class="settings-pane-header row-between" style="margin-top:8px;">
      <div>
        <h3 style="font-size:1rem;">Payment channel details</h3>
        <p style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">Configure Cash, M-PESA Till/Paybill, Card, and Bank channels.</p>
      </div>
      <button class="btn btn-primary btn-sm" id="btn-add-payment-method">
        <i data-lucide="plus"></i> Add Payment Type
      </button>
    </div>
    <div id="settings-payments-table"></div>
  `;

  // ---- which methods the POS devices of this shop offer (store_settings.payment_methods; all on until switched off) ----
  async function paintPosMethods() {
    const box = target.querySelector('#pos-methods-card');
    const shopId = globalState.activeShopId;
    let on = { cash: true, mpesa: true, card: true };
    if (shopId) {
      const { data, error } = await supabase.from('store_settings').select('payment_methods').eq('shop_id', shopId).maybeSingle();
      if (error) {
        box.innerHTML = `<div class="notice-bar"><i data-lucide="info"></i><span>Payment method switches are not available yet. Run supabase/migrations/20261230_email_addon_and_payment_methods.sql in Supabase first.</span></div>`;
        return;
      }
      on = { ...on, ...(data?.payment_methods || {}) };
    }
    box.innerHTML = `
      <h3 style="font-size:1rem; margin:0 0 2px;">Accepted on POS devices</h3>
      <div class="st-card-sub" style="margin-bottom:6px;">Switch off a method you do not use and it disappears from the payment screen of every POS device signed in to <strong>${esc(globalState.activeShop?.name || 'this shop')}</strong>. At least one must stay on.</div>
      ${POS_METHODS.map((m) => `
        <div class="st-row">
          <div class="st-row-icon"><i data-lucide="${m.icon}"></i></div>
          <div class="st-row-body"><div class="st-row-title">${esc(m.title)}</div><div class="st-row-desc">${esc(m.desc)}</div></div>
          <div class="st-row-side"><label class="qs-switch" title="${esc(m.title)}"><input type="checkbox" data-pm="${m.key}" ${on[m.key] !== false ? 'checked' : ''} /><span class="qs-slider"></span></label></div>
        </div>`).join('')}`;
    if (window.lucide) window.lucide.createIcons({ root: box });

    box.querySelectorAll('[data-pm]').forEach((input) => {
      input.onchange = async () => {
        const next = { ...on, [input.dataset.pm]: input.checked };
        if (!POS_METHODS.some((m) => next[m.key] !== false)) {
          input.checked = true;
          Toast.error('Keep at least one payment method on, or cashiers cannot take payment.');
          return;
        }
        box.querySelectorAll('[data-pm]').forEach((i) => { i.disabled = true; });
        const { error } = await supabase.from('store_settings')
          .upsert([{ shop_id: shopId, payment_methods: next, updated_at: new Date().toISOString() }], { onConflict: 'shop_id' });
        box.querySelectorAll('[data-pm]').forEach((i) => { i.disabled = false; });
        if (error) { input.checked = !input.checked; Toast.error(error.message); return; }
        on = next;
        Toast.success('Saved. POS devices pick this up within a couple of minutes.');
      };
    });
  }
  await paintPosMethods();

  async function loadPayments() {
    let query = supabase.from('store_payment_methods').select('*').order('created_at');
    query = scoped(query);

    const { data: methods, error } = await query;
    if (error) {
      document.getElementById('settings-payments-table').innerHTML = errorState(`${error.message}`);
      return;
    }

    renderDataTable({
      targetId: 'settings-payments-table',
      columns: [
        { label: 'Channel Name', key: 'display_name', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'System Key', key: 'method_key', render: (k) => `<code>${esc(k)}</code>` },
        { label: 'Till / Account Number', key: 'account_number', render: (acc) => esc(acc || 'N/A') },
        {
          label: 'Status',
          key: 'is_enabled',
          render: (en) => (en ? '<span class="badge badge-teal">ENABLED</span>' : '<span class="badge">DISABLED</span>'),
        },
      ],
      data: methods || [],
      onAction: (action, id) => {
        const item = methods.find((m) => m.id === id);
        if (item) openPaymentMethodModal(item, loadPayments);
      },
    });
  }

  target.querySelector('#btn-add-payment-method').onclick = () => openPaymentMethodModal(null, loadPayments);
  await loadPayments();
}

function openPaymentMethodModal(item, onSaved) {
  const isEdit = !!item;
  Modal.open({
    title: isEdit ? `Edit: ${esc(item.display_name)}` : 'Add Payment Type',
    content: `
      <form id="form-paymethod-save">
        <div class="form-group">
          <label>Payment Channel Display Name</label>
          <input type="text" name="display_name" required value="${esc(item?.display_name || '')}" placeholder="e.g. Cash, M-PESA Till, PDQ Card" />
        </div>
        <div class="form-group">
          <label>Internal System Key</label>
          <input type="text" name="method_key" required value="${esc(item?.method_key || '')}" placeholder="e.g. cash, mpesa_till, card" />
        </div>
        <div class="form-group">
          <label>Till / Paybill / Account #</label>
          <input type="text" name="account_number" value="${esc(item?.account_number || '')}" placeholder="e.g. 522522" />
        </div>
        <div class="form-group">
          <label class="check-row">
            <input type="checkbox" name="is_enabled" ${item?.is_enabled !== false ? 'checked' : ''} />
            Enable on Cashier Registers
          </label>
        </div>
        <div style="display:flex; gap:10px;">
          <button type="submit" class="btn btn-primary grow">${isEdit ? 'Update Channel' : 'Save Channel'}</button>
          ${isEdit ? `<button type="button" id="btn-del-paymethod" class="btn btn-outline text-danger">Delete</button>` : ''}
        </div>
      </form>
    `,
    onSubmit: async (formData) => {
      const payload = {
        shop_id: globalState.activeShopId,
        display_name: formData.display_name,
        method_key: String(formData.method_key || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
        account_number: formData.account_number || null,
        is_enabled: formData.is_enabled === 'on',
      };

      const { error } = isEdit
        ? await supabase.from('store_payment_methods').update(payload).eq('id', item.id)
        : await supabase.from('store_payment_methods').insert([payload]);

      if (error) Toast.error(error.code === '23505' ? 'A payment type with that system key already exists.' : error.message);
      else {
        Toast.success(isEdit ? 'Payment method updated.' : 'Payment method added.');
        await onSaved();
      }
    },
  });

  if (isEdit) {
    setTimeout(() => {
      const delBtn = document.getElementById('btn-del-paymethod');
      if (delBtn) {
        delBtn.onclick = async () => {
          if (!(await confirmDialog({ title: 'Delete?', message: `Delete payment type "${item.display_name}"?`, confirmLabel: 'Delete', danger: true }))) return;
          const { error } = await supabase.from('store_payment_methods').delete().eq('id', item.id);
          if (error) Toast.error(error.message);
          else {
            Toast.success('Payment method deleted.');
            Modal.close();
            await onSaved();
          }
        };
      }
    }, 50);
  }
}
