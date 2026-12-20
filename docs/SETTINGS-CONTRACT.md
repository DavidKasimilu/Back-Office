# Settings contract (Back Office <-> POS app)

One table of every Back Office setting: where it is stored, who reads it, and whether it is live.
Update this file whenever a phase changes a row. **Live** = the other side already acts on it.
**Saved** = stored correctly, nothing acts on it yet (the page says so). Phase numbers are from the settings plan.

All tables carry `shop_id`. Everyone in a shop can read its rows; only administrator / owner / roles with the
`settings.manage` right can insert, update or delete (function `qs_can_manage_settings`, migration `20261219`).

| Setting (Back Office page) | Stored in | Back Office | POS app | Status |
|---|---|---|---|---|
| Shops | `shops` | reads/writes | reads | Live |
| POS devices | `pos_terminals`, `pos_terminal_events` | reads/writes | registers, heartbeat | Live |
| Printers | `pos_devices` | reads/writes | not used (POS keeps its own printer list on the phone) | Saved |
| Shift: who may close | right `can_close_others_shift` in `access_roles.rights`; function `close_shift_as` | Access rights page; close dialog | close button + note | Live (Phase 2) |
| Shift: who opened / closed | `shifts.staff_id` (opened), `shifts.closed_by` (closed), `shift_close_audit` | Shifts list columns + report | shift screen, history, shift report | Live (Phase 2) |
| Receipt design | `receipt_templates` | writes | `get_receipt_settings` | Live |
| Taxes (VAT, levies) | `store_taxes` where `tax_type='tax'` | writes | not used | Saved (Phase 2/3) |
| Charges | `store_taxes` where `tax_type='charge'`, `charge_settings` | writes | `charges.js` | Live |
| Payment types: accepted on POS devices | `store_settings.payment_methods` (`{cash, mpesa, card}` booleans, all on by default; at least one must stay on) | Settings > Payment types, switches at the top | `StoreSettings.enabledPayMethods()`: the payment screen and split screen only offer the methods left on; refreshed every 2 minutes, on reconnect and on return to the app | Live (migration `20261230`) |
| Payment types: Till / Paybill details | `store_payment_methods` | writes | not used | Saved (Phase 2) |
| Shift management, Open orders, Taxes/charges, Order types (switches) | `store_settings.features` (jsonb of booleans) | **hide the related pages and menu entries when saved OFF** (`components/featureGate.js`); a switch never saved keeps the page visible | fetched by `store-settings.js`, not acted on | Live in Back Office (Phase 2) |
| Multipayment, Time clock, Credit note, KOT notes, Service areas, Manage currency, Email notifications, Addon apps (switches) | `store_settings.features` | only enable the Manage button on their Settings page | fetched, not acted on | Saved |
| Embedded barcodes layout | `store_settings.features.embedded_barcodes_config` | writes, barcode generator reads | not used | Saved |
| Manage currency (extra currencies) | `store_currencies` | writes; one base currency, delete | not used | Saved (Phase 3) |
| Order types | `store_order_types` | writes; one default, delete | not used | Saved (Phase 3) |
| Service areas | `store_service_areas` | writes; delete | not used | Saved (Phase 3) |
| KOT / BOT groups, KOT notes | `kot_groups`, `kot_notes` | writes | not used | Saved (Phase 2) |
| Cash drawer reasons | `drawer_reasons` | writes | not used (POS has its own cash in/out reasons) | Saved (Phase 2) |
| Software setup | `store_settings.software_setup` | writes | Auto-print receipt (off = no auto print) and sync interval act; sound, PIN-per-sale, low-stock number not used yet | Partly live (Phase 3) |
| Print QR code in receipt | `store_settings.qr_receipt_config` | writes + live preview | prints on POS receipts (ESC/POS and HTML), shows in BO receipt viewer, in emailed receipts | Live (Phase 3) |
| Email notification settings | `store_settings.email_notifications_config` | writes + Send test email; page and menu row hidden when the Email add-on is off | n/a (edge function `notify-email` + schedule: daily summary, low stock, shift opened/closed; skips shops whose Email add-on is off) | Live (Phase 4) once deployed and scheduled |
| Email add-on (on/off + price) | `platform_business_addons` (per business; no row = ON), price list in `platform_pricing.email_addon_price_month`; read with `shop_addons(shop)` | `components/addons.js` `isEmailEnabled()`: hides receipt emailing, email notifications, customer / supplier / debtor email fields and the receipt-email PDF option | `StoreSettings.addon('email')`: hides the email box on the receipt screen, Email in Share, "Send receipt", the customer email field and customer email on receipts | Live (migration `20261230`). Set in the Developer dashboard only. Sign-in emails (staff, owner) are never affected. |
| Addon apps | `store_addons` | shows "Coming soon" | n/a | Not built (Phase 5) |
| Subscription | `store_settings.subscription_*` | read-only display | n/a | Empty until the Developer dashboard writes it |
| Store currency (POS Settings) | `shops.currency` | reads | reads/writes | Live |
| Appearance | browser only | per browser | n/a | Live |

## Subscription columns (written by the Developer dashboard, read-only in Back Office)
`store_settings.subscription_plan` (text), `subscription_status` (text), `subscription_period` (text),
`subscription_price` (numeric), `subscription_currency` (text), `subscription_started_at`, `subscription_expires_at` (timestamptz).
All null by default. A database trigger (`qs_protect_subscription`) ignores writes to these columns from the browser or POS, so only the Developer dashboard (service role) can set them. Back Office shows "No plan assigned yet" while `subscription_plan` is null.

## Switch keys in `store_settings.features`
`open_orders`, `shift_management`, `time_clock`, `multipayment`, `taxes_charges`, `order_types`, `service_areas`,
`manage_currency`, `email_notifications`, `addon_apps`, `kot_notes`, `credit_note`, `embedded_barcodes`.
A missing key means off, except `taxes_charges` and `addon_apps` which default to on in the Back Office.

## POS rule for new settings
Read through `web/js/store-settings.js` (`StoreSettings.feature('open_orders')` etc.). It keeps a per-shop copy for offline use
and returns "off / empty" for a shop that never saved anything, so a shop's POS behaves exactly as before until it opts in.
