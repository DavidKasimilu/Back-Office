import { globalState } from './state.js';
import { hasRight } from './components/permissions.js';
import { ROUTE_RIGHT } from './components/rights.js';
import { blockingFeature } from './components/featureGate.js';
import { getThemeMode, setThemeMode } from './theme.js';

// ===========================================================================
// Sidebar navigation. ONE config drives everything: the markup, which items a
// role may see (via ROUTE_RIGHT), and which item is highlighted.
//
//   group   = { key, label, icon, items: [...] }            (accordion)
//           | { key, label, icon, sections: [{label, items, collapsible?}] }
//   single  = { key, label, icon, href }                    (direct link)
//   item    = { label, href, aliases?: ['#old-route'] }
//
// To add a page: add one line here and one route in router.js.
// ===========================================================================
const L = (label, href, extra = {}) => ({ label, href, ...extra });
const S = (tab) => `#sales-summary?tab=${tab}`;

export const NAV = [
  {
    key: 'dashboard', label: 'Dashboard', icon: 'layout-dashboard',
    items: [
      L('Dashboard', '#dashboard'),
      L('Sales summary', S('sales-summary')),
    ],
  },

  {
    key: 'sales', label: 'Sales', icon: 'receipt',
    items: [
      L('Sales summary', S('sales-summary')),
      L('Receipts', S('receipts')),
      L('Refunds', S('refunds')),
      L('Shifts', '#shifts'),
    ],
  },

  {
    key: 'reports', label: 'Reports', icon: 'trending-up',
    sections: [
      { label: 'Sales', collapsible: true, items: [
        L('Sales by product', S('sales-by-product')),
        L('Sales by category', S('sales-by-category')),
        L('Sales by discount', S('sales-by-discount')),
        L('Sales by payment type', S('sales-by-payment-type')),
        L('Taxes', S('taxes')),
        L('Charges', S('charges')),
      ] },
      { label: 'Advanced sales', collapsible: true, items: [
        L('Product wise receipts', S('product-wise-receipts')),
        L('Sales by trends', S('sales-by-trends')),
        L('Deleted receipts', S('deleted-receipts')),
        L('Order type wise sales', S('order-type-wise-sales')),
        L('Product wise tax', S('product-wise-tax')),
        L('Manual receipts', S('manual-receipts')),
        L('Sales by orders', S('sales-by-orders')),
        L('Product wise orders', S('product-wise-orders')),
        L('Sales by modifiers', S('sales-by-modifiers')),
        L('Product sales by other staff', S('product-sales-by-other-staff')),
        L('Ecommerce sales', S('ecommerce-sales')),
      ] },
      { label: 'Exceptions', collapsible: true, items: [
        L('Product wise deleted receipts', S('product-wise-deleted-receipts')),
        L('Refund and credit notes', S('refund-and-credit-notes')),
        L('Deleted products in open orders', S('deleted-products-in-open-orders')),
      ] },
      { label: 'Inventory', collapsible: true, items: [
        L('History', '#inventory-history-report'),
        L('Expiry', '#inventory-expiry-report'),
        L('Valuation', '#inventory-valuation-report'),
        L('Summary', '#inventory-summary-report'),
        L('Backdated', '#backdate-inventory-report'),
        L('Supplier credit settlements', '#supplier-credit-settlements-report'),
      ] },
    ],
  },

  {
    key: 'catalog', label: 'Catalog', icon: 'package',
    items: [
      L('Products', '#products'),
      L('Categories', '#categories'),
      L('Modifiers', '#modifiers'),
      L('Units / measurements', '#measurements'),
      L('Deleted items', '#deleted-items'),
    ],
  },

  {
    key: 'inventory', label: 'Inventory', icon: 'boxes',
    sections: [
      { label: 'Stock', items: [
        L('Available inventory', '#available-inventory'),
        L('Inventory counts', '#inventory-counts'),
        L('Stock adjustments (SA)', '#stock-adjustments'),
        L('Transfer of goods (TOG)', '#transfer-of-goods'),
        L('Productions', '#productions'),
      ] },
      { label: 'Purchasing', items: [
        L('Purchase orders (PO)', '#purchase-orders'),
        L('Goods received (GRN)', '#goods-received-note'),
        L('Purchase returns (PRN)', '#purchase-return-note'),
        L('Suppliers', '#suppliers'),
        L('Supplier credit', '#supplier-credit-management'),
      ] },
    ],
  },

  {
    key: 'customers', label: 'Customers', icon: 'users',
    items: [
      L('Customers', '#customers'),
      L('Loyalty', '#loyalty'),
      // "Debtor management" and "Debtor" were two links to the same page
      L('Debtors', '#debtor-management', { aliases: ['#debtor'] }),
      // Credit settlements (customer + supplier) duplicated Debtors and Supplier credit, so it has no menu entry.
      // Its routes (#credit-settlements, #settlement-by-payment-types) still work for old bookmarks.
    ],
  },

  {
    key: 'pricing', label: 'Pricing', icon: 'tag',
    items: [
      L('Discount plans', '#discount-plans'),
      L('Pricing plans', '#pricing-plans'),
      L('Price change', '#price-change'),
    ],
  },

  {
    key: 'team', label: 'Team', icon: 'users-round',
    items: [
      L('Employees', '#employees'),
      L('Roles & permissions', '#access-rights'),
      L('Service staff', '#other-staff'),
      L('Service staff commissions', '#staff-commissions'),
      L('Access logs', '#access-logs'),
    ],
  },
];

