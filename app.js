import { supabase } from './supabase.js';
import { loadFx } from './fx.js';
import { state } from './state.js';
import { $, $$, esc, toast, icon, skeleton, getDensity, setDensity, relTime } from './ui.js';
import { initPalette, openPalette, showShortcuts, modKey } from './palette.js';
import { getAttention, getAudit, humanAction } from './data.js';
import { VERSION } from './config.js';
import { autoEnhance } from './components/controls.js';
import { renderLogin, renderForcePin } from './views/auth.js';
import { renderOverview } from './views/overview.js';
import { renderBusinesses } from './views/businesses.js';
import { renderDataMap } from './views/datamap.js';
import { renderBusiness } from './views/business.js';
import { renderPricing } from './views/pricing.js';
import { renderAudit } from './views/audit.js';
import { renderSettings } from './views/settings.js';
import { renderOnboard } from './views/onboard.js';
import { renderAnalytics } from './views/analytics.js';
import { renderTerminal } from './views/terminal.js';

const root = document.getElementById('app');

// Menu groups: Work (daily), Money, System. NAV is the flat list the router and the palette use.
const GROUPS = [
  ['Work', [
    ['#/overview', 'Overview', renderOverview, 'layout-dashboard'],
    ['#/businesses', 'Businesses', renderBusinesses, 'store'],
    ['#/onboard', 'Onboard a client', renderOnboard, 'user-plus'],
  ]],
  ['Money', [
    ['#/analytics', 'Analytics', renderAnalytics, 'chart-column'],
    ['#/pricing', 'Pricing & rules', renderPricing, 'tag'],
  ]],
  ['System', [
    ['#/data-map', 'Data map', renderDataMap, 'rows-3'],
    ['#/audit', 'Audit log', renderAudit, 'scroll-text'],
    ['#/terminal', 'Terminal', renderTerminal, 'terminal'],
    ['#/settings', 'Settings', renderSettings, 'settings'],
  ]],
];
const NAV = GROUPS.flatMap(([g, items]) => items.map((it) => [...it, g]));
const railWide = () => { try { const v = localStorage.getItem('dd-rail'); return v ? v === 'wide' : window.innerWidth >= 1280; } catch (e) { return false; } };

async function loadAdmin() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { session: null };
  const { data, error } = await supabase.from('platform_admins').select('*').eq('user_id', session.user.id).maybeSingle();
  if (error || !data || data.disabled) return { session, admin: null };
  return { session, admin: data };
}

async function boot() {
  root.innerHTML = '<div class="splash">Loading...</div>';
  const { session, admin } = await loadAdmin();
  if (!session) return renderLogin(root);
  if (!admin) {
    await supabase.auth.signOut();
    return renderLogin(root, 'This account is not a developer account.');
  }
  state.admin = admin;
  await loadFx();
  if (!admin.pin_changed) return renderForcePin(root, admin, boot);
  renderShell();
}

function initials() { const n = (state.admin.display_name || state.admin.email || '?').trim(); return n.slice(0, 2).toUpperCase(); }

