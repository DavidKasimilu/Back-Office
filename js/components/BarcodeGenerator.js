import { supabase } from '../supabaseClient.js';
import { globalState } from '../state.js';
import { Toast } from './Toast.js';
import { scoped } from '../tenant.js';

export const BarcodeGenerator = {
  patterns: [
    "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
    "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
    "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
    "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
    "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
    "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
    "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
    "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
    "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
    "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
    "114131","311141","411131","211412","211214","211232","2331112"
  ],

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  // Escape text for safe use inside HTML / SVG.
  esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  // Resolve which value a product should print (barcode > sku > generated fallback).
  codeFor(product) {
    return String(product.barcode || product.sku || `QS${String(product.id || '').slice(0, 8).toUpperCase()}`).trim();
  },

  // ---------------------------------------------------------------------------
  // EAN-13
  // ---------------------------------------------------------------------------

  // Check digit for the first 12 digits of an EAN-13.
  ean13CheckDigit(first12) {
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
    return (10 - (sum % 10)) % 10;
  },

  isEan13(code) {
    return /^\d{13}$/.test(code) && Number(code[12]) === this.ean13CheckDigit(code.slice(0, 12));
  },

  // New unique, valid EAN-13 for in-store use.
  // Prefixes 20-29 are the GS1 range reserved for internal / store use, so these numbers can
  // never clash with a manufacturer's barcode. The prefix is chosen so it never matches the
  // shop's "Embedded barcodes" prefix (scale / weight / price barcodes, default "20"),
  // otherwise the POS would try to read the product code as a weight or price.
  // Layout: 2-digit prefix + 8 digits of a millisecond clock + 2 random digits + check digit.
  generateEan13() {
    const embedded = String(globalState.features?.embedded_barcodes_config?.prefix || '20');
    const prefix = ['29', '28', '27', '26', '25', '24', '23', '22', '21', '20']
      .find((p) => !embedded.startsWith(p) && !p.startsWith(embedded)) || '29';
    const clock = String(Date.now() % 1e8).padStart(8, '0');
    const rand = String(Math.floor(Math.random() * 100)).padStart(2, '0');
    const first12 = `${prefix}${clock}${rand}`;
    return `${first12}${this.ean13CheckDigit(first12)}`;
  },

  // EAN-13 bar pattern as a 95-character string of 1 (bar) and 0 (space).
  ean13Bits(code) {
    const L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
    const R = L.map((b) => b.replace(/[01]/g, (c) => (c === '1' ? '0' : '1')));
    const G = R.map((b) => b.split('').reverse().join(''));
    const parity = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
    const d = code.split('').map(Number);
    const par = parity[d[0]];
    let bits = '101';
    for (let i = 0; i < 6; i++) bits += (par[i] === 'L' ? L : G)[d[i + 1]];
    bits += '01010';
    for (let i = 7; i < 13; i++) bits += R[d[i]];
    return bits + '101';
  },

  // ---------------------------------------------------------------------------
  // Code 128
  // ---------------------------------------------------------------------------

  // Convert text to a list of Code 128 symbol values (start + data + checksum + stop).
  // All-digit values use subset C (2 digits per bar symbol) => about half the width.
  symbols(text) {
    // Keep printable ASCII only (Code 128 B range); anything else becomes '?'.
    const clean = String(text ?? '').replace(/[^\x20-\x7E]/g, '?') || '000000';
    const START_B = 104, START_C = 105, CODE_C = 99;
    const codes = [];

    if (/^\d{4,}$/.test(clean)) {
      let i = 0;
      if (clean.length % 2 === 0) {
        codes.push(START_C);
      } else {
        // Odd number of digits: first digit in subset B, then switch to C.
        codes.push(START_B, clean.charCodeAt(0) - 32, CODE_C);
        i = 1;
      }
      for (; i < clean.length; i += 2) codes.push(parseInt(clean.slice(i, i + 2), 10));
    } else {
      codes.push(START_B);
      for (let i = 0; i < clean.length; i++) codes.push(clean.charCodeAt(i) - 32);
    }

    let sum = codes[0];
    for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
    codes.push(sum % 103, 106); // checksum + STOP
    return { codes, text: clean };
  },

  // ---------------------------------------------------------------------------
  // SVG rendering
  // ---------------------------------------------------------------------------

  /**
   * Returns an SVG string with real scannable bars.
   * A valid 13-digit EAN-13 is drawn as EAN-13 (retail scanners); everything else as Code 128.
   *
   * opts.moduleMm    thinnest bar width in mm (default 0.33 for print). Omit all sizing for a responsive on-screen SVG.
   * opts.fitWidthMm  shrink the module so the whole symbol (with quiet zones) fits this width.
   * opts.fitHeightMm grow/shrink the bars so the symbol (with digits) fills this height.
   * opts.barHeight   bar height in modules when fitHeightMm is not given (default 38).
   * opts.showText    human readable value under the bars (default true).
   */
  encode(text, opts = {}) {
    const { barHeight = 38, showText = true, fitWidthMm = null, fitHeightMm = null } = opts;
    let { moduleMm = null } = opts;
    const clean = String(text ?? '').replace(/[^\x20-\x7E]/g, '?') || '000000';
    const ean = this.isEan13(clean);

    // Build the list of [x, width, extraDownModules] bars in module units.
    const bars = [];
    let totalW;
    let textH;
    let guardExt = 0;

    if (ean) {
      const bits = this.ean13Bits(clean);
      const left = 11, right = 7;
      textH = showText ? 10 : 0;
      guardExt = showText ? 5 : 0;
      let i = 0;
      while (i < bits.length) {
        if (bits[i] === '1') {
          let j = i;
          while (j < bits.length && bits[j] === '1') j++;
          const isGuard = i < 3 || (i >= 45 && i < 50) || i >= 92;
          bars.push([left + i, j - i, isGuard ? guardExt : 0]);
          i = j;
        } else i++;
      }
      totalW = left + 95 + right;
    } else {
      const { codes } = this.symbols(clean);
      const quiet = 10;
      textH = showText ? 11 : 0;
      let x = quiet;
      codes.forEach((c) => {
        const pat = this.patterns[c];
        for (let j = 0; j < pat.length; j++) {
          const w = parseInt(pat[j], 10);
          if (j % 2 === 0) bars.push([x, w, 0]);
          x += w;
        }
      });
      totalW = x + quiet;
    }

    // Work out the physical module size / bar height.
    const sized = !!(moduleMm || fitWidthMm || fitHeightMm);
    if (sized) {
      moduleMm = moduleMm || 0.33;
      if (fitWidthMm) moduleMm = Math.min(moduleMm, fitWidthMm / totalW);
    }
    let bh = barHeight;
    if (fitHeightMm && moduleMm) {
      bh = Math.max(14, Math.min(60, Math.floor(fitHeightMm / moduleMm) - textH));
    }

    const totalH = bh + textH;
    const rects = bars.map(([bx, bw, ext]) => `<rect x="${bx}" y="0" width="${bw}" height="${bh + ext}"/>`).join('');

    let label = '';
    if (showText) {
      const fs = ean ? 9 : 8;
      const ty = bh + (ean ? 8.5 : 9);
      if (ean) {
        const g1 = clean.slice(1, 7).split('').map((d, k) => `<text x="${14 + 7 * k + 3.5}" y="${ty}">${d}</text>`).join('');
        const g2 = clean.slice(7).split('').map((d, k) => `<text x="${61 + 7 * k + 3.5}" y="${ty}">${d}</text>`).join('');
        label = `<g font-family="Arial, Helvetica, sans-serif" font-size="${fs}" text-anchor="middle" fill="#000"><text x="5" y="${ty}">${clean[0]}</text>${g1}${g2}</g>`;
      } else {
        label = `<text x="${totalW / 2}" y="${ty}" font-family="Arial, Helvetica, sans-serif" font-size="${fs}" text-anchor="middle" fill="#000">${this.esc(clean)}</text>`;
      }
    }

    const sizeAttr = sized
      ? `width="${(totalW * moduleMm).toFixed(2)}mm" height="${(totalH * moduleMm).toFixed(2)}mm"`
      : '';
    const style = sized ? '' : 'style="max-width:100%; height:auto;"';

    return `<svg ${sizeAttr} viewBox="0 0 ${totalW} ${totalH}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" ${style} role="img" aria-label="Barcode ${this.esc(clean)}"><rect width="${totalW}" height="${totalH}" fill="#fff"/><g fill="#000">${rects}</g>${label}</svg>`;
  },

  // ---------------------------------------------------------------------------
  // Label sizes
  // ---------------------------------------------------------------------------
  // type: 'flow'  - loose labels that wrap across an A4 page (size follows the barcode)
  //       'sheet' - pre-cut A4 label sheet (cols x rows of w x h mm labels)
  //       'roll'  - label printer, one label per page of exactly w x h mm
  labelSizes: [
    { key: 'flow',      name: 'Standard sheet - A4, auto size',        type: 'flow' },
    { key: 'a4-24',     name: 'A4 label sheet - 24 labels (3x8, 70 x 37 mm)',  type: 'sheet', cols: 3, rows: 8,  w: 70, h: 37 },
    { key: 'a4-65',     name: 'A4 label sheet - 65 labels (5x13, 38 x 21 mm)', type: 'sheet', cols: 5, rows: 13, w: 38, h: 21 },
    { key: 'roll-38x25', name: 'Label roll - 38 x 25 mm',  type: 'roll', w: 38,  h: 25 },
    { key: 'roll-40x30', name: 'Label roll - 40 x 30 mm',  type: 'roll', w: 40,  h: 30 },
    { key: 'roll-50x25', name: 'Label roll - 50 x 25 mm',  type: 'roll', w: 50,  h: 25 },
    { key: 'roll-50x30', name: 'Label roll - 50 x 30 mm',  type: 'roll', w: 50,  h: 30 },
    { key: 'roll-58x40', name: 'Label roll - 58 x 40 mm',  type: 'roll', w: 58,  h: 40 },
    { key: 'roll-60x40', name: 'Label roll - 60 x 40 mm',  type: 'roll', w: 60,  h: 40 },
    { key: 'roll-100x50', name: 'Label roll - 100 x 50 mm', type: 'roll', w: 100, h: 50 },
    { key: 'custom',    name: 'Custom size (mm)...',  type: 'roll' },
  ],

  _storeKey: 'bo.labelSize',

  sizePickerHtml(id = 'label-size') {
    const options = this.labelSizes.map((s) => `<option value="${s.key}">${this.esc(s.name)}</option>`).join('');
    return `
      <div class="form-group">
        <label for="${id}">Label size</label>
        <select id="${id}">${options}</select>
        <div id="${id}-custom" style="display:none; gap:8px; margin-top:8px; align-items:center;">
          <input type="number" id="${id}-w" min="20" max="200" step="1" value="50" style="width:90px;" aria-label="Label width in mm" />
          <span>x</span>
          <input type="number" id="${id}-h" min="15" max="200" step="1" value="30" style="width:90px;" aria-label="Label height in mm" />
          <span>mm (width x height)</span>
        </div>
      </div>`;
  },

  // Wire the picker up (show/hide custom fields, remember the last choice on this device).
  bindSizePicker(id = 'label-size', onChange = null) {
    const sel = document.getElementById(id);
    const custom = document.getElementById(`${id}-custom`);
    if (!sel) return;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(this._storeKey) || '{}'); } catch { saved = {}; }
    if (saved.key && this.labelSizes.some((s) => s.key === saved.key)) sel.value = saved.key;
    if (saved.w) document.getElementById(`${id}-w`).value = saved.w;
    if (saved.h) document.getElementById(`${id}-h`).value = saved.h;
    const sync = () => {
      if (custom) custom.style.display = sel.value === 'custom' ? 'flex' : 'none';
      if (onChange) onChange();
    };
    sel.onchange = sync;
    [`${id}-w`, `${id}-h`].forEach((i) => { const el = document.getElementById(i); if (el) el.oninput = () => onChange && onChange(); });
    sync();
  },

  // Read the picker into a size object (and remember it).
  readSizePicker(id = 'label-size') {
    const sel = document.getElementById(id);
    const key = sel?.value || 'flow';
    const w = Math.max(20, Math.min(200, parseFloat(document.getElementById(`${id}-w`)?.value) || 50));
    const h = Math.max(15, Math.min(200, parseFloat(document.getElementById(`${id}-h`)?.value) || 30));
    try { localStorage.setItem(this._storeKey, JSON.stringify({ key, w, h })); } catch { /* storage unavailable */ }
    return this.resolveSize(key, { w, h });
  },

  resolveSize(key, custom = {}) {
    const base = this.labelSizes.find((s) => s.key === key) || this.labelSizes[0];
    if (base.key === 'custom') return { ...base, w: custom.w || 50, h: custom.h || 30 };
    return base;
  },

  // One label's markup. Fixed sizes are fitted so the barcode never overflows the label.
  labelHtml(product, currency, size) {
    const code = this.codeFor(product);
    const name = this.esc(product.name);
    const price = `${Number(product.retail_price || 0).toLocaleString()} ${this.esc(currency)}`;

    if (!size || size.type === 'flow') {
      const svg = this.encode(code, { moduleMm: 0.33, barHeight: 38 });
      return `
        <div class="barcode-label flow">
          <div class="label-name">${name}</div>
          <div class="label-svg">${svg}</div>
          <div class="label-price">${price}</div>
        </div>`;
    }

    const pad = size.h < 25 ? 1 : 1.5;
    const PT = 0.3528; // mm per point
    const namePt = Math.max(5, Math.min(9, size.h * 0.22));
    const pricePt = Math.max(5.5, Math.min(11, size.h * 0.26));
    const nameMm = namePt * PT * 1.25;
    const priceMm = pricePt * PT * 1.25;
    const availH = size.h - pad * 2 - nameMm - priceMm - 0.6;
    const availW = size.w - pad * 2;
    const svg = this.encode(code, { moduleMm: 0.33, fitWidthMm: availW, fitHeightMm: Math.max(6, availH) });

    return `
      <div class="barcode-label fixed" style="width:${size.w}mm; height:${size.h}mm; padding:${pad}mm;">
        <div class="label-name" style="font-size:${namePt.toFixed(1)}pt; max-width:${availW}mm;">${name}</div>
        <div class="label-svg">${svg}</div>
        <div class="label-price" style="font-size:${pricePt.toFixed(1)}pt;">${price}</div>
      </div>`;
  },

  printLabels(product, quantity = 24, currency = globalState.preferences?.currency || 'KES', size = null) {
    if (!size) {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(this._storeKey) || '{}'); } catch { saved = {}; }
      size = this.resolveSize(saved.key || 'flow', saved);
    }
    const qty = Math.max(1, Math.min(parseInt(quantity, 10) || 1, 500));
    const one = this.labelHtml(product, currency, size);
    const name = this.esc(product.name);

    let pageCss = '@page { margin: 0; }';
    let bodyHtml = '';

    if (size.type === 'flow') {
      bodyHtml = `<div class="grid">${one.repeat(qty)}</div>`;
    } else if (size.type === 'sheet') {
      const perPage = size.cols * size.rows;
      const left = ((210 - size.cols * size.w) / 2).toFixed(2);
      const top = ((297 - size.rows * size.h) / 2).toFixed(2);
      pageCss = '@page { size: A4; margin: 0; }';
      const pages = Math.ceil(qty / perPage);
      for (let p = 0; p < pages; p++) {
        const n = Math.min(perPage, qty - p * perPage);
        bodyHtml += `<div class="sheet" style="padding:${top}mm 0 0 ${left}mm; grid-template-columns:repeat(${size.cols}, ${size.w}mm); grid-auto-rows:${size.h}mm;">${one.repeat(n)}</div>`;
      }
    } else {
      pageCss = `@page { size: ${size.w}mm ${size.h}mm; margin: 0; }`;
      bodyHtml = one.repeat(qty);
    }

    const printWin = window.open('', '_blank', 'width=800,height=900');
    if (!printWin) {
      Toast.error('Pop-up blocked. Allow pop-ups for this site to print labels.');
      return;
    }

    printWin.document.write(`<!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Labels - ${name}</title>
          <style>
            /* margin:0 on @page also hides the browser's date / "about:blank" header & footer */
            ${pageCss}
            * { box-sizing: border-box; }
            html, body { margin: 0; padding: 0; }
            body { font-family: Arial, Helvetica, sans-serif; background: #fff; color: #000; }
            .grid { display: flex; flex-wrap: wrap; gap: 3mm; padding: 8mm; }
            .barcode-label { text-align: center; overflow: hidden; break-inside: avoid; page-break-inside: avoid; }
            .barcode-label.flow { border: 1px dashed #999; padding: 2mm 3mm; }
            .barcode-label.flow .label-name { font-size: 9pt; max-width: 60mm; }
            .barcode-label.flow .label-price { font-size: 10pt; }
            .barcode-label.fixed { display: flex; flex-direction: column; align-items: center; justify-content: center; }
            .label-name { font-weight: bold; line-height: 1.2; margin: 0 auto 0.6mm; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .label-svg { line-height: 0; }
            .label-svg svg { display: block; margin: 0 auto; }
            .label-price { font-weight: bold; line-height: 1.2; margin-top: 0.6mm; }
            .sheet { display: grid; width: 210mm; height: 297mm; page-break-after: always; break-after: page; overflow: hidden; }
            .sheet:last-child { page-break-after: auto; break-after: auto; }
            body > .barcode-label.fixed { page-break-after: always; break-after: page; }
            body > .barcode-label.fixed:last-child { page-break-after: auto; break-after: auto; }
            @media screen { body { background: #eee; } .barcode-label.fixed, .sheet { background: #fff; } }
          </style>
        </head>
        <body onload="window.focus(); window.print();">
          ${bodyHtml}
        </body>
      </html>`);
    printWin.document.close();
  }
};