// pinned to the bottom, above the user menu
const SETTINGS = { key: 'settings', label: 'Settings', icon: 'sliders-horizontal', href: '#settings?section=shops' };

// ---------------------------------------------------------------------------
// Lookup helpers (also used by the router for the breadcrumb)
// ---------------------------------------------------------------------------
const baseOf = (href) => href.split('?')[0];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function entries() {
  const out = [];
  [...NAV, SETTINGS].forEach((node) => {
    if (node.href) { out.push({ item: node, group: node, section: null, single: true }); return; }
    if (node.items) node.items.forEach((item) => out.push({ item, group: node, section: null }));
    if (node.sections) node.sections.forEach((section) => section.items.forEach((item) => out.push({ item, group: node, section })));
  });
  return out;
}

function matches(item, hash) {
  const [hb, hq] = hash.split('?');
  if (![baseOf(item.href), ...(item.aliases || [])].includes(hb)) return false;
  if (hb === '#sales-summary') {
    // the sales pages are tabs of one route: compare the tab too (default tab = sales-summary)
    const want = new URLSearchParams(item.href.split('?')[1] || '').get('tab');
    const have = new URLSearchParams(hq || '').get('tab') || 'sales-summary';
    return want === have;
  }
  return true;
}

/** Which nav entry a hash belongs to. `crumb` is the section label shown in the top bar ('' for single links). */
export function findNavContext(hash) {
  const found = entries().find((e) => matches(e.item, hash || '#dashboard'));
  if (!found) return null;
  const same = found.item.label.toLowerCase() === found.group.label.toLowerCase();
  return { ...found, crumb: found.single || same ? '' : found.group.label };
}

// ---------------------------------------------------------------------------
// Markup
//   rail    : slim always-visible icon strip. Burger on top; click a group icon -> floating list.
//   drawer  : the full labelled menu. Opens from the burger, closes on pick / outside click / Esc.
//   flyout  : the floating list for one group, built on demand.
// All three are generated from the same NAV config above.
// ---------------------------------------------------------------------------
const icon = (name, cls = '') => `<i data-lucide="${name}" class="${cls}"></i>`;
const rightAttr = (href) => (ROUTE_RIGHT[baseOf(href)] ? ` data-right="${ROUTE_RIGHT[baseOf(href)]}"` : '');

// ---- drawer (labelled, accordion) ----
const leaf = (item) =>
  `<a class="sb-link sb-leaf" href="${esc(item.href)}"${rightAttr(item.href)}><span class="sb-label">${esc(item.label)}</span></a>`;

const single = (node) =>
  `<a class="sb-link" href="${esc(node.href)}"${rightAttr(node.href)}>${icon(node.icon)}<span class="sb-label">${esc(node.label)}</span></a>`;

