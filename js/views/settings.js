import { isEmailEnabled } from '../components/addons.js';
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { hasRight } from '../components/permissions.js';
import {
  renderBillingPane,
  renderTaxesPane,
  renderSoftwareSetupPane,
  renderAddonAppsPane,
  renderOrderTypesPane,
  renderServiceAreasPane,
  renderCurrencyPane,
  renderEmailNotificationsPane,
} from './settings/systemModules.js';
import {
  renderReceiptDesignerPane,
  renderQrReceiptPane,
  renderPaymentTypesPane,
} from './settings/receiptAndPayments.js';
import {
  renderShopsPane,
  renderPosDevicesPane,
  renderPrintersPane,
} from './settings/shopsAndDevices.js';
import {
  renderSalesOperations,
  renderPaymentTax,
  renderRetailSetup,
  renderRestaurantSetup,
  renderBusinessSettings,
  renderKotGroups,
  renderKotNotes,
  renderDrawerReasons,
  renderEmbeddedBarcodes,
  renderSubscriptions,
  renderPaymentMethod,
} from './settings/settingsPanes.js';
import { renderAppearancePane } from './settings/appearancePane.js';
import { renderSupportPane } from './settings/supportPane.js';

// ---------------------------------------------------------------------------
// Settings. Opens straight on Shops. Left: four groups (accordion). Right: the chosen page.
//   #settings?section=shops | pos-devices | sales-ops | payment-tax | retail | restaurant | business | billing | appearance
// Pages opened from a "Manage" / "Set up" button are sub-pages with a Back link.
// ---------------------------------------------------------------------------

export const GROUPS = [
  {
    key: 'shops-devices', label: 'Shops & POS devices', icon: 'store', color: 'c1',
    items: [
      { key: 'shops', label: 'Shops', icon: 'store', title: 'Shops' },
      { key: 'pos-devices', label: 'POS devices', icon: 'monitor-smartphone', title: 'POS devices' },
    ],
  },
  {
    key: 'pos-ops', label: 'POS & operations', icon: 'calculator', color: 'c2',
    items: [
      { key: 'sales-ops', label: 'Sales & operation settings', icon: 'shopping-cart', title: 'POS & operations' },
      { key: 'payment-tax', label: 'Payment & tax settings', icon: 'banknote', title: 'POS & operations' },
      { key: 'retail', label: 'Retail business setup', icon: 'shopping-basket', title: 'POS & operations' },
      { key: 'restaurant', label: 'Restaurant & kitchen setup', icon: 'utensils', title: 'POS & operations' },
    ],
  },
  {
    key: 'business-settings', label: 'Business settings', icon: 'briefcase', color: 'c3',
    items: [{ key: 'business', label: 'Business settings', icon: 'briefcase', title: 'Business settings' }],
  },
  {
    key: 'billing-group', label: 'Billing & subscriptions', icon: 'credit-card', color: 'c4',
    items: [{ key: 'billing', label: 'Billing & subscriptions', icon: 'credit-card', title: 'Subscriptions' }],
  },
  {
    key: 'appearance-group', label: 'Appearance', icon: 'palette', color: 'c1',
    items: [{ key: 'appearance', label: 'Appearance', icon: 'palette', title: 'Appearance' }],
  },
  {
    key: 'support-group', label: 'Help & support', icon: 'life-buoy', color: 'c2',
    items: [{ key: 'support', label: 'Help & support', icon: 'life-buoy', title: 'Help & support' }],
  },
];

// pages opened from a button: which menu item they belong to
const PARENT = {
  'drawer-reasons': 'sales-ops',
  'payment-types': 'payment-tax', taxes: 'payment-tax', 'manage-currency': 'payment-tax',
  'embedded-barcodes': 'retail',
  'kot-groups': 'restaurant', 'kot-notes': 'restaurant', 'order-types': 'restaurant', 'service-areas': 'restaurant',
  'design-receipt': 'business', 'qr-receipt': 'business', 'software-setup': 'business',
  'email-notifications': 'business', 'addon-apps': 'business',
  'billing-plans': 'billing',
};

