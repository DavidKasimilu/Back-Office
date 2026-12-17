// The short POS name shown on shifts and receipts. It is the name given to the terminal under
// Settings > POS devices, never longer than MAX_POS_NAME characters.
import { supabase } from '../supabaseClient.js';

export const MAX_POS_NAME = 8;

export async function loadTerminals() {
  // deleted terminals are included so that old shifts and receipts keep their name
  const { data, error } = await supabase.from('pos_terminals').select('*');
  if (error) console.warn('[Terminals] could not load POS devices:', error.message);
  return data || [];
}

const norm = (v) => String(v ?? '').trim().toLowerCase();
const short = (v) => String(v).trim().slice(0, MAX_POS_NAME).trim();

/** @param {string} device - what the shift recorded as its device  @param {string} shopId */
export function terminalName(terminals, device, shopId) {
  const raw = norm(device);
  if (raw === 'back office') return 'Office';

  const inShop = terminals.filter((t) => !shopId || t.shop_id === shopId);
  let match = raw && inShop.find((t) => [t.name, t.device_name, t.pos_key, t.device_fingerprint].some((v) => v && norm(v) === raw));
  if (!match && raw) match = inShop.find((t) => t.pos_key && raw.includes(norm(t.pos_key)));
  // a shop with a single POS: that is the one the device belongs to
  if (!match) {
    const live = inShop.filter((t) => !t.deleted_at);
    if (shopId && live.length === 1) match = live[0];
  }

  if (match?.name) return short(match.name);
  // Older shifts saved the browser text ("Mozilla/5.0 ...") instead of a POS name: that is not a terminal name
  if (!raw || /mozilla|applewebkit|android|iphone|windows nt|linux|cros/.test(raw)) return '-';
  return short(device);
}
