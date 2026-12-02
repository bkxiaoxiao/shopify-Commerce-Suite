import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync, deflateSync } from 'node:zlib';
import { createInvoiceSnapshot, validateQuote, renderDocumentHtml, renderDocumentPdf, renderDocumentEmail, validateManualInvoice, createManualInvoiceSnapshot, validateInvoiceSeller } from '../server/domain/documents.js';

const seller = { name: 'Company UK Ltd', address: ['1 Example Street', 'London'], countryCode: 'GB', vatNumber: 'GB123456789' };
const settings = { seller, language: 'en-GB' };
const order = () => ({
  id: 'gid://shopify/Order/123', name: '#UK123', currency: 'GBP', issuedAt: '2026-11-24T03:00:00Z', taxesIncluded: false,
  customer: { name: 'Emma Example', email: 'emma@example.com', address: ['10 Customer Road', 'London'], vatNumber: 'GB987654321' },
  lineItems: [
    { id: 'line-1', title: 'Training rack', sku: 'RACK-01', quantity: 2, unitPriceMinor: 10000, discountMinor: 2000, taxMinor: 3600, taxRate: 0.2 },
    { id: 'line-2', title: 'Zero-rated item', quantity: 1, unitPriceMinor: 1000, taxMinor: 0, taxRate: 0 },
  ], shippingMinor: 500, shippingTaxMinor: 100, totalMinor: 23200,
});
const bag = (amount, currencyCode = 'GBP') => ({ presentmentMoney: { amount, currencyCode }, shopMoney: { amount: '999.99', currencyCode: 'USD' } });

test('invoice reconciles mixed VAT and allocated discounts in integer minor units', () => {
  const snapshot = createInvoiceSnapshot({ order: order(), settings, number: 'INV-1001' });
  assert.deepEqual(snapshot.totals, { subtotalMinor: 19000, shippingNetMinor: 500, shippingTaxMinor: 100, otherChargesMinor: 0, taxMinor: 3700, totalMinor: 23200 });
  assert.equal(snapshot.lines[0].discountMinor, 2000);
  assert.equal(snapshot.lines[0].netMinor, 18000);
  assert.equal(snapshot.lines[0].grossMinor, 21600);
});

test('tax-inclusive orders do not add VAT a second time', () => {
  const source = order();
  source.taxesIncluded = true;
  source.lineItems = [{ title: 'Rack', quantity: 1, unitPriceMinor: 12000, taxMinor: 2000, taxRate: 0.2 }];
  source.shippingMinor = 600; source.shippingTaxMinor = 100; source.totalMinor = 12600;
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'INV-1002' });
  assert.equal(snapshot.totals.subtotalMinor, 10000);
  assert.equal(snapshot.totals.shippingNetMinor, 500);
  assert.equal(snapshot.totals.taxMinor, 2100);
  assert.equal(snapshot.totalMinor, 12600);
});

test('issued snapshot remains detached and immutable when order and entity change', () => {
  const source = order(); const entity = structuredClone(settings);
  const before = JSON.stringify(source);
  const snapshot = createInvoiceSnapshot({ order: source, settings: entity, number: 'INV-1003' });
  assert.equal(JSON.stringify(source), before);
  source.lineItems[0].title = 'Renamed product'; source.customer.name = 'Different customer'; entity.seller.name = 'Different company';
  assert.equal(snapshot.lines[0].title, 'Training rack');
  assert.equal(snapshot.customer.name, 'Emma Example');
  assert.equal(snapshot.seller.name, 'Company UK Ltd');
  assert.throws(() => { snapshot.totals.totalMinor = 0; }, TypeError);
  assert.throws(() => { snapshot.lines[0].taxes.push({}); }, TypeError);
});

test('Shopify GraphQL amounts use presentment currency and original quantities', () => {
  const source = {
    id: 'gid://shopify/Order/5', name: '#5', presentmentCurrencyCode: 'GBP', createdAt: '2026-11-24', taxesIncluded: true,
    customer: { displayName: 'not used' }, billingAddress: { name: 'Emma Example', address1: '10 Customer Road', city: 'London', countryCodeV2: 'GB' },
    lineItems: { nodes: [{ id: '1', title: 'Rack', quantity: 2, currentQuantity: 1, originalUnitPriceSet: bag('60.00'), originalTotalSet: bag('120.00'), discountAllocations: [{ allocatedAmountSet: bag('12.00') }], taxLines: [{ title: 'VAT', rate: 0.2, priceSet: bag('18.00') }] }], pageInfo: { hasNextPage: false } },
    shippingLines: { nodes: [{ originalPriceSet: bag('6.00'), discountAllocations: [], taxLines: [{ title: 'VAT', rate: 0.2, priceSet: bag('1.00') }] }] },
    totalTaxSet: bag('19.00'), originalTotalPriceSet: bag('114.00'), currentTotalPriceSet: bag('60.00'),
  };
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'INV-5' });
  assert.equal(snapshot.totalMinor, 11400);
  assert.equal(snapshot.lines[0].quantity, 2);
  assert.equal(snapshot.lines[0].netMinor, 9000);
  assert.equal(snapshot.totals.taxMinor, 1900);
});

