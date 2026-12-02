/**
 * Financial document domain. No persistence or network calls.
 *
 * Canonical orders use integer minor units, never decimal prices:
 * { id, name, currency, issuedAt, taxesIncluded, customer, lineItems: [
 *   { id, title, sku, quantity, unitPriceMinor, discountMinor, taxMinor, taxRate }
 * ], shippingMinor, shippingTaxMinor, totalMinor? }
 * Shopify GraphQL orders with MoneyBag fields and nodes/edges are also accepted.
 * A credit needs an explicit `order.refund` (GraphQL Refund) or `order.refundId`
 * plus canonical amounts for that refund. A whole order is never silently
 * converted into a full credit. Returned snapshots are detached and frozen.
 */
import { validateDocumentTemplate, validateDocumentDelivery, validateInvoiceDetails, interpolateTemplate, resolveDocumentLanguage } from './communication-settings.js';

const TYPES = new Set(['invoice', 'credit', 'quote']);
const TEXT = {
  en: { invoice: 'INVOICE', credit: 'CREDIT NOTE', quote: 'QUOTATION', from: 'From', bill: 'Bill to', number: 'Number', issued: 'Issue date', supply: 'Supply date', reference: 'Order / reference', original: 'Original invoice', description: 'Description', quantity: 'Qty', net: 'Net amount', vat: 'VAT', subtotal: 'Items, excluding VAT', shipping: 'Delivery, excluding VAT', total: 'Total', taxGbp: 'VAT total in GBP', valid: 'Valid until' },
  de: { invoice: 'RECHNUNG', credit: 'GUTSCHRIFT', quote: 'ANGEBOT', from: 'Von', bill: 'Rechnung an', number: 'Nummer', issued: 'Ausstellungsdatum', supply: 'Leistungsdatum', reference: 'Bestellung / Referenz', original: 'Ursprüngliche Rechnung', description: 'Beschreibung', quantity: 'Menge', net: 'Nettobetrag', vat: 'MwSt.', subtotal: 'Artikel ohne MwSt.', shipping: 'Versand ohne MwSt.', total: 'Gesamt', taxGbp: 'MwSt. gesamt in GBP', valid: 'Gültig bis' },
  fr: { invoice: 'FACTURE', credit: 'AVOIR', quote: 'DEVIS', from: 'Émetteur', bill: 'Facturé à', number: 'Numéro', issued: "Date d’émission", supply: 'Date de livraison', reference: 'Commande / référence', original: 'Facture initiale', description: 'Description', quantity: 'Qté', net: 'Montant HT', vat: 'TVA', subtotal: 'Articles HT', shipping: 'Livraison HT', total: 'Total', taxGbp: 'TVA totale en GBP', valid: "Valable jusqu’au" },
};

function invalid(message) {
  const error = new TypeError(message);
  error.code = 'VALIDATION_ERROR';
  error.status = 400;
  throw error;
}

const text = (value, max = 1000) => String(value ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max).trim();
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = value => Array.isArray(value) ? value : value?.nodes ?? value?.edges?.map(edge => edge.node) ?? [];

function integer(value, name, { signed = false } = {}) {
  if (!Number.isSafeInteger(value) || (!signed && value < 0)) invalid(`${name} must be a ${signed ? '' : 'non-negative '}safe integer in minor units`);
  return value;
}

function sum(values, name = 'amount') {
  return integer(values.reduce((total, value) => total + value, 0), name, { signed: true });
}

function currencyCode(value) {
  const currency = String(value ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) invalid('currency must be an ISO 4217 currency code');
  return currency;
}

function precision(currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
}

function moneyMinor(value, currency, name) {
  if (value == null) invalid(`${name} is required`);
  const candidates = value.presentmentMoney || value.shopMoney ? [value.presentmentMoney, value.shopMoney].filter(Boolean) : [value];
  const money = candidates.find(candidate => candidate.currencyCode === currency);
  if (!money) invalid(`${name} currency does not match ${currency}`);
  if (!/^-?\d+(\.\d+)?$/.test(String(money.amount))) invalid(`${name} must contain a decimal money amount`);
  const raw = String(money.amount);
  const negative = raw.startsWith('-');
  const [whole, fraction = ''] = raw.replace(/^-/, '').split('.');
  const digits = precision(currency);
  if (fraction.slice(digits).replace(/0/g, '')) invalid(`${name} has sub-minor-unit precision`);
  const amount = BigInt(whole) * 10n ** BigInt(digits) + BigInt((fraction.slice(0, digits).padEnd(digits, '0')) || '0');
  return integer(Number(negative ? -amount : amount), name, { signed: true });
}

function date(value, name, required = true) {
  if (!value && !required) return null;
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T[^\s]+)?$/.test(String(value)) || Number.isNaN(Date.parse(value))) invalid(`${name} must be an ISO date`);
  const result = String(value).slice(0, 10);
  if (new Date(`${result}T00:00:00Z`).toISOString().slice(0, 10) !== result) invalid(`${name} is not a valid date`);
  return result;
}

function party(input = {}) {
  const address = input.address ?? input;
  const addressLines = typeof address === 'string' ? address.split(/\r?\n/) : Array.isArray(address) ? address : [address.address1, address.address2, [address.zip ?? address.postalCode, address.city].filter(Boolean).join(' '), address.province, address.country];
  return {
    name: text([input.legalName, input.companyName, input.company, input.name, input.displayName, [input.firstName, input.lastName].filter(Boolean).join(' ')].find(value => text(value)), 250),
    email: text(input.email ?? input.defaultEmailAddress?.emailAddress, 254),
    address: addressLines.filter(Boolean).map(line => text(line, 300)),
    countryCode: text(input.countryCode ?? address.countryCodeV2 ?? address.countryCode, 2).toUpperCase(),
    vatNumber: text(input.vatNumber ?? input.taxNumber ?? '', 100),
  };
}

function taxRate(value) {
  if (value == null || value === '') return null;
  const rate = Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) invalid('taxRate must be a decimal between 0 and 1');
  return rate;
}

function quoteTax(base, rate, included) {
  // Integer arithmetic with a bounded decimal rate: no floating point prices.
  const units = BigInt(Math.round(rate * 1_000_000));
  const denominator = 1_000_000n + (included ? units : 0n);
  return Number((BigInt(base) * units + denominator / 2n) / denominator);
}

function normalizeLine(line, index, { currency, taxesIncluded, quote = false }) {
  const quantity = integer(line.quantity, `lineItems[${index}].quantity`);
  if (quantity < 1) invalid('line item quantity must be at least one');
  const title = text(line.title ?? line.description ?? line.name, 1000);
  if (!title) invalid('line item title is required');
  const graphql = line.originalUnitPriceSet != null || line.originalTotalSet != null;
  const unitPriceMinor = integer(graphql ? moneyMinor(line.originalUnitPriceSet, currency, 'originalUnitPriceSet') : line.unitPriceMinor, 'unitPriceMinor');
  const originalMinor = integer(graphql && line.originalTotalSet ? moneyMinor(line.originalTotalSet, currency, 'originalTotalSet') : line.lineTotalMinor ?? unitPriceMinor * quantity, 'line original amount');
  if (quote && line.lineTotalMinor != null && originalMinor !== unitPriceMinor * quantity) invalid('Quote lineTotalMinor must equal unitPriceMinor multiplied by quantity');
  const discountMinor = graphql ? sum(list(line.discountAllocations).map(discount => moneyMinor(discount.allocatedAmountSet, currency, 'discount allocation'))) : integer(line.discountMinor ?? 0, 'discountMinor');
  if (discountMinor < 0 || discountMinor > originalMinor) invalid('line discount must not exceed the line amount');
  const afterDiscount = originalMinor - discountMinor;
  const rate = taxRate(line.taxRate);
  let taxes;
  if (graphql) {
    if (!Array.isArray(line.taxLines)) invalid('Shopify lineItems must include taxLines');
    taxes = line.taxLines.map(tax => ({ title: text(tax.title ?? 'VAT', 100), rate: taxRate(tax.rate), taxMinor: integer(moneyMinor(tax.priceSet, currency, 'tax line'), 'tax line') }));
  } else if (Array.isArray(line.taxes)) {
    taxes = line.taxes.map(tax => ({ title: text(tax.title ?? 'VAT', 100), rate: taxRate(tax.rate), taxMinor: integer(tax.taxMinor, 'tax line') }));
    if (line.taxMinor != null && integer(line.taxMinor, 'taxMinor') !== sum(taxes.map(tax => tax.taxMinor))) invalid('Line tax breakdown does not reconcile');
  } else {
    if (line.taxMinor == null && rate > 0 && !quote) invalid('taxMinor is required for a taxed invoice line');
    const amount = line.taxMinor == null && rate != null && quote ? quoteTax(afterDiscount, rate, taxesIncluded) : integer(line.taxMinor ?? 0, 'taxMinor');
    taxes = amount || rate != null ? [{ title: text(line.taxTitle ?? 'VAT', 100), rate, taxMinor: amount }] : [];
  }
  const taxMinor = integer(sum(taxes.map(tax => tax.taxMinor)), 'line tax');
  const netMinor = afterDiscount - (taxesIncluded ? taxMinor : 0);
  if (netMinor < 0) invalid('tax must not exceed the tax-inclusive line amount');
  return { id: text(line.id ?? index + 1, 150), title, sku: text(line.sku, 200), quantity, unitPriceMinor, discountMinor, netMinor, taxMinor, grossMinor: integer(netMinor + taxMinor, 'line gross'), taxes };
}

