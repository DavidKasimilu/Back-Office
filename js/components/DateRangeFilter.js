// A single, simple date control: a "Today" chip (the default everywhere) plus one calendar button
// that opens a visual month-grid calendar where the person clicks a start day and, optionally, an
// end day for a range (click once for a single day, click a second day to extend it into a range).
//
// Dates are treated as LOCAL calendar days, not UTC, so "Today" always means today where the
// person actually is (the old per-page filters used toISOString(), which rolls over at UTC
// midnight - 3am in Nairobi - and showed the wrong day's figures for part of the day).
//
// The popover is appended to <body> and positioned with "position: fixed" from the toggle button's
// on-screen location, instead of living inside the page's own layout. Several containers in this
// app (.main-content, .top-bar) set "overflow: hidden" to control their own scrolling, which clips
// any ordinary dropdown placed inside them. Rendering the popover at the body level (a "portal")
// avoids that clipping no matter which page the control is used on.
import { enhanceSelects } from './FilterSelect.js';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => ymd(new Date());
// "Dec 01, 2026" - used by the underlined field variant (Receipts, Shifts)
const fieldDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' });
const dayLabel = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

export function startOfDayISO(dateStr) { return new Date(`${dateStr}T00:00:00`).toISOString(); }
export function endOfDayISO(dateStr) { return new Date(`${dateStr}T23:59:59.999`).toISOString(); }

/**
 * @param {HTMLElement} container - element to render the control into
 * @param {{start:string,end:string}} [initial] - defaults to today/today
 * @param {boolean} [allowFuture] - if false (default), dates after today are disabled (greyed, struck through)
 * @param {'field'|'dash'} [variant] - 'field' = underlined field (Receipts, Shifts); 'dash' = the Dashboard's boxed field
 * @param {(range:{start:string,end:string,label:string,startISO:string,endISO:string})=>void} onChange
 */