test('incomplete GraphQL data, mismatched currency and totals are rejected', () => {
  const source = order();
  source.totalMinor = 1;
  assert.throws(() => createInvoiceSnapshot({ order: source, settings, number: 'INV-x' }), /do not reconcile/);
  source.lineItems = { nodes: order().lineItems, pageInfo: { hasNextPage: true } };
  assert.throws(() => createInvoiceSnapshot({ order: source, settings, number: 'INV-x' }), /All order line items/);
  source.lineItems = [{ title: 'Rack', quantity: 1, originalUnitPriceSet: bag('1.00', 'EUR'), taxLines: [] }];
  assert.throws(() => createInvoiceSnapshot({ order: source, settings, number: 'INV-x' }), /currency does not match/);
});

test('no full credit is inferred from an original order; canonical partial credit is negative', () => {
  assert.throws(() => createInvoiceSnapshot({ order: order(), settings, number: 'CN-1', type: 'credit' }), /credit requires/);
  const partial = { ...order(), refundId: 'refund-1', originalInvoiceNumber: 'INV-1001', lineItems: [{ title: 'One returned plate', quantity: 1, unitPriceMinor: 5000, taxMinor: 1000, taxRate: 0.2 }], shippingMinor: 0, shippingTaxMinor: 0, totalMinor: 6000 };
  const snapshot = createInvoiceSnapshot({ order: partial, settings, number: 'CN-1', type: 'credit' });
  assert.equal(snapshot.totalMinor, -6000);
  assert.equal(snapshot.lines[0].taxMinor, -1000);
  assert.equal(snapshot.sourceRefundId, 'refund-1');
  assert.equal(snapshot.originalInvoiceNumber, 'INV-1001');
});

test('Shopify partial refund uses refund lines and shipping, never full order totals', () => {
  const source = order();
  source.refund = { id: 'gid://shopify/Refund/1', createdAt: '2026-11-25', refundLineItems: { nodes: [{ id: 'r1', quantity: 1, lineItem: { title: 'Training rack', sku: 'RACK-01' }, subtotalSet: bag('90.00'), totalTaxSet: bag('18.00') }] }, refundShippingLines: { nodes: [{ subtotalAmountSet: bag('2.50'), taxAmountSet: bag('0.50') }] }, totalRefundedSet: bag('111.00') };
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'CN-2', type: 'credit' });
  assert.equal(snapshot.totalMinor, -11100);
  assert.equal(snapshot.totals.subtotalMinor, -9000);
  assert.equal(snapshot.totals.shippingNetMinor, -250);
  assert.equal(snapshot.lines[0].quantity, 1);
});

test('inclusive refund subtotals reconcile to the actual partial payment amount', () => {
  const source = order(); source.taxesIncluded = true;
  source.refund = { id: 'refund-inclusive', refundLineItems: { nodes: [{ quantity: 1, lineItem: { title: 'Returned plate' }, subtotalSet: bag('12.00'), totalTaxSet: bag('2.00') }] }, totalRefundedSet: bag('12.00') };
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'CN-inclusive', type: 'credit' });
  assert.equal(snapshot.totals.subtotalMinor, -1000);
  assert.equal(snapshot.totals.taxMinor, -200);
  assert.equal(snapshot.totalMinor, -1200);
  source.refund.totalRefundedSet = bag('11.00');
  assert.throws(() => createInvoiceSnapshot({ order: source, settings, number: 'CN-invalid', type: 'credit' }), /Refund total does not reconcile/);
});

test('quotes calculate only explicitly requested VAT and reject major-unit prices', () => {
  const input = { currency: 'EUR', customer: { name: 'Studio GmbH', email: 'studio@example.com' }, lineItems: [{ title: 'Rack', quantity: 3, unitPriceMinor: 1999, taxRate: 0.19 }], validUntil: '2026-12-31' };
  const quote = validateQuote(input);
  assert.equal(quote.lineItems[0].taxMinor, 1139);
  assert.equal(quote.totalMinor, 7136);
  assert.equal(input.lineItems[0].taxMinor, undefined);
  const snapshot = createInvoiceSnapshot({ order: { ...quote, issuedAt: '2026-11-24' }, settings, number: 'QUO-1', type: 'quote' });
  assert.equal(snapshot.type, 'quote');
  assert.equal(snapshot.totalMinor, 7136);
  assert.throws(() => validateQuote({ ...input, lineItems: [{ title: 'Rack', quantity: 1, unitPriceMinor: 19.99 }] }), /safe integer/);
  assert.throws(() => validateQuote({ ...input, customer: { name: 'x', email: 'test@example.com\r\nBcc:x@y.com' } }), /email/);
});

