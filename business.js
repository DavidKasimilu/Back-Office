// One business: subscription, devices, payments, payment link, free time, discounts, go-live progress.
import { supabase } from '../supabase.js';
import { fx, orgCurrency, show, mine as inMine, fmt, convert, round } from '../fx.js';
import { state } from '../state.js';
import { renderChecklist, loadSteps } from './checklist.js';
import { mountDateRange } from '../components/controls.js';
import { saveSnapshot, exportZip, downloadStored, deleteSnapshot, keepSnapshot, saveBlob } from '../snapshots.js';
import { getAudit, auditEvents, forgetBusinesses } from '../data.js';
import { openModal, downloadText, emailMonthly, esc, toast, onHold, holdLabel, icon, copyText, confirmDialog, stateBadge, badge, emptyState, daysUntil, dayPhrase, relTime, fmtDate, fmtDateTime, fmtMoney, toInputDate, fromInputDate, quote, SOURCES } from '../ui.js';

const PAY_STATUS = { paid: ['Paid', 'ok', 'circle-check'], pending: ['Pending', 'warn', 'clock'], failed: ['Failed', 'bad', 'circle-alert'], refunded: ['Refunded', 'muted', 'rotate-ccw'] };
const TABS = [['overview', 'Overview'], ['subscription', 'Subscription'], ['devices', 'Devices'], ['payments', 'Payments'], ['people', 'People'], ['data', 'Data'], ['activity', 'Activity']];

