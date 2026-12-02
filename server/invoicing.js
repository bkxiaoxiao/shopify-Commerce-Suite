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

/** Refresh rendering and source data while retaining the issued identity. */
export function regeneratedInvoiceSnapshot(original,settings,latestOrder=null){
  if(!original||original.type!=='invoice')fail(400,'Only invoices can be regenerated');
  validateInvoiceSeller(settings);
  let order;
  if(latestOrder){
    if(invoiceOrderId(latestOrder.id).gid!==invoiceOrderId(original.orderId).gid)fail(502,'Shopify returned a different order');
    if(latestOrder.currency!==original.currency)fail(422,'Regeneration cannot change the invoice currency');
    order={...latestOrder,id:original.orderId,name:original.orderReference,supplyDate:original.supplyDate};
  }else{
    // Manual invoices have no live order to fetch. Reconstruct exact stored
    // line totals rather than multiplying potentially rounded unit prices.
    order={id:original.orderId,name:original.orderReference,currency:original.currency,shopCurrency:original.shopCurrency,customer:original.customer,customerLocale:original.language,taxesIncluded:original.taxesIncluded,
      lineItems:original.lines.map(line=>({...line,lineTotalMinor:line.netMinor+(original.taxesIncluded?line.taxMinor:0)+line.discountMinor})),
      shippingMinor:original.totals.shippingNetMinor+(original.taxesIncluded?original.totals.shippingTaxMinor:0),shippingTaxMinor:original.totals.shippingTaxMinor,otherChargesMinor:original.totals.otherChargesMinor,totalMinor:original.totalMinor,
      shippingAddress:original.shippingAddress,paymentStatus:original.paymentStatus,orderDate:original.orderDate,supplyDate:original.supplyDate,note:original.note};
  }
  const legacyFinancial={...(original.vatInGbpMinor!=null?{vatInGbpMinor:original.vatInGbpMinor}:{}),...(original.vatConversion?{vatConversion:original.vatConversion}:{})};
  const refreshed=createInvoiceSnapshot({order,settings:{...legacyFinancial,...settings,issuedAt:original.issuedAt},number:original.number});
  return Object.freeze({...refreshed,source:latestOrder?'shopify':original.source??'manual',...(latestOrder?{sourceOrderUpdatedAt:latestOrder.sourceUpdatedAt}:{}),...(original.sourceRequestHash?{sourceRequestHash:original.sourceRequestHash}:{})});
}
