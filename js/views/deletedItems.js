import { plural } from '../components/plural.js';
import { confirmDialog } from '../components/Confirm.js';
import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from '../components/Toast.js';

export async function mount(container) {
  let activeFilter = 'all'; // 'all' | 'product' | 'category'
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="deleted-count-badge">0 items</span>
        <div class="segmented" role="group" aria-label="Filter deleted items">
          <button class="seg active" data-filter="all">All</button>
          <button class="seg" data-filter="product">Products</button>
          <button class="seg" data-filter="category">Categories</button>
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
    const { data: items, error } = await supabase.rpc('get_deleted_items', {
      p_shop_id: shopId
    });

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    // Filter by tab if selected
    let filteredItems = items || [];
    if (activeFilter !== 'all') {
      filteredItems = filteredItems.filter((i) => i.item_type === activeFilter);
    }

    const countBadge = document.getElementById('deleted-count-badge');
    if (countBadge) countBadge.textContent = plural(filteredItems.length, 'item');

    if (filteredItems.length === 0) {
      tableArea.innerHTML = emptyState({ icon: 'trash-2', title: 'Nothing deleted', text: 'Deleted products and categories appear here, where you can restore them.' });
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }

    let rowsHtml = filteredItems.map((item) => {
      const typeBadge = item.item_type === 'product' 
        ? `<span class="badge badge-teal">PRODUCT</span>`
        : `<span class="badge badge-neutral">CATEGORY</span>`;

      const formattedDate = item.deleted_at 
        ? new Date(item.deleted_at).toLocaleString() 
        : 'Unknown';

      return `
        <tr data-item-id="${item.item_id}">
          <td><strong>${item.item_name}</strong></td>
          <td>${typeBadge}</td>
          <td><span class="text-note">${item.details || '-'}</span></td>
          <td class="cell-sm">${formattedDate}</td>
          <td class="cell-sm">${item.deleted_by_name || 'System'}</td>
          <td class="text-right">
            <button class="btn btn-primary btn-sm btn-restore-item" data-id="${item.item_id}" data-type="${item.item_type}" data-name="${item.item_name}">
              <i data-lucide="rotate-ccw"></i> Restore
            </button>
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

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  async function restoreItem(itemId, itemType, itemName) {
    if (!(await confirmDialog({ title: 'Restore?', message: `Are you sure you want to restore "${itemName}" back to active catalog?`, confirmLabel: 'Restore' }))) return;

    const { data: success, error } = await supabase.rpc('restore_deleted_item', {
      p_item_id: itemId,
      p_item_type: itemType
    });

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