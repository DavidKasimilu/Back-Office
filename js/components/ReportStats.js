// The coloured "numbers" card shared by the report pages (same look as Receipts) and the "No data to display" card.
//   statsCardHtml([{ label, value, tone }])   tone: 'slate' | 'green' | 'orange' | 'pink'
//   emptyCardHtml()
import { esc } from './format.js';

export const money2 = (n) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const int = (n) => Number(n || 0).toLocaleString();

export function statsCardHtml(items) {
  return `
    <section class="dash-card rcpt-stats" style="--cols:${items.length}" aria-label="Totals">
      ${items.map((t) => `
        <div class="rs-item">
          <span class="rs-icon rs-${t.tone || 'slate'}"><i data-lucide="receipt-text"></i></span>
          <div class="rs-text">
            <div class="rs-label">${esc(t.label)}</div>
            <div class="rs-value">${esc(t.value)}</div>
          </div>
        </div>`).join('')}
    </section>`;
}

export const emptyCardHtml = () => `
  <div class="rc-empty">
    <span class="rc-empty-icon"><i data-lucide="clipboard-list"></i></span>
    <div>No data to display</div>
  </div>`;

/** Writes the numbers card into `host` (or empties it when there are no items). */
export function setStats(host, items) {
  if (!host) return;
  host.innerHTML = items?.length ? statsCardHtml(items) : '';
  window.lucide?.createIcons({ root: host });
}
