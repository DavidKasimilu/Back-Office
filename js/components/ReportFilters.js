// The filter card at the top of the Refunds and Sales by product pages (same card as Receipts):
// period, time of day, customer, cashier and - when categories are given - category.
//
//   const f = mountReportFilters(host, { from, to, customers, cashiers, categories?, onChange });
//   showCustomer: false drops the customer dropdown (e.g. Sales by discount)
//   f.state()  -> { from, to, win: { from, to }, customerId, cashierId, categoryId }
//   onChange(state, 'server' | 'local')   server = period / customer / cashier (needs a new query),
//                                         local  = time of day / category (filter what is loaded)
//   f.setCashiers([{ id, name }]) / f.destroy()
import { mountDateRangeFilter } from './DateRangeFilter.js';
import { mountTimeFilter } from './TimeFilter.js';
import { mountFilterSelect } from './FilterSelect.js';

export function mountReportFilters(host, { from, to, customers = [], cashiers = [], categories = null, showCustomer = true, showCashier = true, statuses = null, onChange } = {}) {
  const st = { from, to, win: { from: 0, to: 23 }, customerId: 'ALL', cashierId: 'ALL', categoryId: 'ALL', status: 'ALL' };
  const cols = 2 + (showCustomer ? 1 : 0) + (showCashier ? 1 : 0) + (categories ? 1 : 0) + (statuses ? 1 : 0);
  host.innerHTML = `
    <div class="dash-card rcpt-filters" style="--cols:${cols}">
      <div class="rf-field" data-range></div>
      <div class="rf-field" data-time></div>
      ${showCustomer ? '<div class="rf-field" data-customer></div>' : ''}
      ${showCashier ? '<div class="rf-field" data-cashier></div>' : ''}
      ${categories ? '<div class="rf-field" data-category></div>' : ''}
      ${statuses ? '<div class="rf-field" data-status></div>' : ''}
    </div>`;
  const q = (s) => host.querySelector(s);
  const fire = (kind) => onChange?.({ ...st, win: { ...st.win } }, kind);

  const range = mountDateRangeFilter(q('[data-range]'), {
    initial: { start: from, end: to }, variant: 'field',
    onChange: (r) => { st.from = r.start; st.to = r.end; fire('server'); },
  });
  const time = mountTimeFilter(q('[data-time]'), { onChange: (w) => { st.win = w; fire('local'); } });
  const cust = showCustomer ? mountFilterSelect(q('[data-customer]'), {
    options: [{ value: 'ALL', label: 'All customers' }, { value: 'NONE', label: 'No customer' },
      ...customers.map((c) => ({ value: c.id, label: c.name || 'Unnamed', sub: c.phone || '' }))],
    value: 'ALL', search: 'Search customers', label: 'Customer',
    onChange: (v) => { st.customerId = v; fire('server'); },
  }) : null;
  const cashierOptions = (list) => [{ value: 'ALL', label: 'All cashiers' }, ...list.map((c) => ({ value: c.id, label: c.name }))];
  const cash = showCashier ? mountFilterSelect(q('[data-cashier]'), {
    options: cashierOptions(cashiers), value: 'ALL', search: 'Search cashiers', label: 'Cashier',
    onChange: (v) => { st.cashierId = v; fire('server'); },
  }) : null;
  const stat = statuses ? mountFilterSelect(q('[data-status]'), {
    options: [{ value: 'ALL', label: 'All status' }, ...statuses], value: 'ALL', label: 'Status',
    onChange: (v) => { st.status = v; fire('local'); },
  }) : null;
  const cat = categories ? mountFilterSelect(q('[data-category]'), {
    options: [{ value: 'ALL', label: 'All categories' }, ...categories.map((c) => ({ value: c.id, label: c.name }))],
    value: 'ALL', search: 'Search categories', label: 'Category',
    onChange: (v) => { st.categoryId = v; fire('local'); },
  }) : null;

  return {
    state: () => ({ ...st, win: { ...st.win } }),
    setCashiers: (list) => cash?.setOptions(cashierOptions(list)),
    destroy() { range.destroy(); time.destroy(); [cust, cash, cat, stat].forEach((c) => c?.destroy()); },
  };
}
