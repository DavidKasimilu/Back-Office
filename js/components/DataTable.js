// selectable: true adds a checkbox column (+ a "select all" box in the header) and calls
// onSelectionChange(idsArray) whenever the selection changes. Re-rendering the table (e.g. after a
// filter change) always starts from an empty selection - callers that need to preserve a selection
// across reloads should read it back out via onSelectionChange before reloading.
export function renderDataTable({ targetId, columns, data = [], onAction, onRowClick, actionLabel = 'Edit', selectable = false, onSelectionChange }) {
  const container = document.getElementById(targetId);
  if (!container) return;

  if (!data || data.length === 0) {
    container.innerHTML = `
      <div style="padding: 48px 24px; text-align: center; color: var(--text-subtle);">
        <p style="font-size: 0.9rem; margin-bottom: 4px;">No records found</p>
        <span style="font-size: 0.775rem;">Add new items or select a different filter range.</span>
      </div>
    `;
    onSelectionChange?.([]);
    return;
  }

  // A column with sticky:'left'|'right' stays pinned to that edge of the table while the rest
  // scrolls horizontally - use it for an actions column in a wide table so it's never scrolled out
  // of view. `background` keeps the pinned cell opaque over the rows scrolling beneath it.
  const stickyStyle = (c) => (c.sticky ? `position:sticky; ${c.sticky}:0; background:var(--bg-card); z-index:1;` : '');

  const selectHead = selectable ? `<th class="dt-check-col"><input type="checkbox" id="dt-select-all" aria-label="Select all rows" /></th>` : '';
  const theadCols = selectHead + columns
    .map((c) => `<th style="${c.align ? `text-align:${c.align};` : ''} ${stickyStyle(c)}">${c.label}</th>`)
    .join('') + (onAction ? '<th class="text-right">Actions</th>' : '');

  const tbodyRows = data
    .map((row) => {
      const selectCell = selectable ? `<td class="dt-check-col"><input type="checkbox" class="dt-row-check" data-row-check="${row.id}" aria-label="Select row" /></td>` : '';
      const cells = columns
        .map((c) => {
          const val = c.render ? c.render(row[c.key], row) : (row[c.key] ?? '-');
          return `<td style="${c.align ? `text-align:${c.align};` : ''} ${stickyStyle(c)}">${val}</td>`;
        })
        .join('');

      const actionBtn = onAction
        ? `<td class="text-right">
            <button class="btn btn-outline btn-sm" data-row-id="${row.id}" data-action="edit">
              ${actionLabel}
            </button>
           </td>`
        : '';

      return onRowClick
        ? `<tr class="row-clickable" data-row-id="${row.id}" tabindex="0">${selectCell}${cells}${actionBtn}</tr>`
        : `<tr>${selectCell}${cells}${actionBtn}</tr>`;
    })
    .join('');

  container.innerHTML = `
    <table class="data-table">
      <thead>
        <tr>${theadCols}</tr>
      </thead>
      <tbody>
        ${tbodyRows}
      </tbody>
    </table>
  `;

  if (onAction) {
    container.querySelectorAll('button[data-row-id]').forEach((btn) => {
      btn.onclick = () => {
        onAction(btn.dataset.action, btn.dataset.rowId);
      };
    });
  }

  // Tap/click anywhere on a row (except its own buttons/links/inputs) to open the record
  if (onRowClick) {
    container.querySelectorAll('tr[data-row-id]').forEach((tr) => {
      const open = (e) => {
        if (e.target.closest('button, a, input, select, textarea, label')) return;
        onRowClick(tr.dataset.rowId);
      };
      tr.onclick = open;
      tr.onkeydown = (e) => { if (e.key === 'Enter') open(e); };
    });
  }

  if (selectable) {
    const selectAll = container.querySelector('#dt-select-all');
    const rowChecks = () => [...container.querySelectorAll('.dt-row-check')];
    const fireSelection = () => onSelectionChange?.(rowChecks().filter((c) => c.checked).map((c) => c.dataset.rowCheck));

    selectAll.onchange = () => {
      rowChecks().forEach((c) => { c.checked = selectAll.checked; });
      fireSelection();
    };
    rowChecks().forEach((c) => {
      c.onclick = (e) => e.stopPropagation(); // don't also trigger a row click / row-open
      c.onchange = () => {
        if (!c.checked) selectAll.checked = false;
        else if (rowChecks().every((x) => x.checked)) selectAll.checked = true;
        fireSelection();
      };
    });
    fireSelection();
  }

  // Refresh Lucide icons within newly created rows
  if (window.lucide) {
    window.lucide.createIcons();
  }
}
