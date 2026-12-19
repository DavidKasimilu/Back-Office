import { errorState } from '../../components/States.js';
import { confirmDialog } from '../../components/Confirm.js';
import { supabase } from '../../supabaseClient.js';
import { globalState } from '../../state.js';
import { Modal } from '../../components/Modal.js';
import { renderDataTable } from '../../components/DataTable.js';
import { Toast } from '../../components/Toast.js';
import { scoped } from '../../tenant.js';

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Wires the Delete button of an edit modal. `block` returns a message when the row must not be deleted.
function bindDelete({ btnId, table, row, label, onSaved, block }) {
  setTimeout(() => {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.onclick = async () => {
      const why = block ? block(row) : '';
      if (why) { Toast.error(why); return; }
      if (!(await confirmDialog({ title: 'Delete?', message: `Delete "${label}"?`, confirmLabel: 'Delete', danger: true }))) return;
      const { error } = await supabase.from(table).delete().eq('id', row.id);
      if (error) Toast.error(error.message);
      else { Toast.success('Deleted.'); Modal.close(); await onSaved(); }
    };
  }, 50);
}
const deleteBtn = (id) => `<button type="button" id="${id}" class="btn btn-outline text-danger">Delete</button>`;

// Shown on pages whose saved values the POS does not use yet, so nobody thinks they are already live
const PENDING_NOTE = (what) =>
  `<div class="notice-bar" style="margin:0 24px 16px;"><i data-lucide="info"></i><span>${what} The POS app will start using it in a coming update.</span></div>`;

