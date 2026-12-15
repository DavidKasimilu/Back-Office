// Small (i) bubble used beside form labels. Hover / focus on a computer, tap on a phone.
//   tipHtml('text')   -> markup;  bindTips(root) -> wires the tap behaviour, returns an unbind function.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const tipHtml = (text) =>
  `<span class="lp-tip" tabindex="0" role="button" aria-label="More information" data-tip="${esc(text)}"><i data-lucide="info"></i></span>`;

export function bindTips(root) {
  const tips = () => root.querySelectorAll('.lp-tip');
  tips().forEach((t) => {
    t.onclick = (e) => {
      e.preventDefault();
      const open = !t.classList.contains('is-open');
      tips().forEach((o) => o.classList.remove('is-open'));
      t.classList.toggle('is-open', open);
    };
    t.onkeydown = (e) => {
      if (e.key === 'Escape') t.classList.remove('is-open');
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); }
    };
  });
  const close = (e) => { if (!e.target.closest?.('.lp-tip')) tips().forEach((t) => t.classList.remove('is-open')); };
  document.addEventListener('click', close);
  return () => document.removeEventListener('click', close);
}
