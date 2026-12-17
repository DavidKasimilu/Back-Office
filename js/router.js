import { globalState } from './state.js';
import { hasRight } from './components/permissions.js';
import { blockingFeature, featureLabel } from './components/featureGate.js';
import { ROUTE_RIGHT, FALLBACK_ROUTES } from './components/rights.js';
import { findNavContext, syncActiveNav } from './nav.js';

const salesTabTitles = {
  'sales-summary': 'Sales summary',
  'receipts': 'Receipts',
  'refunds': 'Refunds',
  'sales-by-product': 'Sales by product',
  'sales-by-category': 'Sales by category',
  'sales-by-discount': 'Sales by discount',
  'sales-by-payment-type': 'Sales by payment type',
  'taxes': 'Taxes',
  'charges': 'Charges',
  'shifts': 'Shifts',
  'product-wise-receipts': 'Product wise receipts',
  'sales-by-trends': 'Sales by trends',
  'deleted-receipts': 'Deleted receipts',
  'order-type-wise-sales': 'Order type wise sales',
  'product-wise-tax': 'Product wise tax',
  'manual-receipts': 'Manual receipts',
  'sales-by-orders': 'Sales by orders',
  'product-wise-orders': 'Product wise orders',
  'sales-by-modifiers': 'Sales by modifiers',
  'product-sales-by-other-staff': 'Product sales by other staff',
  'ecommerce-sales': 'Ecommerce sales',
  'product-wise-deleted-receipts': 'Product wise deleted receipts',
  'refund-and-credit-notes': 'Refund & credit notes',
  'deleted-products-in-open-orders': 'Deleted Products in Open Orders'
};

