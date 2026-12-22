// Saving and exporting one business's data. The database functions do the reading; this file moves the pieces and builds the .zip.
import { supabase } from './supabase.js';

const PAGE = 2000;
let zipLib = null;
const fflate = () => (zipLib ||= import('https://esm.sh/fflate@0.8.2'));

async function call(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}
async function edge(body) {
  const { data, error } = await supabase.functions.invoke('business-snapshot', { body });
  if (data?.error) throw new Error(data.error);
  if (error) throw new Error(error.message || 'The snapshot service could not be reached. Is the business-snapshot function deployed?');
  return data;
}

// Keeps a copy in private storage. One request per table, so a slow table does not block the rest.
export async function saveSnapshot(org, reason, onProgress = () => {}) {
  const tables = (await call('dev_tenant_counts', { p_org: org })).filter((t) => t.rows > 0);
  const { id } = await edge({ action: 'begin', org, reason });
  const manifest = [];
  try {
    for (let i = 0; i < tables.length; i++) {
      onProgress(`Saving ${tables[i].table} (${i + 1} of ${tables.length})`, i / Math.max(tables.length, 1));
      manifest.push(await edge({ action: 'table', id, org, table: tables[i].table }));
    }
  } catch (e) {
    await edge({ action: 'finish', id, org, ok: false, manifest }).catch(() => {});
    throw e;
  }
  onProgress('Finishing', 1);
  return (await edge({ action: 'finish', id, org, ok: true, manifest })).snapshot;
}

// Builds a .zip in the browser (one .ndjson file per table, one JSON object per line) and records that an export was made.
export async function exportZip(org, name, onProgress = () => {}) {
  const { zipSync, strToU8 } = await fflate();
  const tables = (await call('dev_tenant_counts', { p_org: org })).filter((t) => t.rows > 0);
  const id = await call('dev_begin_snapshot', { p_org: org, p_kind: 'download', p_reason: 'Export' });
  const files = {}, manifest = [];
  try {
    for (let i = 0; i < tables.length; i++) {
      const t = tables[i].table; let offset = 0, rows = 0; const lines = [];
      for (;;) {
        onProgress(`Reading ${t} (${i + 1} of ${tables.length})`, i / Math.max(tables.length, 1));
        const r = await call('dev_export_table', { p_org: org, p_table: t, p_offset: offset, p_limit: PAGE });
        for (const row of r.rows) lines.push(JSON.stringify(row));
        rows += r.count;
        if (r.count < PAGE) break;
        offset += PAGE;
      }
      const u8 = strToU8(lines.length ? `${lines.join('\n')}\n` : '');
      files[`${t}.ndjson`] = u8; manifest.push({ table: t, rows, bytes: u8.length });
    }
    files['manifest.json'] = strToU8(JSON.stringify({ organization_id: org, business: name, created_at: new Date().toISOString(), tables: manifest }, null, 2));
    onProgress('Packing the file', 1);
    const zip = zipSync(files, { level: 6 });
    await call('dev_finish_snapshot', { p_id: id, p_status: 'complete', p_manifest: manifest, p_prefix: null });
    return { blob: new Blob([zip], { type: 'application/zip' }), manifest };
  } catch (e) {
    await call('dev_finish_snapshot', { p_id: id, p_status: 'failed', p_manifest: manifest, p_prefix: null }).catch(() => {});
    throw e;
  }
}

// Downloads a stored snapshot as one .zip
export async function downloadStored(snapshotId, onProgress = () => {}) {
  const { zipSync } = await fflate();
  const { files } = await edge({ action: 'sign', id: snapshotId });
  const out = {};
  for (let i = 0; i < files.length; i++) {
    onProgress(`Downloading ${files[i].name} (${i + 1} of ${files.length})`, i / files.length);
    const res = await fetch(files[i].url);
    if (!res.ok) throw new Error(`Could not read ${files[i].name}.`);
    out[files[i].name] = new Uint8Array(await res.arrayBuffer());
  }
  return new Blob([zipSync(out, { level: 6 })], { type: 'application/zip' });
}

export const deleteSnapshot = (id) => edge({ action: 'delete', id });
export const purgeExpired = () => edge({ action: 'purge_expired' });
export const keepSnapshot = (id, days) => call('dev_set_snapshot_expiry', { p_id: id, p_days: days });

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
