// Global dialog for forms and detail views.
//   Modal.open({ title, content, onSubmit, onOpen, onClose, width, className })
// Esc, the X button and clicking outside all close it. Focus moves into the dialog and returns afterwards.
export const Modal = {
  container: null,
  _onClose: null,
  _onKey: null,
  _returnFocus: null,

  init() {
    this.container = document.getElementById('global-modal');
    if (!this.container) {
      this.container = document.createElement('div');
      this.container.id = 'global-modal';
      this.container.className = 'modal-backdrop hidden';
      document.body.appendChild(this.container);
    }
    this.container.onclick = (e) => {
      if (e.target === this.container) this.close();
    };
  },

  open({ title, content, onSubmit, onOpen, onClose, width = 520, className = '' }) {
    this.init();
    if (!this.container.classList.contains('hidden')) this._finish(); // replacing an open dialog
    this._returnFocus = document.activeElement;
    this._onClose = onClose || null;

    this.container.innerHTML = `
      <div class="auth-card modal-card ${className}" style="--modal-w:${Number(width) || 520}px" role="dialog" aria-modal="true" aria-labelledby="modal-title-text">
        <div class="modal-head">
          <h3 class="modal-title" id="modal-title-text">${title}</h3>
          <button type="button" class="btn-icon" id="modal-close-trigger" title="Close" aria-label="Close"><i data-lucide="x"></i></button>
        </div>
        <div class="modal-body-content">${content}</div>
      </div>`;

    this.container.querySelector('#modal-close-trigger').onclick = () => this.close();
    if (window.lucide) window.lucide.createIcons({ root: this.container });
    this.container.classList.remove('hidden');

    this._onKey = (e) => { if (e.key === 'Escape') this.close(); };
    document.addEventListener('keydown', this._onKey);

    // Let the caller wire up its own buttons/inputs once the markup is in the DOM
    if (onOpen) {
      try { onOpen(); } catch (e) { console.error('Modal onOpen failed', e); }
    }

    if (onSubmit) {
      const form = this.container.querySelector('form');
      if (form) {
        form.onsubmit = async (e) => {
          e.preventDefault();
          const formData = Object.fromEntries(new FormData(form).entries());
          const result = await onSubmit(formData);
          if (result !== false) this.close(); // return false from onSubmit to keep the dialog open
        };
      }
    }

    // focus the first field (or the first button) so the keyboard works straight away
    const first = this.container.querySelector('.modal-body-content input:not([type=hidden]):not([disabled]), .modal-body-content select, .modal-body-content textarea')
      || this.container.querySelector('.modal-body-content button');
    first?.focus?.();
  },

  _finish() {
    document.removeEventListener('keydown', this._onKey);
    const cb = this._onClose;
    this._onClose = null;
    if (cb) { try { cb(); } catch (e) { console.error('Modal onClose failed', e); } }
  },

  close() {
    if (!this.container || this.container.classList.contains('hidden')) return;
    this.container.classList.add('hidden');
    this.container.innerHTML = '';
    this._finish();
    this._returnFocus?.focus?.();
    this._returnFocus = null;
  },
};
