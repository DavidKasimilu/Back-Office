// Email notifications from Back Office > Settings > Business settings > Email notifications.
//
//   action "test"          a signed-in person who can manage settings sends a test email to the saved recipient
//   action "daily"         end-of-day sales summary          (called by the schedule, see supabase/notifications-schedule.sql)
//   action "low_stock"     items at or under their reorder level (once a day per shop)
//   action "shift_events"  a shift was opened / closed       (called every few minutes by the schedule)
//
// Scheduled actions send the header  x-cron-secret: <CRON_SECRET>.  Every email is written to notification_log first,
// so the same alert can never go out twice. Deploy:
//   supabase secrets set CRON_SECRET=<long random text>      (BREVO_* are the same secrets send-receipt uses)
//   supabase functions deploy notify-email --no-verify-jwt
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

type Row = Record<string, any>;

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const BREVO_API_KEY = Deno.env.get('BREVO_API_KEY') ?? '';
const SENDER_EMAIL = Deno.env.get('BREVO_SENDER_EMAIL') ?? '';
const SENDER_NAME = Deno.env.get('BREVO_SENDER_NAME') ?? 'QuickSell POS';
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? '';
const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const TEAL = '#0f766e', INK = '#0f172a', MUTED = '#64748b', LINE = '#e2e8f0';
const TZ_OFFSET = '+03:00';                  // Nairobi (no daylight saving)
const SHIFT_WINDOW_MS = 3 * 3600_000;        // shift alerts only look at the last 3 hours (a schedule every 5-10 minutes is plenty)

