// Supabase Edge Function: staff-vault
//
// Admin tools for employee sign-in details:
//   update_email    { id, email }          change an employee's sign-in email (admins only)
//   reset_password  { id, password? }      set the back office password: the one given (8-72 characters), or a generated temporary one; returns it
//   store_secret    { id, kind, value }    keep an encrypted copy of a PIN / password that was just set
//   reveal          { id }                 return the stored PIN / password (admins only, logged)
//
// Secrets to set (Supabase > Edge Functions > Secrets):
//   CREDENTIAL_VAULT_KEY   base64 of 32 random bytes, e.g.  openssl rand -base64 32
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase itself.
//
// The caller is always identified from their own JWT. The target employee must be visible to the
// caller under normal Row Level Security (so another company's staff can never be reached), and
// the tier rules below decide what each role may do.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
// Handled problems are returned with status 200 and { error } so the app can show the message.
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (error: string) => json({ error });

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ADMIN_TIERS = ['admin', 'owner'];
const LOW_TIERS = ['cashier', 'staff'];

// ---- encryption (AES-256-GCM, bound to the user id and the kind of secret) ------------------
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function vaultKey() {
  const raw = Deno.env.get('CREDENTIAL_VAULT_KEY');
  if (!raw) throw new Error('CREDENTIAL_VAULT_KEY is not set');
  const bytes = unb64(raw.trim());
  if (bytes.length !== 32) throw new Error('CREDENTIAL_VAULT_KEY must be 32 bytes (base64)');
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function encrypt(plain: string, userId: string, kind: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const additionalData = new TextEncoder().encode(`${userId}:${kind}`);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, await vaultKey(), new TextEncoder().encode(plain)),
  );
  return `${b64(iv)}.${b64(ct)}`;
}
async function decrypt(blob: string | null, userId: string, kind: string) {
  if (!blob) return null;
  try {
    const [iv, ct] = blob.split('.');
    const additionalData = new TextEncoder().encode(`${userId}:${kind}`);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(iv), additionalData },
      await vaultKey(),
      unb64(ct),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

// 12 characters, no look-alikes (0/O, 1/l/I), at least one of each kind
function makePassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789'];
  const all = sets.join('');
  const pick = (chars: string) => chars[crypto.getRandomValues(new Uint32Array(1))[0] % chars.length];
  const out = sets.map(pick);
  while (out.length < 12) out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!;
    const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const authHeader = req.headers.get('Authorization') ?? '';

    // who is calling (their own token, so Row Level Security applies to every read below)
    const asUser = createClient(url, anon, { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } });
    const admin = createClient(url, service, { auth: { persistSession: false } });

    const { data: u } = await asUser.auth.getUser();
    const authUser = u?.user;
    if (!authUser) return fail('Please sign in again.');

    const { data: caller } = await asUser.from('profiles').select('id, role, email, is_active').eq('id', authUser.id).maybeSingle();
    if (!caller || caller.is_active === false) return fail('Your account cannot do this.');
    const callerIsAdmin = ADMIN_TIERS.includes(caller.role);
    const callerIsManager = caller.role === 'manager';
    if (!callerIsAdmin && !callerIsManager) return fail('Only administrators and managers can do this.');

    const body = await req.json().catch(() => ({}));
    const { action, id } = body as { action?: string; id?: string };
    if (!action || !id) return fail('Missing request details.');
    if (id === caller.id) return fail('Use your own profile for your own sign-in details.');

    // the employee must be visible to the caller (same company / shops) ...
    const { data: target } = await asUser.from('profiles').select('id, role, email, full_name').eq('id', id).maybeSingle();
    if (!target) return fail('Employee not found.');
    // ... and managers only reach cashier-level staff; nobody but the owner touches the owner
    if (target.role === 'owner' && caller.role !== 'owner') return fail('Only the business owner can do this for the owner account.');
    if (!callerIsAdmin && !LOW_TIERS.includes(target.role)) return fail('Managers can only do this for cashier-level employees.');

    const log = async (event_type: string, details: Record<string, unknown>) => {
      try {
        await admin.from('access_logs').insert([{
          shop_id: body.shop_id || null,
          user_id: caller.id,
          user_email: caller.email,
          event_type,
          details: { target_id: target.id, target_name: target.full_name, ...details },
          created_at: new Date().toISOString(),
        }]);
      } catch { /* the log must never block the action */ }
    };

    const saveSecret = async (kind: 'pin' | 'password', value: string) => {
      const enc = await encrypt(value, target.id, kind);
      const now = new Date().toISOString();
      const row = kind === 'pin'
        ? { user_id: target.id, pin_enc: enc, pin_updated_at: now, updated_by: caller.id, updated_at: now }
        : { user_id: target.id, password_enc: enc, password_updated_at: now, updated_by: caller.id, updated_at: now };
      const { error } = await admin.from('staff_credential_vault').upsert(row, { onConflict: 'user_id' });
      if (error) throw error;
    };

    // ---------------------------------------------------------------- update_email
    if (action === 'update_email') {
      if (!callerIsAdmin) return fail('Only an administrator can change an employee email.');
      const email = String(body.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email)) return fail('Enter a valid email address.');
      if (email === String(target.email || '').toLowerCase()) return json({ ok: true, email });

      const { error } = await admin.auth.admin.updateUserById(target.id, { email, email_confirm: true });
      if (error) {
        if (/already|registered|exists|duplicate/i.test(error.message)) return fail('That email is already used by another account.');
        return fail(error.message);
      }
      // keep the profile copy in step (a trigger may already have done it)
      const { error: pErr } = await admin.from('profiles').update({ email }).eq('id', target.id);
      if (pErr && !/duplicate|unique/i.test(pErr.message)) return fail(`Sign-in email changed, but the profile could not be updated: ${pErr.message}`);

      await log('employee_email_changed', { from: target.email, to: email });
      return json({ ok: true, email });
    }

    // ---------------------------------------------------------------- reset_password
    if (action === 'reset_password') {
      const given = body.password === undefined || body.password === null ? '' : String(body.password);
      if (given && (given.length < 8 || given.length > 72)) return fail('The password must be 8 to 72 characters.');
      if (given && given.toLowerCase() === String(target.email || '').toLowerCase()) return fail('The password cannot be the email address.');
      const temp = given || makePassword();
      const { error } = await admin.auth.admin.updateUserById(target.id, { password: temp });
      if (error) return fail(error.message);
      await saveSecret('password', temp);
      await log('employee_password_reset', { custom: !!given });
      return json({ ok: true, temp_password: temp });
    }

    // ---------------------------------------------------------------- store_secret
    if (action === 'store_secret') {
      const kind = body.kind === 'pin' ? 'pin' : body.kind === 'password' ? 'password' : null;
      const value = String(body.value ?? '');
      if (!kind) return fail('Unknown secret type.');
      if (kind === 'pin' && !/^\d{4}$/.test(value)) return fail('The PIN must be 4 digits.');
      if (kind === 'password' && (value.length < 8 || value.length > 72)) return fail('The password must be 8 to 72 characters.');
      await saveSecret(kind, value);
      return json({ ok: true });
    }

    // ---------------------------------------------------------------- reveal
    if (action === 'reveal') {
      if (!callerIsAdmin) return fail('Only an administrator can view sign-in details.');
      const { data: row, error } = await admin.from('staff_credential_vault').select('*').eq('user_id', target.id).maybeSingle();
      if (error) return fail(error.message);
      const pin = await decrypt(row?.pin_enc ?? null, target.id, 'pin');
      const password = await decrypt(row?.password_enc ?? null, target.id, 'password');
      await log('employee_credentials_viewed', { pin: !!pin, password: !!password });
      return json({
        ok: true,
        pin,
        password,
        pin_updated_at: pin ? row?.pin_updated_at : null,
        password_updated_at: password ? row?.password_updated_at : null,
      });
    }

    return fail('Unknown action.');
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(/CREDENTIAL_VAULT_KEY/.test(msg) ? 'The credential vault is not set up yet (missing CREDENTIAL_VAULT_KEY secret).' : msg);
  }
});