test('unsafe amounts and invalid dates cannot enter a financial snapshot', () => {
  const source = order(); source.lineItems[0].unitPriceMinor = Number.MAX_SAFE_INTEGER;
  assert.throws(() => createInvoiceSnapshot({ order: source, settings, number: 'INV-x' }), /safe integer/);
  assert.throws(() => createInvoiceSnapshot({ order: { ...order(), issuedAt: '2026-02-30' }, settings, number: 'INV-x' }), /valid date/);
  assert.throws(() => createInvoiceSnapshot({ order: order(), settings, number: 'INV-x\r\nother' }), /document number/);
  assert.throws(() => createInvoiceSnapshot({ order: { ...order(), currency: 'GBPX' }, settings, number: 'INV-x' }), /currency/);
});

test('UK foreign-currency VAT supply requires GBP amount and recorded conversion basis', () => {
  const source = { ...order(), currency: 'EUR' };
  assert.throws(() => createInvoiceSnapshot({ order: source, settings: { ...settings, ukVatSupply: true }, number: 'INV-x' }), /vatInGbpMinor/);
  const snapshot = createInvoiceSnapshot({ order: source, settings: { ...settings, ukVatSupply: true, vatInGbpMinor: 3100, vatConversion: { source: 'Finance-approved exchange table', date: '2026-11-24', rate: '0.83783784' } }, number: 'INV-x' });
  assert.equal(snapshot.vatInGbpMinor, 3100);
  assert.equal(snapshot.vatConversion.source, 'Finance-approved exchange table');
  assert.match(renderDocumentHtml(snapshot), /VAT total in GBP/);
});

test('HTML escapes all user text and preserves VAT/currency details', () => {
  const source = order(); source.customer.name = '<script>alert(1)</script>'; source.lineItems[0].title = 'Rack <img src=x onerror=alert(1)>'; source.note = '</p><script>alert(2)</script>';
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'INV-&1' });
  const html = renderDocumentHtml(snapshot);
  assert.doesNotMatch(html, /<script>|<img src=x/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /INV-&amp;1/);
  assert.match(html, /20%/);
  assert.match(html, /232\.00/);
});

test('PDF renderer emits an actual multi-page PDF document', async () => {
  const source = order();
  source.lineItems = Array.from({ length: 80 }, (_, index) => ({ title: `Training equipment item ${index + 1}`, quantity: 1, unitPriceMinor: 100, taxMinor: 20, taxRate: 0.2 }));
  source.shippingMinor = 0; source.shippingTaxMinor = 0; source.totalMinor = 9600;
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'INV-PDF' });
  const pdf = await renderDocumentPdf(snapshot);
  assert.ok(Buffer.isBuffer(pdf));
  assert.equal(pdf.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.match(pdf.toString('latin1'), /%%EOF/);
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 1);
  assert.doesNotMatch(pdf.subarray(0, 100).toString(), /<!doctype html>/i);
});

test('PDF does not silently render missing Unicode glyphs with the default font', async () => {
  const source = order(); source.lineItems[0].title = '训练架';
  const snapshot = createInvoiceSnapshot({ order: source, settings, number: 'INV-Unicode' });
  await assert.rejects(renderDocumentPdf(snapshot), error => error.code === 'PDF_FONT_REQUIRED' && error.status === 422);
});