// ---------- helpers ----------
function originOk(origin: string): boolean {
  if (!origin || origin === 'null') return true;
  if (ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin)) return true;
  try { const h = new URL(origin).hostname; return h === 'localhost' || h === '127.0.0.1'; } catch { return false; }
}
const cors = (req: Request) => {
  const origin = req.headers.get('Origin') ?? '';
  return {
    'Access-Control-Allow-Origin': origin && originOk(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
};
const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (n: unknown) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clean = (v: unknown) => String(v ?? '').trim();
const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 254;
const nairobiDate = (d = new Date()) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const nairobiTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' });
const METHODS: Record<string, string> = { cash: 'Cash', mpesa: 'Mobile Money', card: 'Card' };
const methodName = (m: string) => METHODS[m] ?? (clean(m).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) || 'Other');

const admin = SERVICE_KEY ? createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

function layout(shop: string, title: string, body: string) {
  return `<!doctype html><html><body style="margin:0;padding:16px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;">
    <tr><td style="height:6px;background:${TEAL};border-radius:12px 12px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
    <tr><td style="padding:18px 24px 4px;"><div style="font-size:12px;color:${MUTED};">${esc(shop)}</div><div style="font-size:20px;font-weight:700;color:${INK};">${esc(title)}</div></td></tr>
    <tr><td style="padding:8px 24px 22px;font-size:14px;color:${INK};">${body}</td></tr>
    <tr><td style="padding:0 24px 18px;font-size:11px;color:${MUTED};">Sent by QuickSell. Change these emails in Back Office &gt; Settings &gt; Email notifications.</td></tr>
  </table></body></html>`;
}
const kv = (rows: [string, string][]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows.map(([k, v]) =>
    `<tr><td style="padding:7px 0;border-bottom:1px solid ${LINE};color:${MUTED};font-size:13px;">${esc(k)}</td><td style="padding:7px 0;border-bottom:1px solid ${LINE};text-align:right;font-weight:700;font-size:13px;">${esc(v)}</td></tr>`).join('')}</table>`;

async function sendMail(shopName: string, to: string, subject: string, html: string, text: string) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ sender: { name: shopName || SENDER_NAME, email: SENDER_EMAIL }, to: [{ email: to }], subject, htmlContent: html, textContent: text }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

// Writes the "already sent" row first. false = it was sent before. The row is removed again when sending fails, so a retry is possible.
async function claim(shopId: string, kind: string, ref: string): Promise<boolean> {
  const { error } = await admin!.from('notification_log').insert([{ shop_id: shopId, kind, ref }]);
  if (!error) return true;
  if (error.code === '23505') return false;
  throw new Error(`notification_log: ${error.message}`);
}
const unclaim = (shopId: string, kind: string, ref: string) =>
  admin!.from('notification_log').delete().eq('shop_id', shopId).eq('kind', kind).eq('ref', ref);

type Target = { shopId: string; shopName: string; currency: string; to: string; cfg: Row; software: Row };

async function targets(flag: string, onlyShop?: string): Promise<Target[]> {
  let q = admin!.from('store_settings').select('shop_id, email_notifications_config, software_setup').not('email_notifications_config', 'is', null);
  if (onlyShop) q = q.eq('shop_id', onlyShop);
  const { data: rows, error } = await q;
  if (error) throw new Error(`store_settings: ${error.message}`);
  const on = (rows ?? []).filter((r: Row) => (flag === '*' || r.email_notifications_config?.[flag] === true) && validEmail(clean(r.email_notifications_config?.recipient_email)));
  if (!on.length) return [];
  // shops whose business has the Email add-on switched off never get an email (if the function is missing, email stays on)
  const allowed: Row[] = [];
  for (const r of on) {
    const { data: enabled, error: aErr } = await admin!.rpc('qs_email_enabled_for_shop', { p_shop: r.shop_id });
    if (!aErr && enabled === false) continue;
    allowed.push(r);
  }
  on.length = 0; on.push(...allowed);
  if (!on.length) return [];
  const { data: shops } = await admin!.from('shops').select('id, name, currency').in('id', on.map((r: Row) => r.shop_id));
  const byId = new Map((shops ?? []).map((s: Row) => [s.id, s]));
  return on.filter((r: Row) => byId.has(r.shop_id)).map((r: Row) => ({
    shopId: r.shop_id, shopName: clean(byId.get(r.shop_id)?.name), currency: clean(byId.get(r.shop_id)?.currency) || 'KES',
    to: clean(r.email_notifications_config.recipient_email).toLowerCase(), cfg: r.email_notifications_config, software: r.software_setup ?? {},
  }));
}

// ---------- the emails ----------
async function dailySummary(t: Target, day: string) {
  const from = `${day}T00:00:00${TZ_OFFSET}`, to = new Date(new Date(from).getTime() + 86400_000).toISOString();
  const orders: Row[] = [];
  for (let page = 0; page < 20; page++) {          // up to 20,000 sales in one day
    const { data, error } = await admin!.from('orders')
      .select('id, total, order_status, payments(amount, payment_method)')
      .eq('shop_id', t.shopId).eq('is_deleted', false).in('order_status', ['completed', 'refunded'])
      .gte('created_at', from).lt('created_at', to).order('id').range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(`orders: ${error.message}`);
    orders.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  const sales = orders.filter((o) => o.order_status === 'completed');
  const refunds = orders.filter((o) => o.order_status === 'refunded');
  const gross = sales.reduce((a, o) => a + Number(o.total || 0), 0);
  const refunded = refunds.reduce((a, o) => a + Number(o.total || 0), 0);
  const byMethod = new Map<string, number>();
  for (const o of sales) for (const p of o.payments ?? []) byMethod.set(p.payment_method, (byMethod.get(p.payment_method) ?? 0) + Number(p.amount || 0));
  const { count: opened } = await admin!.from('shifts').select('id', { count: 'exact', head: true }).eq('shop_id', t.shopId).gte('opened_at', from).lt('opened_at', to);

  const rows: [string, string][] = [
    ['Sales', String(sales.length)], [`Gross sales (${t.currency})`, money(gross)],
    ['Refunds', `${refunds.length} (${money(refunded)})`], [`Net sales (${t.currency})`, money(gross - refunded)],
    ['Shifts opened', String(opened ?? 0)],
  ];
  const pays: [string, string][] = [...byMethod.entries()].sort((a, b) => b[1] - a[1]).map(([m, v]) => [methodName(m), money(v)]);
  const html = layout(t.shopName, `Sales summary for ${day}`,
    kv(rows) + (pays.length ? `<div style="margin:16px 0 4px;font-size:11px;font-weight:700;letter-spacing:.06em;color:${TEAL};">PAYMENTS RECEIVED</div>${kv(pays)}` : '')
    + (sales.length ? '' : `<p style="color:${MUTED};">No sales were recorded today.</p>`));
  const text = [`${t.shopName} - sales summary for ${day}`, ...rows.map(([k, v]) => `${k}: ${v}`), '', ...pays.map(([k, v]) => `${k}: ${v}`)].join('\n');
  return { subject: `${t.shopName}: sales summary for ${day}`, html, text };
}

async function lowStock(t: Target) {
  const fallback = Number.isFinite(Number(t.software.low_stock_alert_threshold)) ? Number(t.software.low_stock_alert_threshold) : 5;
  const { data, error } = await admin!.from('inventory').select('quantity_on_hand, min_stock_level, products(name, barcode)').eq('shop_id', t.shopId).limit(10000);
  if (error) throw new Error(`inventory: ${error.message}`);
  const low = (data ?? [])
    .filter((i: Row) => i.products)
    .map((i: Row) => ({ name: clean(i.products.name), code: clean(i.products.barcode), qty: Number(i.quantity_on_hand || 0), level: Number(i.min_stock_level) > 0 ? Number(i.min_stock_level) : fallback }))
    .filter((i) => i.qty <= i.level)
    .sort((a, b) => a.qty - b.qty);
  if (!low.length) return null;
  const shown = low.slice(0, 40);
  const html = layout(t.shopName, `${low.length} item${low.length === 1 ? '' : 's'} running low`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="font-size:11px;color:${MUTED};padding-bottom:4px;">ITEM</td><td align="right" style="font-size:11px;color:${MUTED};">IN STOCK / LEVEL</td></tr>${shown.map((i) =>
      `<tr><td style="padding:6px 0;border-top:1px solid ${LINE};font-size:13px;">${esc(i.name)}${i.code ? `<div style="font-size:11px;color:${MUTED};">${esc(i.code)}</div>` : ''}</td><td align="right" style="padding:6px 0;border-top:1px solid ${LINE};font-size:13px;font-weight:700;color:${i.qty <= 0 ? '#b91c1c' : INK};">${i.qty} / ${i.level}</td></tr>`).join('')}</table>`
    + (low.length > shown.length ? `<p style="color:${MUTED};">and ${low.length - shown.length} more. See Reports &gt; Low stock.</p>` : ''));
  const text = [`${t.shopName} - items running low`, ...shown.map((i) => `${i.name}: ${i.qty} (level ${i.level})`), low.length > shown.length ? `...and ${low.length - shown.length} more` : ''].filter(Boolean).join('\n');
  return { subject: `${t.shopName}: ${low.length} item${low.length === 1 ? '' : 's'} low on stock`, html, text };
}