// =========================================================================
// 2. BILLING & SUBSCRIPTIONS
// =========================================================================
export async function renderBillingPane(target, settingsRow) {
  const fmtDate = (d) => (d ? new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : '-');
  target.innerHTML = '<div class="settings-pane-header"><h2>Billing &amp; subscriptions</h2></div><div class="st-empty" style="padding:48px 24px;text-align:center;">Loading...</div>';

  // Set by the developers (Developer dashboard). Read-only here: a business sees its own plan, never anyone else's.
  let sub = null, state = null, seats = [], payments = [], periods = [];
  try {
    const [s1, s2, s3, s4, s5] = await Promise.all([
      supabase.from('platform_subscriptions').select('*').maybeSingle(),
      supabase.rpc('my_billing_state'),
      supabase.from('platform_seats').select('device_name, last_seen_at, revoked_at').is('revoked_at', null),
      supabase.from('platform_payments').select('amount, currency, source, status, paid_at, period_from, period_to, reference').order('created_at', { ascending: false }).limit(10),
      supabase.from('platform_pricing_periods').select('months, discount_percent, mode').eq('active', true).order('months'),
    ]);
    sub = s1.data || null; state = s2.data || null; seats = s3.data || []; payments = s4.data || [];
    periods = (s5.data || []).filter((p) => !sub || p.mode === sub.mode);
  } catch (e) { /* the empty state below is shown */ }

  const STATE_TEXT = {
    trial: ['FREE TRIAL', 'badge-teal'], active: ['ACTIVE', 'badge-teal'], grace: ['ENDED - GRACE PERIOD', 'badge-amber'],
    read_only: ['EXPIRED', 'badge-red'], suspended: ['SUSPENDED', 'badge-red'], cancelled: ['CANCELLED', 'badge-red'],
  };
  const st = state && STATE_TEXT[state.state];
  const SOURCE = { paystack: 'Online payment', cash: 'Paid directly', complimentary: 'Complimentary' };
  const money = (n, c) => {
    const whole = ['TZS', 'UGX', 'RWF'].includes(String(c || '').toUpperCase());   // these currencies have no cents
    return `${Number(n || 0).toLocaleString(undefined, whole ? { maximumFractionDigits: 0 } : { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${esc(c || '')}`.trim();
  };

  target.innerHTML = `
    <div class="settings-pane-header">
      <h2>Billing &amp; subscriptions</h2>
      ${st ? `<span class="badge ${st[1]}">${st[0]}</span>` : ''}
    </div>
    ${sub ? `
    <div style="padding:24px;display:grid;gap:16px;">
      ${state?.state === 'grace' ? `<div class="notice-bar"><i data-lucide="alert-triangle"></i><span>Your subscription ended on ${fmtDate(state.ends_at)}. Renew by ${fmtDate(state.grace_ends_at)}, after that selling on the POS is paused.</span></div>` : ''}
      ${state?.state === 'read_only' ? `<div class="notice-bar"><i data-lucide="alert-triangle"></i><span>Your subscription has ended. New sales on the POS are paused until it is renewed. Contact support.</span></div>` : ''}
      ${state?.state === 'suspended' ? `<div class="notice-bar"><i data-lucide="alert-triangle"></i><span>This account is suspended. Contact support.</span></div>` : ''}
      <div class="kpi-card" style="max-width:460px;">
        <div class="kpi-header"><span class="kpi-label">Your subscription</span></div>
        <div class="kpi-value">${sub.devices_allowed} POS device${sub.devices_allowed === 1 ? '' : 's'}</div>
        <div class="kpi-meta">Devices in use: ${seats.length} of ${sub.devices_allowed}<br>Billing period: ${sub.period_months} month${sub.period_months === 1 ? '' : 's'}
          <br>${sub.status === 'trial' ? `Trial ends: ${fmtDate(sub.trial_ends_at)}` : `Paid until: ${fmtDate(sub.current_period_end)}`}<br>Paid via: ${esc(SOURCE[sub.source] || sub.source)}</div>
      </div>
      ${sub.source !== 'complimentary' && state?.state !== 'suspended' && state?.state !== 'cancelled' ? `<div class="kpi-card" style="max-width:460px;">
        <div class="kpi-header"><span class="kpi-label">Pay online</span></div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
          <select id="bill-months" class="form-control" style="max-width:200px;">${(periods.length ? periods : [{ months: sub.period_months || 1 }]).map((p) => `<option value="${p.months}"${p.months === sub.period_months ? ' selected' : ''}>${p.months} month${p.months === 1 ? '' : 's'}${p.discount_percent ? ` (${Number(p.discount_percent)}% off)` : ''}</option>`).join('')}</select>
          <button class="btn btn-primary btn-sm" id="bill-pay" type="button">Pay now</button>
        </div>
        <div class="kpi-meta" id="bill-quote" style="margin-top:8px;"></div>
      </div>` : ''}
      ${seats.length ? `<div style="max-width:460px;"><div style="font-weight:600;margin-bottom:6px;">Signed-in devices</div>
        ${seats.map((d) => `<div class="row-between" style="padding:6px 0;border-bottom:1px solid rgba(128,128,128,.25);"><span>${esc(d.device_name || 'POS')}</span><span style="color:var(--text-muted);font-size:.8rem;">last active ${fmtDate(d.last_seen_at)}</span></div>`).join('')}
        <div style="color:var(--text-muted);font-size:.8rem;margin-top:6px;">When one more device than you pay for signs in, the one used longest ago is signed out.</div></div>` : ''}
      ${payments.length ? `<div style="max-width:460px;"><div style="font-weight:600;margin-bottom:6px;">Payments</div>
        ${payments.map((p) => `<div class="row-between" style="padding:6px 0;border-bottom:1px solid rgba(128,128,128,.25);"><span>${fmtDate(p.paid_at)}${p.reference ? ` &middot; ${esc(p.reference)}` : ''}</span><span>${money(p.amount, p.currency)}</span></div>`).join('')}</div>` : ''}
    </div>` : `
    <div class="st-empty" style="padding:48px 24px; text-align:center;">
      <div style="font-weight:600; margin-bottom:6px;">No plan assigned yet</div>
      <div style="color:var(--text-muted); font-size:0.85rem;">Plans, prices and billing periods will appear here once your subscription is set up.</div>
    </div>`}
  `;
  window.lucide?.createIcons({ root: target });

  // Pay now: the server works out every amount. Online payments are taken in US dollars, so before sending the person
  // to the payment page we show what they owe in their own currency and the dollar amount that will be charged.
  const monthsEl = target.querySelector('#bill-months'), quoteEl = target.querySelector('#bill-quote'), payBtn = target.querySelector('#bill-pay');
  if (monthsEl && payBtn) {
    let quote = null;
    const showQuote = async () => {
      quoteEl.textContent = ''; quote = null;
      const { data, error } = await supabase.rpc('my_billing_quote', { p_months: Number(monthsEl.value) });
      if (error || !data) return;
      quote = data;
      quoteEl.textContent = `Total: ${money(data.total, data.currency)}`;
    };
    monthsEl.addEventListener('change', showQuote);
    showQuote();

    const start = async (expectUsd) => {
      const { data, error } = await supabase.functions.invoke('paystack-checkout', { body: { action: 'init', months: Number(monthsEl.value), expect_usd: expectUsd, return_url: window.location.href.split('#')[0] } });
      let out = data;
      if (error && typeof error.context?.json === 'function') out = await error.context.json().catch(() => null);   // the reply body of a 4xx
      if (out?.changed) { await showQuote(); confirmUsd(out); return; }
      if (error || out?.error || !out?.url) throw new Error(out?.error || 'Could not start the payment. Try again.');
      window.location.href = out.url;
    };
    const confirmUsd = (q) => {
      const usd = Number(q.charge_total ?? q.charge_amount);
      const same = String(q.charge_currency || 'USD') === String(q.currency);
      Modal.open({
        title: 'Confirm your payment', width: 420,
        content: `
          <div style="display:grid;gap:12px;">
            ${q.changed ? '<div class="notice-bar"><i data-lucide="info"></i><span>The exchange rate changed, so the amount is updated.</span></div>' : ''}
            <div class="row-between"><span>Subscription total</span><b>${money(q.total ?? q.amount, q.currency)}</b></div>
            ${same ? '' : `<div class="row-between"><span>You will be charged</span><b style="font-size:1.15rem;">${money(usd, 'USD')}</b></div>
            <div style="color:var(--text-muted);font-size:.85rem;">Online payments are processed in US dollars. 1 USD = ${money(q.usd_rate, q.currency)}. Your bank or card may show a small difference.</div>`}
            <div class="row" style="gap:8px;justify-content:flex-end;margin-top:4px;">
              <button type="button" class="btn btn-outline" id="pay-cancel">Cancel</button>
              <button type="button" class="btn btn-primary" id="pay-go">Proceed to payment</button>
            </div>
          </div>`,
        onOpen: () => {
          const c = document.getElementById('global-modal');
          c.querySelector('#pay-cancel').onclick = () => Modal.close();
          const go = c.querySelector('#pay-go');
          go.onclick = async () => {
            go.disabled = true; go.textContent = 'Opening...';
            try { await start(usd); } catch (e) { Toast.error(e.message || 'Could not start the payment.'); go.disabled = false; go.textContent = 'Proceed to payment'; }
          };
        },
      });
    };
    payBtn.addEventListener('click', async () => {
      payBtn.disabled = true;
      try {
        if (!quote) await showQuote();
        if (!quote) throw new Error('Could not work out the amount. Try again.');
        confirmUsd(quote);
      } catch (e) { Toast.error(e.message || 'Could not start the payment.'); }
      finally { payBtn.disabled = false; }
    });
  }
}

