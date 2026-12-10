import { globalState } from '../../state.js';

export const SUPPORT_EMAIL = 'info@quicksellke.com';

// Settings > Help & support. One button that opens the user's email app with a pre-filled message.
export function renderSupportPane(target) {
  const shop = globalState.activeShop?.name || globalState.activeShopName || '';
  const user = globalState.user?.email || '';
  const subject = 'QuickSell POS Support Request';
  const body = [
    'Hello QuickSell Support,',
    '',
    'Describe your issue here:',
    '',
    '',
    '---',
    shop ? `Shop: ${shop}` : '',
    user ? `Account: ${user}` : '',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n');
  const href = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  target.innerHTML = `
    <h2 class="st-card-title">Help &amp; support</h2>
    <div class="st-card-sub">Stuck, or found something that is not working? Our team will help you by email.</div>
    <div style="padding:20px 32px 28px; display:flex; flex-direction:column; gap:14px; align-items:flex-start;">
      <a class="btn btn-primary" id="btn-email-support" href="${href}">
        <i data-lucide="mail"></i> Email support
      </a>
      <div style="font-size:0.8125rem; color:var(--text-muted);">
        Or write to us directly at <a class="text-link" href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>
      </div>
    </div>`;
}
