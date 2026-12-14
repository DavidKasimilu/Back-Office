// "All day / Custom period" dropdown (clock icon). Same control as the Dashboard's, used by Receipts.
//   const t = mountTimeFilter(host, { onChange: ({ from, to }) => {} });   // hours 0-23, inclusive
const pad = (n) => String(n).padStart(2, '0');
export const hourText = (h) => `${pad(h % 12 || 12)}:00 ${h < 12 ? 'AM' : 'PM'}`;

let seq = 0;

export function mountTimeFilter(host, { onChange } = {}) {
  const group = `time-mode-${++seq}`;            // radio group name must be unique per instance
  let custom = false; let from = 0; let to = 23; let open = false;

  host.innerHTML = `
    <button type="button" class="dash-field" aria-haspopup="true" aria-expanded="false" aria-label="Time of day">
      <i data-lucide="clock"></i><span class="dash-field-text"></span><i class="dash-caret"></i>
    </button>
    <div class="dash-menu" hidden></div>`;
  const btn = host.querySelector('.dash-field');
  const text = host.querySelector('.dash-field-text');
  const menu = host.querySelector('.dash-menu');

  const options = (selected) => Array.from({ length: 24 }, (_, h) => `<option value="${h}"${h === selected ? ' selected' : ''}>${hourText(h)}</option>`).join('');

  function paint() {
    text.textContent = custom ? `${hourText(from)} - ${hourText(to)}` : 'All day';
    menu.innerHTML = `
      <label class="dash-radio"><input type="radio" name="${group}" value="all"${custom ? '' : ' checked'}><span>All day</span></label>
      <label class="dash-radio"><input type="radio" name="${group}" value="custom"${custom ? ' checked' : ''}><span>Custom period</span></label>
      ${custom ? `<div class="dash-time-pick">
        <label class="dash-time-sel"><span>Start time</span><select data-time="from">${options(from)}</select></label>
        <label class="dash-time-sel"><span>End time</span><select data-time="to">${options(to)}</select></label>
      </div>` : ''}`;
  }
  function setOpen(on) {
    open = on;
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
  }
  const fire = () => onChange?.(custom ? { from, to } : { from: 0, to: 23 });

  btn.addEventListener('click', () => setOpen(!open));
  menu.addEventListener('change', (e) => {
    if (e.target.name === group) {
      custom = e.target.value === 'custom';
      paint();
      if (!custom) setOpen(false);
      fire();
      return;
    }
    const which = e.target.dataset.time;
    if (!which) return;
    if (which === 'from') { from = Number(e.target.value); if (to < from) to = from; }
    else { to = Number(e.target.value); if (from > to) from = to; }
    paint();
    menu.querySelector(`[data-time="${which}"]`)?.focus();
    fire();
  });
  const onDoc = (e) => { if (open && !e.composedPath().includes(host)) setOpen(false); };   // composedPath: the menu re-renders on a pick
  const onKey = (e) => { if (open && e.key === 'Escape') { setOpen(false); btn.focus(); } };
  document.addEventListener('click', onDoc);
  document.addEventListener('keydown', onKey);

  paint();
  if (window.lucide) window.lucide.createIcons({ root: host });
  return { destroy() { document.removeEventListener('click', onDoc); document.removeEventListener('keydown', onKey); } };
}