function normalizeOrder(order, type) {
  const currency = currencyCode(order.currency ?? order.presentmentCurrencyCode ?? order.currencyCode);
  const taxesIncluded = order.taxesIncluded === true;
  if (type === 'credit' && order.refund) return normalizeRefund(order, currency);
  if (type === 'credit' && !order.refundId && !order.sourceRefundId) invalid('A credit requires refundId and amounts for that refund, or an explicit Shopify refund');
  const rawLines = list(order.lineItems ?? order.items);
  if (!rawLines.length) invalid('At least one line item is required');
  if (order.lineItems?.pageInfo?.hasNextPage) invalid('All order line items must be fetched before issuing a document');
  const lines = rawLines.map((line, index) => normalizeLine(line, index, { currency, taxesIncluded, quote: type === 'quote' }));
  let shippingMinor = order.shippingMinor;
  let shippingTaxMinor = order.shippingTaxMinor;
  if (shippingMinor == null && order.shippingLines != null) {
    const shippingLines = list(order.shippingLines);
    shippingMinor = sum(shippingLines.map(line => {
      const original = moneyMinor(line.originalPriceSet ?? line.discountedPriceSet, currency, 'shipping price');
      return line.originalPriceSet ? original - sum(list(line.discountAllocations).map(discount => moneyMinor(discount.allocatedAmountSet, currency, 'shipping discount'))) : original;
    }));
    shippingTaxMinor = sum(shippingLines.flatMap(line => list(line.taxLines)).map(tax => moneyMinor(tax.priceSet, currency, 'shipping tax')));
  }
  if (shippingMinor == null && order.totalShippingPriceSet) {
    shippingMinor = moneyMinor(order.totalShippingPriceSet, currency, 'shipping total');
    if (shippingMinor > 0 && shippingTaxMinor == null) invalid('shippingTaxMinor or shippingLines with taxLines is required');
  }
  shippingMinor = integer(shippingMinor ?? 0, 'shippingMinor');
  shippingTaxMinor = integer(shippingTaxMinor ?? 0, 'shippingTaxMinor');
  const shippingNetMinor = shippingMinor - (taxesIncluded ? shippingTaxMinor : 0);
  if (shippingNetMinor < 0) invalid('Shipping tax exceeds the shipping amount');
  const subtotalMinor = sum(lines.map(line => line.netMinor));
  const taxMinor = sum([...lines.map(line => line.taxMinor), shippingTaxMinor]);
  const otherChargesMinor = integer(order.otherChargesMinor ?? 0, 'otherChargesMinor');
  const totalMinor = sum([subtotalMinor, shippingNetMinor, taxMinor, otherChargesMinor]);
  const expected = order.totalMinor ?? (order.originalTotalPriceSet ? moneyMinor(order.originalTotalPriceSet, currency, 'originalTotalPriceSet') : order.totalPriceSet ? moneyMinor(order.totalPriceSet, currency, 'totalPriceSet') : null);
  if (expected != null && integer(expected, 'totalMinor') !== totalMinor) invalid('Order totals do not reconcile; fetch all discounts, taxes, shipping and additional charges');
  if (order.totalTaxSet && moneyMinor(order.totalTaxSet, currency, 'totalTaxSet') !== taxMinor) invalid('Order tax totals do not reconcile');
  return { currency, taxesIncluded, lines, subtotalMinor, shippingNetMinor, shippingTaxMinor, otherChargesMinor, taxMinor, totalMinor, sourceRefundId: text(order.refundId ?? order.sourceRefundId, 150) || null };
}

function normalizeRefund(order, currency) {
  const refund = order.refund;
  if (!refund.id) invalid('Shopify refund.id is required');
  if (refund.refundLineItems?.pageInfo?.hasNextPage || refund.refundShippingLines?.pageInfo?.hasNextPage) invalid('All refund lines must be fetched');
  const lines = list(refund.refundLineItems).map((entry, index) => {
    const netMinor = integer(moneyMinor(entry.subtotalSet, currency, 'refund subtotal'), 'refund subtotal');
    const taxMinor = integer(moneyMinor(entry.totalTaxSet, currency, 'refund tax'), 'refund tax');
    const quantity = integer(entry.quantity, 'refund quantity');
    if (!quantity) invalid('Refund quantity must be at least one');
    return { id: text(entry.id ?? index + 1, 150), title: text(entry.lineItem?.title ?? entry.lineItem?.name ?? 'Refund', 1000), sku: text(entry.lineItem?.sku, 200), quantity, unitPriceMinor: Math.round(netMinor / quantity), discountMinor: 0, netMinor, taxMinor, grossMinor: netMinor + taxMinor, taxes: taxMinor ? [{ title: 'VAT', rate: null, taxMinor }] : [] };
  });
  const shipping = list(refund.refundShippingLines);
  let shippingNetMinor = sum(shipping.map(line => moneyMinor(line.subtotalAmountSet, currency, 'shipping refund')));
  const shippingTaxMinor = sum(shipping.map(line => moneyMinor(line.taxAmountSet, currency, 'shipping refund tax')));
  let subtotalMinor = sum(lines.map(line => line.netMinor));
  const taxMinor = sum([...lines.map(line => line.taxMinor), shippingTaxMinor]);
  const expectedTotal = refund.totalRefundedSet ? integer(moneyMinor(refund.totalRefundedSet, currency, 'totalRefundedSet'), 'totalRefundedSet') : null;
  // Preserve the explicitly refunded amount. Some normalized sources expose
  // inclusive subtotals; identify that representation by its reconciled total
  // rather than assuming every tax-inclusive order uses the same API shape.
  const includesTax = refund.subtotalsIncludeTax === true || (refund.subtotalsIncludeTax == null && order.taxesIncluded === true && taxMinor > 0 && expectedTotal === subtotalMinor + shippingNetMinor);
  if (includesTax) {
    for (const line of lines) {
      line.netMinor = integer(line.netMinor - line.taxMinor, 'refunded net amount');
      line.unitPriceMinor = Math.round(line.netMinor / line.quantity);
      line.grossMinor = line.netMinor + line.taxMinor;
    }
    subtotalMinor = sum(lines.map(line => line.netMinor));
    shippingNetMinor = integer(shippingNetMinor - shippingTaxMinor, 'shipping refund net amount');
  }
  const totalMinor = sum([subtotalMinor, shippingNetMinor, taxMinor]);
  if (!lines.length && !shipping.length) invalid('Refund must contain explicit refunded line or shipping amounts');
  if (expectedTotal != null && expectedTotal !== totalMinor) invalid('Refund total does not reconcile; normalize refund adjustments, duties or failed payment transactions explicitly');
  return { currency, taxesIncluded: false, lines, subtotalMinor, shippingNetMinor, shippingTaxMinor, otherChargesMinor: 0, taxMinor, totalMinor, sourceRefundId: text(refund.id, 150) };
}

function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

/** Validate and detach a canonical quote. Prices are integer minor units. */
export function validateQuote(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Quote must be an object');
  const cloned = structuredClone(input);
  const normalized = normalizeOrder(cloned, 'quote');
  const customer = party(cloned.customer);
  if (!customer.name) invalid('Quote customer name is required');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(customer.email) || /[\r\n]/.test(customer.email)) invalid('Quote customer email is invalid');
  if (cloned.validUntil) date(cloned.validUntil, 'validUntil');
  return { ...cloned, currency: normalized.currency, customer, lineItems: list(cloned.lineItems ?? cloned.items).map((line, index) => ({ ...line, taxMinor: normalized.lines[index].taxMinor })), totalMinor: normalized.totalMinor };
}

