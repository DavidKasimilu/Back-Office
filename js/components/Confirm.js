// confirmDialog(): the app's replacement for the browser's confirm().
//   if (!(await confirmDialog({ title: 'Delete?', message: 'Delete "Milk"?', confirmLabel: 'Delete', danger: true }))) return;
// It has its own layer, so it can open on top of an edit dialog without replacing it.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    const previouslyFocused = document.activeElement;
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop confirm-backdrop';
    backdrop.innerHTML = `
      <div class="auth-card modal-card" style="--modal-w:440px" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-message">
        <div class="modal-head"><h3 class="modal-title" id="confirm-title">${esc(title)}</h3></div>
        <p class="confirm-text" id="confirm-message">${esc(message)}</p>
        <div class="form-actions">
          <button type="button" class="btn btn-outline" data-confirm="no">${esc(cancelLabel)}</button>
          <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-confirm="yes">${esc(confirmLabel)}</button>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    let settled = false;
    const finish = (answer) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      backdrop.remove();
      previouslyFocused?.focus?.();
      resolve(answer);
    };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation(); // don't also close a dialog underneath
      finish(false);
    };
    document.addEventListener('keydown', onKey, true);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) finish(false);
      const btn = e.target.closest('[data-confirm]');
      if (btn) finish(btn.dataset.confirm === 'yes');
    });

    // safer default for destructive actions: focus "Cancel"
    backdrop.querySelector(danger ? '[data-confirm="no"]' : '[data-confirm="yes"]').focus();
  });
}