export async function mount(container) {
  const currency = globalState.preferences?.currency || 'KES';
  let products = [];
  let selectedProduct = null;

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
      <h3 style="margin:0; font-size:1.25rem; font-weight:600;">Barcode Label Generator</h3>
    </div>

    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:20px;">
      <!-- Product Selection Panel -->
      <div class="chart-box" style="padding:20px;">
        <h4 style="margin-top:0; margin-bottom:16px;">1. Select Target Item</h4>
        
        <div class="form-group" style="margin-bottom:16px;">
          <label for="barcode-prod-select">Search Catalog Product</label>
          <select id="barcode-prod-select" class="form-control">
            <option value="">-- Choose Product --</option>
          </select>
        </div>

        <div class="form-group" style="margin-bottom:16px;">
          <label>Quantity of Labels</label>
          <input type="number" id="barcode-qty" value="24" min="1" max="200" step="1" />
        </div>

        ${BarcodeGenerator.sizePickerHtml('barcode-label-size')}

        <button class="btn btn-primary btn-block" id="btn-generate-print" disabled>
          <i data-lucide="printer"></i> Print Label Sheet
        </button>
      </div>

      <!-- Live Barcode Preview Panel -->
      <div class="chart-box" style="padding:20px; text-align:center;">
        <h4 style="margin-top:0; margin-bottom:16px;">2. Label Preview</h4>
        
        <div id="barcode-preview-area" style="min-height:180px; display:flex; flex-direction:column; align-items:center; justify-content:center; border:1px dashed var(--border-subtle); border-radius:6px; padding:20px;">
          <p class="text-muted">Select a product to preview the barcode label</p>
        </div>
      </div>
    </div>
  `;

  // Fetch product list
  let query = supabase
    .from('products')
    .select('*')
    .eq('is_active', true)
    .is('deleted_at', null)
    .order('name', { ascending: true });

  query = scoped(query);

  const { data: prods } = await query;
  products = prods || [];

  const selectEl = document.getElementById('barcode-prod-select');
  if (selectEl) {
    selectEl.innerHTML = `<option value="">-- Select Product --</option>` + products.map((p) => 
      `<option value="${p.id}">${p.name} (${p.barcode || p.sku || 'No Code'})</option>`
    ).join('');

    selectEl.onchange = (e) => {
      selectedProduct = products.find((p) => p.id === e.target.value) || null;
      updatePreview();
    };
  }

  const printBtn = document.getElementById('btn-generate-print');
  if (printBtn) {
    printBtn.onclick = () => {
      if (!selectedProduct) return;
      const qty = parseInt(document.getElementById('barcode-qty').value, 10) || 24;
      BarcodeGenerator.printLabels(selectedProduct, qty, currency, BarcodeGenerator.readSizePicker('barcode-label-size'));
    };
  }

  BarcodeGenerator.bindSizePicker('barcode-label-size', () => { if (selectedProduct) updatePreview(); });

  function updatePreview() {
    const previewArea = document.getElementById('barcode-preview-area');
    const btn = document.getElementById('btn-generate-print');
    if (!previewArea || !btn) return;

    if (!selectedProduct) {
      previewArea.innerHTML = `<p class="text-muted">Select a product to preview the barcode label</p>`;
      btn.disabled = true;
      return;
    }

    const size = BarcodeGenerator.readSizePicker('barcode-label-size');
    const label = BarcodeGenerator.labelHtml(selectedProduct, currency, size);
    // Show fixed-size labels at 1.6x so the detail is readable on screen
    const zoom = size.type === 'flow' ? 1.6 : 1.6;

    previewArea.innerHTML = `
      <div style="background:#fff; color:#000; padding:10px; border-radius:4px; zoom:${zoom};">
        <style>
          #barcode-preview-area .barcode-label { text-align:center; overflow:hidden; }
          #barcode-preview-area .barcode-label.flow { border:1px dashed #999; padding:2mm 3mm; }
          #barcode-preview-area .barcode-label.fixed { display:flex; flex-direction:column; align-items:center; justify-content:center; outline:1px dashed #999; }
          #barcode-preview-area .label-name { font-weight:bold; line-height:1.2; margin:0 auto 0.6mm; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:9pt; max-width:60mm; }
          #barcode-preview-area .label-svg { line-height:0; }
          #barcode-preview-area .label-svg svg { display:block; margin:0 auto; }
          #barcode-preview-area .label-price { font-weight:bold; line-height:1.2; margin-top:0.6mm; font-size:10pt; }
        </style>
        ${label}
      </div>
    `;

    btn.disabled = false;
    if (window.lucide) window.lucide.createIcons({ root: container });
  }

  if (window.lucide) window.lucide.createIcons({ root: container });
}