// "Per page 10 v   Page 1 of 3   <  >" footer used under settings tables.
//   const pager = createPager(el, { onChange: () => render() });
//   const rows = pager.slice(items);   // call inside render(); also draws the footer
// Page size is remembered for the session only.

const SIZES = [10, 25, 50];

export function createPager(el, { onChange } = {}) {
  let page = 1;
  let size = SIZES[0];

  function draw(total) {
    const pages = Math.max(1, Math.ceil(total / size));
    if (page > pages) page = pages;
    el.innerHTML = `
      <span class="st-pager-label">Per page</span>
      <select aria-label="Rows per page" data-pg-size data-native>
        ${SIZES.map((n) => `<option value="${n}" ${n === size ? 'selected' : ''}>${n}</option>`).join('')}
      </select>
      <span class="st-pager-range">Page ${page} of ${pages}</span>
      <button type="button" class="toolbar-icon-btn" data-pg="prev" aria-label="Previous page" ${page <= 1 ? 'disabled' : ''}><i data-lucide="chevron-left"></i></button>
      <button type="button" class="toolbar-icon-btn" data-pg="next" aria-label="Next page" ${page >= pages ? 'disabled' : ''}><i data-lucide="chevron-right"></i></button>`;
    if (window.lucide) window.lucide.createIcons({ root: el });
    el.querySelector('[data-pg-size]').onchange = (e) => { size = Number(e.target.value) || SIZES[0]; page = 1; onChange?.(); };
    el.querySelector('[data-pg="prev"]').onclick = () => { if (page > 1) { page -= 1; onChange?.(); } };
    el.querySelector('[data-pg="next"]').onclick = () => { if (page < pages) { page += 1; onChange?.(); } };
  }

  return {
    /** Returns the rows for the current page and redraws the footer. */
    slice(items) {
      draw(items.length);
      return items.slice((page - 1) * size, page * size);
    },
    reset() { page = 1; },
  };
}
