// Shared "..." (3-dot) row-actions menu. Build the trigger+popover with kebabHtml(id, items),
// then call bindKebabs(root, onAct) once after the HTML is in the DOM to wire open/close and clicks.
// Used by Settings > Shops & devices, and by the Receipts viewer's Print/Delete/Send email/
// Download pdf/Copy Link menu - one implementation instead of copies that can drift apart.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function kebabHtml(id, items) {
  return `
    <div class="st-kebab-wrap">
      <button type="button" class="st-kebab" data-kebab="${id}" title="Actions"><i data-lucide="more-vertical"></i></button>
      <div class="st-menu hidden" data-menu="${id}">
        ${items.map((i) => (i === '-' ? '<hr />' : `<button type="button" class="${i.danger ? 'danger' : ''}" data-act="${i.act}" data-id="${id}"><i data-lucide="${i.icon}"></i>${esc(i.label)}</button>`)).join('')}
      </div>
    </div>`;
}

export function bindKebabs(root, onAct) {
  const closeAll = () => root.querySelectorAll('.st-menu').forEach((m) => m.classList.add('hidden'));
  root.querySelectorAll('[data-kebab]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const menu = root.querySelector(`[data-menu="${b.dataset.kebab}"]`);
      const wasHidden = menu.classList.contains('hidden');
      closeAll();
      if (wasHidden) menu.classList.remove('hidden');
    };
  });
  root.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      closeAll();
      onAct(b.dataset.act, b.dataset.id);
    };
  });
  document.addEventListener('click', closeAll);
  return () => document.removeEventListener('click', closeAll);
}
