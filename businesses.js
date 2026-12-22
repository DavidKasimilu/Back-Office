// Businesses: saved filter chips, a table you can scan (sticky header, density, relative dates), a "..." menu per row,
// bulk select, and on wide screens a preview pane so you can look through many businesses without leaving the list.
import { supabase } from '../supabase.js';
import { state } from '../state.js';
import { esc, stateBadge, fmtDate, SOURCES, icon, emptyState, daysUntil, dayPhrase, copyText, onHold, holdLabel, toast, getDensity, setDensity } from '../ui.js';
import { mountDateRange } from '../components/controls.js';
import { getBusinesses, getArchivedBusinesses, forgetBusinesses } from '../data.js';

const enc = encodeURIComponent;
const VIEWS_KEY = 'dd-views';
const STATE_KEYS = ['none', 'trial', 'active', 'grace', 'read_only', 'suspended', 'cancelled'];
// built-in chips: [key, label]. "ending" is trials and renewals within 7 days; the rest are billing states.
const CHIPS = [['', 'All'], ['ending', 'Ending in 7 days'], ['grace', 'Grace period'], ['read_only', 'Expired'], ['suspended', 'Suspended'], ['none', 'Waiting for plan'], ['trial', 'Trial'], ['active', 'Active']];
const loadViews = () => { try { return JSON.parse(localStorage.getItem(VIEWS_KEY) || '[]'); } catch (e) { return []; } };
const saveViews = (v) => { try { localStorage.setItem(VIEWS_KEY, JSON.stringify(v)); } catch (e) { /* ignore */ } };
const soon = (b) => ['trial', 'active'].includes(b.state?.state) && b.state?.ends_at && daysUntil(b.state.ends_at) >= 0 && daysUntil(b.state.ends_at) <= 7;
const isWide = () => window.matchMedia('(min-width: 1280px)').matches;