const routes = {
  '#dashboard': {
    title: 'Dashboard',
    loader: () => import('./views/dashboard.js'),
    navKey: 'dashboard',
  },
  '#sales-summary': {
    title: 'Sales summary',
    loader: () => import('./views/salesReports.js'),
    navKey: 'sales',
  },
  '#products': {
    title: 'Products',
    loader: () => import('./views/products.js'),
    navKey: 'products',
  },
  '#categories': {
    title: 'Categories',
    loader: () => import('./views/categories.js'),
    navKey: 'categories',
  },
  '#modifiers': {
    title: 'Modifiers',
    loader: () => import('./views/modifiers.js'),
    navKey: 'modifiers',
  },
  '#measurements': {
    title: 'Units / measurements',
    loader: () => import('./views/measurements.js'),
    navKey: 'measurements',
  },
  '#barcode-generator': {
    title: 'Barcode generator',
    loader: () => import('./components/BarcodeGenerator.js'),
    navKey: 'barcode-generator',
  },
  '#deleted-items': {
    title: 'Deleted items',
    loader: () => import('./views/deletedItems.js'),
    navKey: 'deleted-items',
  },

  // --- INVENTORY MANAGEMENT ROUTES ---
  '#available-inventory': {
    title: 'Available inventory',
    loader: () => import('./views/inventory.js'),
    navKey: 'available-inventory',
  },
  '#purchase-orders': {
    title: 'Purchase orders (PO)',
    loader: () => import('./views/purchaseOrders.js'),
    navKey: 'purchase-orders',
  },
  '#goods-received-note': {
    title: 'Goods received (GRN)',
    loader: () => import('./views/goodsReceivedNotes.js'),
    navKey: 'goods-received-note',
  },
  '#purchase-return-note': {
    title: 'Purchase returns (PRN)',
    loader: () => import('./views/purchaseReturnNotes.js'),
    navKey: 'purchase-return-note',
  },
  '#stock-adjustments': {
    title: 'Stock adjustments (SA)',
    loader: () => import('./views/stockAdjustments.js'),
    navKey: 'stock-adjustments',
  },
  '#transfer-of-goods': {
    title: 'Transfer of goods (TOG)',
    loader: () => import('./views/transferOfGoods.js'),
    navKey: 'transfer-of-goods',
  },
  '#inventory-counts': {
    title: 'Inventory counts',
    loader: () => import('./views/inventoryCounts.js'),
    navKey: 'inventory-counts',
  },
  '#productions': {
    title: 'Productions',
    loader: () => import('./views/productions.js'),
    navKey: 'productions',
  },
  '#suppliers': {
    title: 'Suppliers',
    loader: () => import('./views/suppliers.js'),
    navKey: 'suppliers',
  },
  '#supplier-credit-management': {
    title: 'Supplier credit',
    loader: () => import('./views/supplierCredit.js'),
    navKey: 'supplier-credit-management',
  },
  '#inventory-history-report': {
    title: 'Inventory history',
    loader: () => import('./views/inventoryReports.js'),
    navKey: 'inventory-history-report',
  },
  '#inventory-expiry-report': {
    title: 'Inventory expiry',
    loader: () => import('./views/inventoryReports.js'),
    navKey: 'inventory-expiry-report',
  },
  '#inventory-valuation-report': {
    title: 'Inventory valuation',
    loader: () => import('./views/inventoryReports.js'),
    navKey: 'inventory-valuation-report',
  },
  '#inventory-summary-report': {
    title: 'Inventory summary',
    loader: () => import('./views/inventoryReports.js'),
    navKey: 'inventory-summary-report',
  },
  '#backdate-inventory-report': {
    title: 'Backdated inventory',
    loader: () => import('./views/inventoryReports.js'),
    navKey: 'backdate-inventory-report',
  },
  '#supplier-credit-settlements-report': {
    title: 'Supplier credit settlements',
    loader: () => import('./views/inventoryReports.js'),
    navKey: 'supplier-credit-settlements-report',
  },

  // --- CUSTOMERS ROUTES ---
  '#customers': {
    title: 'Customers',
    loader: () => import('./views/customers.js'),
    navKey: 'customers',
  },
  '#loyalty': {
    title: 'Loyalty',
    loader: () => import('./views/loyalty.js'),
    navKey: 'loyalty',
  },
  '#debtor-management': {
    title: 'Debtors',
    loader: () => import('./views/debtorManagement.js'),
    navKey: 'debtor-management',
  },
  '#debtor': {
    title: 'Debtors',
    loader: () => import('./views/debtorManagement.js'),
    navKey: 'debtor',
  },
  '#credit-settlements': {
    title: 'Credit settlements',
    loader: () => import('./views/creditSettlements.js'),
    navKey: 'credit-settlements',
  },
  '#settlement-by-payment-types': {
    title: 'Credit settlements',
    loader: () => import('./views/creditSettlements.js'),
    navKey: 'settlement-by-payment-types',
  },

  // --- DISCOUNTS & PRICING ROUTES ---
  '#discount-plans': {
    title: 'Discount plans',
    loader: () => import('./views/discountPlans.js'),
    navKey: 'discount-plans',
  },
  '#pricing-plans': {
    title: 'Pricing plans',
    loader: () => import('./views/pricingPlans.js'),
    navKey: 'pricing-plans',
  },
  '#price-change': {
    title: 'Price change',
    loader: () => import('./views/priceChange.js'),
    navKey: 'price-change',
  },

  // --- EMPLOYEES ROUTES ---
  '#employees': {
    title: 'Employees',
    loader: () => import('./views/employees.js'),
    navKey: 'employees',
  },
  '#access-rights': {
    title: 'Roles & permissions',
    loader: () => import('./views/accessRights.js'),
    navKey: 'access-rights',
  },
  '#other-staff': {
    title: 'Service staff',
    loader: () => import('./views/otherStaff.js'),
    navKey: 'other-staff',
  },
  '#staff-commissions': {
    title: 'Service staff commissions',
    loader: () => import('./views/staffCommissions.js'),
    navKey: 'staff-commissions',
  },
  '#access-logs': {
    title: 'Access logs',
    loader: () => import('./views/accessLogs.js'),
    navKey: 'access-logs',
  },
  '#shifts': {
    title: 'Shifts',
    loader: () => import('./views/shifts.js'),
    navKey: 'shifts',
  },

  // --- SETTINGS ROUTE ---
  '#settings': {
    title: 'Settings',
    loader: () => import('./views/settings.js'),
    navKey: 'settings',
  },
};

let currentCleanup = null;

