import { confirmDialog } from '../components/Confirm.js';
import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';

export async function mount(container) {
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="productions-count-badge">0 batches</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-primary" id="btn-record-production">
          <i data-lucide="factory"></i> Record production
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="productions-table-content"></div>
    </div>
  `;

  document.getElementById('btn-record-production').onclick = () => openProductionModal();

  async function loadProductions() {
    const tableArea = document.getElementById('productions-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading productions…`);

    let query = supabase
      .from('productions')
      .select('*, products(name, barcode), profiles(full_name)')
      .order('production_date', { ascending: false });

    query = scoped(query);

    const { data: batches, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('productions-count-badge');
    if (countBadge) countBadge.textContent = `${batches?.length || 0} batches`;

    renderDataTable({
      targetId: 'productions-table-content',
      columns: [
        { label: 'Batch #', key: 'batch_number', render: (val) => `<strong>${val}</strong>` },
        { 
          label: 'Produced Product', 
          key: 'products', 
          render: (p) => `<strong>${p?.name || 'Finished Good'}</strong> <div class="sub-line">${p?.barcode || ''}</div>` 
        },
        { 
          label: 'Quantity Output', 
          key: 'quantity_produced', 
          render: (qty) => `<span class="badge badge-teal fw-bold">+${qty} units</span>` 
        },
        { label: 'Notes', key: 'notes', render: (n) => n || '-' },
        { label: 'Recorded By', key: 'profiles', render: (p) => p?.full_name || 'Staff' },
        { label: 'Production Date', key: 'production_date', render: (d) => new Date(d).toLocaleString() },
      ],
      data: batches || [],
      onAction: (action, id) => {
        if (action === 'delete') deleteProductionBatch(id);
      },
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // Delete Production Record
  async function deleteProductionBatch(batchId) {
    if (!(await confirmDialog({ title: 'Delete?', message: 'Are you sure you want to delete this production batch record? Note: Stock levels will not be reverted automatically.', confirmLabel: 'Delete', danger: true }))) return;

    const { error } = await supabase.from('productions').delete().eq('id', batchId);
    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success('Production batch log deleted.');
      await loadProductions();
    }
  }

  // Record production Modal
  async function openProductionModal() {
    let query = supabase.from('products').select('id, name, barcode').eq('is_active', true).is('deleted_at', null).order('name');
    query = scoped(query);

    const { data: products } = await query;

    if (!products || !products.length) {
      Toast.error('No finished goods / products found in the catalog.');
      return;
    }

    const productOpts = products.map((p) => `<option value="${p.id}">${p.name} (${p.barcode || 'No Code'})</option>`).join('');
    const batchNumber = `BAT-${new Date().toISOString().slice(0,10).replace(/-/g,'')}-${Math.floor(1000 + Math.random() * 9000)}`;

    Modal.open({
      title: 'Record production',
      content: `
        <form class="stack" id="form-create-production">
          <div class="form-group">
            <label>Batch Reference #</label>
            <input type="text" name="batch_number" value="${batchNumber}" readonly class="input-disabled" />
          </div>

          <div class="form-row row">
            <div class="form-group" style="flex:2;">
              <label>Select Produced Good</label>
              <select name="product_id" required>${productOpts}</select>
            </div>
            <div class="form-group grow">
              <label>Quantity Yield</label>
              <input type="number" step="0.01" min="0.01" name="quantity_produced" placeholder="e.g. 50" required />
            </div>
          </div>

          <div class="form-group">
            <label>Batch Notes / Manufacturing Remarks</label>
            <input type="text" name="notes" placeholder="e.g. Morning bakery production run" />
          </div>

          <button type="submit" class="btn btn-primary btn-block mt-2">Save</button>
        </form>
      `,
      onSubmit: async (fd) => {
        const prodId = fd.product_id;
        const qtyProduced = parseFloat(fd.quantity_produced) || 0;

        const batchPayload = {
          shop_id: globalState.activeShopId,
          batch_number: fd.batch_number,
          product_id: prodId,
          quantity_produced: qtyProduced,
          notes: fd.notes || null,
          created_by: globalState.user?.id,
          production_date: new Date().toISOString(),
          created_at: new Date().toISOString(),
        };

        // 1. Insert Production Record
        const { error: batchErr } = await supabase.from('productions').insert([batchPayload]);

        if (batchErr) {
          Toast.error(batchErr.message);
          return;
        }

        // 2. Increase Inventory Stock for Produced Finished Product
        const { data: inv } = await supabase
          .from('inventory')
          .select('id, quantity_on_hand')
          .eq('shop_id', globalState.activeShopId)
          .eq('product_id', prodId)
          .maybeSingle();

        if (inv) {
          const currentQty = Number(inv.quantity_on_hand || 0);
          await supabase
            .from('inventory')
            .update({ quantity_on_hand: currentQty + qtyProduced, updated_at: new Date().toISOString() })
            .eq('id', inv.id);
        } else {
          await supabase.from('inventory').insert([{
            shop_id: globalState.activeShopId,
            product_id: prodId,
            quantity_on_hand: qtyProduced,
            updated_at: new Date().toISOString(),
          }]);
        }

        Toast.success('Production batch saved and finished product stock increased.');
        await loadProductions();
      },
    });
  }

  await loadProductions();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}