function modal(html) {
  const wrap = document.createElement('div');
  wrap.className = 'backdrop';
  wrap.innerHTML = `<div class="dialog" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  wrap.onmousedown = (e) => { if (e.target === wrap) close(); };
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(wrap);
  return { el: wrap, close };
}

// Archived businesses: hidden from every other list; the data is kept until the date shown.
async function renderArchived(root) {
  const list = (await getArchivedBusinesses(true)).sort((a, b) => new Date(b.archive.archived_at) - new Date(a.archive.archived_at));
  root.innerHTML = `<div class="toolbar"><a class="btn small" href="#/businesses">${icon('arrow-left', 16)}All businesses</a><span class="count">${list.length} archived</span></div>
    <p class="muted">These clients have left. Their logins are blocked and their data is kept until the date shown. Nothing is deleted automatically.</p>
    <div class="table-wrap"><table class="stack"><thead><tr><th>Business</th><th>Archived</th><th>Reason</th><th>Kept until</th><th></th></tr></thead><tbody>${list.map((b) => {
      const left = daysUntil(b.archive.delete_after);
      return `<tr><td data-l="Business"><b>${esc(b.name || 'Unnamed')}</b><br><small class="muted">${esc(b.owner_email || '')}</small></td><td data-l="Archived">${fmtDate(b.archive.archived_at)}</td>
        <td data-l="Reason">${esc(b.archive.reason || '-')}</td><td data-l="Kept until">${fmtDate(b.archive.delete_after)}<br><small class="muted">${left != null && left >= 0 ? dayPhrase(left) : 'date passed'}</small></td>
        <td data-l=""><a class="btn small" href="#/business/${enc(b.organization_id)}/data">Open</a></td></tr>`; }).join('') || `<tr><td colspan="5">${emptyState({ icon: 'inbox', title: 'No archived businesses', text: 'Archive a business from its Data tab when a client leaves.' })}</td></tr>`}</tbody></table></div>`;
}

export async function renderBusinesses(root, preset = '') {
  if (preset === 'archived') return renderArchived(root);
  const all = await getBusinesses(true);
  const nArch = (await getArchivedBusinesses()).length;
  const canWrite = state.canWrite();
  let chip = preset === 'ending' || STATE_KEYS.includes(preset) ? preset : '';
  let views = loadViews();
  let range = null, picked = null;
  const sel = new Set();
  root.innerHTML = `
    <div class="fchips" id="chips" role="group" aria-label="Saved filters"></div>
    ${nArch ? `<p style="margin:0 0 var(--sp-2)"><a href="#/businesses/archived">${icon('lock', 14)} Archived (${nArch})</a></p>` : ''}
    <div class="toolbar">
      <div class="search grow-s">${icon('search', 18)}<input type="search" id="q" placeholder="Search name, owner or email" aria-label="Search" /></div>
      <select id="st" aria-label="State"><option value="">All states</option><option value="none">Not set up</option><option value="trial">Trial</option><option value="active">Active</option>
        <option value="grace">Grace period</option><option value="read_only">Expired</option><option value="suspended">Suspended</option><option value="cancelled">Cancelled</option></select>
      <select id="src" aria-label="Payment type"><option value="">Any payment type</option>${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
      <div id="dr"></div>
      <button class="btn small" type="button" id="save-view">${icon('bookmark-plus', 16)}Save view</button>
      <button class="btn small ghost" type="button" id="density" aria-label="Row density"></button>
      <span class="count" id="count"></span>
    </div>
    <div class="md">
      <div class="table-wrap scroll"><table class="stack"><thead><tr>
        <th class="chk"><input type="checkbox" id="sel-all" aria-label="Select all shown" ${canWrite ? '' : 'disabled'} /></th>
        <th>Business</th><th>State</th><th class="num">Devices</th><th>Ends</th><th>Paid via</th><th class="ract"></th></tr></thead><tbody id="rows"></tbody></table></div>
      <aside class="card md-prev" id="prev" aria-live="polite"></aside>
    </div>
    <div class="bulk" id="bulk" hidden><span id="bulk-n"></span><span class="spacer"></span>
      <button class="btn small" type="button" id="bulk-clear">Clear</button>
      ${canWrite ? `<button class="btn small primary" type="button" id="bulk-days">${icon('gift', 16)}Add free days</button>` : ''}</div>`;
  const $ = (s) => root.querySelector(s);
  const stSel = $('#st');

  // ---- chips ----
  const matchChip = (b, key) => (key === 'ending' ? soon(b) : !key || (b.state?.state || 'none') === key);
  const paintChips = () => {
    $('#chips').innerHTML = CHIPS.map(([k, t]) => {
      const n = all.filter((b) => matchChip(b, k)).length;
      return `<button type="button" class="fchip" data-chip="${esc(k)}" aria-pressed="${chip === k}">${esc(t)}<span class="n">${n}</span></button>`;
    }).join('') + views.map((v, i) => `<span class="fchip view" aria-pressed="${chip === `v${i}`}"><button type="button" data-view="${i}">${icon('bookmark-plus', 14)}${esc(v.name)}</button><button type="button" class="x" data-del="${i}" aria-label="Remove ${esc(v.name)}">${icon('x', 12)}</button></span>`).join('');
  };
  $('#chips').onclick = (e) => {
    const c = e.target.closest('[data-chip]'), v = e.target.closest('[data-view]'), d = e.target.closest('[data-del]');
    if (c) { chip = c.dataset.chip; stSel.value = STATE_KEYS.includes(chip) ? chip : ''; $('#q').value = ''; $('#src').value = ''; paint(); }
    else if (v) { const x = views[Number(v.dataset.view)]; chip = `v${v.dataset.view}`; $('#q').value = x.q || ''; stSel.value = x.st || ''; $('#src').value = x.src || ''; x.ending && (chip = `v${v.dataset.view}`); paint(); }
    else if (d) { views.splice(Number(d.dataset.del), 1); saveViews(views); chip = ''; paintChips(); paint(); }
  };
  $('#save-view').onclick = () => {
    const m = modal(`<h3>Save this view</h3><label>Name<input type="text" id="vn" maxlength="30" placeholder="e.g. Cash clients in grace" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="vok">Save</button></div>`);
    const input = m.el.querySelector('#vn'); input.focus();
    const ok = () => {
      const name = input.value.trim(); if (!name) return input.focus();
      views.push({ name, q: $('#q').value.trim(), st: stSel.value || (chip === 'ending' ? '' : ''), src: $('#src').value, ending: chip === 'ending' });
      saveViews(views); chip = `v${views.length - 1}`; m.close(); paintChips(); toast('View saved.');
    };
    m.el.querySelector('#vok').onclick = ok; m.el.querySelector('[data-x]').onclick = m.close;
    input.onkeydown = (e) => { if (e.key === 'Enter') ok(); };
  };

  // ---- density ----
  const paintDensity = () => { const c = getDensity() === 'compact'; $('#density').innerHTML = `${icon('rows-3', 16)}${c ? 'Compact' : 'Comfortable'}`; };
  $('#density').onclick = () => { setDensity(getDensity() === 'compact' ? 'comfortable' : 'compact'); paintDensity(); };
  paintDensity();

  // ---- the table ----
  const visible = () => {
    const q = $('#q').value.trim().toLowerCase(), st = stSel.value, src = $('#src').value;
    const ending = chip === 'ending' || (chip.startsWith('v') && views[Number(chip.slice(1))]?.ending);
    return all.filter((b) => (!ending || soon(b)) && (!st || (b.state?.state || 'none') === st) && (!src || b.subscription?.source === src)
      && (!range || (b.state?.ends_at && b.state.ends_at.slice(0, 10) >= range.from && b.state.ends_at.slice(0, 10) <= range.to))
      && (!q || [b.name, b.owner_name, b.owner_email].some((x) => String(x || '').toLowerCase().includes(q))));
  };
  const paintPreview = () => {
    const b = all.find((x) => x.organization_id === picked);
    if (!b) { $('#prev').innerHTML = `<div class="empty-state">${`<span class="es-ic">${icon('store', 22)}</span>`}<b>Select a business</b><p>Its details show here. Double-click or press Open to see everything.</p></div>`; return; }
    const id = enc(b.organization_id), s = b.state?.state || 'none', n = daysUntil(b.state?.ends_at);
    $('#prev').innerHTML = `<div class="sec-head"><h2 style="overflow-wrap:anywhere">${esc(b.name || 'Unnamed')}</h2>${stateBadge(s)}</div>
      ${b.owner_email ? `<div class="kv"><span>Owner</span><span>${esc(b.owner_email)}</span></div>` : ''}
      <div class="kv"><span>Devices</span><span>${b.subscription ? `${b.seats_active} / ${b.subscription.devices_allowed}` : `${b.seats_active} in use`}</span></div>
      <div class="kv"><span>${s === 'trial' ? 'Trial ends' : 'Paid until'}</span><span>${fmtDate(b.state?.ends_at)}${n != null ? `<small class="cell-sub">${esc(dayPhrase(n))}</small>` : ''}</span></div>
      <div class="kv"><span>Paid via</span><span>${esc(b.subscription ? (SOURCES[b.subscription.source] || b.subscription.source) : '-')}</span></div>
      <div class="row-actions" style="margin-top:var(--sp-4)"><a class="btn primary" href="#/business/${id}">Open${icon('arrow-right', 16)}</a>
        ${b.subscription ? `<a class="btn" href="#/business/${id}/payments">${icon('banknote', 16)}Record payment</a><a class="btn" href="#/business/${id}/subscription">${icon('gift', 16)}Add days</a>${canWrite ? `<a class="btn" href="#/business/${id}/devices/edit-devices">${icon('smartphone', 16)}Edit devices</a>` : ''}`
          : `<a class="btn" href="#/onboard/${id}">${icon('user-plus', 16)}Set up plan</a>`}</div>`;
  };
  const paintBulk = () => {
    $('#bulk').hidden = sel.size === 0; $('#bulk-n').textContent = `${sel.size} selected`;
    const rows = visible(); const all_ = $('#sel-all'); all_.checked = rows.length > 0 && rows.every((b) => sel.has(b.organization_id));
    all_.indeterminate = !all_.checked && rows.some((b) => sel.has(b.organization_id));
  };
  function paint() {
    paintChips();
    const rows = visible();
    $('#count').textContent = `${rows.length} of ${all.length}`;
    $('#rows').innerHTML = rows.length ? rows.map((b) => {
      const id = enc(b.organization_id), n = daysUntil(b.state?.ends_at);
      return `<tr class="click ${picked === b.organization_id ? 'sel-row' : ''}" data-org="${esc(b.organization_id)}">
        <td class="chk"><input type="checkbox" data-sel="${esc(b.organization_id)}" aria-label="Select ${esc(b.name || 'business')}" ${sel.has(b.organization_id) ? 'checked' : ''} ${canWrite && b.subscription ? '' : 'disabled'} /></td>
        <td data-l="Business"><span><a class="rowlink" href="#/business/${id}"><b>${esc(b.name || 'Unnamed')}</b></a><span class="cell-sub">${esc(b.owner_email || b.owner_name || '')}</span></span></td>
        <td data-l="State">${stateBadge(b.state?.state || 'none')}</td>
        <td data-l="Devices" class="num">${b.subscription ? `${b.seats_active} / ${b.subscription.devices_allowed}` : `${b.seats_active} in use`}</td>
        <td data-l="Ends">${fmtDate(b.state?.ends_at)}${n != null ? `<span class="cell-sub">${esc(dayPhrase(n))}</span>` : ''}</td>
        <td data-l="Paid via">${esc(b.subscription ? (SOURCES[b.subscription.source] || b.subscription.source) : '-')}</td>
        <td class="ract"><button class="ic-btn" type="button" data-menu="${esc(b.organization_id)}" aria-label="Actions for ${esc(b.name || 'business')}" aria-haspopup="true">${icon('ellipsis', 18)}</button></td></tr>`; }).join('')
      : `<tr><td colspan="7" class="empty">${all.length ? emptyState({ icon: 'search', title: 'No businesses match', text: 'Try a different search or clear a filter.' }) : emptyState({ icon: 'store', title: 'No businesses yet', text: 'Businesses show up here once they register.', action: { label: 'Start onboarding', href: '#/onboard' } })}</td></tr>`;
    paintPreview(); paintBulk();
  }

  // row interactions: wide screens preview, small screens open; the name is always a real link
  $('#rows').onclick = (e) => {
    const tr = e.target.closest('tr[data-org]'); if (!tr) return;
    const menu = e.target.closest('[data-menu]'), box = e.target.closest('[data-sel]');
    if (box) { box.checked ? sel.add(box.dataset.sel) : sel.delete(box.dataset.sel); return paintBulk(); }
    if (menu) { e.stopPropagation(); return rowMenu(menu, all.find((x) => x.organization_id === menu.dataset.menu)); }
    if (e.target.closest('a')) return;
    if (isWide()) { picked = tr.dataset.org; $('#rows').querySelectorAll('tr').forEach((r) => r.classList.toggle('sel-row', r === tr)); paintPreview(); }
    else window.location.hash = `#/business/${enc(tr.dataset.org)}`;
  };
  $('#rows').ondblclick = (e) => { const tr = e.target.closest('tr[data-org]'); if (tr && !e.target.closest('input,button,a')) window.location.hash = `#/business/${enc(tr.dataset.org)}`; };
  $('#sel-all').onchange = (e) => { visible().forEach((b) => { if (b.subscription) (e.target.checked ? sel.add(b.organization_id) : sel.delete(b.organization_id)); }); paint(); };
  $('#bulk-clear').onclick = () => { sel.clear(); paint(); };

  // ---- "..." menu ----
  const closeMenu = () => { document.getElementById('row-menu')?.remove(); };
  function rowMenu(btn, b) {
    closeMenu();
    const id = enc(b.organization_id), r = btn.getBoundingClientRect();
    const m = document.createElement('div');
    m.className = 'menu row-menu'; m.id = 'row-menu'; m.setAttribute('role', 'menu');
    m.style.cssText = `left:auto;right:${Math.max(8, window.innerWidth - r.right)}px;top:${r.bottom + 4}px`;
    m.innerHTML = `<a href="#/business/${id}" role="menuitem">${icon('arrow-right', 18)}Open</a>
      ${b.subscription ? `<a href="#/business/${id}/payments" role="menuitem">${icon('banknote', 18)}Record payment</a><a href="#/business/${id}/subscription" role="menuitem">${icon('gift', 18)}Add free days</a>${canWrite ? `<a href="#/business/${id}/devices/edit-devices" role="menuitem">${icon('smartphone', 18)}Edit devices</a>` : ''}` : `<a href="#/onboard/${id}" role="menuitem">${icon('user-plus', 18)}Set up plan</a>`}
      ${b.owner_email ? `<button type="button" data-copy="${esc(b.owner_email)}" role="menuitem">${icon('copy', 18)}Copy email</button>` : ''}
      <button type="button" data-copy="${esc(b.organization_id)}" role="menuitem">${icon('copy', 18)}Copy id</button>`;
    document.body.appendChild(m);
    m.onclick = (e) => { e.stopPropagation(); const c = e.target.closest('[data-copy]'); if (c) copyText(c.dataset.copy); if (e.target.closest('a,button')) closeMenu(); };
    m.querySelector('a,button').focus();
    const off = (e) => { if (!e.target.closest || !e.target.closest('#row-menu')) { closeMenu(); document.removeEventListener('click', off, true); } };
    setTimeout(() => document.addEventListener('click', off, true), 0);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); }, { once: true });
  }

  // ---- bulk: add free days to every selected business ----
  if (canWrite) $('#bulk-days').onclick = () => {
    const m = modal(`<h3>Add free days</h3><p class="muted">To ${sel.size} business${sel.size === 1 ? '' : 'es'}: ${esc(all.filter((b) => sel.has(b.organization_id)).slice(0, 3).map((b) => b.name).join(', '))}${sel.size > 3 ? ` and ${sel.size - 3} more` : ''}.</p>
      <label>Days<input type="number" id="bd" min="1" max="3650" value="7" /></label><label>Reason<input type="text" id="bw" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="bgo">${holdLabel('gift', 'Hold to add')}</button></div>`);
    m.el.querySelector('[data-x]').onclick = m.close;
    onHold(m.el.querySelector('#bgo'), async () => {
      const days = Number(m.el.querySelector('#bd').value), why = m.el.querySelector('#bw').value;
      if (!(days >= 1)) throw new Error('Enter the number of days.');
      let ok = 0; const bad = [];
      for (const org of sel) {
        const { error } = await supabase.rpc('dev_grant_free_days', { p_org: org, p_days: days, p_reason: why });
        if (error) bad.push(all.find((b) => b.organization_id === org)?.name || org); else ok++;
      }
      m.close(); forgetBusinesses(); sel.clear();
      toast(bad.length ? `Added to ${ok}. Failed: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '...' : ''}` : `Added ${days} days to ${ok} business${ok === 1 ? '' : 'es'}.`, bad.length ? 'bad' : 'ok');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
  };

  mountDateRange($('#dr'), { label: 'Any end date', onChange: (v) => { range = v; chip = chip.startsWith('v') ? '' : chip; paint(); } });
  if (STATE_KEYS.includes(chip)) stSel.value = chip;
  $('#q').oninput = paint;
  stSel.onchange = () => { chip = stSel.value; paint(); };
  $('#src').onchange = paint;
  paint();
}