export function mountDateRangeFilter(container, { initial, allowFuture = false, optional = false, variant, onChange } = {}) {
  // optional=true is for list/filter pages: it starts with NO date applied ("All dates"), shows just the
  // calendar button (same popover as the dashboard) and a small x to clear the range again.
  let start = initial?.start || (optional ? null : todayStr());
  let end = initial?.end || start;
  let popoverOpen = false;

  // Staged selection inside the open calendar - only becomes the real filter when "Apply" is pressed
  let viewDate = new Date(`${end || todayStr()}T00:00:00`);
  let stageStart = start || todayStr();
  let stageEnd = end || todayStr();
  let pickPhase = 'start';   // 'start' = next click begins a new selection; 'end' = next click completes the range

  const field = variant === 'field';
  const dash = variant === 'dash';   // the Dashboard's single field: "Today" or "Dec 01, 2026 - Dec 11, 2026"

  container.innerHTML = dash ? `
    <div class="qs-daterange">
      <button type="button" class="dash-field" data-qs-toggle aria-haspopup="dialog" title="Filter by date">
        <i data-lucide="calendar-days"></i><span class="dash-field-text" data-qs-label></span>
      </button>
    </div>` : field ? `
    <div class="qs-daterange">
      <button type="button" class="date-field" data-qs-toggle title="Filter by date">
        <i data-lucide="calendar"></i><span data-qs-label></span>
      </button>
    </div>` : optional ? `
    <div class="qs-daterange">
      <button type="button" class="date-chip" data-qs-toggle title="Filter by date">
        <i data-lucide="calendar"></i><span data-qs-label>All dates</span>
      </button>
      <button type="button" class="date-chip" data-qs-clear title="Clear dates" style="display:none;">&times;</button>
    </div>` : `
    <div class="qs-daterange">
      <button type="button" class="date-chip" data-qs-today>Today</button>
      <button type="button" class="date-chip" data-qs-toggle>
        <i data-lucide="calendar"></i><span data-qs-label>Today</span>
      </button>
    </div>`;

  // The popover itself lives at the END of <body>, not inside `container` - see note above.
  const pop = document.createElement('div');
  pop.className = 'qs-daterange-pop';
  pop.style.cssText = 'display:none; position:fixed; z-index:9000; background:var(--bg-card); border:1px solid var(--border-subtle); border-radius:14px; box-shadow:0 14px 36px rgba(0,0,0,.22); padding:18px; width:320px;';
  document.body.appendChild(pop);

  const todayBtn = container.querySelector('[data-qs-today]');
  const toggleBtn = container.querySelector('[data-qs-toggle]');
  const label = container.querySelector('[data-qs-label]');
  const clearBtn = container.querySelector('[data-qs-clear]');

  function fire() {
    if (!start) { onChange?.(null); return; }   // optional mode: dates cleared
    const range = { start, end, label: start === end ? dayLabel(start) : `${dayLabel(start)} - ${dayLabel(end)}`, startISO: startOfDayISO(start), endISO: endOfDayISO(end) };
    onChange?.(range);
  }

  function renderActiveState() {
    if (optional) {
      toggleBtn.classList.toggle('active', !!start);
      label.textContent = !start ? 'All dates' : (start === end ? dayLabel(start) : `${dayLabel(start)} - ${dayLabel(end)}`);
      if (clearBtn) clearBtn.style.display = start ? '' : 'none';
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }
    if (dash) {
      label.textContent = start === todayStr() && end === start ? 'Today' : start === end ? fieldDay(start) : `${fieldDay(start)} - ${fieldDay(end)}`;
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }
    if (field) {
      label.textContent = !start ? 'All dates' : `${fieldDay(start)} - ${fieldDay(end)}`;
      if (window.lucide) window.lucide.createIcons({ root: container });
      return;
    }
    const isToday = start === todayStr() && end === start;
    todayBtn.classList.toggle('active', isToday);
    toggleBtn.classList.toggle('active', !isToday);
    label.textContent = isToday ? 'Today' : (start === end ? dayLabel(start) : `${dayLabel(start)} - ${dayLabel(end)}`);
    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  // ---------------------------------------------------------------- calendar grid
  function renderCalendar() {
    const y = viewDate.getFullYear();
    const m = viewDate.getMonth();
    const firstWeekday = new Date(y, m, 1).getDay();
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const todayYmd = todayStr();

    const yearOptions = [];
    const curYear = new Date().getFullYear();
    for (let yy = curYear - 6; yy <= curYear + 1; yy++) yearOptions.push(`<option value="${yy}" ${yy === y ? 'selected' : ''}>${yy}</option>`);
    const monthOptions = MONTH_NAMES.map((name, i) => `<option value="${i}" ${i === m ? 'selected' : ''}>${name}</option>`).join('');

    let cells = '';
    for (let i = 0; i < firstWeekday; i++) cells += '<div></div>';
    for (let d = 1; d <= daysInMonth; d++) {
      const dStr = `${y}-${pad(m + 1)}-${pad(d)}`;
      const disabled = !allowFuture && dStr > todayYmd;
      const isStart = dStr === stageStart;
      const isEnd = dStr === stageEnd;
      const inRange = !disabled && stageStart && stageEnd && dStr > stageStart && dStr < stageEnd;
      const isToday = dStr === todayYmd;

      let cls = 'qs-cal-day';
      if (disabled) cls += ' qs-cal-day--disabled';
      if (inRange) cls += ' qs-cal-day--inrange';
      if (isStart || isEnd) cls += ' qs-cal-day--selected';
      if (isToday && !isStart && !isEnd) cls += ' qs-cal-day--today';

      cells += `<button type="button" class="${cls}" ${disabled ? 'disabled' : `data-qs-day="${dStr}"`}>${d}</button>`;
    }

    pop.innerHTML = `
      <div class="qs-cal-head">
        <button class="qs-cal-nav" type="button" data-qs-prev>
          <i data-lucide="chevron-left"></i>
        </button>
        <div class="qs-cal-selects">
          <select class="qs-cal-select" data-qs-month>${monthOptions}</select>
          <select class="qs-cal-select" data-qs-year>${yearOptions.join('')}</select>
        </div>
        <button class="qs-cal-nav" type="button" data-qs-next>
          <i data-lucide="chevron-right"></i>
        </button>
      </div>
      <div style="display:grid; grid-template-columns:repeat(7, 1fr); gap:2px; margin-bottom:4px;">
        ${WEEKDAYS.map((w) => `<div class="qs-cal-weekday">${w}</div>`).join('')}
      </div>
      <div style="display:grid; grid-template-columns:repeat(7, 1fr); gap:2px; margin-bottom:14px;">${cells}</div>
      <div class="qs-cal-range">
        <div class="grow">
          <label class="qs-cal-label">Start date</label>
          <div class="qs-cal-value">${stageStart.replace(/-/g, '/')}</div>
        </div>
        <div class="grow">
          <label class="qs-cal-label">End date</label>
          <div class="qs-cal-value">${stageEnd.replace(/-/g, '/')}</div>
        </div>
      </div>
      <div class="qs-cal-actions">
        <button type="button" class="btn btn-outline btn-sm" data-qs-cancel>CANCEL</button>
        <button type="button" class="btn btn-primary btn-sm" data-qs-apply>APPLY</button>
      </div>`;

    if (window.lucide) window.lucide.createIcons({ root: pop });

    // month / year pickers: the shared dropdown, never the phone's own select (the Dashboard keeps its own look)
    if (!dash) enhanceSelects(pop, '.qs-cal-select');
    pop.querySelector('[data-qs-prev]').onclick = () => { viewDate = new Date(y, m - 1, 1); renderCalendar(); };
    pop.querySelector('[data-qs-next]').onclick = () => { viewDate = new Date(y, m + 1, 1); renderCalendar(); };
    pop.querySelector('[data-qs-month]').onchange = (e) => { viewDate = new Date(y, Number(e.target.value), 1); renderCalendar(); };
    pop.querySelector('[data-qs-year]').onchange = (e) => { viewDate = new Date(Number(e.target.value), m, 1); renderCalendar(); };
    pop.querySelectorAll('[data-qs-day]').forEach((btn) => {
      btn.onclick = () => {
        const clicked = btn.dataset.qsDay;
        if (pickPhase === 'start') {
          stageStart = clicked; stageEnd = clicked; pickPhase = 'end';
        } else if (clicked < stageStart) {
          stageStart = clicked; pickPhase = 'end';   // picked an earlier day: it becomes the new start
        } else {
          stageEnd = clicked; pickPhase = 'start';   // range complete; next click starts a fresh selection
        }
        renderCalendar();
      };
    });
    pop.querySelector('[data-qs-cancel]').onclick = closePopover;
    pop.querySelector('[data-qs-apply]').onclick = () => {
      start = stageStart; end = stageEnd;
      closePopover();
      renderActiveState();
      fire();
    };
  }

  function positionPopover() {
    const r = toggleBtn.getBoundingClientRect();
    const popW = pop.offsetWidth || 320;
    let left = r.left;
    if (left + popW > window.innerWidth - 12) left = Math.max(12, window.innerWidth - popW - 12);
    pop.style.top = `${r.bottom + 8}px`;
    pop.style.left = `${left}px`;
  }

  function closePopover() {
    pop.style.display = 'none';
    popoverOpen = false;
    window.removeEventListener('scroll', closeOnScroll, true);
    window.removeEventListener('resize', positionPopover);
  }
  function closeOnScroll(e) {
    if (pop.contains(e.target)) return;   // scrolling inside the popover itself is fine
    closePopover();
  }
  function openPopover() {
    stageStart = start || todayStr(); stageEnd = end || todayStr(); pickPhase = 'start';
    viewDate = new Date(`${end || todayStr()}T00:00:00`);
    renderCalendar();
    pop.style.display = 'block';
    popoverOpen = true;
    positionPopover();
    // any scroll elsewhere on the page would leave the popover detached from the button, so close it
    window.addEventListener('scroll', closeOnScroll, true);
    window.addEventListener('resize', positionPopover);
  }

  if (todayBtn) todayBtn.onclick = () => { start = todayStr(); end = start; renderActiveState(); fire(); };
  if (clearBtn) clearBtn.onclick = () => { start = null; end = null; renderActiveState(); fire(); };
  toggleBtn.onclick = () => (popoverOpen ? closePopover() : openPopover());

  const onDocClick = (e) => {
    if (popoverOpen && !pop.contains(e.target) && !container.contains(e.target)) closePopover();
  };
  // Capture phase: this must run BEFORE a click on a calendar day/prev/next/apply button, because
  // those handlers rebuild the popover's contents (renderCalendar()) as part of handling the same
  // click - which replaces the clicked element. In the bubble phase this check would then see a
  // button that no longer exists in the popover and wrongly conclude the click was "outside" it,
  // closing the popover immediately after every selection.
  document.addEventListener('click', onDocClick, true);

  renderActiveState();

  return {
    getRange: () => !start ? null : ({ start, end, label: start === end ? dayLabel(start) : `${dayLabel(start)} - ${dayLabel(end)}`, startISO: startOfDayISO(start), endISO: endOfDayISO(end) }),
    setRange(s, e = s) { start = s || null; end = s ? e : null; renderActiveState(); },
    destroy: () => {
      document.removeEventListener('click', onDocClick, true);
      closePopover();
      pop.remove();
    },
  };
}
