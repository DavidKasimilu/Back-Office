// Small shared cache so the palette, the bell and the shortcuts do not each ask the database for the same list.
import { supabase } from './supabase.js';
import { localizeAnalytics } from './fx.js';
import { state } from './state.js';
import { attentionItems, archiveItems } from './views/overview.js';
import { fmtDate, fmtMoney } from './ui.js';

let biz = { at: 0, p: null };
export function getBusinesses(force = false) {
  if (force || !biz.p || Date.now() - biz.at > 60000) {
    biz = { at: Date.now(), p: supabase.rpc('dev_list_businesses').then((r) => { if (r.error) throw new Error(r.error.message); return r.data || []; }) };
    biz.p.catch(() => { biz = { at: 0, p: null }; });
  }
  return biz.p.then((list) => list.filter((b) => !b.archive && (!b.subscription || b.subscription.mode === state.mode)));
}
// businesses that were archived (hidden everywhere else)
export function getArchivedBusinesses(force = false) {
  getBusinesses(force).catch(() => {});
  return biz.p.then((list) => list.filter((b) => b.archive));
}
export const forgetBusinesses = () => { biz = { at: 0, p: null }; };

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
let att = { at: 0, p: null, mode: '' };
// what needs attention right now (the same list as the Overview page)
export function getAttention(force = false) {
  if (force || !att.p || att.mode !== state.mode || Date.now() - att.at > 60000) {
    const today = new Date(), ago = new Date(today); ago.setDate(ago.getDate() - 29);
    att = { at: Date.now(), mode: state.mode, p: Promise.all([
      getBusinesses(force),
      supabase.rpc('dev_analytics', { p_from: ymd(ago), p_to: ymd(today), p_mode: state.mode }).then((r) => (r.error ? null : localizeAnalytics(r.data)), () => null),
      getArchivedBusinesses(),
    ]).then(([rows, a, all]) => [...attentionItems(rows, a), ...archiveItems(all)]) };
    att.p.catch(() => { att = { at: 0, p: null, mode: '' }; });
  }
  return att.p;
}

