import { plural } from '../components/plural.js';
import { confirmDialog } from '../components/Confirm.js';
import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';

export async function mount(container) {
  const currency = globalState.preferences?.currency || 'KES';
  let selectedGroupIds = new Set();
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="modifier-count-badge">0 groups</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-danger hidden" id="btn-batch-delete-mods">
          <i data-lucide="trash-2"></i> Delete selected (<span id="batch-mod-count">0</span>)
        </button>
        <button class="btn btn-primary" id="btn-add-mod-group">
          <i data-lucide="plus"></i> Add modifier group
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="modifiers-table-content"></div>
    </div>
  `;

  document.getElementById('btn-add-mod-group').onclick = () => openModifierGroupModal();
  
  const batchDelBtn = document.getElementById('btn-batch-delete-mods');
  batchDelBtn.onclick = () => batchDeleteModifierGroups();

  unsubs.push(
    globalState.subscribeKey('modifiers', () => fetchAndRenderModifiers())
  );

  async function fetchAndRenderModifiers() {
    const tableArea = document.getElementById('modifiers-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading modifier groups…`);

    let query = supabase
      .from('modifier_groups')
      .select('*, modifiers(*)')
      .order('name', { ascending: true });

    query = scoped(query);

    const { data: groups, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('modifier-count-badge');
    if (countBadge) countBadge.textContent = plural(groups?.length || 0, 'group');

    selectedGroupIds.clear();
    updateBatchDeleteButton();

    if (!groups || groups.length === 0) {
      tableArea.innerHTML = emptyState({ icon: 'layers', title: 'No modifier groups yet', text: 'Modifier groups let customers pick extras, sizes or toppings.' });
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }

    let rowsHtml = groups.map((g) => {
      const options = g.modifiers || [];
      const optionsHtml = options.length > 0
        ? options.map((m) => `
            <span class="chip">
              ${m.name} (+${Number(m.price_delta || m.price_impact || 0).toLocaleString()} ${currency})
              <i data-lucide="x" class="btn-del-opt chip-remove" data-opt-id="${m.id}" data-opt-name="${m.name}" title="Delete option"></i>
            </span>
          `).join('')
        : '<span class="text-note">No options added yet</span>';

      return `
        <tr data-group-id="${g.id}">
          <td class="col-check">
            <input type="checkbox" class="mod-select-chk" data-id="${g.id}" />
          </td>
          <td><strong>${g.name}</strong></td>
          <td><span class="badge badge-teal">${(g.selection_type || 'single').toUpperCase()}</span></td>
          <td><div class="chip-list">${optionsHtml}</div></td>
          <td class="text-right">
            <div class="row-actions">
              <button class="btn btn-outline btn-sm btn-add-opt" data-id="${g.id}" title="Add Option to Group">
                <i data-lucide="plus"></i> Option
              </button>
              <button aria-label="Delete Group" class="btn btn-outline btn-sm text-danger btn-del-group" data-id="${g.id}" title="Delete Group">
                <i data-lucide="trash-2"></i>
              </button>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    tableArea.innerHTML = `
      <table class="data-table">
        <thead>
          <tr>
            <th class="col-check">
              <input type="checkbox" id="chk-select-all-mods" />
            </th>
            <th>Group Name</th>
            <th>Selection Type</th>
            <th>Options / Surcharges</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;

    // Select All Checkbox
    const selectAllChk = document.getElementById('chk-select-all-mods');
    selectAllChk.onclick = (e) => {
      const chks = tableArea.querySelectorAll('.mod-select-chk');
      chks.forEach((chk) => {
        chk.checked = e.target.checked;
        if (e.target.checked) selectedGroupIds.add(chk.dataset.id);
        else selectedGroupIds.delete(chk.dataset.id);
      });
      updateBatchDeleteButton();
    };

    // Row Checkboxes
    tableArea.querySelectorAll('.mod-select-chk').forEach((chk) => {
      chk.onclick = (e) => {
        e.stopPropagation();
        if (chk.checked) selectedGroupIds.add(chk.dataset.id);
        else selectedGroupIds.delete(chk.dataset.id);
        updateBatchDeleteButton();
      };
    });

    // Add Option to Group
    tableArea.querySelectorAll('.btn-add-opt').forEach((btn) => {
      btn.onclick = () => {
        const group = groups.find((g) => g.id === btn.dataset.id);
        if (group) openModifierOptionModal(group);
      };
    });

    // Delete Single Option Badge
    tableArea.querySelectorAll('.btn-del-opt').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        deleteModifierOption(btn.dataset.optId, btn.dataset.optName);
      };
    });

    // Delete Group
    tableArea.querySelectorAll('.btn-del-group').forEach((btn) => {
      btn.onclick = () => {
        const group = groups.find((g) => g.id === btn.dataset.id);
        if (group) confirmDeleteModifierGroup(group);
      };
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  function updateBatchDeleteButton() {
    const btn = document.getElementById('btn-batch-delete-mods');
    const cnt = document.getElementById('batch-mod-count');
    if (!btn || !cnt) return;

    if (selectedGroupIds.size > 0) {
      cnt.textContent = selectedGroupIds.size;
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  // =========================================================================
  // Modals (Modifier Group & Option Creation)
  // =========================================================================
  function openModifierGroupModal() {
    Modal.open({
      title: 'Add modifier group',
      content: `
        <form class="stack" id="form-mod-group-save">
          <div class="form-group">
            <label>Group Name</label>
            <input type="text" name="name" required placeholder="e.g. Size, Temperature, Extra Toppings" />
          </div>
          <div class="form-group">
            <label>Selection Type</label>
            <select name="selection_type">
              <option value="single">Single Selection (Choose One)</option>
              <option value="multiple">Multiple Selection (Check All That Apply)</option>
            </select>
          </div>
          <button type="submit" class="btn btn-primary btn-block">Save</button>
        </form>
      `,
      onSubmit: async (fd) => {
        const { error } = await supabase.from('modifier_groups').insert([{
          shop_id: globalState.activeShopId,
          name: fd.name,
          selection_type: fd.selection_type,
        }]);

        if (error) {
          Toast.error(error.message);
        } else {
          Toast.success('Modifier group created.');
          await fetchAndRenderModifiers();
        }
      },
    });
  }

  function openModifierOptionModal(group) {
    Modal.open({
      title: `Add option to "${group.name}"`,
      content: `
        <form class="stack" id="form-mod-option-save">
          <div class="form-group">
            <label>Option Title</label>
            <input type="text" name="name" required placeholder="e.g. Large, Extra Cheese, Hot" />
          </div>
          <div class="form-group">
            <label>Price Surcharge / Impact (${currency})</label>
            <input type="number" step="0.01" name="price_delta" value="0.00" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block">Add option</button>
        </form>
      `,
      onSubmit: async (fd) => {
        const priceVal = parseFloat(fd.price_delta) || 0;
        const { error } = await supabase.from('modifiers').insert([{
          shop_id: globalState.activeShopId,
          group_id: group.id,
          name: fd.name,
          price_impact: priceVal,
          price_delta: priceVal,
          group_name: group.name,
        }]);

        if (error) {
          Toast.error(error.message);
        } else {
          Toast.success(`Option "${fd.name}" added.`);
          await fetchAndRenderModifiers();
        }
      },
    });
  }

  // =========================================================================
  // Delete Handlers
  // =========================================================================
  async function deleteModifierOption(optionId, optionName) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Delete option "${optionName}"?`, confirmLabel: 'Delete', danger: true }))) return;

    const { error } = await supabase.from('modifiers').delete().eq('id', optionId);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success('Option removed.');
      await fetchAndRenderModifiers();
    }
  }

  async function confirmDeleteModifierGroup(group) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete group "${group.name}" and all its options?`, confirmLabel: 'Delete', danger: true }))) return;

    // Delete options under group first
    await supabase.from('modifiers').delete().eq('group_id', group.id);
    const { error } = await supabase.from('modifier_groups').delete().eq('id', group.id);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`Modifier group "${group.name}" deleted.`);
      await fetchAndRenderModifiers();
    }
  }

  async function batchDeleteModifierGroups() {
    if (selectedGroupIds.size === 0) return;
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete ${selectedGroupIds.size} selected modifier groups?`, confirmLabel: 'Delete', danger: true }))) return;

    const idsToDel = Array.from(selectedGroupIds);

    await supabase.from('modifiers').delete().in('group_id', idsToDel);
    const { error } = await supabase.from('modifier_groups').delete().in('id', idsToDel);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`${idsToDel.length} modifier groups deleted.`);
      selectedGroupIds.clear();
      await fetchAndRenderModifiers();
    }
  }

  await fetchAndRenderModifiers();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}