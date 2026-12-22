// Data map: which database tables belong to a business, and how. Every export, snapshot, archive and (later) import or move relies on it.
import { supabase } from '../supabase.js';
import { state } from '../state.js';
import { openModal, esc, toast, icon, badge, emptyState } from '../ui.js';
import { purgeExpired } from '../snapshots.js';

const SCOPE = { org: 'Business id column', shop: 'Shop id column', parent: 'Through another table', none: 'Not business data' };
const KIND = { data: 'Business data', settings: 'Settings', log: 'History / log', skip: 'Skipped' };

export async function renderDataMap(root) {
  const ro = !state.canWrite();
  let rows = [], chip = 'need', q = '';
  const load = async () => {
    const { data, error } = await supabase.rpc('dev_tenant_map');
    if (error) throw new Error(error.message);
    rows = data || [];
  };
  await load();

  root.innerHTML = `
    <div class="page-head"><div><h2>Data map</h2>
      <p class="muted">Which tables hold a business's information, and how each one is tied to a business. Exports, snapshots and archives use this, and they refuse to run while any table is undecided, so nothing is silently left out.</p></div>
      <div class="biz-actions"><button class="btn" type="button" id="dm-refresh" ${ro ? 'disabled' : ''}>${icon('refresh-cw', 16)}Refresh from database</button>
      <button class="btn" type="button" id="dm-purge" ${ro ? 'disabled' : ''}>${icon('trash-2', 16)}Clean expired snapshots</button></div></div>
    <div id="dm-note"></div>
    <div class="toolbar"><div class="chipbar" id="dm-chips"></div><div class="search grow-s">${icon('search', 18)}<input type="search" id="dm-q" placeholder="Search tables" /></div><span class="count" id="dm-count"></span></div>
    <div class="table-wrap"><table class="stack"><thead><tr><th>Table</th><th>Tied to a business by</th><th>Kind</th><th>Rows (approx.)</th><th></th></tr></thead><tbody id="dm-rows"></tbody></table></div>`;

  const need = () => rows.filter((r) => r.unclassified);
  const how = (r) => (r.scope === 'org' ? `<code>${esc(r.scope_column)}</code> (business)` : r.scope === 'shop' ? `<code>${esc(r.scope_column)}</code> (shop)`
    : r.scope === 'parent' ? `<code>${esc(r.scope_column)}</code> &rarr; <code>${esc(r.parent_table)}.${esc(r.parent_column)}</code>` : r.kind === 'skip' ? '-' : '<b>Not decided</b>');
  const paint = () => {
    const n = need().length;
    root.querySelector('#dm-note').innerHTML = n
      ? `<div class="notice warn">${icon('triangle-alert', 18)}<span>${n} table${n === 1 ? ' needs' : 's need'} a decision. Until then, exports, snapshots and archives are switched off.</span></div>`
      : `<div class="notice ok">${icon('circle-check', 18)}<span>Every table has been decided. Run "Refresh" again after you change the database.</span></div>`;
    const chips = [['need', `Needs a decision (${n})`], ['data', 'Business data'], ['skip', 'Skipped'], ['all', `All (${rows.length})`]];
    root.querySelector('#dm-chips').innerHTML = chips.map(([k, t]) => `<button type="button" class="pill ${chip === k ? 'on' : ''}" data-c="${k}">${esc(t)}</button>`).join('');
    const list = rows.filter((r) => (chip === 'all' || (chip === 'need' ? r.unclassified : chip === 'skip' ? r.kind === 'skip' : !r.unclassified && r.kind !== 'skip'))
      && (!q || r.table.toLowerCase().includes(q)));
    root.querySelector('#dm-count').textContent = `${list.length} table${list.length === 1 ? '' : 's'}`;
    root.querySelector('#dm-rows').innerHTML = list.map((r) => `<tr><td data-l="Table"><b>${esc(r.table)}</b>${r.note ? `<br><small class="muted">${esc(r.note)}</small>` : ''}</td>
      <td data-l="Tied by">${how(r)}</td>
      <td data-l="Kind">${r.unclassified ? badge('Undecided', 'warn') : esc(KIND[r.kind] || r.kind)}${r.auto && !r.confirmed && !r.unclassified ? ' <small class="muted">auto</small>' : ''}</td>
      <td data-l="Rows">${Number(r.rows_estimate || 0).toLocaleString()}</td>
      <td data-l=""><button class="btn small ${r.unclassified ? 'primary' : ''}" type="button" data-t="${esc(r.table)}" ${ro ? 'disabled' : ''}>${r.unclassified ? 'Decide' : 'Change'}</button></td></tr>`).join('')
      || `<tr><td colspan="5">${emptyState({ icon: 'circle-check', title: 'Nothing here', text: chip === 'need' ? 'No table is waiting for a decision.' : 'No table matches.' })}</td></tr>`;
  };

  const decide = (t) => {
    const r = rows.find((x) => x.table === t); if (!r) return;
    const cols = r.columns || [], others = rows.filter((x) => x.table !== t && !x.unclassified && x.kind !== 'skip').map((x) => x.table);
    const colOpts = (sel) => `<option value="">Choose</option>${cols.map((c) => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('')}`;
    const start = r.unclassified ? (cols.includes('organization_id') ? 'org' : cols.includes('shop_id') ? 'shop' : 'none') : r.scope;
    const m = openModal(`<h3>${esc(t)}</h3>
      <p class="muted">Columns: ${esc(cols.join(', ') || '(none)')}</p>
      <label>How does a row belong to a business?<select id="d-scope">${Object.entries(SCOPE).map(([k, v]) => `<option value="${k}" ${k === start ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <div id="d-col"><label>Column<select id="d-c">${colOpts(r.scope_column)}</select></label></div>
      <div id="d-par"><label>Parent table<select id="d-pt"><option value="">Choose</option>${others.map((o) => `<option ${o === r.parent_table ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
        <label>Parent column it points to<input type="text" id="d-pc" value="${esc(r.parent_column || 'id')}" /></label></div>
      <label>Kind<select id="d-kind">${['data', 'settings', 'log'].map((k) => `<option value="${k}" ${k === r.kind ? 'selected' : ''}>${esc(KIND[k])}</option>`).join('')}</select></label>
      <label>Note (optional)<input type="text" id="d-note" value="${esc(r.note || '')}" /></label>
      <div class="notice warn" id="d-none">${icon('info', 18)}<span>A table marked "not business data" is left out of every export, snapshot and archive. Use it only for lists shared by all businesses (units, countries) or system tables.</span></div>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="d-go">Save</button></div>`);
    const $ = (s) => m.el.querySelector(s);
    const sync = () => { const s = $('#d-scope').value; $('#d-col').hidden = s === 'none'; $('#d-par').hidden = s !== 'parent'; $('#d-none').hidden = s !== 'none'; $('#d-kind').closest('label').hidden = s === 'none'; };
    $('#d-scope').onchange = sync; sync();
    $('[data-x]').onclick = m.close;
    $('#d-go').onclick = async (e) => {
      const s = $('#d-scope').value, btn = e.currentTarget; btn.disabled = true;
      try {
        if (s !== 'none' && !$('#d-c').value) throw new Error('Choose the column.');
        if (s === 'parent' && (!$('#d-pt').value || !$('#d-pc').value.trim())) throw new Error('Choose the parent table and column.');
        const { error } = await supabase.rpc('dev_confirm_tenant_table', {
          p_table: t, p_scope: s, p_scope_column: s === 'none' ? null : $('#d-c').value, p_parent_table: s === 'parent' ? $('#d-pt').value : null,
          p_parent_column: s === 'parent' ? $('#d-pc').value.trim() : null, p_kind: s === 'none' ? 'skip' : $('#d-kind').value, p_note: $('#d-note').value.trim() || null });
        if (error) throw new Error(error.message);
        m.close(); await load(); paint(); toast('Saved.', 'ok');
      } catch (err) { toast(err.message, 'bad'); btn.disabled = false; }
    };
  };

  root.querySelector('#dm-chips').onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) { chip = b.dataset.c; paint(); } };
  root.querySelector('#dm-q').oninput = (e) => { q = e.target.value.trim().toLowerCase(); paint(); };
  root.querySelector('#dm-rows').onclick = (e) => { const b = e.target.closest('[data-t]'); if (b) decide(b.dataset.t); };
  root.querySelector('#dm-refresh').onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const { error } = await supabase.rpc('dev_refresh_tenant_map'); if (error) throw new Error(error.message);
      await load(); paint(); toast('Checked the database.', 'ok');
    } catch (err) { toast(err.message, 'bad'); }
    btn.disabled = ro;
  };
  root.querySelector('#dm-purge').onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try { const r = await purgeExpired(); toast(r.removed ? `Removed ${r.removed} expired snapshot${r.removed === 1 ? '' : 's'}.` : 'Nothing has expired.', 'ok'); }
    catch (err) { toast(err.message, 'bad'); }
    btn.disabled = ro;
  };
  if (!rows.length && !ro) root.querySelector('#dm-note').insertAdjacentHTML('beforebegin', `<div class="notice info">${icon('info', 18)}<span>The map is empty. Press "Refresh from database" to read your tables.</span></div>`);
  paint();
}