function renderShell() {
  root.innerHTML = `
    <div class="app-shell ${railWide() ? 'wide' : ''}">
      <aside class="sidebar" aria-label="Main navigation">
        <div class="rail-top"><button class="burger" id="rail-burger" type="button" aria-label="Collapse or expand the menu" aria-expanded="${railWide()}">${icon('menu', 28)}</button><img class="rail-logo" src="assets/logo.png" alt="" /></div>
        <nav class="rail-nav">${GROUPS.map(([g, items]) => `<div class="nav-group" role="group" aria-label="${esc(g)}"><span class="nav-cap">${esc(g)}</span>${items.map(([href, label, , ic]) => `<a class="rail-link" href="${href}" data-nav="${href}" aria-label="${esc(label)}">${icon(ic, 25)}<span class="rl-label">${esc(label)}</span><span class="tip">${esc(label)}</span></a>`).join('')}</div>`).join('')}</nav>
        <div class="rail-foot"><span class="ver">Devs ver${esc(VERSION)}</span></div>
      </aside>
      <aside class="nav-drawer" id="sb-drawer" aria-label="Main menu">
        <nav class="sb-nav">${GROUPS.map(([g, items]) => `<div class="sb-cap">${esc(g)}</div>${items.map(([href, label, , ic]) => `<a class="sb-link" href="${href}" data-nav="${href}">${icon(ic, 25)}<span>${esc(label)}</span></a>`).join('')}`).join('')}</nav>
        <div class="drawer-foot"><img src="assets/logo.png" alt="" /><span class="ver">Devs ver${esc(VERSION)}</span></div>
      </aside>
      <div class="sb-backdrop hidden" id="sb-backdrop"></div>
      <div class="main-content">
        <header class="top-bar">
          <div class="top-left">
            <button class="burger menu-btn" id="btn-menu" type="button" aria-label="Open menu" aria-expanded="false" aria-controls="sb-drawer">${icon('menu', 28)}</button>
            <div class="crumb"><span class="crumb-section" id="crumb-section"></span><span class="crumb-sep" aria-hidden="true">/</span><h2 id="crumb-title">Overview</h2></div>
          </div>
          <div class="top-right">
            <span class="test-chip" id="test-chip" hidden>${icon('flask-conical', 14)}Test</span>
            <button class="search-btn" id="btn-search" type="button" aria-label="Search">${icon('search', 18)}<span>Search</span><kbd>${esc(modKey)} K</kbd></button>
            <button class="ic-btn bell" id="btn-bell" type="button" aria-label="Notifications" aria-haspopup="true">${icon('bell', 20)}<span class="dot" id="bell-dot" hidden></span></button>
            <button class="avatar-btn" id="btn-account" type="button" aria-label="Account" aria-haspopup="true"><span class="avatar">${esc(initials())}</span></button>
          </div>
        </header>
        <div class="mode-banner" id="mode-banner"></div>
        <main id="view" class="view"></main>
      </div>
    </div>`;
  const drawer = $('#sb-drawer'), back = $('#sb-backdrop');
  const setDrawer = (open) => {
    drawer.classList.toggle('open', open); back.classList.toggle('hidden', !open);
    $('#btn-menu').setAttribute('aria-expanded', String(open));
  };
  $('#rail-burger').onclick = () => {
    const shell = $('.app-shell'); const wide = shell.classList.toggle('wide');
    $('#rail-burger').setAttribute('aria-expanded', String(wide));
    try { localStorage.setItem('dd-rail', wide ? 'wide' : 'slim'); } catch (e) { /* ignore */ }
  };
  $('#btn-menu').onclick = () => setDrawer(!drawer.classList.contains('open'));
  back.onclick = () => setDrawer(false);
  drawer.addEventListener('click', (e) => { if (e.target.closest('a')) setDrawer(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setDrawer(false); closeAccount(); closeBell(); } });

  $('#btn-account').onclick = (e) => { e.stopPropagation(); closeBell(); toggleAccount(); };
  $('#btn-search').onclick = () => openPalette();
  $('#btn-bell').onclick = (e) => { e.stopPropagation(); closeAccount(); toggleBell(); };
  document.addEventListener('click', (e) => { if (!e.target.closest('#acct-menu')) closeAccount(); if (!e.target.closest('#bell-menu')) closeBell(); });
  initPalette({ nav: NAV, actions: paletteActions() });
  refreshBell();
  paintMode();
  paintThemeColor();
  window.addEventListener('hashchange', route);
  route();
}