// links from the old Settings menu keep working
const LEGACY = { features: 'sales-ops' };

const allItems = GROUPS.flatMap((g) => g.items.map((i) => ({ ...i, group: g.key })));
const itemOf = (key) => allItems.find((i) => i.key === key);

export async function mount(container, _tab, queryParams = null) {
  let section = queryParams?.get('section') || 'shops';
  section = LEGACY[section] || section;
  if (!itemOf(section) && !PARENT[section]) section = 'shops';

  let preset = {};
  let settingsRow = null;
  let paneCleanup = null;
  const canManage = hasRight('settings.manage');

  async function loadSettingsRow() {
    if (!globalState.activeShopId) return;
    const { data } = await supabase.from('store_settings').select('*').eq('shop_id', globalState.activeShopId).maybeSingle();
    // this shop's own switches replace whatever the previous shop left in memory
    settingsRow = data || null;
    globalState.replaceFeatures(data?.features || {});
  }

  const menuKey = () => PARENT[section] || section;

  function setTitle() {
    const el = document.getElementById('current-view-title');
    if (el) el.textContent = itemOf(menuKey())?.title || 'Settings';
  }

  function go(next, nextPreset = {}) {
    section = next;
    preset = nextPreset;
    history.replaceState(null, '', `#settings?section=${next}`);
    renderNav();
    showPane();
    window.scrollTo({ top: 0 });
  }

  const ctx = () => ({
    canManage,
    go,
    shopName: globalState.activeShop?.name || globalState.activeShopName || '',
    onShopSwitched: () => { renderNav(); showPane(); },
  });

  // ---- layout --------------------------------------------------------------
  const openGroups = new Set([itemOf(menuKey())?.group].filter(Boolean));

  function renderNav() {
    const nav = container.querySelector('#st-nav');
    const active = menuKey();
    nav.innerHTML = GROUPS.map((g) => `
      <div class="st-group ${openGroups.has(g.key) ? 'open' : ''}" data-group="${g.key}">
        <button type="button" class="st-group-head" data-group-toggle="${g.key}">
          <span class="st-group-icon ${g.color}"><i data-lucide="${g.icon}"></i></span>
          <span class="st-group-label">${g.label}</span>
          <i data-lucide="chevron-down" class="st-chevron"></i>
        </button>
        <div class="st-sub">
          ${g.items.map((i) => `
            <button type="button" class="st-sub-item ${active === i.key ? 'active' : ''}" data-section="${i.key}">
              <i data-lucide="${i.icon}"></i><span>${i.label}</span>
            </button>`).join('')}
        </div>
      </div>`).join('');

    nav.querySelectorAll('[data-group-toggle]').forEach((b) => {
      b.onclick = () => {
        const key = b.dataset.groupToggle;
        const group = GROUPS.find((g) => g.key === key);
        // a group with a single page opens that page right away
        if (group.items.length === 1) { openGroups.add(key); go(group.items[0].key); return; }
        if (openGroups.has(key)) openGroups.delete(key); else openGroups.add(key);
        b.closest('.st-group').classList.toggle('open');
      };
    });
    nav.querySelectorAll('[data-section]').forEach((b) => {
      b.onclick = () => { openGroups.add(itemOf(b.dataset.section).group); go(b.dataset.section); };
    });
    if (window.lucide) window.lucide.createIcons({ root: nav });
    setTitle();
  }

  async function showPane() {
    if (typeof paneCleanup === 'function') { paneCleanup(); paneCleanup = null; }
    const main = container.querySelector('#st-main');
    const parent = PARENT[section] ? itemOf(PARENT[section]) : null;

    main.innerHTML = `
      ${parent ? `<button type="button" class="st-back" id="st-back"><i data-lucide="arrow-left"></i> ${parent.label}</button>` : ''}
      <div class="st-card" id="st-pane" style="${parent ? 'margin-top:8px;' : ''}">
        <div class="st-empty">Loading...</div>
      </div>
      <div id="st-extra"></div>`;
    const back = main.querySelector('#st-back');
    if (back) back.onclick = () => go(PARENT[section]);

    const pane = main.querySelector('#st-pane');
    const c = ctx();
    await loadSettingsRow();

    switch (section) {
      case 'shops': paneCleanup = await renderShopsPane(pane, c); break;
      case 'pos-devices': {
        paneCleanup = await renderPosDevicesPane(pane, c, preset);
        // printers stay available under the POS list
        const extra = main.querySelector('#st-extra');
        extra.innerHTML = '<div class="st-card" id="st-printers"></div>';
        await renderPrintersPane(extra.querySelector('#st-printers'), c);
        break;
      }
      case 'sales-ops': renderSalesOperations(pane, c); break;
      case 'payment-tax': renderPaymentTax(pane, c); break;
      case 'retail': renderRetailSetup(pane, c); break;
      case 'restaurant': renderRestaurantSetup(pane, c); break;
      case 'business': renderBusinessSettings(pane, c); break;
      case 'billing': {
        renderSubscriptions(pane, c, settingsRow);
        const extra = main.querySelector('#st-extra');
        extra.innerHTML = '<div class="st-card" id="st-pm"></div>';
        renderPaymentMethod(extra.querySelector("#st-pm"));
        break;
      }
      case 'appearance': renderAppearancePane(pane); break;
      case 'support': renderSupportPane(pane); break;
      case 'billing-plans': await renderBillingPane(pane, settingsRow); break;
      case 'drawer-reasons': await renderDrawerReasons(pane, c); break;
      case 'embedded-barcodes': renderEmbeddedBarcodes(pane, c); break;
      case 'kot-groups': await renderKotGroups(pane, c); break;
      case 'kot-notes': await renderKotNotes(pane, c); break;
      case 'payment-types': await renderPaymentTypesPane(pane); break;
      case 'taxes': await renderTaxesPane(pane); break;
      case 'manage-currency': await renderCurrencyPane(pane); break;
      case 'order-types': await renderOrderTypesPane(pane); break;
      case 'service-areas': await renderServiceAreasPane(pane); break;
      case 'design-receipt': paneCleanup = await renderReceiptDesignerPane(pane, c); break;
      case 'qr-receipt': await renderQrReceiptPane(pane, settingsRow); break;
      case 'software-setup': await renderSoftwareSetupPane(pane, settingsRow); break;
      case 'email-notifications':
        if (!isEmailEnabled()) { pane.innerHTML = '<h2 class="st-card-title">Email notification settings</h2><div class="st-empty">Email is not enabled for your business. Contact QuickSell support to add it.</div>'; break; }
        await renderEmailNotificationsPane(pane, settingsRow); break;
      case 'addon-apps': await renderAddonAppsPane(pane); break;
      default: break;
    }

    // old pages that are not row-based: view-only for people without the Settings "manage" right
    if (!canManage && !['shops', 'pos-devices', 'appearance', 'support'].includes(section)) pane.classList.add('st-readonly');
    if (window.lucide) window.lucide.createIcons({ root: main });
  }

  container.innerHTML = `
    ${canManage ? '' : '<div class="notice-bar" style="max-width:1320px;"><i data-lucide="eye"></i><span>You can view settings but not change them. Ask an administrator for the "Settings: manage" right.</span></div>'}
    <div class="st-shell">
      <aside class="st-nav" id="st-nav"></aside>
      <section class="st-main" id="st-main"></section>
    </div>`;

  renderNav();
  await showPane();

  return () => {
    if (typeof paneCleanup === 'function') paneCleanup();
  };
}
