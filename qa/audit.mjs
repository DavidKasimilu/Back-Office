// QuickSell back office: static QA audit.  Run from the project root:  node qa/audit.mjs
// Exits with code 1 if a hard check fails, so it can also run in CI.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, extname, dirname, normalize } from 'node:path';

const walk = (d, out = []) => {
  for (const f of readdirSync(d)) {
    if (f === 'node_modules' || f === '.git' || f === 'vendor') continue;
    const p = join(d, f);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
};
const all = walk('.');
const js = all.filter((f) => f.startsWith('js') && extname(f) === '.js');
const css = all.filter((f) => f.startsWith('css') && extname(f) === '.css');
const read = (f) => readFileSync(f, 'utf8');
const jsSrc = js.map(read).join('\n') + read('index.html');
const cssSrc = css.map(read).join('\n');
let failed = 0;
const row = (ok, name, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };
const info = (name, detail) => console.log(`INFO  ${name}  - ${detail}`);

// 1. line endings
const crlf = all.filter((f) => /\.(js|css|html|md|json|webmanifest)$/.test(f) && read(f).includes('\r'));
row(crlf.length === 0, 'All text files use LF', crlf.join(', '));

// 2. icon library pinned, not "latest"
row(!/lucide@latest/.test(jsSrc), 'Lucide is not loaded from @latest');

// 3. broken relative imports
const broken = [];
for (const f of js) for (const m of read(f).matchAll(/(?:from\s*|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g)) {
  if (!existsSync(normalize(join(dirname(f), m[1])))) broken.push(`${f} -> ${m[1]}`);
}
row(broken.length === 0, 'No missing module imports', broken.join('; '));

// 4. CSS variables used but never defined (these silently render as transparent / default)
const defined = new Set([...(cssSrc + jsSrc).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
const undef = [...new Set([...(cssSrc + jsSrc).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))].filter((v) => !defined.has(v));
row(undef.length === 0, 'No undefined CSS variables', undef.join(', '));

// 5. CSS classes that no JS/HTML mentions (dead CSS candidates)
const classes = new Set([...cssSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/url\([^)]*\)|"[^"]*"|'[^']*'|\d+\.\d+/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]));
const dead = [...classes].filter((c) => !jsSrc.includes(c));
row(dead.length === 0, 'No dead CSS classes', dead.join(' '));

// 6. raw colours outside tokens.css (dark-mode killers). Print/export windows and charts are allowed.
const allowed = ['Exporter.js', 'DocPage.js', 'PrinterDriver.js', 'BarcodeGenerator.js', 'PieChart.js', 'theme.js'];
const raw = [];
for (const f of [...js, ...css.filter((c) => !c.endsWith('tokens.css'))]) {
  if (allowed.some((a) => f.endsWith(a))) continue;
  const n = (read(f).match(/#[0-9a-fA-F]{3,8}\b/g) || []).length;
  if (n) raw.push(`${f}:${n}`);
}
info('Raw hex colours outside tokens (review each, dark mode may break)', raw.length ? raw.join(', ') : 'none');

// 7. inline style attributes in JS (should trend down)
const inline = js.map((f) => [f, (read(f).match(/style="/g) || []).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1]);
info('Inline style="" attributes in JS', `${inline.reduce((s, [, n]) => s + n, 0)} total; top: ${inline.slice(0, 5).map(([f, n]) => f.replace('js/', '') + ':' + n).join(', ')}`);

// 8. breakpoints must come from the scale
const scale = new Set(['480px', '640px', '768px', '1024px', '1023.98px']);
const bad = [...new Set([...cssSrc.matchAll(/@media\s*\((?:max|min)-width:\s*([\d.]+px)\)/g)].map((m) => m[1]))].filter((b) => !scale.has(b));
row(bad.length === 0, 'Media queries use the breakpoint scale', bad.join(', '));

// 9. !important count (utilities only)
info('!important declarations', String((cssSrc.match(/!important/g) || []).length));

// 10. every nav link has a route
const nav = read('js/nav.js'), router = read('js/router.js');
const hrefs = [...new Set([...nav.matchAll(/href:\s*'(#[^'?]+)/g)].map((m) => m[1]))];
const routes = new Set([...router.matchAll(/'(#[a-z0-9-]+)'\s*:\s*\{/g)].map((m) => m[1]));
row(hrefs.every((h) => routes.has(h)), 'Every nav link has a route', hrefs.filter((h) => !routes.has(h)).join(', '));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll hard checks passed');
process.exit(failed ? 1 : 0);
