import { plural } from '../components/plural.js';
import { confirmDialog } from '../components/Confirm.js';
import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';
import { hasRight, isAdmin } from '../components/permissions.js';

const BIN_DAYS = 30;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export async function mount(container) {
  let activeFilter = 'all'; // 'all' | 'product' | 'category' | 'employee'
  const canEmployees = hasRight('employees.manage');
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="deleted-count-badge">0 items</span>
        <div class="segmented" role="group" aria-label="Filter deleted items">
          <button class="seg active" data-filter="all">All</button>
          <button class="seg" data-filter="product">Products</button>
          <button class="seg" data-filter="category">Categories</button>
          ${canEmployees ? '<button class="seg" data-filter="employee">Employees</button>' : ''}
        </div>
      </div>
      <div class="page-bar-actions"></div>
    </div>

    <div class="chart-box table-card">
      <div id="deleted-table-content"></div>
    </div>
  `;

  // Bind filter buttons
  container.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.onclick = () => {
      container.querySelectorAll('[data-filter]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeFilter = btn.dataset.filter;
      fetchAndRenderDeletedItems();
    };
  });

  async function fetchAndRenderDeletedItems() {
    const tableArea = document.getElementById('deleted-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading deleted items…`);

    const shopId = globalState.activeShopId;
    if (!shopId) {
      tableArea.innerHTML = emptyState({ icon: 'inbox', title: `No active shop selected.` });
      return;
    }

    // Call Supabase RPC function to pull soft-deleted items across products and categories
    const { data: items, error } = activeFilter === 'employee'
      ? { data: [], error: null }
      : await supabase.rpc('get_deleted_items', { p_shop_id: shopId });

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    // Deleted employees (kept 30 days, then removed for good)
    let employees = [];
    if (canEmployees && (activeFilter === 'all' || activeFilter === 'employee')) {
      employees = await loadBinnedEmployees();
    }

    // Filter by tab if selected
    let filteredItems = items || [];
    if (activeFilter !== 'all' && activeFilter !== 'employee') {
      filteredItems = filteredItems.filter((i) => i.item_type === activeFilter);
    }
    filteredItems = [...filteredItems, ...employees];

    const countBadge = document.getElementById('deleted-count-badge');
    if (countBadge) countBadge.textContent = plural(filteredItems.length, 'item');

    if (filteredItems.length === 0) {
      tableArea.innerHTML = emptyState({ icon: 'trash-2', title: 'Nothing deleted', text: `Deleted products, categories${canEmployees ? ' and employees (kept for 30 days)' : ''} appear here, where you can restore them.` });
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }

    let rowsHtml = filteredItems.map((item) => {
      const typeBadge = item.item_type === 'product'
        ? `<span class="badge badge-teal">PRODUCT</span>`
        : item.item_type === 'employee' ? `<span class="badge badge-neutral">EMPLOYEE</span>`
        : `<span class="badge badge-neutral">CATEGORY</span>`;
      const isEmp = item.item_type === 'employee';
      const left = isEmp ? Math.max(0, Math.ceil((new Date(item.deleted_at).getTime() + BIN_DAYS * 86400000 - Date.now()) / 86400000)) : null;

      const formattedDate = item.deleted_at 
        ? new Date(item.deleted_at).toLocaleString() 
        : 'Unknown';

      return `
        <tr data-item-id="${item.item_id}">
          <td><strong>${esc(item.item_name)}</strong></td>
          <td>${typeBadge}</td>
          <td><span class="text-note">${esc(item.details || '-')}</span>${isEmp ? `<br><span class="bin-left ${left <= 3 ? 'soon' : ''}">${left} day${left === 1 ? '' : 's'} left</span>` : ''}</td>
          <td class="cell-sm">${formattedDate}</td>
          <td class="cell-sm">${esc(item.deleted_by_name || 'System')}</td>
          <td class="text-right">
            <button class="btn btn-primary btn-sm btn-restore-item" data-id="${item.item_id}" data-type="${item.item_type}" data-name="${esc(item.item_name)}">
              <i data-lucide="rotate-ccw"></i> Restore
            </button>
            ${isEmp && isAdmin() ? `<button class="btn btn-outline btn-sm text-danger btn-purge-emp" data-id="${item.item_id}" data-name="${esc(item.item_name)}" title="Delete forever" aria-label="Delete forever"><i data-lucide="trash-2"></i></button>` : ''}
          </td>
        </tr>
      `;
    }).join('');

    tableArea.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th>Item Name</th>
            <th>Type</th>
            <th>Details / SKU</th>
            <th>Deleted On</th>
            <th>Deleted By</th>
            <th class="text-right">Action</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;

    // Bind Restore buttons
    tableArea.querySelectorAll('.btn-restore-item').forEach((btn) => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        const type = btn.dataset.type;
        const name = btn.dataset.name;
        restoreItem(id, type, name);
      };
    });

    tableArea.querySelectorAll('.btn-purge-emp').forEach((btn) => {
      btn.onclick = () => purgeEmployee(btn.dataset.id, btn.dataset.name);
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // binned employees; expired ones (30+ days) are cleared first
  async function loadBinnedEmployees() {
    if (isAdmin()) {
      try { await supabase.functions.invoke('staff-admin', { body: { action: 'purge_expired' } }); } catch (e) { /* not deployed yet */ }
    }
    const { data, error } = await supabase.from('profiles')
      .select('id, full_name, email, role, deleted_at, deleted_by')
      .not('deleted_at', 'is', null).is('purged_at', null).order('deleted_at', { ascending: false });
    if (error) return [];
    const byIds = [...new Set((data || []).map((r) => r.deleted_by).filter(Boolean))];
    const names = new Map();
    if (byIds.length) {
      const { data: who } = await supabase.from('profiles').select('id, full_name, email').in('id', byIds);
      (who || []).forEach((w) => names.set(w.id, w.full_name || w.email));
    }
    return (data || []).map((r) => ({
      item_id: r.id, item_type: 'employee', item_name: r.full_name || r.email,
      details: [r.email && !/@noemail\.quicksell\.invalid$/i.test(r.email) ? r.email : '', r.role].filter(Boolean).join(' - '),
      deleted_at: r.deleted_at, deleted_by_name: names.get(r.deleted_by) || '',
    }));
  }

  async function purgeEmployee(id, name) {
    if (!(await confirmDialog({ title: 'Delete forever?', message: `Permanently delete "${name}"? This cannot be undone.`, confirmLabel: 'Delete forever', danger: true }))) return;
    const { data, error } = await supabase.functions.invoke('staff-admin', { body: { action: 'purge', id } });
    if (error || data?.error) Toast.error(data?.error || error.message || 'Could not delete the employee.');
    else { Toast.success(`"${name}" deleted permanently.`); await fetchAndRenderDeletedItems(); }
  }

  async function restoreItem(itemId, itemType, itemName) {
    if (!(await confirmDialog({ title: 'Restore?', message: `Are you sure you want to restore "${itemName}" back to active catalog?`, confirmLabel: 'Restore' }))) return;

    let error = null;
    if (itemType === 'employee') {
      const res = await supabase.functions.invoke('staff-admin', { body: { action: 'restore', id: itemId } });
      error = res.data?.error ? { message: res.data.error } : res.error;
    } else {
      ({ error } = await supabase.rpc('restore_deleted_item', { p_item_id: itemId, p_item_type: itemType }));
    }

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`"${itemName}" restored successfully.`);
      await fetchAndRenderDeletedItems();
    }
  }

  await fetchAndRenderDeletedItems();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}