async function shiftEvents() {
  const ts = await targets('user_login_logout');
  if (!ts.length) return { sent: 0 };
  const since = new Date(Date.now() - SHIFT_WINDOW_MS).toISOString();
  let sent = 0;
  for (const t of ts) {
    const { data: shifts } = await admin!.from('shifts').select('*').eq('shop_id', t.shopId).or(`opened_at.gte.${since},closed_at.gte.${since}`).limit(200);
    if (!shifts?.length) continue;
    const ids = [...new Set(shifts.flatMap((s: Row) => [s.staff_id, s.closed_by]).filter(Boolean))];
    const { data: ps } = ids.length ? await admin!.from('profiles').select('id, full_name, email').in('id', ids) : { data: [] as Row[] };
    const who = new Map((ps ?? []).map((p: Row) => [p.id, clean(p.full_name) || clean(p.email) || 'Unknown']));
    const { data: terms } = await admin!.from('pos_terminals').select('name, pos_key').eq('shop_id', t.shopId);
    const posOf = (device: unknown) => {
      const d = clean(device).toLowerCase();
      const m = d && (terms ?? []).find((x: Row) => x.pos_key && d.includes(String(x.pos_key).toLowerCase()));
      return m ? clean(m.name) : '';
    };
    for (const s of shifts as Row[]) {
      const events: Array<['shift_opened' | 'shift_closed', string]> = [];
      if (s.opened_at && s.opened_at >= since) events.push(['shift_opened', s.opened_at]);
      if (s.closed_at && s.closed_at >= since) events.push(['shift_closed', s.closed_at]);
      for (const [kind, at] of events) {
        if (!(await claim(t.shopId, kind, s.id))) continue;
        try {
          const opener = who.get(s.staff_id) ?? 'Unknown';
          const closer = who.get(s.closed_by) ?? (s.closed_at ? opener : '');
          const pos = posOf(s.opened_device);
          const rows: [string, string][] = kind === 'shift_opened'
            ? [['Opened by', opener], ['Time', nairobiTime(at)], ...(pos ? [['POS', pos] as [string, string]] : []), [`Opening cash (${t.currency})`, money(s.opening_cash)]]
            : [['Opened by', opener], ['Closed by', closer], ['Opened', nairobiTime(s.opened_at)], ['Closed', nairobiTime(at)], ...(pos ? [['POS', pos] as [string, string]] : []),
               ...(s.actual_cash != null ? [[`Cash counted (${t.currency})`, money(s.actual_cash)] as [string, string]] : [])];
          const title = kind === 'shift_opened' ? `${opener} started a shift` : `Shift closed by ${closer}`;
          await sendMail(t.shopName, t.to, `${t.shopName}: ${title}`, layout(t.shopName, title, kv(rows)), [title, ...rows.map(([k, v]) => `${k}: ${v}`)].join('\n'));
          sent++;
        } catch (e) { await unclaim(t.shopId, kind, s.id); console.error('notify-email shift', e); }
      }
    }
  }
  return { sent };
}

