// Paystack payments for QuickSell subscriptions.
//
//   action "quote"   shows what a business owes (its own currency) and what Paystack will charge (always USD). Creates nothing.
//   action "init"    a business admin (Back Office) or a developer (dashboard) gets a Paystack pay link. The server works out the price.
//   action "status"  a developer checks which secrets are set (never shows them)
//   action "renew"   the daily schedule charges saved cards that are about to expire (header x-cron-secret)
//
// Secrets (Supabase > Edge Functions > Secrets), never in a repo:
//   PAYSTACK_SECRET_TEST  sk_test_...      PAYSTACK_SECRET_LIVE  sk_live_...
//   CRON_SECRET           long random text (same one notify-email uses)
//   PAYSTACK_CALLBACK_URL optional, where the client lands after paying (default https://quicksellke.com/)
// Deploy with:  supabase functions deploy paystack-checkout --no-verify-jwt     (the code checks the caller itself)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const SECRETS: Record<string, string> = { test: Deno.env.get('PAYSTACK_SECRET_TEST') ?? '', live: Deno.env.get('PAYSTACK_SECRET_LIVE') ?? '' };
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? '';
const CALLBACK = Deno.env.get('PAYSTACK_CALLBACK_URL') ?? 'https://quicksellke.com/';
const PAYSTACK = 'https://api.paystack.co';

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (message: string, status = 400) => reply({ error: message }, status);