function closeAccount() { $('#acct-menu')?.remove(); }
function toggleAccount() {
  if ($('#acct-menu')) return closeAccount();
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const m = document.createElement('div');
  m.className = 'menu'; m.id = 'acct-menu'; m.setAttribute('role', 'menu');
  m.innerHTML = `<div class="who"><b>${esc(state.admin.display_name || state.admin.email)}</b><small>${esc(state.admin.email)}</small></div>
    <div class="cap">Mode</div>
    <div class="seg" id="seg-mode"><button type="button" data-mode="test" class="${state.mode === 'test' ? 'on' : ''}" aria-label="Test mode">${icon('flask-conical', 18)}Test</button><button type="button" data-mode="live" class="${state.mode === 'live' ? 'on' : ''}" aria-label="Live mode">${icon('radio', 18)}Live</button></div>
    <div class="cap">Theme</div>
    <div class="seg" id="seg-theme"><button type="button" data-theme="light" class="${dark ? '' : 'on'}" aria-label="Light theme">${icon('sun', 18)}</button><button type="button" data-theme="dark" class="${dark ? 'on' : ''}" aria-label="Dark theme">${icon('moon', 18)}</button></div>
    <div class="cap">Table density</div>
    <div class="seg" id="seg-density"><button type="button" data-density="comfortable" class="${getDensity() === 'comfortable' ? 'on' : ''}" aria-label="Comfortable rows">${icon('menu', 18)}Comfortable</button><button type="button" data-density="compact" class="${getDensity() === 'compact' ? 'on' : ''}" aria-label="Compact rows">${icon('rows-3', 18)}Compact</button></div>
    <button type="button" id="m-keys">${icon('keyboard', 18)}<span>Keyboard shortcuts</span></button>
    <button type="button" id="m-out">${icon('log-out', 18)}<span>Sign out</span></button>`;
  document.body.appendChild(m);
  m.addEventListener('click', (e) => e.stopPropagation());
  m.querySelectorAll('#seg-mode button').forEach((b) => { b.onclick = () => { state.setMode(b.dataset.mode); paintMode(); closeAccount(); route(); }; });
  m.querySelectorAll('#seg-theme button').forEach((b) => {
    b.onclick = () => {
      document.documentElement.setAttribute('data-theme', b.dataset.theme);
      try { localStorage.setItem('dd-theme', b.dataset.theme); } catch (e) { /* ignore */ }
      paintThemeColor();
      closeAccount();
    };
  });
  m.querySelectorAll('#seg-density button').forEach((b) => { b.onclick = () => { setDensity(b.dataset.density); closeAccount(); }; });
  m.querySelector('#m-keys').onclick = () => { closeAccount(); showShortcuts(); };
  m.querySelector('#m-out').onclick = async () => { await supabase.auth.signOut(); window.location.hash = ''; window.location.reload(); };
}

// ---- notifications: what needs attention right now (the same list as the Overview) ----
function closeBell() { $('#bell-menu')?.remove(); }
async function refreshBell(force = false) {
  const dot = $('#bell-dot'); if (!dot) return;
  try {
    const items = await getAttention(force);
    dot.hidden = !items.length; dot.textContent = items.length > 9 ? '9+' : String(items.length);
    $('#btn-bell').setAttribute('aria-label', items.length ? `Notifications, ${items.length} need attention` : 'Notifications');
  } catch (e) { dot.hidden = true; }
}
async function toggleBell() {
  if ($('#bell-menu')) return closeBell();
  const m = document.createElement('div');
  m.className = 'menu bell-menu'; m.id = 'bell-menu';
  m.innerHTML = '<div class="who"><b>Notifications</b></div><div class="bell-body"><i class="sk sk-line sk-w80" style="margin:12px"></i><i class="sk sk-line sk-w60" style="margin:12px"></i></div>';
  document.body.appendChild(m);
  m.addEventListener('click', (e) => { e.stopPropagation(); if (e.target.closest('a')) closeBell(); });
  let items = [], recent = [];
  try { [items, recent] = await Promise.all([getAttention(true), getAudit(true).then((r) => r.slice(0, 6)).catch(() => [])]); } catch (e) { m.querySelector('.bell-body').innerHTML = '<p class="muted" style="padding:12px;margin:0">Could not load.</p>'; return; }
  const dot = $('#bell-dot'); if (dot) { dot.hidden = !items.length; dot.textContent = items.length > 9 ? '9+' : String(items.length); }
  if (!$('#bell-menu')) return;
  let seen = 0; try { seen = Number(localStorage.getItem('dd-audit-seen') || 0); } catch (e) { /* ignore */ }
  const attn = items.length
    ? items.slice(0, 5).map((it) => `<a class="bell-row" href="${esc(it.href || it.act[1])}"><span class="attn-ic ${it.tone}">${icon(it.ic, 18)}</span><span class="attn-main"><b>${esc(it.name || it.title)}</b><span>${esc(it.sub)}</span></span></a>`).join('') + (items.length > 5 ? `<a class="bell-all" href="#/overview">See all ${items.length} on Overview</a>` : '')
    : `<div class="bell-empty">${icon('circle-check', 18)}Nothing needs attention.</div>`;
  const feed = recent.length
    ? `<div class="bell-cap">Recent changes</div>${recent.map((r) => `<a class="bell-row" href="#/audit"><span class="attn-ic">${icon('scroll-text', 18)}</span><span class="attn-main"><b>${esc(humanAction(r.action))}${Number(r.id) > seen ? ' <span class="badge info">New</span>' : ''}</b><span>${esc(r.actor_email || 'system')} · ${esc(relTime(r.at))}</span></span></a>`).join('')}<a class="bell-all" href="#/audit">Open audit log</a>`
    : '';
  m.querySelector('.bell-body').innerHTML = `<div class="bell-cap">Needs attention</div>${attn}${feed}`;
  if (recent.length) { try { localStorage.setItem('dd-audit-seen', String(Math.max(seen, ...recent.map((r) => Number(r.id) || 0)))); } catch (e) { /* ignore */ } }
}