// ---------- handler ----------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return reply(req, { error: 'Method not allowed' }, 405);
  if (!originOk(req.headers.get('Origin') ?? '')) return reply(req, { error: 'Origin not allowed' }, 403);
  if (!BREVO_API_KEY || !SENDER_EMAIL || !admin) return reply(req, { error: 'Email is not configured on the server yet.' }, 500);

  try {
    const body = await req.json().catch(() => ({}));
    const action = clean(body.action);

    // ---- test email: a signed-in person who may change this shop's settings ----
    if (action === 'test') {
      const shopId = clean(body.shop_id);
      if (!/^[0-9a-f-]{36}$/i.test(shopId)) return reply(req, { error: 'Pick a store first.' }, 400);
      const userClient = createClient(SUPABASE_URL, ANON_KEY, {
        global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } }, auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: u } = await userClient.auth.getUser();
      if (!u?.user) return reply(req, { error: 'Please sign in again.' }, 401);
      const { data: ok } = await userClient.rpc('qs_can_manage_settings', { p_shop: shopId });
      if (ok !== true) return reply(req, { error: 'You are not allowed to change this store\'s settings.' }, 403);
      const { data: addons, error: addonErr } = await userClient.rpc('shop_addons', { p_shop: shopId });
      if (!addonErr && addons && addons.email === false) return reply(req, { error: 'Email is not enabled for this business.' }, 403);
      const [t] = await targets('*', shopId);
      if (!t) return reply(req, { error: 'Save a valid recipient email first, then send the test.' }, 400);
      // at most one test every 30 seconds per store
      const { data: last } = await admin.from('notification_log').select('sent_at').eq('shop_id', shopId).eq('kind', 'test').order('sent_at', { ascending: false }).limit(1);
      if (last?.[0] && Date.now() - new Date(last[0].sent_at).getTime() < 30_000) return reply(req, { error: 'Wait a moment before sending another test.' }, 429);
      await admin.from('notification_log').insert([{ shop_id: shopId, kind: 'test', ref: String(Date.now()) }]);
      await sendMail(t.shopName, t.to, `${t.shopName}: test email`,
        layout(t.shopName, 'Test email', `<p>This is a test from QuickSell. Email notifications for <b>${esc(t.shopName)}</b> will arrive at this address.</p>`
          + kv([['Daily sales summary', t.cfg.daily_sales_summary ? 'On' : 'Off'], ['Low stock alerts', t.cfg.low_stock_alerts ? 'On' : 'Off'], ['Shift opened / closed', t.cfg.user_login_logout ? 'On' : 'Off']])),
        `Test email from QuickSell for ${t.shopName}.`);
      return reply(req, { ok: true, to: t.to });
    }

    // ---- scheduled actions ----
    if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) return reply(req, { error: 'Not allowed' }, 401);

    if (action === 'shift_events') return reply(req, { ok: true, ...(await shiftEvents()) });

    if (action === 'daily' || action === 'low_stock') {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(clean(body.date)) ? clean(body.date) : nairobiDate();
      const kind = action === 'daily' ? 'daily_summary' : 'low_stock';
      let sent = 0, failed = 0;
      for (const t of await targets(action === 'daily' ? 'daily_sales_summary' : 'low_stock_alerts')) {
        if (!(await claim(t.shopId, kind, day))) continue;
        try {
          const mail = action === 'daily' ? await dailySummary(t, day) : await lowStock(t);
          if (!mail) continue;                      // nothing low: the day stays "claimed" so it is not rechecked all day
          await sendMail(t.shopName, t.to, mail.subject, mail.html, mail.text);
          sent++;
        } catch (e) { failed++; await unclaim(t.shopId, kind, day); console.error(`notify-email ${action}`, t.shopId, e); }
      }
      return reply(req, { ok: true, sent, failed });
    }

    return reply(req, { error: 'Unknown action.' }, 400);
  } catch (err) {
    console.error('notify-email', err);
    return reply(req, { error: 'Something went wrong. Please try again.' }, 500);
  }
});