test('issued documents freeze template choices and resolved text without changing financial data', () => {
  const selected = { ...settings, template: { style: 'compact', accentColor: '#124589', showSku: false, note: 'Reference {{document_number}} for {{customer_name}}', footer: '{{shop_name}} — payment terms apply' } };
  const snapshot = createInvoiceSnapshot({ order: order(), settings: selected, number: 'INV-TEMPLATE' });
  selected.template.accentColor = '#ff0000'; selected.template.note = 'Changed for future documents';
  const html = renderDocumentHtml(snapshot);
  assert.equal(snapshot.template.accentColor, '#124589');
  assert.match(snapshot.note, /^Reference INV-TEMPLATE for Emma Example$/);
  assert.match(snapshot.footer, /^Company UK Ltd/);
  assert.match(html, /data-template-style="compact"/);
  assert.match(html, /#124589/);
  assert.doesNotMatch(html, /RACK-01|#ff0000|Changed for future/);
  assert.match(html, /VAT/);
  assert.match(html, /232\.00/);
  assert.equal(snapshot.lines[0].sku, 'RACK-01');
  assert.equal(snapshot.totalMinor, 23200);
  assert.throws(() => { snapshot.template.style = 'classic'; }, TypeError);
});

test('customer document language uses the customer locale and falls back to German', () => {
  const selected = { seller, languageMode: 'customer', fallbackLanguage: 'de', language: 'en' };
  assert.equal(createInvoiceSnapshot({ order: { ...order(), customerLocale: 'fr-FR' }, settings: selected, number: 'INV-FR' }).language, 'fr-FR');
  const fallback = createInvoiceSnapshot({ order: order(), settings: selected, number: 'INV-DE' });
  assert.equal(fallback.language, 'de');
  assert.match(renderDocumentHtml(fallback), /RECHNUNG/);
  assert.equal(createInvoiceSnapshot({ order: { ...order(), customerLocale: 'es' }, settings: selected, number: 'INV-UNKNOWN' }).language, 'de');
  assert.equal(createInvoiceSnapshot({ order: { ...order(), customerLocale: 'de' }, settings: { ...selected, languageMode: 'fixed', language: 'en-GB' }, number: 'INV-FIXED' }).language, 'en-GB');
});

test('document emails localize default content and safely interpolate allowed fields', () => {
  const snapshot = createInvoiceSnapshot({ order: { ...order(), customer: { ...order().customer, name: '<Emma>\r\nBcc: injected@example.com' } }, settings: { seller, languageMode: 'customer', fallbackLanguage: 'de' }, number: 'INV-MAIL' });
  const fallback = renderDocumentEmail(snapshot);
  assert.match(fallback.subject, /^Rechnung INV-MAIL$/);
  assert.match(fallback.text, /PDF im Anhang/);
  const custom = renderDocumentEmail(snapshot, { subject: '{{customer_name}} — {{document_number}}', body: 'Hello {{customer_name}}\n{{document_type}} {{document_number}} / {{order_reference}}\n{{shop_name}}' });
  assert.doesNotMatch(custom.subject, /[\r\n]/);
  assert.doesNotMatch(custom.html, /<Emma>|<script>/);
  assert.match(custom.html, /&lt;Emma&gt;/);
  assert.match(custom.html, /<br>/);
  assert.match(custom.text, /Company UK Ltd/);
  assert.throws(() => renderDocumentEmail(snapshot, { subject: 'Invoice\r\nBcc: injected@example.com' }), /line|header|subject/i);
  assert.throws(() => renderDocumentEmail(snapshot, { body: '{{access_token}}' }), /token|variable|placeholder/i);
});

test('compact PDF templates visibly reduce page count while preserving real PDF output', async () => {
  const source = order();
  source.lineItems = Array.from({ length: 120 }, (_, index) => ({ title: `Training item ${index + 1}`, sku: `SKU-${index}`, quantity: 1, unitPriceMinor: 100, taxMinor: 20, taxRate: 0.2 }));
  source.shippingMinor = 0; source.shippingTaxMinor = 0; source.totalMinor = 14400;
  const classic = createInvoiceSnapshot({ order: source, settings: { ...settings, template: { style: 'classic', accentColor: '#17674e', showSku: true } }, number: 'INV-CLASSIC' });
  const compact = createInvoiceSnapshot({ order: source, settings: { ...settings, template: { style: 'compact', accentColor: '#124589', showSku: false } }, number: 'INV-COMPACT' });
  const [a, b] = await Promise.all([renderDocumentPdf(classic), renderDocumentPdf(compact)]);
  const pageCount = pdf => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length;
  assert.equal(a.subarray(0, 5).toString(), '%PDF-');
  assert.equal(b.subarray(0, 5).toString(), '%PDF-');
  assert.ok(pageCount(b) < pageCount(a), 'the compact PDF uses fewer pages for the same lines');
  assert.equal(classic.totalMinor, compact.totalMinor);
});

const manualInvoice = () => ({ customer: { name: 'Berlin Studio GmbH', address: ['Customer Street 21', '10115 Berlin'], countryCode: 'DE' }, currency: 'EUR', reference: 'Consulting service 2026', taxesIncluded: false, lineItems: [{ title: 'Equipment installation', sku: 'SERVICE-01', quantity: 2, unitPriceMinor: 5000, taxMinor: 1900 }], shippingMinor: 0, shippingTaxMinor: 0 });
const invoiceSeller = () => ({ seller: { name: 'Example Fitness GmbH', address: ['Seller Street 1', '40212 Düsseldorf'], countryCode: 'DE', vatNumber: 'DE123456789' }, languageMode: 'customer', fallbackLanguage: 'de' });

test('manual invoice creates a real detached invoice with optional customer email, not a quotation', () => {
  const input = manualInvoice(); const selected = invoiceSeller();
  const validated = validateManualInvoice(input);
  assert.equal(validated.customer.email, '');
  assert.equal(validated.totalMinor, 11900);
  assert.equal(input.totalMinor, undefined);
  const snapshot = createManualInvoiceSnapshot({ input, settings: selected, number: 'INV-2026-000001', issuedAt: '2026-11-30T08:00:00Z' });
  assert.equal(snapshot.type, 'invoice');
  assert.equal(snapshot.source, 'manual');
  assert.equal(snapshot.orderId, '');
  assert.equal(snapshot.orderReference, input.reference);
  assert.equal(snapshot.number, 'INV-2026-000001');
  assert.equal(snapshot.issuedAt, '2026-11-30');
  assert.equal(snapshot.language, 'de');
  assert.deepEqual(snapshot.totals, { subtotalMinor: 10000, shippingNetMinor: 0, shippingTaxMinor: 0, otherChargesMinor: 0, taxMinor: 1900, totalMinor: 11900 });
  assert.match(renderDocumentHtml(snapshot), /RECHNUNG/);
  assert.doesNotMatch(renderDocumentHtml(snapshot), /ANGEBOT|QUOTATION/);
  input.customer.name = 'Later edited customer'; input.lineItems[0].unitPriceMinor = 1; selected.seller.name = 'Later edited seller';
  assert.equal(snapshot.customer.name, 'Berlin Studio GmbH');
  assert.equal(snapshot.seller.name, 'Example Fitness GmbH');
  assert.equal(snapshot.totalMinor, 11900);
  assert.throws(() => { snapshot.lines[0].taxMinor = 0; }, TypeError);
  assert.throws(() => createManualInvoiceSnapshot({ input: manualInvoice(), settings: invoiceSeller(), number: 'QUO-2026-000001', issuedAt: '2026-11-30' }), /invoice-series number/);
});

test('manual invoice requires configured seller identity and billing details without inventing them', () => {
  assert.throws(() => validateInvoiceSeller({}), /seller name/);
  assert.throws(() => validateInvoiceSeller({ seller: { name: 'Example GmbH', countryCode: 'DE' } }), /billing address/);
  assert.throws(() => validateInvoiceSeller({ seller: { name: 'Example GmbH', address: ['Seller Street 1'] } }), /country code/);
  assert.throws(() => validateInvoiceSeller({ seller: { name: 'Example GmbH', address: ['Seller Street 1'], countryCode: 'DEU' } }), /country code/);
  const selected = invoiceSeller(); const checked = validateInvoiceSeller(selected);
  checked.address[0] = 'Changed copy';
  assert.equal(selected.seller.address[0], 'Seller Street 1');
  assert.throws(() => createManualInvoiceSnapshot({ input: manualInvoice(), settings: {}, number: 'INV-1', issuedAt: '2026-11-30' }), /seller name/);
});

test('manual invoice validates customer addresses, explicit tax, field allowlists and email headers', () => {
  for (const bad of [
    { ...manualInvoice(), customer: { name: '', address: ['Customer Road'] } },
    { ...manualInvoice(), customer: { name: 'Customer', address: [] } },
    { ...manualInvoice(), customer: { name: 'Customer', address: ['   '] } },
    { ...manualInvoice(), customer: { name: 'Customer', address: ['Road'], countryCode: 'DEU' } },
    { ...manualInvoice(), customer: { name: 'Customer', address: ['Road'], email: 'a@example.com\r\nBcc:b@example.com' } },
    { ...manualInvoice(), customer: { name: 'Customer', address: ['Road'], email: 'not-an-email' } },
    { ...manualInvoice(), lineItems: [] },
    { ...manualInvoice(), number: 'INV-BYPASS' },
    { ...manualInvoice(), type: 'quote' },
    { ...manualInvoice(), lines: manualInvoice().lineItems },
    { ...manualInvoice(), currency: 'ZZZ' },
    { ...manualInvoice(), taxesIncluded: 'false' },
    { ...manualInvoice(), shippingMinor: null },
  ]) assert.throws(() => validateManualInvoice(bad), error => error.status === 400);
  const taxless = { ...manualInvoice().lineItems[0] }; delete taxless.taxMinor;
  assert.throws(() => validateManualInvoice({ ...manualInvoice(), lineItems: [taxless] }), /explicit taxRate/);
  const zeroVat = validateManualInvoice({ ...manualInvoice(), lineItems: [{ title: 'Untaxed service', quantity: 1, unitPriceMinor: 10000, taxMinor: 0 }] });
  assert.equal(zeroVat.totalMinor, 10000);
});

test('manual invoice uses the existing integer tax rules and rejects inconsistent or unsafe amounts', () => {
  const calculated = validateManualInvoice({ ...manualInvoice(), lineItems: [{ title: 'Service', quantity: 3, unitPriceMinor: 1999, taxRate: 0.19 }] });
  assert.equal(calculated.lineItems[0].taxMinor, 1139);
  assert.equal(calculated.totalMinor, 7136);
  const inclusive = validateManualInvoice({ ...manualInvoice(), taxesIncluded: true, lineItems: [{ title: 'Service', quantity: 1, unitPriceMinor: 11900, taxRate: 0.19 }] });
  assert.equal(inclusive.lineItems[0].taxMinor, 1900);
  assert.equal(inclusive.totalMinor, 11900);
  for (const line of [
    { title: 'Service', quantity: 1, unitPriceMinor: 19.99, taxMinor: 0 },
    { title: 'Service', quantity: 0, unitPriceMinor: 100, taxMinor: 0 },
    { title: 'Service', quantity: 2, unitPriceMinor: Number.MAX_SAFE_INTEGER, taxMinor: 0 },
    { title: 'Service', quantity: 1, unitPriceMinor: 100, taxMinor: -1 },
    { title: 'Service', quantity: 1, unitPriceMinor: 100, discountMinor: 101, taxMinor: 0 },
    { title: 'Service', quantity: 1, unitPriceMinor: 10000, taxRate: 0.19, taxMinor: 1800 },
  ]) assert.throws(() => validateManualInvoice({ ...manualInvoice(), lineItems: [line] }), error => error.status === 400);
  assert.throws(() => validateManualInvoice({ ...manualInvoice(), totalMinor: 1 }), /do not reconcile/);
});

test('manual invoices keep customer language, configured template content and existing foreign-currency VAT guards', () => {
  const selected = { ...invoiceSeller(), template: { note: 'Invoice {{document_number}}', footer: 'Payment reference {{order_reference}}' } };
  const snapshot = createManualInvoiceSnapshot({ input: { ...manualInvoice(), customerLocale: 'fr-FR' }, settings: selected, number: 'INV-FR', issuedAt: '2026-11-30' });
  assert.equal(snapshot.language, 'fr-FR');
  assert.equal(snapshot.note, 'Invoice INV-FR');
  assert.match(snapshot.footer, /Consulting service/);
  assert.throws(() => createManualInvoiceSnapshot({ input: manualInvoice(), settings: { seller, ukVatSupply: true }, number: 'INV-UK', issuedAt: '2026-11-30' }), /vatInGbpMinor/);
  assert.throws(() => createManualInvoiceSnapshot({ input: manualInvoice(), settings: invoiceSeller(), number: 'INV-DATE', issuedAt: '2026-02-30' }), /valid date/);
});

test('manual invoice text remains literal escaped content and minor-unit currencies remain exact', () => {
  const input = manualInvoice(); input.customer.name = '<script>alert(1)</script>'; input.lineItems[0].title = '<img src=x onerror=alert(1)>';
  const snapshot = createManualInvoiceSnapshot({ input, settings: invoiceSeller(), number: 'INV-SAFE', issuedAt: '2026-11-30' });
  const html = renderDocumentHtml(snapshot);
  assert.doesNotMatch(html, /<script>|<img src=x/);
  assert.match(html, /&lt;script&gt;/);
  const kwd = validateManualInvoice({ ...manualInvoice(), currency: 'KWD', lineItems: [{ title: 'Service', quantity: 1, unitPriceMinor: 999, taxMinor: 0 }] });
  assert.equal(kwd.totalMinor, 999);
});

const referenceSettings = () => ({ ...invoiceSeller(), language: 'en', languageMode: 'fixed', template: { style: 'reference', showSku: true }, invoiceDetails: { brandName: 'Sample Fitness', taxNumber: 'TAX-SAMPLE', registrationNumber: 'REG-SAMPLE', phone: '+49 000 000', website: 'https://example.com', paymentTerms: 'Pay within 14 days.', paymentInstructions: 'Reference {{document_number}} / {{customer_name}}', bankName: 'Sample Bank', accountName: 'Sample Fitness GmbH', iban: 'DE00 SAMPLE ONLY', bic: 'SAMPLEBIC' } });

function latinPdfText(pdf) {
  let output = '';
  const source = pdf.toString('latin1');
  // PDFKit uses LF delimiters; a CR immediately before that LF can be the
  // final compressed byte and must not be stripped from the zlib stream.
  for (const match of source.matchAll(/stream\r?\n([\s\S]*?)\nendstream/g)) {
    let stream;
    try { stream = inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'); } catch { continue; }
    for (const part of stream.matchAll(/<([0-9a-f]+)>/gi)) output += Buffer.from(part[1], 'hex').toString('latin1');
    output += '\n';
  }
  return output;
}

test('reference snapshots freeze real company, payment and shipping metadata independently of settings', () => {
  const selected = referenceSettings(); const source = order();
  source.createdAt = '2026-11-01T08:00:00Z'; source.financialStatus = 'PAID';
  source.shippingAddress = { name: 'Delivery recipient', address: ['Delivery Road 3', 'Berlin'], countryCode: 'DE' };
  const snapshot = createInvoiceSnapshot({ order: source, settings: selected, number: 'RF-2026-0006' });
  assert.equal(snapshot.paymentStatus, 'PAID');
  assert.equal(snapshot.orderDate, '2026-11-01');
  assert.equal(snapshot.shippingAddress.name, 'Delivery recipient');
  assert.equal(snapshot.invoiceDetails.paymentInstructions, 'Reference RF-2026-0006 / Emma Example');
  selected.invoiceDetails.bankName = 'Edited bank'; selected.template.style = 'compact'; source.shippingAddress.address[0] = 'Edited address';
  assert.equal(snapshot.invoiceDetails.bankName, 'Sample Bank');
  assert.equal(snapshot.shippingAddress.address[0], 'Delivery Road 3');
  assert.equal(snapshot.template.style, 'reference');
  assert.throws(() => { snapshot.invoiceDetails.iban = 'EDITED'; }, TypeError);
  const manual = createManualInvoiceSnapshot({ input: manualInvoice(), settings: referenceSettings(), number: 'RF-2026-0007', issuedAt: '2026-12-02' });
  assert.equal(manual.paymentStatus, null);
  assert.equal(manual.orderDate, null);
  assert.equal(manual.shippingAddress, null, 'missing shipping address is never replaced by billing');
  assert.match(renderDocumentHtml(manual), /Not recorded/);
  assert.doesNotMatch(renderDocumentHtml(manual), />Paid</);
});

test('reference HTML shows exact net, VAT and gross columns without deducting allocated discounts twice', () => {
  const snapshot = createInvoiceSnapshot({ order: order(), settings: referenceSettings(), number: 'RF-2026-0006' });
  const html = renderDocumentHtml(snapshot);
  assert.match(html, /data-template-style="reference"/);
  for (const label of ['Billing address', 'Shipping address', 'Seller', 'Order information', 'Net \/ unit', 'VAT amount', 'Total incl\. VAT', 'VAT breakdown', 'Bank details']) assert.match(html, new RegExp(label));
  assert.match(html, /£90\.00/); // Discounted net price per unit, not original £100.
  assert.match(html, /£36\.00/); // VAT amount is labelled as VAT.
  assert.match(html, /£216\.00/); // Discounted gross line amount.
  assert.match(html, /£232\.00/); // Reconciled document total, unchanged.
  assert.match(html, /Discount already included \(net\)/);
  assert.match(html, /Shipping \(Rate not supplied\)/, 'shipping VAT is not assigned a guessed rate');
  assert.equal(snapshot.totalMinor, 23200);
  assert.match(html, /DE00 SAMPLE ONLY/);
  const french = createInvoiceSnapshot({ order: order(), settings: { ...referenceSettings(), language: 'fr' }, number: 'RF-FR' });
  assert.match(renderDocumentHtml(french), /Adresse de livraison/);
  const german = createInvoiceSnapshot({ order: order(), settings: { ...referenceSettings(), language: 'de' }, number: 'RF-DE' });
  assert.match(renderDocumentHtml(german), /Mehrwertsteuerübersicht/);
  assert.match(renderDocumentHtml(german), /USt-IdNr\./);
  assert.match(renderDocumentHtml(german), /USt\. %/);
  assert.doesNotMatch(renderDocumentHtml(german), /MwSt\.: DE123456789/);
});

test('reference fields and logos stay escaped, local and Unicode-aware', async () => {
  const selected = referenceSettings();
  const source = order(); source.customer.name = '<script>literal customer</script>';
  const snapshot = createInvoiceSnapshot({ order: source, settings: selected, number: 'RF-SAFE' });
  const html = renderDocumentHtml(snapshot);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;literal customer&lt;\/script&gt;/);
  assert.match(html, /Reference RF-SAFE \/ &lt;script&gt;/);
  for (const logoDataUrl of ['https://example.com/logo.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,ZXZpbA==']) assert.throws(() => createInvoiceSnapshot({ order: order(), settings: { ...selected, invoiceDetails: { logoDataUrl } }, number: 'RF-LOGO' }), /logo/i);
  const unicode = createInvoiceSnapshot({ order: order(), settings: { ...selected, invoiceDetails: { brandName: '示例公司' } }, number: 'RF-UNICODE' });
  await assert.rejects(renderDocumentPdf(unicode), error => error.code === 'PDF_FONT_REQUIRED');
});

test('reference PDFs paginate actual tables, repeat their headers and retain long text and final financial totals', async () => {
  const source = order(); source.currency = 'EUR'; source.shippingMinor = 0; source.shippingTaxMinor = 0;
  source.lineItems = Array.from({ length: 80 }, (_, i) => ({ title: `Training equipment ${i + 1} ${'Detailed description '.repeat(i === 0 ? 50 : 3)}END-${i + 1}`, sku: `SKU-${i + 1}`, quantity: 3, unitPriceMinor: 1000, discountMinor: 1, taxMinor: 570, taxRate: .19 }));
  source.totalMinor = 80 * 3569;
  const selected = referenceSettings(); selected.template.footer = 'FINAL FOOTER TOKEN - TEST ONLY';
  const snapshot = createInvoiceSnapshot({ order: source, settings: selected, number: 'PREVIEW-TABLE' });
  const pdf = await renderDocumentPdf(snapshot);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 3);
  const content = latinPdfText(pdf);
  assert.ok((content.match(/Description/g) ?? []).length > 2, 'continued pages repeat the real table header');
  assert.match(content, /END-1/); assert.match(content, /END-80/);
  assert.ok(content.includes('FINAL FOOTER TOKEN'), content.slice(-1500));
  assert.match(content, /Net unit amounts are rounded/);
  assert.match(content, /2,855\.20/);
  assert.equal(snapshot.totalMinor, 285520);
});

test('new reference metadata does not change classic or compact HTML or PDF output', async () => {
  for (const style of ['classic', 'compact']) {
    const base = { ...settings, template: { style } };
    const old = createInvoiceSnapshot({ order: order(), settings: base, number: `INV-${style}` });
    const enriched = createInvoiceSnapshot({ order: { ...order(), paymentStatus: 'PAID', createdAt: '2026-11-01', shippingAddress: { name: 'Other recipient', address: ['Delivery Road'] } }, settings: { ...base, invoiceDetails: referenceSettings().invoiceDetails }, number: `INV-${style}` });
    assert.equal(renderDocumentHtml(old), renderDocumentHtml(enriched));
    assert.deepEqual(await renderDocumentPdf(old), await renderDocumentPdf(enriched));
  }
});

test('reference PDF completes with the real Unicode font and a large validated PNG while a normal invoice stays on one page', async () => {
  const crc = buffer => { let value = 0xffffffff; for (const byte of buffer) { value ^= byte; for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0); } return (value ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const name = Buffer.from(type), length = Buffer.alloc(4), checksum = Buffer.alloc(4); length.writeUInt32BE(data.length); checksum.writeUInt32BE(crc(Buffer.concat([name, data]))); return Buffer.concat([length, name, data, checksum]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  const metadata = Array.from({ length: 14 }, (_, index) => chunk('tEXt', Buffer.concat([Buffer.from(`Fixture${index}\0`), Buffer.alloc(15000, 65)])));
  const logoDataUrl = 'data:image/png;base64,' + Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...metadata, chunk('IDAT', deflateSync(Buffer.from([0, 23, 103, 78, 255]))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
  const input = manualInvoice();
  input.customer.name = 'Sample / 示例客户';
  input.lineItems.push({ title: 'Sample accessories / 示例配件', sku: 'SAMPLE-02', quantity: 2, unitPriceMinor: 2500, taxMinor: 950, taxRate: .19 });
  const selected = referenceSettings(); selected.language = 'de'; selected.template.footer = 'TEST ONLY - fictional data'; selected.invoiceDetails.logoDataUrl = logoDataUrl;
  const snapshot = createManualInvoiceSnapshot({ input, settings: selected, number: 'RF-2026-0006', issuedAt: '2026-12-02' });
  const pdf = await renderDocumentPdf(snapshot, { font: new URL('../server/assets/fonts/NotoSansSC.ttf', import.meta.url).pathname });
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length, 1);
  assert.match(pdf.toString('latin1'), /Helvetica/);
  assert.match(latinPdfText(pdf), /RF-2026-0006/);
  assert.equal(snapshot.invoiceDetails.logoDataUrl, logoDataUrl);
});
