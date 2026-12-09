import { confirmDialog } from '../components/Confirm.js';
import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Modal } from '../components/Modal.js';
import { Toast } from '../components/Toast.js';
import { scoped, NIL_UUID } from '../tenant.js';

export async function mount(container) {
  const currency = globalState.preferences?.currency || 'KES';
  let selectedProductIds = new Set();
  let unsubs = [];

  // Helper to generate unique 13-digit EAN/UPC style barcode string
  function generateAutoBarcode() {
    const timeStamp = Date.now().toString().slice(-9);
    const randomDigits = Math.floor(1000 + Math.random() * 9000).toString();
    return `${timeStamp}${randomDigits}`;
  }

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="product-count-badge">0 items</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-outline" id="btn-print-barcodes-modal">
          <i data-lucide="barcode"></i> Print barcodes
        </button>
        <button class="btn btn-danger hidden" id="btn-batch-delete">
          <i data-lucide="trash-2"></i> Delete selected (<span id="batch-count">0</span>)
        </button>
        <button class="btn btn-primary" id="btn-add-product">
          <i data-lucide="plus"></i> Add product
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="products-table-content"></div>
    </div>
  `;

  document.getElementById('btn-add-product').onclick = () => openProductModal();
  document.getElementById('btn-print-barcodes-modal').onclick = () => openPrintBarcodesModal();

  const batchDelBtn = document.getElementById('btn-batch-delete');
  batchDelBtn.onclick = () => batchSoftDeleteProducts();

  unsubs.push(
    globalState.subscribeKey('products', () => fetchAndRenderProducts())
  );

  async function fetchAndRenderProducts() {
    const tableArea = document.getElementById('products-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading products…`);

    let query = supabase
      .from('products')
      .select('*, categories(name), measurement_units(name, short_code)')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('name', { ascending: true });

    query = scoped(query);

    const { data: prods, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('product-count-badge');
    if (countBadge) countBadge.textContent = `${prods?.length || 0} items`;

    selectedProductIds.clear();
    updateBatchDeleteButton();

    if (!prods || prods.length === 0) {
      tableArea.innerHTML = emptyState({ icon: 'package-open', title: 'No products yet', text: 'Add your first product to start selling.' });
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }

    let rowsHtml = prods.map((p) => {
      const imgMarkup = p.image_url 
        ? `<img src="${p.image_url}" alt="${p.name}" class="thumb" />`
        : `<div class="thumb thumb-empty"><i data-lucide="image" style="width:18px; height:18px;"></i></div>`;

      return `
        <tr data-prod-id="${p.id}">
          <td class="col-check">
            <input type="checkbox" class="prod-select-chk" data-id="${p.id}" />
          </td>
          <td class="col-img">${imgMarkup}</td>
          <td>
            <strong>${p.name}</strong>
            <div class="sub-line">${p.categories?.name || 'General'}</div>
          </td>
          <td><code>${p.barcode || p.sku || '-'}</code></td>
          <td>${Number(p.retail_price || 0).toLocaleString()} ${currency}</td>
          <td>${Number(p.cost_price || 0).toLocaleString()} ${currency}</td>
          <td>${p.measurement_units?.short_code || '-'}</td>
          <td class="text-right">
            <div class="row-actions">
              <button aria-label="Edit Product" class="btn btn-outline btn-sm btn-edit-prod" data-id="${p.id}" title="Edit Product">
                <i data-lucide="edit-2"></i>
              </button>
              <button aria-label="Delete Product" class="btn btn-outline btn-sm text-danger btn-del-prod" data-id="${p.id}" title="Delete Product">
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
              <input type="checkbox" id="chk-select-all-prods" />
            </th>
            <th class="col-img">Image</th>
            <th>Item Name</th>
            <th>Barcode / SKU</th>
            <th>Retail Price</th>
            <th>Cost Price</th>
            <th>Unit</th>
            <th class="text-right">Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    `;

    // Select All
    const selectAllChk = document.getElementById('chk-select-all-prods');
    selectAllChk.onclick = (e) => {
      const chks = tableArea.querySelectorAll('.prod-select-chk');
      chks.forEach((c) => {
        c.checked = e.target.checked;
        if (e.target.checked) selectedProductIds.add(c.dataset.id);
        else selectedProductIds.delete(c.dataset.id);
      });
      updateBatchDeleteButton();
    };

    // Row Checkboxes
    tableArea.querySelectorAll('.prod-select-chk').forEach((chk) => {
      chk.onclick = (e) => {
        e.stopPropagation();
        if (chk.checked) selectedProductIds.add(chk.dataset.id);
        else selectedProductIds.delete(chk.dataset.id);
        updateBatchDeleteButton();
      };
    });

    // Edit Product Trigger
    tableArea.querySelectorAll('.btn-edit-prod').forEach((btn) => {
      btn.onclick = () => {
        const prod = prods.find((p) => p.id === btn.dataset.id);
        if (prod) openProductModal(prod);
      };
    });

    // Delete Product Trigger
    tableArea.querySelectorAll('.btn-del-prod').forEach((btn) => {
      btn.onclick = () => {
        const prod = prods.find((p) => p.id === btn.dataset.id);
        if (prod) confirmSoftDeleteProduct(prod);
      };
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  function updateBatchDeleteButton() {
    const btn = document.getElementById('btn-batch-delete');
    const cnt = document.getElementById('batch-count');
    if (!btn || !cnt) return;

    if (selectedProductIds.size > 0) {
      cnt.textContent = selectedProductIds.size;
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
  }

  // =========================================================================
  // Product Edit / Create Modal with Auto Barcode Generation
  // =========================================================================
  async function openProductModal(prod = null) {
    const isEdit = !!prod;
    const initialBarcode = prod?.barcode || generateAutoBarcode();

    const [catRes, unitRes] = await Promise.all([
      supabase.from('categories').select('id, name').eq('shop_id', globalState.activeShopId || NIL_UUID).is('deleted_at', null).order('name'),
      supabase.from('measurement_units').select('id, name, short_code').eq('is_active', true).order('name'),
    ]);

    const categories = catRes.data || [];
    const units = unitRes.data || [];

    const catOpts = `<option value="">-- No Category --</option>` + categories.map((c) => 
      `<option value="${c.id}" ${prod?.category_id === c.id ? 'selected' : ''}>${c.name}</option>`
    ).join('');

    const unitOpts = `<option value="">-- Select Unit --</option>` + units.map((u) => 
      `<option value="${u.id}" ${prod?.unit_id === u.id ? 'selected' : ''}>${u.name} (${u.short_code})</option>`
    ).join('');

    Modal.open({
      title: isEdit ? `Edit product: ${prod.name}` : 'Add product',
      content: `
        <form class="stack" id="form-product-save">
          <div class="form-group">
            <label>Product Title</label>
            <input type="text" name="name" required value="${prod?.name || ''}" placeholder="Product name" />
          </div>

          <div class="form-group">
            <label>Product Image</label>
            ${prod?.image_url ? `<div class="mb-2"><img src="${prod.image_url}" class="thumb-preview" /></div>` : ''}
            <input type="file" id="prod-image-file" accept="image/*" />
          </div>

          <div class="form-row row">
            <div class="form-group grow">
              <label class="row-between">
                <span>Barcode (Auto-Generated)</span>
                <button type="button" class="text-link text-xs" id="btn-regen-barcode">Generate New</button>
              </label>
              <input type="text" id="input-prod-barcode" name="barcode" value="${initialBarcode}" placeholder="Scan or auto code" required />
            </div>
            <div class="form-group grow">
              <label>SKU Identifier</label>
              <input type="text" name="sku" value="${prod?.sku || ''}" placeholder="Auto-generated when you save" />
            </div>
          </div>

          <div class="form-row row">
            <div class="form-group grow">
              <label>Retail Price (${currency})</label>
              <input type="number" step="0.01" name="retail_price" required value="${prod?.retail_price || 0}" />
            </div>
            <div class="form-group grow">
              <label>Cost Price (${currency})</label>
              <input type="number" step="0.01" name="cost_price" value="${prod?.cost_price || 0}" />
            </div>
          </div>

          <div class="form-row row">
            <div class="form-group grow">
              <label>Category</label>
              <select name="category_id">${catOpts}</select>
            </div>
            <div class="form-group grow">
              <label>Measurement Unit</label>
              <select name="unit_id">${unitOpts}</select>
            </div>
          </div>

          <div class="form-group">
            <label class="check-row">
              <input type="checkbox" name="track_inventory" ${prod?.track_inventory !== false ? 'checked' : ''} />
              Track warehouse inventory deduction on sales
            </label>
          </div>

          <button type="submit" class="btn btn-primary btn-block">Save</button>
        </form>
      `,
      onOpen: () => {
        const regenBtn = document.getElementById('btn-regen-barcode');
        const barcodeInput = document.getElementById('input-prod-barcode');
        if (regenBtn && barcodeInput) {
          regenBtn.onclick = () => {
            barcodeInput.value = generateAutoBarcode();
          };
        }
      },
      onSubmit: async (fd) => {
        const nowIso = new Date().toISOString();
        let imageUrl = prod?.image_url || null;

        // Image upload handling
        const fileInput = document.getElementById('prod-image-file');
        if (fileInput && fileInput.files.length > 0) {
          const file = fileInput.files[0];
          const fileExt = file.name.split('.').pop();
          const fileName = `${globalState.activeShopId || 'common'}/${Date.now()}.${fileExt}`;

          const { data: uploadData, error: uploadErr } = await supabase.storage
            .from('product-images')
            .upload(fileName, file, { cacheControl: '3600', upsert: true });

          if (uploadErr) {
            Toast.error(`Image upload failed: ${uploadErr.message}`);
          } else if (uploadData) {
            const { data: publicUrlData } = supabase.storage
              .from('product-images')
              .getPublicUrl(fileName);
            imageUrl = publicUrlData.publicUrl;
          }
        }

        const barcodeVal = fd.barcode ? fd.barcode.trim() : generateAutoBarcode();

        const payload = {
          shop_id: globalState.activeShopId,
          name: fd.name,
          image_url: imageUrl,
          barcode: barcodeVal,
          sku: (fd.sku || '').trim() || null,
          retail_price: parseFloat(fd.retail_price) || 0,
          cost_price: parseFloat(fd.cost_price) || 0,
          category_id: fd.category_id || null,
          unit_id: fd.unit_id || null,
          track_inventory: fd.track_inventory === 'on',
          is_active: true,
          updated_at: nowIso,
        };

        if (isEdit) {
          const { error } = await supabase.from('products').update(payload).eq('id', prod.id);
          if (error) {
            Toast.error(error.message);
            return;
          }
        } else {
          const newProdId = crypto.randomUUID();
          payload.id = newProdId;
          payload.created_at = nowIso;

          const { error: prodErr } = await supabase.from('products').insert([payload]);
          if (prodErr) {
            Toast.error(prodErr.message);
            return;
          }

          if (globalState.activeShopId) {
            await supabase.from('inventory').insert([{
              shop_id: globalState.activeShopId,
              product_id: newProdId,
              quantity_on_hand: 0,
              min_stock_level: 5.0,
              updated_at: nowIso
            }]);
          }
        }

        Toast.success('Product saved successfully.');
        await fetchAndRenderProducts();
      },
    });
  }

  // =========================================================================
  // Print Barcode Popup Modal Action
  // =========================================================================
  async function openPrintBarcodesModal() {
    let query = supabase.from('products').select('id, name, barcode, retail_price').eq('is_active', true).is('deleted_at', null);
    query = scoped(query);

    const { data: products } = await query;

    if (!products || !products.length) {
      Toast.error('No products available for barcode generation.');
      return;
    }

    const optionsHtml = products.map((p) => 
      `<option value="${p.id}">${p.name} (Barcode: ${p.barcode || 'N/A'})</option>`
    ).join('');

    Modal.open({
      title: 'Print barcodes',
      content: `
        <form id="form-print-barcodes">
          <div class="form-group">
            <label>Select Item to Print Barcode</label>
            <select id="barcode-select-product" required>${optionsHtml}</select>
          </div>
          <div class="form-group">
            <label>Number of Barcode Labels</label>
            <input type="number" id="barcode-print-count" value="1" min="1" max="100" required />
          </div>
          <button type="submit" class="btn btn-primary btn-block">
            <i data-lucide="printer"></i> Print
          </button>
        </form>
      `,
      onSubmit: async () => {
        const prodId = document.getElementById('barcode-select-product').value;
        const printCount = parseInt(document.getElementById('barcode-print-count').value) || 1;

        const prod = products.find((p) => p.id === prodId);
        if (!prod) return;

        const printWindow = window.open('', '_blank');
        const barcodeCode = prod.barcode || generateAutoBarcode();

        let labelsMarkup = '';
        for (let i = 0; i < printCount; i++) {
          labelsMarkup += `
            <div style="border:1px dashed #000; padding:8px; text-align:center; width:180px; display:inline-block; margin:6px; font-family:sans-serif;">
              <strong style="font-size:12px; display:block; text-transform:uppercase;">${prod.name}</strong>
              <div style="font-size:18px; letter-spacing:4px; font-family:'Courier New', monospace; font-weight:bold; margin:6px 0;">*${barcodeCode}*</div>
              <span style="font-size:11px;">Price: ${Number(prod.retail_price || 0).toLocaleString()} ${currency}</span>
            </div>
          `;
        }

        printWindow.document.write(`
          <html>
            <head><title>Print Barcodes - ${prod.name}</title></head>
            <body onload="window.print(); window.close();">
              <div style="display:flex; flex-wrap:wrap; justify-content:flex-start;">
                ${labelsMarkup}
              </div>
            </body>
          </html>
        `);
        printWindow.document.close();
      },
    });
  }

  // =========================================================================
  // Soft Delete Handlers
  // =========================================================================
  async function confirmSoftDeleteProduct(product) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete "${product.name}"? It can be restored later in Deleted Items.`, confirmLabel: 'Delete', danger: true }))) return;

    const user = (await supabase.auth.getUser())?.data?.user;
    const nowIso = new Date().toISOString();

    const { error } = await supabase
      .from('products')
      .update({
        is_active: false,
        deleted_at: nowIso,
        deleted_by: user?.id || null,
      })
      .eq('id', product.id);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`Product "${product.name}" moved to deleted items.`);
      await fetchAndRenderProducts();
    }
  }

  async function batchSoftDeleteProducts() {
    if (selectedProductIds.size === 0) return;
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete ${selectedProductIds.size} selected products?`, confirmLabel: 'Delete', danger: true }))) return;

    const user = (await supabase.auth.getUser())?.data?.user;
    const nowIso = new Date().toISOString();
    const idsToDel = Array.from(selectedProductIds);

    const { error } = await supabase
      .from('products')
      .update({
        is_active: false,
        deleted_at: nowIso,
        deleted_by: user?.id || null,
      })
      .in('id', idsToDel);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`${idsToDel.length} products soft-deleted.`);
      selectedProductIds.clear();
      await fetchAndRenderProducts();
    }
  }

  await fetchAndRenderProducts();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}