// ---- audit log (what was changed through this dashboard), newest first ----
let aud = { at: 0, p: null };
export function getAudit(force = false) {
  if (force || !aud.p || Date.now() - aud.at > 60000) {
    aud = { at: Date.now(), p: Promise.resolve(supabase.from('platform_audit_log').select('*').order('id', { ascending: false }).limit(500)).then((r) => { if (r.error) throw new Error(r.error.message); return r.data || []; }) };
    aud.p.catch(() => { aud = { at: 0, p: null }; });
  }
  return aud.p;
}
// does this audit row belong to this business? The log has no organisation column we can rely on, so look at row_id and inside detail.
export const auditForOrg = (rows, org) => rows.filter((r) => r.row_id === org || String(r.row_id) === org || (r.detail && JSON.stringify(r.detail).includes(org)));
export const humanAction = (a) => { const t = String(a || '').replace(/[_.]+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

// ---- receipt and device-name index: built once per session, in the background, from each business's detail ----
let idx = { started: false, done: 0, total: 0, items: [] };
export const detailIndex = () => idx;
export async function startDetailIndex(list, onProgress = () => {}) {
  if (idx.started) return;
  const targets = list.filter((b) => b.subscription || b.seats_active > 0).slice(0, 200);
  idx = { started: true, done: 0, total: targets.length, items: [] };
  const queue = [...targets];
  const worker = async () => {
    while (queue.length) {
      const b = queue.shift();
      try {
        const { data } = await supabase.rpc('dev_business_detail', { p_org: b.organization_id });
        (data?.payments || []).forEach((p) => { if (p.reference) idx.items.push({ kind: 'receipt', org: b.organization_id, name: b.name, text: String(p.reference), amount: p.amount, currency: p.currency, at: p.paid_at || p.created_at, status: p.status }); });
        (data?.seats || []).forEach((x) => { if (x.device_name) idx.items.push({ kind: 'device', org: b.organization_id, name: b.name, text: String(x.device_name), out: !!x.revoked_at }); });
      } catch (e) { /* skip this business */ }
      idx.done++; onProgress(idx);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
}

// ---- readable history for one business: turns audit rows into "Devices 3 -> 5" style lines ----
const FIELD = {
  devices_allowed: ['Devices', (v) => v], status: ['Status', (v) => v], period_months: ['Billing period', (v) => `${v} mo`],
  price_per_device_month: ['Own price per device', (v) => (v == null ? 'list price' : v)], discount_percent: ['Client discount', (v) => `${v ?? 0}%`],
  mode: ['Mode', (v) => v], source: ['Paid via', (v) => v], trial_ends_at: ['Trial ends', (v) => fmtDate(v)], current_period_end: ['Paid until', (v) => fmtDate(v)],
  grace_days_override: ['Grace days', (v) => (v == null ? 'default' : v)], notes: ['Notes', () => 'changed'],
};
const arrow = (a, b) => `${a} \u2192 ${b}`;
const why = (d) => (d?.reason ? ` \u00b7 ${d.reason}` : '');
const EXPLICIT = {
  DEVICES_CHANGED: (d) => ({ ic: 'smartphone', tone: 'info', title: `Devices ${arrow(d.from, d.to)}`, sub: `${d.signed_out ? `${d.signed_out} signed out` : 'No device signed out'}${d.topup ? ` \u00b7 top-up ${fmtMoney(d.topup)}` : ''}${why(d)}` }),
  STATUS_CHANGED: (d) => ({ ic: d.to === 'suspended' || d.to === 'cancelled' ? 'ban' : 'circle-check', tone: d.to === 'active' || d.to === 'trial' ? 'ok' : 'bad', title: `Status ${arrow(d.from, d.to)}`, sub: why(d).slice(3) }),
  SHOP_RENAMED: (d) => ({ ic: 'store', tone: 'muted', title: `Shop renamed to "${d.to}"`, sub: `was "${d.from}"` }),
  KICK_ALL: (d) => ({ ic: 'monitor-off', tone: 'muted', title: `All devices signed out (${d.signed_out})`, sub: why(d).slice(3) }),
  PAYMENT_EDIT: (d) => ({ ic: 'receipt', tone: 'muted', title: 'Payment corrected', sub: `Amount ${arrow(d.amount?.[0], d.amount?.[1])} \u00b7 receipt ${arrow(d.reference?.[0] || '-', d.reference?.[1] || '-')}` }),
  PAYMENT_VOID: (d) => ({ ic: 'rotate-ccw', tone: 'warn', title: `Payment cancelled (${fmtMoney(d.amount)})`, sub: `${d.reference || ''}${d.rolled_back_to ? ` \u00b7 paid until moved back to ${fmtDate(d.rolled_back_to)}` : ''}${why(d)}` }),
  CASH_PAYMENT: (d) => ({ ic: 'banknote', tone: 'ok', title: `Cash payment ${fmtMoney(d.amount)}`, sub: `${d.months} month(s) \u00b7 ${d.reference || ''}` }),
  FREE_DAYS: (d) => ({ ic: 'gift', tone: 'ok', title: `${d.days} free days added`, sub: `until ${fmtDate(d.until)}${why(d)}` }),
  DISCOUNT_ADD: (d) => ({ ic: 'percent', tone: 'muted', title: `Discount added (${d.kind === 'percent' ? `${d.value}%` : fmtMoney(d.value)})`, sub: why(d).slice(3) }),
};
function describe(r) {
  const d = r.detail || {};
  if (EXPLICIT[r.action]) return EXPLICIT[r.action](d);
  if (r.table_name === 'platform_subscriptions' && r.action === 'UPDATE' && d.before && d.after) {
    const lines = Object.keys(FIELD).filter((k) => JSON.stringify(d.before[k] ?? null) !== JSON.stringify(d.after[k] ?? null))
      .map((k) => `${FIELD[k][0]} ${arrow(FIELD[k][1](d.before[k]), FIELD[k][1](d.after[k]))}`);
    return lines.length ? { ic: 'tag', tone: 'muted', title: 'Subscription changed', sub: lines.join(' \u00b7 ') } : null;   // only timestamps moved: nothing to show
  }
  if (r.table_name === 'platform_subscriptions' && r.action === 'INSERT') return { ic: 'tag', tone: 'ok', title: 'Subscription created', sub: `${d.devices_allowed ?? ''} devices` };
  return { ic: 'scroll-text', tone: 'muted', title: humanAction(r.action), sub: r.table_name || '' };
}
// rows -> feed items for one business. Rows the database writes on its own (INSERT / UPDATE) are hidden when a clearer line was written at the same moment.
export function auditEvents(rows, org) {
  const mine = auditForOrg(rows, org);
  const explicit = mine.filter((r) => !['INSERT', 'UPDATE', 'DELETE'].includes(r.action)).map((r) => new Date(r.at).getTime());
  return mine.filter((r) => !['INSERT', 'UPDATE', 'DELETE'].includes(r.action) || !explicit.some((t) => Math.abs(t - new Date(r.at).getTime()) < 3000))
    .map((r) => { const x = describe(r); return x && { at: r.at, tone: x.tone, ic: x.ic, title: x.title, sub: `${x.sub ? `${x.sub} \u00b7 ` : ''}By ${r.actor_email || 'the system'}` }; }).filter(Boolean);
}
