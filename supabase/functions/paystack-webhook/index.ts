// Paystack calls this when a payment succeeds. It is the only thing that marks a payment as paid.
//
// In Paystack (Settings > API Keys & Webhooks) set the Test AND Live webhook URL to:
//   https://<project>.supabase.co/functions/v1/paystack-webhook
// Secrets: PAYSTACK_SECRET_TEST, PAYSTACK_SECRET_LIVE (the same keys the checkout function uses).
// Deploy with:  supabase functions deploy paystack-webhook --no-verify-jwt     (Paystack sends no login; we check its signature)
//
// 1. The signature (HMAC SHA-512 of the raw body with your secret key) must match. Anything else is refused.
// 2. We never trust the body: we ask Paystack to verify the reference, and the database checks the amount.
// 3. A repeated event changes nothing (the database ignores a second "paid").
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const SECRETS: Record<string, string> = { test: Deno.env.get('PAYSTACK_SECRET_TEST') ?? '', live: Deno.env.get('PAYSTACK_SECRET_LIVE') ?? '' };
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const enc = new TextEncoder();
async function hmacHex(key: string, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(text)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const text = (s: string, status = 200) => new Response(s, { status });

async function verify(mode: string, reference: string) {
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, { headers: { Authorization: `Bearer ${SECRETS[mode]}` } });
  const json = await res.json().catch(() => ({}));
  return res.ok && json.status !== false ? json.data : null;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return text('Use POST.', 405);
  const raw = await req.text();
  const sig = (req.headers.get('x-paystack-signature') ?? '').toLowerCase();
  if (!sig) return text('No signature.', 401);

  let mode = '';
  for (const m of ['test', 'live']) {
    if (SECRETS[m] && same(sig, await hmacHex(SECRETS[m], raw))) { mode = m; break; }
  }
  if (!mode) return text('Bad signature.', 401);

  let event: any;
  try { event = JSON.parse(raw); } catch { return text('Bad body.', 400); }
  const reference = String(event?.data?.reference ?? '');
  if (!reference) return text('ok');

  try {
    if (event.event === 'charge.success') {
      const d = await verify(mode, reference);
      if (!d) return text('Could not verify, retry.', 502);        // Paystack will send it again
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
      }
    } else if (event.event === 'refund.processed') {
      await admin.rpc('platform_mark_refunded', { p_reference: reference, p_mode: mode });
    }
    return text('ok');
  } catch (err) {
    console.error('paystack-webhook', err);
    return text('Error, retry.', 500);
  }
});
