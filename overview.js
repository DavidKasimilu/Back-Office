// Overview: what needs attention first, numbers second, charts last.
import { supabase } from '../supabase.js';
import { state } from '../state.js';
import { localizeAnalytics } from '../fx.js';
import { esc, stateBadge, fmtDate, fmtMoney, icon, emptyState, daysUntil, dayPhrase, sparkline, trend, countUp } from '../ui.js';

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monthName = (s) => new Date(`${s}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short' });
const enc = encodeURIComponent;

// archived businesses whose keep-until date has passed: a reminder to decide (nothing is deleted automatically)
export function archiveItems(all) {
  return (all || []).filter((b) => b.archive && daysUntil(b.archive.delete_after) != null && daysUntil(b.archive.delete_after) <= 0).map((b) => ({
    rank: 5, tone: 'warn', ic: 'lock', name: b.name || 'Unnamed', href: `#/business/${enc(b.organization_id)}/data`, key: b.organization_id,
    sub: `Archive kept until ${fmtDate(b.archive.delete_after)}. Restore it, or extend the time.`, act: ['Open', `#/business/${enc(b.organization_id)}/data`], n: 0 }));
}

// one entry per thing that needs doing, most urgent first
export function attentionItems(rows, analytics) {
  const items = [];
  const a = analytics;
  const stuck = (a?.failed || 0) + (a?.pending_stuck || 0);
  if (stuck) items.push({ rank: 0, tone: 'bad', ic: 'circle-alert', title: `${stuck} payment${stuck === 1 ? '' : 's'} need a look`, sub: `${a.failed || 0} failed, ${a.pending_stuck || 0} stuck pending`, act: ['Review', '#/analytics'], key: 'pay' });
  rows.forEach((b) => {
    const st = b.state?.state, end = b.state?.ends_at, n = daysUntil(end), id = enc(b.organization_id), name = b.name || 'Unnamed';
    const base = { name, href: `#/business/${id}`, key: b.organization_id };
    if (!b.subscription) items.push({ ...base, rank: 4, tone: 'info', ic: 'user-plus', sub: 'Registered, waiting for a plan', act: ['Set up', `#/onboard/${id}`], n: 0 });
    else if (st === 'suspended') items.push({ ...base, rank: 1, tone: 'bad', ic: 'ban', sub: 'Suspended', act: ['Open', `#/business/${id}`], n: n ?? 0 });
    else if (st === 'read_only') items.push({ ...base, rank: 1, tone: 'bad', ic: 'circle-alert', sub: `Expired ${fmtDate(end)}`, act: ['Record payment', `#/business/${id}/payments`], n: n ?? 0 });
    else if (st === 'grace') items.push({ ...base, rank: 2, tone: 'warn', ic: 'triangle-alert', sub: `In grace period${b.state?.grace_ends_at ? `, full use until ${fmtDate(b.state.grace_ends_at)}` : ''}`, act: ['Record payment', `#/business/${id}/payments`], n: n ?? 0 });
    else if (['trial', 'active'].includes(st) && n != null && n <= 7) items.push({ ...base, rank: 3, tone: 'warn', ic: st === 'trial' ? 'clock' : 'refresh-cw', sub: `${st === 'trial' ? 'Trial ends' : 'Renews'} ${dayPhrase(n)} (${fmtDate(end)})`,
      act: st === 'trial' ? ['Add days', `#/business/${id}/subscription`] : ['Open', `#/business/${id}`], n });
  });
  return items.sort((x, y) => x.rank - y.rank || (x.n ?? 0) - (y.n ?? 0));
}

const attnRow = (it) => `<div class="attn-row"><span class="attn-ic ${it.tone}">${icon(it.ic, 18)}</span>
  <div class="attn-main">${it.href ? `<a href="${it.href}">${esc(it.name)}</a>` : `<b>${esc(it.title)}</b>`}<span>${esc(it.sub)}</span></div>
  <a class="btn small attn-act" href="${it.act[1]}">${esc(it.act[0])}${icon('arrow-right', 14)}</a></div>`;

