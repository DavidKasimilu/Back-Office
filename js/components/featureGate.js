// Back Office pages that belong to a feature switch (Settings > the switches).
// A page is hidden ONLY when its switch was saved as OFF for the shop. A shop that never touched the
// switch keeps every page it has today. The saved values come from store_settings.features.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';

// feature key -> pages it controls. `tabs` are the ?tab= values of #sales-summary.
const FEATURE_PAGES = {
  shift_management: { pages: ['#shifts'] },
  open_orders: { tabs: ['deleted-products-in-open-orders'] },
  taxes_charges: { tabs: ['taxes', 'charges', 'product-wise-tax'] },
  order_types: { tabs: ['order-type-wise-sales'] },
};

const FEATURE_LABELS = {
  shift_management: 'Shift management',
  open_orders: 'Open orders',
  taxes_charges: 'Taxes and charges',
  order_types: 'Order types',
};

let saved = {};   // exactly what the database holds for the active shop

export function setSavedFeatures(obj) { saved = { ...(obj || {}) }; }
export const isFeatureOff = (key) => saved[key] === false;

// Which switched-off feature (if any) blocks this link / hash?  Returns its key or null.
export function blockingFeature(href) {
  const [base, query = ''] = String(href || '').split('?');
  const tab = new URLSearchParams(query).get('tab');
  for (const [key, def] of Object.entries(FEATURE_PAGES)) {
    if (!isFeatureOff(key)) continue;
    if (def.pages?.includes(base)) return key;
    if (def.tabs && base === '#sales-summary' && def.tabs.includes(tab)) return key;
  }
  return null;
}
export const featureLabel = (key) => FEATURE_LABELS[key] || key;

// Reads the saved switches of the active shop, then lets the menu and the open page react.
let loadedFor = null;
export async function loadShopFeatures({ force = false } = {}) {
  const shopId = globalState.activeShopId;
  if (!force && shopId && shopId === loadedFor) return;
  loadedFor = shopId;
  if (!shopId) { setSavedFeatures({}); return; }
  try {
    const { data, error } = await supabase.from('store_settings').select('features').eq('shop_id', shopId).maybeSingle();
    if (error) return;                      // table not there yet: leave everything visible
    if (shopId !== globalState.activeShopId) return;   // the shop changed while loading
    setSavedFeatures(data?.features || {});
  } catch (e) { /* keep what we have */ }
  window.dispatchEvent(new CustomEvent('qs:features-changed'));
}
