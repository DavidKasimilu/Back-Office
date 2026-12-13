// send-receipt: emails a receipt using the shop's "Design receipt" settings (e-receipt logo, Standard or
// Professional format, header, footer, option toggles, optional PDF attachment).
// Body: { order_id, email }.  Env: BREVO_API_KEY, BREVO_SENDER_EMAIL, BREVO_SENDER_NAME,
// RECEIPT_PAGE_URL (public receipt.html address, optional), ALLOWED_ORIGINS (comma list, optional).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const METHODS: Record<string, string> = { cash: 'Cash', mpesa: 'Mobile Money', card: 'Card' };
const nl = (s: string) => esc(s).replace(/\r?\n/g, '<br>');
const ALLOWED = (Deno.env.get('ALLOWED_ORIGINS') || '*').split(',').map((s) => s.trim());

function cors(req: Request) {
  const o = req.headers.get('origin') || '';
  const allow = ALLOWED.includes('*') ? '*' : (ALLOWED.includes(o) ? o : ALLOWED[0]);
  return { 'Access-Control-Allow-Origin': allow, 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Vary': 'Origin' };
}
const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors(req), 'Content-Type': 'application/json' } });

type Ctx = {
  shop: any; order: any; items: any[]; payments: any[]; customer: any; cashier: string; t: any; link: string; money: (n: unknown) => string; when: string;
};

const DEFAULT_T = {
  e_logo_url: '', logo_url: '', header_text: '', print_header: true, footer_text: '', e_receipt_format: 'standard', attach_pdf: false,
  print_product_code: false, print_product_name: true, print_line_number: false, print_total_products: false, print_total_quantity: false,
  print_card_details: false, receipt_comments: false, customer_signature: false, print_gross_total: false, hide_included_tax: false,
};

function lineName(i: any, n: number, t: any) {
  const p: string[] = [];
  if (t.print_line_number) p.push(`${n}.`);
  if (t.print_product_code && (i.product_code || i.sku)) p.push(`[${i.product_code || i.sku}]`);
  if (t.print_product_name || !p.length) p.push(i.product_name || 'Item');
  return p.join(' ');
}

function totalsRows(c: Ctx) {
  const { order: o, t, items } = c;
  const rows: [string, string, boolean?][] = [];
  if (t.print_total_products) rows.push(['Total products', String(items.length)]);
  if (t.print_total_quantity) rows.push(['Total quantity', String(items.reduce((a, i) => a + Number(i.quantity || 0), 0))]);
  if (t.print_gross_total) rows.push(['Gross total', c.money(o.subtotal)]);
  rows.push(['Sub total', c.money(o.subtotal)]);
  if (Number(o.discount_amount)) rows.push(['Discount', '-' + c.money(o.discount_amount)]);
  if (Number(o.tax_amount) && !t.hide_included_tax) rows.push(['Tax', c.money(o.tax_amount)]);
  rows.push(['Grand total', c.money(o.total), true]);
  return rows;
}

const kv = (l: string, r: string, bold = false) =>
  `<tr><td style="padding:3px 0;color:#374151;${bold ? 'font-weight:700;' : ''}">${esc(l)}</td><td align="right" style="padding:3px 0;${bold ? 'font-weight:700;' : ''}">${esc(r)}</td></tr>`;

function extras(c: Ctx) {
  const t = c.t;
  let h = '';
  if (t.receipt_comments) h += `<p style="margin:16px 0 0;font-size:12px;color:#6b7280">Comments: ______________________________</p>`;
  if (t.customer_signature) h += `<p style="margin:28px 0 0;border-top:1px solid #111;padding-top:4px;font-size:12px;color:#6b7280;width:200px">Customer signature</p>`;
  return h;
}

function footerHtml(c: Ctx) {
  const f = c.t.footer_text || 'Thank you for shopping with us!';
  return `${c.link ? `<p style="text-align:center;margin:18px 0 6px"><a href="${esc(c.link)}" style="color:#0f766e;font-size:13px">View receipt online</a></p>` : ''}
  <p style="text-align:center;margin:6px 0 0;font-size:13px;color:#6b7280">${nl(f)}</p>`;
}

