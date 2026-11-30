import test from 'node:test';
import assert from 'node:assert/strict';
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