function paletteActions() {
  const setTheme = (t) => { document.documentElement.setAttribute('data-theme', t); try { localStorage.setItem('dd-theme', t); } catch (e) { /* ignore */ } paintThemeColor(); };
  const dark = () => document.documentElement.getAttribute('data-theme') === 'dark';
  return [
    { label: 'Onboard a new client', icon: 'user-plus', kw: 'new add register start', run: () => { window.location.hash = '#/onboard'; } },
    { label: 'Switch theme', sub: 'Light or dark', icon: 'moon', kw: 'dark light theme', run: () => setTheme(dark() ? 'light' : 'dark') },
    { label: 'Switch to test mode', icon: 'flask-conical', kw: 'test mode sandbox', run: () => { state.setMode('test'); paintMode(); route(); refreshBell(true); } },
    { label: 'Switch to live mode', icon: 'radio', kw: 'live mode production', run: () => { state.setMode('live'); paintMode(); route(); refreshBell(true); } },
    { label: 'Toggle compact rows', icon: 'rows-3', kw: 'density compact comfortable tables', run: () => setDensity(getDensity() === 'compact' ? 'comfortable' : 'compact') },
    { label: 'Keyboard shortcuts', sub: '?', icon: 'keyboard', kw: 'help keys', run: showShortcuts },
    { label: 'Sign out', icon: 'log-out', kw: 'logout exit', run: async () => { await supabase.auth.signOut(); window.location.hash = ''; window.location.reload(); } },
  ];
}

// colours the phone's browser bar to match the top bar
function paintThemeColor() {
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', document.documentElement.getAttribute('data-theme') === 'dark' ? '#16181d' : '#ffffff');
}

function paintMode() {
  const test = state.mode === 'test';
  const chip = $('#test-chip'); if (chip) chip.hidden = !test;
  const banner = $('#mode-banner');
  if (banner) {
    banner.className = `mode-banner ${state.mode}`;
    banner.textContent = test ? 'Test mode: test prices and test businesses. No real money.' : '';
  }
}

async function route() {
  const hash = window.location.hash || '#/overview';
  const view = $('#view');
  if (!view) return;
  const isBiz = hash.startsWith('#/business/');
  const entry = isBiz ? NAV.find((n) => n[0] === '#/businesses') : (NAV.find(([href]) => hash.startsWith(href)) || NAV[0]);
  $$('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === entry[0]));
  $('#crumb-section').textContent = isBiz ? 'Businesses' : '';
  $('#crumb-title').textContent = isBiz ? 'Business' : entry[1];
  view.scrollTop = 0;
  view.classList.remove('enter');
  view.innerHTML = skeleton();
  try {
    if (isBiz) { const [org, tab, action] = hash.slice('#/business/'.length).split('/'); await renderBusiness(view, decodeURIComponent(org), tab || '', action || ''); }
    else await entry[2](view, decodeURIComponent(hash.split('/')[2] || ''));
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="notice bad">${esc(e?.message || 'This page could not be loaded.')}</div>`;
  }
  // a light fade and 8px rise once the content is in (skipped for reduced-motion users by the CSS)
  void view.offsetWidth;
  view.classList.add('enter');
  refreshBell();
}

setDensity(getDensity());
autoEnhance();
window.addEventListener('dd:signed-in', boot);
supabase.auth.onAuthStateChange((event) => { if (event === 'SIGNED_OUT') renderLogin(root); });
boot().catch((e) => { console.error(e); root.innerHTML = `<div class="splash">${esc(e?.message || 'Could not start.')}</div>`; });
