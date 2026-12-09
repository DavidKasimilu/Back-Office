import { supabase } from './supabaseClient.js';

// Suggested next document number for a shop, e.g. GRN-2026-0007 (prefix: GRN, PRN, PO, TOG, AUD).
// The person may edit it. If they leave it unchanged the screens send NULL and the database
// assigns the real next number at save time, so two people can never get the same one.
export async function peekDocNumber(shopId, prefix) {
  try {
    const { data, error } = await supabase.rpc('peek_doc_number', { p_shop_id: shopId, p_prefix: prefix });
    if (error || !data) throw error || new Error('empty');
    return data;
  } catch (e) {
    console.warn('peek_doc_number failed, using a local suggestion', e);
    return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
  }
}