function itemsRows(c: Ctx, withPrice: boolean) {
  return c.items.map((i, idx) => `<tr>
    <td style="padding:6px 0;border-bottom:1px solid #eef2f4">${esc(lineName(i, idx + 1, c.t))}${i.remark ? `<div style="font-size:12px;color:#6b7280;font-style:italic">Remark: ${esc(i.remark)}</div>` : ''}</td>
    <td align="right" style="padding:6px 8px;border-bottom:1px solid #eef2f4">${Number(i.quantity)}</td>
    ${withPrice ? `<td align="right" style="padding:6px 8px;border-bottom:1px solid #eef2f4">${c.money(i.unit_price)}</td>` : ''}
    <td align="right" style="padding:6px 0;border-bottom:1px solid #eef2f4">${c.money(i.total ?? Number(i.quantity) * Number(i.unit_price))}</td></tr>`).join('');
}

function payRows(c: Ctx) {
  return c.payments.map((p) => {
    const m = METHODS[p.payment_method] || String(p.payment_method || '').toUpperCase();
    const ref = p.reference_code && (p.payment_method !== 'card' || c.t.print_card_details) ? ` (${p.reference_code})` : '';
    return kv(m + ref, c.money(p.amount));
  }).join('');
}

function headerBlock(c: Ctx) {
  return c.t.print_header && c.t.header_text ? `<p style="text-align:center;margin:6px 0 0;font-size:13px;color:#6b7280">${nl(c.t.header_text)}</p>` : '';
}

function standardEmail(c: Ctx) {
  const logo = c.t.e_logo_url || c.t.logo_url;
  const cust = c.customer?.name ? `<tr><td style="padding:3px 0;color:#374151">Customer</td><td align="right">${esc(c.customer.name)}</td></tr>` : '';
  return `<div style="background:#f3f5f7;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#111">
  <table role="presentation" width="100%" style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:28px"><tr><td>
    <div style="text-align:center">${logo ? `<img src="${esc(logo)}" alt="" style="max-width:140px;max-height:80px;margin-bottom:8px">` : ''}
      <div style="font-weight:700;font-size:18px">${esc(c.shop?.name || 'Receipt')}</div></div>
    ${headerBlock(c)}
    <p style="text-align:center;margin:18px 0 0;color:#6b7280;font-size:13px">Total (${esc(c.shop?.currency || '')})</p>
    <p style="text-align:center;margin:0 0 16px;font-size:36px;font-weight:700">${c.money(c.order.total)}</p>
    <table width="100%" style="font-size:14px;border-collapse:collapse">${itemsRows(c, false)}</table>
    <table width="100%" style="font-size:14px;margin-top:10px">${totalsRows(c).map(([l, r, b]) => kv(l, r, b)).join('')}</table>
    <table width="100%" style="font-size:14px;margin-top:6px"><tr><td style="color:#6b7280;padding-top:8px">Amount charged</td></tr>${payRows(c)}</table>
    <table width="100%" style="font-size:13px;background:#f3f5f7;border-radius:8px;margin-top:16px;padding:10px"><tr><td style="padding:10px">
      <table width="100%" style="font-size:13px">${kv('Receipt No', String(c.order.receipt_no))}${cust}${kv('Cashier', c.cashier || '-')}${kv('Date', c.when)}</table></td></tr></table>
    ${extras(c)}${footerHtml(c)}
  </td></tr></table></div>`;
}

