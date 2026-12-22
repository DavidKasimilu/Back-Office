// Onboard a new client in a workspace: a stepper on the left, only the current step in the middle (Back and Next pinned
// at the bottom), and a live summary on the right. Steps: Business, Plan, Devices, Payment, Go live.
import { supabase } from '../supabase.js';
import { fx, orgCurrency, convert, round } from '../fx.js';
import { state } from '../state.js';
import { CONFIG } from '../config.js';
import { emailMonthly, esc, toast, onHold, holdLabel, icon, copyText, fmtMoney, fmtDate, toInputDate, fromInputDate, quote, emptyState, SOURCES } from '../ui.js';
import { renderChecklist, loadSteps } from './checklist.js';

const STEPS = [['Business', 'store'], ['Plan', 'tag'], ['Devices', 'smartphone'], ['Payment', 'banknote'], ['Go live', 'shield-check']];
const wiz = { org: null, step: 0, max: 0, pick: null, plan: null, quoteTotal: null };
const START = {
  trial: ['Free trial', 'Pays later online'],
  cash: ['Paid directly', 'Cash, bank or M-PESA'],
  complimentary: ['Complimentary', 'Free until a date'],
};
const reset = () => Object.assign(wiz, { org: null, step: 0, max: 0, pick: null, plan: null, quoteTotal: null });
const copyRow = (label, url) => `<label>${esc(label)}<div class="copy-row"><code>${esc(url)}</code><button type="button" class="btn small" data-copy="${esc(url)}" aria-label="Copy">${icon('copy', 16)}</button></div></label>`;
const bindCopy = (root) => root.querySelectorAll('[data-copy]').forEach((b) => { b.onclick = () => copyText(b.dataset.copy); });

export async function renderOnboard(root, orgFromHash = '') {
  if (!orgFromHash) reset();
  else if (wiz.org !== orgFromHash) { Object.assign(wiz, { org: orgFromHash, step: 1, max: 1, pick: null, plan: null, quoteTotal: null }); }
  if (!wiz.org) return pickBusiness(root);

  const [det, pr, pp, st] = await Promise.all([
    supabase.rpc('dev_business_detail', { p_org: wiz.org }),
    supabase.from('platform_pricing').select('*').eq('mode', state.mode).maybeSingle(),
    supabase.from('platform_pricing_periods').select('*').eq('mode', state.mode).eq('active', true).order('months'),
    supabase.from('platform_settings').select('*'),
  ]);
  if (det.error) throw new Error(det.error.message);
  const d = det.data;
  const ctx = { d, price: pr.data, periods: pp.data || [], settings: Object.fromEntries((st.data || []).map((s) => [s.key, s.value])) };
  const sub = d.subscription;
  if (sub && !wiz.plan) {                      // already has a plan: start from what it has and go straight to the checklist
    const type = sub.source === 'complimentary' ? 'complimentary' : sub.source === 'cash' ? 'cash' : 'trial';
    wiz.plan = { type, devices: sub.devices_allowed, months: sub.period_months || 1, discount: sub.discount_percent || 0, own: sub.price_per_device_month ?? '',
      trialDays: Number(ctx.settings.default_trial_days ?? 14), until: toInputDate(sub.current_period_end),
      email: { enabled: d.addons?.email_enabled !== false, own: d.addons?.email_price_month ?? '' } };
    if (wiz.step < 4) wiz.step = 4;
    wiz.max = 4;
  }
  if (!wiz.plan) wiz.plan = { type: 'trial', devices: 1, months: ctx.periods[0]?.months || 1, discount: 0, own: '', trialDays: Number(ctx.settings.default_trial_days ?? 14), until: toInputDate(new Date(Date.now() + 90 * 86400e3)),
    email: { enabled: d.addons?.email_enabled !== false, own: d.addons?.email_price_month ?? '' } };
  ctx.name = d.shops[0]?.name || 'Business';
  ctx.baseCur = ctx.price?.currency || fx.base;      // prices are saved in the base currency
  ctx.cur = orgCurrency(wiz.org);                     // a Tanzanian business sees and pays TZS
  const go = (n) => { wiz.step = n; wiz.max = Math.max(wiz.max, n); renderOnboard(root, wiz.org); };
  const STEP_FNS = [null, planStep, devicesStep, paymentStep, goLive];
  return STEP_FNS[wiz.step](root, ctx, go);
}

