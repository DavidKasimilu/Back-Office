// Small helpers shared by every screen.
import { icon } from './icons.js';
export { icon };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '-');
export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-');
export const fmtMoney = (n, cur = 'KES') => { if (n == null || n === '') return '-'; const d = ['TZS', 'UGX', 'RWF', 'JPY'].includes(String(cur).toUpperCase()) ? 0 : 2; return `${Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })} ${cur}`; };
export const toInputDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
export const fromInputDate = (v, endOfDay = true) => (v ? new Date(`${v}T${endOfDay ? '23:59:59' : '00:00:00'}+03:00`).toISOString() : null);

// One badge style everywhere: soft tint, an icon plus a word (never colour alone).
// green = active / paid, amber = trial / grace, red = failed / suspended, blue = information, grey = neutral.
const STATES = {
  none: ['Not set up', 'muted', 'circle-dashed'], trial: ['Trial', 'warn', 'clock'], active: ['Active', 'ok', 'circle-check'], grace: ['Grace period', 'warn', 'triangle-alert'],
  read_only: ['Expired', 'bad', 'circle-alert'], suspended: ['Suspended', 'bad', 'ban'], cancelled: ['Cancelled', 'muted', 'circle-x'],
};
export const badge = (text, kind = 'muted', ic = '') => `<span class="badge ${kind}">${ic ? icon(ic, 12) : ''}${esc(text)}</span>`;
export const stateBadge = (state) => { const [t, c, i] = STATES[state] || [state || '-', 'muted', '']; return badge(t, c, i); };
export const SOURCES = { paystack: 'Online payment', cash: 'Cash / direct', complimentary: 'Complimentary' };

export function toast(message, kind = 'ok') {
  let host = $('#toasts');
  if (!host) { host = document.createElement('div'); host.id = 'toasts'; host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); document.body.appendChild(host); }
  while (host.children.length >= 4) host.firstElementChild.remove();   // stack neatly, never pile up
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.innerHTML = `${icon(kind === 'bad' ? 'circle-alert' : 'circle-check', 18)}<span>${esc(message)}</span>`;
  const close = () => { if (!t.isConnected) return; t.classList.add('out'); setTimeout(() => t.remove(), 150); };
  t.onclick = close;
  host.appendChild(t);
  setTimeout(close, kind === 'bad' ? 6000 : 3000);
}

// Empty state: an icon, one line and (optionally) a button. `action` is { label, href }.
export function emptyState({ icon: ic = 'inbox', title = 'Nothing here', text = '', action = null, tone = '' } = {}) {
  return `<div class="empty-state ${tone}"><span class="es-ic">${icon(ic, 22)}</span><b>${esc(title)}</b>${text ? `<p>${esc(text)}</p>` : ''}${action ? `<a class="btn" href="${esc(action.href)}">${esc(action.label)}</a>` : ''}</div>`;
}

// Skeleton loader shown while a page fetches: a title block, a few number cards and a table.
export function skeleton({ kpis = 4, rows = 5 } = {}) {
  const row = '<div class="sk-row"><i class="sk sk-line sk-w80"></i><i class="sk sk-line sk-w60"></i><i class="sk sk-line sk-w40"></i><i class="sk sk-line sk-w60"></i></div>';
  return `<div aria-busy="true" aria-label="Loading"><i class="sk sk-head"></i>
    ${kpis ? `<div class="grid kpis">${'<div class="card kpi"><i class="sk sk-line sk-w60"></i><i class="sk sk-num"></i></div>'.repeat(kpis)}</div>` : ''}
    <div class="table-wrap">${row.repeat(rows)}</div></div>`;
}

