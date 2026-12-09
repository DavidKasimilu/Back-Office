import { supabase } from './supabaseClient.js';

// The ONLY way back-office screens should change stock from Phase 3 onwards.
// One call = stock change + ledger row, in a single database transaction.
// qty is signed: positive adds stock, negative removes it.
// Throws an Error (with a readable message) if stock would go negative, the product
// belongs to another shop, or the caller isn't allowed.
export async function postStockMovement({
  shopId, productId, qty, type,
  docType = null, docId = null, unitCost = null,
  reference = null, note = null, allowNegative = false,
}) {
  const { data, error } = await supabase.rpc('post_stock_movement', {
    p_shop_id: shopId,
    p_product_id: productId,
    p_qty: qty,
    p_type: type,
    p_doc_type: docType,
    p_doc_id: docId,
    p_unit_cost: unitCost,
    p_reference: reference,
    p_note: note,
    p_allow_negative: allowNegative,
  });
  if (error) throw new Error(error.message);
  return Number(data); // new on-hand balance
}
