import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDocumentSettings, validateRestockSettings, validateDocumentTemplate, validateRestockTemplate, resolveDocumentLanguage, resolveRestockLanguage, communicationCapabilities, assertDeliveryReady, interpolateTemplate } from '../server/domain/communication-settings.js';

test('new settings follow customer language with German fallback and never enable delivery', () => {
  const document = validateDocumentSettings({});
  const restock = validateRestockSettings({});
  assert.equal(document.languageMode, 'customer');
  assert.equal(document.fallbackLanguage, 'de');
  assert.equal(document.automaticEmail, false);
  assert.equal(document.delivery.channel, 'manual');
  assert.equal(restock.delivery.channel, 'manual');
  assert.equal(restock.automatic, false);
  assert.equal(resolveDocumentLanguage(document, 'fr-fr'), 'fr-FR');
  assert.equal(resolveRestockLanguage(restock, 'en-gb'), 'en-GB');
  for (const locale of [undefined, '', 'invalid_locale', 'es-ES', 'zh-CN']) assert.equal(resolveDocumentLanguage(document, locale), 'de');
  assert.equal(resolveDocumentLanguage({ language: 'zh-CN' }, 'de'), 'zh-CN', 'Existing explicit fixed language is preserved');
  assert.equal(validateRestockSettings({ automatic: true }).delivery.channel, 'resend', 'Old enabled settings retain their delivery strategy');
  assert.equal(validateDocumentSettings({ automaticEmail: true }).delivery.channel, 'resend');
  assert.equal(validateDocumentSettings({ note: 'Legacy invoice note', footer: 'Legacy payment details' }).template.note, 'Legacy invoice note');
  assert.equal(validateDocumentSettings({ footer: 'Old footer', template: { footer: '' } }).template.footer, '', 'Explicitly clearing the new template footer still works');
});

test('plain text templates reject executable markup, header injection and unknown placeholders', () => {
  for (const template of [{ subject: 'Hello\r\nBcc: another@example.com' }, { body: '<script>alert(1)</script>' }, { body: 'Hello {{unknown}}' }, { heading: '{{product_title' }, { accentColor: 'red;background:url(https://example.com)' }, { html: '<p>anything</p>' }]) assert.throws(() => validateRestockTemplate(template), error => error.status === 400);
  for (const template of [{ style: 'custom-html' }, { showSku: 'false' }, { footer: '{{customer_password}}' }, { note: '<img src=x onerror=alert(1)>' }]) assert.throws(() => validateDocumentTemplate(template), error => error.status === 400);
  assert.equal(interpolateTemplate('Hello {{ customer_name }} / {{document_number}}', { customer_name: '<Emma>', document_number: 'INV-1' }), 'Hello <Emma> / INV-1', 'Rendering escapes values after plain interpolation');
  assert.throws(() => validateDocumentSettings({ delivery: { channel: 'smtp', apiKey: 'must-not-be-stored' } }), error => error.status === 400);
  for (const template of [null, []]) assert.throws(() => validateDocumentSettings({ template }), error => error.status === 400);
  assert.throws(() => validateRestockSettings({ automatic: 'yes' }), error => error.status === 400);
});

test('capabilities expose readiness without credentials and Flow requires real enabled lifecycle state', () => {
  const config = { mode: 'production', resendApiKey: 'private-provider-key', mailFrom: 'Brand <mail@example.com>', flowRestockTriggerHandle: 'restock-ready', flowDocumentTriggerHandle: 'document-ready', stores: [{ id: 'de', domain: 'example.myshopify.com' }], credentialsFor: () => ({ apiSecret: 'private-app-secret', storefrontToken: 'private-storefront-token' }) };
  const state = { 'restock-ready': { enabled: true, updatedAt: '2026-11-30T00:00:00Z' }, 'document-ready': { enabled: false, updatedAt: '2026-11-30T01:00:00Z' } };
  const capabilities = communicationCapabilities(config, state, 'de');
  assert.equal(capabilities.resend.configured, true);
  assert.equal(capabilities.shopifyFlow.restock.workflowEnabled, true);
  assert.equal(capabilities.shopifyFlow.documents.workflowEnabled, false);
  assert.equal(capabilities.marketAvailability.configured, true);
  assert.doesNotMatch(JSON.stringify(capabilities), /private-|apiSecret|apiKey|storefrontToken/);
  assert.equal(assertDeliveryReady(config, { delivery: { channel: 'shopify_flow' } }, 'restock', state), 'shopify_flow');
  assert.throws(() => assertDeliveryReady(config, { delivery: { channel: 'shopify_flow' } }, 'documents', state), error => error.status === 412);
  assert.throws(() => assertDeliveryReady(config, { delivery: { channel: 'manual' } }), error => error.status === 412);
  assert.throws(() => assertDeliveryReady({ ...config, resendApiKey: undefined }, { delivery: { channel: 'resend' } }), error => error.status === 412);
});
