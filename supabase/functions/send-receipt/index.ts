// @ts-nocheck  (the QR encoder below is plain JavaScript)
// Supabase Edge Function: send-receipt
//
//   supabase functions deploy send-receipt --no-verify-jwt
//   supabase secrets set BREVO_API_KEY=xkeysib-...  BREVO_SENDER_EMAIL=receipts@yourdomain.com \
//                        BREVO_SENDER_NAME="QuickSell POS"  RECEIPT_PAGE_URL=https://davidkasimilu.github.io/qs-pos-mobile/receipt.html
//
// The app sends {order_id, email} with the signed-in user's session token. The function checks the user,
// reads the order with THEIR permissions (so only their own shop's sales can be emailed), and sends the
// receipt through Brevo's transactional email API. (Brevo SMTP cannot be used from edge functions.)
//
// The email follows Back Office > Settings > Business settings > Design receipt (table receipt_templates):
//   - e-receipt logo, business name, tax PIN, header and footer notes
//   - format: "standard" (big total, amount charged box) or "professional" (top bar, invoiced-to, item table)
//   - the on/off settings (product code, line numbers, totals counts, gross total, remarks, payment references,
//     comments space, signature line, customer details, cashier, tax)
//   - optional PDF copy of the receipt attached to the email
// A shop that never designed its receipt gets the Standard layout with everything on as before.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// ---------- QR code (the same encoder as Back Office and the POS app: js/components/qr.js) ----------
// A small QR code maker (no libraries, no network). Byte mode, error correction level M, versions 1 to 10
// (up to 213 characters of text, enough for a receipt link). The SAME file is used in three places:
//   Back Office  js/components/qr.js            (receipt view, Settings preview)
//   POS app      web/js/qr.js                   (printed receipts)
//   Email        supabase/functions/send-receipt/qr.js
// Keep the three copies identical.
//
//   const qr = makeQr('https://shop.co.ke/r/RC-1001');   // { size, dark(x, y) }   (null when the text is too long)
//   qrSvg(qr, 120)          -> '<svg ...>'             (screens, browser print)
//   qrTableHtml(qr, 120)    -> '<table ...>'           (email: works where images and SVG are blocked)
//   qrBitmap(qr, 384, 120)  -> { w, h, data }          (thermal printers: 1 bit per pixel, `w` pixels wide, QR centred)

const ECC_PER_BLOCK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26];   // level M, versions 1..10
const NUM_BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const FORMAT_BITS_M = 0;
const QR_MAX_BYTES = 213;

const rawModules = (ver) => {
  let r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (ver >= 7) r -= 36;
  }
  return r;
};
const dataCodewords = (ver) => Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ver - 1] * NUM_BLOCKS[ver - 1];

function utf8(text) {
  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
  const out = [];
  const s = unescape(encodeURIComponent(text));
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}

const gfMul = (x, y) => {
  let z = 0;
  for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; }
  return z;
};
const rsDivisor = (deg) => {
  const r = new Array(deg).fill(0); r[deg - 1] = 1;
  let root = 1;
  for (let i = 0; i < deg; i++) {
    for (let j = 0; j < deg; j++) { r[j] = gfMul(r[j], root); if (j + 1 < deg) r[j] ^= r[j + 1]; }
    root = gfMul(root, 2);
  }
  return r;
};
const rsRemainder = (data, div) => {
  const r = new Array(div.length).fill(0);
  data.forEach((b) => {
    const f = b ^ r.shift(); r.push(0);
    div.forEach((c, i) => { r[i] ^= gfMul(c, f); });
  });
  return r;
};