// ---- shared frame ----
function summaryRows(ctx, draft = {}) {
  const p = { ...(wiz.plan || {}), ...draft };
  const months = Number(p.months || 1);
  const q = ctx && p.type !== 'complimentary' ? quote({ pricePerDevice: p.own !== '' && p.own != null ? Number(p.own) : ctx.price?.price_per_device_month, devices: Number(p.devices), months,
    periodDiscount: ctx.periods.find((x) => x.months === months)?.discount_percent || 0, clientDiscount: Number(p.discount || 0),
    addonMonthly: emailMonthly({ enabled: p.email?.enabled !== false, own: p.email?.own ?? '', list: ctx.price?.email_addon_price_month }) }) : null;
  const local = q ? convert(q.total, ctx.baseCur, ctx.cur) : null;
  wiz.quoteTotal = !q ? null : local == null ? Number(q.total.toFixed(2)) : round(local, ctx.cur);
  const ends = p.type === 'trial' ? `Trial, ${p.trialDays} days` : p.type === 'complimentary' ? (p.until ? fmtDate(fromInputDate(p.until)) : '-') : 'After payment';
  return [
    ['Business', ctx.name], ['Start', START[p.type]?.[0] || '-'], ['Devices', String(p.devices || '-')],
    ['Period', `${months} month${months === 1 ? '' : 's'}`],
    ['Price', p.type === 'complimentary' ? 'Free' : q ? fmtMoney(wiz.quoteTotal, ctx.cur) : 'Set the price'], ['Ends', ends],
    ['Email add-on', p.email?.enabled === false ? 'Off' : 'On'],
  ];
}
const kvs = (rows) => rows.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><span>${esc(v)}</span></div>`).join('');

function frame(root, { n, ctx, title, sub, body, foot, canGo }) {
  const rows = ctx ? summaryRows(ctx) : [];
  root.innerHTML = `
    <div class="wizard">
      <nav class="stepper" aria-label="Onboarding steps"><ol>${STEPS.map(([t, ic], i) => {
        const cls = i === n ? 'current' : i < n ? 'done' : 'blocked';
        const reach = i === 0 ? !!ctx : i <= wiz.max && i < n;
        const note = i === n ? 'Current' : i < n ? (i === 3 && wiz.plan?.type !== 'cash' ? 'Not needed' : 'Done') : 'Finish the step before';
        return `<li class="${cls}"><button type="button" class="step" data-go="${i}" ${reach ? '' : 'disabled'} ${i === n ? 'aria-current="step"' : ''}>
          <span class="st-dot">${i < n ? icon('check', 14) : i + 1}</span><span class="st-text"><b>${esc(t)}</b><small>${esc(note)}</small></span></button></li>`; }).join('')}</ol></nav>
      <section class="card wiz-pane" aria-labelledby="wiz-title">
        <div class="wiz-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${STEPS.length}" aria-valuenow="${n + 1}"><i style="width:${((n + 1) / STEPS.length) * 100}%"></i></div>
        <div class="wiz-head"><h2 id="wiz-title">${esc(title)}</h2>${sub ? `<p class="muted">${esc(sub)}</p>` : ''}</div>
        <div class="wiz-body">${body}</div>
        <div class="wiz-foot">${foot}</div>
      </section>
      <details class="card wiz-summary"><summary><span>Summary</span><span class="sum-line" id="sum-line">${esc(rows.length ? `${rows[0][1]} · ${rows[4][1]}` : 'Pick a business')}</span></summary>
        <div class="kvs" id="sum-rows">${rows.length ? kvs(rows) : '<p class="muted" style="margin:0 0 12px">Details appear here as you go.</p>'}</div></details>
    </div>`;
  const det = root.querySelector('.wiz-summary');
  det.open = window.matchMedia('(min-width: 1101px)').matches;
  root.querySelectorAll('.step[data-go]').forEach((b) => {
    b.onclick = () => { const i = Number(b.dataset.go); if (i === 0) window.location.hash = '#/onboard'; else canGo(i); };
  });
  bindCopy(root);
}
// refresh the summary card while a form is being filled in
function paintSummary(root, ctx, draft) {
  const rows = summaryRows(ctx, draft);
  root.querySelector('#sum-rows').innerHTML = kvs(rows);
  root.querySelector('#sum-line').textContent = `${rows[0][1]} · ${rows[4][1]}`;
}

// ---- step 1: business ----
async function pickBusiness(root) {
  const { data, error } = await supabase.rpc('dev_list_businesses');
  if (error) throw new Error(error.message);
  const waiting = (data || []).filter((b) => !b.subscription && !b.archive);
  frame(root, { n: 0, ctx: null, title: 'Pick the business', sub: 'Businesses that have registered and are waiting for a plan.',
    body: `${waiting.length ? `<div class="pick" id="biz-pick">${waiting.map((b) => `<button type="button" data-org="${esc(b.organization_id)}"><b>${esc(b.name || 'Unnamed')}</b><small>${esc(b.owner_email || b.owner_name || '')}</small></button>`).join('')}</div>`
        : emptyState({ icon: 'inbox', title: 'Nobody is waiting', text: 'Send the sign-up link. They show up here once they register.' })}
      <div style="margin-top:var(--sp-4)">${copyRow('Sign-up link (Back Office)', CONFIG.BACK_OFFICE_URL)}</div>`,
    foot: '<span class="spacer"></span><button type="button" class="btn primary" id="next" disabled>Next' + icon('arrow-right', 16) + '</button>',
    canGo: () => {} });
  const next = root.querySelector('#next');
  root.querySelectorAll('[data-org]').forEach((b) => {
    b.onclick = () => { wiz.pick = b.dataset.org; root.querySelectorAll('[data-org]').forEach((x) => x.classList.toggle('on', x === b)); next.disabled = false; };
  });
  next.onclick = () => { if (wiz.pick) window.location.hash = `#/onboard/${encodeURIComponent(wiz.pick)}`; };
}

