# UI patterns and conventions

Use these instead of inline styles. Run `node qa/audit.mjs` before every release.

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