export async function renderOverview(root) {
  const today = new Date(), ago = new Date(today); ago.setDate(ago.getDate() - 179);
  const [ov, list, an] = await Promise.all([
    supabase.rpc('dev_overview'), supabase.rpc('dev_list_businesses'),
    supabase.rpc('dev_analytics', { p_from: ymd(ago), p_to: ymd(today), p_mode: state.mode }).then((r) => { if (r.data) localizeAnalytics(r.data); return r; }, () => ({ error: true })),
  ]);
  if (ov.error) throw new Error(ov.error.message);
  if (list.error) throw new Error(list.error.message);
  const o = ov.data || {};
  const a = an.error ? null : an.data;           // money figures are a bonus: the page still works without them
  const rows = (list.data || []).filter((b) => !b.archive && (!b.subscription || b.subscription.mode === state.mode));
  const by = o.by_state || {};
  const items = [...attentionItems(rows, a), ...archiveItems(list.data)];
  const ending = rows.filter((b) => ['trial', 'active'].includes(b.state?.state) && b.state?.ends_at && daysUntil(b.state.ends_at) <= 7 && daysUntil(b.state.ends_at) >= 0);
  const trialsEnding = ending.filter((b) => b.state.state === 'trial').length;
  const monthly = (a?.monthly || []).slice(-6);
  const tot = (m) => (m ? (m.paystack || 0) + (m.cash || 0) : 0);
  const cur = a?.currency;
  const stuck = (a?.failed || 0) + (a?.pending_stuck || 0);

  const kpi = ({ key, label, value, href, tone = '', money = false, foot = '', spark = '' }) => `
    <a class="card kpi ${tone}" href="${href}" data-kpi="${key}"><span>${esc(label)}</span>
      <div class="kpi-row"><b data-count="${money ? value : Number(value)}" ${money ? `data-cur="${esc(cur)}"` : ''}>${money ? esc(fmtMoney(value, cur)) : esc(value)}</b>${spark}</div>${foot}</a>`;
  const cards = [
    a ? kpi({ key: 'mrr', label: `Monthly revenue (${cur})`, value: Math.round(a.mrr || 0), href: '#/analytics', spark: sparkline(monthly.map(tot)), foot: trend(tot(monthly.at(-1)), tot(monthly.at(-2))) })
      : kpi({ key: 'biz', label: 'Businesses', value: o.businesses ?? 0, href: '#/businesses', foot: `<small>${o.shops ?? 0} shops</small>` }),
    kpi({ key: 'active', label: 'Active', value: by.active ?? 0, href: '#/businesses/active', foot: `<small>${by.trial ?? 0} on trial</small>` }),
    kpi({ key: 'ending', label: 'Trials ending', value: trialsEnding, href: '#/businesses/ending', tone: trialsEnding ? 'warn' : '', foot: '<small>in the next 7 days</small>' }),
    a ? kpi({ key: 'failed', label: 'Failed payments', value: stuck, href: '#/analytics', tone: stuck ? 'bad' : '', foot: `<small>${a.failed || 0} failed, ${a.pending_stuck || 0} stuck</small>` })
      : kpi({ key: 'grace', label: 'Grace period', value: by.grace ?? 0, href: '#/businesses/grace', tone: by.grace ? 'warn' : '', foot: '<small>still have full use</small>' }),
  ];
  const shown = items.slice(0, 8);
  const maxBar = Math.max(1, ...monthly.map(tot));
  const pct = o.devices_paid ? Math.min(100, Math.round((100 * (o.devices_in_use || 0)) / o.devices_paid)) : 0;
  const STATES = [['active', 'Active'], ['trial', 'Trial'], ['grace', 'Grace period'], ['read_only', 'Expired'], ['suspended', 'Suspended']];

  root.innerHTML = `
    <div class="grid kpis">${cards.join('')}</div>
    <div class="split">
      <div>
        <div class="sec-head"><h2>Needs attention${items.length ? ` <span class="badge muted">${items.length}</span>` : ''}</h2><a href="#/businesses">All businesses</a></div>
        <div class="card attn">${shown.length ? shown.map(attnRow).join('') + (items.length > shown.length ? `<div class="attn-row"><div class="attn-main"><span>${items.length - shown.length} more not shown</span></div><a class="btn small attn-act" href="#/businesses">View all</a></div>` : '')
          : emptyState({ icon: 'circle-check', tone: 'ok', title: 'All good', text: 'No trials ending soon, nothing in grace or expired, no payment problems.' })}</div>
        ${monthly.length ? `<div class="sec-head" style="margin-top:var(--sp-6)"><h2>Revenue, last ${monthly.length} months</h2><a href="#/analytics">Analytics</a></div>
          <div class="card"><div class="legend"><span><i class="sw s1"></i>Online payment</span><span><i class="sw s2"></i>Direct</span></div>
          <div class="bar-chart" role="img" aria-label="Revenue by month">${monthly.map((m) => `<div class="bar-col"><div class="bar-stack" style="height:${Math.max(2, (100 * tot(m)) / maxBar)}%" title="${esc(monthName(m.month))}: ${esc(fmtMoney(tot(m), cur))}">
            ${m.cash ? `<i class="c" style="height:${(100 * m.cash) / tot(m)}%"></i>` : ''}${m.paystack ? `<i class="p" style="height:${(100 * m.paystack) / tot(m)}%"></i>` : ''}</div><small class="muted">${esc(monthName(m.month))}</small></div>`).join('')}</div></div>` : ''}
      </div>
      <div>
        <div class="card"><h2>Devices</h2>
          <div class="kv"><span>In use / paid</span><span>${o.devices_in_use ?? 0} / ${o.devices_paid ?? 0}</span></div>
          <div class="meter" role="img" aria-label="${pct}% of paid devices in use"><i style="width:${pct}%"></i></div><small>${pct}% of paid devices are signed in</small></div>
        ${a?.renewals_14d ? `<div class="card"><h2>Renewals, next 14 days</h2><div class="kv"><span>${a.renewals_14d.count ?? 0} business${a.renewals_14d.count === 1 ? '' : 'es'}</span><span>${esc(fmtMoney(a.renewals_14d.amount, cur))}</span></div></div>` : ''}
        <div class="card"><h2>Billing states</h2>${STATES.map(([k, t]) => `<a class="kv" href="#/businesses/${k}">${stateBadge(k)}<span>${by[k] ?? 0}</span></a>`).join('')}</div>
      </div>
    </div>`;
  countUp(root);
}
