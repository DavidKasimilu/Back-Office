// A small command line for checking on and managing the platform. Only fixed commands, nothing else runs.
// Commands that change something print what they would do, and only act when you add --yes.
import { supabase } from '../supabase.js';
import { state } from '../state.js';
import { VERSION } from '../config.js';
import { fmtDateTime, icon, copyText } from '../ui.js';

const HISTORY_KEY = 'dd-term-history';
let cache = { at: 0, list: [] };
const history = (() => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch (e) { return []; } })();

const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, Math.max(n, String(s ?? '').length));
const table = (rows, cols) => {
  const w = cols.map((c) => Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)));
  return [cols.map((c, i) => pad(c.toUpperCase(), w[i])).join('  '), ...rows.map((r) => cols.map((c, i) => pad(r[c], w[i])).join('  '))];
};
const ago = (ms) => { const m = Math.floor(ms / 60000); const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`; };
const rpc = async (n, a) => { const { data, error } = await supabase.rpc(n, a); if (error) throw new Error(error.message); return data; };

async function businesses() {
  if (Date.now() - cache.at > 30000) cache = { at: Date.now(), list: await rpc('dev_list_businesses') };
  return cache.list;
}
async function findBiz(q) {
  if (!q) throw new Error('Give a business name or id.');
  const s = q.toLowerCase();
  const hits = (await businesses()).filter((b) => b.organization_id.startsWith(s) || String(b.name || '').toLowerCase().includes(s) || String(b.owner_email || '').toLowerCase().includes(s));
  if (!hits.length) throw new Error(`No business matches "${q}".`);
  if (hits.length > 1) throw new Error(`Several match "${q}": ${hits.slice(0, 6).map((b) => b.name || b.organization_id.slice(0, 8)).join(', ')}. Be more specific.`);
  return hits[0];
}
const needWrite = () => { if (!state.canWrite()) throw new Error('Your developer role is read-only.'); };

// Each command: [help text, async (args, flags, out) => void]
const COMMANDS = {
  help: ['List commands, or help <command>', async ([c], f, out) => {
    if (c && COMMANDS[c]) return out(`${c}: ${COMMANDS[c][0]}`);
    out('Commands (add --yes to anything that changes data):', 'dim');
    Object.entries(COMMANDS).forEach(([k, v]) => out(`  ${pad(k, 12)} ${v[0]}`));
  }],
  clear: ['Clear the screen', async () => { throw Object.assign(new Error('clear'), { clear: true }); }],
  whoami: ['Who you are signed in as', async (a, f, out) => out(`${state.admin.email} (${state.admin.role}), mode ${state.mode}`)],
  version: ['Dashboard version', async (a, f, out) => out(`Devs ver${VERSION}`)],
  date: ['Server and local time', async (a, f, out) => { const t = await rpc('dev_ping'); out(`Server ${fmtDateTime(t)}\nLocal  ${fmtDateTime(new Date().toISOString())}`); }],
  echo: ['Print text', async (a, f, out) => out(a.join(' '))],
  history: ['Commands you ran before', async (a, f, out) => history.slice(-20).forEach((h, i) => out(`${pad(i + 1, 3)} ${h}`))],
  mode: ['Show or switch mode: mode test | mode live', async ([m], f, out) => {
    if (m === 'test' || m === 'live') { state.setMode(m); out(`Mode is now ${m}. Reloading...`, 'warn'); setTimeout(() => location.reload(), 500); } else out(`Mode is ${state.mode}`);
  }],
  systeminfo: ['Database, platform and this browser at a glance', async (a, f, out) => {
    const t0 = performance.now(); const s = await rpc('dev_sysinfo'); const ms = Math.round(performance.now() - t0);
    const p = s.platform || {};
    out(`QuickSell Devs ver${VERSION}`);
    out(`Browser      ${navigator.userAgent.slice(0, 70)}   online: ${navigator.onLine ? 'yes' : 'NO'}`);
    out(`Signed in    ${state.admin.email} (${state.admin.role}), mode ${state.mode}`);
    out(`Database     ${s.version}`);
    out(`Size         ${s.size}   tables ${s.tables}   cache hit ${s.cache_hit_percent ?? '-'}%`);
    out(`Up for       ${ago(Date.now() - new Date(s.started_at).getTime())}`);
    out(`Connections  ${s.connections} of ${s.max_connections}   long queries ${s.long_queries}   waiting on locks ${s.waiting_on_locks}`, s.long_queries || s.waiting_on_locks ? 'warn' : '');
    out(`Extensions   pg_cron ${s.pg_cron ? 'on' : 'OFF'}   pg_net ${s.pg_net ? 'on' : 'OFF'}`, s.pg_cron && s.pg_net ? '' : 'warn');
    out(`Platform     ${p.businesses} businesses, ${p.subscriptions} subscriptions, ${p.seats_signed_in} devices signed in, ${p.payments_pending} payments pending`);
    out(`Round trip   ${ms} ms`, ms > 1500 ? 'warn' : 'ok');
  }],
  ping: ['Round trip time: ping db | ping fn | ping (both)', async ([what = 'all'], f, out) => {
    if (what === 'db' || what === 'all') {
      const t = [];
      for (let i = 0; i < 4; i++) { const t0 = performance.now(); await rpc('dev_ping'); t.push(Math.round(performance.now() - t0)); }
      out(`database: ${t.join(' ms, ')} ms   (avg ${Math.round(t.reduce((x, y) => x + y, 0) / t.length)} ms)`, 'ok');
    }
    if (what === 'fn' || what === 'all') {
      const t0 = performance.now();
      const { data, error } = await supabase.functions.invoke('paystack-checkout', { body: { action: 'status' } });
      const ms = Math.round(performance.now() - t0);
      out(error || !data ? `functions: not reachable (${ms} ms). Is the online payment function deployed?` : `functions: ${ms} ms`, error || !data ? 'err' : 'ok');
    }
    if (!['db', 'fn', 'all'].includes(what)) throw new Error('Use: ping db | ping fn');
  }],
  db: ['Database: db status | db tables | db size', async ([sub = 'status'], f, out) => {
    if (sub === 'tables') { const t = await rpc('dev_db_tables', { p_limit: 15 }); table(t, ['table', 'rows', 'size']).forEach((l) => out(l)); return; }
    const s = await rpc('dev_sysinfo');
    if (sub === 'size') return out(`${s.size} (${s.bytes ?? s.size_bytes} bytes)`);
    if (sub !== 'status') throw new Error('Use: db status | db tables | db size');
    out(`${s.version}`); out(`size ${s.size}, ${s.tables} tables, cache hit ${s.cache_hit_percent}%`);
    out(`connections ${s.connections}/${s.max_connections}, long queries ${s.long_queries}, lock waits ${s.waiting_on_locks}`, s.long_queries || s.waiting_on_locks ? 'warn' : 'ok');
  }],
  jobs: ['Scheduled jobs and their last run', async (a, f, out) => {
    const j = await rpc('dev_cron_jobs');
    if (!j.length) return out('No scheduled jobs found (pg_cron off, or none set).', 'warn');
    table(j.map((x) => ({ job: x.name, schedule: x.schedule, last: x.last_run ? fmtDateTime(x.last_run) : '-', status: x.last_status || '-' })), ['job', 'schedule', 'last', 'status']).forEach((l) => out(l));
  }],
  biz: ['Find businesses: biz <text>   (no text lists all)', async ([...q], f, out) => {
    const s = q.join(' ').toLowerCase();
    const list = (await businesses()).filter((b) => !s || String(b.name || '').toLowerCase().includes(s) || String(b.owner_email || '').toLowerCase().includes(s));
    if (!list.length) return out('Nothing found.', 'warn');
    table(list.slice(0, 40).map((b) => ({ id: b.organization_id.slice(0, 8), name: b.name || '-', state: b.state?.state || 'none', devices: `${b.seats_active}/${b.subscription?.devices_allowed ?? '-'}`, ends: b.state?.ends_at ? b.state.ends_at.slice(0, 10) : '-' })), ['id', 'name', 'state', 'devices', 'ends']).forEach((l) => out(l));
  }],
  sub: ['One business: sub <name>', async ([...q], f, out) => {
    const b = await findBiz(q.join(' ')); const d = await rpc('dev_business_detail', { p_org: b.organization_id });
    const s = d.subscription;
    out(`${b.name}  (${b.organization_id})`);
    out(s ? `state ${d.state?.state}  mode ${s.mode}  source ${s.source}  devices ${s.devices_allowed}  period ${s.period_months}m  discount ${s.discount_percent}%` : 'no subscription yet');
    if (s) out(`trial ends ${s.trial_ends_at ? s.trial_ends_at.slice(0, 10) : '-'}   paid until ${s.current_period_end ? s.current_period_end.slice(0, 10) : '-'}`);
    out(`${d.shops.length} shops, ${d.staff} people, ${d.payments.length} payments, ${d.seats.filter((x) => !x.revoked_at).length} devices signed in`);
  }],
  sessions: ['Devices signed in: sessions <name>', async ([...q], f, out) => {
    const b = await findBiz(q.join(' ')); const d = await rpc('dev_business_detail', { p_org: b.organization_id });
    const live = d.seats.filter((s) => !s.revoked_at);
    if (!live.length) return out('No devices signed in.', 'warn');
    table(live.map((s, i) => ({ '#': i + 1, device: s.device_name || 'POS', last_seen: fmtDateTime(s.last_seen_at) })), ['#', 'device', 'last_seen']).forEach((l) => out(l));
  }],
  kick: ['Sign a device out: kick <name> <#> --yes', async (args, f, out) => {
    const n = Number(args[args.length - 1]); const b = await findBiz(args.slice(0, -1).join(' '));
    const d = await rpc('dev_business_detail', { p_org: b.organization_id }); const live = d.seats.filter((s) => !s.revoked_at); const seat = live[n - 1];
    if (!seat) throw new Error('No such device number. Run: sessions <name>');
    if (!f.yes) return out(`Would sign out "${seat.device_name || 'POS'}" of ${b.name}. Add --yes to do it.`, 'warn');
    needWrite(); await rpc('dev_kick_seat', { p_seat: seat.id }); out(`Signed out ${seat.device_name || 'POS'}.`, 'ok');
  }],
  devices: ['Change the number of devices: devices <name> <number> [reason] --yes', async (args, f, out) => {
    const i = args.findIndex((x) => /^\d+$/.test(x)); if (i < 1) throw new Error('Use: devices <name> <number> [reason] --yes');
    const b = await findBiz(args.slice(0, i).join(' ')); const n = Number(args[i]); const why = args.slice(i + 1).join(' ');
    const d = await rpc('dev_business_detail', { p_org: b.organization_id }); const s = d.subscription;
    if (!s) throw new Error(`${b.name} has no plan yet.`);
    const live = d.seats.filter((x) => !x.revoked_at).length, drop = ['trial', 'active'].includes(s.status) ? Math.max(0, live - n) : 0;
    if (!f.yes) return out(`Would change ${b.name} from ${s.devices_allowed} to ${n} devices${drop ? ` and sign out ${drop} (longest unused first)` : ''}. Add --yes to do it.`, 'warn');
    needWrite(); const r = await rpc('dev_set_devices', { p_org: b.organization_id, p_devices: n, p_reason: why }); cache.at = 0;
    out(`Done. ${r.from} to ${r.to} devices${r.signed_out ? `, ${r.signed_out} signed out` : ''}.`, 'ok');
  }],
  grant: ['Free days: grant <name> <days> [reason] --yes', async (args, f, out) => {
    const i = args.findIndex((x) => /^\d+$/.test(x)); if (i < 1) throw new Error('Use: grant <name> <days> [reason] --yes');
    const b = await findBiz(args.slice(0, i).join(' ')); const days = Number(args[i]); const why = args.slice(i + 1).join(' ');
    if (!f.yes) return out(`Would add ${days} free days to ${b.name}. Add --yes to do it.`, 'warn');
    needWrite(); const r = await rpc('dev_grant_free_days', { p_org: b.organization_id, p_days: days, p_reason: why }); cache.at = 0;
    out(`Done. Now until ${r.until.slice(0, 10)}.`, 'ok');
  }],
  audit: ['Recent changes: audit [count]', async ([n = '10'], f, out) => {
    const { data, error } = await supabase.from('platform_audit_log').select('*').order('id', { ascending: false }).limit(Math.min(50, Number(n) || 10));
    if (error) throw new Error(error.message);
    table(data.map((r) => ({ when: fmtDateTime(r.at), who: r.actor_email || '-', action: r.action })), ['when', 'who', 'action']).forEach((l) => out(l));
  }],
  payments: ['Online payment keys and server check: payments status', async (a, f, out) => {
    const { data, error } = await supabase.functions.invoke('paystack-checkout', { body: { action: 'status' } });
    if (error || !data) throw new Error('The online payment function did not answer. Is it deployed?');
    out(`test key ${data.test ? 'set' : 'MISSING'}   live key ${data.live ? 'set' : 'MISSING'}   cron secret ${data.cron ? 'set' : 'MISSING'}`, data.test && data.live && data.cron ? 'ok' : 'warn');
  }],
};

export function parseLine(line) {
  const tokens = (line.match(/"[^"]*"|\S+/g) || []).map((t) => t.replace(/^"|"$/g, ''));
  const flags = {}; const args = [];
  tokens.slice(1).forEach((t) => { if (t.startsWith('--')) flags[t.slice(2)] = true; else args.push(t); });
  return { cmd: (tokens[0] || '').toLowerCase(), args, flags };
}

const NAME_CMDS = ['biz', 'sub', 'sessions', 'kick', 'grant', 'devices'];   // commands whose first argument is a business

export async function renderTerminal(root) {
  root.innerHTML = `<div class="term-wrap">
    <div class="term-bar"><span class="muted">Type <kbd>Tab</kbd> to complete, <kbd>↑</kbd> for history. Changes need <kbd>--yes</kbd>.</span>
      <span class="row" style="gap:8px"><button class="btn small" type="button" id="t-copy">${icon('copy', 16)}Copy output</button><button class="btn small" type="button" id="t-clear">Clear</button></span></div>
    <div class="term" id="term"><div class="term-out" id="out" aria-live="polite"></div>
    <form class="term-line" id="line" autocomplete="off"><span class="prompt">${state.admin.email.split('@')[0]}@qs:~$</span>
    <input id="cmd" type="text" spellcheck="false" autocapitalize="off" autocorrect="off" aria-label="Command" /></form>
    <div class="term-sug" id="sug"></div>
    <div class="term-hint" id="hint"></div></div></div>`;
  const out = root.querySelector('#out'), input = root.querySelector('#cmd'), term = root.querySelector('#term'), sug = root.querySelector('#sug'), hint = root.querySelector('#hint');
  const print = (text, cls = '') => { String(text).split('\n').forEach((l) => { const d = document.createElement('div'); d.className = `ln ${cls}`; d.textContent = l; out.appendChild(d); }); term.scrollTop = term.scrollHeight; };
  print(`QuickSell Devs ver${VERSION}. Type help.`, 'dim');
  let pos = history.length, options = [];
  root.querySelector('#t-copy').onclick = () => copyText([...out.querySelectorAll('.ln')].map((l) => l.textContent).join('\n'));
  root.querySelector('#t-clear').onclick = () => { out.innerHTML = ''; input.focus(); };
  term.addEventListener('click', (e) => { if (!window.getSelection().toString() && !e.target.closest('button')) input.focus(); });

  // suggestions: commands while typing the first word, business names after a command that takes one
  const refresh = async () => {
    const raw = input.value, v = raw.toLowerCase(), first = v.split(/\s+/)[0];
    const c = COMMANDS[first];
    hint.textContent = c && /\s/.test(raw) ? c[0] : '';
    if (!/\s/.test(raw)) options = Object.keys(COMMANDS).filter((k) => v && k.startsWith(v) && k !== v).map((k) => ({ text: `${k} `, label: k }));
    else if (NAME_CMDS.includes(first) && raw.split(/\s+/).length === 2) {
      const frag = raw.split(/\s+/)[1].toLowerCase();
      try { options = (await businesses()).filter((b) => !frag || String(b.name || '').toLowerCase().includes(frag)).slice(0, 6).map((b) => ({ text: `${first} ${/\s/.test(b.name || '') ? `"${b.name}"` : b.name} `, label: b.name || b.organization_id.slice(0, 8) })); } catch (e) { options = []; }
    } else options = [];
    sug.innerHTML = options.map((o, i) => `<button type="button" data-i="${i}">${o.label.replace(/</g, '&lt;')}</button>`).join('');
  };
  sug.onclick = (e) => { const b = e.target.closest('[data-i]'); if (b) { input.value = options[Number(b.dataset.i)].text; input.focus(); refresh(); } };
  input.addEventListener('input', refresh);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') { e.preventDefault(); pos = Math.max(0, pos - 1); input.value = history[pos] || ''; refresh(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); pos = Math.min(history.length, pos + 1); input.value = history[pos] || ''; refresh(); }
    else if (e.key === 'Tab') { e.preventDefault(); if (options.length) { input.value = options[0].text; refresh(); } }
    else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); out.innerHTML = ''; }
  });
  root.querySelector('#line').onsubmit = async (e) => {
    e.preventDefault();
    const line = input.value.trim(); input.value = ''; options = []; sug.innerHTML = ''; hint.textContent = ''; if (!line) return;
    history.push(line); pos = history.length;
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-50))); } catch (err) { /* ignore */ }
    print(`$ ${line}`, 'cmd');
    const { cmd, args, flags } = parseLine(line);
    const c = COMMANDS[cmd];
    if (!c) { print(`${cmd}: command not found. Type help.`, 'err'); return; }
    input.disabled = true;
    try { await c[1](args, flags, print); }
    catch (err) { if (err.clear) out.innerHTML = ''; else print(err.message || 'Failed.', 'err'); }
    finally { input.disabled = false; input.focus(); term.scrollTop = term.scrollHeight; }
  };
  input.focus();
}
