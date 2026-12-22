// Stored snapshots of one business, kept in the private storage bucket "business-snapshots" (created by migration 20261233).
// Only developers can use it. Every database call is made AS the developer who is signed in, so the same rules as the dashboard apply
// (an owner or finance role is needed, and the data map must be complete). Only the file storage uses the service key.
//
//   action "begin"          { org, reason }                 starts a snapshot, returns { id }
//   action "table"          { id, org, table }              copies one table of that business into the bucket as <org>/<id>/<table>.ndjson
//   action "finish"         { id, org, manifest, ok }       writes manifest.json and closes the snapshot
//   action "sign"           { id }                          short-lived download links for every file of a stored snapshot
//   action "delete"         { id }                          removes a snapshot and its files
//   action "purge_expired"  {}                              removes snapshots past their expiry (never for archived businesses)
//
// Deploy with:  supabase functions deploy business-snapshot --no-verify-jwt     (the code checks the caller itself)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const BUCKET = 'business-snapshots';
const PAGE = 2000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLE = /^[a-z_][a-z0-9_]{0,62}$/;

const service = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (message: string, status = 400) => reply({ error: message }, status);

async function removePrefix(prefix: string | null) {
  if (!prefix || !prefix.endsWith('/')) return;
  const folder = prefix.slice(0, -1);
  const { data } = await service.storage.from(BUCKET).list(folder, { limit: 1000 });
  const paths = (data ?? []).map((f) => `${folder}/${f.name}`);
  if (paths.length) await service.storage.from(BUCKET).remove(paths);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return fail('Use POST.', 405);
  const auth = req.headers.get('Authorization') ?? '';
  if (!/^Bearer\s+\S+/i.test(auth)) return fail('Sign in first.', 401);
  // the developer's own session: the database decides whether they are allowed
  const dev = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: who } = await dev.auth.getUser();
  if (!who?.user) return fail('Sign in first.', 401);

  let body: any;
  try { body = await req.json(); } catch { return fail('Send JSON.'); }
  const action = String(body?.action ?? '');
  try {
    if (action === 'begin') {
      if (!UUID.test(String(body.org))) return fail('Missing business.');
      const { data, error } = await dev.rpc('dev_begin_snapshot', { p_org: body.org, p_kind: 'stored', p_reason: body.reason ?? null });
      if (error) return fail(error.message);
      return reply({ id: data });
    }

    if (action === 'table') {
      const { id, org, table } = body;
      if (!UUID.test(String(id)) || !UUID.test(String(org)) || !TABLE.test(String(table))) return fail('Bad request.');
      const { data: snap, error: sErr } = await dev.rpc('dev_get_snapshot', { p_id: id });
      if (sErr) return fail(sErr.message);
      if (snap.organization_id !== org || snap.status !== 'running' || snap.kind !== 'stored') return fail('That snapshot is not running.');
      const lines: string[] = [];
      let offset = 0, rows = 0;
      for (;;) {
        const { data, error } = await dev.rpc('dev_export_table', { p_org: org, p_table: table, p_offset: offset, p_limit: PAGE });
        if (error) return fail(error.message);
        for (const r of data.rows) lines.push(JSON.stringify(r));
        rows += data.count;
        if (data.count < PAGE) break;
        offset += PAGE;
      }
      const text = lines.length ? lines.join('\n') + '\n' : '';
      const bytes = new TextEncoder().encode(text).length;
      const { error: upErr } = await service.storage.from(BUCKET).upload(`${org}/${id}/${table}.ndjson`, new Blob([text], { type: 'application/x-ndjson' }), { upsert: true });
      if (upErr) return fail('Could not save the file: ' + upErr.message, 500);
      return reply({ table, rows, bytes });
    }

    if (action === 'finish') {
      const { id, org } = body;
      if (!UUID.test(String(id)) || !UUID.test(String(org))) return fail('Bad request.');
      const ok = body.ok !== false;
      const manifest = Array.isArray(body.manifest) ? body.manifest.map((m: any) => ({ table: String(m.table), rows: Number(m.rows) || 0, bytes: Number(m.bytes) || 0 })) : [];
      const prefix = `${org}/${id}/`;
      if (ok) {
        const { error: mErr } = await service.storage.from(BUCKET).upload(`${prefix}manifest.json`,
          new Blob([JSON.stringify({ snapshot: id, organization_id: org, created_at: new Date().toISOString(), tables: manifest }, null, 2)], { type: 'application/json' }), { upsert: true });
        if (mErr) return fail('Could not save the manifest: ' + mErr.message, 500);
      }
      const { data, error } = await dev.rpc('dev_finish_snapshot', { p_id: id, p_status: ok ? 'complete' : 'failed', p_manifest: manifest, p_prefix: prefix });
      if (error) return fail(error.message);
      if (!ok) await removePrefix(prefix);
      return reply({ snapshot: data });
    }

    if (action === 'sign') {
      if (!UUID.test(String(body.id))) return fail('Bad request.');
      const { data: snap, error } = await dev.rpc('dev_get_snapshot', { p_id: body.id });
      if (error) return fail(error.message);
      if (snap.kind !== 'stored' || snap.status !== 'complete' || !snap.storage_prefix) return fail('This snapshot has no stored files.');
      const names = [...(snap.manifest ?? []).map((m: any) => `${m.table}.ndjson`), 'manifest.json'];
      const files: { name: string; url: string }[] = [];
      for (const name of names) {
        const { data } = await service.storage.from(BUCKET).createSignedUrl(`${snap.storage_prefix}${name}`, 600);
        if (data?.signedUrl) files.push({ name, url: data.signedUrl });
      }
      return reply({ files });
    }

    if (action === 'delete') {
      if (!UUID.test(String(body.id))) return fail('Bad request.');
      const { data: prefix, error } = await dev.rpc('dev_delete_snapshot', { p_id: body.id });
      if (error) return fail(error.message);
      await removePrefix(prefix);
      return reply({ ok: true });
    }

    if (action === 'purge_expired') {
      const { data: list, error } = await dev.rpc('dev_expired_snapshots');
      if (error) return fail(error.message);
      let n = 0;
      for (const s of list ?? []) {
        const { data: prefix, error: dErr } = await dev.rpc('dev_delete_snapshot', { p_id: s.id });
        if (!dErr) { await removePrefix(prefix); n += 1; }
      }
      return reply({ removed: n });
    }

    return fail('Unknown action.');
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'Something went wrong.', 500);
  }
});
