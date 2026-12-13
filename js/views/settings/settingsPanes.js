import { supabase } from '../../supabaseClient.js';
import { globalState } from '../../state.js';
import { Modal } from '../../components/Modal.js';
import { Toast } from '../../components/Toast.js';

// =========================================================================
// Settings pages made of rows: [icon] title + description ........ [switch] or [Manage] button
//   ctx = { canManage, go(section), shopName }
// =========================================================================

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const GEAR = '<i data-lucide="settings"></i>';

// Saves one or more feature flags for the active shop (same table the old Features page used)
export async function saveFeatures(patch) {
  const updated = { ...globalState.features, ...patch };
  globalState.updateFeatures(updated);
  if (!globalState.activeShopId) return { ok: true };
  const { error } = await supabase.from('store_settings').upsert(
    [{ shop_id: globalState.activeShopId, features: updated, updated_at: new Date().toISOString() }],
    { onConflict: 'shop_id' }
  );
  return error ? { ok: false, error } : { ok: true };
}

function rowHtml(r) {
  const on = !!(globalState.features || {})[r.key];
  const titleExtra = r.extraLink
    ? `<span class="st-sep">|</span><button type="button" class="st-link" data-go="${r.extraLink.section}">${esc(r.extraLink.label)}</button><span style="font-weight:400; color:var(--text-muted);"> ${esc(r.extraLink.note || '')}</span>`
    : '';
  const toggle = r.type === 'toggle'
    ? `<label class="qs-switch" title="${esc(r.title)}"><input type="checkbox" data-toggle="${r.key}" ${on ? 'checked' : ''} /><span class="qs-slider"></span></label>`
    : '';
  const btn = r.button
    ? `<button type="button" class="st-btn" data-go="${r.button.section}" data-needs="${r.type === 'toggle' ? r.key : ''}" ${r.type === 'toggle' && !on ? 'disabled' : ''}>${GEAR} ${esc(r.button.label)}</button>`
    : '';
  return `
    <div class="st-row" data-row="${r.key || r.title}">
      <div class="st-row-icon"><i data-lucide="${r.icon}"></i></div>
      <div class="st-row-body">
        <div class="st-row-title">${esc(r.title)}${titleExtra}</div>
        <div class="st-row-desc">${esc(r.desc)}</div>
      </div>
      <div class="st-row-side">${toggle}${btn}</div>
    </div>`;
}

function renderRows(target, ctx, title, rows) {
  target.innerHTML = `
    <h2 class="st-card-title">${esc(title)}</h2>
    ${ctx.shopName ? `<div class="st-card-sub">These settings apply to <strong>${esc(ctx.shopName)}</strong>.</div>` : ''}
    <div class="mt-2">${rows.map(rowHtml).join('')}</div>
    <div style="height:10px;"></div>`;
  if (!ctx.canManage) target.classList.add('st-readonly');

  target.querySelectorAll('[data-go]').forEach((b) => {
    b.onclick = (e) => { e.stopPropagation(); ctx.go(b.dataset.go); };
  });
  target.querySelectorAll('[data-toggle]').forEach((input) => {
    input.onchange = async () => {
      const key = input.dataset.toggle;
      const enabled = input.checked;
      const { ok, error } = await saveFeatures({ [key]: enabled });
      if (!ok) {
        input.checked = !enabled;
        globalState.updateFeatures({ ...globalState.features, [key]: !enabled });
        Toast.error(`Could not save: ${error.message}`);
        return;
      }
      // the Manage / Set up button next to the switch is only usable while the feature is on
      target.querySelectorAll(`[data-needs="${key}"]`).forEach((b) => { b.disabled = !enabled; });
      const def = rows.find((r) => r.key === key);
      Toast.success(`${def?.title || key} ${enabled ? 'enabled' : 'disabled'}.`);
    };
  });
  if (window.lucide) window.lucide.createIcons({ root: target });
}