function makeQr(text) {
  const bytes = utf8(String(text ?? ''));
  let ver = 0;
  for (let v = 1; v <= 10; v++) {
    const countBits = v < 10 ? 8 : 16;
    if (4 + countBits + bytes.length * 8 <= dataCodewords(v) * 8) { ver = v; break; }
  }
  if (!ver || !bytes.length) return null;

  // ---- data bits -> codewords
  const bits = [];
  const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(0b0100, 4); put(bytes.length, ver < 10 ? 8 : 16);
  bytes.forEach((b) => put(b, 8));
  const cap = dataCodewords(ver) * 8;
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // ---- error correction, interleaved
  const nb = NUM_BLOCKS[ver - 1]; const ecl = ECC_PER_BLOCK[ver - 1];
  const raw = Math.floor(rawModules(ver) / 8);
  const shortBlocks = nb - (raw % nb); const shortLen = Math.floor(raw / nb);
  const div = rsDivisor(ecl);
  const blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const dat = data.slice(k, k + shortLen - ecl + (i < shortBlocks ? 0 : 1));
    k += dat.length;
    const ecc = rsRemainder(dat, div);
    if (i < shortBlocks) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const words = [];
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((b, j) => { if (i !== shortLen - ecl || j >= shortBlocks) words.push(b[i]); });
  }

  // ---- the grid
  const size = ver * 4 + 17;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFn = (x, y, d) => { m[y][x] = d; fn[y][x] = true; };
  for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy)); const x = cx + dx; const y = cy + dy;
      if (x >= 0 && x < size && y >= 0 && y < size) setFn(x, y, d !== 2 && d !== 4);
    }
  };
  finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
  const ap = ALIGN[ver - 1];
  ap.forEach((ax, i) => ap.forEach((ay, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === ap.length - 1) || (i === ap.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const bit = (v, i) => ((v >>> i) & 1) !== 0;
  const formatBits = (mask) => {
    const d = (FORMAT_BITS_M << 3) | mask; let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const b = ((d << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) setFn(8, i, bit(b, i));
    setFn(8, 7, bit(b, 6)); setFn(8, 8, bit(b, 7)); setFn(7, 8, bit(b, 8));
    for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(b, i));
    for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(b, i));
    for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(b, i));
    setFn(8, size - 8, true);
  };
  formatBits(0);
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const b = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) { const a = size - 11 + (i % 3); const c = Math.floor(i / 3); setFn(a, c, bit(b, i)); setFn(c, a, bit(b, i)); }
  }

  // ---- place the codewords in the zigzag
  let n = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j; const up = ((right + 1) & 2) === 0; const y = up ? size - 1 - vert : vert;
      if (!fn[y][x] && n < words.length * 8) { m[y][x] = bit(words[n >>> 3], 7 - (n & 7)); n++; }
    }
  }

  // ---- choose the mask with the lowest penalty
  const flip = (mask) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let inv;
      switch (mask) {
        case 0: inv = (x + y) % 2 === 0; break;
        case 1: inv = y % 2 === 0; break;
        case 2: inv = x % 3 === 0; break;
        case 3: inv = (x + y) % 3 === 0; break;
        case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
        case 5: inv = ((x * y) % 2) + ((x * y) % 3) === 0; break;
        case 6: inv = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        default: inv = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
      }
      if (!fn[y][x] && inv) m[y][x] = !m[y][x];
    }
  };
  const penalty = () => {
    let p = 0;
    const line = (get) => {
      let run = 1;
      for (let i = 1; i < size; i++) {
        if (get(i) === get(i - 1)) { run++; if (run === 5) p += 3; else if (run > 5) p += 1; } else run = 1;
      }
      // 1:1:3:1:1 finder-like pattern with 4 light modules beside it
      for (let i = 0; i + 10 < size + 0; i++) {
        const s = []; for (let k = 0; k < 11; k++) s.push(get(i + k) ? 1 : 0);
        const str = s.join('');
        if (str === '10111010000' || str === '00001011101') p += 40;
      }
    };
    for (let y = 0; y < size; y++) line((i) => m[y][i]);
    for (let x = 0; x < size; x++) line((i) => m[i][x]);
    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
      if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
    }
    let dark = 0; m.forEach((r) => r.forEach((c) => { if (c) dark++; }));
    p += (Math.ceil(Math.abs(dark * 20 - size * size * 10) / (size * size)) - 1) * 10;
    return p;
  };
  let best = 0; let bestP = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    flip(mask); formatBits(mask);
    const p = penalty();
    if (p < bestP) { bestP = p; best = mask; }
    flip(mask);
  }
  flip(best); formatBits(best);

  return { size, version: ver, dark: (x, y) => x >= 0 && y >= 0 && x < size && y < size && m[y][x] };
}

// ---- drawing helpers ------------------------------------------------------------------------------
// `px` is the width of the whole picture (the quiet zone of 4 modules is included, as scanners need it).
const QUIET = 4;