// ---- step 2: plan (how the client starts) ----
function planStep(root, ctx, go) {
  const ro = !state.canWrite();
  const p = wiz.plan;
  frame(root, { n: 1, ctx, title: 'How does the client start?', sub: ctx.name,
    body: `${ro ? `<div class="notice warn status-line">${icon('eye', 18)}<span>Read only</span></div>` : ''}
      <div class="pick" id="types">${Object.entries(START).map(([k, [t, h]]) => `<button type="button" data-type="${k}" class="${p.type === k ? 'on' : ''}"><b>${esc(t)}</b><small>${esc(h)}</small></button>`).join('')}</div>
      <label id="l-trial">Trial days<input type="number" id="w-trial" min="1" max="365" value="${p.trialDays}" /></label>
      <label id="l-until">Free until<input type="date" id="w-until" value="${esc(p.until)}" /></label>
      <p class="hint" id="t-hint"></p>`,
    foot: `<a class="btn" href="#/onboard">${icon('arrow-left', 16)}Back</a><span class="spacer"></span><button type="button" class="btn primary" id="next">Next${icon('arrow-right', 16)}</button>`,
    canGo: go });
  const $ = (s) => root.querySelector(s);
  const paint = () => {
    root.querySelectorAll('[data-type]').forEach((b) => b.classList.toggle('on', b.dataset.type === p.type));
    $('#l-trial').style.display = p.type === 'trial' ? '' : 'none';
    $('#l-until').style.display = p.type === 'complimentary' ? '' : 'none';
    $('#t-hint').textContent = p.type === 'cash' ? 'The plan starts now and becomes active when you record the payment.' : p.type === 'trial' ? 'They can pay online any time during the trial.' : 'No payment is taken.';
    paintSummary(root, ctx, p);
  };
  root.querySelectorAll('[data-type]').forEach((b) => { b.onclick = () => { p.type = b.dataset.type; paint(); }; });
  $('#w-trial').oninput = (e) => { p.trialDays = Number(e.target.value); paint(); };
  ['input', 'change'].forEach((ev) => $('#w-until').addEventListener(ev, (e) => { p.until = e.target.value; paint(); }));
  $('#next').onclick = () => {
    if (p.type === 'trial' && !(p.trialDays >= 1)) return toast('Enter the number of trial days.', 'bad');
    if (p.type === 'complimentary' && !p.until) return toast('Choose the date they are free until.', 'bad');
    go(2);
  };
  paint();
}