function sectionHtml(section) {
  const items = section.items.map(leaf).join('');
  if (!section.collapsible) {
    return `<div class="sb-section"><div class="sb-section-label">${esc(section.label)}</div>${items}</div>`;
  }
  return `<div class="sb-section">
      <button type="button" class="sb-section-head" aria-expanded="false">
        <span>${esc(section.label)}</span>${icon('chevron-down', 'sb-chevron')}
      </button>
      <div class="sb-section-items">${items}</div>
    </div>`;
}

function groupHtml(group) {
  const body = group.items ? group.items.map(leaf).join('') : group.sections.map(sectionHtml).join('');
  return `<div class="sb-group" data-group="${group.key}">
      <button type="button" class="sb-link sb-group-head" aria-expanded="false">
        ${icon(group.icon)}<span class="sb-label">${esc(group.label)}</span>${icon('chevron-down', 'sb-chevron')}
      </button>
      <div class="sb-children">${body}</div>
    </div>`;
}

const drawerHtml = () => `
  <nav class="sb-nav" id="sb-nav" aria-label="Main navigation">
    ${[...NAV, SETTINGS].map((n) => (n.href ? single(n) : groupHtml(n))).join('')}
  </nav>`;

// ---- rail (icons only) ----
const railSingle = (node) =>
  `<a class="rail-link" href="${esc(node.href)}" data-key="${node.key}" data-tooltip="${esc(node.label)}" aria-label="${esc(node.label)}"${rightAttr(node.href)}>${icon(node.icon)}</a>`;

const railGroup = (group) =>
  `<button type="button" class="rail-link rail-group" data-key="${group.key}" data-tooltip="${esc(group.label)}" aria-label="${esc(group.label)}" aria-haspopup="true" aria-expanded="false">${icon(group.icon)}</button>`;

const railHtml = () => `
  <div class="rail-top">
    <button type="button" class="rail-burger" id="btn-menu" aria-label="Open menu" aria-expanded="false" aria-controls="sb-drawer">${icon('menu')}</button>
  </div>
  <nav class="rail-nav" aria-label="Quick navigation">
    ${NAV.map((n) => (n.href ? railSingle(n) : railGroup(n))).join('')}
  </nav>
  <div class="rail-footer">
    ${railSingle(SETTINGS)}
  </div>`;

// ---- flyout (one group's pages) ----
const flyLeaf = (item) =>
  `<a class="fly-link" href="${esc(item.href)}"${rightAttr(item.href)}>${esc(item.label)}</a>`;

const flySection = (s) => (s.collapsible
  ? `<div class="fly-section fly-acc">
      <button type="button" class="fly-acc-head" aria-expanded="false"><span>${esc(s.label)}</span>${icon('chevron-down', 'sb-chevron')}</button>
      <div class="fly-acc-items">${s.items.map(flyLeaf).join('')}</div>
    </div>`
  : `<div class="fly-section"><div class="fly-label">${esc(s.label)}</div>${s.items.map(flyLeaf).join('')}</div>`);

function flyoutHtml(group) {
  const body = group.items ? group.items.map(flyLeaf).join('') : group.sections.map(flySection).join('');
  return `<div class="fly-title">${esc(group.label)}</div>${body}`;
}

// ---- top bar: single circular avatar trigger, far right ----
const topAccountHtml = () => `
  <button type="button" class="top-avatar-btn js-user-trigger" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">
    <span class="um-avatar" data-um-avatar>?</span>
  </button>`;

// ---- account menu (one instance; placed next to whichever button opened it) ----
const userMenuHtml = () => `
  <div class="um-head">
    <span class="um-avatar" data-um-avatar>?</span>
    <div class="um-head-text">
      <div class="um-head-name" data-um-role>-</div>
      <div class="um-head-email" data-um-email></div>
      <div class="um-head-shop"><i data-lucide="store"></i><span data-um-shop></span></div>
    </div>
  </div>
  <div class="um-row">
    <span>Theme</span>
    <div class="um-seg" role="radiogroup" aria-label="Theme">
      <button type="button" data-theme-set="light" aria-label="Light" title="Light">${icon('sun')}</button>
      <button type="button" data-theme-set="dark" aria-label="Dark" title="Dark">${icon('moon')}</button>
      <button type="button" data-theme-set="system" aria-label="System" title="System">${icon('monitor')}</button>
    </div>
  </div>
  <button type="button" class="um-item hidden" id="btn-open-profile" data-um-admin-only role="menuitem">${icon('user')}<span>My profile</span></button>
  <button type="button" class="um-item um-danger" id="btn-logout" role="menuitem">${icon('log-out')}<span>Logout</span></button>`;

