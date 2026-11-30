# Order invoices and manual invoices

The Documents page opens on Shopify orders. Opening the page for the first time
queues a read-only import; **Refresh Shopify orders** updates that list. Importing
orders does not create invoices, allocate invoice numbers, or send messages.

The existing `read_orders` scope covers the most recent 60 days. Older orders
require Shopify's separate all-orders approval and are outside this release.
The sync uses cursor pagination, a fixed time window and durable jobs. Its
`last-order-sync` state distinguishes running, complete and failed imports.

## Generate from an existing order

1. Complete the seller's company name, address and country under Settings →
   Store details, including the applicable VAT registration details.
   **Import invoice details from Shopify** fills missing name, address and
   contact fields from the existing shop profile. It uses the shop's company
   field when available, otherwise the stored shop name. The API does not
   supply a VAT registration number; saved VAT details are preserved.
2. Open Documents → Shopify orders and review an eligible paid order.
3. The app fetches current customer, item, discount, tax, shipping and currency
   data from Shopify and displays it before issuance.
4. Issue the invoice. The backend fetches the order again and rejects a changed
   version, incomplete data, refunds, cancellations, edits, unsupported charges
   or totals that do not reconcile.

Order invoices share `invoice:<numeric Shopify order ID>` with the paid-order
webhook. Repeated requests and webhook deliveries return the same immutable
invoice instead of allocating another number. A historical import never
backdates a newly issued invoice.

**Automatically invoice new paid orders** controls future paid-order events.
It requires a complete seller and does not backfill the imported order list.
Invoice creation and message delivery have separate settings.

## Create manually

**Manual invoice** creates an invoice in the `INV` series, separately from
quotations in the `QUO` series. Supply the customer's name and billing address,
one or more item lines, quantities, net unit prices, and explicit VAT amounts.
Optional email, SKU, customer language and reference are retained.

The UI converts decimal prices into integer currency minor units. The server
validates all values, computes totals and records a fixed snapshot. A stable
idempotency key prevents double submission; reusing that key for different
invoice details is rejected. These routes never enqueue email delivery.

## API

All endpoints require the current administrator session, tenant authorization
and an allowed origin.

- `POST /api/stores/:id/orders/sync` → a durable sync `jobId`.
- `POST /api/stores/:id/invoices/seller/import` with `{}` → fills only missing
  seller fields from the authorized Shopify shop, preserving notification
  preferences and using the current settings revision.
- `POST /api/stores/:id/invoices/from-order/preview` with `{orderId}` → a current
  canonical order and seller readiness; no invoice is issued.
- `POST /api/stores/:id/invoices/from-order` with
  `{orderId, expectedUpdatedAt}` → the immutable invoice or an existing invoice.
- `POST /api/stores/:id/invoices/manual` with an `Idempotency-Key` header and
  `{customer, currency, lineItems, reference?, customerLocale?}` → a manual
  invoice. Currency must match the store currency.

Each manual line uses `{title, sku?, quantity, unitPriceMinor, taxMinor}`. Tax
amounts are line totals, not per-unit amounts. The API also accepts an explicit
`taxRate` and validates its reconciliation when both values are supplied.

References: [Shopify Order access and fields](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order),
[orders query](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/orders).
