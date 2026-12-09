import { errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';

export async function mount(container) {
  const currency = globalState.preferences.currency || 'KES';
  let activeTab = 'stock'; // 'stock' | 'assemblies'  (valuation + expiry live in Reports > Inventory)
  let unsubs = [];

  container.innerHTML = `
    <!-- Submenu Navigation Tabs -->
    <div class="tabs">
      <button class="tab active" data-inv-tab="stock">Available stock</button>
      <button class="tab" data-inv-tab="assemblies">Recipes (BOM)</button>
      <div class="tabs-actions" id="inv-action-container"></div>
    </div>

    <div class="chart-box flush">
      <div id="inv-table-content"></div>
    </div>
  `;

  // Bind tab switching
  container.querySelectorAll('[data-inv-tab]').forEach((btn) => {
    btn.onclick = () => {
      container.querySelectorAll('[data-inv-tab]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeTab = btn.dataset.invTab;
      loadActiveTab();
    };
  });

  // Reactive listener for live updates
  unsubs.push(
    globalState.subscribeKey('inventory', () => {
      if (activeTab === 'stock') {
        loadActiveTab();
      }
    })
  );

  async function loadActiveTab() {
    const actionArea = document.getElementById('inv-action-container');
    const tableArea = document.getElementById('inv-table-content');
    if (!actionArea || !tableArea) return;

    tableArea.innerHTML = loadingState(`Loading ${activeTab}…`);

    switch (activeTab) {
      case 'stock':
        actionArea.innerHTML = `
          <button class="btn btn-outline" id="btn-quick-adjust">
            <i data-lucide="sliders"></i> Adjust stock
          </button>
        `;
        document.getElementById('btn-quick-adjust').onclick = () => { window.location.hash = '#stock-adjustments?view=new'; };
        await renderStockTable(tableArea);
        break;



      case 'assemblies':
        actionArea.innerHTML = `
          <button class="btn btn-primary" id="btn-new-recipe">
            <i data-lucide="layers"></i> Add recipe
          </button>
        `;
        document.getElementById('btn-new-recipe').onclick = () => openRecipeBuilderModal();
        await renderBOMTable(tableArea);
        break;

    }

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // =========================================================================
  // 1. Available Stock Table
  // =========================================================================
  async function renderStockTable(target) {
    let query = supabase
      .from('inventory')
      .select('*, products(id, name, sku, barcode, retail_price, cost_price)')
      .order('quantity_on_hand');
    
    query = scoped(query);

    const { data, error } = await query;
    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    renderDataTable({
      targetId: 'inv-table-content',
      columns: [
        { label: 'Item Name', key: 'products', render: (p) => `<strong>${p?.name || 'Item'}</strong>` },
        { label: 'SKU / Code', key: 'products', render: (p) => `<code>${p?.sku || p?.barcode || '-'}</code>` },
        {
          label: 'Quantity On Hand',
          key: 'quantity_on_hand',
          render: (qty, row) => {
            const isLow = Number(qty) <= Number(row.min_stock_level);
            return `<span class="fw-bold ${isLow ? 'num-danger' : ''}">
              ${Number(qty).toLocaleString()} ${isLow ? '(Low)' : ''}
            </span>`;
          },
        },
        { label: 'Reorder Level', key: 'min_stock_level', render: (m) => Number(m || 0).toLocaleString() },
        { label: 'Unit Cost', key: 'products', render: (p) => `${Number(p?.cost_price || 0).toLocaleString()} ${currency}` },
        { label: 'Retail Price', key: 'products', render: (p) => `${Number(p?.retail_price || 0).toLocaleString()} ${currency}` },
        { label: 'Last Updated', key: 'updated_at', render: (v) => new Date(v).toLocaleDateString() },
      ],
      data: data || [],
      actionLabel: 'Adjust',
      onAction: () => { window.location.hash = '#stock-adjustments?view=new'; },
    });
  }

  // =========================================================================
  // 5. Recipe / BOM Assemblies
  // =========================================================================
  async function renderBOMTable(target) {
    const { data: boms, error } = await supabase
      .from('product_assemblies')
      .select('*, parent:products!product_assemblies_parent_product_id_fkey(name), raw:products!product_assemblies_raw_material_id_fkey(name)');

    if (error) {
      target.innerHTML = errorState(`${error.message}`);
      return;
    }

    renderDataTable({
      targetId: 'inv-table-content',
      showDefaultAction: false,
      columns: [
        { label: 'Finished Product (Sold)', key: 'parent', render: (p) => `<strong>${p?.name || 'Item'}</strong>` },
        { label: 'Raw Ingredient to Deduct', key: 'raw', render: (r) => r?.name || 'Raw Material' },
        { label: 'Deduction per Sale', key: 'quantity_required', render: (q) => `<code>${q} units</code>` },
      ],
      data: boms || [],
    });
  }

  async function openRecipeBuilderModal() {
    let pQuery = supabase.from('products').select('id, name');
    pQuery = scoped(pQuery);

    const { data: prods } = await pQuery;
    if ((prods || []).length < 2) {
      Toast.error('At least 2 products are required to link recipes.');
      return;
    }

    const prodOpts = prods.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');

    Modal.open({
      title: 'Add recipe (BOM)',
      content: `
        <form id="form-recipe-save">
          <div class="form-group">
            <label>Finished Product (Item Being Sold)</label>
            <select name="parent_product_id" required>${prodOpts}</select>
          </div>
          <div class="form-group">
            <label>Raw Ingredient to Deduct</label>
            <select name="raw_material_id" required>${prodOpts}</select>
          </div>
          <div class="form-group">
            <label>Deduction Quantity per Unit Sold</label>
            <input type="number" step="0.001" min="0.001" name="quantity_required" value="1.0" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block">Save</button>
        </form>
      `,
      onSubmit: async (fd) => {
        if (fd.parent_product_id === fd.raw_material_id) {
          Toast.error('Parent item and raw material cannot be the same item.');
          return false;
        }

        const { error } = await supabase.from('product_assemblies').upsert([{
          parent_product_id: fd.parent_product_id,
          raw_material_id: fd.raw_material_id,
          quantity_required: parseFloat(fd.quantity_required),
        }], { onConflict: 'parent_product_id, raw_material_id' });

        if (error) {
          Toast.error(error.message);
          return false;
        }
        Toast.success('Recipe link established.');
        await loadActiveTab();
      },
    });
  }


  await loadActiveTab();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}
// Collision-proof document number part: YYMMDD-HHMMSS + 2 random chars (e.g. 261203-1430557K)