// ---------------------------------------------------------------------------
// Behaviour
// ---------------------------------------------------------------------------
let rail; let drawer; let flyout; let backdrop; let topToggle; let userMenu; let tip;
let flyoutOwner = null; let userTrigger = null; let drawerOpener = null;
let railOpener = null;
const desktop = window.matchMedia('(min-width: 1024px)');

const allowed = (el) => !el.dataset.right || hasRight(el.dataset.right);
const itemAllowed = (item) => { const r = ROUTE_RIGHT[baseOf(item.href)]; return (!r || hasRight(r)) && !blockingFeature(item.href); };
const groupItems = (g) => (g.items || g.sections.flatMap((s) => s.items));
const groupAllowed = (g) => !globalState.user || groupItems(g).some(itemAllowed);
const ENTRY_BY_HREF = new Map(entries().map((e) => [e.item.href, e]));
const isActiveHref = (href, hash) => { const e = ENTRY_BY_HREF.get(href); return !!e && matches(e.item, hash); };

/* ---------- tooltip (rail icons only) ---------- */
function showTip(el) {
  if (!desktop.matches || el.classList.contains('open') || !el.dataset.tooltip) return;
  const r = el.getBoundingClientRect();
  tip.textContent = el.dataset.tooltip;
  tip.style.left = `${r.right + 10}px`;
  tip.style.top = `${r.top + r.height / 2}px`;
  tip.classList.remove('hidden');
}
function hideTip() { tip?.classList.add('hidden'); }

/* ---------- drawer ---------- */
function setOpen(el, on) {
  el.classList.toggle('open', on);
  el.querySelector(':scope > .sb-group-head, :scope > .sb-section-head')?.setAttribute('aria-expanded', String(on));
}
function openGroup(group) {
  drawer.querySelectorAll('.sb-group.open').forEach((g) => { if (g !== group) setOpen(g, false); });
  setOpen(group, true);
}
function openSection(section) {
  const group = section.closest('.sb-group');
  group.querySelectorAll('.sb-section.open').forEach((s) => { if (s !== section) setOpen(s, false); });
  setOpen(section, true);
}

const drawerIsOpen = () => drawer.classList.contains('open');

function setDrawer(open, opener) {
  if (open === drawerIsOpen()) return;
  if (open) {
    closeFlyout(); toggleUserMenu(false); hideTip();
    drawerOpener = opener || document.activeElement;
  }
  drawer.classList.toggle('open', open);
  backdrop.classList.toggle('hidden', !open);
  document.getElementById('btn-menu')?.setAttribute('aria-expanded', String(open));
  topToggle?.setAttribute('aria-expanded', String(open));
  if (open) {
    drawer.querySelectorAll('.sb-group.open, .sb-section.open').forEach((el) => setOpen(el, false));   // every drop-down starts closed
    syncActiveNav();                                   // highlights the page you are on, expands nothing
    drawer.querySelector('.sb-link')?.focus();
  } else {
    drawerOpener?.focus?.();
    drawerOpener = null;
  }
}

/* ---------- phone / tablet: the burger slides in the icon rail ---------- */
const railIsOpen = () => rail.classList.contains('open');
function setRail(open, opener) {
  if (open === railIsOpen()) return;
  if (open) { closeFlyout(); toggleUserMenu(false); railOpener = opener || document.activeElement; }
  rail.classList.toggle('open', open);
  backdrop.classList.toggle('hidden', !open);
  topToggle?.setAttribute('aria-expanded', String(open));
  if (!open) { closeFlyout(); railOpener?.focus?.(); railOpener = null; }
}
/** One entry point for every burger: the labelled drawer on a computer, the icon rail on a phone. */
const menuIsOpen = () => (desktop.matches ? drawerIsOpen() : railIsOpen());
const setMenu = (open, opener) => (desktop.matches ? setDrawer(open, opener) : setRail(open, opener));
const closeMenus = () => { setDrawer(false); setRail(false); };