function professionalEmail(c: Ctx) {
  const logo = c.t.e_logo_url || c.t.logo_url;
  const cu = c.customer;
  const addr = [cu?.address, cu?.city].filter(Boolean).join(', ');
  return `<div style="background:#f3f5f7;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#111">
  <table role="presentation" width="100%" style="max-width:600px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden"><tr><td style="background:#0f766e;color:#fff;padding:18px 24px">
    ${logo ? `<img src="${esc(logo)}" alt="" style="max-height:44px;vertical-align:middle;margin-right:10px;background:#fff;border-radius:6px;padding:2px">` : ''}
    <span style="font-size:18px;font-weight:700;vertical-align:middle">${esc(c.shop?.name || 'Invoice')}</span></td></tr>
  <tr><td style="padding:24px">
    ${headerBlock(c)}
    <table width="100%" style="font-size:13px;margin:12px 0 18px"><tr>
      <td valign="top"><b style="color:#0f766e">INVOICED TO</b><br>${esc(cu?.name || 'Walk-in customer')}${cu?.phone ? `<br>${esc(cu.phone)}` : ''}${addr ? `<br>${esc(addr)}` : ''}${cu?.email ? `<br>${esc(cu.email)}` : ''}</td>
      <td valign="top" align="right"><b style="color:#0f766e">RECEIPT</b><br>#${esc(c.order.receipt_no)}<br>${esc(c.when)}<br>Cashier: ${esc(c.cashier || '-')}</td></tr></table>
    <table width="100%" style="font-size:14px;border-collapse:collapse"><thead><tr style="background:#f3f5f7;text-align:left">
      <th style="padding:8px 0 8px 6px">Item</th><th align="right" style="padding:8px">Qty</th><th align="right" style="padding:8px">Price</th><th align="right" style="padding:8px 6px 8px 0">Total</th></tr></thead>
      <tbody>${itemsRows(c, true)}</tbody></table>
    <table width="100%" style="font-size:14px;margin-top:12px">${totalsRows(c).map(([l, r, b]) => kv(l, r, b)).join('')}</table>
    <table width="100%" style="font-size:14px;margin-top:8px;border-top:1px solid #eef2f4">${payRows(c)}</table>
    ${extras(c)}${footerHtml(c)}
  </td></tr></table></div>`;
}

function buildText(c: Ctx) {
  const L = [c.shop?.name || 'Receipt'];
  if (c.t.print_header && c.t.header_text) L.push(c.t.header_text);
  L.push(`Receipt ${c.order.receipt_no}`, c.when, '');
  c.items.forEach((i, idx) => L.push(`${lineName(i, idx + 1, c.t)}  ${Number(i.quantity)} x ${c.money(i.unit_price)} = ${c.money(i.total)}`));
  L.push('');
  totalsRows(c).forEach(([l, r]) => L.push(`${l}: ${r}`));
  if (c.link) L.push('', c.link);
  L.push('', c.t.footer_text || 'Thank you for shopping with us!');
  return L.join('\n');
}

