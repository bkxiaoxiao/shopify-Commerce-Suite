import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../server/config.js';
import { createStore } from '../server/store.js';
import { createApplication } from '../server/application.js';
import { signToken } from '../server/security.js';

test('invoice workspace imports orders and issues immutable invoices without sending messages', async t => {
  const stores = [{ id: 'de', name: 'Example DE', domain: 'example-de.myshopify.com', country: 'DE', currency: 'EUR' }, { id: 'other', name: 'Other', domain: 'example-other.myshopify.com', country: 'DE', currency: 'EUR' }];
  const config = loadConfig({ APP_MODE: 'production', APP_URL: 'https://app.example', DATABASE_URL: 'postgresql://unused/test', AUTH_SECRET: randomBytes(48).toString('base64url'), ENCRYPTION_KEY: randomBytes(32).toString('base64'), ADMIN_PASSWORD: 'invoice-fixture-local-password', SHOPIFY_API_KEY: 'invoice-fixture-client', SHOPIFY_API_SECRET: 'invoice-fixture-secret-not-live', STORES_JSON: JSON.stringify(stores) });
  const store = await createStore({ ...config, production: false, databaseUrl: undefined }); await store.init();
  await store.saveInstallation('de', 'encrypted-fixture-placeholder', 'carrier-placeholder');
  const settings = { seller: { name: 'Example GmbH', address: ['Sample street 1', 'Berlin'], countryCode: 'DE' }, languageMode: 'customer', fallbackLanguage: 'de', delivery: { channel: 'manual' }, automaticEmail: false, automaticInvoices: false };
  await store.set('de', 'commerce-documents-de', { settings });
  let sourceUpdatedAt = '2026-11-29T12:00:00Z', fetches = 0;
  const order = () => ({ id: 'gid://shopify/Order/101', name: '#101', currency: 'EUR', shopCurrency: 'EUR', customerLocale: null, issuedAt: '2026-10-01', createdAt: '2026-10-01T12:00:00Z', sourceUpdatedAt, customer: { name: 'Sample customer', email: 'customer@example.invalid', address: ['Customer street'], countryCode: 'DE' }, lineItems: [{ id: '1', title: 'Sample product', quantity: 2, unitPriceMinor: 1000, discountMinor: 100, taxMinor: 361 }], taxesIncluded: false, shippingMinor: 500, shippingTaxMinor: 95, totalMinor: 2856 });
  const shopify = { orderReadAccess: async () => ({allOrders:true,scopes:['read_orders','read_all_orders']}), invoiceSellerProfile: async shop => { assert.equal(shop, 'de'); return { source: 'shopify', usedStoreName: true, seller: { name: 'Example shop display name', address: ['Actual sample shop address'], countryCode: 'DE', email: 'shop@example.invalid', vatNumber: '' } }; }, fetchOrderForInvoice: async (shop, gid) => { fetches++; assert.equal(shop, 'de'); assert.equal(gid, 'gid://shopify/Order/101'); return order(); } };
  const server = createApplication({ config, store, shopify, runJobs: async () => { throw new Error('Workspace requests must never run delivery jobs'); } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`, cookie = `cs_session=${signToken({ role: 'admin', shop: stores[0].domain }, config.authSecret)}`;
  const request = (path, { method = 'GET', body, authenticated = true, headers = {} } = {}) => fetch(base + path, { method, headers: { Origin: config.appUrl, ...(authenticated ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const counts = async () => ({ documents: Number((await store.pool.query('SELECT count(*) AS count FROM documents')).rows[0].count), counters: Number((await store.pool.query('SELECT COALESCE(sum(counter),0) AS count FROM document_sequences')).rows[0].count) });
  try {
    await t.test('read-only import is tenant protected and concurrent refreshes share one durable sync', async () => {
      assert.equal((await request('/api/stores/de/orders/sync', { method: 'POST', authenticated: false, body: {} })).status, 401);
      assert.equal((await request('/api/stores/other/orders/sync', { method: 'POST', body: {} })).status, 403);
      const [a, b] = await Promise.all([1, 2].map(async () => (await request('/api/stores/de/orders/sync', { method: 'POST', body: {} })).json()));
      assert.equal(a.jobId, b.jobId); assert.equal([a.reused, b.reused].filter(Boolean).length, 1);
      const state = await store.get('de', 'last-order-sync'); assert.equal(state.complete, false); assert.equal(state.status, 'running'); assert.equal(state.since, null); assert.equal(state.scope, 'all');
      assert.deepEqual(await counts(), { documents: 0, counters: 0 });
      assert.equal((await store.list('jobs', 'de')).length, 1);
    });
    await t.test('preview fetches complete current data without using a number or creating a job', async () => {
      const before = await counts();
      assert.equal((await request('/api/stores/de/invoices/from-order', { method: 'POST', body: { orderId: '101' } })).status, 412);
      const response = await request('/api/stores/de/invoices/from-order/preview', { method: 'POST', body: { orderId: '101' } });
      assert.equal(response.status, 200); const preview = await response.json();
      assert.equal(preview.sellerReady, true); assert.equal(preview.order.totalMinor, 2856); assert.equal(preview.order.lineItems[0].taxMinor, 361); assert.equal(preview.existingDocument, null);
      assert.deepEqual(await counts(), before); assert.equal((await store.list('jobs', 'de')).length, 1);
      assert.equal((await request('/api/stores/other/invoices/from-order/preview', { method: 'POST', body: { orderId: '101' } })).status, 403);
    });
    await t.test('changed orders require review, then repeated generation shares the webhook invoice key', async () => {
      const before = await counts();
      const changed = await request('/api/stores/de/invoices/from-order', { method: 'POST', body: { orderId: '101', expectedUpdatedAt: 'old-version' } });
      assert.equal(changed.status, 412); assert.deepEqual(await counts(), before);
      const response = await request('/api/stores/de/invoices/from-order', { method: 'POST', body: { orderId: '101', expectedUpdatedAt: sourceUpdatedAt } });
      assert.equal(response.status, 201); const first = await response.json();
      assert.equal(first.document.source_key, 'invoice:101'); assert.equal(first.document.snapshot.type, 'invoice'); assert.equal(first.document.snapshot.language, 'de'); assert.equal(first.document.snapshot.totalMinor, 2856);
      assert.equal(first.document.snapshot.sourceOrderUpdatedAt, sourceUpdatedAt);
      assert.equal(first.document.snapshot.issuedAt, new Date().toISOString().slice(0, 10));
      const priorFetches = fetches; sourceUpdatedAt = '2026-11-30T12:00:00Z';
      const repeated = await (await request('/api/stores/de/invoices/from-order', { method: 'POST', body: { orderId: 'gid://shopify/Order/101' } })).json();
      assert.equal(repeated.reused, true); assert.equal(repeated.document.id, first.document.id); assert.deepEqual(repeated.document.snapshot, first.document.snapshot); assert.equal(fetches, priorFetches);
      assert.deepEqual(await counts(), { documents: 1, counters: 1 });
      await store.upsert('orders', 'de', order().id, { ...order(), invoiceEligible: true });
      const bootstrap = await (await request('/api/bootstrap?store=de')).json();
      assert.equal(bootstrap.orders[0].invoice.id, first.document.id); assert.equal(bootstrap.orders[0].invoiceEligibility.reason, 'already_invoiced'); assert.equal(bootstrap.invoiceSetup.sellerReady, true);
      assert.ok((await store.list('jobs', 'de')).every(job => job.kind === 'sync'));
    });
    await t.test('manual invoice uses invoice numbering and an idempotent request without an order', async () => {
      const input = { currency: 'EUR', customer: { name: 'Manual customer', address: ['Sample address'], countryCode: 'DE' }, lineItems: [{ title: 'Service A', quantity: 2, unitPriceMinor: 5000, taxMinor: 1900 }, { title: 'Item B', sku: 'EXAMPLE', quantity: 1, unitPriceMinor: 1000, taxMinor: 190 }], reference: 'Manual reference' };
      const headers = { 'Idempotency-Key': 'manual-test-request-1' };
      assert.equal((await request('/api/stores/de/invoices/manual', { method: 'POST', body: input })).status, 400);
      const response = await request('/api/stores/de/invoices/manual', { method: 'POST', body: input, headers }); assert.equal(response.status, 201);
      const first = await response.json(); assert.match(first.document.snapshot.number, /^INV-/); assert.equal(first.document.snapshot.orderId, ''); assert.equal(first.document.snapshot.source, 'manual'); assert.equal(first.document.snapshot.totalMinor, 13090);
      const repeated = await (await request('/api/stores/de/invoices/manual', { method: 'POST', body: input, headers })).json(); assert.equal(repeated.document.id, first.document.id);
      const changed = await request('/api/stores/de/invoices/manual', { method: 'POST', body: { ...input, reference: 'Another invoice' }, headers }); assert.equal(changed.status, 412);
      assert.deepEqual(await counts(), { documents: 2, counters: 2 });
      const pdf = await request(`/api/stores/de/documents/${first.document.id}.pdf`); assert.equal(pdf.status, 200); assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    });
    await t.test('incomplete seller cannot enable automatic invoicing or issue a manual invoice', async () => {
      const prior = await counts(), current = (await store.state('de'))['commerce-documents-de'];
      const empty = { ...settings, seller: { name: 'Incomplete', address: [], countryCode: 'DE' }, automaticInvoices: true };
      assert.equal((await request('/api/state/de/commerce-documents-de', { method: 'PUT', body: { revision: current.revision, value: { settings: empty } } })).status, 400);
      await store.set('de', 'commerce-documents-de', { settings: { ...empty, automaticInvoices: false } });
      const response = await request('/api/stores/de/invoices/manual', { method: 'POST', headers: { 'Idempotency-Key': 'missing-seller-test' }, body: { currency: 'EUR', customer: { name: 'Customer', address: ['Customer address'] }, lineItems: [{ title: 'Item', quantity: 1, unitPriceMinor: 1000, taxMinor: 0 }] } });
      assert.equal(response.status, 400); assert.deepEqual(await counts(), prior);
    });
    await t.test('Shopify seller import fills missing details and preserves VAT and notification preferences', async () => {
      const before = await counts();
      await store.set('de', 'commerce-documents-de', { settings: { ...settings, seller: { name: '', address: [], countryCode: '', email: '', vatNumber: 'DE-FIXTURE-ONLY' } } });
      assert.equal((await request('/api/stores/other/invoices/seller/import', { method: 'POST', body: {} })).status, 403);
      assert.equal((await request('/api/stores/de/invoices/seller/import', { method: 'POST', body: { name: 'Override' } })).status, 400);
      const response = await request('/api/stores/de/invoices/seller/import', { method: 'POST', body: {} }); const result = await response.json(); assert.equal(response.status, 200, JSON.stringify(result));
      assert.equal(result.usedStoreName, true); assert.equal(result.vatNumberImported, false); assert.equal(result.seller.name, 'Example shop display name'); assert.equal(result.seller.vatNumber, 'DE-FIXTURE-ONLY'); assert.deepEqual(result.seller.address, ['Actual sample shop address']);
      const saved = await store.get('de', 'commerce-documents-de'); assert.equal(saved.settings.automaticEmail, false); assert.equal(saved.settings.automaticInvoices, false); assert.equal(saved.settings.languageMode, 'customer'); assert.equal(saved.settings.fallbackLanguage, 'de');
      assert.deepEqual(await counts(), before);
    });
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await store.close(); }
});
