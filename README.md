# QuickSell POS | Backoffice Portal

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Version](https://img.shields.io/badge/version-1.0.0-teal.svg)
![Platform](https://img.shields.io/badge/platform-Web%20%7C%20Mobile%20%7C%20Desktop-informational.svg)

**QuickSell POS Backoffice Portal** is a modern, responsive web application designed for point-of-sale management, inventory tracking, multi-branch control, employee monitoring, and real-time transaction analytics. 

Built around a grouped, collapsible side navigation (icon rail with flyouts on desktop, full drawer on phones), one page title per view, a single account menu, and a Light / Dark / System theme.

---

## 📸 Key Features

- **Grouped Navigation:** Collapsible sidebar with one Reports group, role-aware (people only see pages their rights allow).
- **Light / Dark / System Theme:** Semantic design tokens in `css/tokens.css`, applied before first paint so there is no flash.
- **Real-Time Data Synchronization:** Instant updates for stock levels, sales orders, and receipts powered by Supabase WebSockets.
- **Cashier Register (POS):** Fast-checkout cashier portal supporting barcoding, custom discount application, and customer receipt generation.
- **Inventory & Stock Management:** Complete tracking of available inventory, Stock Adjustments (SA), Purchase Orders (PO), and Goods Received Notes (GRN).
- **Analytics & KPI Dashboard:** Visual breakdown of Gross Sales, Net Sales, COGS, Gross Profit, and historical date filters (Today, Yesterday, Last 7 Days).
- **Multi-Role Security:** Granular access permissions for Store Owners, Managers, and Cashiers.
- **Multi-Currency & Regionalization:** Native support for KES, TZS, UGS, USD, localized date/time formatting, and multi-language setups.

---

## 🛠️ Tech Stack

- **Frontend:** HTML5, Modern CSS3 (CSS Variables, Flexbox/Grid), Vanilla JavaScript (ES Modules)
- **Icons:** [Lucide Icons](https://lucide.dev/)
- **Typography:** [Inter (Google Fonts)](https://fonts.google.com/specimen/Inter)
- **Backend & Database:** [Supabase](https://supabase.com/) (PostgreSQL, Realtime WebSockets, Authentication)

---

## 📂 Project Structure

```text
QuickSellPOS/
├── index.html              # Single-page app entry point (applies the saved theme before first paint)
├── css/
│   ├── tokens.css          # Design tokens: colours (light + dark), spacing, radius, type, breakpoint scale
│   ├── layout.css          # App shell: navigation, top bar, responsive rules
│   └── components.css      # Buttons, tables, cards, forms, states
├── js/
│   ├── app.js / auth.js / router.js / state.js / theme.js / nav.js / supabaseClient.js
│   ├── components/         # Reusable UI (Modal, Toast, DataTable, States, DocPage, ...)
│   └── views/              # One file per page (settings/ holds the Settings panes)
├── assets/
│   ├── vendor/             # Pinned third-party scripts (Lucide 1.82.0, self-hosted)
│   └── favicon/, logo.png
├── gateway/                # Cloudflare Worker reference (Supabase proxy)
├── qa/audit.mjs            # Static QA: node qa/audit.mjs
└── README.md
```

### Quality checks

Run `node qa/audit.mjs` before every release. It fails on CRLF line endings, `@latest` CDN scripts,
missing imports, undefined CSS variables, dead CSS classes, off-scale breakpoints and nav links without a route.
Rules of thumb: no raw hex colours or new inline `style=""` in views (use tokens and classes), and
use only the breakpoints listed at the top of `css/tokens.css`.

---

## 🚀 Getting Started

### Prerequisites

- A modern web browser (Chrome, Safari, Brave, Edge, Firefox).
- A local web server environment (e.g., VS Code *Live Server*, `http-server`, or Nginx).

### Installation & Setup

1. **Clone or Download the Repository:**
   ```bash
   git clone https://github.com/davidkasimilu/QuickSellPOS.git
   cd QuickSellPOS
   ```

2. **Configure Supabase Credentials:**
   Ensure your Supabase project URL and API key are configured in `js/supabaseClient.js`:
   ```javascript
   import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

   const SUPABASE_URL = 'YOUR_SUPABASE_PROJECT_URL';
   const SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY';

   export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
   ```

3. **Launch the Portal:**
   Run a local development server or open `index.html` via your local web server.

---

## 📱 Mobile & Desktop Navigation

The interface adapts dynamically across screen widths:
- **Desktop View:** The side navigation rail stays sticky on the left margin, giving maximum horizontal space to data tables and sales analytics.
- **Mobile View ($< 768\text{px}$):** The side navigation adapts cleanly, sliding over smoothly or displaying flyout submenus directly adjacent to the active menu icon without obscuring main content views.

---

## 📄 License

Distributed under the MIT License. See `LICENSE` for more information.

---

## 👨‍💻 Author & Support

Developed and maintained by **David Kasimilu**.

For inquiries, support, or bug reporting, feel free to open an issue or reach out directly.

## UI patterns (use these instead of inline styles)

| Need | Use |
|---|---|
| Page title | Set by the router in the top bar. Do **not** add an `<h3>` title inside a view. |
| Counts + actions row | `<div class="page-bar"><div class="page-bar-meta">…</div><div class="page-bar-actions">…</div></div>` - at most one `btn-primary` |
| Buttons | `btn btn-primary` / `btn btn-outline` / `btn btn-danger` (+ `btn-sm`). Icons in buttons need no inline size. |
| Loading / empty / error | `loadingState()`, `emptyState({icon,title,text})`, `errorState(msg)` from `components/States.js` |
| Confirmation | `if (!(await confirmDialog({ title, message, confirmLabel, danger }))) return;` from `components/Confirm.js` |
| Dialogs | `Modal.open({ title, content, onSubmit, onClose })` (Esc / outside-click / X all close it) |
| Forms in dialogs | `.form-grid` (2 columns, `.span-2` for full width). Submit button: `btn btn-primary btn-block mt-2`. Use `.form-actions` only for footers with several buttons (e.g. confirmations). |
| Money actions | Say what happens: **Record payment**, **Record customer payment**. Titles match the button. |
| Document pages (PO, GRN, PRN, SA, TOG, counts) | Styles live in `css/components.css` under "Document pages" (`.doc-head`, `.doc-card`, `.doc-lines`, `.doc-footer`...). `ensureDocStyles()` in `DocPage.js` is a no-op kept for old callers. |
| Report pages with several views | One page, several `.tab`s, each route picks its default tab by the route hash (4th argument of `mount`). Actions for the selected tab go in `.tabs-actions`. |
| Layout helpers | `.row`, `.row-sm`, `.row-center`, `.row-between`, `.stack`, `.grow`, `.table-wrap`, `.tabs`, `.text-muted`, `.text-right` |
| Colours / spacing | Only the variables in `css/tokens.css`. Never raw hex. |
| Filter one list (All / Products / Categories) | `<div class="segmented"><button class="seg active">…</button></div>` in `.page-bar-meta` - filters are not actions |
| Sub-pages of one page | `<div class="tabs"><button class="tab active">…</button></div>` |
| Search in a list | `<input type="search" class="page-search">` in `.page-bar-meta` |
| Counts | `plural(n, 'item')` from `components/plural.js` ("1 item", "3 items") |
| Wording | Sentence case. Records (product, customer): **Add X**. Documents (PO, GRN, transfer, count): **New X**. Dialog title: **Add X** / **Edit X**. Submit: **Save**. |
| Report / list filters | `<div class="filter-bar">` with `.filter-field` (`.field-label` + control) on the left and `.filter-actions` (exports) on the right. Filters apply as soon as they change; there is no Apply button. |
| Metric cards | `.kpi-grid` > `.kpi-card` (`.kpi-label`, `.kpi-value`, optional `num-primary` / `num-danger`) |
| Document list header | Same `.page-bar` as every list: count badge on the left, **New X** on the right. The title lives in the top bar, never in the page. |
| Actions that belong to a tab | `<div class="tabs-actions">` as the last child of `.tabs` |
| Status badges | `badge badge-teal` / `badge-danger` / `badge-warning` / `badge-neutral` |
| Second line under a name | `<div class="sub-line">` |
| Product / item thumbnail | `<img class="thumb">` or `<div class="thumb thumb-empty">` |
| Navigation | Add one line to `NAV` in `js/nav.js` and a route in `js/router.js`. |
| "..." row menu | `kebabHtml(id, items)` + `bindKebabs(root, onAct)` from `components/Kebab.js` - one implementation, do not re-copy it into a view. |
| Account / store / theme | One avatar button, top-bar far right (`#top-bar-account`, rendered by `nav.js`). There is no second copy in the sidebar - don't add one. |
| Global search | `components/CommandPalette.js` - `openSearchModal()`. Indexes `NAV` (nav.js) and Settings `GROUPS` (settings.js) automatically; add a page there, not here. |
| Receipt detail | `components/ReceiptViewer.js` - `openReceiptDetail(orderId, { onChanged })`. Slides in from the right (`.drawer-panel`); don't build a second receipt modal. |

Exception: `confirm()` is intentionally kept for the "discard unsaved changes?" navigation guards, because they must answer synchronously.

## Navigation model

- **Rail** (always visible, left): burger on top, then one icon per section. Clicking an icon opens a floating list of that section's pages. Picking a page, clicking outside, or pressing Esc closes it.
- **Drawer** (burger): the full labelled menu, slides over the page. Picking a page, clicking outside, or pressing Esc retracts it.
- **Phones / tablets (< 1024px):** no rail; the burger in the top bar opens the drawer.
- Everything is generated from the `NAV` config in `js/nav.js`, and a role only sees pages its rights allow.
