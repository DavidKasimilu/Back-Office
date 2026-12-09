import { plural } from '../components/plural.js';
import { confirmDialog } from '../components/Confirm.js';
import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';

export async function mount(container) {
  let selectedUnitIds = new Set();
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="uom-count-badge">0 units</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-danger hidden" id="btn-batch-delete-uom">
          <i data-lucide="trash-2"></i> Delete selected (<span id="batch-uom-count">0</span>)
        </button>
        <button class="btn btn-primary" id="btn-add-uom">
          <i data-lucide="scale"></i> Add unit
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="uom-table-content"></div>
    </div>
  `;

  document.getElementById('btn-add-uom').onclick = () => openUOMModal();
  
  const batchDelBtn = document.getElementById('btn-batch-delete-uom');
  batchDelBtn.onclick = () => batchDeleteUOMs();

  unsubs.push(
    globalState.subscribeKey('measurement_units', () => fetchAndRenderUOMs())
  );

  async function fetchAndRenderUOMs() {
    const tableArea = document.getElementById('uom-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading measurements…`);

    let query = supabase
      .from('measurement_units')
      .select('*')
      .order('name', { ascending: true });

    query = scoped(query);

    const { data: uoms, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('uom-count-badge');
    if (countBadge) countBadge.textContent = plural(uoms?.length || 0, 'unit');

    selectedUnitIds.clear();
    updateBatchDeleteButton();

    if (!uoms || uoms.length === 0) {
      tableArea.innerHTML = emptyState({ icon: 'scale', title: 'No units yet', text: 'Add the units you sell in, such as kg, litre or piece.' });
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }

    let rowsHtml = uoms.map((u) => {
      return `
        <tr data-uom-id="${u.id}">
          <td class="col-check">
            <input type="checkbox" class="uom-select-chk" data-id="${u.id}" />
          </td>
          <td><strong>${u.name}</strong></td>
          <td><code>${u.short_code || '-'}</code></td>
          <td>
            <span class="badge ${u.is_active !== false ? 'badge-teal' : ''}">
              ${u.is_active !== false ? 'ACTIVE' : 'INACTIVE'}
            </span>
          </td>
          <td class="text-right">
            <div class="row-actions">
              <button aria-label="Edit Unit" class="btn btn-outline btn-sm btn-edit-uom" data-id="${u.id}" title="Edit Unit">
                <i data-lucide="edit-2"></i>
              </button>
              <button aria-label="Delete Unit" class="btn btn-outline btn-sm text-danger btn-del-uom" data-id="${u.id}" title="Delete Unit">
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
              <input type="checkbox" id="chk-select-all-uoms" />
            </th>
            <th>Unit Name</th>
            <th>Short Code / Symbol</th>
            <th>Status</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;

    // Select All Checkbox
    const selectAllChk = document.getElementById('chk-select-all-uoms');
    selectAllChk.onclick = (e) => {
      const chks = tableArea.querySelectorAll('.uom-select-chk');
      chks.forEach((chk) => {
        chk.checked = e.target.checked;
        if (e.target.checked) selectedUnitIds.add(chk.dataset.id);
        else selectedUnitIds.delete(chk.dataset.id);
      });
      updateBatchDeleteButton();
    };

    // Row Checkboxes
    tableArea.querySelectorAll('.uom-select-chk').forEach((chk) => {
      chk.onclick = (e) => {
        e.stopPropagation();
        if (chk.checked) selectedUnitIds.add(chk.dataset.id);
        else selectedUnitIds.delete(chk.dataset.id);
        updateBatchDeleteButton();
      };
    });

    // Edit Handler
    tableArea.querySelectorAll('.btn-edit-uom').forEach((btn) => {
      btn.onclick = () => {
        const uom = uoms.find((u) => u.id === btn.dataset.id);
        if (uom) openUOMModal(uom);
      };
    });

    // Delete Handler
    tableArea.querySelectorAll('.btn-del-uom').forEach((btn) => {
      btn.onclick = () => {
        const uom = uoms.find((u) => u.id === btn.dataset.id);
        if (uom) confirmDeleteUOM(uom);
      };
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  function updateBatchDeleteButton() {
    const btn = document.getElementById('btn-batch-delete-uom');
    const cnt = document.getElementById('batch-uom-count');
    if (!btn || !cnt) return;

    if (selectedUnitIds.size > 0) {
      cnt.textContent = selectedUnitIds.size;
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  // =========================================================================
  // Modal Handler (Create / Edit Unit)
  // =========================================================================
  function openUOMModal(uom = null) {
    const isEdit = !!uom;
    Modal.open({
      title: isEdit ? `Edit unit: ${uom.name}` : 'Add unit',
      content: `
        <form class="stack" id="form-uom-save">
          <div class="form-group">
            <label>Unit Full Name</label>
            <input type="text" name="name" required value="${uom?.name || ''}" placeholder="e.g. Kilogram, Litre, Pieces, Meter" />
          </div>
          <div class="form-group">
            <label>Short Code / Symbol</label>
            <input type="text" name="short_code" required value="${uom?.short_code || ''}" placeholder="e.g. kg, l, pcs, m" />
          </div>
          <button type="submit" class="btn btn-primary btn-block">Save</button>
        </form>
      `,
      onSubmit: async (fd) => {
        const payload = {
          shop_id: globalState.activeShopId,
          name: fd.name,
          short_code: fd.short_code,
          is_active: true,
        };

        const { error } = isEdit
          ? await supabase.from('measurement_units').update(payload).eq('id', uom.id)
          : await supabase.from('measurement_units').insert([payload]);

        if (error) {
          Toast.error(error.message);
        } else {
          Toast.success(`Unit ${isEdit ? 'updated' : 'saved'}.`);
          await fetchAndRenderUOMs();
        }
      },
    });
  }

  // =========================================================================
  // Delete Handlers
  // =========================================================================
  async function confirmDeleteUOM(uom) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete measurement unit "${uom.name}"?`, confirmLabel: 'Delete', danger: true }))) return;

    const { error } = await supabase.from('measurement_units').delete().eq('id', uom.id);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`Unit "${uom.name}" deleted.`);
      await fetchAndRenderUOMs();
    }
  }

  async function batchDeleteUOMs() {
    if (selectedUnitIds.size === 0) return;
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete ${selectedUnitIds.size} selected measurement units?`, confirmLabel: 'Delete', danger: true }))) return;

    const idsToDel = Array.from(selectedUnitIds);

    const { error } = await supabase.from('measurement_units').delete().in('id', idsToDel);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`${idsToDel.length} measurement units deleted.`);
      selectedUnitIds.clear();
      await fetchAndRenderUOMs();
    }
  }

  await fetchAndRenderUOMs();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}