/* ---------- flyout ---------- */
function placeFlyout() {
  if (!flyoutOwner) return;
  const r = flyoutOwner.getBoundingClientRect();
  const h = flyout.offsetHeight;
  flyout.style.left = `${r.right + 10}px`;
  flyout.style.top = `${Math.max(12, Math.min(r.top, window.innerHeight - h - 12))}px`;
}
function openFlyout(btn) {
  const group = NAV.find((n) => n.key === btn.dataset.key);
  if (!group) return;
  if (flyoutOwner === btn) { closeFlyout(); return; }          // second click toggles it shut
  closeFlyout(); toggleUserMenu(false); hideTip();

  flyout.innerHTML = flyoutHtml(group);
  window.lucide?.createIcons({ root: flyout });
  flyout.querySelectorAll('[data-right]').forEach((a) => a.classList.toggle('hidden', !allowed(a)));
  flyout.querySelectorAll('.fly-section').forEach((s) => s.classList.toggle('hidden', !s.querySelector('.fly-link:not(.hidden)')));
  const hash = window.location.hash || '#dashboard';
  flyout.querySelectorAll('.fly-link').forEach((a) => {
    const on = isActiveHref(a.getAttribute('href'), hash);
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page');
  });

  flyout.style.visibility = 'hidden';
  flyout.classList.remove('hidden');
  flyoutOwner = btn;
  placeFlyout();
  flyout.style.visibility = '';
  btn.classList.add('open');
  btn.setAttribute('aria-expanded', 'true');
}
function closeFlyout() {
  if (!flyoutOwner) return;
  flyoutOwner.classList.remove('open');
  flyoutOwner.setAttribute('aria-expanded', 'false');
  flyoutOwner = null;
  flyout.classList.add('hidden');
}

/* ---------- active state ---------- */
/** Highlight the page you are on: drawer link, rail icon, and open the drawer group that holds it. */
export function syncActiveNav(hash = window.location.hash || '#dashboard') {
  if (!drawer) return;
  const ctx = findNavContext(hash);

  drawer.querySelectorAll('a.sb-link.active').forEach((a) => { a.classList.remove('active'); a.removeAttribute('aria-current'); });
  drawer.querySelectorAll('.sb-group.has-active').forEach((g) => g.classList.remove('has-active'));
  rail.querySelectorAll('.rail-link.active').forEach((a) => { a.classList.remove('active'); a.removeAttribute('aria-current'); });
  rail.querySelectorAll('.rail-link.has-active').forEach((a) => a.classList.remove('has-active'));
  if (!ctx) return;

  // rail: highlight the icon of the section you are in
  const railEl = rail.querySelector(`.rail-link[data-key="${ctx.group.key}"]`);
  if (railEl) {
    if (railEl.tagName === 'A') { railEl.classList.add('active'); railEl.setAttribute('aria-current', 'page'); }
    else railEl.classList.add('has-active');
  }

  // drawer: highlight the page link and expand its group
  const link = [...drawer.querySelectorAll('a.sb-link')].find((a) => isActiveHref(a.getAttribute('href'), hash));
  if (!link) return;
  link.classList.add('active');
  link.setAttribute('aria-current', 'page');
  const group = link.closest('.sb-group');
  if (group) {
    group.classList.add('has-active');      // marks the group; the drop-down itself stays closed until tapped
  }
}

/* ---------- rights ---------- */
function applyRights() {
  if (!globalState.user) return;
  // drawer links + rail single links
  [drawer, rail].forEach((root) => root.querySelectorAll('a.sb-link[href^="#"]').forEach((el) => el.classList.toggle('hidden', !allowed(el) || !!blockingFeature(el.getAttribute('href')))));
  drawer.querySelectorAll('.sb-section').forEach((s) => s.classList.toggle('hidden', !s.querySelector('.sb-leaf:not(.hidden)')));
  drawer.querySelectorAll('.sb-group').forEach((g) => g.classList.toggle('hidden', !g.querySelector('.sb-leaf:not(.hidden)')));
  // rail group icons: hide when the role may open none of the pages inside
  rail.querySelectorAll('.rail-group').forEach((b) => {
    const g = NAV.find((n) => n.key === b.dataset.key);
    b.classList.toggle('hidden', !groupAllowed(g));
  });
}

