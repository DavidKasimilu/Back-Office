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
| Receipt design | `receipt_templates` | writes | `get_receipt_settings` | Live |
| Taxes (VAT, levies) | `store_taxes` where `tax_type='tax'` | writes | not used | Saved (Phase 2/3) |
| Charges | `store_taxes` where `tax_type='charge'`, `charge_settings` | writes | `charges.js` | Live |
| Payment types | `store_payment_methods` | writes | not used (POS has cash / mobile money / card built in) | Saved (Phase 2) |
| Multipayment, Open orders, Shift management, Time clock, Credit note, KOT notes, Order types, Service areas, Manage currency, Taxes/charges, Email notifications, Addon apps | `store_settings.features` (jsonb of booleans) | writes | fetched by `store-settings.js`, not acted on | Saved (Phase 2) |
| Embedded barcodes layout | `store_settings.features.embedded_barcodes_config` | writes, barcode generator reads | not used | Saved |
| Manage currency (extra currencies) | `store_currencies` | writes | not used | Saved (Phase 2) |
| Order types | `store_order_types` | writes | not used | Saved (Phase 2) |
| Service areas | `store_service_areas` | writes | not used | Saved (Phase 2) |
| KOT / BOT groups, KOT notes | `kot_groups`, `kot_notes` | writes | not used | Saved (Phase 2) |
| Cash drawer reasons | `drawer_reasons` | writes | not used (POS has its own cash in/out reasons) | Saved (Phase 2) |
| Software setup | `store_settings.software_setup` | writes | fetched, not acted on | Saved (Phase 3) |
| Print QR code in receipt | `store_settings.qr_receipt_config` | writes | fetched, not acted on | Saved (Phase 3) |
| Email notification settings | `store_settings.email_notifications_config` | writes | n/a | Saved (Phase 4) |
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
