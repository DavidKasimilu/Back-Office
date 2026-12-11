// Formatting shared by the Receipts and Shifts pages.
const pad = (n) => String(n).padStart(2, '0');

export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** LOCAL calendar date (toISOString would shift the day for users ahead of or behind UTC). */
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** "Dec 04,2026" */
export const shortDate = (iso) => {
  const d = new Date(iso);
  return `${d.toLocaleString('en-US', { month: 'short' })} ${pad(d.getDate())},${d.getFullYear()}`;
};
/** "05:03 PM" */
export const clock = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
export const dateTime = (iso) => (iso ? `${shortDate(iso)} ${clock(iso)}` : '-');

/** Supabase returns at most 1000 rows per request: keep asking until the last page. */
export async function fetchAll(buildQuery, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) return { data: rows, error };
    rows.push(...(data || []));
    if (!data || data.length < pageSize) return { data: rows, error: null };
  }
}