/* ---------- account ---------- */
function updateUser(state) {
  const email = state.user?.email || '';
  const rawRole = (state.accessRole?.name || state.role || '').trim();
  const role = rawRole ? rawRole.charAt(0).toUpperCase() + rawRole.slice(1) : 'Account';   // the avatar and menu show the ROLE (Admin, Owner, Cashier...), not the person's name
  const shopName = state.activeShop?.name || 'Main Branch';
  document.querySelectorAll('[data-um-role]').forEach((e) => { e.textContent = role; });
  document.querySelectorAll('[data-um-email]').forEach((e) => { e.textContent = email; });
  document.querySelectorAll('[data-um-shop]').forEach((e) => { e.textContent = shopName; });
  document.querySelectorAll('[data-um-avatar]').forEach((e) => { e.textContent = role.charAt(0).toUpperCase(); });
  // Profile & preferences: business owner / administrators only. Hidden for every other employee (and until the role is known).
  const isOwnerOrAdmin = ['admin', 'owner'].includes(state.role);
  document.querySelectorAll('[data-um-admin-only]').forEach((e) => { e.classList.toggle('hidden', !isOwnerOrAdmin); });
}

function syncThemeButtons() {
  const mode = getThemeMode();
  userMenu.querySelectorAll('[data-theme-set]').forEach((b) => {
    const on = b.dataset.themeSet === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  });
}

function toggleUserMenu(open, trigger) {
  if (!userMenu) return;
  const wasOpen = !userMenu.classList.contains('hidden');
  if (open === undefined) open = !(wasOpen && userTrigger === trigger);
  userTrigger?.setAttribute('aria-expanded', 'false');
  if (!open) { userMenu.classList.add('hidden'); userTrigger = null; return; }

  closeFlyout(); hideTip(); syncThemeButtons();
  userTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  userMenu.style.visibility = 'hidden';
  userMenu.classList.remove('hidden');
  const r = trigger.getBoundingClientRect();
  const w = userMenu.offsetWidth; const h = userMenu.offsetHeight;
  const inRail = !!trigger.closest('#main-sidebar');
  const inTopBar = !!trigger.closest('.top-bar');
  let left; let top;
  if (inRail) { left = r.right + 10; top = r.bottom - h; }            // beside the rail
  else if (inTopBar) { left = r.right - w; top = r.bottom + 10; }      // under the top-bar avatar, right-aligned
  else { left = r.left; top = r.top - h - 8; }                        // above the drawer footer button
  userMenu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - w - 8))}px`;
  userMenu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - h - 8))}px`;
  userMenu.style.visibility = '';
}

/** Call whenever user / role / rights change. */
export function refreshNav(state = globalState) {
  if (!drawer || !state?.user) return;
  updateUser(state);
  applyRights();
}