// ---------------------------------------------------------------------------
// The pages
// ---------------------------------------------------------------------------
export function renderSalesOperations(target, ctx) {
  renderRows(target, ctx, 'Sales & operation settings', [
    { type: 'toggle', key: 'open_orders', icon: 'clipboard-clock', title: 'Open orders',
      desc: "Save and hold, keep updating multiple orders until they're fully paid." },
    { type: 'toggle', key: 'shift_management', icon: 'users', title: 'Shift management',
      extraLink: { section: 'drawer-reasons', label: 'Set up drawer reasons', note: '(optional)' },
      desc: 'Track employee shift start and end time, cash in and out with a reason.' },
    { type: 'toggle', key: 'time_clock', icon: 'clock', title: 'Time clock',
      desc: "Track employees' clock in/out time and calculate their total work hours." },
  ]);
}

export function renderPaymentTax(target, ctx) {
  renderRows(target, ctx, 'Payment & tax settings', [
    { type: 'action', icon: 'banknote', title: 'Payment types', desc: 'Payment methods the POS accepts, such as cash, card or credit.',
      button: { label: 'Manage', section: 'payment-types' } },
    { type: 'toggle', key: 'multipayment', icon: 'split', title: 'Multipayment',
      desc: 'Enable multi payment to accept payments in multiple options.' },
    { type: 'toggle', key: 'taxes_charges', icon: 'receipt-text', title: 'Taxes / charges',
      desc: 'Maintain taxes as include, exclude or attach to the receipt total.', button: { label: 'Manage', section: 'taxes' } },
    { type: 'toggle', key: 'manage_currency', icon: 'circle-dollar-sign', title: 'Manage currency',
      desc: 'Create and manage multiple currencies, and accept payments for sales in other currencies.',
      button: { label: 'Manage', section: 'manage-currency' } },
  ]);
}

export function renderRetailSetup(target, ctx) {
  renderRows(target, ctx, 'Retail business setup', [
    { type: 'toggle', key: 'credit_note', icon: 'file-minus', title: 'Credit note',
      desc: 'Issued to indicate a return of incorrect or damaged products.' },
    { type: 'toggle', key: 'embedded_barcodes', icon: 'scan-barcode', title: 'Embedded barcodes',
      desc: 'Allow to scan barcodes with embedded weight or price.', button: { label: 'Set up', section: 'embedded-barcodes' } },
  ]);
}

export function renderRestaurantSetup(target, ctx) {
  renderRows(target, ctx, 'Restaurant & kitchen setup', [
    { type: 'action', icon: 'git-fork', title: 'KOT / BOT groups', desc: 'Choose which products print to the kitchen (KOT) or bar (BOT).',
      button: { label: 'Manage', section: 'kot-groups' } },
    { type: 'toggle', key: 'kot_notes', icon: 'message-square-text', title: 'KOT notes',
      desc: 'Send orders to the kitchen with more specific details.', button: { label: 'Manage', section: 'kot-notes' } },
    { type: 'toggle', key: 'order_types', icon: 'concierge-bell', title: 'Order types',
      desc: 'Maintain multiple order types like dining, delivery, take away.', button: { label: 'Manage', section: 'order-types' } },
    { type: 'toggle', key: 'service_areas', icon: 'layout-grid', title: 'Service areas',
      desc: 'Predefined table numbers, room names, or other service options facilitate easier order tracking and delivery.',
      button: { label: 'Manage', section: 'service-areas' } },
  ]);
}

export function renderBusinessSettings(target, ctx) {
  renderRows(target, ctx, 'Business settings', [
    { type: 'action', icon: 'receipt', title: 'Design receipt', desc: 'Logos, header and footer, items, totals and e-receipt format for printed receipts and receipt emails.',
      button: { label: 'Set up', section: 'design-receipt' } },
    { type: 'action', icon: 'qr-code', title: 'Print QR code in receipt', desc: 'Add a QR code to printed receipts.',
      button: { label: 'Set up', section: 'qr-receipt' } },
    { type: 'action', icon: 'cog', title: 'Software setup', desc: 'Download and set up the POS software.',
      button: { label: 'Set up', section: 'software-setup' } },
    { type: 'toggle', key: 'email_notifications', icon: 'bell', title: 'Email notification settings',
      desc: 'Receive alerts for events like daily sales summary, user login/log out.',
      button: { label: 'Set up', section: 'email-notifications' } },
    { type: 'toggle', key: 'addon_apps', icon: 'puzzle', title: 'Addon apps',
      desc: "Enable addons as it's necessary to streamline the business processes.", button: { label: 'Set up', section: 'addon-apps' } },
  ]);
}

