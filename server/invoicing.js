import { createInvoiceSnapshot, validateInvoiceSeller } from './domain/documents.js';
import { fail } from './security.js';

export function invoiceOrderId(value) {
  const match = /^(?:gid:\/\/shopify\/Order\/)?([1-9]\d*)$/.exec(String(value ?? ''));
  if (!match) fail(400, 'Choose a valid Shopify order');
  return { gid: `gid://shopify/Order/${match[1]}`, sourceKey: `invoice:${match[1]}` };
}

export function invoiceSellerReady(settings) {
  try { validateInvoiceSeller(settings); return true; } catch { return false; }
}

export function invoiceOrders(orderRows, documents, settings) {
  const issued = new Map();
  for (const document of documents) {
    if (document.snapshot?.type !== 'invoice') continue;
    try { issued.set(invoiceOrderId(document.snapshot.orderId).gid, { id: document.id, number: document.snapshot.number }); } catch { /* A manual invoice has no Shopify order. */ }
  }
  const ready = invoiceSellerReady(settings);
  return orderRows.map(row => {
    const order = row.data;
    let invoice = null, validId = true;
    try { invoice = issued.get(invoiceOrderId(order.id).gid) ?? null; } catch { validId = false; }
    const reason = !validId ? 'invalid_order_id' : invoice ? 'already_invoiced' : !ready ? 'seller_details_required' : order.invoiceEligible !== true ? order.reviewReason || 'order_requires_review' : null;
    return { ...order, invoice, invoiceEligibility: { eligible: reason === null, reason } };
  }).sort((a, b) => String(b.createdAt ?? b.issuedAt ?? '').localeCompare(String(a.createdAt ?? a.issuedAt ?? '')));
}

export async function existingOrderInvoice(store, shopId, orderId) {
  const { sourceKey } = invoiceOrderId(orderId);
  return (await store.pool.query('SELECT * FROM documents WHERE shop_id=$1 AND source_key=$2', [shopId, sourceKey])).rows[0] ?? null;
}

export function orderInvoiceSnapshot(order, settings, number) {
  validateInvoiceSeller(settings);
  // Importing a historical order must not backdate a newly issued invoice.
  const snapshot = createInvoiceSnapshot({ order, settings: { ...settings, issuedAt: new Date().toISOString() }, number });
  return Object.freeze({ ...snapshot, source: 'shopify', sourceOrderUpdatedAt: order.sourceUpdatedAt });
}
