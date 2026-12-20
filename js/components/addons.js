// Add-ons a business has, set by the developers in the Developer dashboard (table platform_business_addons).
//   isEmailEnabled()   false only when a developer switched Email OFF for this business. Until the answer is known, email is ON.
// When Email is off, every email feature disappears from Back Office: receipt emailing, email notifications, customer and supplier
// email fields. Sign-in emails (staff and the owner's own login) are NOT part of the add-on and always stay.
import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';

let addons = { email: true };
let loadedFor = null;

export const isEmailEnabled = () => addons.email !== false;

export async function loadShopAddons({ force = false } = {}) {
  const shopId = globalState.activeShopId;
  if (!force && shopId && shopId === loadedFor) return;
  loadedFor = shopId;
  if (!shopId) return;
  const before = isEmailEnabled();
  try {
    const { data, error } = await supabase.rpc('shop_addons', { p_shop: shopId });
    if (error || !data) return;                              // SQL not run yet: leave everything as it is
    if (shopId !== globalState.activeShopId) return;         // the shop changed while loading
    addons = { email: data.email !== false };
  } catch (e) { return; }
  if (before !== isEmailEnabled()) window.dispatchEvent(new CustomEvent('qs:addons-changed'));
}