// tiny text PDF (monospace, receipt sized page) for "Attach with PDF"
function buildPdf(c: Ctx): Uint8Array {
  const COLS = 40;
  const lr = (l: string, r: string) => l.slice(0, Math.max(0, COLS - r.length - 1)).padEnd(COLS - r.length) + r;
  const ctr = (s: string) => ' '.repeat(Math.max(0, Math.floor((COLS - s.length) / 2))) + s;
  const rule = '-'.repeat(COLS);
  const L: string[] = [ctr(c.shop?.name || 'Receipt')];
  if (c.t.print_header && c.t.header_text) String(c.t.header_text).split(/\r?\n/).forEach((l) => L.push(ctr(l)));
  L.push(rule, lr('Receipt', String(c.order.receipt_no)), lr('Date', c.when), lr('Cashier', c.cashier || '-'), rule);
  c.items.forEach((i, idx) => { L.push(lineName(i, idx + 1, c.t)); L.push(lr(`  ${Number(i.quantity)} x ${c.money(i.unit_price)}`, c.money(i.total))); });
  L.push(rule);
  totalsRows(c).forEach(([l, r]) => L.push(lr(l, r)));
  L.push(rule);
  c.payments.forEach((p) => L.push(lr(METHODS[p.payment_method] || String(p.payment_method), c.money(p.amount))));
  if (c.t.receipt_comments) L.push('', 'Comments:', '', '_'.repeat(COLS));
  if (c.t.customer_signature) L.push('', '', '_'.repeat(COLS), ctr('Customer signature'));
  L.push(rule, ...String(c.t.footer_text || 'Thank you for shopping with us!').split(/\r?\n/).map(ctr));
  const clean = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').replace(/([\\()])/g, '\\$1');
  const lh = 12, H = Math.max(200, L.length * lh + 40), W = 260;
  const content = `BT /F1 9 Tf ${lh} TL 12 ${H - 24} Td ${L.map((l) => `(${clean(l)}) '`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
  ];
  let out = '%PDF-1.4\n'; const off: number[] = [];
  objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return new TextEncoder().encode(out);
}
const b64 = (u: Uint8Array) => { let s = ''; u.forEach((b) => (s += String.fromCharCode(b))); return btoa(s); };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  try {
    const auth = req.headers.get('Authorization') || '';
    const { order_id, email } = await req.json();
    if (!order_id || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim())) return json(req, { error: 'A valid order and email are required.' }, 400);

    const url = Deno.env.get('SUPABASE_URL')!;
    const user = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } });
    const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: order, error: oe } = await user.from('orders').select('*').eq('id', order_id).maybeSingle();   // RLS: only the user's own business
    if (oe || !order) return json(req, { error: 'Receipt not found.' }, 404);
    const [items, pays, shop, cust, cashier, tpl] = await Promise.all([
      user.from('order_items').select('*').eq('order_id', order_id),
      user.from('payments').select('*').eq('order_id', order_id),
      admin.from('shops').select('name,address,phone,currency').eq('id', order.shop_id).maybeSingle(),
      order.customer_id ? admin.from('customers').select('name,phone,email,address,city').eq('id', order.customer_id).maybeSingle() : Promise.resolve({ data: null }),
      order.cashier_id ? admin.from('profiles').select('full_name').eq('id', order.cashier_id).maybeSingle() : Promise.resolve({ data: null }),
      admin.from('receipt_templates').select('*').eq('shop_id', order.shop_id).maybeSingle(),
    ]);
    const t: any = { ...DEFAULT_T };
    if (tpl.data) Object.keys(DEFAULT_T).forEach((k) => { const v = (tpl.data as any)[k]; if (v !== null && v !== undefined) t[k] = v; });

    const nf = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const page = Deno.env.get('RECEIPT_PAGE_URL') || '';
    const c: Ctx = {
      shop: shop.data, order, items: items.data || [], payments: pays.data || [], customer: cust.data, cashier: (cashier.data as any)?.full_name || '', t,
      link: page ? `${page}${page.includes('?') ? '&' : '?'}o=${encodeURIComponent(order_id)}` : '', money: (n) => nf.format(Number(n || 0)),
      when: new Date(order.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }),
    };
    const html = t.e_receipt_format === 'professional' ? professionalEmail(c) : standardEmail(c);

    const payload: any = {
      sender: { email: Deno.env.get('BREVO_SENDER_EMAIL'), name: Deno.env.get('BREVO_SENDER_NAME') || c.shop?.name || 'Receipts' },
      to: [{ email: String(email).trim() }],
      subject: `Your receipt from ${c.shop?.name || 'us'} (#${order.receipt_no})`,
      htmlContent: html, textContent: buildText(c),
    };
    if (t.attach_pdf) payload.attachment = [{ name: `Receipt-${order.receipt_no}.pdf`, content: b64(buildPdf(c)) }];

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST', headers: { 'api-key': Deno.env.get('BREVO_API_KEY')!, 'Content-Type': 'application/json', accept: 'application/json' }, body: JSON.stringify(payload),
    });
    if (!res.ok) return json(req, { error: 'The email service refused the message.', detail: await res.text() }, 502);
    return json(req, { ok: true });
  } catch (e) {
    return json(req, { error: (e as Error).message || 'Unexpected error' }, 500);
  }
});
