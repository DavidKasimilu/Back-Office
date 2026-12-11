<div align="center">

<img src="assets/logo.png" alt="QuickSell POS" height="72" />

# QuickSell POS Back Office

Cloud back office for retail: products, stock, staff, shops and sales reports in one place.

![Status](https://img.shields.io/badge/status-in%20development-orange?style=flat)
![License](https://img.shields.io/badge/license-proprietary-lightgrey?style=flat)
[![Website](https://img.shields.io/badge/quicksellke.com-0f766e?style=flat&logo=googlechrome&logoColor=white)](https://quicksellke.com)

![Supabase](https://img.shields.io/badge/Supabase-3ECF8E?style=flat&logo=supabase&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat&logo=postgresql&logoColor=white)
![Cloudflare](https://img.shields.io/badge/Cloudflare-F38020?style=flat&logo=cloudflare&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript%20ES%20Modules-F7DF1E?style=flat&logo=javascript&logoColor=black)
![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=flat&logo=html5&logoColor=white)
![Lucide](https://img.shields.io/badge/Lucide%20Icons-F56565?style=flat&logo=lucide&logoColor=white)

</div>

---

## About

QuickSell POS is a commercial point-of-sale platform for shops in Kenya and the wider region, built by **David Nkepe** and **Raphael Nkepe** (founders). This repository is the **Back Office**, the web app owners and managers use to run the business. It pairs with the QuickSell POS mobile register used by cashiers.

The project is under active development. Features and screens change often.

| | |
|---|---|
| Company | QuickSell POS |
| Founders | David Nkepe, Raphael Nkepe |
| Domain | [quicksellke.com](https://quicksellke.com) |
| Status | In development, for commercial use |

---

## What it does

| Area | Includes |
|---|---|
| Dashboard | Gross and net sales, cost of goods, gross profit, date range filters |
| Catalog | Products, categories, modifiers, units of measure, barcode and label printing (EAN-13 and Code 128) |
| Inventory | Available stock, purchase orders, goods received, purchase returns, stock adjustments, transfers between shops, counts, productions, expiry and valuation reports |
| Pricing | Price changes, pricing plans, discount plans, promotions, loyalty |
| People | Customers, suppliers, employees, other staff, commissions, access rights per role |
| Money | Shifts, debtors, customer credit settlements, supplier credit |
| Settings | Shops and devices, receipts and payments, printers, embedded (scale) barcodes, appearance |
| Audit | Access logs, deleted items with restore |

Also included: multi-shop and multi-currency support, light, dark and system themes, and a command palette for quick search.

---

## Tech stack

| Layer | Technology | Role |
|---|---|---|
| Frontend | Vanilla JavaScript (ES modules), HTML5, CSS | No framework and no build step |
| Backend | Supabase | PostgreSQL, Auth, Realtime, Storage, Row Level Security |
| Edge | Cloudflare Workers | Gateway proxy in front of Supabase |
| Icons | Lucide 1.82.0 | Self-hosted in `assets/vendor/` |
| Font | Inter | Google Fonts |

### Techniques used

- **ES modules, no bundler.** Every page is a native module, so the app runs from any static host.
- **Hash router with lazy loading.** Each route loads its view with `import()` only when opened (`js/router.js`).
- **Single shared state store.** `js/state.js` holds the session, active shop, features and preferences, and notifies the UI on change.
- **Fail-closed multi-tenancy.** Queries go through `scoped()` in `js/tenant.js`. With no active shop they match nothing instead of returning everyone's rows. Supabase Row Level Security enforces the same rule in the database.
- **Realtime updates.** Stock, orders and receipts refresh through Supabase Realtime subscriptions.
- **Config-driven navigation and rights.** Menus come from one `NAV` config and each role only sees the pages its rights allow.
- **Design tokens.** Colours, spacing and type live in `css/tokens.css`, which powers light and dark themes with no flash on load.
- **Reusable components.** Modal, Toast, DataTable, document pages, receipt viewer and more live in `js/components/`.

---

## Architecture

```text
Browser (Back Office, static files on quicksellke.com)
        |
        |  supabase-js
        v
Cloudflare Worker (gateway)
  - allows only /rest, /auth, /realtime, /storage and /functions
  - rejects requests from other origins
  - always sends the public anon key; the user's own token passes through untouched
        |
        v
Supabase (PostgreSQL + Auth + Realtime + Storage, Row Level Security on every table)
```

The browser never talks to Supabase directly and never holds the project key. The `service_role` key must never be placed in this app or in the Worker.

---

## Project structure

```text
.
|-- index.html              App entry point
|-- CNAME                   Custom domain (quicksellke.com)
|-- css/                    tokens.css, layout.css, components.css
|-- js/
|   |-- app.js, auth.js, router.js, nav.js, state.js, tenant.js, theme.js, supabaseClient.js
|   |-- components/         Reusable UI
|   `-- views/              One file per page (settings/ holds the settings panes)
|-- assets/                 Logo, favicons, vendor/ (self-hosted Lucide)
|-- gateway/                Cloudflare Worker source
|-- qa/audit.mjs            Static quality checks
`-- docs/UI-PATTERNS.md     UI conventions for contributors
```

---

## Getting started

### Requirements

- A modern browser
- Node.js (only for the quality check and a quick local server)
- A Supabase project and a Cloudflare account

### 1. Deploy the gateway

Create a Cloudflare Worker from `gateway/cloudflare-worker.js` and set these variables:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | Your project URL, for example `https://xxxx.supabase.co` |
| `SUPABASE_ANON_KEY` | The public anon key |
| `ALLOWED_ORIGINS` | Comma separated list, for example `https://quicksellke.com,http://localhost:8080` |

### 2. Point the app at the gateway

In `js/supabaseClient.js`, set `PROXY_GATEWAY_URL` to your Worker URL.

### 3. Run locally

No build step. Serve the folder with any static server:

```bash
npx http-server -p 8080
```

Then open `http://localhost:8080`. Make sure this address is listed in `ALLOWED_ORIGINS`.

### 4. Check quality before a release

```bash
node qa/audit.mjs
```

It flags missing imports, undefined CSS variables, dead CSS classes, off-scale breakpoints, unpinned CDN scripts and navigation links without a route.

---

## Deployment

The app is plain static files, hosted on the custom domain in `CNAME`. Deploy by publishing the repository contents. The Worker is deployed separately in Cloudflare.

---

## Contributing

This is a private commercial project. Team members should follow [docs/UI-PATTERNS.md](docs/UI-PATTERNS.md): use design tokens instead of raw colours, shared components instead of inline styles, and the existing labels and button conventions.

---

## License

Proprietary. Copyright QuickSell POS. All rights reserved. No part of this software may be copied, modified or distributed without written permission from the founders.

---

<div align="center">

**QuickSell POS** &nbsp;|&nbsp; [quicksellke.com](https://quicksellke.com)

Founders: David Nkepe and Raphael Nkepe

</div>
