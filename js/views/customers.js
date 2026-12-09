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
  const currency = globalState.preferences?.currency || 'KES';
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="customer-count-badge">0 customers</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-primary" id="btn-add-customer">
          <i data-lucide="user-plus"></i> Add customer
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="customers-table-content"></div>
    </div>
  `;

  document.getElementById('btn-add-customer').onclick = () => openCustomerModal();

  async function loadCustomers() {
    const tableArea = document.getElementById('customers-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading customers…`);

    let query = supabase
      .from('customers')
      .select('*')
      .is('deleted_at', null)
      .order('name', { ascending: true });

    query = scoped(query);

    const { data: customers, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('customer-count-badge');
    if (countBadge) countBadge.textContent = plural(customers?.length || 0, 'customer');

    renderDataTable({
      targetId: 'customers-table-content',
      columns: [
        { label: 'Customer Name', key: 'name', render: (val) => `<strong>${val}</strong>` },
        { label: 'Phone Number', key: 'phone', render: (p) => p || '-' },
        { label: 'Email Address', key: 'email', render: (e) => e || '-' },
        { label: 'Loyalty Points', key: 'loyalty_points', render: (pts) => `<span class="badge badge-teal">${pts || 0} pts</span>` },
        { 
          label: 'Credit Balance', 
          key: 'credit_balance', 
          render: (bal) => {
            const v = Number(bal || 0);
            return `<strong class="${v > 0 ? 'num-danger' : 'num-primary'}">${v.toLocaleString()} ${currency}</strong>`;
          } 
        },
      ],
      data: customers || [],
      onAction: (action, id) => {
        const item = customers.find((c) => c.id === id);
        if (action === 'edit' && item) {
          openCustomerModal(item);
        } else if (action === 'delete' && item) {
          confirmSoftDeleteCustomer(item);
        }
      },
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // Create / Edit Customer Modal
  function openCustomerModal(customer = null) {
    const isEdit = !!customer;

    Modal.open({
      title: isEdit ? `Edit customer: ${customer.name}` : 'Add customer',
      content: `
        <div class="modal-scroll">
          <form class="stack" id="form-customer-save">
            <div class="form-group">
              <label>Full Name</label>
              <input type="text" name="name" required value="${customer?.name || ''}" placeholder="Customer name" />
            </div>

            <div class="form-row row">
              <div class="form-group grow">
                <label>Phone Number</label>
                <input type="text" name="phone" value="${customer?.phone || ''}" placeholder="+254 7..." />
              </div>
              <div class="form-group grow">
                <label>Email Address</label>
                <input type="email" name="email" value="${customer?.email || ''}" placeholder="customer@example.com" />
              </div>
            </div>

            <div class="form-row row">
              <div class="form-group grow">
                <label>Credit Limit (${currency})</label>
                <input type="number" step="0.01" name="credit_limit" value="${customer?.credit_limit || 0}" />
              </div>
              <div class="form-group grow">
                <label>Loyalty Tier</label>
                <select name="loyalty_tier">
                  <option value="bronze" ${!customer?.loyalty_tier || customer?.loyalty_tier === 'bronze' ? 'selected' : ''}>Bronze</option>
                  <option value="silver" ${customer?.loyalty_tier === 'silver' ? 'selected' : ''}>Silver</option>
                  <option value="gold" ${customer?.loyalty_tier === 'gold' ? 'selected' : ''}>Gold</option>
                </select>
              </div>
            </div>

            <div class="form-group">
              <label>Physical Address / Notes</label>
              <input type="text" name="address" value="${customer?.address || ''}" placeholder="Location or notes" />
            </div>

            <button type="submit" class="btn btn-primary btn-block mt-2">
              Save
            </button>
          </form>
        </div>
      `,
      onSubmit: async (fd) => {
        const payload = {
          shop_id: globalState.activeShopId,
          name: fd.name,
          phone: fd.phone || null,
          email: fd.email || null,
          credit_limit: parseFloat(fd.credit_limit) || 0,
          loyalty_tier: fd.loyalty_tier || 'bronze',
          address: fd.address || null,
          updated_at: new Date().toISOString(),
        };

        if (isEdit) {
          const { error } = await supabase
            .from('customers')
            .update(payload)
            .eq('id', customer.id);

          if (error) {
            Toast.error(error.message);
            return;
          }
        } else {
          payload.created_at = new Date().toISOString();
          const { error } = await supabase
            .from('customers')
            .insert([payload]);

          if (error) {
            Toast.error(error.message);
            return;
          }
        }

        Toast.success(isEdit ? 'Customer updated successfully.' : 'New customer registered.');
        await loadCustomers();
      },
    });
  }

  // Soft Delete Customer
  async function confirmSoftDeleteCustomer(customer) {
    if (!(await confirmDialog({ title: 'Delete?', message: `Are you sure you want to delete customer "${customer.name}"?`, confirmLabel: 'Delete', danger: true }))) return;

    const userId = globalState.user?.id || (await supabase.auth.getUser())?.data?.user?.id || null;

    const { error } = await supabase
      .from('customers')
      .update({
        deleted_at: new Date().toISOString(),
        deleted_by: userId,
      })
      .eq('id', customer.id);

    if (error) {
      Toast.error(error.message);
    } else {
      Toast.success(`Customer "${customer.name}" removed.`);
      await loadCustomers();
    }
  }

  await loadCustomers();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}