function qrSvg(qr, px = 120) {
  if (!qr) return '';
  const total = qr.size + QUIET * 2;
  let d = '';
  for (let y = 0; y < qr.size; y++) {
    let x = 0;
    while (x < qr.size) {
      if (qr.dark(x, y)) { let w = 1; while (x + w < qr.size && qr.dark(x + w, y)) w++; d += `M${x + QUIET} ${y + QUIET}h${w}v1h-${w}z`; x += w; } else x++;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${total}" height="${total}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

// Emails: a table of coloured cells shows in every mail app (many block images and SVG)
function qrTableHtml(qr, px = 120) {
  if (!qr) return '';
  const total = qr.size + QUIET * 2;
  const cell = Math.max(2, Math.floor(px / total));
  let h = `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;margin:0 auto;background:#ffffff;">`;
  for (let y = -QUIET; y < qr.size + QUIET; y++) {
    h += '<tr>';
    for (let x = -QUIET; x < qr.size + QUIET; x++) {
      h += `<td width="${cell}" height="${cell}" style="width:${cell}px;height:${cell}px;padding:0;font-size:0;line-height:0;background:${qr.dark(x, y) ? '#000000' : '#ffffff'};"></td>`;
    }
    h += '</tr>';
  }
  return `${h}</table>`;
}

// Thermal printers: 1 bit per pixel, `widthPx` wide (384 for 58mm paper, 576 for 80mm), the code centred.
// Each module is a whole number of pixels so it prints sharp.
function qrBitmap(qr, widthPx = 384, qrPx = 120) {
  if (!qr) return null;
  const total = qr.size + QUIET * 2;
  const mod = Math.max(2, Math.floor(Math.min(qrPx, widthPx) / total));
  const side = total * mod;
  const left = Math.floor((widthPx - side) / 2);
  const bpr = Math.ceil(widthPx / 8);
  const data = new Uint8Array(bpr * side);
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) {
    if (!qr.dark(x, y)) continue;
    for (let dy = 0; dy < mod; dy++) for (let dx = 0; dx < mod; dx++) {
      const px = left + (x + QUIET) * mod + dx; const py = (y + QUIET) * mod + dy;
      data[py * bpr + (px >> 3)] |= 0x80 >> (px & 7);
    }
  }
  return { w: widthPx, h: side, data };
}

// What the QR holds. `cfg` = Back Office > Business settings > Print QR code in receipt (store_settings.qr_receipt_config).
//   etims_or_url : the order's own eTIMS verification link when it has one (order.etims_url), else the link below
//   receipt_link / custom_url : the link typed in the settings, where {receipt_no} becomes the receipt number
// Returns null when there is nothing valid to print (QR switched off, no link, link not http/https, too long).
function qrContent(cfg, order) {
  if (!cfg || cfg.enabled !== true) return null;
  let url = '';
  if (cfg.qr_type === 'etims_or_url' && order && order.etims_url) url = String(order.etims_url).trim();
  if (!url) url = String(cfg.custom_url || '').trim();
  if (!url) return null;
  const no = encodeURIComponent(String((order && order.receipt_no) || ''));
  url = url.replace(/\{receipt_no\}/g, no).replace(/\{order_id\}/g, encodeURIComponent(String((order && order.id) || '')));
  if (!/^https?:\/\/\S+$/i.test(url)) return null;
  return utf8(url).length <= QR_MAX_BYTES ? url : null;
}

const QR_SIZES = { small: 96, medium: 120, large: 150 };

// ---------- end of QR code ----------

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const BREVO_API_KEY = Deno.env.get('BREVO_API_KEY') ?? '';
const SENDER_EMAIL = Deno.env.get('BREVO_SENDER_EMAIL') ?? '';
const SENDER_NAME = Deno.env.get('BREVO_SENDER_NAME') ?? 'QuickSell POS';
const RECEIPT_PAGE_URL = Deno.env.get('RECEIPT_PAGE_URL') ?? '';
const ALLOWED_ORIGINS = (Deno.env.get('ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);

// ---------- CORS ----------
function originOk(origin: string): boolean {
  if (!origin || origin === 'null') return true;
  if (ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin)) return true;
  try {
    const h = new URL(origin).hostname;
    return h === 'localhost' || h === '127.0.0.1';
  } catch {
    return false;
  }
}

function cors(req: Request) {
  const origin = req.headers.get('Origin') ?? '';
  return {
    'Access-Control-Allow-Origin': origin && originOk(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

const reply = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

// ---------- Helpers ----------
const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (n: unknown) =>
  (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const clean = (v: unknown) => String(v ?? '').trim();
const METHODS: Record<string, string> = { cash: 'Cash', mpesa: 'Mobile Money', card: 'Card' };
const methodName = (m: unknown) => METHODS[String(m)] || clean(m) || 'Payment';
const httpsUrl = (u: unknown) => (/^https:\/\//i.test(clean(u)) ? clean(u) : '');

type Row = Record<string, any>;

// Same defaults as the POS app and the Design receipt page.
const DESIGN_DEFAULTS = {
  show_logo: true, show_address: true, show_phone: true, show_customer: true,
  product_code: false, product_name: true, line_number: false,
  total_products: false, total_quantity: false,
  item_remarks: true, payment_reference: true,
  receipt_comments: false, customer_signature: false,
  print_gross_total: false, hide_included_tax: false,
};

// ---------- One neutral description of the receipt (the HTML, the text and the PDF all read it) ----------
type Parts = {
  name: string; address: string; phone: string; taxPin: string; headerText: string; footerText: string;
  logo: string; format: 'standard' | 'professional'; currency: string; link: string;
  meta: { receipt: string; when: string; cashier: string };
  customer: { name: string; phone: string; email: string; address: string } | null;
  lines: { title: string; code: string; remark: string; qty: number; price: number; total: number }[];
  totals: { l: string; r: string }[]; counts: { l: string; r: string }[];
  grand: string;
  payments: { l: string; amount: string; ref: string }[];
  comments: boolean; signature: boolean;
  qrHtml: string; qrUrl: string; qrCaption: string;   // Business settings > Print QR code in receipt
};

function buildParts(p: {
  shop: Row | null; tpl: Row | null; order: Row; cashier: string; customer: Row | null; qrCfg?: Row | null;
  items: Row[]; payments: Row[]; skus: Map<string, string>; when: string; link: string;
}): Parts {
  const { shop, tpl, order, cashier, customer, items, payments, skus, when, link, qrCfg } = p;
  const qrUrl: string = qrContent(qrCfg, order) || '';
  const qr = qrUrl ? makeQr(qrUrl) : null;
  const qrPx = QR_SIZES.medium;
  const d = { ...DESIGN_DEFAULTS, ...((tpl?.design as Row) || {}) };
  const showTax = Number(order.tax_amount) && (tpl ? tpl.show_tax_breakdown !== false : true) && !d.hide_included_tax;

  const lines = items.map((i, idx) => {
    const code = d.product_code ? clean(skus.get(String(i.product_id))) : '';
    let title = d.product_name === false && code ? code : clean(i.product_name) || 'Item';
    if (d.line_number) title = `${idx + 1}. ${title}`;
    const qty = Number(i.quantity);
    return {
      title, code: d.product_name === false ? '' : code,
      remark: d.item_remarks !== false ? clean(i.remark) : '',
      qty, price: Number(i.unit_price), total: Number(i.total ?? qty * Number(i.unit_price)),
    };
  });
  const gross = items.reduce((s, i) => s + Number(i.quantity) * Number(i.unit_price), 0);
  const totals: { l: string; r: string }[] = [];
  if (d.print_gross_total && items.length) totals.push({ l: 'Gross total', r: money(gross) });
  totals.push({ l: 'Subtotal', r: money(order.subtotal) });
  if (Number(order.discount_amount)) totals.push({ l: 'Discount', r: `-${money(order.discount_amount)}` });
  if (showTax) totals.push({ l: 'Tax', r: money(order.tax_amount) });
  {
    let cd = order.charge_details as unknown;
    if (typeof cd === 'string') { try { cd = JSON.parse(cd); } catch (_e) { cd = null; } }
    const rows = Array.isArray(cd) ? (cd as Row[]).filter((x) => Number(x.amount) > 0) : [];
    if (rows.length) rows.forEach((x) => totals.push({ l: clean(x.name) || 'Charges', r: money(x.amount) }));
    else if (Number(order.charge_amount) > 0) totals.push({ l: 'Charges', r: money(order.charge_amount) });
  }
  const counts: { l: string; r: string }[] = [];
  if (d.total_products) counts.push({ l: 'Total products', r: String(items.length) });
  if (d.total_quantity) counts.push({ l: 'Total quantity', r: String(items.reduce((s, i) => s + Number(i.quantity || 0), 0)) });

  const cust = customer && clean(customer.name) && d.show_customer !== false ? customer : null;
  return {
    name: clean(tpl?.business_name) || clean(shop?.name) || 'Receipt',
    address: d.show_address !== false ? clean(shop?.address) : '',
    phone: d.show_phone !== false ? clean(shop?.phone) : '',
    taxPin: clean(tpl?.tax_pin),
    headerText: clean(tpl?.header_text),
    footerText: tpl ? clean(tpl.footer_text) : 'Thank you for shopping with us!',
    logo: d.show_logo !== false ? httpsUrl(tpl?.ereceipt_logo_url) : '',
    format: tpl?.ereceipt_format === 'professional' ? 'professional' : 'standard',
    currency: clean(shop?.currency) || 'KES',
    link,
    meta: { receipt: clean(order.receipt_no), when, cashier: !tpl || tpl.show_cashier_name !== false ? cashier : '' },
    customer: cust ? {
      name: clean(cust.name), phone: clean(cust.phone), email: clean(cust.email),
      address: [cust.address, cust.city].map(clean).filter(Boolean).join(', '),
    } : null,
    lines, totals, counts,
    grand: money(order.total),
    payments: payments.map((pay) => ({
      l: methodName(pay.payment_method), amount: money(pay.amount),
      ref: d.payment_reference !== false ? clean(pay.reference_code) : '',
    })),
    comments: !!d.receipt_comments,
    signature: !!d.customer_signature,
    qrHtml: qr ? qrTableHtml(qr, Math.min(200, Math.max(96, Number(qrCfg?.qr_size) || qrPx))) : '',
    qrUrl: qr ? qrUrl : '',
    qrCaption: qr ? clean(qrCfg?.label_text) : '',
  };
}

// ---------- Email layout ----------
// Table-based with inline styles only, so it renders the same in Gmail, Outlook and Apple Mail.
const INK = '#0f172a';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
const TEAL = '#0f766e';
const SOFT = '#f0fdfa';

function headBlock(P: Parts) {
  const lines = [P.address, P.phone ? `Tel: ${P.phone}` : '', P.taxPin ? `PIN: ${P.taxPin}` : '', P.headerText].filter(Boolean);
  return `
    <div style="font-size:13px;color:${MUTED};">${lines.map((l) => `<div style="margin-top:2px;">${esc(l)}</div>`).join('')}</div>`;
}

function brand(P: Parts, align: 'left' | 'center') {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" ${align === 'center' ? 'align="center"' : ''}><tr>
      ${P.logo ? `<td style="padding-right:10px;vertical-align:middle;"><img src="${esc(P.logo)}" alt="" style="max-height:44px;max-width:120px;display:block;border:0;"></td>` : ''}
      <td style="vertical-align:middle;font-size:18px;font-weight:700;color:${INK};">${esc(P.name)}</td>
    </tr></table>`;
}

function kv(label: string, value: string) {
  return `<tr><td style="padding:7px 0;border-bottom:1px solid ${LINE};color:${MUTED};font-size:13px;">${label}</td>
    <td style="padding:7px 0;border-bottom:1px solid ${LINE};text-align:right;font-weight:700;color:${INK};font-size:13px;">${esc(value)}</td></tr>`;
}

function totalsRows(P: Parts, withGrand: boolean) {
  const r = (l: string, v: string) => `<tr><td style="padding:3px 0;color:${MUTED};font-size:14px;">${l}</td><td style="padding:3px 0;text-align:right;color:${MUTED};font-size:14px;">${v}</td></tr>`;
  return `${P.totals.map((t) => r(esc(t.l), esc(t.r))).join('')}
    ${withGrand ? `<tr><td style="padding:8px 0 0;border-top:1px solid ${LINE};font-size:16px;font-weight:700;color:${INK};">Grand total</td>
      <td style="padding:8px 0 0;border-top:1px solid ${LINE};text-align:right;font-size:16px;font-weight:700;color:${INK};">${P.grand}</td></tr>` : ''}
    ${P.counts.map((t) => r(esc(t.l), esc(t.r))).join('')}`;
}

function tailBlock(P: Parts) {
  return `
    ${P.comments ? `<tr><td style="padding:16px 24px 0;"><div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:${TEAL};">COMMENTS</div><div style="height:44px;border-bottom:1px solid ${LINE};"></div></td></tr>` : ''}
    ${P.signature ? `<tr><td style="padding:26px 24px 0;"><div style="width:60%;border-top:1px solid ${INK};padding-top:3px;font-size:12px;color:${MUTED};">Customer signature</div></td></tr>` : ''}
    ${P.link ? `<tr><td style="padding:20px 24px 0;text-align:center;"><a href="${esc(P.link)}" style="display:inline-block;background:${TEAL};color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:10px 20px;border-radius:8px;">View receipt online</a></td></tr>` : ''}
    ${P.qrHtml ? `<tr><td style="padding:20px 24px 0;text-align:center;">${P.qrHtml}${P.qrCaption ? `<div style="padding-top:6px;font-size:12px;color:${MUTED};">${esc(P.qrCaption)}</div>` : ''}</td></tr>` : ''}
    <tr><td style="padding:20px 24px 24px;text-align:center;font-size:12px;color:${MUTED};white-space:pre-line;">${esc(P.footerText)}</td></tr>`;
}

function standardEmail(P: Parts) {
  const items = P.lines.map((i) => `
        <tr>
          <td style="padding:10px 0;border-top:1px solid ${LINE};vertical-align:top;">
            <div style="font-size:14px;color:${INK};">${esc(i.title)}</div>
            <div style="font-size:12px;color:${MUTED};margin-top:2px;">${i.qty} &times; ${money(i.price)}</div>
            ${i.code ? `<div style="font-size:12px;color:${MUTED};margin-top:2px;">Code: ${esc(i.code)}</div>` : ''}
            ${i.remark ? `<div style="font-size:12px;color:${MUTED};font-style:italic;margin-top:2px;">Remark: ${esc(i.remark)}</div>` : ''}
          </td>
          <td style="padding:10px 0 10px 12px;border-top:1px solid ${LINE};vertical-align:top;text-align:right;font-size:14px;color:${INK};white-space:nowrap;">${money(i.total)}</td>
        </tr>`).join('');
  const charged = P.payments.map((p) => `
        <tr><td style="padding:3px 0;font-size:14px;color:${INK};">Amount charged &middot; ${esc(p.l)}</td>
          <td style="padding:3px 0;text-align:right;font-size:14px;font-weight:700;color:${INK};">${esc(P.currency)} ${p.amount}</td></tr>
        ${p.ref ? `<tr><td colspan="2" style="padding:0 0 3px;font-size:12px;color:${MUTED};">Ref: ${esc(p.ref)}</td></tr>` : ''}`).join('');
  const c = P.customer;
  return `
    <tr><td style="padding:24px 24px 0;">${brand(P, 'left')}${headBlock(P)}</td></tr>
    <tr><td style="padding:16px 24px 0;">
      <div style="font-size:12px;color:${MUTED};">Total (${esc(P.currency)})</div>
      <div style="font-size:32px;font-weight:700;color:${INK};letter-spacing:-.5px;">${P.grand}</div>
    </td></tr>
    <tr><td style="padding:10px 24px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items || `<tr><td style="padding:10px 0;border-top:1px solid ${LINE};font-size:13px;color:${MUTED};">No item details</td></tr>`}</table>
    </td></tr>
    <tr><td style="padding:4px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${totalsRows(P, true)}</table></td></tr>
    ${charged ? `<tr><td style="padding:14px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${SOFT};border-radius:8px;"><tr><td style="padding:10px 12px;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${charged}</table></td></tr></table></td></tr>` : ''}
    <tr><td style="padding:14px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${kv('Receipt no', P.meta.receipt)}
      ${c ? kv('Customer', c.name) + (c.phone ? kv('Phone', c.phone) : '') + (c.address ? kv('Address', c.address) : '') + (c.email ? kv('Email', c.email) : '') : ''}
      ${P.meta.cashier ? kv('Cashier', P.meta.cashier) : ''}
      ${kv('Date', P.meta.when)}
    </table></td></tr>
    ${tailBlock(P)}`;
}

function professionalEmail(P: Parts) {
  const th = (t: string, right = false) => `<th style="background:${TEAL};color:#ffffff;text-align:${right ? 'right' : 'left'};padding:7px 6px;font-size:11px;letter-spacing:.03em;">${t}</th>`;
  const rows = P.lines.map((i) => `
        <tr>
          <td style="padding:8px 6px;border-bottom:1px solid ${LINE};font-size:13px;color:${INK};vertical-align:top;">${esc(i.title)}
            ${i.code ? `<div style="font-size:11px;color:${MUTED};">Code: ${esc(i.code)}</div>` : ''}
            ${i.remark ? `<div style="font-size:11px;color:${MUTED};font-style:italic;">Remark: ${esc(i.remark)}</div>` : ''}</td>
          <td style="padding:8px 6px;border-bottom:1px solid ${LINE};font-size:13px;text-align:right;vertical-align:top;">${i.qty}</td>
          <td style="padding:8px 6px;border-bottom:1px solid ${LINE};font-size:13px;text-align:right;vertical-align:top;">${money(i.price)}</td>
          <td style="padding:8px 6px;border-bottom:1px solid ${LINE};font-size:13px;text-align:right;vertical-align:top;">${money(i.total)}</td>
        </tr>`).join('');
  const c = P.customer;
  const pays = P.payments.map((p) => `<tr><td style="padding:2px 0;font-size:13px;color:${MUTED};">${esc(p.l)}${p.ref ? ` <span style="color:${INK};">(${esc(p.ref)})</span>` : ''}</td><td style="padding:2px 0;text-align:right;font-size:13px;color:${INK};">${p.amount}</td></tr>`).join('');
  return `
    <tr><td style="height:6px;background:${TEAL};border-radius:12px 12px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
    <tr><td style="padding:20px 24px 0;">${brand(P, 'left')}${headBlock(P)}</td></tr>
    <tr><td style="padding:14px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;border-radius:8px;"><tr><td style="padding:10px 12px;font-size:13px;line-height:1.7;color:${MUTED};">
      Receipt no: <b style="color:${INK};">${esc(P.meta.receipt)}</b><br>
      ${P.meta.cashier ? `Cashier: <b style="color:${INK};">${esc(P.meta.cashier)}</b><br>` : ''}
      Date: <b style="color:${INK};">${esc(P.meta.when)}</b></td></tr></table></td></tr>
    ${c ? `<tr><td style="padding:14px 24px 0;"><div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:${TEAL};">INVOICED TO</div>
      <div style="font-size:14px;font-weight:700;color:${INK};margin-top:3px;">${esc(c.name)}</div>
      ${[c.address, c.phone, c.email].filter(Boolean).map((x) => `<div style="font-size:13px;color:${MUTED};">${esc(x)}</div>`).join('')}</td></tr>` : ''}
    <tr><td style="padding:14px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>${th('Item')}${th('Qty', true)}${th('Price', true)}${th('Total', true)}</tr>
      ${rows || `<tr><td colspan="4" style="padding:10px 6px;font-size:13px;color:${MUTED};">No item details</td></tr>`}
    </table></td></tr>
    <tr><td style="padding:8px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${totalsRows(P, false)}</table></td></tr>
    <tr><td style="padding:6px 24px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:2px solid ${TEAL};"><tr>
      <td style="padding:8px 0;font-size:16px;font-weight:700;color:${TEAL};">Grand total (${esc(P.currency)})</td>
      <td style="padding:8px 0;text-align:right;font-size:16px;font-weight:700;color:${TEAL};">${P.grand}</td></tr></table></td></tr>
    ${pays ? `<tr><td style="padding:10px 24px 0;"><div style="font-size:11px;font-weight:700;letter-spacing:.06em;color:${TEAL};margin-bottom:4px;">PAYMENT</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${pays}</table></td></tr>` : ''}
    ${tailBlock(P)}`;
}

function buildEmail(P: Parts) {
  return `<!doctype html>
<html><body style="margin:0;padding:16px;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:12px;">
    ${P.format === 'professional' ? professionalEmail(P) : standardEmail(P)}
  </table>
</body></html>`;
}

// Plain-text version (improves deliverability and covers clients that block HTML)
function buildText(P: Parts) {
  const L: string[] = [P.name];
  if (P.address) L.push(P.address);
  if (P.phone) L.push(`Tel: ${P.phone}`);
  if (P.taxPin) L.push(`PIN: ${P.taxPin}`);
  if (P.headerText) L.push(P.headerText);
  L.push('', `Receipt: ${P.meta.receipt}`, `Date: ${P.meta.when}`);
  if (P.meta.cashier) L.push(`Served by: ${P.meta.cashier}`);
  const c = P.customer;
  if (c) {
    L.push('', `Customer: ${c.name}`);
    if (c.phone) L.push(`Phone: ${c.phone}`);
    if (c.email) L.push(`Email: ${c.email}`);
    if (c.address) L.push(`Address: ${c.address}`);
  }
  L.push('');
  for (const i of P.lines) {
    L.push(i.title);
    if (i.code) L.push(`  Code: ${i.code}`);
    if (i.remark) L.push(`  Remark: ${i.remark}`);
    L.push(`  ${i.qty} x ${money(i.price)} = ${money(i.total)}`);
  }
  L.push('');
  for (const t of P.totals) L.push(`${t.l}: ${t.r}`);
  L.push(`TOTAL (${P.currency}): ${P.grand}`);
  for (const t of P.counts) L.push(`${t.l}: ${t.r}`);
  if (P.payments.length) {
    L.push('');
    for (const p of P.payments) L.push(`${p.l}${p.ref ? ` (${p.ref})` : ''}: ${p.amount}`);
  }
  if (P.link) L.push('', `View online: ${P.link}`);
  if (P.qrUrl) L.push('', `${P.qrCaption || 'Verify'}: ${P.qrUrl}`);
  if (P.footerText) L.push('', P.footerText);
  return L.join('\n');
}

// ---------- PDF copy (monospaced receipt on a receipt-sized page, no libraries; same look as the POS app's PDF) ----------
const COLS = 36;
const lr = (l: string, r: string) => {
  const gap = Math.max(1, COLS - l.length - r.length);
  return l.slice(0, Math.max(0, COLS - r.length - 1)) + ' '.repeat(gap) + r;
};
const centre = (s: string) => ' '.repeat(Math.max(0, Math.floor((COLS - s.length) / 2))) + s;
const wrapCols = (s: string) => {
  const out: string[] = [];
  let t = clean(s);
  while (t.length > COLS) { out.push(t.slice(0, COLS)); t = t.slice(COLS); }
  out.push(t);
  return out;
};

function pdfLines(P: Parts): string[] {
  const rule = '-'.repeat(COLS);
  const L: string[] = [];
  wrapCols(P.name).forEach((l) => L.push(centre(l.trim())));
  if (P.address) wrapCols(P.address).forEach((l) => L.push(centre(l.trim())));
  if (P.phone) L.push(centre(`Tel: ${P.phone}`).slice(0, COLS));
  if (P.taxPin) L.push(centre(`PIN: ${P.taxPin}`).slice(0, COLS));
  if (P.headerText) wrapCols(P.headerText).forEach((l) => L.push(centre(l.trim())));
  L.push(rule, lr('Receipt', P.meta.receipt), lr('Date', P.meta.when));
  if (P.meta.cashier) L.push(lr('Served by', P.meta.cashier));
  const c = P.customer;
  if (c) {
    wrapCols(`Customer: ${c.name}`).forEach((l) => L.push(l));
    if (c.phone) L.push(lr('Phone', c.phone));
    if (c.address) wrapCols(`Address: ${c.address}`).forEach((l) => L.push(l));
    if (c.email) wrapCols(`Email: ${c.email}`).forEach((l) => L.push(l));
  }
  L.push(rule);
  for (const i of P.lines) {
    wrapCols(i.title).forEach((l) => L.push(l));
    if (i.code) L.push(`Code: ${i.code}`);
    if (i.remark) wrapCols(`Remark: ${i.remark}`).forEach((l) => L.push(l));
    L.push(lr(`${i.qty} x ${money(i.price)}`, money(i.total)));
  }
  L.push(rule);
  for (const t of P.totals) L.push(lr(t.l, t.r));
  L.push(lr(`TOTAL (${P.currency})`, P.grand));
  if (P.counts.length) { L.push(rule); for (const t of P.counts) L.push(lr(t.l, t.r)); }
  L.push(rule);
  for (const p of P.payments) { L.push(lr(p.l, p.amount)); if (p.ref) L.push(`Ref: ${p.ref}`); }
  if (P.comments) L.push(rule, 'Comments:', '', '');
  if (P.signature) L.push('', '', '-'.repeat(24), 'Customer signature');
  if (P.qrUrl) { L.push(rule); wrapCols(`${P.qrCaption || 'Verify'}: ${P.qrUrl}`).forEach((l) => L.push(l)); }
  if (P.footerText) { L.push(rule); wrapCols(P.footerText).forEach((l) => L.push(centre(l.trim()))); }
  return L;
}

function buildPdfBase64(lines: string[]): string {
  const W = 226.8, M = 12, LEAD = 12, SIZE = 9;
  const H = Math.max(220, M * 2 + lines.length * LEAD + SIZE);
  const pe = (s: string) => s.replace(/[^\x20-\x7E]/g, '?').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const content = `BT /F1 ${SIZE} Tf ${LEAD} TL ${M} ${(H - M - SIZE).toFixed(2)} Td\n${lines.map((l) => `(${pe(l)}) Tj T*`).join('\n')}\nET`;
  const objs = [
    '',
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H.toFixed(2)}] /Contents 5 0 R /Resources << /Font << /F1 4 0 R >> >> >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let i = 1; i <= 5; i++) { offsets[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = out.length;
  out += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return btoa(out);                 // every character is plain ASCII (the page text is filtered above)
}

// ---------- Handler ----------
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
  if (req.method !== 'POST') return reply(req, { error: 'Method not allowed' }, 405);
  if (!originOk(req.headers.get('Origin') ?? '')) return reply(req, { error: 'Origin not allowed' }, 403);
  if (!BREVO_API_KEY || !SENDER_EMAIL) return reply(req, { error: 'Email is not configured on the server yet.' }, 500);

  try {
    const auth = req.headers.get('Authorization') ?? '';
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: auth } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: userData } = await userClient.auth.getUser();
    if (!userData?.user) return reply(req, { error: 'Please sign in again.' }, 401);

    const body = await req.json().catch(() => ({}));
    const orderId = String(body.order_id ?? '');
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return reply(req, { error: 'Invalid receipt.' }, 400);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return reply(req, { error: 'Enter a valid email address.' }, 400);

    // RLS decides whether this user may see the order
    const { data: order } = await userClient.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (!order) return reply(req, { error: 'Receipt not found. If this sale was made offline, try again after it syncs.' }, 404);

    // The Email add-on can be switched off for a business by the developers. If the function is not there yet (SQL not run), email keeps working.
    {
      const { data: addons, error: addonErr } = await userClient.rpc('shop_addons', { p_shop: order.shop_id });
      if (!addonErr && addons && addons.email === false) return reply(req, { error: 'Email is not enabled for this business.' }, 403);
    }

    const [{ data: items }, { data: payments }] = await Promise.all([
      userClient.from('order_items').select('*').eq('order_id', orderId),
      userClient.from('payments').select('*').eq('order_id', orderId),
    ]);

    // Shop, design, customer and cashier name are read with the service role, but ONLY by the ids stored on an order this
    // user is already allowed to see, and only the fields the receipt shows. Each lookup falls back to the user's own
    // permissions and can never block the email: a missing customer or cashier simply leaves that block out.
    const admin = SERVICE_KEY
      ? createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
      : null;

    const lookup = async (table: string, cols: string, col: string, id: unknown): Promise<Row | null> => {
      if (!id) return null;
      try {
        if (admin) {
          const { data } = await admin.from(table).select(cols).eq(col, id).maybeSingle();
          if (data) return data as Row;
        }
        const { data } = await userClient.from(table).select(cols).eq(col, id).maybeSingle();
        return (data as Row) ?? null;
      } catch (e) {
        console.error(`send-receipt: ${table} lookup failed`, e);
        return null;
      }
    };

    const [shop, tpl, customer, cashierProfile, storeSettings] = await Promise.all([
      lookup('shops', 'name, address, phone, currency', 'id', order.shop_id),
      lookup('receipt_templates', '*', 'shop_id', order.shop_id),     // null until the shop designs its receipt
      lookup('customers', 'name, phone, email, address, city', 'id', order.customer_id),
      lookup('profiles', 'full_name', 'id', order.cashier_id),
      lookup('store_settings', 'qr_receipt_config', 'shop_id', order.shop_id),   // null until the shop sets it
    ]);

    // product codes, only when the design prints them
    const skus = new Map<string, string>();
    if ((tpl?.design as Row | undefined)?.product_code) {
      const ids = [...new Set((items ?? []).map((i: Row) => i.product_id).filter(Boolean))];
      if (ids.length) {
        try {
          const { data: prods } = await (admin ?? userClient).from('products').select('id, sku').in('id', ids);
          (prods ?? []).forEach((p: Row) => skus.set(String(p.id), clean(p.sku)));
        } catch (e) {
          console.error('send-receipt: product codes lookup failed', e);
        }
      }
    }

    const when = new Date(order.created_at).toLocaleString('en-GB', {
      dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi',
    });
    const link = RECEIPT_PAGE_URL ? `${RECEIPT_PAGE_URL}?o=${encodeURIComponent(orderId)}` : '';
    const P = buildParts({
      shop, tpl, order, customer, when, link, skus,
      qrCfg: (storeSettings?.qr_receipt_config as Row | undefined) ?? null,
      cashier: clean(cashierProfile?.full_name),
      items: items ?? [],
      payments: payments ?? [],
    });
    const shopName = clean(tpl?.business_name) || shop?.name || '';

    const mail: Row = {
      sender: { name: shopName || SENDER_NAME, email: SENDER_EMAIL },
      to: [{ email }],
      subject: `Your receipt from ${shopName || 'our store'} (${order.receipt_no})`,
      htmlContent: buildEmail(P),
      textContent: buildText(P),
    };
    if (tpl?.ereceipt_attach_pdf) {
      try {
        const safeNo = clean(order.receipt_no).replace(/[^\w.-]+/g, '_') || 'receipt';
        mail.attachment = [{ name: `receipt-${safeNo}.pdf`, content: buildPdfBase64(pdfLines(P)) }];
      } catch (e) {
        console.error('send-receipt: pdf failed, sending without it', e);   // never block the email
      }
    }

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(mail),
    });
    if (!res.ok) {
      console.error('Brevo error', res.status, await res.text());
      return reply(req, { error: 'The email could not be sent. Please try again.' }, 502);
    }
    return reply(req, { ok: true });
  } catch (err) {
    console.error('send-receipt', err);
    return reply(req, { error: 'Something went wrong. Please try again.' }, 500);
  }
});