// =========================================================================
// 3. TAXES / CHARGES
// =========================================================================
export async function renderTaxesPane(target) {
  target.innerHTML = `
    <div class="settings-pane-header row-between">
      <div>
        <h2>Taxes / charges</h2>
        <p style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">Configure VAT, catering levies, and service charges applied at checkout.</p>
      </div>
      <div class="row" style="gap:8px;">
        <button class="btn btn-outline btn-sm" id="btn-charge-settings" title="Charge settings" aria-label="Charge settings"><i data-lucide="settings"></i></button>
        <button class="btn btn-primary btn-sm" id="btn-add-tax">
          <i data-lucide="plus"></i> Add Tax / Charge
        </button>
      </div>
    </div>
    <div id="settings-taxes-table"></div>
  `;

  async function loadTaxes() {
    let query = supabase.from('store_taxes').select('*').order('created_at');
    query = scoped(query);
    const { data, error } = await query;

    if (error) {
      document.getElementById('settings-taxes-table').innerHTML = errorState(`${error.message}`);
      return;
    }

    renderDataTable({
      targetId: 'settings-taxes-table',
      columns: [
        { label: 'Name', key: 'name', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Type', key: 'tax_type', render: (t) => `<span class="badge">${(t || 'tax').toUpperCase()}</span>` },
        { label: 'Rate', key: 'rate', render: (r, row) => (row.amount_type === 'fixed' ? Number(r).toFixed(2) : `${Number(r).toFixed(2)}%`) },
        {
          label: 'Applied',
          key: 'apply_mode',
          render: (m, row) => (row.tax_type === 'charge' ? (m === 'manual' ? 'Cashier chooses' : 'Automatically') : '-'),
        },
        {
          label: 'Receipt Mode',
          key: 'application_mode',
          render: (m) => {
            const labels = { included: 'Included in price', excluded: 'Added to price', attached: 'Attached to total' };
            return labels[m] || m;
          },
        },
        {
          label: 'Status',
          key: 'is_active',
          render: (act) => (act ? '<span class="badge badge-teal">ACTIVE</span>' : '<span class="badge">INACTIVE</span>'),
        },
      ],
      data: data || [],
      onAction: (action, id) => {
        const item = data.find((x) => x.id === id);
        if (item) openTaxModal(item, loadTaxes);
      },
    });
  }

  target.querySelector('#btn-add-tax').onclick = () => openTaxModal(null, loadTaxes);
  target.querySelector('#btn-charge-settings').onclick = () => openChargeSettings();
  window.lucide?.createIcons({ root: target });
  await loadTaxes();
}

function openTaxModal(item, onSaved) {
  const isEdit = !!item;
  Modal.open({
    title: isEdit ? `Edit: ${esc(item.name)}` : 'Add Tax or Charge',
    content: `
      <form id="form-tax-save">
        <div class="form-group">
          <label>Tax / Charge Name</label>
          <input type="text" name="name" required value="${esc(item?.name || '')}" placeholder="e.g. VAT 16% or Service Charge" />
        </div>
        <div class="form-row row">
          <div class="form-group grow">
            <label>Category</label>
            <select name="tax_type">
              <option value="tax" ${item?.tax_type === 'tax' ? 'selected' : ''}>Tax (VAT / Levy)</option>
              <option value="charge" ${item?.tax_type === 'charge' ? 'selected' : ''}>Service / Packaging Charge</option>
            </select>
          </div>
          <div class="form-group grow">
            <label id="lbl-rate">Percentage Rate (%)</label>
            <input type="number" step="0.01" name="rate" required value="${item?.rate ?? 16}" />
          </div>
        </div>
        <div id="charge-options" class="${item?.tax_type === 'charge' ? '' : 'hidden'}" style="border:1px solid var(--border); border-radius:8px; padding:12px; margin-bottom:12px;">
          <div style="font-size:0.78rem; font-weight:600; color:var(--text-muted); margin-bottom:8px;">HOW THIS CHARGE WORKS AT THE POS</div>
          <div class="form-row row">
            <div class="form-group grow">
              <label>Charge is</label>
              <select name="amount_type">
                <option value="percent" ${item?.amount_type !== 'fixed' ? 'selected' : ''}>A percentage of the sale</option>
                <option value="fixed" ${item?.amount_type === 'fixed' ? 'selected' : ''}>A fixed amount per sale</option>
              </select>
            </div>
            <div class="form-group grow">
              <label>Applied</label>
              <select name="apply_mode">
                <option value="auto" ${item?.apply_mode !== 'manual' ? 'selected' : ''}>Automatically on every sale</option>
                <option value="manual" ${item?.apply_mode === 'manual' ? 'selected' : ''}>Cashier chooses per sale</option>
              </select>
            </div>
          </div>
          <div class="form-group" id="grp-basis">
            <label>Percentage worked out on</label>
            <select name="calc_basis">
              <option value="before_tax" ${item?.calc_basis !== 'after_tax' ? 'selected' : ''}>Sub total less discounts (before tax)</option>
              <option value="after_tax" ${item?.calc_basis === 'after_tax' ? 'selected' : ''}>Sub total less discounts plus tax (after tax)</option>
            </select>
          </div>
          <label class="check-row"><input type="checkbox" name="taxable" ${item?.taxable ? 'checked' : ''} /> This charge is taxable (carries the sale's tax rate)</label>
        </div>
        <div class="form-group">
          <label>Calculation Option</label>
          <select name="application_mode">
            <option value="included" ${item?.application_mode === 'included' ? 'selected' : ''}>Include in item price</option>
            <option value="excluded" ${item?.application_mode === 'excluded' ? 'selected' : ''}>Exclude (Add on top of item price)</option>
            <option value="attached" ${item?.application_mode === 'attached' ? 'selected' : ''}>Attach to receipt subtotal</option>
          </select>
        </div>
        <div class="form-group">
          <label class="check-row">
            <input type="checkbox" name="is_active" ${item?.is_active !== false ? 'checked' : ''} />
            Active on POS Checkout
          </label>
        </div>
        <div style="display:flex; gap:10px;">
          <button type="submit" class="btn btn-primary grow">${isEdit ? 'Update' : 'Save'}</button>
          ${isEdit ? `<button type="button" id="btn-del-tax" class="btn btn-outline text-danger">Delete</button>` : ''}
        </div>
      </form>
    `,
    onSubmit: async (fd) => {
      const rate = parseFloat(fd.rate);
      const isFixedCharge = fd.tax_type === 'charge' && fd.amount_type === 'fixed';
      if (!String(fd.name || '').trim()) { Toast.error('Enter a name.'); return false; }
      if (Number.isNaN(rate) || rate < 0) { Toast.error('The rate cannot be negative.'); return false; }
      if (!isFixedCharge && rate > 100) { Toast.error('A percentage rate cannot be more than 100.'); return false; }
      const payload = {
        shop_id: globalState.activeShopId,
        name: String(fd.name).trim(),
        tax_type: fd.tax_type,
        rate,
        application_mode: fd.application_mode,
        is_active: fd.is_active === 'on',
      };
      // charge behaviour is only sent for charges, so taxes keep saving even before the charges database update is run
      if (fd.tax_type === 'charge') {
        Object.assign(payload, {
          amount_type: fd.amount_type === 'fixed' ? 'fixed' : 'percent',
          apply_mode: fd.apply_mode === 'manual' ? 'manual' : 'auto',
          calc_basis: fd.calc_basis === 'after_tax' ? 'after_tax' : 'before_tax',
          taxable: fd.taxable === 'on',
        });
      }
      const { error } = isEdit
        ? await supabase.from('store_taxes').update(payload).eq('id', item.id)
        : await supabase.from('store_taxes').insert([payload]);

      if (error) Toast.error(/column|schema cache/i.test(error.message) ? 'Charges need the database update first (supabase/migrations/20261218_charges.sql).' : error.message);
      else {
        Toast.success('Tax configuration saved.');
        await onSaved();
      }
    },
  });

  // charge-only options follow the Category choice
  setTimeout(() => {
    const form = document.getElementById('form-tax-save');
    if (!form) return;
    const sync = () => {
      const isCharge = form.tax_type.value === 'charge';
      form.querySelector('#charge-options').classList.toggle('hidden', !isCharge);
      const fixed = form.amount_type.value === 'fixed';
      form.querySelector('#grp-basis').classList.toggle('hidden', fixed);
      form.querySelector('#lbl-rate').textContent = isCharge && fixed ? 'Amount' : 'Percentage Rate (%)';
    };
    form.tax_type.addEventListener('change', sync);
    form.amount_type.addEventListener('change', sync);
    sync();
  }, 50);

  if (isEdit) {
    setTimeout(() => {
      const delBtn = document.getElementById('btn-del-tax');
      if (delBtn) {
        delBtn.onclick = async () => {
          if (!(await confirmDialog({ title: 'Delete?', message: `Delete "${item.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
          const { error } = await supabase.from('store_taxes').delete().eq('id', item.id);
          if (error) Toast.error(error.message);
          else {
            Toast.success('Tax deleted.');
            Modal.close();
            await onSaved();
          }
        };
      }
    }, 50);
  }
}

// =========================================================================
// 4. SOFTWARE SETUP
// =========================================================================
export async function renderSoftwareSetupPane(target, settingsRow) {
  const cfg = {
    auto_print_receipt: false,
    sound_effects: true,
    low_stock_alert_threshold: 5,
    offline_sync_interval_sec: 30,
    require_pin_per_sale: false,
    ...(settingsRow?.software_setup || {}),
  };

  target.innerHTML = `
    <div class="settings-pane-header">
      <h2>Software setup</h2>
    </div>
    <div class="notice-bar" style="margin:0 24px 16px;"><i data-lucide="info"></i><span>Live in the POS app: Auto-print receipt (switching it off stops automatic printing) and Offline sync interval. Sound effects, Require PIN per sale and the low stock number are saved but not used yet.</span></div>
    <form id="form-software-setup" style="padding:0 24px 24px; max-width:560px;">
      <div class="form-group">
        <label style="display:flex; align-items:center; justify-content:space-between; cursor:pointer;">
          <span>Auto-print receipt immediately after payment</span>
          <input type="checkbox" name="auto_print_receipt" ${cfg.auto_print_receipt ? 'checked' : ''} />
        </label>
      </div>
      <div class="form-group">
        <label style="display:flex; align-items:center; justify-content:space-between; cursor:pointer;">
          <span>Enable POS register button & barcode scan sounds</span>
          <input type="checkbox" name="sound_effects" ${cfg.sound_effects ? 'checked' : ''} />
        </label>
      </div>
      <div class="form-group">
        <label style="display:flex; align-items:center; justify-content:space-between; cursor:pointer;">
          <span>Require Cashier PIN before completing every sale</span>
          <input type="checkbox" name="require_pin_per_sale" ${cfg.require_pin_per_sale ? 'checked' : ''} />
        </label>
      </div>
      <div class="form-row row">
        <div class="form-group grow">
          <label>Default Low Stock Alert Threshold</label>
          <input type="number" name="low_stock_alert_threshold" min="0" value="${cfg.low_stock_alert_threshold}" />
        </div>
        <div class="form-group grow">
          <label>Offline PWA Background Sync (sec)</label>
          <input type="number" name="offline_sync_interval_sec" min="10" max="600" value="${cfg.offline_sync_interval_sec}" />
        </div>
      </div>
      <button type="submit" class="btn btn-primary">Save Software Setup</button>
    </form>
  `;

  target.querySelector('#form-software-setup').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const software_setup = {
      auto_print_receipt: fd.get('auto_print_receipt') === 'on',
      sound_effects: fd.get('sound_effects') === 'on',
      require_pin_per_sale: fd.get('require_pin_per_sale') === 'on',
      low_stock_alert_threshold: (Number.isFinite(parseInt(fd.get('low_stock_alert_threshold'), 10)) ? Math.max(0, parseInt(fd.get('low_stock_alert_threshold'), 10)) : 5),
      offline_sync_interval_sec: Math.min(600, Math.max(10, parseInt(fd.get('offline_sync_interval_sec'), 10) || 30)),
    };

    const { error } = await supabase
      .from('store_settings')
      .upsert([{ shop_id: globalState.activeShopId, software_setup, updated_at: new Date().toISOString() }], { onConflict: 'shop_id' });

    if (error) Toast.error(error.message);
    else Toast.success('Software setup preferences saved.');
  };
}

// =========================================================================
// 5. ADDON APPS
// =========================================================================
const DEFAULT_ADDONS = [
  { addon_key: 'kra_etims', name: 'KRA eTIMS Fiscal Integration', description: 'Automatically transmit tax invoices and sign receipts with KRA eTIMS.' },
  { addon_key: 'mpesa_daraja', name: 'M-PESA Daraja STK Push', description: 'Trigger instant M-PESA Express payment prompts directly on customer phones.' },
  { addon_key: 'paystack_checkout', name: 'Paystack Card & Mobile Money', description: 'Accept Visa, Mastercard, and mobile money payments via Paystack.' },
  { addon_key: 'whatsapp_receipts', name: 'WhatsApp Digital Receipts', description: 'Send itemized PDF/text receipts directly to customer WhatsApp numbers.' },
  { addon_key: 'woocommerce_sync', name: 'Ecommerce & Web Catalog Sync', description: 'Two-way inventory and order sync with your online storefront.' },
];

export async function renderAddonAppsPane(target) {

  target.innerHTML = `
    <div class="settings-pane-header">
      <h2>Addon apps</h2>
      <p style="font-size:0.8rem; color:var(--text-muted); margin-top:2px;">Connect payment gateways, tax compliance modules, and customer messaging.</p>
    </div>
    <div style="padding:24px; display:grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap:16px;">
      ${DEFAULT_ADDONS.map((addon) => `
        <div class="kpi-card" style="justify-content:space-between;">
          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
              <strong style="font-size:0.95rem;">${esc(addon.name)}</strong>
              <span class="badge">COMING SOON</span>
            </div>
            <p style="font-size:0.8rem; color:var(--text-muted); line-height:1.45; margin-bottom:16px;">${esc(addon.description)}</p>
          </div>
          <button class="btn btn-outline btn-sm" disabled title="Available in a coming update">Not available yet</button>
        </div>`).join('')}
    </div>
  `;
}

// =========================================================================
// 6. CONDITIONAL FEATURE SUB-PANES (Order Types, Service Areas, Currency, Email)
// =========================================================================
export async function renderOrderTypesPane(target) {
  target.innerHTML = `
    <div class="settings-pane-header row-between">
      <div>
        <h2>Order types</h2>
        <p class="text-note">Define Dining, Take Away, Delivery, or Pickup options.</p>
      </div>
      <button class="btn btn-primary btn-sm" id="btn-add-ordertype">+ Add Order Type</button>
    </div>
    <div id="settings-ordertypes-table"></div>
  `;

  async function load() {
    let q = supabase.from('store_order_types').select('*').order('created_at');
    q = scoped(q);
    const { data } = await q;
    renderDataTable({
      targetId: 'settings-ordertypes-table',
      columns: [
        { label: 'Order Type', key: 'name', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Code', key: 'code', render: (c) => `<code>${esc(c || '-')}</code>` },
        { label: 'Default', key: 'is_default', render: (d) => (d ? '<span class="badge badge-teal">DEFAULT</span>' : '-') },
        { label: 'Status', key: 'is_active', render: (a) => (a ? 'Active' : 'Disabled') },
      ],
      data: data || [],
      onAction: (_, id) => {
        const row = data.find((x) => x.id === id);
        if (row) openOrderTypeModal(row, load);
      },
    });
  }

  target.querySelector('#btn-add-ordertype').onclick = () => openOrderTypeModal(null, load);
  await load();
}

function openOrderTypeModal(row, onSaved) {
  const isEdit = !!row;
  Modal.open({
    title: isEdit ? `Edit: ${esc(row.name)}` : 'New Order Type',
    content: `
      <form id="form-ot">
        <div class="form-group">
          <label>Order Type Name</label>
          <input type="text" name="name" required value="${esc(row?.name || '')}" placeholder="e.g. Dine In, Take Away, Delivery" />
        </div>
        <div class="form-group">
          <label>Short Code</label>
          <input type="text" name="code" value="${esc(row?.code || '')}" placeholder="DINE" />
        </div>
        <div class="form-group">
          <label class="check-row">
            <input type="checkbox" name="is_default" ${row?.is_default ? 'checked' : ''} /> Set as default order type
          </label>
        </div>
        <div style="display:flex; gap:10px;">
          <button type="submit" class="btn btn-primary grow">${isEdit ? 'Update' : 'Save'}</button>
          ${isEdit ? deleteBtn('btn-del-ot') : ''}
        </div>
      </form>
    `,
    onSubmit: async (fd) => {
      if (!String(fd.name || '').trim()) { Toast.error('Enter a name.'); return false; }
      const payload = {
        shop_id: globalState.activeShopId,
        name: String(fd.name).trim(),
        code: String(fd.code || fd.name).trim().slice(0, 8).toUpperCase(),
        is_default: fd.is_default === 'on',
      };
      // only one default: clear the others first (the database also refuses two)
      if (payload.is_default) {
        let clear = supabase.from('store_order_types').update({ is_default: false }).eq('shop_id', globalState.activeShopId);
        if (isEdit) clear = clear.neq('id', row.id);
        const { error: clearErr } = await clear;
        if (clearErr) { Toast.error(clearErr.message); return false; }
      }
      const { error } = isEdit
        ? await supabase.from('store_order_types').update(payload).eq('id', row.id)
        : await supabase.from('store_order_types').insert([payload]);
      if (error) Toast.error(error.message);
      else {
        Toast.success('Order type saved.');
        await onSaved();
      }
    },
  });
  if (isEdit) {
    bindDelete({ btnId: 'btn-del-ot', table: 'store_order_types', row, label: row.name, onSaved,
      block: (r) => (r.is_default ? 'This is the default order type. Make another one the default first.' : '') });
  }
}

export async function renderServiceAreasPane(target) {
  target.innerHTML = `
    <div class="settings-pane-header row-between">
      <div>
        <h2>Service areas</h2>
        <p class="text-note">Predefined tables, rooms, or counters for open order tracking.</p>
      </div>
      <button class="btn btn-primary btn-sm" id="btn-add-area">+ Add Table / Area</button>
    </div>
    <div id="settings-areas-table"></div>
  `;

  async function load() {
    let q = supabase.from('store_service_areas').select('*').order('name');
    q = scoped(q);
    const { data } = await q;
    renderDataTable({
      targetId: 'settings-areas-table',
      columns: [
        { label: 'Table / Room Name', key: 'name', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Zone / Floor', key: 'area_group', render: (v) => esc(v) },
        { label: 'Seats / Capacity', key: 'capacity' },
        { label: 'Status', key: 'is_active', render: (a) => (a ? '<span class="badge badge-teal">ACTIVE</span>' : 'Inactive') },
      ],
      data: data || [],
      onAction: (_, id) => {
        const row = data.find((x) => x.id === id);
        if (row) openServiceAreaModal(row, load);
      },
    });
  }

  target.querySelector('#btn-add-area').onclick = () => openServiceAreaModal(null, load);
  await load();
}

function openServiceAreaModal(row, onSaved) {
  const isEdit = !!row;
  Modal.open({
    title: isEdit ? `Edit: ${esc(row.name)}` : 'Add Service Area / Table',
    content: `
      <form id="form-sa">
        <div class="form-group">
          <label>Table / Room Label</label>
          <input type="text" name="name" required value="${esc(row?.name || '')}" placeholder="e.g. Table 01, VIP Booth A" />
        </div>
        <div class="form-row row">
          <div class="form-group grow">
            <label>Section / Floor</label>
            <input type="text" name="area_group" value="${esc(row?.area_group || 'Main Floor')}" />
          </div>
          <div class="form-group grow">
            <label>Capacity</label>
            <input type="number" name="capacity" value="${row?.capacity || 4}" />
          </div>
        </div>
        <div style="display:flex; gap:10px;">
          <button type="submit" class="btn btn-primary grow">${isEdit ? 'Update' : 'Save'}</button>
          ${isEdit ? deleteBtn('btn-del-sa') : ''}
        </div>
      </form>
    `,
    onSubmit: async (fd) => {
      if (!String(fd.name || '').trim()) { Toast.error('Enter a name.'); return false; }
      const cap = parseInt(fd.capacity, 10);
      const payload = {
        shop_id: globalState.activeShopId,
        name: String(fd.name).trim(),
        area_group: String(fd.area_group || '').trim() || 'Main Floor',
        capacity: Number.isNaN(cap) || cap < 1 ? 4 : cap,
      };
      const { error } = isEdit
        ? await supabase.from('store_service_areas').update(payload).eq('id', row.id)
        : await supabase.from('store_service_areas').insert([payload]);
      if (error) Toast.error(error.message);
      else {
        Toast.success('Service area saved.');
        await onSaved();
      }
    },
  });
  if (isEdit) bindDelete({ btnId: 'btn-del-sa', table: 'store_service_areas', row, label: row.name, onSaved });
}

export async function renderCurrencyPane(target) {
  target.innerHTML = `
    <div class="settings-pane-header row-between">
      <div>
        <h2>Manage currency</h2>
        <p class="text-note">Configure exchange rates to accept payments in foreign currencies.</p>
      </div>
      <button class="btn btn-primary btn-sm" id="btn-add-curr">+ Add Currency</button>
    </div>
    <div id="settings-curr-table"></div>
  `;

  async function load() {
    let q = supabase.from('store_currencies').select('*').order('created_at');
    q = scoped(q);
    const { data } = await q;
    renderDataTable({
      targetId: 'settings-curr-table',
      columns: [
        { label: 'Currency Code', key: 'currency_code', render: (v) => `<strong>${esc(v)}</strong>` },
        { label: 'Symbol', key: 'symbol', render: (v) => esc(v) },
        { label: 'Exchange Rate (to Base)', key: 'exchange_rate', render: (r) => Number(r).toFixed(4) },
        { label: 'Type', key: 'is_base', render: (b) => (b ? '<span class="badge badge-teal">BASE</span>' : 'Secondary') },
      ],
      data: data || [],
      onAction: (_, id) => {
        const row = data.find((x) => x.id === id);
        if (row) openCurrencyModal(row, load);
      },
    });
  }

  target.querySelector('#btn-add-curr').onclick = () => openCurrencyModal(null, load);
  await load();
}

function openCurrencyModal(row, onSaved) {
  const isEdit = !!row;
  Modal.open({
    title: isEdit ? `Edit: ${esc(row.currency_code)}` : 'Add Accepted Currency',
    content: `
      <form id="form-curr">
        <div class="form-row row">
          <div class="form-group grow">
            <label>ISO Code</label>
            <input type="text" name="currency_code" required value="${esc(row?.currency_code || '')}" placeholder="USD" maxlength="5" />
          </div>
          <div class="form-group grow">
            <label>Symbol</label>
            <input type="text" name="symbol" required value="${esc(row?.symbol || '')}" placeholder="$" maxlength="5" />
          </div>
        </div>
        <div class="form-group">
          <label>Exchange Rate (1 Unit = X Base Currency)</label>
          <input type="number" step="0.0001" min="0.0001" name="exchange_rate" required value="${row?.exchange_rate || 1}" />
        </div>
        <div class="form-group">
          <label class="check-row">
            <input type="checkbox" name="is_base" ${row?.is_base ? 'checked' : ''} /> This is the base currency of the store (rate is always 1)
          </label>
        </div>
        <div style="display:flex; gap:10px;">
          <button type="submit" class="btn btn-primary grow">${isEdit ? 'Update' : 'Save Currency'}</button>
          ${isEdit ? deleteBtn('btn-del-curr') : ''}
        </div>
      </form>
    `,
    onSubmit: async (fd) => {
      const isBase = fd.is_base === 'on';
      const rate = isBase ? 1 : parseFloat(fd.exchange_rate);
      if (!/^[A-Za-z]{2,5}$/.test(String(fd.currency_code || '').trim())) { Toast.error('Enter the currency code, for example USD.'); return false; }
      if (!(rate > 0)) { Toast.error('The exchange rate must be more than 0.'); return false; }
      const payload = {
        shop_id: globalState.activeShopId,
        currency_code: String(fd.currency_code).trim().toUpperCase(),
        symbol: String(fd.symbol).trim(),
        exchange_rate: rate,
        is_base: isBase,
      };
      // only one base currency: clear the others first (the database also refuses two)
      if (isBase) {
        let clear = supabase.from('store_currencies').update({ is_base: false }).eq('shop_id', globalState.activeShopId);
        if (isEdit) clear = clear.neq('id', row.id);
        const { error: clearErr } = await clear;
        if (clearErr) { Toast.error(clearErr.message); return false; }
      }
      const { error } = isEdit
        ? await supabase.from('store_currencies').update(payload).eq('id', row.id)
        : await supabase.from('store_currencies').insert([payload]);
      if (error) Toast.error(error.code === '23505' ? 'That currency is already in the list.' : error.message);
      else {
        Toast.success('Currency saved.');
        await onSaved();
      }
    },
  });
  if (isEdit) {
    bindDelete({ btnId: 'btn-del-curr', table: 'store_currencies', row, label: row.currency_code, onSaved,
      block: (r) => (r.is_base ? 'This is the base currency. Make another currency the base first.' : '') });
  }
}

export async function renderEmailNotificationsPane(target, settingsRow) {
  const cfg = {
    daily_sales_summary: false,
    user_login_logout: false,
    low_stock_alerts: false,
    recipient_email: globalState.user?.email || '',
    ...(settingsRow?.email_notifications_config || {}),
  };

  target.innerHTML = `
    <div class="settings-pane-header">
      <h2>Email notification settings</h2>
    </div>
    <div class="notice-bar" style="margin:0 24px 16px;"><i data-lucide="info"></i><span>Emails go to the address below. The daily summary is sent at the end of the day (Nairobi time), low stock alerts once a day, and shift alerts within minutes of a shift opening or closing. Use <b>Send test email</b> to check the address.</span></div>
    <form id="form-email-notifs" style="padding:0 24px 24px; max-width:540px;">
      <div class="form-group">
        <label>Alert Recipient Email</label>
        <input type="email" name="recipient_email" required value="${esc(cfg.recipient_email)}" placeholder="owner@store.com" />
      </div>
      <div class="form-group">
        <label style="display:flex; align-items:center; gap:10px; cursor:pointer;">
          <input type="checkbox" name="daily_sales_summary" ${cfg.daily_sales_summary ? 'checked' : ''} />
          Send Daily End-of-Day Sales Summary
        </label>
      </div>
      <div class="form-group">
        <label style="display:flex; align-items:center; gap:10px; cursor:pointer;">
          <input type="checkbox" name="user_login_logout" ${cfg.user_login_logout ? 'checked' : ''} />
          Alert on Cashier Shift Login / Logout
        </label>
      </div>
      <div class="form-group">
        <label style="display:flex; align-items:center; gap:10px; cursor:pointer;">
          <input type="checkbox" name="low_stock_alerts" ${cfg.low_stock_alerts ? 'checked' : ''} />
          Send Low Inventory Threshold Alerts
        </label>
      </div>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <button type="submit" class="btn btn-primary">Save Notification Rules</button>
        <button type="button" class="btn btn-outline" id="btn-email-test">Send test email</button>
      </div>
      <p id="email-test-msg" style="font-size:.8rem; color:var(--text-muted); margin-top:8px;"></p>
    </form>
  `;

  let savedEmail = String(settingsRow?.email_notifications_config?.recipient_email || '').trim().toLowerCase();
  target.querySelector('#form-email-notifs').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email_notifications_config = {
      recipient_email: String(fd.get('recipient_email') || '').trim().toLowerCase(),
      daily_sales_summary: fd.get('daily_sales_summary') === 'on',
      user_login_logout: fd.get('user_login_logout') === 'on',
      low_stock_alerts: fd.get('low_stock_alerts') === 'on',
    };
    const { error } = await supabase
      .from('store_settings')
      .upsert([{ shop_id: globalState.activeShopId, email_notifications_config, updated_at: new Date().toISOString() }], { onConflict: 'shop_id' });
    if (error) Toast.error(error.message);
    else { savedEmail = email_notifications_config.recipient_email; Toast.success('Email notification rules saved.'); }
  };

  // The test uses the SAVED address, so save first when it was just changed
  const testBtn = target.querySelector('#btn-email-test');
  const msg = target.querySelector('#email-test-msg');
  testBtn.onclick = async () => {
    const typed = String(new FormData(target.querySelector('#form-email-notifs')).get('recipient_email') || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed)) { Toast.error('Enter a valid recipient email.'); return; }
    if (typed !== savedEmail) {
      msg.textContent = 'Save the notification rules first, then send the test.'; return;
    }
    testBtn.disabled = true; msg.textContent = 'Sending...';
    try {
      const { data, error } = await supabase.functions.invoke('notify-email', { body: { action: 'test', shop_id: globalState.activeShopId } });
      let problem = error?.message || data?.error || '';
      if (error?.context?.json) { try { problem = (await error.context.json())?.error || problem; } catch { /* keep the generic text */ } }
      if (problem) { msg.textContent = ''; Toast.error(problem); }
      else { msg.textContent = `Test email sent to ${data.to}. Check the inbox (and spam).`; Toast.success('Test email sent.'); }
    } catch (err) {
      msg.textContent = ''; Toast.error('The email service could not be reached. Is the notify-email function deployed?');
    } finally { testBtn.disabled = false; }
  };
}

// =========================================================================
// Charge settings: how charges behave across the whole business (small gear on the charges screens)
// =========================================================================
export async function openChargeSettings() {
  const shopId = globalState.activeShopId;
  let st = {};
  const { data } = await supabase.from('charge_settings').select('settings').eq('shop_id', shopId).maybeSingle();
  if (data?.settings) st = data.settings;
  Modal.open({
    title: 'Charge settings',
    content: `
      <form id="form-charge-settings">
        <p style="font-size:0.82rem; color:var(--text-muted); margin-bottom:12px;">These apply to every charge. How each charge is worked out is set on the charge itself (Settings &gt; Taxes / charges).</p>
        <div class="form-group">
          <label class="check-row"><input type="checkbox" name="manual_default_on" ${st.manual_default_on ? 'checked' : ''} /> "Cashier chooses" charges start ticked on a new sale</label>
        </div>
        <div class="form-group">
          <label class="check-row"><input type="checkbox" name="round_whole" ${st.round_whole ? 'checked' : ''} /> Round each charge to a whole number</label>
        </div>
        <div class="form-group">
          <label>Only charge when the sale (after discounts) is at least</label>
          <input type="number" step="0.01" min="0" name="min_subtotal" value="${Number(st.min_subtotal) || 0}" />
        </div>
        <button type="submit" class="btn btn-primary" style="width:100%;">Save</button>
      </form>`,
    onSubmit: async (fd) => {
      const settings = {
        manual_default_on: fd.manual_default_on === 'on',
        round_whole: fd.round_whole === 'on',
        min_subtotal: Math.max(0, parseFloat(fd.min_subtotal) || 0),
      };
      const { error } = await supabase.from('charge_settings')
        .upsert({ shop_id: shopId, settings, updated_at: new Date().toISOString() }, { onConflict: 'shop_id' });
      if (error) { Toast.error(/relation|schema cache/i.test(error.message) ? 'Run the charges database update first (supabase/migrations/20261218_charges.sql).' : error.message); return false; }
      Toast.success('Charge settings saved.');
    },
  });
}
