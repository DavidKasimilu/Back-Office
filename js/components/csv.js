// Small CSV helpers for the import pages (Categories). Same behaviour as the product import's reader.

export const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

/** RFC 4180 style reader: quoted cells, doubled quotes, commas and line breaks inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { value += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else value += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(value); value = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(value); value = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else value += ch;
  }
  row.push(value);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

/** Saves rows (an array of arrays) as a UTF-8 CSV file the browser downloads. */
export function downloadCsv(filename, rows) {
  const blob = new Blob(['﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