// ---- step 3: devices and price (saving the plan happens here) ----
function devicesStep(root, ctx, go) {
  const ro = !state.canWrite();
  const { periods, price } = ctx;
  const p = wiz.plan;
  frame(root, { n: 2, ctx, title: 'Devices and price', sub: ctx.name,
    body: `${ro ? `<div class="notice warn status-line">${icon('eye', 18)}<span>Read only</span></div>` : ''}
      <div class="row gap">
        <label class="grow">POS devices<input type="number" id="w-dev" min="1" max="500" value="${p.devices}" /></label>
        <label class="grow">Billing period<select id="w-mon">${(periods.length ? periods : [{ months: 1, discount_percent: 0 }]).map((x) => `<option value="${x.months}">${x.months} month${x.months === 1 ? '' : 's'}${x.discount_percent ? ` (${x.discount_percent}% off)` : ''}</option>`).join('')}</select></label>
      </div>
      <div class="row gap">
        <label class="grow">Client discount %<input type="number" id="w-disc" min="0" max="100" step="0.5" value="${p.discount}" /></label>
        <label class="grow">Own price per device<input type="number" id="w-own" min="0" step="0.01" value="${esc(p.own)}" placeholder="List price" /></label>
      </div>
      <div class="row gap">
        <label class="check grow" style="align-self:end"><input type="checkbox" id="w-email" ${p.email?.enabled === false ? '' : 'checked'} /> Email add-on</label>
        <label class="grow">Own email price / month<input type="number" id="w-email-own" min="0" step="0.01" value="${esc(p.email?.own ?? '')}" placeholder="${price?.email_addon_price_month != null ? `List price (${esc(price.email_addon_price_month)})` : 'List price: free'}" /></label>
      </div>
      <p class="hint">Off removes email receipts, notifications and email fields from this business.</p>
      <div class="calc" id="w-quote"></div>`,
    foot: `<button type="button" class="btn" id="back">${icon('arrow-left', 16)}Back</button><span class="spacer"></span><button type="button" class="btn primary" id="w-save" ${ro ? 'disabled' : ''}>${holdLabel('save', 'Hold to save and continue')}</button>`,
    canGo: go });
  const $ = (s) => root.querySelector(s);
  $('#w-mon').value = String(p.months);
  $('#back').onclick = () => go(1);
  const read = () => ({ devices: Number($('#w-dev').value), months: Number($('#w-mon').value), discount: Number($('#w-disc').value || 0), own: $('#w-own').value,
    email: { enabled: $('#w-email').checked, own: $('#w-email-own').value } });
  const paint = () => {
    Object.assign(p, read());
    paintSummary(root, ctx, p);
    $('#w-quote').innerHTML = p.type === 'complimentary' ? 'No payment.'
      : wiz.quoteTotal != null ? `${p.months} month${p.months === 1 ? '' : 's'}: <b>${fmtMoney(wiz.quoteTotal, ctx.cur)}</b>` : `<span class="muted">Set the ${esc(state.mode)} price first.</span>`;
  };
  root.querySelector('.wiz-body').addEventListener('input', paint);
  root.querySelector('.wiz-body').addEventListener('change', paint);
  paint();
  onHold($('#w-save'), async () => {
    const { devices, months, discount, own, email } = read();
    if (!(devices >= 1)) throw new Error('Devices must be at least 1.');
    const base = { mode: state.mode, devices_allowed: devices, period_months: months, discount_percent: discount, price_per_device_month: own === '' ? null : Number(own) };
    let payload;
    if (p.type === 'trial') {
      if (!(p.trialDays >= 1)) throw new Error('Enter the number of trial days.');
      payload = { ...base, status: 'trial', source: 'paystack', trial_ends_at: new Date(Date.now() + p.trialDays * 86400e3).toISOString() };
    } else if (p.type === 'cash') {
      payload = { ...base, status: 'trial', source: 'cash', trial_ends_at: new Date(Date.now() + 86400e3).toISOString() };   // becomes active when the payment is recorded
    } else {
      if (!p.until) throw new Error('Choose the date they are free until.');
      payload = { ...base, status: 'active', source: 'complimentary', current_period_start: new Date().toISOString(), current_period_end: fromInputDate(p.until) };
    }
    const { error } = await supabase.rpc('dev_save_subscription', { p_org: wiz.org, p: payload });
    if (error) throw new Error(error.message);
    if (email.own !== '' && !(Number(email.own) >= 0)) throw new Error('The email price must be 0 or more.');
    const em = await supabase.rpc('dev_set_addons', { p_org: wiz.org, p: { email_enabled: email.enabled, email_price_month: email.own === '' ? null : Number(email.own) } });
    if (em.error) throw new Error(`Plan saved, but the email add-on was not: ${em.error.message}`);
    Object.assign(p, { devices, months, discount, own, email });
    toast('Plan saved.');
    go(p.type === 'cash' ? 3 : 4);
  });
}

