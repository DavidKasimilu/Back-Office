import { plural } from '../components/plural.js';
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
        <span class="badge badge-teal" id="supplier-count-badge">0 suppliers</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-primary" id="btn-add-supplier">
          <i data-lucide="plus"></i> Add supplier
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="suppliers-table-content"></div>
    </div>
  `;

  document.getElementById('btn-add-supplier').onclick = () => openSupplierModal();

  async function loadSuppliers() {
    const tableArea = document.getElementById('suppliers-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading suppliers…`);

    let query = supabase
      .from('suppliers')
      .select('*')
      .is('deleted_at', null)
      .order('name', { ascending: true });

    query = scoped(query);

    const { data: suppliers, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('supplier-count-badge');
    if (countBadge) countBadge.textContent = plural(suppliers?.length || 0, 'supplier');

    renderDataTable({
      targetId: 'suppliers-table-content',
      columns: [
        { label: 'Supplier / Vendor Name', key: 'name', render: (val) => `<strong>${val}</strong>` },
        { label: 'Contact Person', key: 'contact_person', render: (cp) => cp || '-' },
        { label: 'Phone Number', key: 'phone', render: (p) => p || '-' },
        { label: 'Email Address', key: 'email', render: (e) => e || '-' },
        { label: 'Physical Address', key: 'address', render: (a) => a || '-' },
        { label: 'Tax PIN / VAT #', key: 'tax_pin', render: (pin) => pin ? `<code>${pin}</code>` : '-' },
      ],
      data: suppliers || [],
      onAction: (action, id) => {
        const item = suppliers.find((s) => s.id === id);
        if (action === 'edit' && item) openSupplierModal(item);
        else if (action === 'delete' && item) confirmSoftDeleteSupplier(item);
      },
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // Create / Edit Supplier Modal
  function openSupplierModal(supplier = null) {
    const isEdit = !!supplier;

    Modal.open({
      title: isEdit ? `Edit supplier: ${supplier.name}` : 'Add supplier',
      content: `
        <form class="stack" id="form-supplier-save">
          <div class="form-group">
            <label>Supplier / Company Name</label>
            <input type="text" name="name" required value="${supplier?.name || ''}" placeholder="e.g. Acme Wholesalers Ltd" />
          </div>

          <div class="form-row row">
            <div class="form-group grow">
              <label>Contact Person</label>
              <input type="text" name="contact_person" value="${supplier?.contact_person || ''}" placeholder="e.g. John Doe" />
            </div>
            <div class="form-group grow">
              <label>Phone Number</label>
              <input type="text" name="phone" value="${supplier?.phone || ''}" placeholder="+254 7..." />
            </div>
          </div>

          <div class="form-row row">
            <div class="form-group grow">
              <label>Email Address</label>
              <input type="email" name="email" value="${supplier?.email || ''}" placeholder="orders@supplier.com" />
            </div>
            <div class="form-group grow">
              <label>Tax PIN / KRA Registration</label>
              <input type="text" name="tax_pin" value="${supplier?.tax_pin || ''}" placeholder="P051234567X" />
            </div>
          </div>

          <div class="form-group">
            <label>Physical Address / Depot Location</label>
            <input type="text" name="address" value="${supplier?.address || ''}" placeholder="Industrial Area, Street 4" />
          </div>

          <button type="submit" class="btn btn-primary btn-block">Save</button>
        </form>
      `,
      onSubmit: async (fd) => {
        const payload = {
          shop_id: globalState.activeShopId,
          name: fd.name,
          contact_person: fd.contact_person || null,
          phone: fd.phone || null,
          email: fd.email || null,
          tax_pin: fd.tax_pin || null,
          address: fd.address || null,
          updated_at: new Date().toISOString(),
        };

        if (isEdit) {
          const { error } = await supabase.from('suppliers').update(payload).eq('id', supplier.id);
          if (error) {
            Toast.error(error.message);
            return;
          }
        } else {
          payload.created_at = new Date().toISOString();
          const { error } = await supabase.from('suppliers').insert([payload]);
          if (error) {
            Toast.error(error.message);
            return;
          }
        }

        Toast.success('Supplier profile saved.');
        await loadSuppliers();
      },
    });
  }

  // Soft Delete Supplier
  async function confirmSoftDeleteSupplier(supplier) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete supplier "${supplier.name}"?`, confirmLabel: 'Delete', danger: true }))) return;

    const user = (await supabase.auth.getUser())?.data?.user;

    const { error } = await supabase
      .from('suppliers')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: user?.id || null,
      })
      .eq('id', supplier.id);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`Supplier "${supplier.name}" removed.`);
      await loadSuppliers();
    }
  }

  await loadSuppliers();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}