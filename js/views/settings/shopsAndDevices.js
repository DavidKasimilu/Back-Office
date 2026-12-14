import { supabase } from '../../supabaseClient.js';
import { globalState } from '../../state.js';
import { Modal } from '../../components/Modal.js';
import { Toast } from '../../components/Toast.js';
import { scoped } from '../../tenant.js';
import { MAX_POS_NAME } from '../../components/terminals.js';
import { kebabHtml, bindKebabs } from '../../components/Kebab.js';
import { createPager } from '../../components/Pager.js';

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PLATFORMS = { android: 'Android', ios: 'iOS', windows: 'Windows', web: 'Web' };

function timeAgo(ts) {
  if (!ts) return 'Never';
  const min = Math.round((Date.now() - new Date(ts).getTime()) / 60000);
  if (min < 2) return 'Online now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.round(min / 60)} h ago`;
  return new Date(ts).toLocaleDateString();
}

// =========================================================================
// 1. SHOPS
// =========================================================================
export async function renderShopsPane(target, ctx) {
  target.innerHTML = `
    <div class="st-toolbar">
      <div>${ctx.canManage ? '<button class="btn btn-primary" id="btn-add-shop">Add shop</button>' : ''}</div>
      <div class="st-tools">
        <input type="search" id="shop-search" placeholder="Search" class="hidden" />
        <button type="button" class="toolbar-icon-btn" id="shop-search-toggle" title="Search"><i data-lucide="search"></i></button>
        <button type="button" class="toolbar-icon-btn" id="shop-refresh" title="Refresh"><i data-lucide="refresh-cw"></i></button>
      </div>
    </div>
    <div class="table-wrap" id="shops-table"></div>
    <div class="st-pager" id="shops-pager"></div>`;
  if (window.lucide) window.lucide.createIcons({ root: target });

  const pager = createPager(target.querySelector('#shops-pager'), { onChange: () => render() });
  let shops = [];
  let counts = {};
  let search = '';
  let unbind = () => {};

  async function load() {
    const holder = target.querySelector('#shops-table');
    holder.innerHTML = '<div class="st-empty">Loading shops...</div>';
    const [shopRes, termRes] = await Promise.all([
      supabase.from('shops').select('*').order('created_at'),
      supabase.from('pos_terminals').select('id, shop_id').is('deleted_at', null),
    ]);
    if (shopRes.error) {
      holder.innerHTML = `<div class="st-empty text-danger">${esc(shopRes.error.message)}</div>`;
      return;
    }
    shops = shopRes.data || [];
    counts = {};
    (termRes.data || []).forEach((t) => { counts[t.shop_id] = (counts[t.shop_id] || 0) + 1; });
    render();
  }

  function render() {
    unbind();
    const holder = target.querySelector('#shops-table');
    const matches = shops.filter((s) => !search || `${s.name} ${s.address || ''} ${s.branch_code || ''}`.toLowerCase().includes(search));
    const items = pager.slice(matches);
    if (!items.length) { holder.innerHTML = '<div class="st-empty">No shops found.</div>'; return; }

    holder.innerHTML = `
      <table class="st-table">
        <thead><tr><th>Shop name</th><th>Address</th><th>No. of POS devices</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${items.map((s) => {
            const active = s.is_active !== false;
            const isCurrent = globalState.activeShopId === s.id;
            const menu = [
              ...(ctx.canManage ? [{ act: 'edit', icon: 'pencil', label: 'Edit shop' }] : []),
              ...(!isCurrent ? [{ act: 'switch', icon: 'repeat', label: 'Work in this shop' }] : []),
              { act: 'devices', icon: 'smartphone', label: 'POS devices' },
            ];
            return `<tr>
              <td><strong>${esc(s.name)}</strong>${isCurrent ? ' <span class="badge badge-teal" style="margin-left:6px;">ACTIVE</span>' : ''}
                  ${s.branch_code ? `<span class="st-subtext">${esc(s.branch_code)}</span>` : ''}</td>
              <td class="muted">${esc(s.address || '')}</td>
              <td>${counts[s.id] || 0}</td>
              <td><span class="st-status ${active ? 'on' : 'off'}">${active ? 'Active' : 'Inactive'}</span></td>
              <td>${kebabHtml(s.id, menu)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
    if (window.lucide) window.lucide.createIcons({ root: holder });

    unbind = bindKebabs(holder, (act, id) => {
      const shop = shops.find((s) => s.id === id);
      if (!shop) return;
      if (act === 'edit') openShopModal(shop, load, ctx);
      if (act === 'devices') ctx.go('pos-devices', { shop: shop.id });
      if (act === 'switch') {
        if (!globalState.setActiveShop(shop)) return Toast.error('You are not allowed to switch to that store.');
        document.querySelectorAll('[data-um-shop]').forEach((e) => { e.textContent = shop.name; });
        Toast.success(`Now working in: ${shop.name}`);
        ctx.onShopSwitched?.();
      }
    });
  }

  const add = target.querySelector('#btn-add-shop');
  if (add) add.onclick = () => openShopModal(null, load, ctx);
  target.querySelector('#shop-refresh').onclick = load;
  const searchEl = target.querySelector('#shop-search');
  target.querySelector('#shop-search-toggle').onclick = () => {
    searchEl.classList.toggle('hidden');
    if (!searchEl.classList.contains('hidden')) searchEl.focus();
    else { search = ''; searchEl.value = ''; pager.reset(); render(); }
  };
  searchEl.oninput = () => { search = searchEl.value.trim().toLowerCase(); pager.reset(); render(); };

  await load();
  return () => unbind();
}

function openShopModal(shop, onSaved, ctx) {
  const isEdit = !!shop;
  const opt = (name, list, cur) => list.map((v) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${v}</option>`).join('');
  Modal.open({
    title: isEdit ? `Edit shop: ${esc(shop.name)}` : 'Add shop',
    content: `
      <form id="form-shop-save">
        <div class="form-group"><label>Shop name</label>
          <input type="text" name="name" required value="${esc(shop?.name || '')}" placeholder="e.g. Main outlet" /></div>
        <div class="form-group"><label>Branch code</label>
          <input type="text" name="branch_code" required value="${esc(shop?.branch_code || '')}" placeholder="BRN-01" /></div>
        <div class="form-row row">
          <div class="form-group grow"><label>Country</label>
            <select name="country">${opt('country', ['Kenya', 'Tanzania', 'Uganda', 'Rwanda', 'Nigeria', 'South Africa', 'Other'], shop?.country || 'Kenya')}</select></div>
          <div class="form-group grow"><label>Currency</label>
            <select name="currency">${opt('currency', ['KES', 'TZS', 'UGX', 'RWF', 'NGN', 'ZAR', 'USD'], shop?.currency || 'KES')}</select></div>
        </div>
        <div class="form-group"><label>Phone</label><input type="text" name="phone" value="${esc(shop?.phone || '')}" placeholder="+254 7..." /></div>
        <div class="form-group"><label>Address</label><input type="text" name="address" value="${esc(shop?.address || '')}" placeholder="Town, street" /></div>
        <button type="submit" class="btn btn-primary btn-block">${isEdit ? 'Save changes' : 'Create shop'}</button>
      </form>`,
    onSubmit: async (formData) => {
      const { error } = isEdit
        ? await supabase.from('shops').update(formData).eq('id', shop.id)
        : await supabase.from('shops').insert([formData]);
      if (error) { Toast.error(error.message); return false; }
      if (isEdit && shop.id === globalState.activeShopId) globalState.updateActiveShop(formData);
      Toast.success(isEdit ? 'Shop updated.' : 'Shop added.');
      await onSaved();
    },
  });
}

// =========================================================================
// 2. POS DEVICES
//    A POS is registered here and gets a POS key. The mobile app links itself with that key, and
//    (next phase) can rename itself, which shows up here and in the activity log.
// =========================================================================
export async function renderPosDevicesPane(target, ctx, preset = {}) {
  let shops = [];
  let terminals = [];
  let shopFilter = preset.shop || '';
  let search = '';
  let unbind = () => {};
  let channel = null;
  let reloadTimer = null;

  target.innerHTML = `
    <div class="st-toolbar">
      <div>${ctx.canManage ? '<button class="btn btn-primary" id="btn-add-pos">Add POS</button>' : ''}</div>
      <div class="st-tools">
        <div><label>Shop</label><select id="pos-shop-filter"><option value="">All</option></select></div>
        <input type="search" id="pos-search" placeholder="Search" class="hidden" />
        <button type="button" class="toolbar-icon-btn" id="pos-search-toggle" title="Search"><i data-lucide="search"></i></button>
        <button type="button" class="toolbar-icon-btn" id="pos-activity" title="Activity log"><i data-lucide="history"></i></button>
        <button type="button" class="toolbar-icon-btn" id="pos-refresh" title="Refresh"><i data-lucide="refresh-cw"></i></button>
      </div>
    </div>
    <div class="table-wrap" id="pos-table"></div>
    <div class="st-pager" id="pos-pager"></div>`;
  if (window.lucide) window.lucide.createIcons({ root: target });

  const filterEl = target.querySelector('#pos-shop-filter');
  const pager = createPager(target.querySelector('#pos-pager'), { onChange: () => render() });

  async function load() {
    const holder = target.querySelector('#pos-table');
    if (!terminals.length) holder.innerHTML = '<div class="st-empty">Loading POS devices...</div>';
    const [shopRes, termRes] = await Promise.all([
      supabase.from('shops').select('id, name').order('name'),
      supabase.from('pos_terminals').select('*').is('deleted_at', null).order('created_at'),
    ]);
    shops = shopRes.data || [];
    if (termRes.error) {
      holder.innerHTML = `<div class="st-empty text-danger">${esc(termRes.error.message)}<br>Run the 20261130 migration in Supabase first.</div>`;
      return;
    }
    terminals = termRes.data || [];
    filterEl.innerHTML = '<option value="">All</option>' + shops.map((s) => `<option value="${s.id}" ${s.id === shopFilter ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
    render();
  }

  const shopName = (id) => shops.find((s) => s.id === id)?.name || '-';

  function render() {
    unbind();
    const holder = target.querySelector('#pos-table');
    const matches = terminals.filter((t) =>
      (!shopFilter || t.shop_id === shopFilter) &&
      (!search || `${t.name} ${t.pos_key} ${shopName(t.shop_id)}`.toLowerCase().includes(search)));
    const items = pager.slice(matches);

    if (!items.length) {
      holder.innerHTML = `<div class="st-empty">${terminals.length ? 'No POS devices match.' : 'No POS devices yet. Add a POS, then enter its key in the POS app.'}</div>`;
      return;
    }

    holder.innerHTML = `
      <table class="st-table">
        <thead><tr><th>Shop name</th><th>POS name</th><th>POS key</th><th>Platform</th><th>Status</th><th>Last seen</th><th>Actions</th></tr></thead>
        <tbody>
          ${items.map((t) => {
            const linked = !!t.device_fingerprint;
            const menu = [
              ...(ctx.canManage ? [
                { act: 'edit', icon: 'pencil', label: 'Edit' },
                { act: 'toggle', icon: t.is_active ? 'ban' : 'circle-check', label: t.is_active ? 'Deactivate' : 'Activate' },
              ] : []),
              { act: 'key', icon: 'key-round', label: 'Show POS key' },
              { act: 'log', icon: 'history', label: 'Activity' },
              ...(ctx.canManage ? [
                '-',
                ...(linked ? [{ act: 'unlink', icon: 'unlink', label: 'Unlink device' }] : []),
                { act: 'regen', icon: 'refresh-cw', label: 'New POS key' },
                { act: 'delete', icon: 'trash-2', label: 'Delete', danger: true },
              ] : []),
            ];
            return `<tr>
              <td class="muted">${esc(shopName(t.shop_id))}</td>
              <td><strong>${esc(t.name)}</strong>
                  <span class="st-subtext">${linked
                    ? `Linked${t.name_source === 'device' ? ' &middot; named on the device' : ''}${t.app_version ? ` &middot; v${esc(t.app_version)}` : ''}`
                    : '<span style="color:var(--color-warning);">Waiting for the device to enter the key</span>'}</span></td>
              <td><span class="st-key"><code>${esc(t.pos_key)}</code>
                  <button type="button" class="st-copy" data-copy="${esc(t.pos_key)}" title="Copy key"><i data-lucide="copy"></i></button></span></td>
              <td>${esc(PLATFORMS[t.platform] || t.platform)}</td>
              <td><span class="st-status ${t.is_active ? 'on' : 'off'}">${t.is_active ? 'Active' : 'Inactive'}</span></td>
              <td class="muted">${linked ? timeAgo(t.last_seen_at) : '-'}</td>
              <td>${kebabHtml(t.id, menu)}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>`;
    if (window.lucide) window.lucide.createIcons({ root: holder });

    holder.querySelectorAll('[data-copy]').forEach((b) => {
      b.onclick = () => copyText(b.dataset.copy);
    });
    unbind = bindKebabs(holder, (act, id) => {
      const t = terminals.find((x) => x.id === id);
      if (!t) return;
      if (act === 'edit') openTerminalModal(t);
      if (act === 'toggle') setActive(t);
      if (act === 'key') showKeyDialog(t);
      if (act === 'log') openActivity(t);
      if (act === 'unlink') unlink(t);
      if (act === 'regen') regenerateKey(t);
      if (act === 'delete') removeTerminal(t);
    });
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); Toast.success('Copied.'); }
    catch (e) { Toast.error('Could not copy. Select the text and copy it.'); }
  }

  // ---- add / edit -----------------------------------------------------------
  function openTerminalModal(t) {
    const isEdit = !!t;
    const defaultShop = t?.shop_id || shopFilter || globalState.activeShopId || shops[0]?.id;
    Modal.open({
      title: isEdit ? `Edit POS: ${esc(t.name)}` : 'Add POS',
      content: `
        <form id="form-pos">
          <div class="form-group"><label>POS name (max ${MAX_POS_NAME} characters)</label>
            <input type="text" name="name" required maxlength="${MAX_POS_NAME}" value="${esc(t?.name || '')}" placeholder="e.g. POS 01" /></div>
          <div class="form-group"><label>Shop</label>
            <select name="shop_id">${shops.map((s) => `<option value="${s.id}" ${s.id === defaultShop ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
          <div class="form-group"><label>Platform</label>
            <select name="platform">${Object.entries(PLATFORMS).map(([v, l]) => `<option value="${v}" ${(t?.platform || 'android') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          ${isEdit && t.device_fingerprint ? '<p class="hint" style="font-size:0.78rem; color:var(--text-muted);">The POS app can also rename this device from its own settings. The newest name wins and both changes are logged.</p>' : ''}
          <button type="submit" class="btn btn-primary btn-block">${isEdit ? 'Save' : 'Add POS'}</button>
        </form>`,
      onSubmit: async (fd) => {
        const name = String(fd.name || '').trim();
        if (!name) return false;
        if (name.length > MAX_POS_NAME && name !== t?.name) { Toast.error(`Use ${MAX_POS_NAME} characters or fewer.`); return false; }
        if (isEdit) {
          const patch = { name, shop_id: fd.shop_id, platform: fd.platform };
          if (name !== t.name) patch.name_source = 'backoffice';
          const { error } = await supabase.from('pos_terminals').update(patch).eq('id', t.id);
          if (error) { Toast.error(friendly(error)); return false; }
          Toast.success('POS updated.');
          await load();
        } else {
          const { data, error } = await supabase.from('pos_terminals')
            .insert([{ name, shop_id: fd.shop_id, platform: fd.platform, created_by: globalState.user?.id }])
            .select('*').single();
          if (error) { Toast.error(friendly(error)); return false; }
          await load();
          showKeyDialog(data, true);
          return false; // the key dialog replaced this one
        }
      },
    });
  }

  const friendly = (e) =>
    e.code === '23505' ? 'A POS with this name already exists in that shop.' : e.message || 'Something went wrong.';

  function showKeyDialog(t, justCreated = false) {
    Modal.open({
      title: justCreated ? 'POS added' : `POS key: ${esc(t.name)}`,
      content: `
        <p style="font-size:0.875rem; color:var(--text-muted);">Open the QuickSell POS app on the device, go to <strong>Settings &gt; Register this device</strong> and enter this key.</p>
        <div class="st-keybox"><strong>${esc(t.pos_key)}</strong></div>
        <p style="font-size:0.78rem; color:var(--text-muted);">One key works on one device. You can rename the device later in the app and the new name appears here.</p>
        <div style="display:flex; gap:10px; margin-top:16px;">
          <button type="button" class="btn btn-primary grow" id="btn-copy-key">Copy key</button>
          <button type="button" class="btn btn-outline" id="btn-close-key">Done</button>
        </div>`,
    });
    setTimeout(() => {
      const c = document.getElementById('btn-copy-key');
      const d = document.getElementById('btn-close-key');
      if (c) c.onclick = () => copyText(t.pos_key);
      if (d) d.onclick = () => Modal.close();
    }, 30);
  }

  // ---- row actions ----------------------------------------------------------
  async function setActive(t) {
    const next = !t.is_active;
    if (!next && !window.confirm(`Deactivate "${t.name}"? The device will not be able to sign in until you activate it again.`)) return;
    const { error } = await supabase.from('pos_terminals').update({ is_active: next }).eq('id', t.id);
    if (error) return Toast.error(friendly(error));
    Toast.success(next ? 'POS activated.' : 'POS deactivated.');
    load();
  }

  async function unlink(t) {
    if (!window.confirm(`Unlink the device from "${t.name}"? The POS key can then be entered on another device.`)) return;
    const { error } = await supabase.from('pos_terminals')
      .update({ device_fingerprint: null, device_name: null, linked_at: null }).eq('id', t.id);
    if (error) return Toast.error(friendly(error));
    Toast.success('Device unlinked.');
    load();
  }

  async function regenerateKey(t) {
    if (!window.confirm(`Create a new POS key for "${t.name}"? The old key stops working for new registrations.`)) return;
    for (let i = 0; i < 5; i += 1) {
      const key = 'QS' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
      const { data, error } = await supabase.from('pos_terminals').update({ pos_key: key }).eq('id', t.id).select('*').single();
      if (!error) { await load(); showKeyDialog(data); return; }
      if (error.code !== '23505') return Toast.error(friendly(error));
    }
    Toast.error('Could not create a new key. Try again.');
  }

  async function removeTerminal(t) {
    if (!window.confirm(`Delete "${t.name}"? Its POS key stops working. The history stays in the activity log.`)) return;
    const { error } = await supabase.from('pos_terminals').update({ deleted_at: new Date().toISOString(), device_fingerprint: null }).eq('id', t.id);
    if (error) return Toast.error(friendly(error));
    Toast.success('POS deleted.');
    load();
  }

  // ---- activity log ---------------------------------------------------------
  const eventText = (e, name) => {
    const d = e.details || {};
    const who = e.actor_label || 'Someone';
    const pos = `"${esc(d.name || name || 'POS')}"`;
    switch (e.event_type) {
      case 'created': return `${esc(who)} added POS ${pos} (${esc(PLATFORMS[d.platform] || d.platform || '')})`;
      case 'renamed': return `POS renamed from "${esc(d.from)}" to "${esc(d.to)}" ${d.by === 'device' ? `on the device (signed in as ${esc(who)})` : `by ${esc(who)}`}`;
      case 'activated': return `${esc(who)} activated ${pos}`;
      case 'deactivated': return `${esc(who)} deactivated ${pos}`;
      case 'moved': return `${esc(who)} moved ${pos} to ${esc(shopName(d.to_shop))}`;
      case 'linked': return `Device linked to ${pos}${d.app_version ? ` (app v${esc(d.app_version)})` : ''}, signed in as ${esc(who)}`;
      case 'unlinked': return `${esc(who)} unlinked the device from ${pos}`;
      case 'key_regenerated': return `${esc(who)} created a new POS key for ${pos}`;
      case 'deleted': return `${esc(who)} deleted ${pos}`;
      default: return esc(e.event_type);
    }
  };

  async function openActivity(t) {
    Modal.open({ title: t ? `Activity: ${esc(t.name)}` : 'POS activity', content: '<div class="st-empty">Loading...</div>' });
    let q = supabase.from('pos_terminal_events').select('*').order('created_at', { ascending: false }).limit(100);
    if (t) q = q.eq('terminal_id', t.id);
    else if (shopFilter) q = q.eq('shop_id', shopFilter);
    const { data, error } = await q;
    const body = document.querySelector('#global-modal .modal-body-content');
    if (!body) return;
    if (error) { body.innerHTML = `<div class="st-empty text-danger">${esc(error.message)}</div>`; return; }
    if (!data.length) { body.innerHTML = '<div class="st-empty">No activity yet.</div>'; return; }
    const names = new Map(terminals.map((x) => [x.id, x.name]));
    body.innerHTML = `<div style="max-height:60vh; overflow-y:auto;">${data.map((e) =>
      `<div class="st-log-row"><time>${new Date(e.created_at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</time><span>${eventText(e, names.get(e.terminal_id))}</span></div>`).join('')}</div>`;
  }

  // ---- wiring ---------------------------------------------------------------
  const add = target.querySelector('#btn-add-pos');
  if (add) add.onclick = () => openTerminalModal(null);
  target.querySelector('#pos-refresh').onclick = load;
  target.querySelector('#pos-activity').onclick = () => openActivity(null);
  filterEl.onchange = () => { shopFilter = filterEl.value; pager.reset(); render(); };
  const searchEl = target.querySelector('#pos-search');
  target.querySelector('#pos-search-toggle').onclick = () => {
    searchEl.classList.toggle('hidden');
    if (!searchEl.classList.contains('hidden')) searchEl.focus();
    else { search = ''; searchEl.value = ''; pager.reset(); render(); }
  };
  searchEl.oninput = () => { search = searchEl.value.trim().toLowerCase(); pager.reset(); render(); };

  // a device linking or renaming itself shows up here without a refresh
  channel = supabase
    .channel(`pos_terminals_${Date.now()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'pos_terminals' }, () => {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(load, 400);
    })
    .subscribe();

  await load();
  return () => {
    unbind();
    clearTimeout(reloadTimer);
    if (channel) supabase.removeChannel(channel);
  };
}

// =========================================================================
// 3. PRINTERS (kept from the old POS devices page)
// =========================================================================
export async function renderPrintersPane(target, ctx) {
  target.innerHTML = `
    <h2 class="st-card-title">Printers</h2>
    <div class="st-card-sub">Thermal receipt printers connected to the POS.</div>
    <div class="st-toolbar" style="padding-top:14px;">
      <div>${ctx.canManage ? '<button class="btn btn-primary" id="btn-add-printer">Add printer</button>' : ''}</div>
    </div>
    <div class="table-wrap" id="printers-table"></div>`;

  async function load() {
    const holder = target.querySelector('#printers-table');
    const { data, error } = await scoped(supabase.from('pos_devices').select('*').order('created_at'));
    if (error) { holder.innerHTML = `<div class="st-empty text-danger">${esc(error.message)}</div>`; return; }
    if (!data.length) { holder.innerHTML = '<div class="st-empty">No printers added.</div>'; return; }
    holder.innerHTML = `
      <table class="st-table">
        <thead><tr><th>Printer</th><th>Code</th><th>Connection</th><th>Paper</th><th>IP / Host</th><th></th></tr></thead>
        <tbody>${data.map((d) => `<tr>
          <td><strong>${esc(d.device_name)}</strong></td><td><code>${esc(d.device_code)}</code></td>
          <td>${esc((d.printer_type || 'usb').toUpperCase())}</td><td>${d.paper_width || 80}mm</td><td class="muted">${esc(d.printer_ip || 'Local')}</td>
          <td>${ctx.canManage ? `<button class="btn btn-outline btn-sm" data-edit="${d.id}">Edit</button>` : ''}</td></tr>`).join('')}</tbody>
      </table>`;
    holder.querySelectorAll('[data-edit]').forEach((b) => {
      b.onclick = () => openPrinterModal(data.find((d) => d.id === b.dataset.edit), load);
    });
  }
  const add = target.querySelector('#btn-add-printer');
  if (add) add.onclick = () => openPrinterModal(null, load);
  await load();
}

function openPrinterModal(dev, onSaved) {
  const isEdit = !!dev;
  Modal.open({
    title: isEdit ? `Edit: ${esc(dev.device_name)}` : 'Add printer',
    content: `
      <form id="form-device-save">
        <div class="form-group"><label>Printer name</label>
          <input type="text" name="device_name" required value="${esc(dev?.device_name || '')}" placeholder="Counter 1 receipt printer" /></div>
        <div class="form-group"><label>Identifier code</label>
          <input type="text" name="device_code" required value="${esc(dev?.device_code || `PRN-${Date.now().toString().slice(-4)}`)}" /></div>
        <div class="form-row row">
          <div class="form-group grow"><label>Connection</label>
            <select name="printer_type">
              <option value="network" ${dev?.printer_type === 'network' ? 'selected' : ''}>Network (TCP/IP)</option>
              <option value="bluetooth" ${dev?.printer_type === 'bluetooth' ? 'selected' : ''}>Bluetooth</option>
              <option value="usb" ${dev?.printer_type === 'usb' ? 'selected' : ''}>USB</option>
            </select></div>
          <div class="form-group grow"><label>Paper width</label>
            <select name="paper_width"><option value="80" ${dev?.paper_width === 80 ? 'selected' : ''}>80mm</option><option value="58" ${dev?.paper_width === 58 ? 'selected' : ''}>58mm</option></select></div>
        </div>
        <div class="form-group"><label>Network IP address (optional)</label>
          <input type="text" name="printer_ip" value="${esc(dev?.printer_ip || '')}" placeholder="192.168.1.150" /></div>
        <button type="submit" class="btn btn-primary btn-block">${isEdit ? 'Update' : 'Save'}</button>
      </form>`,
    onSubmit: async (f) => {
      const payload = {
        shop_id: globalState.activeShopId, device_name: f.device_name, device_code: f.device_code,
        printer_type: f.printer_type, paper_width: parseInt(f.paper_width, 10), printer_ip: f.printer_ip || null,
      };
      const { error } = isEdit
        ? await supabase.from('pos_devices').update(payload).eq('id', dev.id)
        : await supabase.from('pos_devices').insert([payload]);
      if (error) { Toast.error(error.message); return false; }
      Toast.success('Printer saved.');
      await onSaved();
    },
  });
}