// ---- step 4: first payment (only for clients paying directly) ----
function paymentStep(root, ctx, go) {
  const { d, cur } = ctx;
  const sub = d.subscription;
  const needed = wiz.plan?.type === 'cash';
  summaryRows(ctx);                      // works out the quote so the amount can be pre-filled
  frame(root, { n: 3, ctx, title: 'First payment', sub: needed ? 'Record what the client paid. Their plan becomes active.' : 'Nothing to record for this start type.',
    body: needed ? `<div class="row gap">
        <label class="grow">Amount received (${esc(cur)})<input type="number" id="p-amt" min="0" step="0.01" value="${wiz.quoteTotal ?? ''}" /></label>
        <label class="grow">Months<input type="number" id="p-mon" min="1" max="60" value="${sub?.period_months || wiz.plan.months || 1}" /></label>
      </div>
      <label>Receipt number<input type="text" id="p-ref" placeholder="Receipt or M-PESA code" /></label>
      <label>Note<input type="text" id="p-note" /></label>`
      : emptyState({ icon: 'circle-check', tone: 'ok', title: 'No payment needed', text: 'Trials pay online later and complimentary plans are free.' }),
    foot: `<button type="button" class="btn" id="back">${icon('arrow-left', 16)}Back</button><span class="spacer"></span>
      ${needed ? `<button type="button" class="btn ghost" id="p-skip">Skip for now</button><button type="button" class="btn primary" id="p-save">${holdLabel('banknote', 'Hold to record')}</button>`
        : `<button type="button" class="btn primary" id="next">Next${icon('arrow-right', 16)}</button>`}`,
    canGo: go });
  root.querySelector('#back').onclick = () => go(2);
  if (!needed) { root.querySelector('#next').onclick = () => go(4); return; }
  root.querySelector('#p-skip').onclick = () => go(4);
  onHold(root.querySelector('#p-save'), async () => {
    const { data, error } = await supabase.rpc('dev_record_payment', { p_org: wiz.org, p: {
      amount: root.querySelector('#p-amt').value, period_months: root.querySelector('#p-mon').value,
      reference: root.querySelector('#p-ref').value, note: root.querySelector('#p-note').value, currency: cur } });
    if (error) throw new Error(error.message);
    toast(`Payment recorded. Paid until ${fmtDate(data.period_to)}.`);
    go(4);
  });
}

// ---- step 5: go live ----
async function goLive(root, ctx, go) {
  const { d } = ctx;
  const steps = await loadSteps(wiz.org);
  frame(root, { n: 4, ctx, title: 'Go live', sub: `${ctx.name} is set up. Work through the checklist and install the POS.`,
    body: `<div class="grid two" style="margin:0">
        <section class="card" id="cl"></section>
        <section class="card"><h2>Install</h2>
          <ol style="padding-left:20px;margin:0 0 var(--sp-3)"><li>Set up the shop and staff in the Back Office.</li><li>Open the POS on each phone, sign in with the admin email and password.</li><li>Add it to the home screen.</li></ol>
          ${copyRow('Back Office', CONFIG.BACK_OFFICE_URL)}
          ${copyRow('POS app', CONFIG.POS_URL)}
        </section></div>`,
    foot: `<a class="btn ghost" href="#/onboard">${icon('user-plus', 16)}Another client</a><span class="spacer"></span><a class="btn primary" href="#/business/${encodeURIComponent(wiz.org)}">Open business${icon('arrow-right', 16)}</a>`,
    canGo: go });
  renderChecklist(root.querySelector('#cl'), d, steps, wiz.org, () => renderChecklist(root.querySelector('#cl'), d, steps, wiz.org));
}