// ---------------------------------------------------------------------------
// Small lists: KOT groups, KOT notes, drawer reasons
// ---------------------------------------------------------------------------
async function renderSimpleCrud(target, ctx, cfg) {
  target.innerHTML = `
    <h2 class="st-card-title">${esc(cfg.title)}</h2>
    <div class="st-card-sub">${esc(cfg.desc)}</div>
    <div class="st-toolbar" style="padding-top:14px;">
      <div>${ctx.canManage ? `<button class="btn btn-primary" id="st-add">${esc(cfg.addLabel)}</button>` : ''}</div>
    </div>
    <div class="table-wrap" id="st-list"></div>`;

  async function load() {
    const list = target.querySelector('#st-list');
    list.innerHTML = '<div class="st-empty">Loading...</div>';
    const { data, error } = await supabase.from(cfg.table).select('*').eq('shop_id', globalState.activeShopId).order('created_at');
    if (error) {
      list.innerHTML = `<div class="st-empty text-danger">${esc(error.message)}<br>Run the 20261130 migration in Supabase first.</div>`;
      return;
    }
    if (!data.length) { list.innerHTML = `<div class="st-empty">${esc(cfg.emptyText)}</div>`; return; }
    list.innerHTML = `
      <table class="st-table">
        <thead><tr>${cfg.columns.map((c) => `<th>${c.label}</th>`).join('')}<th></th></tr></thead>
        <tbody>
          ${data.map((row) => `<tr>${cfg.columns.map((c) => `<td>${c.render(row)}</td>`).join('')}
            <td>${ctx.canManage ? `<button class="btn btn-outline btn-sm" data-edit="${row.id}">Edit</button>
                 <button class="btn btn-outline btn-sm text-danger" data-del="${row.id}">Delete</button>` : ''}</td></tr>`).join('')}
        </tbody>
      </table>`;
    list.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => openForm(data.find((r) => r.id === b.dataset.edit)); });
    list.querySelectorAll('[data-del]').forEach((b) => {
      b.onclick = async () => {
        if (!window.confirm('Delete this item?')) return;
        const { error: delErr } = await supabase.from(cfg.table).delete().eq('id', b.dataset.del);
        if (delErr) return Toast.error(delErr.message);
        Toast.success('Deleted.');
        load();
      };
    });
  }

  function openForm(row) {
    const isEdit = !!row;
    Modal.open({
      title: isEdit ? `Edit ${cfg.noun}` : cfg.addLabel,
      content: `<form id="form-simple">
        ${cfg.fields.map((f) => `
          <div class="form-group"><label>${f.label}</label>
            ${f.type === 'select'
              ? `<select name="${f.name}">${f.options.map(([v, l]) => `<option value="${v}" ${row?.[f.name] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`
              : `<input type="text" name="${f.name}" required maxlength="80" value="${esc(row?.[f.name] || '')}" placeholder="${esc(f.placeholder || '')}" />`}
          </div>`).join('')}
        <button type="submit" class="btn btn-primary btn-block">${isEdit ? 'Save' : 'Add'}</button></form>`,
      onSubmit: async (fd) => {
        const payload = {};
        cfg.fields.forEach((f) => { payload[f.name] = String(fd[f.name] ?? '').trim(); });
        if (cfg.fields.some((f) => f.type !== 'select' && !payload[f.name])) return false;
        const { error } = isEdit
          ? await supabase.from(cfg.table).update(payload).eq('id', row.id)
          : await supabase.from(cfg.table).insert([{ ...payload, shop_id: globalState.activeShopId }]);
        if (error) { Toast.error(error.message); return false; }
        Toast.success('Saved.');
        load();
      },
    });
  }

  const add = target.querySelector('#st-add');
  if (add) add.onclick = () => openForm(null);
  await load();
}

export function renderKotGroups(target, ctx) {
  return renderSimpleCrud(target, ctx, {
    title: 'KOT / BOT groups', noun: 'group', table: 'kot_groups', addLabel: 'Add group',
    desc: 'Groups decide where an order is printed: kitchen (KOT) or bar (BOT).',
    emptyText: 'No groups yet. Add one, for example "Kitchen" or "Bar".',
    columns: [
      { label: 'Group', render: (r) => `<strong>${esc(r.name)}</strong>` },
      { label: 'Prints to', render: (r) => (r.group_type === 'bar' ? 'Bar (BOT)' : 'Kitchen (KOT)') },
    ],
    fields: [
      { name: 'name', label: 'Group name', placeholder: 'e.g. Grill' },
      { name: 'group_type', label: 'Prints to', type: 'select', options: [['kitchen', 'Kitchen (KOT)'], ['bar', 'Bar (BOT)']] },
    ],
  });
}

export function renderKotNotes(target, ctx) {
  return renderSimpleCrud(target, ctx, {
    title: 'KOT notes', noun: 'note', table: 'kot_notes', addLabel: 'Add note',
    desc: 'Quick notes the cashier can attach to an item sent to the kitchen.',
    emptyText: 'No notes yet. Add ones like "No onions" or "Well done".',
    columns: [{ label: 'Note', render: (r) => esc(r.note) }],
    fields: [{ name: 'note', label: 'Note', placeholder: 'e.g. No onions' }],
  });
}

export function renderDrawerReasons(target, ctx) {
  return renderSimpleCrud(target, ctx, {
    title: 'Cash drawer reasons', noun: 'reason', table: 'drawer_reasons', addLabel: 'Add reason',
    desc: 'Reasons the cashier can pick when putting cash in or taking cash out of the drawer during a shift.',
    emptyText: 'No reasons yet. Add ones like "Change float" or "Supplier payment".',
    columns: [
      { label: 'Reason', render: (r) => `<strong>${esc(r.reason)}</strong>` },
      { label: 'Used for', render: (r) => ({ in: 'Cash in', out: 'Cash out', both: 'Cash in and out' }[r.direction] || '-') },
    ],
    fields: [
      { name: 'reason', label: 'Reason', placeholder: 'e.g. Change float' },
      { name: 'direction', label: 'Used for', type: 'select', options: [['both', 'Cash in and out'], ['in', 'Cash in'], ['out', 'Cash out']] },
    ],
  });
}

// ---------------------------------------------------------------------------
// Embedded barcodes (weight / price inside the barcode)
// ---------------------------------------------------------------------------
export function renderEmbeddedBarcodes(target, ctx) {
  const cfg = { prefix: '20', item_length: 5, value_type: 'weight', value_length: 5, decimals: 3, ...(globalState.features?.embedded_barcodes_config || {}) };
  const total = () => String(cfg.prefix).length + cfg.item_length + cfg.value_length + 1;

  target.innerHTML = `
    <h2 class="st-card-title">Embedded barcodes</h2>
    <div class="st-card-sub">Scales and label printers print a barcode that carries the weight or the price. Describe how yours is laid out.</div>
    <form class="st-form" id="form-embedded">
      <div class="form-group"><label>Barcode starts with (prefix)</label><input type="text" name="prefix" maxlength="4" inputmode="numeric" value="${esc(cfg.prefix)}" /></div>
      <div class="form-group"><label>Digits that identify the item</label><input type="number" name="item_length" min="3" max="8" value="${cfg.item_length}" /></div>
      <div class="form-group"><label>The barcode carries</label>
        <select name="value_type"><option value="weight" ${cfg.value_type === 'weight' ? 'selected' : ''}>Weight</option><option value="price" ${cfg.value_type === 'price' ? 'selected' : ''}>Price</option></select></div>
      <div class="form-group"><label>Digits of the weight / price</label><input type="number" name="value_length" min="3" max="7" value="${cfg.value_length}" /></div>
      <div class="form-group"><label>Decimal places in that number</label><input type="number" name="decimals" min="0" max="4" value="${cfg.decimals}" /></div>
      <p class="hint text-note" id="emb-total"></p>
      <div class="st-form-actions"><button type="submit" class="btn btn-primary">Save</button></div>
    </form>`;
  if (!ctx.canManage) target.classList.add('st-readonly');

  const form = target.querySelector('#form-embedded');
  const refresh = () => {
    const v = (n) => form.elements[n].value;
    cfg.prefix = v('prefix').replace(/\D/g, ''); cfg.item_length = +v('item_length') || 5; cfg.value_length = +v('value_length') || 5;
    target.querySelector('#emb-total').textContent = `Total length: ${total()} digits (including 1 check digit), for example ${cfg.prefix}${'1'.repeat(cfg.item_length)}${'0'.repeat(cfg.value_length)}0.`;
  };
  form.oninput = refresh;
  refresh();
  form.onsubmit = async (e) => {
    e.preventDefault();
    refresh();
    const config = { prefix: cfg.prefix, item_length: cfg.item_length, value_type: form.elements.value_type.value,
      value_length: cfg.value_length, decimals: +form.elements.decimals.value || 0 };
    if (!config.prefix) return Toast.error('Enter the prefix digits.');
    const { ok, error } = await saveFeatures({ embedded_barcodes_config: config });
    if (!ok) return Toast.error(error.message);
    Toast.success('Embedded barcode layout saved.');
  };
}

// ---------------------------------------------------------------------------
// Billing & subscriptions (screen title: Subscriptions)
// ---------------------------------------------------------------------------
export function renderSubscriptions(target, ctx, settingsRow) {
  const expiry = settingsRow?.subscription_expires_at || settingsRow?.subscription_end_date || settingsRow?.trial_ends_at;
  const expiryText = expiry ? new Date(expiry).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) : 'Not set';

  target.innerHTML = `
    <div class="row-between">
      <h2 class="st-card-title">Subscriptions</h2>
      <button type="button" class="st-link" id="btn-sub-more" style="margin-right:32px; font-weight:700; letter-spacing:0.04em; color:var(--teal-600); background:none; border:none; cursor:pointer;">MORE</button>
    </div>
    <div class="st-row" style="border-top:none;">
      <div class="st-row-icon"><i data-lucide="tablet-smartphone"></i></div>
      <div class="st-row-body" style="max-width:520px;">
        <div class="st-row-title">Terminals</div>
        <div class="st-row-desc">Manage employees, create users, manage access rights, login alerts and sales by employee. Manage inventory, create purchase orders, goods received notes, view inventory history reports and more.</div>
      </div>
      <div class="st-row-body" style="flex:0 0 220px;">
        <div class="st-row-desc">Subscription expiration date:<br><strong style="color:var(--text-main);">${esc(expiryText)}</strong></div>
      </div>
    </div>
    <div style="height:14px;"></div>`;
  target.querySelector('#btn-sub-more').onclick = () => ctx.go('billing-plans');
  if (window.lucide) window.lucide.createIcons({ root: target });
}

export function renderPaymentMethod(target, ctx) {
  target.innerHTML = `
    <h2 class="st-card-title">Payment method</h2>
    <div class="st-row" style="border-top:none; align-items:center;">
      <div class="st-row-icon"><i data-lucide="credit-card"></i></div>
      <div class="st-row-body"><div class="st-row-title" style="margin:0;">No card currently on file</div></div>
      <button type="button" class="st-link" id="btn-add-pm" style="font-weight:700; letter-spacing:0.04em; color:var(--teal-600); background:none; border:none; cursor:pointer;">ADD PAYMENT METHOD</button>
    </div>
    <div class="st-row" style="align-items:center;">
      <div class="st-row-icon"></div>
      <div class="st-row-body"><div class="st-row-desc" style="color:var(--text-main);">Edit your business name, add a billing contact or other information you want to include on your invoices.</div></div>
      <button type="button" class="st-link" id="btn-add-bd" style="font-weight:700; letter-spacing:0.04em; color:var(--teal-600); background:none; border:none; cursor:pointer;">ADD BILLING DETAILS</button>
    </div>`;
  const soon = () => Toast.info('Card payments are not connected yet. Contact billing to arrange payment.');
  target.querySelector('#btn-add-pm').onclick = soon;
  target.querySelector('#btn-add-bd').onclick = soon;
  if (window.lucide) window.lucide.createIcons({ root: target });
}
