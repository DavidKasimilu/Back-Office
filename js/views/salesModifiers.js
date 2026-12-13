// Sales > Reports > Sales by modifiers: filters, three headline numbers, then the list or "No data to display".
// Orders do not record which modifiers were applied to an item yet (no order_items <-> modifiers link), so every
// figure is 0 until that data exists. The page is ready for it: fill `lines` in load() and the rest follows.
import { supabase } from '../supabaseClient.js';
import { scoped } from '../tenant.js';
import { mountReportFilters } from '../components/ReportFilters.js';
import { fmt2 } from '../components/DashCharts.js';
import { ymd } from '../components/format.js';

const STATS = [
  { key: 'gross', label: 'Total gross sales', tone: 'slate' },
  { key: 'cost', label: 'Total gross cost', tone: 'green' },
  { key: 'profit', label: 'Total gross profit', tone: 'pink' },
];

export async function mountSalesModifiers(container) {
  const today = ymd(new Date());
  const staffRes = await scoped(supabase.from('profiles').select('id, full_name, email').is('deleted_at', null)).order('full_name');
  const cashiers = (staffRes.data || []).map((p) => ({ id: p.id, name: p.full_name || p.email || 'Staff' }));

  container.innerHTML = `
    <div data-filters></div>
    <section class="dash-card rcpt-stats" style="--cols:3" aria-label="Modifier totals">
      ${STATS.map((t) => `
        <div class="rs-item">
          <span class="rs-icon rs-${t.tone}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text"><div class="rs-label">${t.label}</div><div class="rs-value">${fmt2(0)}</div></div>
        </div>`).join('')}
    </section>
    <section class="dash-card rcpt-chart" aria-label="No modifier sales">
      <div class="rc-empty">
        <span class="rc-empty-icon"><i data-lucide="clipboard-list"></i></span>
        <div>No data to display</div>
      </div>
    </section>`;
  if (window.lucide) window.lucide.createIcons({ root: container });

  const filters = mountReportFilters(container.querySelector('[data-filters]'), { from: today, to: today, showCustomer: false, cashiers, onChange: () => {} });
  return () => filters.destroy();
}
