// Loading / empty / error states. Return HTML strings: container.innerHTML = loadingState('Loading products...').
// Text is escaped here, so callers pass plain text (or a template string of plain text).
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function loadingState(text = 'Loading...') {
  return `<div class="state-box is-loading" role="status" aria-live="polite"><span class="spinner" aria-hidden="true"></span><span>${esc(text)}</span></div>`;
}

// actionHtml: optional trusted HTML (e.g. an "Add" button) shown under the text
export function emptyState({ icon = 'inbox', title = 'Nothing here yet', text = '', actionHtml = '' } = {}) {
  return `<div class="state-box">
    <i data-lucide="${esc(icon)}"></i>
    <div class="state-title">${esc(title)}</div>
    ${text ? `<div class="state-text">${esc(text)}</div>` : ''}
    ${actionHtml ? `<div class="state-actions">${actionHtml}</div>` : ''}
  </div>`;
}

export function errorState(message, title = 'Something went wrong') {
  return `<div class="state-box is-error" role="alert">
    <i data-lucide="alert-circle"></i>
    <div class="state-title">${esc(title)}</div>
    <div class="state-text">${esc(message)}</div>
  </div>`;
}