function manualObject(value, allowed, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${name} must be an object`);
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid(`${name} contains unsupported fields`);
}

function manualText(value, name, max, { required = false, multiline = false } = {}) {
  if (value == null && !required) return '';
  if (typeof value !== 'string') invalid(`${name} must be text`);
  if ((multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(value)) invalid(`${name} contains invalid control characters`);
  const result = value.normalize('NFC').trim();
  if (result.length > max) invalid(`${name} is too long`);
  if (required && !result) invalid(`${name} is required`);
  return result;
}

function manualParty(input, name, { requireCountry = false } = {}) {
  manualObject(input, ['name', 'email', 'address', 'countryCode', 'vatNumber'], name);
  const result = { name: manualText(input.name, `${name} name`, 250, { required: true }), email: manualText(input.email, `${name} email`, 254), address: [], countryCode: '', vatNumber: manualText(input.vatNumber, `${name} VAT number`, 100) };
  if (!Array.isArray(input.address) || !input.address.length || input.address.length > 10) invalid(`${name} billing address is required`);
  result.address = input.address.map(line => manualText(line, `${name} address line`, 300)).filter(Boolean);
  if (!result.address.length) invalid(`${name} billing address is required`);
  if (result.email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(result.email)) invalid(`${name} email is invalid`);
  if (input.countryCode != null && input.countryCode !== '') {
    result.countryCode = manualText(input.countryCode, `${name} country code`, 2).toUpperCase();
    if (!/^[A-Z]{2}$/.test(result.countryCode)) invalid(`${name} country code must be an ISO country code`);
  }
  if (requireCountry && !result.countryCode) invalid(`${name} country code is required`);
  return result;
}

/** Require explicit seller details before issuing invoices or enabling automatic issuance. */
export function validateInvoiceSeller(settings = {}) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) invalid('Invoice settings must be an object');
  return manualParty(settings.seller ?? settings.legalEntity ?? settings, 'Invoice seller', { requireCountry: true });
}

/** Validate manually entered invoice amounts; no order, number or quote is fabricated. */
export function validateManualInvoice(input) {
  manualObject(input, ['customer', 'currency', 'customerLocale', 'reference', 'note', 'supplyDate', 'taxesIncluded', 'lineItems', 'shippingMinor', 'shippingTaxMinor', 'totalMinor'], 'Manual invoice');
  const currency = currencyCode(input.currency);
  if (!Intl.supportedValuesOf('currency').includes(currency)) invalid('Manual invoice currency must be a supported ISO currency code');
  if (input.taxesIncluded !== undefined && typeof input.taxesIncluded !== 'boolean') invalid('Manual invoice taxesIncluded must be a boolean');
  const taxesIncluded = input.taxesIncluded === true;
  if (!Array.isArray(input.lineItems) || !input.lineItems.length || input.lineItems.length > 200) invalid('Manual invoice needs between one and 200 line items');
  const lineItems = input.lineItems.map((source, index) => {
    manualObject(source, ['title', 'sku', 'quantity', 'unitPriceMinor', 'discountMinor', 'taxMinor', 'taxRate', 'taxTitle'], 'Manual invoice line');
    const line = { title: manualText(source.title, 'Invoice line title', 1000, { required: true }), sku: manualText(source.sku, 'Invoice line SKU', 200), quantity: integer(source.quantity, 'Invoice line quantity'), unitPriceMinor: integer(source.unitPriceMinor, 'Invoice line unitPriceMinor'), discountMinor: integer(source.discountMinor === undefined ? 0 : source.discountMinor, 'Invoice line discountMinor') };
    if (line.quantity < 1) invalid('Invoice line quantity must be at least one');
    const base = integer(line.unitPriceMinor * line.quantity, 'Invoice line original amount');
    if (line.discountMinor > base) invalid('Invoice line discount must not exceed the line amount');
    if (source.taxRate !== undefined) {
      if (typeof source.taxRate !== 'number') invalid('Invoice line taxRate must be a decimal between 0 and 1');
      line.taxRate = taxRate(source.taxRate);
      if (source.taxMinor != null && integer(source.taxMinor, 'Invoice line taxMinor') !== quoteTax(base - line.discountMinor, line.taxRate, taxesIncluded)) invalid('Invoice line tax amount does not reconcile with its tax rate');
    }
    if (source.taxMinor === undefined && source.taxRate === undefined) invalid('Invoice line taxMinor or an explicit taxRate is required');
    if (source.taxMinor !== undefined) line.taxMinor = integer(source.taxMinor, 'Invoice line taxMinor');
    if (source.taxTitle !== undefined) line.taxTitle = manualText(source.taxTitle, 'Invoice line tax title', 100);
    return line;
  });
  const result = { customer: manualParty(input.customer, 'Invoice customer'), currency, taxesIncluded, lineItems, shippingMinor: integer(input.shippingMinor === undefined ? 0 : input.shippingMinor, 'Invoice shippingMinor'), shippingTaxMinor: integer(input.shippingTaxMinor === undefined ? 0 : input.shippingTaxMinor, 'Invoice shippingTaxMinor'), reference: manualText(input.reference, 'Invoice reference', 200) };
  if (input.note !== undefined) result.note = manualText(input.note, 'Invoice note', 4000, { multiline: true });
  if (input.customerLocale != null && input.customerLocale !== '') {
    const requested = manualText(input.customerLocale, 'Invoice customer locale', 30);
    try { result.customerLocale = Intl.getCanonicalLocales(requested)[0]; } catch { invalid('Invoice customer locale is invalid'); }
    if (!result.customerLocale) invalid('Invoice customer locale is invalid');
  }
  if (input.supplyDate !== undefined && input.supplyDate !== '') result.supplyDate = date(input.supplyDate, 'supplyDate');
  if (input.totalMinor !== undefined) result.totalMinor = integer(input.totalMinor, 'Invoice totalMinor');
  // Reuse quote arithmetic only to compute an explicitly supplied tax rate.
  // The issued result is validated again as an invoice with explicit taxMinor.
  const normalized = normalizeOrder(result, 'quote');
  result.lineItems = result.lineItems.map((line, index) => ({ ...line, taxMinor: normalized.lines[index].taxMinor }));
  result.totalMinor = normalized.totalMinor;
  return structuredClone(result);
}

/** Issue a true invoice snapshot using the caller's invoice-series number. */
export function createManualInvoiceSnapshot({ input, settings = {}, number, issuedAt = new Date().toISOString() } = {}) {
  const seller = validateInvoiceSeller(settings);
  if (typeof number === 'string' && /^(?:QUO|QUOTE|PREVIEW)(?:-|\b)/i.test(number)) invalid('Manual invoices require an invoice-series number');
  const validated = validateManualInvoice(input);
  const actualIssuedAt = date(issuedAt, 'issuedAt');
  const snapshotSettings = { ...settings, seller, issuedAt: actualIssuedAt };
  const snapshot = createInvoiceSnapshot({ order: { ...validated, id: '', name: validated.reference, issuedAt: actualIssuedAt }, settings: snapshotSettings, number, type: 'invoice' });
  return freeze({ ...snapshot, source: 'manual' });
}

export function createInvoiceSnapshot({ order, settings = {}, number, type = 'invoice' } = {}) {
  if (!TYPES.has(type)) invalid('Document type must be invoice, credit or quote');
  if (!order || typeof order !== 'object') invalid('order is required');
  if (typeof number !== 'string' || number.length > 100) invalid('A document number of at most 100 characters is required');
  const documentNumber = text(number, 100);
  if (!documentNumber || /[\r\n]/.test(documentNumber)) invalid('A document number is required');
  const normalized = normalizeOrder(order, type);
  const seller = party(settings.seller ?? settings.legalEntity ?? settings);
  if (!seller.name) invalid('settings.seller.name is required');
  const customer = party(order.billingAddress ? { ...order.customer, ...order.billingAddress, email: order.email ?? order.customer?.email, vatNumber: order.customer?.vatNumber } : order.customer);
  if (!customer.name) invalid('Customer name or billing address name is required');
  const issuedAt = date(settings.issuedAt ?? order.issuedAt ?? order.refund?.createdAt ?? order.processedAt ?? order.createdAt, 'issuedAt');
  const language = text(resolveDocumentLanguage(settings, order.customerLocale), 30);
  try { Intl.getCanonicalLocales(language); } catch { invalid('Invalid document language'); }
  const template = validateDocumentTemplate(settings.template ?? {});
  const templateValues = { shop_name: seller.name, customer_name: customer.name, document_number: documentNumber, document_type: (TEXT[language.split('-')[0]] ?? TEXT.en)[type], order_reference: text(order.name ?? order.reference ?? order.id, 200) };
  const invoiceDetails = validateInvoiceDetails(settings.invoiceDetails ?? {});
  for (const key of ['paymentTerms', 'paymentInstructions']) invoiceDetails[key] = interpolateTemplate(invoiceDetails[key], templateValues);
  const hasTemplateNote = Object.hasOwn(settings.template ?? {}, 'note');
  const hasTemplateFooter = Object.hasOwn(settings.template ?? {}, 'footer');
  const note = order.note ?? (hasTemplateNote ? interpolateTemplate(template.note, templateValues) : settings.note);
  const footer = hasTemplateFooter ? interpolateTemplate(template.footer, templateValues) : settings.footer;
  const sign = type === 'credit' ? -1 : 1;
  const warnings = [];
  const vatInGbpMinor = settings.vatInGbpMinor ?? order.vatInGbpMinor;
  if (vatInGbpMinor != null) integer(vatInGbpMinor, 'vatInGbpMinor');
  if (settings.ukVatSupply === true && normalized.currency !== 'GBP' && normalized.taxMinor > 0 && vatInGbpMinor == null) invalid('UK VAT supplies invoiced in foreign currency need vatInGbpMinor and a recorded conversion basis');
  if (settings.ukVatSupply === true && normalized.currency !== 'GBP' && normalized.taxMinor > 0 && !settings.vatConversion?.source) invalid('VAT GBP conversion source is required');
  if (seller.countryCode === 'GB' && normalized.currency !== 'GBP' && normalized.taxMinor > 0 && vatInGbpMinor == null) warnings.push('REVIEW_UK_VAT_GBP_REQUIREMENT');
  const totals = Object.fromEntries(['subtotalMinor', 'shippingNetMinor', 'shippingTaxMinor', 'otherChargesMinor', 'taxMinor', 'totalMinor'].map(key => [key, integer(normalized[key] * sign, key, { signed: true })]));
  const lines = normalized.lines.map(line => ({ ...line, ...Object.fromEntries(['unitPriceMinor', 'discountMinor', 'netMinor', 'taxMinor', 'grossMinor'].map(key => [key, line[key] * sign])), taxes: line.taxes.map(tax => ({ ...tax, taxMinor: tax.taxMinor * sign })) }));
  const snapshot = {
    version: 1, type, number: documentNumber, orderId: text(order.id, 150), orderReference: text(order.name ?? order.reference ?? order.id, 200),
    sourceRefundId: normalized.sourceRefundId, originalInvoiceNumber: text(settings.originalInvoiceNumber ?? order.originalInvoiceNumber, 100) || null,
    currency: normalized.currency, shopCurrency: currencyCode(order.shopCurrency ?? order.currencyCode ?? normalized.currency), language, issuedAt, supplyDate: date(order.supplyDate ?? settings.supplyDate, 'supplyDate', false), validUntil: date(order.validUntil, 'validUntil', false),
    seller, customer, shippingAddress: order.shippingAddress ? party(order.shippingAddress) : null,
    paymentStatus: text(order.paymentStatus ?? order.financialStatus ?? order.displayFinancialStatus, 50) || null,
    orderDate: date(order.orderDate ?? order.createdAt, 'orderDate', false),
    invoiceDetails,
    taxesIncluded: normalized.taxesIncluded, lines, totals,
    totalMinor: totals.totalMinor, vatInGbpMinor: vatInGbpMinor == null ? null : vatInGbpMinor * sign,
    vatConversion: settings.vatConversion ? { source: text(settings.vatConversion.source, 200), date: date(settings.vatConversion.date, 'vatConversion.date', false), rate: text(settings.vatConversion.rate, 80) } : null,
    template, note: text(note, 4000), footer: text(footer, 2000), warnings,
  };
  return freeze(structuredClone(snapshot));
}

function labels(snapshot) { return TEXT[snapshot.language?.split('-')[0]] ?? TEXT.en; }
function money(value, snapshot, currency = snapshot.currency) { return new Intl.NumberFormat(snapshot.language ?? 'en', { style: 'currency', currency }).format(value / 10 ** precision(currency)); }
function rateLabel(line) { return [...new Set(line.taxes.map(tax => tax.rate == null ? '—' : `${Number((tax.rate * 100).toFixed(4))}%`))].join(' / ') || '—'; }
function partyHtml(value) { return `<strong>${escape(value.name)}</strong>${value.address.map(line => `<div>${escape(line)}</div>`).join('')}${value.email ? `<div>${escape(value.email)}</div>` : ''}${value.vatNumber ? `<div>VAT: ${escape(value.vatNumber)}</div>` : ''}`; }

const EMAIL_TEXT = {
  en: { invoice: 'Invoice', credit: 'Credit note', quote: 'Quotation', greeting: 'Hello', attached: 'Your document is attached as a PDF.' },
  de: { invoice: 'Rechnung', credit: 'Gutschrift', quote: 'Angebot', greeting: 'Guten Tag', attached: 'Ihr Dokument finden Sie als PDF im Anhang.' },
  fr: { invoice: 'Facture', credit: 'Avoir', quote: 'Devis', greeting: 'Bonjour', attached: 'Votre document est joint au format PDF.' },
};

/** Render only email content. The worker supplies the verified sender and PDF attachment. */
export function renderDocumentEmail(snapshot, delivery = {}) {
  const template = validateDocumentDelivery(delivery);
  const appearance = validateDocumentTemplate(snapshot.template ?? {});
  const copy = EMAIL_TEXT[snapshot.language?.split('-')[0]] ?? EMAIL_TEXT.en;
  const values = { shop_name: snapshot.seller.name, customer_name: snapshot.customer.name, document_number: snapshot.number, document_type: copy[snapshot.type], order_reference: snapshot.orderReference };
  const subject = (template.subject ? interpolateTemplate(template.subject, values) : `${copy[snapshot.type]} ${snapshot.number}`).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 250);
  const body = template.body ? interpolateTemplate(template.body, values) : `${copy.greeting} ${snapshot.customer.name},\n\n${copy.attached}\n\n${snapshot.seller.name}`;
  const html = `<!doctype html><html lang="${escape(snapshot.language)}"><head><meta charset="utf-8"></head><body style="margin:0;background:#f4f6f4;font:15px/1.6 Arial,sans-serif;color:#19372c"><main style="max-width:600px;margin:24px auto;padding:32px;background:white;border-top:4px solid ${appearance.accentColor}"><strong>${escape(snapshot.seller.name)}</strong><h1>${escape(copy[snapshot.type])} ${escape(snapshot.number)}</h1><p>${escape(body).replace(/\r?\n/g, '<br>')}</p></main></body></html>`;
  return { subject, html, text: body };
}

const REFERENCE_TEXT = {
  en: { invoice: 'Invoice', credit: 'Credit note', quote: 'Quotation', payment: 'Payment status', paid: 'Paid', pending: 'Pending', authorized: 'Authorized', partially_paid: 'Partially paid', partially_refunded: 'Partially refunded', refunded: 'Refunded', voided: 'Voided', unknown: 'Not recorded', soldBy: 'Sold by', billing: 'Billing address', shipping: 'Shipping address', seller: 'Seller', missingShipping: 'Not provided', order: 'Order information', orderDate: 'Order date', orderReference: 'Order number / reference', details: 'Invoice details', quantity: 'Qty', unitNet: 'Net / unit', taxRate: 'VAT rate', taxAmount: 'VAT amount', lineGross: 'Total incl. VAT', discount: 'Discounts already included', discountNet: 'Discount already included (net)', discountGross: 'Discount already included (incl. VAT)', shippingLine: 'Shipping', other: 'Other charges', breakdown: 'VAT breakdown', taxable: 'Taxable net amount', unspecified: 'Rate not supplied', noTax: 'No VAT charged', rounded: 'Net unit amounts are rounded for display. Line totals and the invoice total are authoritative.', taxNumber: 'Tax number', registrationNumber: 'Registration number', phone: 'Phone', website: 'Website', paymentTerms: 'Payment terms', paymentInstructions: 'Payment instructions', bankName: 'Bank', accountName: 'Account holder', bankDetails: 'Bank details', continued: 'continued', page: 'Page', preview: 'SAMPLE / PREVIEW' },
  de: { invoice: 'Rechnung', credit: 'Gutschrift', quote: 'Angebot', payment: 'Zahlungsstatus', paid: 'Bezahlt', pending: 'Ausstehend', authorized: 'Autorisiert', partially_paid: 'Teilweise bezahlt', partially_refunded: 'Teilweise erstattet', refunded: 'Erstattet', voided: 'Storniert', unknown: 'Nicht erfasst', soldBy: 'Verkauft von', billing: 'Rechnungsadresse', shipping: 'Lieferadresse', seller: 'Verkäufer', missingShipping: 'Nicht angegeben', order: 'Bestellinformationen', orderDate: 'Bestelldatum', orderReference: 'Bestellnummer / Referenz', details: 'Rechnungsdetails', quantity: 'Menge', unitNet: 'Netto / Stück', taxRate: 'MwSt.-Satz', taxAmount: 'MwSt.-Betrag', lineGross: 'Gesamt inkl. MwSt.', discount: 'Bereits enthaltene Rabatte', discountNet: 'Rabatt bereits enthalten (netto)', discountGross: 'Rabatt bereits enthalten (inkl. MwSt.)', shippingLine: 'Versand', other: 'Sonstige Kosten', breakdown: 'Mehrwertsteuerübersicht', taxable: 'Steuerpflichtiger Nettobetrag', unspecified: 'Steuersatz nicht angegeben', noTax: 'Keine MwSt. berechnet', rounded: 'Nettostückpreise sind für die Anzeige gerundet. Maßgeblich sind die Zeilenbeträge und der Rechnungsbetrag.', taxNumber: 'Steuernummer', registrationNumber: 'Registernummer', phone: 'Telefon', website: 'Webseite', paymentTerms: 'Zahlungsbedingungen', paymentInstructions: 'Zahlungshinweise', bankName: 'Bank', accountName: 'Kontoinhaber', bankDetails: 'Bankverbindung', continued: 'Fortsetzung', page: 'Seite', preview: 'MUSTER / VORSCHAU' },
  fr: { invoice: 'Facture', credit: 'Avoir', quote: 'Devis', payment: 'Paiement', paid: 'Payé', pending: 'En attente', authorized: 'Autorisé', partially_paid: 'Partiellement payé', partially_refunded: 'Partiellement remboursé', refunded: 'Remboursé', voided: 'Annulé', unknown: 'Non renseigné', soldBy: 'Vendu par', billing: 'Adresse de facturation', shipping: 'Adresse de livraison', seller: 'Vendeur', missingShipping: 'Non renseignée', order: 'Informations de commande', orderDate: 'Date de commande', orderReference: 'Numéro de commande / référence', details: 'Détails de la facture', quantity: 'Qté', unitNet: 'HT / unité', taxRate: 'Taux de TVA', taxAmount: 'Montant TVA', lineGross: 'Total TTC', discount: 'Remises déjà incluses', discountNet: 'Remise déjà incluse (HT)', discountGross: 'Remise déjà incluse (TTC)', shippingLine: 'Livraison', other: 'Autres frais', breakdown: 'Récapitulatif de TVA', taxable: 'Base imposable HT', unspecified: 'Taux non fourni', noTax: 'Aucune TVA facturée', rounded: 'Les prix unitaires HT sont arrondis pour affichage. Les montants des lignes et le total de la facture font foi.', taxNumber: 'Numéro fiscal', registrationNumber: "Numéro d’immatriculation", phone: 'Téléphone', website: 'Site web', paymentTerms: 'Conditions de paiement', paymentInstructions: 'Instructions de paiement', bankName: 'Banque', accountName: 'Titulaire du compte', bankDetails: 'Coordonnées bancaires', continued: 'suite', page: 'Page', preview: 'EXEMPLE / APERÇU' },
};

function referenceData(snapshot, template) {
  const t = labels(snapshot);
  const language = snapshot.language?.split('-')[0];
  const r = { ...(REFERENCE_TEXT[language] ?? REFERENCE_TEXT.en), vatId: ({ en: 'VAT ID', de: 'USt-IdNr.', fr: 'N° TVA' })[language] ?? 'VAT ID', ...(language === 'de' ? { taxRate: 'USt. %' } : {}) };
  // Payment text has already been resolved against the issued customer and
  // number. It remains plain text even if a customer's literal name has '<'.
  const { paymentTerms, paymentInstructions, ...staticDetails } = snapshot.invoiceDetails ?? {};
  const details = { ...validateInvoiceDetails(staticDetails), paymentTerms: text(paymentTerms, 4000), paymentInstructions: text(paymentInstructions, 6000) };
  const cleanStatus = String(snapshot.paymentStatus ?? '').toLowerCase().replace(/[ -]/g, '_');
  const status = Object.hasOwn(r, cleanStatus) && ['paid', 'pending', 'authorized', 'partially_paid', 'partially_refunded', 'refunded', 'voided'].includes(cleanStatus) ? r[cleanStatus] : r.unknown;
  const summary = [[r.payment, status], [r.soldBy, snapshot.seller.name], ...(snapshot.seller.vatNumber ? [[r.vatId, snapshot.seller.vatNumber]] : []), [t.issued, snapshot.issuedAt], ...(snapshot.supplyDate ? [[t.supply, snapshot.supplyDate]] : []), [t.number, snapshot.number], ...(snapshot.originalInvoiceNumber ? [[t.original, snapshot.originalInvoiceNumber]] : []), ...(snapshot.validUntil ? [[t.valid, snapshot.validUntil]] : []), [t.total, money(snapshot.totalMinor, snapshot)]];
  const sellerExtra = [['taxNumber', details.taxNumber], ['registrationNumber', details.registrationNumber], ['phone', details.phone], ['website', details.website]].filter(([, value]) => value).map(([key, value]) => `${r[key]}: ${value}`);
  const discount = sum(snapshot.lines.map(line => line.discountMinor));
  const totalRows = [[t.subtotal, snapshot.totals.subtotalMinor], [t.shipping, snapshot.totals.shippingNetMinor], ...(discount ? [[snapshot.taxesIncluded ? r.discountGross : r.discountNet, -discount, undefined, true]] : []), [t.vat, snapshot.totals.taxMinor], ...(snapshot.totals.otherChargesMinor ? [[r.other, snapshot.totals.otherChargesMinor]] : []), ...(snapshot.vatInGbpMinor != null ? [[t.taxGbp, snapshot.vatInGbpMinor, 'GBP']] : []), [t.total, snapshot.totalMinor]];
  const taxes = new Map();
  for (const line of snapshot.lines) {
    const entries = line.taxes.length ? line.taxes : [{ rate: 0, taxMinor: 0, title: r.noTax }];
    for (const tax of entries) {
      const key = tax.rate == null ? 'unknown' : String(tax.rate);
      const row = taxes.get(key) ?? { label: tax.rate == null ? r.unspecified : `${Number((tax.rate * 100).toFixed(4))}%`, netMinor: 0, taxMinor: 0 };
      row.taxMinor = sum([row.taxMinor, tax.taxMinor]);
      // A net base cannot be allocated between multiple tax components safely.
      row.netMinor = row.netMinor == null || entries.length !== 1 ? null : sum([row.netMinor, line.netMinor]);
      taxes.set(key, row);
    }
  }
  if (snapshot.totals.shippingNetMinor || snapshot.totals.shippingTaxMinor) taxes.set('shipping', { label: `${r.shippingLine} (${r.unspecified})`, kind: 'shipping', netMinor: snapshot.totals.shippingNetMinor, taxMinor: snapshot.totals.shippingTaxMinor });
  const rounded = snapshot.lines.some(line => line.netMinor % line.quantity !== 0);
  const payment = [['paymentTerms', details.paymentTerms], ['paymentInstructions', details.paymentInstructions]].filter(([, value]) => value).map(([key, value]) => [r[key], value]);
  const bank = [['bankName', details.bankName], ['accountName', details.accountName], ['iban', details.iban], ['bic', details.bic]].filter(([, value]) => value).map(([key, value]) => [r[key] ?? key.toUpperCase(), value]);
  const rows = snapshot.lines.map(line => ({ description: line.title, sku: template.showSku ? line.sku : '', quantity: String(line.quantity), netUnit: money(line.netMinor / line.quantity, snapshot), rate: rateLabel(line), tax: money(line.taxMinor, snapshot), gross: money(line.grossMinor, snapshot), discount: line.discountMinor ? `${r.discount}: ${money(-line.discountMinor, snapshot)}` : '' }));
  if (snapshot.totals.shippingNetMinor || snapshot.totals.shippingTaxMinor) rows.push({ description: r.shippingLine, sku: '', quantity: '1', netUnit: money(snapshot.totals.shippingNetMinor, snapshot), rate: '-', tax: money(snapshot.totals.shippingTaxMinor, snapshot), gross: money(sum([snapshot.totals.shippingNetMinor, snapshot.totals.shippingTaxMinor]), snapshot), discount: '' });
  return { t, r, details, summary, sellerExtra, totalRows, taxes: [...taxes.values()], rows, rounded, payment, bank, preview: /^PREVIEW(?:-|$)/i.test(snapshot.number) };
}

function renderReferenceDocumentHtml(snapshot, template) {
  const data = referenceData(snapshot, template); const { t, r, details } = data;
  const partyHtml = value => `<strong>${escape(value.name)}</strong>${value.address.map(line => `<div>${escape(line)}</div>`).join('')}${value.email ? `<div>${escape(value.email)}</div>` : ''}${value.vatNumber ? `<div>${escape(r.vatId)}: ${escape(value.vatNumber)}</div>` : ''}`;
  const lines = value => escape(value).replace(/\r?\n/g, '<br>');
  const definition = rows => rows.map(([key, value]) => `<div class="definition"><span>${escape(key)}</span><span>${lines(value)}</span></div>`).join('');
  const headings = [t.description, r.quantity, r.unitNet, r.taxRate, r.taxAmount, r.lineGross];
  return `<!doctype html><html lang="${escape(snapshot.language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(r[snapshot.type])} ${escape(snapshot.number)}</title><style>
@page{size:A4;margin:18mm 14mm}*{box-sizing:border-box}body{font:12px/1.5 Arial,"Noto Sans",sans-serif;color:#111;background:white;margin:0 auto;padding:26px 38px 40px;max-width:850px}body:before{content:"";display:block;height:11px;background:#111;margin-bottom:26px}header{display:flex;justify-content:space-between;align-items:flex-start;gap:30px}.brand{font-size:29px;line-height:1.15;font-weight:800;letter-spacing:-1px;overflow-wrap:anywhere;max-width:55%}.brand img{max-width:160px;max-height:58px;object-fit:contain}h1{font-size:23px;font-weight:400;line-height:1.2;margin:0}.preview{font-weight:bold;color:#555;margin-top:10px}.intro{display:grid;grid-template-columns:1fr 1fr;gap:55px;margin:40px 0 25px}.recipient{align-self:end;padding-bottom:5px;font-size:14px;overflow-wrap:anywhere}.summary{font-size:10.5px}.definition{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:4px 0;overflow-wrap:anywhere}.definition>:last-child{text-align:right}.addresses{display:grid;grid-template-columns:1fr 1fr 1fr;gap:30px;border-top:1px solid #222;padding-top:10px}.addresses h2,.section-title{font-size:12px;font-weight:400;margin:0 0 19px}.address{font-size:11px;overflow-wrap:anywhere}.address strong{font-weight:600}.section{border-top:1px solid #222;margin-top:27px;padding-top:9px}.order .definition{grid-template-columns:150px 1fr;max-width:100%;font-size:11px}.order .definition>:last-child{text-align:left}.section-title{margin-bottom:14px}table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:10px}thead{display:table-header-group}th{font-weight:400;vertical-align:bottom;padding:0 5px 12px;border-bottom:1px solid #ddd;text-align:right}td{padding:12px 5px;vertical-align:top;text-align:right;border-bottom:1px solid #e2e2e2;overflow-wrap:anywhere}th:first-child,td:first-child{text-align:left;width:36%}th:nth-child(2){width:6%}th:nth-child(3){width:15%}th:nth-child(4){width:10%}th:nth-child(5){width:15%}th:last-child{width:18%}.sku,.discount-line{font-size:9px;color:#555;margin-top:5px}.totals{max-width:420px;margin:17px 0 20px auto;font-size:11px}.totals .definition{grid-template-columns:1fr 110px}.totals .informational{font-size:9px;color:#555}.totals .grand-total{border-top:1px solid #111;padding-top:10px;margin-top:10px;font-size:14px;font-weight:600}.taxes{width:70%;margin-left:auto;font-size:10px}.taxes h2{font-size:11px;font-weight:400}.taxes th:first-child{width:45%}.taxes th:nth-child(2){width:30%}.taxes th:last-child{width:25%}.taxes th,.taxes td{padding:5px}.text-block{font-size:11px;white-space:pre-wrap;overflow-wrap:anywhere;margin-top:20px}.rounding{font-size:9px;color:#555}.payment{display:grid;grid-template-columns:1fr 1fr;gap:30px;margin-top:24px;border-top:1px solid #ccc;padding-top:14px;font-size:10px;overflow-wrap:anywhere}.payment h2{font-size:11px;margin:0 0 8px;font-weight:500}.payment p{margin:6px 0;white-space:pre-wrap}.footer{border-top:1px solid #ccc;padding-top:12px;font-size:10px}@media print{body{max-width:none;padding:0}tr,.addresses,.totals,.payment{break-inside:avoid}header{break-after:avoid}}@media(max-width:600px){body{padding:20px 14px}.intro{gap:20px}.addresses{gap:16px}.summary,.address{font-size:10px}.taxes{width:100%}}
.intro{margin:28px 0 20px}.addresses h2{margin-bottom:14px}.section{margin-top:21px}.section-title{margin-bottom:12px}.totals{float:right;width:55%;margin:14px 0 15px}.totals .definition{grid-template-columns:1fr 100px}.taxes{display:flow-root;width:41%;margin:14px 0 15px;font-size:9px}.taxes th:first-child{width:40%}.taxes th:nth-child(2),.taxes th:last-child{width:30%}.rounding,.text-block,.payment{clear:both}.payment{margin-top:18px;padding-top:12px}@media(max-width:600px){.totals{float:none;width:100%}.taxes{width:100%}}
</style></head><body data-template-style="reference"><header><div class="brand">${details.logoDataUrl ? `<img alt="${escape(details.brandName || snapshot.seller.name)}" src="${escape(details.logoDataUrl)}">` : escape(details.brandName || snapshot.seller.name)}</div><div><h1>${escape(r[snapshot.type])}</h1>${data.preview ? `<div class="preview">${escape(r.preview)}</div>` : ''}</div></header><section class="intro"><div class="recipient">${partyHtml({ ...snapshot.customer, email: '', vatNumber: '' })}</div><div class="summary">${definition(data.summary)}</div></section><section class="addresses">${[[r.billing, snapshot.customer, []], [r.shipping, snapshot.shippingAddress, []], [r.seller, snapshot.seller, data.sellerExtra]].map(([heading, person, extra]) => `<div><h2>${escape(heading)}</h2><div class="address">${person ? partyHtml(person) : escape(r.missingShipping)}${extra.map(value => `<div>${escape(value)}</div>`).join('')}</div></div>`).join('')}</section><section class="section order"><h2 class="section-title">${escape(r.order)}</h2>${definition([[r.orderDate, snapshot.orderDate || '-'], [r.orderReference, snapshot.orderReference || '-']])}</section><section class="section"><h2 class="section-title">${escape(r.details)}</h2><table aria-label="${escape(r.details)}"><thead><tr>${headings.map(value => `<th>${escape(value)}</th>`).join('')}</tr></thead><tbody>${data.rows.map(row => `<tr><td>${escape(row.description)}${row.sku ? `<div class="sku">SKU: ${escape(row.sku)}</div>` : ''}${row.discount ? `<div class="discount-line">${escape(row.discount)}</div>` : ''}</td><td>${escape(row.quantity)}</td><td>${escape(row.netUnit)}</td><td>${escape(row.rate)}</td><td>${escape(row.tax)}</td><td>${escape(row.gross)}</td></tr>`).join('')}</tbody></table></section><section class="totals">${data.totalRows.map(([label, amount, currency, informational], i) => `<div class="definition${informational ? ' informational' : ''}${i === data.totalRows.length - 1 ? ' grand-total' : ''}"><span>${escape(label)}</span><span>${escape(money(amount, snapshot, currency))}</span></div>`).join('')}</section><section class="taxes"><h2>${escape(r.breakdown)}</h2><table><thead><tr><th>${escape(r.taxRate)}</th><th>${escape(t.net)}</th><th>${escape(r.taxAmount)}</th></tr></thead><tbody>${data.taxes.map(row => `<tr><td>${escape(row.label)}</td><td>${row.netMinor == null ? '-' : escape(money(row.netMinor, snapshot))}</td><td>${escape(money(row.taxMinor, snapshot))}</td></tr>`).join('')}</tbody></table></section>${data.rounded ? `<p class="rounding">${escape(r.rounded)}</p>` : ''}${snapshot.note ? `<div class="text-block">${escape(snapshot.note)}</div>` : ''}${data.payment.length || data.bank.length ? `<section class="payment"><div>${data.payment.map(([key, value]) => `<h2>${escape(key)}</h2><p>${lines(value)}</p>`).join('')}</div><div>${data.bank.length ? `<h2>${escape(r.bankDetails)}</h2>` : ''}${data.bank.map(([key, value]) => `<p>${escape(key)}: ${lines(value)}</p>`).join('')}</div></section>` : ''}${snapshot.footer ? `<footer class="text-block footer">${escape(snapshot.footer)}</footer>` : ''}</body></html>`;
}

async function renderReferenceDocumentPdf(snapshot, { font, template }) {
  const data = referenceData(snapshot, template); const { t, r, details } = data;
  const nonLatin = /[^\u0000-\u00ff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018\u2019\u201a\u201c\u201d\u201e\u2020\u2021\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/u;
  if (!font) {
    const corpus = [snapshot.number, snapshot.orderReference, snapshot.seller.name, ...snapshot.seller.address, snapshot.customer.name, ...snapshot.customer.address, ...(snapshot.shippingAddress ? [snapshot.shippingAddress.name, ...snapshot.shippingAddress.address] : []), ...snapshot.lines.flatMap(line => [line.title, ...(template.showSku ? [line.sku] : [])]), ...Object.entries(details).filter(([key]) => key !== 'logoDataUrl').map(([, value]) => value), snapshot.note, snapshot.footer].filter(Boolean).join('');
    if (nonLatin.test(corpus)) {
      const error = new Error('A configured Unicode PDF font is required for the document content'); error.code = 'PDF_FONT_REQUIRED'; error.status = 422; throw error;
    }
  }
  const { default: PDFDocument } = await import('pdfkit');
  const issuedDate = new Date(`${snapshot.issuedAt}T00:00:00Z`);
  const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: `${r[snapshot.type]} ${snapshot.number}`, Author: snapshot.seller.name, CreationDate: issuedDate, ModDate: issuedDate } });
  const chunks = [];
  const complete = new Promise((resolve, reject) => { doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  try {
    doc.font(font || 'Helvetica');
    const left = 38, width = doc.page.width - left * 2, bottom = 787;
    const safe = value => String(value ?? '').replace(/[\u202f\u00a0]/g, ' ');
    // The bundled CJK variable face defaults to Thin, and selecting its named
    // Regular variation currently breaks fontkit subsetting. Standard Latin
    // uses stable Helvetica; all other scripts keep the proven Unicode face.
    const fontFor = value => {
      if (!nonLatin.test(safe(value))) return 'Helvetica';
      if (!font) { const error = new Error('A configured Unicode PDF font is required for the document content'); error.code = 'PDF_FONT_REQUIRED'; error.status = 422; throw error; }
      return font;
    };
    const wrap = (value, available, size = 8.3) => {
      doc.fontSize(size); const result = [];
      const fits = value => doc.font(fontFor(value)).fontSize(size).widthOfString(value) <= available;
      for (const paragraph of safe(value).split(/\r?\n/)) {
        let line = '';
        for (const word of paragraph.split(/\s+/).filter(Boolean)) {
          if (fits(line ? `${line} ${word}` : word)) { line = line ? `${line} ${word}` : word; continue; }
          if (line) { result.push(line); line = ''; }
          for (const character of Array.from(word)) {
            if (line && !fits(line + character)) { result.push(line); line = ''; }
            line += character;
          }
        }
        result.push(line);
      }
      return result.length ? result : [''];
    };
    const draw = (value, x, y, available, size = 8.3, { align = 'left', color = '#111111' } = {}) => {
      doc.font(fontFor(value)).fontSize(size).fillColor(color).text(safe(value), x, y + size * .8, { width: available, lineBreak: false, align, baseline: 'alphabetic' });
    };
    const rule = (y, color = '#222222', thickness = 0.5) => doc.save().strokeColor(color).lineWidth(thickness).moveTo(left, y).lineTo(left + width, y).stroke().restore();
    const header = (continued = false) => {
      doc.save().fillColor('#111111').rect(left, 26, width, 10).fill().restore();
      if (continued) {
        const brand = wrap(details.brandName || snapshot.seller.name, width * .58, 11);
        draw(brand[0], left, 50, width * .54, 11);
        const title = wrap(`${r[snapshot.type]} ${snapshot.number}`, width * .44, 8.5);
        title.forEach((line, index) => draw(line, left + width * .56, 50 + index * 11, width * .44, 8.5, { align: 'right' }));
        return Math.max(82, 62 + title.length * 11);
      }
      if (details.logoDataUrl) doc.image(Buffer.from(details.logoDataUrl.split(',')[1], 'base64'), left, 52, { fit: [125, 45], align: 'left', valign: 'top' });
      else {
        const brandSize = (details.brandName || snapshot.seller.name).length > 50 ? 12 : 24;
        const brand = wrap(details.brandName || snapshot.seller.name, width * .58, brandSize);
        brand.forEach((line, index) => draw(line, left, 51 + index * (brandSize + 4), width * .58, brandSize));
      }
      draw(r[snapshot.type], left + width * .62, 52, width * .38, 18, { align: 'right' });
      if (data.preview) draw(r.preview, left + width * .62, 78, width * .38, 8, { align: 'right', color: '#555555' });
      const brandSize = (details.brandName || snapshot.seller.name).length > 50 ? 12 : 24;
      return Math.max(92, !details.logoDataUrl ? 59 + wrap(details.brandName || snapshot.seller.name, width * .58, brandSize).length * (brandSize + 4) + 7 : 92);
    };
    let y = header();
    const newPage = () => { doc.addPage(); y = header(true); };
    const ensure = height => { if (y + height > bottom) newPage(); };
    const flowLines = (lines, { x = left, available = width, size = 8.3, lineHeight = 12, color = '#111111' } = {}) => {
      for (const line of lines) { ensure(lineHeight); draw(line, x, y, available, size, { color }); y += lineHeight; }
    };
    const flowText = (value, options = {}) => flowLines(wrap(value, options.available || width, options.size || 8.3), options);
    const summaryX = left + width * .57, summaryWidth = width * .43;
    const summaryLines = data.summary.map(([key, value]) => ({ key: wrap(key, summaryWidth * .52 - 8, 8), value: wrap(value, summaryWidth * .48, 8) }));
    let summaryY = y;
    for (const row of summaryLines) {
      const count = Math.max(row.key.length, row.value.length);
      row.key.forEach((line, index) => draw(line, summaryX, summaryY + index * 10, summaryWidth * .52 - 8, 8));
      row.value.forEach((line, index) => draw(line, summaryX + summaryWidth * .52, summaryY + index * 10, summaryWidth * .48, 8, { align: 'right' }));
      summaryY += count * 10 + 1.5;
    }
    const allRecipientLines = [snapshot.customer.name, ...snapshot.customer.address].flatMap(value => wrap(value, width * .46, 10));
    // The full address is repeated in the billing column, whose continuation
    // layout supports arbitrary address length. Keep the window address short.
    const recipientLines = allRecipientLines.length > 8 ? [...allRecipientLines.slice(0, 7), '...'] : allRecipientLines;
    const recipientY = Math.max(y + 20, summaryY - recipientLines.length * 12);
    recipientLines.forEach((line, index) => draw(line, left, recipientY + index * 12, width * .46, 9.3));
    y = Math.max(summaryY, recipientY + recipientLines.length * 12) + 17;
    const partyLines = (person, extra = []) => person ? [person.name, ...person.address, ...(person.email ? [person.email] : []), ...(person.vatNumber ? [`${r.vatId}: ${person.vatNumber}`] : []), ...extra] : [r.missingShipping];
    const columnWidth = (width - 36) / 3;
    const blocks = [[r.billing, partyLines(snapshot.customer)], [r.shipping, partyLines(snapshot.shippingAddress)], [r.seller, partyLines(snapshot.seller, data.sellerExtra)]].map(([heading, values]) => ({ heading, lines: values.flatMap(value => wrap(value, columnWidth, 8.2)) }));
    let offset = 0;
    const blockLength = Math.max(...blocks.map(block => block.lines.length));
    while (offset < blockLength) {
      ensure(50); rule(y); y += 9;
      blocks.forEach((block, index) => draw(block.heading, left + index * (columnWidth + 18), y, columnWidth, 8.5)); y += 19;
      const count = Math.min(blockLength - offset, Math.floor((bottom - y - 12) / 10));
      for (let row = 0; row < count; row++) blocks.forEach((block, index) => { if (block.lines[offset + row] !== undefined) draw(block.lines[offset + row], left + index * (columnWidth + 18), y + row * 10, columnWidth, 8.2); });
      offset += count; y += count * 10;
      if (offset < blockLength) newPage();
    }
    y += 16; ensure(64); rule(y); y += 8; draw(r.order, left, y, width, 8.8); y += 16;
    for (const [key, value] of [[r.orderDate, snapshot.orderDate || '-'], [r.orderReference, snapshot.orderReference || '-']]) {
      const keys = wrap(key, 132, 8.2), values = wrap(value, width - 146, 8.2), count = Math.max(keys.length, values.length);
      ensure(count * 11 + 3); keys.forEach((line, i) => draw(line, left, y + i * 11, 132, 8.2)); values.forEach((line, i) => draw(line, left + 146, y + i * 11, width - 146, 8.2)); y += count * 11 + 3;
    }
    y += 11;
    const columns = [184, 38, 78, 54, 78, width - 432];
    const starts = columns.map((_, index) => left + columns.slice(0, index).reduce((a, b) => a + b, 0));
    const tableHeader = continued => {
      ensure(50); rule(y); y += 8; draw(`${r.details}${continued ? ` (${r.continued})` : ''}`, left, y, width, 8.8); y += 16;
      const headings = [t.description, r.quantity, r.unitNet, r.taxRate, r.taxAmount, r.lineGross];
      const lines = headings.map((value, i) => wrap(value, columns[i] - 10, 7.3)); const height = Math.max(...lines.map(value => value.length)) * 9 + 9;
      lines.forEach((values, i) => values.forEach((line, j) => draw(line, starts[i] + 5, y + j * 9, columns[i] - 10, 7.3, { align: i ? 'right' : 'left' })));
      y += height; rule(y, '#cccccc'); y += 7;
    };
    tableHeader(false);
    for (const row of data.rows) {
      const description = [...wrap(row.description, columns[0] - 10, 8.3).map(value => ({ value, size: 8.3, color: '#111111' })), ...(row.sku ? wrap(`SKU: ${row.sku}`, columns[0] - 10, 7.2).map(value => ({ value, size: 7.2, color: '#555555' })) : []), ...(row.discount ? wrap(row.discount, columns[0] - 10, 7.2).map(value => ({ value, size: 7.2, color: '#555555' })) : [])];
      const cells = [[], ...[row.quantity, row.netUnit, row.rate, row.tax, row.gross].map((value, i) => wrap(value, columns[i + 1] - 10, 8.2))];
      const wholeRowHeight = Math.max(description.length, ...cells.map(cell => cell.length)) * 11 + 10;
      if (wholeRowHeight <= 300 && y + wholeRowHeight > bottom) { newPage(); tableHeader(true); }
      let offset = 0, first = true;
      while (offset < description.length) {
        const minLines = first ? Math.max(...cells.map(cell => cell.length), 1) : 1;
        if (y + minLines * 11 + 13 > bottom) { newPage(); tableHeader(true); }
        const count = Math.min(description.length - offset, Math.floor((bottom - y - 13) / 11));
        for (let i = 0; i < count; i++) { const line = description[offset + i]; draw(line.value, starts[0] + 5, y + i * 11, columns[0] - 10, line.size, { color: line.color }); }
        if (first) cells.forEach((values, i) => { if (i) values.forEach((line, j) => draw(line, starts[i] + 5, y + j * 11, columns[i] - 10, 8.2, { align: 'right' })); });
        const height = Math.max(count, first ? minLines : 0) * 11 + 10;
        y += height; rule(y - 5, '#dddddd'); offset += count; first = false;
        if (offset < description.length) { newPage(); tableHeader(true); }
      }
    }
    y += 8;
    // Keep totals intact and put the VAT breakdown alongside them. Allocated
    // discounts are informational here; they must never be applied twice.
    const totalsX = left + width * .45, totalsLabelWidth = width * .55 - 108;
    const totalBlockHeight = data.totalRows.reduce((height, [key, amount, currency, informational], index) => {
      const grand = index === data.totalRows.length - 1, size = grand ? 11 : informational ? 7.3 : 8.4;
      return height + Math.max(wrap(key, totalsLabelWidth, size).length, wrap(money(amount, snapshot, currency), 98, size).length) * 11 + (grand ? 26 : 4);
    }, 0);
    if (totalBlockHeight < bottom - 82) ensure(totalBlockHeight);
    const financialTop = y, financialPage = doc.bufferedPageRange().count;
    for (let index = 0; index < data.totalRows.length; index++) {
      const [key, amount, currency, informational] = data.totalRows[index]; const grand = index === data.totalRows.length - 1;
      const size = grand ? 11 : informational ? 7.3 : 8.4;
      const lines = wrap(key, totalsLabelWidth, size); const values = wrap(money(amount, snapshot, currency), 98, size);
      const height = Math.max(lines.length, values.length) * 11 + (grand ? 15 : 4); ensure(height + 4);
      if (grand) { doc.save().strokeColor('#111111').lineWidth(.5).moveTo(totalsX, y).lineTo(left + width, y).stroke().restore(); y += 7; }
      lines.forEach((line, i) => draw(line, totalsX, y + i * 11, totalsLabelWidth, size, { color: informational ? '#555555' : '#111111' })); values.forEach((line, i) => draw(line, left + width - 98, y + i * 11, 98, size, { align: 'right', color: informational ? '#555555' : '#111111' })); y += height;
    }
    const totalsBottom = y;
    y = financialTop; draw(r.breakdown, left, y, width * .41, 8.3); y += 18;
    const taxX = left, taxWidth = width * .41, taxWidths = [taxWidth * .4, taxWidth * .3, taxWidth * .3];
    const taxHeader = () => { const headers = [r.taxRate, t.net, r.taxAmount].map((value, index) => wrap(value, taxWidths[index] - 8, 7)); const height = Math.max(...headers.map(value => value.length)) * 9 + 6; headers.forEach((values, index) => values.forEach((line, i) => draw(line, taxX + taxWidths.slice(0, index).reduce((a, b) => a + b, 0) + 4, y + i * 9, taxWidths[index] - 8, 7, { align: index ? 'right' : 'left' }))); y += height; };
    taxHeader();
    for (const row of data.taxes) {
      const cells = [row.kind === 'shipping' ? `${r.shippingLine} / -` : row.label, row.netMinor == null ? '-' : money(row.netMinor, snapshot), money(row.taxMinor, snapshot)].map((value, index) => wrap(value, taxWidths[index] - 8, 7.3));
      const height = Math.max(...cells.map(value => value.length)) * 10 + 5;
      if (y + height > bottom) { newPage(); draw(r.breakdown, taxX, y, taxWidth, 8.3); y += 18; taxHeader(); }
      cells.forEach((values, index) => values.forEach((line, i) => draw(line, taxX + taxWidths.slice(0, index).reduce((a, b) => a + b, 0) + 4, y + i * 10, taxWidths[index] - 8, 7.3, { align: index ? 'right' : 'left' }))); y += height;
    }
    if (doc.bufferedPageRange().count === financialPage) y = Math.max(y, totalsBottom);
    if (data.rounded) { y += 10; flowText(r.rounded, { size: 7.2, lineHeight: 10, color: '#555555' }); }
    if (snapshot.note) { y += 8; flowText(snapshot.note, { size: 8.1, lineHeight: 11 }); }
    if (data.payment.length || data.bank.length) {
      const paymentWidth = (width - 25) / 2;
      const paymentColumns = [data.payment.flatMap(([key, value]) => [...wrap(`${key}: ${value}`, paymentWidth, 7.6), '']), [...(data.bank.length ? [r.bankDetails] : []), ...data.bank.flatMap(([key, value]) => wrap(`${key}: ${value}`, paymentWidth, 7.6))]];
      const count = Math.max(...paymentColumns.map(column => column.length));
      y += 9; if (count * 10.5 + 20 < bottom - 82) ensure(count * 10.5 + 20); ensure(42); rule(y, '#cccccc'); y += 10;
      for (let row = 0; row < count; row++) {
        ensure(10.5); paymentColumns.forEach((column, index) => { if (column[row] !== undefined) draw(column[row], left + index * (paymentWidth + 25), y, paymentWidth, 7.6); }); y += 10.5;
      }
    }
    if (snapshot.footer) { y += 6; ensure(20); rule(y, '#cccccc'); y += 6; flowText(snapshot.footer, { size: 7.4, lineHeight: 10, color: '#555555' }); }
    const pages = doc.bufferedPageRange();
    for (let index = pages.start; index < pages.start + pages.count; index++) {
      doc.switchToPage(index); rule(807, '#cccccc');
      draw(`${r[snapshot.type]} ${snapshot.number}`, left, 816, width * .7, 7, { color: '#666666' }); draw(`${r.page} ${index + 1} / ${pages.count}`, left + width * .7, 816, width * .3, 7, { align: 'right', color: '#666666' });
    }
    doc.end();
  } catch (error) { doc.destroy(error); }
  return complete;
}

export function renderDocumentHtml(snapshot) {
  const t = labels(snapshot);
  const template = validateDocumentTemplate(snapshot.template ?? {});
  if (template.style === 'reference') return renderReferenceDocumentHtml(snapshot, template);
  const compact = template.style === 'compact';
  const row = (label, amount, currency) => `<div class="amount"><span>${escape(label)}</span><strong>${escape(money(amount, snapshot, currency))}</strong></div>`;
  return `<!doctype html><html lang="${escape(snapshot.language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(t[snapshot.type])} ${escape(snapshot.number)}</title><style>body{font:${compact ? '12px/1.4' : '14px/1.5'} Arial,sans-serif;color:#19372c;max-width:850px;margin:${compact ? '24px' : '40px'} auto;padding:${compact ? '16px' : '24px'}}h1{font-size:${compact ? '24px' : '28px'};letter-spacing:2px;color:${template.accentColor};border-bottom:3px solid ${template.accentColor};padding-bottom:${compact ? '10px' : '18px'}}.parties{display:grid;grid-template-columns:1fr 1fr;gap:30px;margin:${compact ? '18px' : '30px'} 0}small{color:#617769}table{width:100%;border-collapse:collapse;margin-top:24px}th,td{padding:${compact ? '7px 6px' : '12px 8px'};border-bottom:1px solid #dfe7e1;text-align:left}th{background:#f0f5f1}td:last-child,th:last-child{text-align:right}.totals{max-width:360px;margin:24px 0 24px auto}.amount{display:flex;justify-content:space-between;gap:16px;padding:5px 0}.amount:last-child{border-top:2px solid ${template.accentColor};margin-top:8px;padding-top:12px}footer{border-top:1px solid #dfe7e1;margin-top:36px;padding-top:18px;color:#617769;font-size:12px}.note{white-space:pre-wrap}@media print{body{margin:0;max-width:none}tr{break-inside:avoid}}@media(max-width:580px){body{padding:12px}.parties{grid-template-columns:1fr}table{font-size:12px}th,td{padding:8px 3px}}</style></head><body data-template-style="${template.style}"><h1>${escape(t[snapshot.type])}</h1><div><strong>${escape(t.number)}:</strong> ${escape(snapshot.number)}</div><div>${escape(t.issued)}: ${escape(snapshot.issuedAt)}</div>${snapshot.supplyDate ? `<div>${escape(t.supply)}: ${escape(snapshot.supplyDate)}</div>` : ''}<div>${escape(t.reference)}: ${escape(snapshot.orderReference)}</div>${snapshot.originalInvoiceNumber ? `<div>${escape(t.original)}: ${escape(snapshot.originalInvoiceNumber)}</div>` : ''}${snapshot.validUntil ? `<div>${escape(t.valid)}: ${escape(snapshot.validUntil)}</div>` : ''}<section class="parties"><div><small>${escape(t.from)}</small><br>${partyHtml(snapshot.seller)}</div><div><small>${escape(t.bill)}</small><br>${partyHtml(snapshot.customer)}</div></section><table><thead><tr><th>${escape(t.description)}</th><th>${escape(t.quantity)}</th><th>${escape(t.vat)}</th><th>${escape(t.net)}</th></tr></thead><tbody>${snapshot.lines.map(line => `<tr><td>${escape(line.title)}${template.showSku && line.sku ? `<br><small>${escape(line.sku)}</small>` : ''}</td><td>${line.quantity}</td><td>${escape(rateLabel(line))}</td><td>${escape(money(line.netMinor, snapshot))}</td></tr>`).join('')}</tbody></table><section class="totals">${row(t.subtotal, snapshot.totals.subtotalMinor)}${row(t.shipping, snapshot.totals.shippingNetMinor)}${row(t.vat, snapshot.totals.taxMinor)}${snapshot.totals.otherChargesMinor ? row('Other charges', snapshot.totals.otherChargesMinor) : ''}${snapshot.vatInGbpMinor != null ? row(t.taxGbp, snapshot.vatInGbpMinor, 'GBP') : ''}${row(t.total, snapshot.totals.totalMinor)}</section>${snapshot.note ? `<p class="note">${escape(snapshot.note)}</p>` : ''}${snapshot.footer ? `<footer class="note">${escape(snapshot.footer)}</footer>` : ''}</body></html>`;
}

/** Generate a real PDF Buffer. Optional font Buffer/path supports additional scripts. */
export async function renderDocumentPdf(snapshot, { font } = {}) {
  const template = validateDocumentTemplate(snapshot.template ?? {});
  if (template.style === 'reference') return renderReferenceDocumentPdf(snapshot, { font, template });
  if (!font) {
    const corpus = [snapshot.number, snapshot.orderReference, snapshot.originalInvoiceNumber, snapshot.seller.name, ...snapshot.seller.address, snapshot.customer.name, ...snapshot.customer.address, ...snapshot.lines.flatMap(line => [line.title, ...(template.showSku ? [line.sku] : [])]), snapshot.note, snapshot.footer].filter(Boolean).join('');
    if (/[^\u0000-\u00ff\u0152\u0153\u0160\u0161\u0178\u017d\u017e\u0192\u02c6\u02dc\u2013\u2014\u2018\u2019\u201a\u201c\u201d\u201e\u2020\u2021\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/u.test(corpus)) {
      const error = new Error('A configured Unicode PDF font is required for the document content');
      error.code = 'PDF_FONT_REQUIRED'; error.status = 422; throw error;
    }
  }
  const { default: PDFDocument } = await import('pdfkit');
  const t = labels(snapshot);
  const compact = template.style === 'compact';
  const issuedDate = new Date(`${snapshot.issuedAt}T00:00:00Z`);
  const doc = new PDFDocument({ size: 'A4', margin: compact ? 36 : 48, bufferPages: true, info: { Title: `${t[snapshot.type]} ${snapshot.number}`, Author: snapshot.seller.name, CreationDate: issuedDate, ModDate: issuedDate } });
  const chunks = [];
  const complete = new Promise((resolve, reject) => { doc.on('data', chunk => chunks.push(chunk)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  try {
    if (font) doc.font(font);
    else doc.font('Helvetica');
    const write = (value, options = {}) => doc.text(String(value ?? '').replace(/[\u202f\u00a0]/g, ' '), options);
    doc.fillColor(template.accentColor).fontSize(compact ? 20 : 24); write(t[snapshot.type]); doc.moveDown(compact ? 0.4 : 0.6); doc.fillColor('#19372c').fontSize(compact ? 9 : 10);
    write(`${t.number}: ${snapshot.number}`); write(`${t.issued}: ${snapshot.issuedAt}`);
    if (snapshot.supplyDate) write(`${t.supply}: ${snapshot.supplyDate}`);
    write(`${t.reference}: ${snapshot.orderReference}`);
    if (snapshot.originalInvoiceNumber) write(`${t.original}: ${snapshot.originalInvoiceNumber}`);
    if (snapshot.validUntil) write(`${t.valid}: ${snapshot.validUntil}`);
    for (const [label, value] of [[t.from, snapshot.seller], [t.bill, snapshot.customer]]) {
      doc.moveDown(compact ? 0.6 : 1); doc.fillColor(template.accentColor).fontSize(11); write(label); doc.fillColor('#19372c').fontSize(compact ? 9 : 10); write(value.name);
      value.address.forEach(line => write(line)); if (value.email) write(value.email); if (value.vatNumber) write(`VAT: ${value.vatNumber}`);
    }
    doc.moveDown();
    for (const line of snapshot.lines) {
      doc.fontSize(compact ? 9 : 10); write(`${line.title}${template.showSku && line.sku ? ` [${line.sku}]` : ''}`);
      doc.fontSize(compact ? 8 : 9); write(`${t.quantity}: ${line.quantity}    ${t.vat}: ${rateLabel(line)}    ${t.net}: ${money(line.netMinor, snapshot)}`); doc.moveDown(compact ? 0.3 : 0.6);
    }
    doc.moveDown(); doc.fontSize(11);
    for (const [label, amount, currency] of [[t.subtotal, snapshot.totals.subtotalMinor], [t.shipping, snapshot.totals.shippingNetMinor], [t.vat, snapshot.totals.taxMinor], ...(snapshot.totals.otherChargesMinor ? [['Other charges', snapshot.totals.otherChargesMinor]] : []), ...(snapshot.vatInGbpMinor != null ? [[t.taxGbp, snapshot.vatInGbpMinor, 'GBP']] : []), [t.total, snapshot.totals.totalMinor]]) write(`${label}: ${money(amount, snapshot, currency)}`);
    if (snapshot.note) { doc.moveDown(); doc.fontSize(10); write(snapshot.note); }
    if (snapshot.footer) { doc.moveDown(); doc.fontSize(8); write(snapshot.footer); }
    doc.end();
  } catch (error) { doc.destroy(error); }
  return complete;
}