export async function navigate() {
  const fullHash = window.location.hash || '#dashboard';
  const [cleanHash, queryStr] = fullHash.split('?');
  const queryParams = new URLSearchParams(queryStr || '');
  
  const targetRoute = routes[cleanHash] || routes['#dashboard'];
  const viewport = document.getElementById('app-viewport');
  const titleEl = document.getElementById('current-view-title');

  // 1. Title (the one page title, in the top bar) + "Section /" breadcrumb + browser tab
  const activeTab = queryParams.get('tab') || 'sales-summary';
  let viewTitle = targetRoute.title;
  if (cleanHash === '#sales-summary' && salesTabTitles[activeTab]) viewTitle = salesTabTitles[activeTab];

  const navCtx = findNavContext(fullHash);
  const sectionEl = document.getElementById('current-view-section');
  if (sectionEl) sectionEl.textContent = navCtx?.crumb || '';
  if (titleEl) titleEl.textContent = viewTitle;
  document.title = `${viewTitle} - QuickSell POS`;

  // 2. Highlight the active sidebar link (and open its group)
  syncActiveNav(fullHash);

  // 3. Teardown Cleanup of Previous View
  if (typeof currentCleanup === 'function') {
    try {
      await currentCleanup();
    } catch (err) {
      console.warn('Error during route teardown:', err);
    }
    currentCleanup = null;
  }

  if (!viewport) return;

  // 3a. The page belongs to a feature that was switched off in Settings
  const offFeature = blockingFeature(fullHash);
  if (offFeature) {
    viewport.innerHTML = `
      <div data-feature-off style="padding:32px; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:8px; max-width:520px;">
        <h3 style="margin-bottom:8px;">${featureLabel(offFeature)} is turned off</h3>
        <p style="color:var(--text-muted); font-size:0.875rem;">This page is hidden because the feature is switched off for this store. Turn it on again in Settings.</p>
        <a class="btn btn-primary btn-sm" href="#settings" style="margin-top:12px; display:inline-block;">Open Settings</a>
      </div>`;
    return;
  }

  // 3b. Rights check: the page needs a right the person's role may not have
  const neededRight = ROUTE_RIGHT[cleanHash] || (routes[cleanHash] ? null : ROUTE_RIGHT['#dashboard']);
  if (globalState.user && neededRight && !hasRight(neededRight)) {
    const fallback = FALLBACK_ROUTES.find((h) => h !== cleanHash && hasRight(ROUTE_RIGHT[h]));
    if (fallback && cleanHash !== fallback && !(cleanHash === '' && fallback === '#dashboard')) {
      window.location.hash = fallback;
      return;
    }
    viewport.innerHTML = `
      <div style="padding:32px; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:8px; max-width:520px;">
        <h3 style="margin-bottom:8px;">No access</h3>
        <p style="color:var(--text-muted); font-size:0.875rem;">Your role does not include the right to open this page. Ask an administrator to update your role.</p>
      </div>
    `;
    return;
  }

  // 4. Temporary Loading Indicator
  viewport.innerHTML = `
    <div style="display:flex; justify-content:center; align-items:center; height:300px; color:var(--text-muted); font-size:0.875rem;">
      <span>Loading view interface...</span>
    </div>
  `;

  // 5. Dynamic Module Loading & Mounting
  try {
    const module = await targetRoute.loader();
    viewport.innerHTML = '';
    
    if (typeof module.mount === 'function') {
      currentCleanup = await module.mount(viewport, activeTab, queryParams, cleanHash);
    } else if (typeof module.render === 'function') {
      currentCleanup = await module.render(viewport, activeTab, queryParams, cleanHash);
    }

    if (window.lucide) {
      window.lucide.createIcons();
    }
  } catch (err) {
    console.error('Failed to mount view:', err);
    viewport.innerHTML = `
      <div style="padding:24px; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:8px;">
        <h3 style="color:var(--color-danger); margin-bottom:8px;">View Load Error</h3>
        <p style="color:var(--text-muted); font-size:0.875rem;">${err.message}</p>
      </div>
    `;
  }
}

window.addEventListener('hashchange', navigate);