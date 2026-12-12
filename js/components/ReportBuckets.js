// Time buckets for the report charts (Receipts, Refunds): hour of day over the whole range, each day,
// each 7 days from the start, or each month.  start / end are local "YYYY-MM-DD" days.
import { ymd } from './format.js';
import { hourText } from './TimeFilter.js';

const pad2 = (n) => String(n).padStart(2, '0');
const localMidnight = (s) => new Date(`${s}T00:00:00`);
const dayDiff = (a, b) => Math.round((localMidnight(b) - localMidnight(a)) / 864e5);   // whole local days, DST-safe
const addDays = (s, n) => { const d = localMidnight(s); d.setDate(d.getDate() + n); return ymd(d); };
const monthIndex = (s) => { const [y, m] = s.split('-').map(Number); return y * 12 + (m - 1); };
const monthName = (i) => new Date(Math.floor(i / 12), i % 12, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

// Buckets for the chart: hour of day (over the whole range), each day, each 7 days from the start, each month.
export function bucketPlan(group, start, end, win) {
  if (group === 'hour') return { unit: 'hour', first: win.from, count: win.to - win.from + 1 };
  if (group === 'week') return { unit: 'week', count: Math.floor(dayDiff(start, end) / 7) + 1 };
  if (group === 'month') return { unit: 'month', count: monthIndex(end) - monthIndex(start) + 1 };
  return { unit: 'day', count: dayDiff(start, end) + 1 };
}
export function bucketOf(createdAt, start, plan) {
  const d = new Date(createdAt);
  if (plan.unit === 'hour') return d.getHours() - plan.first;
  if (plan.unit === 'month') return monthIndex(ymd(d)) - monthIndex(start);
  const i = dayDiff(start, ymd(d));
  return plan.unit === 'week' ? Math.floor(i / 7) : i;
}
export function bucketLabels(start, plan) {
  return Array.from({ length: plan.count }, (_, i) => {
    if (plan.unit === 'hour') { const h = plan.first + i; return { label: hourText(h), title: `${hourText(h)} - ${hourText((h + 1) % 24)}` }; }
    if (plan.unit === 'month') { const t = monthName(monthIndex(start) + i); return { label: t, title: t }; }
    const day = addDays(start, plan.unit === 'week' ? i * 7 : i);
    return { label: day, title: plan.unit === 'week' ? `Week of ${day}` : day };
  });
}
