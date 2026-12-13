// Supabase Edge Function: staff-admin
// Creates / updates / removes staff LOGINS and their profiles on the server, so the browser can never
// choose a role, an organization or another company's shop for anyone.
//
// Deploy:   supabase functions deploy staff-admin
// Secrets:  supabase secrets set ALLOWED_ORIGINS=https://your-app-domain.com
// (SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided automatically.)
//
// Needs the 20261128 and 20261129 migrations (access_roles, pin_org_conflict ...).
// Until it is applied the function still works with the old tier names (role: 'cashier' | 'manager' ...).
//
// Remove moves an employee to a 30-day bin (needs 20261213_employee_recycle_bin.sql); restore / purge / purge_expired finish the job.
// Business-rule errors are returned as HTTP 200 + {"error": "..."} so the browser can show the message.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIERS = ['admin', 'manager', 'cashier', 'staff'];
const CREATABLE_BY_ADMIN = ['admin', 'manager', 'cashier', 'staff'];
const CREATABLE_BY_MANAGER = ['cashier', 'staff'];

// rights a manager has when his profile has no role row yet (same list as default_rights('manager') in SQL)
const MANAGER_DEFAULT_RIGHTS = ['dashboard.view', 'sales.view', 'products.manage', 'inventory.manage', 'customers.manage',
  'discounts.manage', 'employees.manage', 'roles.view', 'settings.view',
  'can_void_receipts', 'can_apply_manual_discounts', 'can_view_cost_prices', 'can_adjust_inventory'];

type AccessRole = {
  id: string; organization_id: string; name: string; base_role: string;
  pos_access: boolean; backoffice_access: boolean; rights: string[]; deleted_at: string | null;
};

function hasRight(rights: string[], key: string): boolean {
  return rights.includes('*') || rights.includes(key) || (key.endsWith('.view') && rights.includes(key.replace(/\.view$/, '.manage')));
}

// same rule as public.is_weak_pin() in the database (which is the final authority)
function isWeakPin(pin: string): boolean {
  if (!/^\d{4}$/.test(pin)) return true;
  if (/^(\d)\1{3}$/.test(pin)) return true;
  return ['0123','1234','2345','3456','4567','5678','6789','3210','4321','5432','6543','7654','8765','9876',
          '1212','2121','1122','2211','0101','1010','2580','0852','1357','2468','1004','2000','2001','6969','4200','1313','1999'].includes(pin);
}
const PIN_HELP = 'The PIN must be 4 digits and easy patterns are refused (1234, 0000, 1111, 2580, ...).';

// Everyone unlocks the POS lock screen with ONLY their 4-digit PIN, so a PIN must be unique among the people
// who appear on the same lock screen: a shop's employees plus the company-wide administrators.
const BIN_DAYS = 30;
const PIN_CLASH = 'That PIN is already used by another employee in this store. Choose a different PIN.';

type Scope = { all: boolean; ids: string[] };

async function pinTaken(admin: any, scope: Scope, orgId: string, pin: string, excludeId: string | null): Promise<boolean> {
  const { data, error } = await admin.rpc('pin_conflict_for_scope', {
    p_org: orgId, p_shop_ids: scope.ids, p_all: scope.all, p_pin: pin, p_exclude_user: excludeId,
  });
  if (error) { console.error('pin conflict check', error.message); return false; }   // not installed yet: do not block PIN changes
  return data === true;
}

function corsHeaders(req: Request) {
  const origin = req.headers.get('Origin') ?? '';
  const allow = ALLOWED_ORIGINS.length === 0 ? '*' : ALLOWED_ORIGINS.includes(origin) ? origin : '';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

function reply(req: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), 'Content-Type': 'application/json' },
  });
}
const fail = (req: Request, message: string) => reply(req, { error: message }, 200);

function tempPassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== 'POST') return reply(req, { error: 'Method not allowed' }, 405);

  try {
    // ---- 1. Who is calling? (verified from their own JWT, never from the request body) ----
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return reply(req, { error: 'Not signed in' }, 401);

    const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: authHeader } } });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) return reply(req, { error: 'Not signed in' }, 401);

    const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

    // role_id only exists after the migration: fall back to the old column list if the select is refused
    let callerRes = await admin
      .from('profiles')
      .select('id, role, role_id, shop_id, organization_id, is_active')
      .eq('id', userData.user.id)
      .maybeSingle();
    if (callerRes.error) {
      callerRes = await admin
        .from('profiles')
        .select('id, role, shop_id, organization_id, is_active')
        .eq('id', userData.user.id)
        .maybeSingle();
    }
    const caller = callerRes.data as any;

    if (!caller || caller.is_active === false || !caller.organization_id) return fail(req, 'Your account is not active.');
    const callerRole = String(caller.role);
    const isAdmin = ['admin', 'owner'].includes(callerRole);
    const isManager = callerRole === 'manager';

    // the caller's rights come from his role; administrators have all of them
    let callerRights: string[] = isAdmin ? ['*'] : (isManager ? MANAGER_DEFAULT_RIGHTS : []);
    if (!isAdmin && caller.role_id) {
      const { data: cr } = await admin.from('access_roles').select('rights').eq('id', caller.role_id).is('deleted_at', null).maybeSingle();
      if (cr?.rights) callerRights = cr.rights as string[];
    }
    if (!isAdmin && !(isManager && hasRight(callerRights, 'employees.manage'))) {
      return fail(req, 'You do not have the right to manage employees.');
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? '');

    // ---- helper: load a target profile and check the caller may manage it ----
    async function loadManageableTarget(id: unknown, allowSelf = false) {
      if (typeof id !== 'string' || !UUID.test(id)) return { error: 'Invalid employee id.' };
      if (!allowSelf && id === caller!.id) return { error: 'You cannot do this to your own account.' };
      let res = await admin
        .from('profiles')
        .select('id, role, role_id, shop_id, organization_id, email, full_name')
        .eq('id', id)
        .maybeSingle();
      if (res.error) {
        res = await admin.from('profiles').select('id, role, shop_id, organization_id, email, full_name').eq('id', id).maybeSingle();
      }
      const target = res.data as any;
      // same wording whether it does not exist or belongs to another company (no information leak)
      if (!target || target.organization_id !== caller!.organization_id) return { error: 'Employee not found.' };
      if (!isAdmin && id !== caller!.id) {
        if (['admin', 'owner', 'manager'].includes(String(target.role))) return { error: 'Managers cannot manage administrators or other managers.' };
        if (target.shop_id !== caller!.shop_id) return { error: 'You can only manage staff of your own store.' };
      }
      return { target };
    }

    // ---- helper: turn {role_id} (or the old {role}) into a security tier + role row ----
    async function resolveRole(roleId: unknown, legacyRole: unknown) {
      if (roleId) {
        if (typeof roleId !== 'string' || !UUID.test(roleId)) return { error: 'Invalid role.' };
        const { data, error } = await admin
          .from('access_roles').select('*')
          .eq('id', roleId).eq('organization_id', caller!.organization_id).is('deleted_at', null).maybeSingle();
        if (error || !data) return { error: 'That role does not exist.' };
        const tier = String((data as AccessRole).base_role);
        const allowed = isAdmin ? CREATABLE_BY_ADMIN : CREATABLE_BY_MANAGER;
        if (!allowed.includes(tier)) return { error: 'You are not allowed to give that role.' };
        return { tier, accessRole: data as AccessRole };
      }
      const tier = String(legacyRole ?? 'cashier');
      if (!TIERS.includes(tier)) return { error: 'Choose a role for this employee.' };
      const allowed = isAdmin ? CREATABLE_BY_ADMIN : CREATABLE_BY_MANAGER;
      if (!allowed.includes(tier)) return { error: 'You are not allowed to create that role.' };
      return { tier, accessRole: null as AccessRole | null };
    }

    async function checkShop(shopId: string) {
      if (!UUID.test(shopId)) return 'Invalid store branch.';
      if (!isAdmin && shopId !== caller!.shop_id) return 'You can only add staff to your own store.';
      const { data: shop } = await admin
        .from('shops').select('id').eq('id', shopId).eq('organization_id', caller!.organization_id).maybeSingle();
      if (!shop) return 'That store branch is not part of your company.';
      return null;
    }

    // ---- helper: which shops will this employee work in? (a list, or all) ----
    // Only administrators choose; a manager always adds people to his own shop.
    async function resolveShops(b: any, tier: string): Promise<{ error?: string; scope?: Scope }> {
      let all = b.all_shops === true;
      let ids: string[] = Array.isArray(b.shop_ids)
        ? [...new Set<string>(b.shop_ids.map((x: unknown) => String(x)))]
        : (b.shop_id ? [String(b.shop_id)] : []);
      if (!isAdmin) { all = false; ids = caller!.shop_id ? [caller!.shop_id] : []; }
      for (const id of ids) {
        const err = await checkShop(id);
        if (err) return { error: err };
      }
      if (tier === 'admin' && !all && ids.length === 0) all = true;       // administrators are company-wide by default
      if (!all && ids.length === 0) return { error: 'Choose at least one shop for this employee.' };
      return { scope: { all, ids: all ? [] : ids } };
    }

    // ================= CREATE =================
    if (action === 'create') {
      const fullName = String(body.full_name ?? '').trim();
      let email = String(body.email ?? '').trim().toLowerCase();
      const phone = body.phone ? String(body.phone).trim().slice(0, 30) : null;
      const posPin = body.pos_pin ? String(body.pos_pin).trim() : null;
      const givenPassword = body.password ? String(body.password) : '';
      const commission = Number(body.commission_rate ?? 0);
      const isActive = body.is_active !== false;

      if (!fullName || fullName.length > 120) return fail(req, 'Full name is required.');
      if (email && !EMAIL.test(email)) return fail(req, 'Enter a valid email address.');
      if (posPin && isWeakPin(posPin)) return fail(req, PIN_HELP);
      if (givenPassword && (givenPassword.length < 8 || givenPassword.length > 72)) {
        return fail(req, 'The password must be 8 to 72 characters.');
      }
      if (givenPassword && givenPassword.toLowerCase() === email) return fail(req, 'The password cannot be the email address.');
      if (!(commission >= 0 && commission <= 100)) return fail(req, 'Commission must be between 0 and 100.');

      const r = await resolveRole(body.role_id, body.role);
      if ('error' in r) return fail(req, r.error!);
      const tier = r.tier!;
      const accessRole = r.accessRole;

      // every employee who can use the POS must have a PIN
      if (accessRole?.pos_access && !posPin) return fail(req, 'A 4-digit POS PIN is required for this role.');

      // Email and phone are only a must for administrators (and for roles that sign in to the back office,
      // which needs an email). Everybody else needs just a name, a role and a PIN.
      const needsEmail = tier === 'admin' || !!accessRole?.backoffice_access;
      if (!email) {
        if (needsEmail) return fail(req, 'Email is required for this role.');
        // the login system needs an address: make a private one nobody will ever mail
        email = `staff-${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}@noemail.quicksell.invalid`;
      }
      if (tier === 'admin' && !phone) return fail(req, 'Phone number is required for administrators.');

      const sr = await resolveShops(body, tier);
      if (sr.error) return fail(req, sr.error);
      const scope = sr.scope!;
      const shopId = scope.all ? null : scope.ids[0];

      // The PIN alone identifies the person on the lock screen, so it must be unique in every shop they work in.
      if (posPin && await pinTaken(admin, scope, caller.organization_id, posPin, null)) {
        return fail(req, PIN_CLASH);
      }

      // A profile row already using this email blocks the new login. If it belongs to a real login it is
      // a genuine duplicate; if it is a leftover without a login (failed earlier attempt, old employee
      // screen) it is cleaned up so the email can be used again.
      const emailPattern = email.replace(/[\\%_]/g, (c) => '\\' + c);
      const { data: existingProfile } = await admin.from('profiles').select('id').ilike('email', emailPattern).maybeSingle();
      if (existingProfile) {
        const { data: existingLogin } = await admin.auth.admin.getUserById(existingProfile.id);
        if (existingLogin?.user) return fail(req, 'This email is already in use by another account. Use a different email.');
        const { error: leftoverErr } = await admin.from('profiles').delete().eq('id', existingProfile.id);
        if (leftoverErr) {
          return fail(req, 'An old staff record with this email still has sales history and cannot be reused. Use a different email.');
        }
      }

      // Password: the one you typed, else a generated one. Only roles with Back office access need a password
      // they can use, so only then is the generated one shown (once). A POS-only employee gets a random password
      // nobody knows (they sign in with their PIN, and can set a password later with "Forgot password").
      const needsPassword = accessRole ? accessRole.backoffice_access : !posPin;
      const generated = !givenPassword && needsPassword;
      const password = givenPassword || tempPassword();
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        // The signup trigger reads this flag and skips creating a new company for this person.
        // (Skipping provisioning can never grant access, so it is safe even if a user could set it.)
        user_metadata: { full_name: fullName, provisioned_by_server: true },
        app_metadata: { provisioned_by_server: true },
      });
      if (createErr || !created?.user) {
        if (/already|registered|exists/i.test(createErr?.message ?? '')) {
          return fail(req, 'This email is already registered. Use a different email, or ask the person to sign in.');
        }
        // GoTrue hides the real cause behind "Database error creating new user"; the cause is in Postgres logs.
        console.error('createUser failed', JSON.stringify({ message: createErr?.message, status: createErr?.status, code: (createErr as any)?.code }));
        if (/database error/i.test(createErr?.message ?? '')) {
          return fail(req, 'The database rejected the new login (a trigger on the auth users table raised an error). The exact reason is in Supabase > Logs > Postgres, at the time you clicked Create.');
        }
        return fail(req, 'Could not create the login: ' + (createErr?.message ?? 'unknown error'));
      }

      // upsert: a signup trigger may already have inserted a bare profile row for this new login;
      // this overwrites it with the correct role / shop / company (always the CALLER's company)
      const profileRow: Record<string, unknown> = {
        id: created.user.id,
        email,
        full_name: fullName,
        phone,
        role: tier,
        shop_id: shopId,
        all_shops: scope.all,
        organization_id: caller.organization_id,
        pos_pin: null,                              // plain-text PINs are never stored; see staff_pin_credentials
        commission_rate: commission,
        is_active: isActive,
      };
      if (accessRole) profileRow.role_id = accessRole.id;
      const { error: profileErr } = await admin.from('profiles').upsert(profileRow, { onConflict: 'id' });
      if (profileErr) {
        await admin.from('profiles').delete().eq('id', created.user.id);   // no leftover profile
        await admin.auth.admin.deleteUser(created.user.id);                // no half-created account
        return fail(req, 'Could not save the employee: ' + profileErr.message);
      }

      if (!scope.all && scope.ids.length) {
        const { error: esErr } = await admin.from('employee_shops').insert(
          scope.ids.map((id) => ({ user_id: created.user.id, shop_id: id, organization_id: caller.organization_id })));
        if (esErr) console.error('employee_shops insert', esErr.message);   // table missing before the migration: main shop still works
      }

      if (posPin) {
        const { error: pinErr } = await admin.rpc('set_staff_pin', { p_user_id: created.user.id, p_pin: posPin });
        if (pinErr) {
          await admin.from('profiles').delete().eq('id', created.user.id);
          await admin.auth.admin.deleteUser(created.user.id);
          return fail(req, pinErr.message);
        }
      }

      return reply(req, {
        ok: true,
        id: created.user.id,
        temp_password: generated ? password : undefined,   // only returned when the system generated it
        password_set: !!givenPassword,
        pin_set: !!posPin,
      });
    }

    // ================= UPDATE =================
    // Changes name, phone, role, shop, commission, active status and (optionally) the PIN.
    // A person may edit only his own name and phone.
    if (action === 'update') {
      const t = await loadManageableTarget(body.id, true);
      if ('error' in t) return fail(req, t.error!);
      const target = t.target!;
      const isSelf = target.id === caller.id;

      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };

      if (body.full_name !== undefined) {
        const fullName = String(body.full_name ?? '').trim();
        if (!fullName || fullName.length > 120) return fail(req, 'Full name is required.');
        patch.full_name = fullName;
      }
      if (body.phone !== undefined) patch.phone = body.phone ? String(body.phone).trim().slice(0, 30) : null;

      let accessRole: AccessRole | null = null;
      let effTier = String(target.role);
      let effShop: string | null = target.shop_id ?? null;
      let newScope: Scope | null = null;

      if (!isSelf) {
        if (body.commission_rate !== undefined) {
          const commission = Number(body.commission_rate);
          if (!(commission >= 0 && commission <= 100)) return fail(req, 'Commission must be between 0 and 100.');
          patch.commission_rate = commission;
        }
        if (body.is_active !== undefined) patch.is_active = body.is_active !== false;

        if (body.role_id !== undefined || body.role !== undefined) {
          const r = await resolveRole(body.role_id, body.role);
          if ('error' in r) return fail(req, r.error!);
          effTier = r.tier!;
          accessRole = r.accessRole;
          patch.role = effTier;
          if (accessRole) patch.role_id = accessRole.id;
        }
        if (body.shop_ids !== undefined || body.all_shops !== undefined || body.shop_id !== undefined) {
          const sr = await resolveShops(body, effTier);
          if (sr.error) return fail(req, sr.error);
          newScope = sr.scope!;
          effShop = newScope.all ? null : newScope.ids[0];
          patch.shop_id = effShop;
          patch.all_shops = newScope.all;
        }
        if (!['admin', 'owner'].includes(effTier) && !effShop && !(newScope?.all)) {
          const { data: cur } = await admin.from('profiles').select('all_shops').eq('id', target.id).maybeSingle();
          if (!(cur as any)?.all_shops) return fail(req, 'Choose at least one shop for this employee.');
        }

        // never leave the company without an active administrator
        const wasAdmin = ['admin', 'owner'].includes(String(target.role));
        const stillAdmin = ['admin', 'owner'].includes(effTier) && patch.is_active !== false;
        if (wasAdmin && !stillAdmin) {
          const { count } = await admin
            .from('profiles').select('id', { count: 'exact', head: true })
            .eq('organization_id', caller.organization_id).in('role', ['admin', 'owner']).eq('is_active', true);
          if ((count ?? 0) <= 1) return fail(req, 'The company must keep at least one active administrator.');
        }
      }

      // PIN rules
      const posPin = body.pos_pin ? String(body.pos_pin).trim() : null;
      if (posPin) {
        if (isWeakPin(posPin)) return fail(req, PIN_HELP);
        let scope: Scope | null = newScope;
        if (!scope) {
          const { data: cur } = await admin.from('profiles').select('all_shops').eq('id', target.id).maybeSingle();
          const { data: es } = await admin.from('employee_shops').select('shop_id').eq('user_id', target.id);
          const ids = (es ?? []).map((r: any) => r.shop_id as string);
          if (effShop && !ids.includes(effShop)) ids.push(effShop);
          scope = { all: !!(cur as any)?.all_shops || ids.length === 0, ids };
        }
        if (await pinTaken(admin, scope, caller.organization_id, posPin, target.id)) return fail(req, PIN_CLASH);
      }
      if (!isSelf && !posPin) {
        // a role with POS access needs a PIN: check the employee has one already
        if (!accessRole && (target as any).role_id && body.role_id === undefined) {
          const { data: cur } = await admin.from('access_roles').select('*').eq('id', (target as any).role_id).maybeSingle();
          accessRole = (cur as AccessRole) ?? null;
        }
        if (accessRole?.pos_access) {
          const { data: cred } = await admin.from('staff_pin_credentials').select('user_id').eq('user_id', target.id).maybeSingle();
          if (!cred) return fail(req, 'This role can sign in to the POS, so a 4-digit PIN is required. Enter a PIN.');
        }
      }

      const { error: updErr } = await admin.from('profiles').update(patch).eq('id', target.id);
      if (updErr) return fail(req, 'Could not save the employee: ' + updErr.message);

      if (newScope) {
        await admin.from('employee_shops').delete().eq('user_id', target.id);
        if (!newScope.all && newScope.ids.length) {
          await admin.from('employee_shops').insert(
            newScope.ids.map((id) => ({ user_id: target.id, shop_id: id, organization_id: caller.organization_id })));
        }
      }

      if (posPin) {
        const { error: pinErr } = await admin.rpc('set_staff_pin', { p_user_id: target.id, p_pin: posPin });
        if (pinErr) return fail(req, 'Details saved, but the PIN was not changed: ' + pinErr.message);
      }
      return reply(req, { ok: true, pin_set: !!posPin });
    }

    // ================= REMOVE (moves the employee to the 30-day bin) =================
    // Nothing is destroyed: sign-in is switched off and the person appears under Deleted items,
    // where an administrator can restore them. After 30 days they are removed for good (see purge below).
    if (action === 'remove') {
      const t = await loadManageableTarget(body.id);
      if ('error' in t) return fail(req, t.error!);
      const target = t.target!;

      if (['admin', 'owner'].includes(String(target.role))) {
        const { count } = await admin
          .from('profiles').select('id', { count: 'exact', head: true })
          .eq('organization_id', caller.organization_id).in('role', ['admin', 'owner']).eq('is_active', true);
        if ((count ?? 0) <= 1) return fail(req, 'You cannot remove the last administrator of the company.');
      }

      const now = new Date().toISOString();
      const { error: delErr } = await admin.from('profiles')
        .update({ deleted_at: now, deleted_by: caller.id, purged_at: null, is_active: false, updated_at: now })
        .eq('id', target.id);
      if (delErr) {
        if (/deleted_at|deleted_by|purged_at/i.test(delErr.message)) {
          return fail(req, 'The employee bin is not set up yet. Run the 20261213_employee_recycle_bin.sql migration first.');
        }
        return fail(req, 'Could not remove the employee: ' + delErr.message);
      }
      await admin.auth.admin.updateUserById(target.id, { ban_duration: '876000h' });   // cannot sign in anywhere
      return reply(req, { ok: true, mode: 'binned', days: BIN_DAYS });
    }

    // ================= RESTORE (from the bin) =================
    if (action === 'restore') {
      const t = await loadManageableTarget(body.id);
      if ('error' in t) return fail(req, t.error!);
      const { data: row } = await admin.from('profiles').select('deleted_at, purged_at').eq('id', t.target!.id).maybeSingle();
      if (!(row as any)?.deleted_at || (row as any)?.purged_at) return fail(req, 'This employee is not in the bin.');
      const { error: resErr } = await admin.from('profiles')
        .update({ deleted_at: null, deleted_by: null, is_active: true, updated_at: new Date().toISOString() })
        .eq('id', t.target!.id);
      if (resErr) return fail(req, 'Could not restore the employee: ' + resErr.message);
      await admin.auth.admin.updateUserById(t.target!.id, { ban_duration: 'none' });
      return reply(req, { ok: true });
    }

    // ================= PURGE (delete for good) =================
    // body.id: one binned employee ("Delete forever"). action 'purge_expired': everyone binned for 30+ days.
    if (action === 'purge' || action === 'purge_expired') {
      if (!isAdmin) return fail(req, 'Only an administrator can delete employees permanently.');
      let ids: string[] = [];
      if (action === 'purge') {
        const t = await loadManageableTarget(body.id);
        if ('error' in t) return fail(req, t.error!);
        const { data: row } = await admin.from('profiles').select('deleted_at, purged_at').eq('id', t.target!.id).maybeSingle();
        if (!(row as any)?.deleted_at) return fail(req, 'Move the employee to the bin first.');
        ids = [t.target!.id];
      } else {
        const cutoff = new Date(Date.now() - BIN_DAYS * 86400000).toISOString();
        const { data: old, error: oldErr } = await admin.from('profiles').select('id')
          .eq('organization_id', caller.organization_id).is('purged_at', null).not('deleted_at', 'is', null).lt('deleted_at', cutoff);
        if (oldErr) return reply(req, { ok: true, purged: 0 });          // migration not applied yet
        ids = (old ?? []).map((r: any) => r.id as string);
      }
      let purged = 0;
      for (const id of ids) {
        const { error: delErr } = await admin.from('profiles').delete().eq('id', id);
        if (delErr) {
          if (delErr.code === '23503') {
            // has sales history: the record stays for audit (name on old receipts), sign-in stays off, and it leaves the bin
            await admin.from('profiles').update({ purged_at: new Date().toISOString(), is_active: false, shop_id: null }).eq('id', id);
            await admin.auth.admin.updateUserById(id, { ban_duration: '876000h' });
            purged++;
            continue;
          }
          if (action === 'purge') return fail(req, 'Could not delete the employee: ' + delErr.message);
          continue;
        }
        await admin.auth.admin.deleteUser(id);
        purged++;
      }
      return reply(req, { ok: true, purged });
    }

    // ================= SET SIGN-IN PIN =================
    // (There is no "clear PIN": every employee with POS access must have one, so a PIN can only be replaced.)
    if (action === 'set_pin') {
      const t = await loadManageableTarget(body.id, true);
      if ('error' in t) return fail(req, t.error!);
      const pin = String(body.pin ?? '').trim();
      if (isWeakPin(pin)) return fail(req, PIN_HELP);
      {
        const { data: cur } = await admin.from('profiles').select('all_shops').eq('id', t.target!.id).maybeSingle();
        const { data: es } = await admin.from('employee_shops').select('shop_id').eq('user_id', t.target!.id);
        const ids = (es ?? []).map((r: any) => r.shop_id as string);
        if (t.target!.shop_id && !ids.includes(t.target!.shop_id)) ids.push(t.target!.shop_id);
        const scope: Scope = { all: !!(cur as any)?.all_shops || ids.length === 0, ids };
        if (await pinTaken(admin, scope, caller.organization_id, pin, t.target!.id)) return fail(req, PIN_CLASH);
      }
      const { error: pinErr } = await admin.rpc('set_staff_pin', { p_user_id: t.target!.id, p_pin: pin });
      if (pinErr) return fail(req, pinErr.message);
      return reply(req, { ok: true });
    }

    // ================= RESET PASSWORD =================
    if (action === 'reset_password') {
      const t = await loadManageableTarget(body.id);
      if ('error' in t) return fail(req, t.error!);
      const password = tempPassword();
      const { error: pwErr } = await admin.auth.admin.updateUserById(t.target!.id, { password });
      if (pwErr) return fail(req, 'Could not reset the password: ' + pwErr.message);
      return reply(req, { ok: true, temp_password: password });
    }

    return fail(req, 'Unknown action.');
  } catch (err) {
    console.error('staff-admin error', err);
    return reply(req, { error: 'Unexpected server error.' }, 500);
  }
});