export function confirmDialog(message, { title = 'Are you sure?', okLabel = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'backdrop';
    wrap.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true"><h3>${esc(title)}</h3><p>${esc(message)}</p>
      <div class="dialog-actions"><button class="btn" data-x="no">Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-x="yes">${esc(okLabel)}</button></div></div>`;
    const done = (v) => { wrap.remove(); resolve(v); };
    wrap.addEventListener('click', (e) => { const x = e.target.dataset?.x; if (x) done(x === 'yes'); else if (e.target === wrap) done(false); });
    document.body.appendChild(wrap);
    wrap.querySelector('[data-x="yes"]').focus();
  });
}

// runs an async action on a button: disabled + "Saving..." while it works, errors shown as a toast
export async function withBusy(btn, label, fn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = label;
  try { return await fn(); }
  catch (e) { toast(e?.message || 'Something went wrong.', 'bad'); return undefined; }
  finally { btn.disabled = false; btn.textContent = old; }
}

// monthly price of the email add-on for a business: 0 when it is switched off, its own price if it has one, else the list price
export const emailMonthly = ({ enabled = true, own = '', list = null } = {}) => (enabled === false ? 0 : (own !== '' && own != null ? Number(own) : Number(list || 0)));

// price for a number of devices and months: list price, minus the period discount, minus the client's own discount
// The email add-on is a flat price per business per month (not per device). It is added before the discounts, like the server does.
export function quote({ pricePerDevice, devices, months, periodDiscount = 0, clientDiscount = 0, addonMonthly = 0 }) {
  if (pricePerDevice == null || pricePerDevice === '' || !(devices > 0) || !(months > 0)) return null;
  const base = (Number(pricePerDevice) * devices + Number(addonMonthly || 0)) * months;
  const afterPeriod = base * (1 - Number(periodDiscount || 0) / 100);
  const total = afterPeriod * (1 - Number(clientDiscount || 0) / 100);
  return { base, afterPeriod, total, addon: Number(addonMonthly || 0) * months, periodDiscount: Number(periodDiscount || 0), clientDiscount: Number(clientDiscount || 0) };
}

// Hold-to-confirm button: the button fills while it is held and the action runs when it is full.
// Releasing early cancels. Used for saving and deleting, so nothing important happens on a stray tap.
export function holdLabel(ic, text) { return `${icon(ic, 18)}<span>${esc(text)}</span>`; }
export function onHold(btn, fn, { ms = 900 } = {}) {
  if (!btn) return;
  let timer = null, busy = false;
  btn.classList.add('hold');
  btn.style.setProperty('--hold-ms', `${ms}ms`);
  const start = () => {
    if (busy || btn.disabled || timer) return;
    btn.classList.add('holding');
    timer = setTimeout(async () => {
      timer = null; busy = true;
      btn.classList.remove('holding'); btn.classList.add('busy'); btn.disabled = true;
      try { await fn(); } catch (e) { toast(e?.message || 'Something went wrong.', 'bad'); }
      finally { busy = false; btn.disabled = false; btn.classList.remove('busy'); }
    }, ms);
  };
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; btn.classList.remove('holding'); } };
  btn.addEventListener('pointerdown', (e) => { if (e.button > 0) return; start(); });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancel));
  btn.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); start(); } });
  btn.addEventListener('keyup', cancel);
  btn.addEventListener('blur', cancel);
  btn.addEventListener('click', (e) => e.preventDefault());
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
}
export const copyText = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch (e) { toast('Could not copy.', 'bad'); } };

// ---- Phase 2 helpers: dates, trends, sparklines, count-up ----
export const daysUntil = (d) => (d ? Math.ceil((new Date(d).getTime() - Date.now()) / 86400e3) : null);
export function relTime(d) {
  if (!d) return '-';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 30 * 86400) return `${Math.floor(s / 86400)}d ago`;
  return fmtDate(d);
}
// "In 3 days", "Today", "2 days ago"
export function dayPhrase(n) {
  if (n == null) return '';
  if (n === 0) return 'today';
  return n > 0 ? `in ${n} day${n === 1 ? '' : 's'}` : `${-n} day${n === -1 ? '' : 's'} ago`;
}
export function sparkline(values, { w = 72, h = 28 } = {}) {
  if (!values || values.length < 2) return '';
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1, pad = 3;
  const pts = values.map((v, i) => [pad + ((w - 2 * pad) * i) / (values.length - 1), h - pad - (h - 2 * pad) * ((v - min) / span)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path class="area" d="${line}L${pts[pts.length - 1][0].toFixed(1)} ${h}L${pts[0][0].toFixed(1)} ${h}Z"/><path d="${line}"/></svg>`;
}
export function trend(current, previous, label = 'vs last month') {
  if (!(previous > 0)) return `<small class="trend">${esc(label)}</small>`;
  const pct = Math.round(((current - previous) / previous) * 100);
  const cls = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
  return `<small class="trend ${cls}">${pct > 0 ? icon('trending-up', 14) : pct < 0 ? icon('trending-down', 14) : ''}${pct > 0 ? '+' : ''}${pct}% ${esc(label)}</small>`;
}
// Numbers with data-count="123" (and optional data-cur="KES") count up once per session, the first time they appear.
const counted = new Set();
export function countUp(root = document) {
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  root.querySelectorAll('[data-count]').forEach((el) => {
    const key = el.dataset.key || el.id || el.closest('[data-kpi]')?.dataset.kpi;
    const target = Number(el.dataset.count);
    if (!key || counted.has(key) || reduce || !Number.isFinite(target) || target === 0) return;
    counted.add(key);
    const fmt = (v) => (el.dataset.cur ? fmtMoney(v, el.dataset.cur) : Math.round(v).toLocaleString('en-US'));
    const t0 = performance.now(), dur = 700;
    const tick = (t) => { const k = Math.min(1, (t - t0) / dur); el.textContent = fmt(target * (1 - (1 - k) ** 3)); if (k < 1 && el.isConnected) requestAnimationFrame(tick); else el.textContent = fmt(target); };
    requestAnimationFrame(tick);
  });
}

// ---- Phase 3 helpers: density (comfortable / compact) ----
export const getDensity = () => { try { return localStorage.getItem('dd-density') === 'compact' ? 'compact' : 'comfortable'; } catch (e) { return 'comfortable'; } };
export function setDensity(d) {
  try { localStorage.setItem('dd-density', d); } catch (e) { /* ignore */ }
  document.documentElement.setAttribute('data-density', d);
}

// A dialog you can fill with your own markup. Returns { el, close }. Escape or a click outside closes it.
export function openModal(html, { wide = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'backdrop';
  wrap.innerHTML = `<div class="dialog${wide ? ' wide' : ''}" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  wrap.onmousedown = (e) => { if (e.target === wrap) close(); };
  document.addEventListener('keydown', onKey, true);
  document.body.appendChild(wrap);
  return { el: wrap, close };
}
// download text as a file (used for the payments CSV)
export function downloadText(filename, text, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob(['\ufeff', text], { type }));
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