export function initNav() {
  rail = document.getElementById('main-sidebar');
  drawer = document.getElementById('sb-drawer');
  flyout = document.getElementById('sb-flyout');
  backdrop = document.getElementById('sb-backdrop');
  topToggle = document.getElementById('btn-toggle-sidebar');
  if (!rail || !drawer || !flyout) return;

  rail.innerHTML = railHtml();
  drawer.innerHTML = drawerHtml();

  const topAccount = document.getElementById('top-bar-account');
  if (topAccount) {
    topAccount.innerHTML = topAccountHtml();
    topAccount.querySelector('.js-user-trigger').addEventListener('click', (e) => toggleUserMenu(undefined, e.currentTarget));
  }

  userMenu = document.createElement('div');
  userMenu.className = 'um-menu hidden';
  userMenu.id = 'user-menu';
  userMenu.setAttribute('role', 'menu');
  userMenu.innerHTML = userMenuHtml();
  document.body.appendChild(userMenu);

  tip = document.createElement('div');
  tip.className = 'sb-tip hidden';
  document.body.appendChild(tip);

  // ---- rail: burger opens the drawer; group icons open a floating list ----
  rail.addEventListener('click', (e) => {
    if (e.target.closest('#btn-menu')) { setDrawer(!drawerIsOpen(), e.target.closest('#btn-menu')); return; }
    const group = e.target.closest('.rail-group');
    if (group) { openFlyout(group); return; }
    const user = e.target.closest('.js-user-trigger');
    if (user) { toggleUserMenu(undefined, user); return; }
    if (e.target.closest('a.rail-link')) { closeFlyout(); hideTip(); if (!desktop.matches) setRail(false); }
  });
  rail.addEventListener('mouseover', (e) => { const el = e.target.closest('[data-tooltip]'); if (el) showTip(el); });
  rail.addEventListener('mouseout', (e) => { if (e.target.closest('[data-tooltip]')) hideTip(); });
  rail.addEventListener('focusin', (e) => { const el = e.target.closest('[data-tooltip]'); if (el) showTip(el); });
  rail.addEventListener('focusout', hideTip);

  // ---- floating list: choosing a page closes it ----
  flyout.addEventListener('click', (e) => {
    const head = e.target.closest('.fly-acc-head');
    if (head) {                                              // long lists (Reports): tap a heading to open it
      const sec = head.closest('.fly-acc');
      const on = !sec.classList.contains('open');
      sec.classList.toggle('open', on);
      head.setAttribute('aria-expanded', String(on));
      placeFlyout();
      return;
    }
    if (e.target.closest('a.fly-link')) { closeFlyout(); if (!desktop.matches) setRail(false); }
  });

  // ---- drawer: accordion; choosing a page retracts it ----
  drawer.addEventListener('click', (e) => {
    const head = e.target.closest('.sb-group-head');
    if (head) {
      const group = head.closest('.sb-group');
      if (group.classList.contains('open')) setOpen(group, false); else openGroup(group);
      return;
    }
    const sec = e.target.closest('.sb-section-head');
    if (sec) {
      const section = sec.closest('.sb-section');
      if (section.classList.contains('open')) setOpen(section, false); else openSection(section);
      return;
    }
    const user = e.target.closest('.js-user-trigger');
    if (user) { toggleUserMenu(undefined, user); return; }
    if (e.target.closest('a.sb-link')) setDrawer(false);
  });

  // ---- account menu ----
  userMenu.addEventListener('click', (e) => {
    const theme = e.target.closest('[data-theme-set]');
    if (theme) { setThemeMode(theme.dataset.themeSet); syncThemeButtons(); return; }
    // profile / sign out are bound in app.js by id: just close the menu and the drawer
    if (e.target.closest('.um-item')) { toggleUserMenu(false); closeMenus(); }
  });

  // ---- phones / tablets: no rail, the top-bar burger opens the drawer ----
  topToggle?.addEventListener('click', () => setMenu(!menuIsOpen(), topToggle));

  // ---- click outside: closes the drawer, the floating list and the account menu ----
  backdrop?.addEventListener('click', closeMenus);
  document.addEventListener('click', (e) => {
    if (flyoutOwner && !e.target.closest('#sb-flyout') && !e.target.closest('.rail-group')) closeFlyout();
    if (userTrigger && !e.target.closest('.um-menu') && !e.target.closest('.js-user-trigger')) toggleUserMenu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (flyoutOwner) { const b = flyoutOwner; closeFlyout(); b.focus(); return; }
    if (userTrigger) { const t = userTrigger; toggleUserMenu(false); t.focus(); return; }
    if (drawerIsOpen() || railIsOpen()) closeMenus();
  });
  desktop.addEventListener?.('change', () => { closeFlyout(); toggleUserMenu(false); closeMenus(); hideTip(); });
  window.addEventListener('resize', () => { closeFlyout(); hideTip(); });
  rail.querySelector('.rail-nav')?.addEventListener('scroll', () => { closeFlyout(); hideTip(); });

  if (window.lucide) window.lucide.createIcons({ root: document.body });
  syncActiveNav();
}