async function paystack(mode: string, path: string, init: RequestInit = {}) {
  const key = SECRETS[mode];
  if (!key) throw new Error(`Paystack is not set up for ${mode} mode.`);
  const res = await fetch(`${PAYSTACK}${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && json.status !== false, json };
}

// Ask Paystack what really happened, then record it. Safe to repeat: the database ignores a second "paid".
async function settle(reference: string, mode: string): Promise<{ ok: boolean; status: string }> {
  const { ok, json } = await paystack(mode, `/transaction/verify/${encodeURIComponent(reference)}`);
  const d = json?.data;
  if (!ok || !d) return { ok: false, status: 'unverified' };
  if (d.status === 'success') {
    const { data, error } = await admin.rpc('platform_apply_payment', { p_reference: reference, p_mode: mode, p_amount_minor: d.amount, p_currency: d.currency, p_raw: d });
    if (error) throw new Error(error.message);
    const a = d.authorization;
    const org = d.metadata?.organization_id ?? data?.organization_id;
    if (data?.ok && a?.authorization_code && org) {
      await admin.rpc('platform_save_card', { p_org: org, p_mode: mode, p: {
        authorization_code: a.authorization_code, customer_code: d.customer?.customer_code ?? null, email: d.customer?.email ?? null,
        brand: a.brand ?? a.card_type ?? null, last4: a.last4 ?? null, exp: a.exp_month && a.exp_year ? `${a.exp_month}/${a.exp_year}` : null,
        reusable: !!a.reusable && a.channel === 'card' } });
    }
    return { ok: !!data?.ok, status: data?.already ? 'already_paid' : (data?.error ?? 'paid') };
  }
  if (d.status === 'failed' || d.status === 'abandoned' || d.status === 'reversed') {
    await admin.rpc('platform_fail_payment', { p_reference: reference, p_mode: mode, p_raw: d });
    return { ok: false, status: d.status };
  }
  return { ok: false, status: d.status ?? 'pending' };
}

async function caller(req: Request) {
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data } = await admin.auth.getUser(token);
  if (!data?.user) return null;
  const { data: info } = await admin.rpc('platform_caller', { p_uid: data.user.id });
  return info ? { id: data.user.id, ...info } : null;
}

// Money rules: the business owes its price in its own currency (KES or TZS); Paystack is always charged in USD.
// The USD amount is worked out here from the saved exchange rates, never taken from the browser.
const priceView = (p: any) => ({ amount: p.total, currency: p.currency, charge_amount: p.charge_total, charge_currency: p.charge_currency, usd_rate: p.usd_rate,
  months: p.months, devices: p.devices, mode: p.mode });

// Works out the price on the server, records a pending payment, asks Paystack for a pay link.
async function startPayment(org: string, months: number | null, kind: 'QS' | 'RN', extra: Record<string, unknown> = {}) {
  const { data: price, error } = await admin.rpc('platform_compute_price', { p_org: org, p_months: months, p_devices: null });
  if (error) throw new Error(error.message);
  if (!(price.total >= 1) || !(price.charge_total >= 1)) throw new Error('There is nothing to pay for this period.');
  const email = await admin.rpc('platform_org_email', { p_org: org }).then((r) => r.data as string | null);
  if (!email) throw new Error('This business has no email address to send the receipt to.');
  const reference = `${kind}-${org.slice(0, 8)}-${Date.now().toString(36)}`;
  const { error: pe } = await admin.rpc('platform_create_pending', { p_org: org, p_reference: reference, p_amount: price.total, p_currency: price.currency, p_months: price.months, p_devices: price.devices, p_note: kind === 'RN' ? 'Automatic renewal' : null,
    p_charge_amount: price.charge_total, p_charge_currency: price.charge_currency, p_fx: { base_currency: price.base_currency, base_total: price.base_total, usd_rate: price.usd_rate } });
  if (pe) throw new Error(pe.message);
  return { price, email, reference, body: { email, amount: Math.round(price.charge_total * 100), currency: price.charge_currency, reference,
    metadata: { organization_id: org, months: price.months, devices: price.devices, mode: price.mode, ...extra } } };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Use POST.', 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? '');

    if (action === 'renew') {
      if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) return fail('Not allowed.', 401);
      const { data: due, error } = await admin.rpc('platform_due_renewals', { p_days: 2 });
      if (error) throw new Error(error.message);
      const out = { due: (due ?? []).length, charged: 0, pending: 0, failed: 0, errors: [] as string[] };
      for (const r of due ?? []) {
        try {
          const p = await startPayment(r.organization_id, r.months, 'RN');
          const { ok, json } = await paystack(r.mode, '/transaction/charge_authorization', { method: 'POST', body: JSON.stringify({ ...p.body, authorization_code: r.authorization_code }) });
          const st = json?.data?.status;
          if (ok && st === 'success') { const s = await settle(p.reference, r.mode); if (s.ok) out.charged++; else out.failed++; }
          else if (ok && st && st !== 'failed') out.pending++;                 // the webhook finishes it
          else { await admin.rpc('platform_fail_payment', { p_reference: p.reference, p_mode: r.mode, p_raw: json ?? {} }); out.failed++; }
        } catch (e) { out.failed++; out.errors.push(String((e as Error).message).slice(0, 120)); }
      }
      return reply(out);
    }

    const who = await caller(req);
    if (!who) return fail('Sign in first.', 401);

    if (action === 'status') {
      if (!who.developer) return fail('Not allowed.', 403);
      return reply({ test: !!SECRETS.test, live: !!SECRETS.live, cron: !!CRON_SECRET });
    }

    if (action === 'quote') {
      let org: string | null = null;
      if (who.developer) org = String(body.organization_id ?? '') || null;
      else if (who.is_admin) org = who.organization_id;
      if (!org) return fail('Not allowed.', 403);
      const { data: price, error } = await admin.rpc('platform_compute_price', { p_org: org, p_months: body.months ? Number(body.months) : null, p_devices: null });
      if (error) throw new Error(error.message);
      return reply(priceView(price));
    }

    if (action === 'init') {
      let org: string | null = null;
      if (who.developer) org = String(body.organization_id ?? '') || null;
      else if (who.is_admin) org = who.organization_id;
      if (!org) return fail('Not allowed.', 403);
      const months = body.months ? Number(body.months) : null;
      // The person confirmed an amount in the modal. If the rates changed since, ask them to look again.
      if (body.expect_usd != null) {
        const { data: now, error: qe } = await admin.rpc('platform_compute_price', { p_org: org, p_months: months, p_devices: null });
        if (qe) throw new Error(qe.message);
        if (Math.abs(Number(now.charge_total) - Number(body.expect_usd)) > 0.005) return reply({ error: 'The exchange rate changed. Please check the new amount.', changed: true, ...priceView(now) }, 409);
      }
      const p = await startPayment(org, months, 'QS');
      const callback = String(body.return_url ?? '') || CALLBACK;
      const { ok, json } = await paystack(p.price.mode, '/transaction/initialize', { method: 'POST', body: JSON.stringify({ ...p.body, callback_url: callback }) });
      if (!ok || !json?.data?.authorization_url) {
        await admin.rpc('platform_fail_payment', { p_reference: p.reference, p_mode: p.price.mode, p_raw: json ?? {} });
        return fail(json?.message ?? 'Paystack could not start the payment.', 502);
      }
      return reply({ url: json.data.authorization_url, reference: p.reference, ...priceView(p.price) });
    }

    return fail('Unknown action.');
  } catch (err) {
    console.error('paystack-checkout', err);
    return fail((err as Error).message || 'Something went wrong.', 400);
  }
});
