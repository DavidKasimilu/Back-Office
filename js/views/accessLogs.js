import { plural } from '../components/plural.js';
import { emptyState, errorState, loadingState } from '../components/States.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { renderDataTable } from '../components/DataTable.js';
import { Toast } from '../components/Toast.js';
import { scoped } from '../tenant.js';

export async function mount(container) {
  let unsubs = [];

  container.innerHTML = `
    <div class="page-bar">
      <div class="page-bar-meta">
        <span class="badge badge-teal" id="logs-count-badge">0 events</span>
      </div>
      <div class="page-bar-actions">
        <button class="btn btn-outline" id="btn-refresh-access-logs">
          <i data-lucide="refresh-cw"></i> Refresh
        </button>
      </div>
    </div>

    <div class="chart-box table-card">
      <div id="access-logs-table-content"></div>
    </div>
  `;

  document.getElementById('btn-refresh-access-logs').onclick = () => loadAccessLogs();

  async function loadAccessLogs() {
    const tableArea = document.getElementById('access-logs-table-content');
    if (!tableArea) return;

    tableArea.innerHTML = loadingState(`Loading access logs…`);

    let query = supabase
      .from('access_logs')
      .select('*, profiles(full_name, email), shops(name)')
      .order('created_at', { ascending: false });

    query = scoped(query);

    const { data: logs, error } = await query;

    if (error) {
      tableArea.innerHTML = errorState(`${error.message}`);
      return;
    }

    const countBadge = document.getElementById('logs-count-badge');
    if (countBadge) countBadge.textContent = plural(logs?.length || 0, 'event');

    if (!logs || logs.length === 0) {
      tableArea.innerHTML = emptyState({ icon: 'shield-alert', title: 'No activity yet', text: 'Sign-ins and sensitive actions will be recorded here.' });
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }

    renderDataTable({
      targetId: 'access-logs-table-content',
      columns: [
        { 
          label: 'User / Operator', 
          key: 'profiles', 
          render: (p) => `<strong>${p?.full_name || p?.email || 'System User'}</strong>` 
        },
        { 
          label: 'Action Performed', 
          key: 'event_type', 
          render: (type) => {
            const act = (type || 'login').toLowerCase();
            let badgeClass = 'badge badge-teal';
            if (act.includes('fail') || act.includes('revoke') || act.includes('deny')) badgeClass = 'badge text-danger';
            else if (act.includes('update') || act.includes('edit')) badgeClass = 'badge';
            return `<span class="${badgeClass}">${act.replace('_', ' ').toUpperCase()}</span>`;
          } 
        },
        { label: 'Store Branch', key: 'shops', render: (s) => s?.name || 'Main Branch' },
        { label: 'IP / Terminal Fingerprint', key: 'ip_address', render: (ip, row) => `<code>${ip || row.user_agent || 'Browser'}</code>` },
        { label: 'Event Details', key: 'details', render: (d) => (d && typeof d === 'object' ? Object.entries(d).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' | ') : (d || 'User access activity')) },
        { label: 'Timestamp', key: 'created_at', render: (d) => new Date(d).toLocaleString() },
      ],
      data: logs || [],
    });

    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  await loadAccessLogs();

  return () => {
    unsubs.forEach((unsub) => unsub && unsub());
  };
}