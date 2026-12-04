# Order invoices and manual invoices

The Documents page opens on Shopify orders. Opening the page for the first time
queues a read-only import; **Refresh Shopify orders** updates that list. Importing
orders does not create invoices, allocate invoice numbers, or send messages.

Full historical imports require both `read_orders` and `read_all_orders` on the
actual app installation. The app checks the granted scopes before queueing an
all-history import; a missing grant is shown with reconnection instructions,
not reported as a successful full import. Apps created under a merchant
organization for its own stores can configure and release `read_all_orders`
without Shopify approval. Partner-organization apps must request Shopify's
approval first. Existing installations must grant the changed permissions.

**Refresh Shopify orders** imports the shop's complete available order history
with a fixed upper snapshot time and durable cursor jobs. Legacy 60-day jobs
remain identifiable in `last-order-sync`; a completed legacy import is never
labelled as a completed full-history import. New imports only cache orders and
leave invoice numbering, automatic invoicing and notification preferences alone.

Initial backfills use Shopify Bulk Operations and stream their JSONL export
inside the app service, with atomic 500-order checkpoints and bounded 5,000-row
continuations. Signed download URLs stay in private job payloads; failed,
partial or truncated exports cannot report a completed import.

`ORDER_IMPORT_RANGES_JSON` sets the default backfill range per store. For this
installation, `{"us":{"scope":"year","year":2026}}` imports US orders created
in 2026 in the Shopify store's IANA time zone (`America/New_York`, starting
`2026-01-01T05:00:00Z`). The upper bound is the earlier of the sync start time or
the next local year. Germany keeps the default all-history range. Existing
cached records and issued documents are not deleted when a range is narrowed.

The order list reads database pages of 20 records, with counts, search and
eligibility filters across all imported orders. It no longer relies on the
bootstrap's former 1,000-row list cap. Page requests are isolated by store;
late results from a previous search, page or store do not replace the current
list. Large history imports keep refreshing their progress while visible.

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

## PDF template, shared fields and numbering

Settings → Invoice templates contains the PDF layout, seller identity and shared
printed fields. The Reference PDF layout follows the supplied black-and-white
sample: brand and invoice summary, separate billing/shipping/seller columns,
order information, item and shipping rows, totals and VAT breakdown. Classic
and Compact remain available for compatibility. Allocated discounts are shown
as already included and are not subtracted a second time.

Shared settings include brand/logo, company and tax references, phone, website,
payment terms/instructions and optional receiving bank details. Logos are
inline PNG/JPEG, limited to 256 KiB and four million pixels. Remote image URLs
and SVG are not accepted. Each issued document freezes these details, so later
edits do not change existing documents. Shipping addresses and payment status
come from the actual order; a manual invoice is not assumed paid.

The separate Numbering settings form supports an invoice, credit-note and quote
series, with prefix, year, separator, digit padding, starting number and annual
reset. For example, `RF`, year enabled, four digits and starting number `7`
formats as `RF-2026-0007`. This is an example, not an automatic production reset.
Annual reset requires the year in the formatted number and starts each year
from the configured starting number. Continuous numbering preserves its counter
across years.

Reading or saving numbering settings never allocates a number. Issuance and
configuration changes share a per-store lock. Used numbers remain permanently
reserved, even if a document is removed later. Existing snapshots and sequence
rows are not rewritten by the migration. Previously used numbers from an
external system must be accounted for by choosing a suitable starting number.

`GET /api/stores/:id/documents/numbering` returns the saved configuration,
revision and next-number previews. `PUT` requires both `{settings, revision}`.
The generic app-state endpoint cannot modify numbering. A stale revision,
reused numbering range or colliding document format is rejected.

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

- `GET /api/stores/:id/orders/access` → the installation's current full-history
  access status (`allOrders`) and granted scopes.
- `GET /api/stores/:id/orders?page=1&search=&filter=all` →
  `{orders, total, unfilteredTotal, page, pageSize:20, pageCount}`. Supported
  filters are `all`, `ready`, `invoiced` and `review`.
- `POST /api/stores/:id/orders/sync` → a durable full-history sync `jobId` after
  checking `read_all_orders`; importing never issues or sends an invoice.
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

## Regenerate an existing invoice

**Regenerate** appears beside invoiced Shopify orders and issued invoices.
It prepares a new version using the latest saved company details and PDF
template. Shopify invoices fetch the current complete order again; manual
invoices retain their recorded customer and financial data. The invoice number,
document identity and original issue date remain the same. No number is
allocated and no message is sent by this action.

Review the preview, then confirm regeneration. The server checks the order
update time, settings revision and document version again before saving. A
changed preview is rejected and can be refreshed. Repeated confirmation with
the same idempotency key creates only one version. Original snapshots remain
unchanged; protected downloads and the document list use the latest version.
Previously queued messages and previously sent public links stay bound to
their original versions. New sends refer to the version selected when queued.

The existing complete-order checks still apply. Orders with unreconciled
financial edits, refunds, cancellations or incomplete data require review;
regeneration never substitutes a stale cached order after a fetch failure.

References: [Shopify orders permissions](https://shopify.dev/docs/api/usage/access-scopes#orders-permissions),
[Shopify Order access and fields](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/Order),
[orders query](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/orders).