export async function renderBusiness(root, org, tab = '', action = '') {
  const mode = state.mode;
  const [det, pr, pp, stg] = await Promise.all([
    supabase.rpc('dev_business_detail', { p_org: org }),
    supabase.from('platform_pricing').select('*'),
    supabase.from('platform_pricing_periods').select('*').order('months'),
    supabase.from('platform_settings').select('*'),
  ]);
  if (det.error) throw new Error(det.error.message);
  const d = det.data;
  const prices = Object.fromEntries((pr.data || []).map((p) => [p.mode, p]));
  const periods = pp.data || [];
  const settings = Object.fromEntries((stg.data || []).map((s) => [s.key, s.value]));
  const sub = d.subscription;
  const card = sub ? (await supabase.from('platform_paystack_customers').select('*').eq('organization_id', org).eq('mode', sub.mode).maybeSingle()).data : null;
  const ro = !state.canWrite();
  const dis = ro ? 'disabled' : '';
  const shopsById = [...d.shops].sort((a, b) => (a.id < b.id ? -1 : 1));          // the first shop by id is the business name, like the Businesses list
  const name = shopsById[0]?.name || 'Business';
  const shopName = Object.fromEntries(d.shops.map((x) => [x.id, x.name]));
  const val = (k, def = '') => esc(sub?.[k] ?? def);
  const liveSeats = d.seats.filter((s) => !s.revoked_at), oldSeats = d.seats.filter((s) => s.revoked_at);
  const inUse = liveSeats.length;
  // Email add-on: on for every business until a developer switches it off. Price = this business's own, else the list price.
  const addons = d.addons || { email_enabled: true, email_price_month: null };
  const emailList = prices[sub?.mode || mode]?.email_addon_price_month ?? null;
  const emailState = { enabled: addons.email_enabled !== false, own: addons.email_price_month ?? '' };
  const emailNow = () => emailMonthly({ enabled: emailState.enabled, own: emailState.own, list: emailList });

  let current = TABS.some(([k]) => k === tab) ? tab : 'overview';
  const cur = prices[sub?.mode || mode]?.currency || fx.base;   // prices are saved in the base currency
  const ocur = orgCurrency(org);                                  // what this business pays in (TZS for Tanzania)
  const q = sub ? quote({ pricePerDevice: sub.price_per_device_month ?? prices[sub.mode]?.price_per_device_month, devices: sub.devices_allowed, months: sub.period_months || 1,
    periodDiscount: periods.find((p) => p.mode === sub.mode && p.months === (sub.period_months || 1))?.discount_percent || 0, clientDiscount: sub.discount_percent || 0, addonMonthly: emailNow() }) : null;
  const st = d.state?.state || 'none';
  const endsLabel = st === 'trial' ? 'Trial ends' : 'Paid until';
  const left = daysUntil(d.state?.ends_at);
  const crumb = document.getElementById('crumb-title'); if (crumb) crumb.textContent = name;

  // what to do next, in one banner
  let next = '';
  if (!sub) next = `<div class="banner info">${icon('user-plus', 20)}<span class="grow">No plan yet. Set one up to start billing.</span><a class="btn" href="#/onboard/${encodeURIComponent(org)}">Set up plan</a></div>`;
  else if (['read_only', 'suspended'].includes(st)) next = `<div class="banner bad">${icon('circle-alert', 20)}<span class="grow">${st === 'suspended' ? 'Suspended.' : `Expired ${fmtDate(d.state?.ends_at)}.`} Record a payment or add free days to restore access.</span></div>`;
  else if (st === 'trial' && left != null && left <= 3 && left >= 0) next = `<div class="banner warn">${icon('clock', 20)}<span class="grow">Trial ends ${dayPhrase(left)}.</span></div>`;
  else if (inUse === 0) next = `<div class="banner info">${icon('smartphone', 20)}<span class="grow">No device has signed in yet. Add devices to start billing.</span><a class="btn" href="#/onboard/${encodeURIComponent(org)}">Install steps</a></div>`;

  // activity feed: payments and device sign-outs, newest first
  const events = [
    ...d.payments.map((p) => { const [t, c, i] = PAY_STATUS[p.status] || [p.status, 'muted', 'receipt']; return { at: p.paid_at || p.created_at, tone: c, ic: i === 'circle-check' ? 'banknote' : i, title: `${fmtMoney(p.amount, p.currency)} ${t.toLowerCase()}`, sub: `${SOURCES[p.source] || p.source}${p.reference ? ` · ${p.reference}` : ''}` }; }),
    ...d.seats.filter((x) => x.revoked_at).map((x) => ({ at: x.revoked_at, tone: 'muted', ic: 'monitor-off', title: 'Device signed out', sub: x.device_name || 'POS' })),
  ].filter((e) => e.at).sort((a, b) => new Date(b.at) - new Date(a.at));

  root.innerHTML = `
    <div class="biz-head">
      <div class="biz-top">
        <div class="biz-id">
          <a class="back" href="#/businesses">${icon('arrow-left', 18)}Businesses</a>
          <div class="biz-title"><h2>${esc(name)}</h2>${stateBadge(st)}</div>
          <div class="chips">
            <span class="chip">${icon('smartphone', 16)}${inUse}${sub ? ` / ${sub.devices_allowed}` : ''} devices</span>
            ${d.state?.ends_at ? `<span class="chip">${icon('calendar', 16)}${endsLabel} ${fmtDate(d.state.ends_at)}</span>` : ''}
            <span class="chip" title="Email add-on">${icon('mail', 16)}Email ${emailState.enabled ? 'on' : 'off'}</span>
            <span class="chip">${icon('store', 16)}${d.shops.length} shop${d.shops.length === 1 ? '' : 's'} &middot; ${d.staff} people</span>
          </div>
        </div>
        <div class="biz-actions">
          <button class="btn primary" type="button" id="act-pay" ${sub && !ro ? '' : 'disabled'}>${icon('banknote', 16)}Record payment</button>
          <button class="btn" type="button" id="act-days" ${sub && !ro ? '' : 'disabled'}>${icon('gift', 16)}Add days</button>
          <button class="btn" type="button" id="act-link" ${sub && !ro ? '' : 'disabled'}>${icon('link', 16)}Pay link</button>
          <button class="btn" type="button" id="act-dev" ${sub && !ro ? '' : 'disabled'}>${icon('smartphone', 16)}Edit devices</button>
          <button class="ic-btn" type="button" id="act-more" aria-label="More actions" aria-haspopup="true">${icon('ellipsis', 20)}</button>
        </div>
      </div>
      <div class="tabs" role="tablist" aria-label="Business sections">${TABS.map(([k, t]) => {
        const n = k === 'devices' ? inUse : k === 'payments' ? d.payments.length : k === 'people' ? d.people.length : null;
        return `<button class="tab" role="tab" type="button" data-tab="${k}" id="tab-${k}" aria-controls="panel-${k}" aria-selected="${k === current}" tabindex="${k === current ? 0 : -1}">${t}${n ? `<span class="n">${n}</span>` : ''}</button>`; }).join('')}</div>
    </div>
    <div id="arch-banner"></div>
    ${ro ? `<div class="notice warn status-line">${icon('eye', 18)}<span>Read only</span></div>` : ''}
    ${st === 'grace' ? `<div class="notice warn">Ended ${fmtDate(d.state.ends_at)}. Full use until ${fmtDate(d.state.grace_ends_at)}.</div>` : ''}

    <section class="tab-panel" id="panel-overview" role="tabpanel" aria-labelledby="tab-overview" data-panel="overview">
      ${next}
      <div class="card strip">
        <div><span>Status</span><b>${stateBadge(st)}</b></div>
        <div><span>Devices</span><b>${inUse}${sub ? ` / ${sub.devices_allowed}` : ''}</b></div>
        <div><span>${endsLabel}</span><b>${fmtDate(d.state?.ends_at)}</b></div>
        <div><span>Plan price</span><b>${q ? `${show(q.total, cur, ocur)}<small class="muted"> / ${sub.period_months || 1} mo</small>${ocur !== fx.mine ? `<small class="muted"> &asymp; ${inMine(q.total, cur)}</small>` : ''}` : '-'}</b></div>
      </div>
      <div class="grid two">
        <section class="card" id="cl"></section>
        <section class="card"><h2>Plan</h2>
          ${sub ? `<div class="kv"><span>Paid via</span><span>${esc(SOURCES[sub.source] || sub.source)}</span></div>
            <div class="kv"><span>Mode</span><span>${esc(sub.mode)}</span></div>
            <div class="kv"><span>Billing period</span><span>${sub.period_months || 1} month${(sub.period_months || 1) === 1 ? '' : 's'}</span></div>
            <div class="kv"><span>Email add-on</span><span>${emailState.enabled ? `On${emailNow() ? ` &middot; ${show(emailNow(), cur, ocur)} / mo` : ' &middot; free'}` : 'Off'}</span></div>
            <div class="kv"><span>Client discount</span><span>${sub.discount_percent ? `${esc(sub.discount_percent)}%` : 'None'}</span></div>
            <div class="kv"><span>Extra discounts</span><span>${(d.discounts || []).length}</span></div>
            ${sub.notes ? `<div class="kv"><span>Notes</span><span>${esc(sub.notes)}</span></div>` : ''}`
            : emptyState({ icon: 'tag', title: 'No plan yet', text: 'Set a plan to start billing.', action: { label: 'Set up plan', href: `#/onboard/${encodeURIComponent(org)}` } })}
        </section>
      </div>
    </section>

    <section class="tab-panel" id="panel-subscription" role="tabpanel" aria-labelledby="tab-subscription" data-panel="subscription" hidden>
      <div class="grid two">
        <form class="card" id="sub-form">
          <h2>Subscription</h2>
          <div class="row gap">
            <label class="grow">Mode<select name="mode" ${dis}><option value="live">Live</option><option value="test">Test</option></select></label>
            <label class="grow">Status<select name="status" ${dis}><option value="trial">Free trial</option><option value="active">Active</option><option value="suspended">Suspended</option><option value="cancelled">Cancelled</option></select></label>
          </div>
          <div class="row gap">
            <label class="grow">Paid via<select name="source" ${dis}>${Object.entries(SOURCES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
            <label class="grow">Devices<input type="number" name="devices_allowed" min="1" max="500" value="${val('devices_allowed', 1)}" ${dis} /></label>
          </div>
          <div class="row gap">
            <label class="grow">Period<select name="period_months" ${dis}></select></label>
            <label class="grow">Client discount %<input type="number" name="discount_percent" min="0" max="100" step="0.5" value="${val('discount_percent', 0)}" ${dis} /></label>
          </div>
          <div class="row gap">
            <label class="grow">Own price per device<input type="number" name="price_per_device_month" min="0" step="0.01" value="${val('price_per_device_month')}" placeholder="List price" ${dis} /></label>
            <label class="grow">Grace days<input type="number" name="grace_days_override" min="0" max="90" value="${val('grace_days_override')}" placeholder="Default ${esc(settings.grace_days ?? 4)}" ${dis} /></label>
          </div>
          <div class="row gap">
            <label class="grow">Trial ends<input type="date" name="trial_ends_at" value="${toInputDate(sub?.trial_ends_at)}" ${dis} /></label>
            <label class="grow">Paid until<input type="date" name="current_period_end" value="${toInputDate(sub?.current_period_end)}" ${dis} /></label>
          </div>
          <label>Notes<textarea name="notes" rows="2" ${dis}>${esc(sub?.notes || '')}</textarea></label>
          <div class="calc" id="quote"></div>
          <div class="row gap"><button class="btn hold" type="button" id="sub-save" ${dis}>${holdLabel('save', 'Hold to save')}</button>
            <button class="btn" type="button" id="start-trial" ${dis}>${icon('clock', 16)}${esc(settings.default_trial_days ?? 14)}-day trial</button></div>
        </form>
        <div>
          <section class="card" id="status-card"><h2>Account status</h2>
            <div class="kv"><span>Now</span><span>${stateBadge(st)}</span></div>
            ${sub ? `<p class="hint" style="margin:8px 0 12px">${sub.status === 'suspended' ? 'Suspended: the business is limited until you reactivate it. Its devices and data stay as they are.' : sub.status === 'cancelled' ? 'Cancelled: the plan has ended. Reactivate to bring it back.' : 'Suspend to limit a business without losing anything. Cancel when the client leaves.'}</p>
              <div class="row-actions">${['suspended', 'cancelled'].includes(sub.status) ? `<button class="btn primary" type="button" data-status="${sub.current_period_end && sub.status !== 'trial' ? 'active' : 'trial'}" ${dis}>${icon('circle-check', 16)}Reactivate</button>` : `<button class="btn" type="button" data-status="suspended" ${dis}>${icon('ban', 16)}Suspend</button>`}
                ${sub.status === 'cancelled' ? '' : `<button class="btn danger" type="button" data-status="cancelled" ${dis}>${icon('circle-x', 16)}Cancel plan</button>`}</div>` : '<p class="muted">Set the subscription first.</p>'}
          </section>
          <section class="card" id="email-card"><h2>Email add-on</h2>
            <label class="check"><input type="checkbox" id="em-on" ${emailState.enabled ? 'checked' : ''} ${dis} /> Email is on for this business</label>
            <label>Own price per month (${esc(cur)})<input type="number" id="em-price" min="0" step="0.01" value="${esc(emailState.own)}" placeholder="List price${emailList != null ? ` (${esc(emailList)})` : ': free'}" ${dis} /></label>
            <p class="hint" style="margin:0 0 12px">Off removes every email feature from this business's POS and Back Office: receipt emails, email notifications and the customer and supplier email fields. Staff sign-in emails are not affected.</p>
            <button class="btn" id="em-save" type="button" ${dis}>${holdLabel('save', 'Hold to save')}</button>
          </section>
          <section class="card"><h2>Free days</h2>
            ${sub ? `<div class="row gap"><label class="grow">Days<input type="number" id="free-days" min="1" max="3650" value="30" ${dis} /></label>
              <label class="grow">Reason<input type="text" id="free-why" ${dis} /></label></div>
              <button class="btn" id="free-save" ${dis}>${holdLabel('gift', 'Hold to add')}</button>` : '<p class="muted">Set the subscription first.</p>'}
          </section>
          <section class="card"><h2>Discounts</h2>
            <table class="stack"><tbody>${(d.discounts || []).map((x) => `<tr><td data-l="Discount">${x.kind === 'percent' ? `${esc(x.value)}%` : fmtMoney(x.value)}<span class="cell-sub">${esc(x.reason || '')}${x.renewals_left != null ? ` &middot; next ${esc(x.renewals_left)} payments` : ''}${x.ends_at ? ` &middot; until ${fmtDate(x.ends_at)}` : ''}</span></td>
              <td data-l="">${ro ? '' : `<button class="btn small danger hold" data-rmdisc="${esc(x.id)}">${holdLabel('trash-2', 'Hold to remove')}</button>`}</td></tr>`).join('') || `<tr><td colspan="2" class="empty">${emptyState({ icon: 'percent', title: 'No extra discounts' })}</td></tr>`}</tbody></table>
            <div class="row gap" style="margin-top:12px">
              <label class="grow">Type<select id="dc-kind" ${dis}><option value="percent">Percent</option><option value="fixed">Fixed</option></select></label>
              <label class="grow">Value<input type="number" id="dc-val" min="0" step="0.01" ${dis} /></label>
              <label class="grow">Payments<input type="number" id="dc-n" min="1" placeholder="All" ${dis} /></label></div>
            <label>Reason<input type="text" id="dc-why" ${dis} /></label>
            <button class="btn" id="dc-add" ${dis}>${holdLabel('plus', 'Hold to add')}</button>
          </section>
        </div>
      </div>
    </section>

    <section class="tab-panel" id="panel-devices" role="tabpanel" aria-labelledby="tab-devices" data-panel="devices" hidden>
      <section class="card"><div class="page-head"><h2>Devices</h2>
          <div class="row-actions" style="margin:0"><button class="btn" type="button" id="dev-edit" ${sub && !ro ? '' : 'disabled'}>${icon('smartphone', 16)}Edit devices</button>
            ${inUse && !ro ? `<button class="btn danger hold" type="button" id="dev-kickall">${holdLabel('monitor-off', 'Hold to sign all out')}</button>` : ''}</div></div>
        ${sub ? `<div class="usage"><b>${inUse}</b> of <b>${esc(sub.devices_allowed)}</b> devices in use &middot; ${Math.max(0, sub.devices_allowed - inUse)} free</div>
          <div class="meter" role="img" aria-label="${inUse} of ${esc(sub.devices_allowed)} devices in use"><i style="width:${Math.min(100, Math.round((inUse / Math.max(1, sub.devices_allowed)) * 100))}%"></i></div>` : '<p class="muted">No plan yet, so no device limit.</p>'}
        <table class="stack"><thead><tr><th>Device</th><th>Shop</th><th>Last seen</th><th></th></tr></thead><tbody>
        ${liveSeats.map((x) => `<tr><td data-l="Device">${esc(x.device_name || 'POS')}<span class="cell-sub">Since ${esc(fmtDate(x.started_at))}</span></td><td data-l="Shop">${esc(shopName[x.shop_id] || '-')}</td>
          <td data-l="Last seen"><span title="${esc(fmtDateTime(x.last_seen_at))}">${esc(relTime(x.last_seen_at))}</span></td>
          <td data-l="">${!ro ? `<button class="btn small danger hold" data-kick="${esc(x.id)}">${holdLabel('monitor-off', 'Hold to sign out')}</button>` : ''}</td></tr>`).join('') || `<tr><td colspan="4" class="empty">${emptyState({ icon: 'smartphone', title: 'No devices signed in', text: 'Devices appear when the POS is signed in.' })}</td></tr>`}</tbody></table>
        ${oldSeats.length ? `<details class="signed-out"><summary>${oldSeats.length} signed out earlier</summary><table class="stack"><tbody>
          ${oldSeats.map((x) => `<tr><td data-l="Device">${esc(x.device_name || 'POS')}<span class="cell-sub">${esc(x.revoked_reason || '')}</span></td><td data-l="Shop">${esc(shopName[x.shop_id] || '-')}</td><td data-l="Signed out">${esc(fmtDateTime(x.revoked_at))}</td></tr>`).join('')}</tbody></table></details>` : ''}
      </section>
    </section>

    <section class="tab-panel" id="panel-payments" role="tabpanel" aria-labelledby="tab-payments" data-panel="payments" hidden>
      <div class="grid two">
        <section class="card"><h2>Record a payment</h2>
          ${sub ? `<div class="row gap">
            <label class="grow">Amount (${esc(ocur)})<input type="number" id="pay-amt" min="0" step="0.01" ${dis} /></label>
            <label class="grow">Months<input type="number" id="pay-mon" min="1" max="60" value="${esc(sub.period_months || 1)}" ${dis} /></label></div>
            <label>Receipt number<input type="text" id="pay-ref" ${dis} /></label>
            <label>Note<input type="text" id="pay-note" ${dis} /></label>
            <button class="btn primary hold" id="pay-save" ${dis}>${holdLabel('banknote', 'Hold to record')}</button>` : '<p class="muted">Set the subscription first.</p>'}
        </section>
        <section class="card"><h2>Pay online</h2>
          ${card ? `<p class="status-line muted">${icon('credit-card', 18)}<span>${esc(card.brand || 'Card')} ending ${esc(card.last4 || '')}${card.exp ? ` &middot; ${esc(card.exp)}` : ''}</span></p>` : '<p class="muted">No saved card.</p>'}
          ${sub ? `<div class="row gap"><label class="grow">Months<select id="lk-mon">${periods.filter((p) => p.mode === sub.mode && p.active).map((p) => `<option value="${p.months}">${p.months} month${p.months === 1 ? '' : 's'}</option>`).join('') || '<option value="1">1 month</option>'}</select></label></div>
            <button class="btn" id="lk-make" ${dis}>${icon('link', 16)}Create payment link</button><div id="lk-out"></div>` : '<p class="muted">Set the subscription first.</p>'}
        </section>
      </div>
      <section class="card"><div class="page-head"><h2>Payments</h2><div class="row-actions" style="margin:0;align-items:center"><button class="btn small" type="button" id="pay-csv" ${d.payments.length ? '' : 'disabled'}>${icon('download', 16)}Export CSV</button><div id="pay-dr" style="min-width:200px"></div></div></div>
        <table class="stack"><thead><tr><th>Date</th><th>Via</th><th>Reference</th><th>Period</th><th class="num">Amount</th><th>Status</th><th></th></tr></thead><tbody id="pay-rows"></tbody></table></section>
    </section>

    <section class="tab-panel" id="panel-people" role="tabpanel" aria-labelledby="tab-people" data-panel="people" hidden>
      <section class="card"><h2>People</h2><table class="stack"><tbody>
        ${d.people.map((p) => `<tr><td data-l="Name">${esc(p.name || '-')}<span class="cell-sub">${esc(p.email || '')}</span></td><td data-l="Role">${esc(p.role || '')}</td></tr>`).join('') || `<tr><td colspan="2" class="empty">${emptyState({ icon: 'users', title: 'No people yet' })}</td></tr>`}</tbody></table></section>
    </section>

    <section class="tab-panel" id="panel-data" role="tabpanel" aria-labelledby="tab-data" data-panel="data" hidden>
      <div id="data-body"><div class="skeleton-line"></div></div>
    </section>
    <section class="tab-panel" id="panel-activity" role="tabpanel" aria-labelledby="tab-activity" data-panel="activity" hidden>
      <section class="card"><h2>Activity</h2>
        <div id="act-feed"></div>
        <p class="hint" id="act-note" style="margin:var(--sp-4) 0 0">Payments, device sign-outs and changes made through this dashboard.</p>
      </section>
    </section>`;

  // ---- activity: payments and sign-outs now, then the dashboard's audit log for this business as it loads ----
  const paintFeed = (list) => {
    const feed = root.querySelector('#act-feed'); if (!feed) return;
    feed.innerHTML = list.length ? `<ul class="timeline">${list.map((e) => `<li><span class="tl-ic ${e.tone}">${icon(e.ic, 16)}</span><div class="tl-main"><b>${esc(e.title)}</b><small>${esc(e.sub)}</small><small title="${esc(fmtDateTime(e.at))}">${esc(relTime(e.at))}</small></div></li>`).join('')}</ul>`
      : emptyState({ icon: 'activity', title: 'Nothing yet', text: 'Payments, device sign-outs and changes show up here.' });
  };
  paintFeed(events);
  getAudit().then((rows) => {
    const mine = auditEvents(rows, org);
    if (mine.length) paintFeed([...events, ...mine].sort((a, b) => new Date(b.at) - new Date(a.at)));
    const note = root.querySelector('#act-note'); if (note) note.textContent = `Payments, device sign-outs and changes made through this dashboard (matched from the latest ${rows.length} log entries).`;
  }).catch(() => { /* the audit log is optional here */ });

  // ---- tabs (the address changes without reloading, so a tab can be linked to) ----
  const tabBtns = [...root.querySelectorAll('.tab')];
  const selectTab = (k, { focus = false } = {}) => {
    if (!TABS.some(([t]) => t === k)) return;
    current = k;
    tabBtns.forEach((b) => { const on = b.dataset.tab === k; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; if (on && focus) b.focus(); });
    root.querySelectorAll('.tab-panel').forEach((p) => { const on = p.dataset.panel === k; p.hidden = !on; p.classList.toggle('show', on); });
    try { history.replaceState(null, '', `#/business/${encodeURIComponent(org)}${k === 'overview' ? '' : `/${k}`}`); } catch (e) { /* ignore */ }
    root.scrollTop = 0;
  };
  tabBtns.forEach((b, i) => {
    b.onclick = () => selectTab(b.dataset.tab);
    b.onkeydown = (e) => {
      const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabBtns.length - 1 }[e.key];
      if (to != null) { e.preventDefault(); selectTab(tabBtns[(to + tabBtns.length) % tabBtns.length].dataset.tab, { focus: true }); }
    };
  });
  root.querySelector(`#panel-${current}`).hidden = false;
  root.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.dataset.panel !== current; });
  root.querySelector('#act-pay').onclick = () => { selectTab('payments'); root.querySelector('#pay-amt')?.focus(); };
  root.querySelector('#act-days').onclick = () => { selectTab('subscription'); root.querySelector('#free-days')?.focus(); };
  root.querySelector('#act-link').onclick = () => { selectTab('payments'); root.querySelector('#lk-make')?.click(); };

  // ---- payments table with a date filter ----
  let range = null;
  const paintPay = () => {
    const rows = d.payments.filter((p) => !range || ((p.paid_at || p.created_at).slice(0, 10) >= range.from && (p.paid_at || p.created_at).slice(0, 10) <= range.to));
    root.querySelector('#pay-rows').innerHTML = rows.map((p) => { const [t, c, i] = PAY_STATUS[p.status] || [p.status, 'muted', ''];
      return `<tr><td data-l="Date">${fmtDate(p.paid_at || p.created_at)}</td><td data-l="Via">${esc(SOURCES[p.source] || p.source)}</td><td data-l="Reference">${esc(p.reference || '-')}${p.note ? `<span class="cell-sub">${esc(p.note)}</span>` : ''}</td>
        <td data-l="Period">${p.period_from ? `${fmtDate(p.period_from)} - ${fmtDate(p.period_to)}` : '-'}</td><td data-l="Amount" class="num">${inMine(p.amount, p.currency)}${p.currency && p.currency !== fx.mine ? `<small class="muted"><br>${esc(fmt(p.amount, p.currency))}${p.charged_currency ? ` &middot; charged ${esc(fmt(p.charged_amount, p.charged_currency))}` : ''}</small>` : ''}</td><td data-l="Status">${badge(t, c, i)}</td>
        <td data-l="">${!ro && p.source === 'cash' && p.status === 'paid' ? `<span class="row-actions" style="margin:0"><button class="btn small" type="button" data-pedit="${esc(p.id)}">${icon('pencil', 14)}Edit</button><button class="btn small danger" type="button" data-pvoid="${esc(p.id)}">Cancel</button></span>` : ''}</td></tr>`; }).join('')
      || `<tr><td colspan="7" class="empty">${emptyState({ icon: 'receipt', title: 'No payments', text: 'Recorded and online payments show up here.' })}</td></tr>`;
  };
  mountDateRange(root.querySelector('#pay-dr'), { onChange: (v) => { range = v; paintPay(); } });
  paintPay();

  // ---- subscription form ----
  const form = root.querySelector('#sub-form');
  form.onsubmit = (e) => e.preventDefault();
  form.mode.value = sub?.mode || mode;
  form.status.value = sub?.status || 'trial';
  form.source.value = sub?.source || 'paystack';
  const monthsFor = () => {
    const list = periods.filter((p) => p.mode === form.mode.value && (p.active || p.months === sub?.period_months));
    return list.length ? list : [{ months: 1, discount_percent: 0 }];
  };
  const paintMonths = () => {
    const keep = Number(form.period_months.value || sub?.period_months || 1);
    form.period_months.innerHTML = monthsFor().map((p) => `<option value="${p.months}">${p.months} month${p.months === 1 ? '' : 's'}${p.discount_percent ? ` (${p.discount_percent}% off)` : ''}</option>`).join('');
    form.period_months.value = String(monthsFor().some((p) => p.months === keep) ? keep : monthsFor()[0].months);
  };
  const paintQuote = () => {
    const m = form.mode.value, months = Number(form.period_months.value || 1), own = form.price_per_device_month.value, list = prices[m]?.price_per_device_month;
    const q = quote({ pricePerDevice: own !== '' ? Number(own) : list, devices: Number(form.devices_allowed.value), months,
      periodDiscount: periods.find((p) => p.mode === m && p.months === months)?.discount_percent || 0, clientDiscount: Number(form.discount_percent.value), addonMonthly: emailNow() });
    root.querySelector('#quote').innerHTML = q
      ? `${months} month${months === 1 ? '' : 's'}${q.addon ? ' (with email)' : ''}: ${show(q.base, prices[m]?.currency || fx.base, ocur)} &minus; ${q.periodDiscount}%${q.clientDiscount ? ` &minus; ${q.clientDiscount}%` : ''} = <b>${show(q.total, prices[m]?.currency || fx.base, ocur)}</b>`
      : `<span class="muted">Set the ${esc(m)} price in Pricing.</span>`;
  };
  paintMonths(); paintQuote();
  const emailForm = root.querySelector('#email-card');
  emailForm.addEventListener('input', () => { emailState.enabled = root.querySelector('#em-on').checked; emailState.own = root.querySelector('#em-price').value; paintQuote(); });
  onHold(root.querySelector('#em-save'), async () => {
    const own = root.querySelector('#em-price').value;
    if (own !== '' && !(Number(own) >= 0)) throw new Error('The price must be 0 or more.');
    if (!root.querySelector('#em-on').checked && !(await confirmDialog('Email receipts, email notifications and the email fields disappear for this business.', { title: 'Turn email off?', okLabel: 'Turn off', danger: true }))) return;
    await rpc('dev_set_addons', { p_org: org, p: { email_enabled: root.querySelector('#em-on').checked, email_price_month: own === '' ? null : Number(own) } });
    toast('Saved.'); again();
  });
  form.addEventListener('input', paintQuote);
  form.mode.addEventListener('change', () => { paintMonths(); paintQuote(); });
  root.querySelector('#start-trial').onclick = () => {
    form.status.value = 'trial';
    form.trial_ends_at.value = toInputDate(new Date(Date.now() + Number(settings.default_trial_days ?? 14) * 86400e3));
  };

  const again = () => renderBusiness(root, org, current);
  const rpc = async (name, args) => { const { data, error } = await supabase.rpc(name, args); if (error) throw new Error(error.message); return data; };

  onHold(root.querySelector('#sub-save'), async () => {
    const num = (k) => (form[k].value === '' ? null : Number(form[k].value));
    const status = form.status.value;
    if (status === 'active' && !form.current_period_end.value) throw new Error('Set the paid-until date.');
    const payload = {
      mode: form.mode.value, status, source: form.source.value, devices_allowed: num('devices_allowed'), period_months: num('period_months'),
      price_per_device_month: num('price_per_device_month'), discount_percent: num('discount_percent') ?? 0, grace_days_override: num('grace_days_override'),
      trial_ends_at: status === 'trial' ? fromInputDate(form.trial_ends_at.value) : (sub?.trial_ends_at || null),
      current_period_start: sub?.current_period_start || (status === 'active' ? new Date().toISOString() : null),
      current_period_end: fromInputDate(form.current_period_end.value), notes: form.notes.value.trim(),
    };
    if (!(payload.devices_allowed >= 1)) throw new Error('Devices must be at least 1.');
    if (sub && payload.devices_allowed < sub.devices_allowed && inUse > payload.devices_allowed
        && !(await confirmDialog(`${inUse - payload.devices_allowed} device(s) used longest ago will be signed out.`, { title: 'Reduce devices?', okLabel: 'Reduce', danger: true }))) return;
    await rpc('dev_save_subscription', { p_org: org, p: payload });
    toast('Saved.'); again();
  });

  root.querySelectorAll('[data-kick]').forEach((b) => onHold(b, async () => { await rpc('dev_kick_seat', { p_seat: b.dataset.kick }); toast('Signed out.'); again(); }, { ms: 1100 }));
  root.querySelectorAll('[data-rmdisc]').forEach((b) => onHold(b, async () => { await rpc('dev_remove_discount', { p_id: b.dataset.rmdisc }); toast('Removed.'); again(); }, { ms: 1100 }));
  onHold(root.querySelector('#pay-save'), async () => {
    const r = await rpc('dev_record_payment', { p_org: org, p: { amount: root.querySelector('#pay-amt').value, period_months: root.querySelector('#pay-mon').value,
      reference: root.querySelector('#pay-ref').value, note: root.querySelector('#pay-note').value, currency: ocur } });
    toast(`Paid until ${fmtDate(r.period_to)}.`); again();
  });
  onHold(root.querySelector('#free-save'), async () => {
    const r = await rpc('dev_grant_free_days', { p_org: org, p_days: Number(root.querySelector('#free-days').value), p_reason: root.querySelector('#free-why').value });
    toast(`Now until ${fmtDate(r.until)}.`); again();
  });
  onHold(root.querySelector('#dc-add'), async () => {
    await rpc('dev_add_discount', { p_org: org, p: { kind: root.querySelector('#dc-kind').value, value: root.querySelector('#dc-val').value,
      renewals_left: root.querySelector('#dc-n').value, reason: root.querySelector('#dc-why').value } });
    toast('Added.'); again();
  });

  // ================= editing a business that is already set up =================
  const afterChange = () => { forgetBusinesses(); again(); };
  const cancelBtn = (m) => { m.el.querySelector('[data-x]').onclick = m.close; };

  // ---- Edit devices: stepper, price effect, which devices stay, optional top-up ----
  function openDevices() {
    if (!sub) return toast('Set up the plan first.', 'bad');
    if (ro) return toast('Your developer role is read-only.', 'bad');
    const live = [...liveSeats].sort((a, b) => new Date(b.last_seen_at) - new Date(a.last_seen_at));   // most recently used first
    const price = sub.price_per_device_month ?? prices[sub.mode]?.price_per_device_month;
    const months = sub.period_months || 1;
    const pd = periods.find((p) => p.mode === sub.mode && p.months === months)?.discount_percent || 0;
    const cd = Number(sub.discount_percent || 0);
    const money = (v) => show(v, cur, ocur);
    const calc = (n) => quote({ pricePerDevice: price, devices: n, months, periodDiscount: pd, clientDiscount: cd, addonMonthly: emailNow() });
    const enforced = ['trial', 'active'].includes(sub.status);                         // devices are only signed out while the plan is trial or active
    const daysLeft = sub.status === 'active' && sub.source !== 'complimentary' ? daysUntil(sub.current_period_end) : null;
    const topCur = convert(1, cur, ocur) == null ? cur : ocur;
    let n = sub.devices_allowed, keep = new Set(), amtTouched = false;
    const defaultKeep = () => { keep = new Set(live.slice(0, Math.min(n, live.length)).map((x) => x.id)); };
    defaultKeep();

    const m = openModal(`<h3>Edit devices</h3>
      <p class="muted" style="margin-top:0">${esc(name)}: ${inUse} signed in now, ${esc(sub.devices_allowed)} paid for.</p>
      <div class="qty"><button type="button" class="ic-btn" id="dv-minus" aria-label="One device fewer">${icon('minus', 22)}</button>
        <input type="number" id="dv-n" min="1" max="500" value="${n}" aria-label="Number of devices" />
        <button type="button" class="ic-btn" id="dv-plus" aria-label="One device more">${icon('plus', 22)}</button></div>
      <div id="dv-impact"></div><div id="dv-keep"></div>
      <div id="dv-top" hidden>
        <label class="check"><input type="checkbox" id="tp-on" checked /> Record the money taken for the extra devices</label>
        <div class="row gap"><label class="grow">Amount (<span id="tp-cur">${esc(topCur)}</span>)<input type="number" id="tp-amt" min="0" step="0.01" /></label>
          <label class="grow">Receipt number<input type="text" id="tp-ref" /></label></div>
        <p class="hint">Saved as a payment. It does not change the paid-until date.</p></div>
      <label>Reason (optional)<input type="text" id="dv-why" placeholder="e.g. opened a second branch" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="dv-go">${holdLabel('save', 'Hold to apply')}</button></div>`, { wide: true });
    const $m = (sel) => m.el.querySelector(sel);
    cancelBtn(m);

    const paint = () => {
      const delta = n - sub.devices_allowed, a = calc(sub.devices_allowed), b = calc(n);
      let html = '';
      if (!delta) html = '<p class="muted">Change the number to see the effect.</p>';
      else {
        const diff = a && b ? b.total - a.total : null;
        html = `<div class="calc"><div class="kv"><span>Devices</span><span>${esc(sub.devices_allowed)} &rarr; <b>${n}</b> (${delta > 0 ? '+' : ''}${delta})</span></div>
          ${a && b ? `<div class="kv"><span>Plan price / ${months} mo</span><span>${money(a.total)} &rarr; <b>${money(b.total)}</b><small class="cell-sub">${diff > 0 ? '+' : ''}${money(diff)}</small></span></div>`
            : '<div class="kv"><span>Price</span><span class="muted">Set the price in Pricing &amp; rules</span></div>'}</div>`;
      }
      // top-up: the extra devices for the days that are left in the paid period
      const showTop = delta > 0 && daysLeft > 0 && price != null && price !== '';
      $m('#dv-top').hidden = !showTop;
      if (showTop) {
        const est = Number(price) * delta * (1 - pd / 100) * (1 - cd / 100) * (daysLeft / 30.4375);
        const inCur = round(convert(est, cur, topCur) ?? est, topCur);
        html += `<p class="hint" style="margin:0 0 12px">Paid until ${esc(fmtDate(sub.current_period_end))} (${daysLeft} day${daysLeft === 1 ? '' : 's'} left). Extra devices for that time come to about <b>${esc(fmt(inCur, topCur))}</b>.</p>`;
        if (!amtTouched) $m('#tp-amt').value = inCur;
      }
      if (delta < 0 && live.length > n && !enforced) html += '<p class="hint">This plan is not trial or active, so no device is signed out now.</p>';
      $m('#dv-impact').innerHTML = html;

      const need = live.length - n;
      $m('#dv-keep').innerHTML = need > 0 && enforced
        ? `<div class="notice warn">${need} device${need === 1 ? '' : 's'} will be signed out. Tick the ones that stay (${keep.size} of ${n}).</div>
           <ul class="keep-list">${live.map((x) => `<li><label class="check"><input type="checkbox" data-keep="${esc(x.id)}" ${keep.has(x.id) ? 'checked' : ''} /> <span>${esc(x.device_name || 'POS')}<small class="muted" style="display:block">${esc(shopName[x.shop_id] || '')} &middot; ${esc(relTime(x.last_seen_at))}</small></span></label></li>`).join('')}</ul>` : '';
    };
    const setN = (v) => { n = Math.min(500, Math.max(1, Math.round(Number(v) || 1))); $m('#dv-n').value = n; defaultKeep(); paint(); };
    $m('#dv-minus').onclick = () => setN(n - 1);
    $m('#dv-plus').onclick = () => setN(n + 1);
    $m('#dv-n').oninput = (e) => { const v = Number(e.target.value); if (v >= 1 && v <= 500) { n = Math.round(v); defaultKeep(); paint(); } };
    $m('#dv-n').onblur = () => setN($m('#dv-n').value);
    $m('#tp-amt').oninput = () => { amtTouched = true; };
    $m('#dv-keep').onchange = (e) => { const c = e.target.closest('[data-keep]'); if (!c) return; c.checked ? keep.add(c.dataset.keep) : keep.delete(c.dataset.keep); paint(); };
    paint();
    $m('#dv-n').select();

    onHold($m('#dv-go'), async () => {
      if (n === sub.devices_allowed) throw new Error('The number of devices has not changed.');
      const need = live.length - n, pick = enforced && need > 0;
      if (pick && keep.size !== n) throw new Error(`Tick exactly ${n} device${n === 1 ? '' : 's'} to keep signed in.`);
      const topOn = !$m('#dv-top').hidden && $m('#tp-on').checked && Number($m('#tp-amt').value) > 0;
      const r = await rpc('dev_set_devices', { p_org: org, p_devices: n, p_reason: $m('#dv-why').value, p_keep: pick ? [...keep] : null,
        p_topup: topOn ? { amount: $m('#tp-amt').value, reference: $m('#tp-ref').value, currency: topCur } : null });
      m.close(); toast(`Devices ${r.from} to ${r.to}.${r.signed_out ? ` ${r.signed_out} signed out.` : ''}`); afterChange();
    });
  }
  root.querySelector('#act-dev').onclick = openDevices;
  root.querySelector('#dev-edit').onclick = openDevices;
  const kickAll = root.querySelector('#dev-kickall');
  if (kickAll) onHold(kickAll, async () => { const k = await rpc('dev_kick_all_seats', { p_org: org, p_reason: '' }); toast(`${k} device${k === 1 ? '' : 's'} signed out.`); afterChange(); }, { ms: 1400 });

  // ---- Edit business details: shop names ----
  function openEdit() {
    if (ro) return toast('Your developer role is read-only.', 'bad');
    const m = openModal(`<h3>Edit business details</h3>
      <p class="muted" style="margin-top:0">The business name in lists is its first shop. Changing a name does not change anything else.</p>
      ${shopsById.map((x, i) => `<label>${i === 0 ? 'Business name (first shop)' : 'Shop name'}<input type="text" data-shop="${esc(x.id)}" value="${esc(x.name)}" maxlength="80" /></label>`).join('') || '<p class="muted">This business has no shops yet.</p>'}
      <div class="kv"><span>Business id</span><span><code>${esc(org)}</code></span></div>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="ed-go">${holdLabel('save', 'Hold to save')}</button></div>`);
    cancelBtn(m);
    onHold(m.el.querySelector('#ed-go'), async () => {
      const changed = [...m.el.querySelectorAll('[data-shop]')].filter((i) => i.value.trim() !== (shopName[i.dataset.shop] || ''));
      if (!changed.length) throw new Error('Nothing was changed.');
      for (const i of changed) await rpc('dev_rename_shop', { p_shop: i.dataset.shop, p_name: i.value });
      m.close(); toast('Saved.'); afterChange();
    });
  }

  // ---- status: suspend, reactivate, cancel ----
  const STATUS_TEXT = {
    suspended: ['Suspend this business?', 'Suspend', 'ban', 'The business is limited until you reactivate it. Devices, data and dates stay as they are.', true],
    cancelled: ['Cancel this plan?', 'Cancel plan', 'circle-x', 'The plan ends. You can reactivate it later. Nothing is deleted.', true],
    active: ['Reactivate this business?', 'Reactivate', 'circle-check', 'The plan becomes Active again. The paid-until date stays as it is, so check it on the Subscription tab.', false],
    trial: ['Put back on trial?', 'Reactivate', 'circle-check', 'The plan goes back to a free trial. A new trial end date is set if the old one has passed.', false],
  };
  function openStatus(to) {
    const [title, label, ic, text, danger] = STATUS_TEXT[to];
    const m = openModal(`<h3>${esc(title)}</h3><p class="muted" style="margin-top:0">${esc(name)}</p><p>${esc(text)}</p>
      <label>Reason (optional)<input type="text" id="stt-why" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Back</button><button class="btn ${danger ? 'danger' : 'primary'} hold" type="button" id="stt-go">${holdLabel(ic, `Hold to ${label.toLowerCase()}`)}</button></div>`);
    cancelBtn(m);
    onHold(m.el.querySelector('#stt-go'), async () => { await rpc('dev_set_status', { p_org: org, p_status: to, p_reason: m.el.querySelector('#stt-why').value }); m.close(); toast('Saved.'); afterChange(); }, { ms: 1100 });
  }
  root.querySelectorAll('[data-status]').forEach((b) => { b.onclick = () => openStatus(b.dataset.status); });

  // ---- payments: fix a cash payment, cancel it, export ----
  const payById = (id) => d.payments.find((x) => x.id === id);
  root.querySelector('#pay-rows').addEventListener('click', (e) => {
    const ed = e.target.closest('[data-pedit]'), vo = e.target.closest('[data-pvoid]');
    if (ed) openPayEdit(payById(ed.dataset.pedit));
    if (vo) openPayVoid(payById(vo.dataset.pvoid));
  });
  function openPayEdit(p) {
    const m = openModal(`<h3>Fix a cash payment</h3><p class="muted" style="margin-top:0">${esc(fmtDate(p.paid_at || p.created_at))}. This changes the record only. It does not move the paid-until date.</p>
      <div class="row gap"><label class="grow">Amount (${esc(p.currency || ocur)})<input type="number" id="pe-amt" min="0" step="0.01" value="${esc(p.amount)}" /></label>
        <label class="grow">Receipt number<input type="text" id="pe-ref" value="${esc(p.reference || '')}" /></label></div>
      <label>Note<input type="text" id="pe-note" value="${esc(p.note || '')}" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="pe-go">${holdLabel('save', 'Hold to save')}</button></div>`);
    cancelBtn(m);
    onHold(m.el.querySelector('#pe-go'), async () => {
      await rpc('dev_edit_payment', { p_id: p.id, p: { amount: m.el.querySelector('#pe-amt').value, reference: m.el.querySelector('#pe-ref').value, note: m.el.querySelector('#pe-note').value } });
      m.close(); toast('Saved.'); afterChange();
    });
  }
  function openPayVoid(p) {
    const latest = !!(sub && p.period_to && sub.current_period_end && Math.abs(new Date(sub.current_period_end) - new Date(p.period_to)) < 2000);
    const m = openModal(`<h3>Cancel this payment?</h3><p class="muted" style="margin-top:0">${esc(fmtMoney(p.amount, p.currency))} &middot; ${esc(p.reference || '')}</p>
      <p>It stays in the list as Refunded and no longer counts as income.</p>
      <label class="check"><input type="checkbox" id="pv-roll" ${latest ? 'checked' : 'disabled'} /> Also move paid-until back${p.period_from ? ` to ${esc(fmtDate(p.period_from))}` : ''}</label>
      <p class="hint">${latest ? 'This is the payment that set the current paid-until date.' : 'Not available: this payment did not set the current paid-until date (it is not the latest one, or it was a top-up). Fix the date on the Subscription tab if needed.'}</p>
      <label>Reason (optional)<input type="text" id="pv-why" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Back</button><button class="btn danger hold" type="button" id="pv-go">${holdLabel('rotate-ccw', 'Hold to cancel payment')}</button></div>`);
    cancelBtn(m);
    onHold(m.el.querySelector('#pv-go'), async () => {
      await rpc('dev_void_payment', { p_id: p.id, p_rollback: latest && m.el.querySelector('#pv-roll').checked, p_reason: m.el.querySelector('#pv-why').value });
      m.close(); toast('Payment cancelled.'); afterChange();
    }, { ms: 1100 });
  }
  const exportCsv = () => {
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Date', 'Via', 'Reference', 'Period from', 'Period to', 'Amount', 'Currency', 'Status', 'Note'],
      ...d.payments.map((p) => [toInputDate(p.paid_at || p.created_at), SOURCES[p.source] || p.source, p.reference, toInputDate(p.period_from), toInputDate(p.period_to), p.amount, p.currency, p.status, p.note])];
    downloadText(`${name.replace(/[^\p{L}\p{N} ._-]/gu, '').trim() || 'business'} payments.csv`, rows.map((r) => r.map(cell).join(',')).join('\r\n'));
  };
  root.querySelector('#pay-csv').onclick = exportCsv;


  // ---- Data: snapshots, export, archive ----
  const dataBody = root.querySelector('#data-body');
  let dov = null;
  const sizeOf = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n || 0} B`);
  const slug = (t) => String(t || 'business').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'business';
  // runs a long job inside a small window that shows what it is doing
  const withProgress = async (title, job) => {
    const m = openModal(`<h3>${esc(title)}</h3><p class="muted" id="pg-t">Starting</p><div class="meter"><i id="pg-b" style="width:3%"></i></div><p class="hint">Keep this page open until it finishes.</p>`);
    m.el.querySelector('.backdrop, .dialog'); m.el.onmousedown = null;
    try { return await job((t, f) => { m.el.querySelector('#pg-t').textContent = t; m.el.querySelector('#pg-b').style.width = `${Math.max(3, Math.round(f * 100))}%`; }); }
    finally { m.close(); }
  };
  const doSave = async (reason) => {
    try { const snap = await withProgress('Saving a snapshot', (p) => saveSnapshot(org, reason, p)); toast(`Saved: ${snap.total_rows} rows in ${snap.tables} tables.`); return snap; }
    catch (e) { toast(e.message, 'bad'); return null; }
  };
  const doExport = async () => {
    try {
      const { blob, manifest } = await withProgress('Preparing the export', (p) => exportZip(org, name, p));
      saveBlob(blob, `${slug(name)}-data-${new Date().toISOString().slice(0, 10)}.zip`);
      toast(`Exported ${manifest.reduce((a, t) => a + t.rows, 0)} rows.`); loadData();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const openSave = () => {
    const m = openModal(`<h3>Save a snapshot</h3><p class="muted" style="margin-top:0">${esc(name)}</p>
      <p>Copies every table of this business into private storage. It is kept for ${esc(String(dov?.default_archive_days ?? 60))} days unless you keep it longer. Nothing is changed or removed.</p>
      <label>Why? (optional)<input type="text" id="sn-why" /></label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="sn-go">${icon('save', 16)}Save snapshot</button></div>`);
    cancelBtn(m);
    m.el.querySelector('#sn-go').onclick = async () => { const why = m.el.querySelector('#sn-why').value; m.close(); if (await doSave(why)) loadData(); };
  };
  const openArchive = () => {
    const days = dov?.default_archive_days ?? 60;
    const m = openModal(`<h3>Archive this business</h3><p class="muted" style="margin-top:0">${esc(name)}</p>
      <p>Use this when a client leaves. It hides the business from your lists, blocks every login, signs out the devices and cancels the plan. <b>No data is deleted.</b> You can restore it any time.</p>
      <label>Reason<input type="text" id="ar-why" placeholder="e.g. Client closed the shop" /></label>
      <label>Keep the data for (days)<input type="number" id="ar-days" min="7" max="3650" value="${days}" /></label>
      <label class="check"><input type="checkbox" id="ar-snap" checked />Save a snapshot first (needed if none was saved in the last 24 hours)</label>
      <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn danger hold" type="button" id="ar-go">${holdLabel('lock', 'Hold to archive')}</button></div>`);
    cancelBtn(m);
    onHold(m.el.querySelector('#ar-go'), async () => {
      const why = m.el.querySelector('#ar-why').value.trim(), n = Number(m.el.querySelector('#ar-days').value);
      if (!why) throw new Error('Write the reason.');
      if (!(n >= 7)) throw new Error('Keep the data for at least 7 days.');
      const wantSnap = m.el.querySelector('#ar-snap').checked; m.close();
      if (wantSnap && !(await doSave('Before archiving'))) return;
      try { await rpc('dev_archive_business', { p_org: org, p_reason: why, p_retention_days: n }); toast('Archived.'); afterChange(); } catch (e) { toast(e.message, 'bad'); }
    }, { ms: 1400 });
  };
  const paintData = () => {
    const a = dov.archive, snaps = dov.snapshots || [];
    const banner = root.querySelector('#arch-banner');
    banner.innerHTML = a ? `<div class="banner bad">${icon('lock', 20)}<span class="grow">Archived ${fmtDate(a.archived_at)}. Logins are blocked. The data is kept until ${fmtDate(a.delete_after)}.</span><button class="btn" type="button" id="ab-open">Open</button></div>` : '';
    banner.querySelector('#ab-open')?.addEventListener('click', () => selectTab('data'));
    const left = a ? daysUntil(a.delete_after) : null;
    const archiveCard = a ? `<section class="card"><h2>Archived</h2>
        <p>Archived ${fmtDate(a.archived_at)}${a.reason ? `: ${esc(a.reason)}` : ''}. ${a.logins_blocked || 0} login${a.logins_blocked === 1 ? ' is' : 's are'} blocked.</p>
        <p>The data stays until <b>${fmtDate(a.delete_after)}</b> (${left != null && left >= 0 ? dayPhrase(left) : 'that date has passed'}). Nothing is deleted automatically.</p>
        <div class="row-form"><label>Keep for (days from the archive date)<input type="number" id="ar-ret" min="7" max="3650" value="${a.retention_days}" ${dis} /></label>
          <button class="btn" type="button" id="ar-ret-go" ${dis}>Change</button></div>
        <div class="biz-actions" style="margin-top:var(--sp-3)"><button class="btn primary hold" type="button" id="ar-restore" ${dis}>${holdLabel('rotate-ccw', 'Hold to restore')}</button></div></section>`
      : `<section class="card"><h2>Archive</h2><p class="muted">For a client who has left. Everything is kept and can be restored; logins stop working while it is archived.</p>
        <button class="btn danger" type="button" id="ar-open" ${dis}>${icon('lock', 16)}Archive this business</button></section>`;
    const rowsHtml = snaps.map((x) => {
      const ok = x.status === 'complete', stored = x.kind === 'stored' && ok;
      return `<tr><td data-l="Saved">${fmtDateTime(x.created_at)}</td><td data-l="Type">${x.kind === 'stored' ? 'Stored copy' : 'Download'}${x.status !== 'complete' ? ` ${badge(x.status === 'running' ? 'Unfinished' : 'Failed', 'warn')}` : ''}</td>
        <td data-l="By">${esc(x.created_by_email || '-')}${x.reason ? `<br><small class="muted">${esc(x.reason)}</small>` : ''}</td>
        <td data-l="Size">${ok ? `${Number(x.total_rows || 0).toLocaleString()} rows, ${sizeOf(x.bytes)}` : '-'}</td>
        <td data-l="Kept until">${stored ? fmtDate(x.expires_at) : '-'}</td>
        <td data-l="">${stored ? `<button class="btn small" type="button" data-sdl="${x.id}">${icon('download', 14)}Download</button> <button class="btn small" type="button" data-skeep="${x.id}" ${dis}>Keep longer</button> ` : ''}${x.kind === 'stored' ? `<button class="btn small danger" type="button" data-sdel="${x.id}" ${dis}>${icon('trash-2', 14)}</button>` : ''}</td></tr>`; }).join('');
    dataBody.innerHTML = `${dov.map_unclassified ? `<div class="notice warn">${icon('triangle-alert', 18)}<span>${dov.map_unclassified} table${dov.map_unclassified === 1 ? ' has' : 's have'} not been decided yet, so exports, snapshots and archives are off. <a href="#/data-map">Open the Data map</a>.</span></div>` : ''}
      <section class="card"><h2>Copies of this business's data</h2>
        <p class="muted">A snapshot keeps a full copy in private storage. An export gives you a .zip file to keep yourself. Neither changes anything.</p>
        <div class="biz-actions"><button class="btn primary" type="button" id="sn-new" ${dis || dov.map_unclassified ? 'disabled' : ''}>${icon('save', 16)}Save a snapshot</button>
          <button class="btn" type="button" id="sn-exp" ${dis || dov.map_unclassified ? 'disabled' : ''}>${icon('download', 16)}Download export (.zip)</button></div>
        <div class="table-wrap" style="margin-top:var(--sp-4)"><table class="stack"><thead><tr><th>Saved</th><th>Type</th><th>By</th><th>Size</th><th>Kept until</th><th></th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="6" class="empty">No copies yet.</td></tr>'}</tbody></table></div>
      </section>${archiveCard}`;
    dataBody.querySelector('#sn-new')?.addEventListener('click', openSave);
    dataBody.querySelector('#sn-exp')?.addEventListener('click', doExport);
    dataBody.querySelector('#ar-open')?.addEventListener('click', openArchive);
    dataBody.querySelector('#ar-ret-go')?.addEventListener('click', async () => {
      try { const n = Number(dataBody.querySelector('#ar-ret').value); if (!(n >= 7)) throw new Error('At least 7 days.'); await rpc('dev_set_archive_retention', { p_org: org, p_days: n }); toast('Saved.'); loadData(); } catch (e) { toast(e.message, 'bad'); }
    });
    const rs = dataBody.querySelector('#ar-restore');
    if (rs) onHold(rs, async () => { await rpc('dev_restore_business', { p_org: org }); toast('Restored. Logins work again.'); afterChange(); }, { ms: 1400 });
    dataBody.querySelectorAll('[data-sdl]').forEach((b) => { b.onclick = async () => {
      try { const blob = await withProgress('Downloading', (p) => downloadStored(b.dataset.sdl, p)); saveBlob(blob, `${slug(name)}-snapshot.zip`); } catch (e) { toast(e.message, 'bad'); } }; });
    dataBody.querySelectorAll('[data-skeep]').forEach((b) => { b.onclick = () => {
      const m = openModal(`<h3>Keep this snapshot longer</h3><label>Keep for (days from today)<input type="number" id="sk-d" min="1" max="3650" value="90" /></label>
        <div class="dialog-actions"><button class="btn" type="button" data-x>Cancel</button><button class="btn primary" type="button" id="sk-go">Save</button></div>`);
      cancelBtn(m);
      m.el.querySelector('#sk-go').onclick = async () => { try { await keepSnapshot(b.dataset.skeep, Number(m.el.querySelector('#sk-d').value)); m.close(); toast('Saved.'); loadData(); } catch (e) { toast(e.message, 'bad'); } };
    }; });
    dataBody.querySelectorAll('[data-sdel]').forEach((b) => onHold(b, async () => { await deleteSnapshot(b.dataset.sdel); toast('Deleted.'); loadData(); }, { ms: 1100 }));
  };
  const loadData = async () => {
    try { dov = await rpc('dev_data_overview', { p_org: org }); paintData(); }
    catch (e) { dataBody.innerHTML = `<div class="notice bad">${esc(e.message)}. Has the data migration (20261233) been run?</div>`; }
  };
  loadData();

  // ---- the "..." menu in the header ----
  root.querySelector('#act-more').onclick = (e) => {
    e.stopPropagation();
    document.getElementById('row-menu')?.remove();
    const r = e.currentTarget.getBoundingClientRect(), menu = document.createElement('div');
    menu.className = 'menu row-menu'; menu.id = 'row-menu'; menu.setAttribute('role', 'menu');
    menu.style.cssText = `left:auto;right:${Math.max(8, window.innerWidth - r.right)}px;top:${r.bottom + 4}px`;
    const item = (id, ic, label, off = false) => `<button type="button" role="menuitem" data-m="${id}" ${off ? 'disabled' : ''}>${icon(ic, 18)}${esc(label)}</button>`;
    const suspended = sub && ['suspended', 'cancelled'].includes(sub.status);
    menu.innerHTML = item('edit', 'pencil', 'Edit business details', ro) + item('devices', 'smartphone', 'Edit devices', ro || !sub)
      + (sub ? item('status', suspended ? 'circle-check' : 'ban', suspended ? 'Reactivate' : 'Suspend', ro) : '')
      + item('csv', 'download', 'Export payments (CSV)', !d.payments.length) + item('export', 'download', 'Export all data (.zip)', ro) + item('snaps', 'save', 'Data and snapshots') + item('id', 'copy', 'Copy business id');
    document.body.appendChild(menu);
    const off = () => { menu.remove(); document.removeEventListener('click', off, true); };
    menu.onclick = (ev) => {
      const b = ev.target.closest('[data-m]'); if (!b || b.disabled) return; ev.stopPropagation(); off();
      ({ export: () => { selectTab('data'); doExport(); }, snaps: () => selectTab('data'), edit: openEdit, devices: openDevices, csv: exportCsv, id: () => copyText(org), status: () => openStatus(suspended ? (sub.current_period_end && sub.status !== 'trial' ? 'active' : 'trial') : 'suspended') })[b.dataset.m]();
    };
    menu.querySelector('button:not([disabled])')?.focus();
    setTimeout(() => document.addEventListener('click', off, true), 0);
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') off(); }, { once: true });
  };

  // payment link (online): the server works out the price, we only show the link
  root.querySelector('#lk-make')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      const { data, error } = await supabase.functions.invoke('paystack-checkout', { body: { action: 'init', organization_id: org, months: Number(root.querySelector('#lk-mon').value) } });
      if (error || data?.error) throw new Error(data?.error || error.message || 'Could not create the link.');
      root.querySelector('#lk-out').innerHTML = `<div class="calc" style="margin-top:12px"><b>${esc(fmt(data.amount, data.currency))}</b>${data.charge_currency && data.charge_currency !== data.currency ? `<div class="muted">Card payment is taken as ${esc(fmt(data.charge_amount, data.charge_currency))}</div>` : ''}<div class="copy-row" style="margin-top:8px"><code>${esc(data.url)}</code>
        <button type="button" class="btn small" data-copy="${esc(data.url)}" aria-label="Copy">${icon('copy', 16)}</button></div></div>`;
      root.querySelector('#lk-out [data-copy]').onclick = (ev) => copyText(ev.currentTarget.dataset.copy);
    } catch (err) { toast(err.message, 'bad'); } finally { btn.disabled = false; }
  });

  if (action === 'edit-devices') { try { history.replaceState(null, '', `#/business/${encodeURIComponent(org)}/${current}`); } catch (e) { /* ignore */ } openDevices(); }
  loadSteps(org).then((steps) => { const host = root.querySelector('#cl'); if (host) renderChecklist(host, d, steps, org, () => renderChecklist(host, d, steps, org)); });
}
