import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { validateDocumentSettings, validateDocumentTemplate, validateInvoiceDetails } from '../server/domain/communication-settings.js';

test('invoice shared fields are validated, detached and preserve existing document preferences', () => {
  const input = { seller: { name: 'Example', address: ['Example street'], countryCode: 'DE' }, languageMode: 'customer', fallbackLanguage: 'de', automaticEmail: false, template: { style: 'reference' }, invoiceDetails: { brandName: 'Example', taxNumber: 'EXAMPLE ONLY', registrationNumber: 'EXAMPLE', phone: '+49 000', website: 'https://example.invalid', paymentTerms: 'Pay within 14 days', paymentInstructions: 'Reference: {{document_number}}', bankName: 'Example bank', accountName: 'Example', iban: 'EXAMPLE ONLY', bic: 'EXAMPLE' } };
  const before = structuredClone(input), value = validateDocumentSettings(input);
  assert.deepEqual(input, before); assert.equal(value.template.style, 'reference'); assert.equal(value.invoiceDetails.logoDataUrl, ''); assert.equal(value.languageMode, 'customer'); assert.equal(value.automaticEmail, false);
  value.invoiceDetails.brandName = 'Changed'; assert.equal(input.invoiceDetails.brandName, 'Example');
  assert.equal(validateDocumentTemplate().style, 'classic'); assert.equal(validateDocumentSettings().invoiceDetails.brandName, '');
});

test('invoice logo uses bounded inline PNG/JPEG only and rejects malformed or oversized images', async () => {
  const png = await readFile(new URL('../ui/assets/ritfit-invoice-logo.png', import.meta.url));
  const data = 'data:image/png;base64,' + png.toString('base64'); assert.equal(validateInvoiceDetails({ logoDataUrl: data }).logoDataUrl, data);
  const oversizedPixels = Buffer.from(png); oversizedPixels.writeUInt32BE(4097, 16);
  const metadata=Buffer.concat([Buffer.from('Description\0'),Buffer.alloc(40000,65)]),type=Buffer.from('tEXt'),length=Buffer.alloc(4),checksum=Buffer.alloc(4);length.writeUInt32BE(metadata.length);checksum.writeUInt32BE(crc32(Buffer.concat([type,metadata])));
  const withLargeMetadata=Buffer.concat([png.subarray(0,33),length,type,metadata,checksum,png.subarray(33)]);
  assert.throws(()=>validateInvoiceDetails({logoDataUrl:'data:image/png;base64,'+withLargeMetadata.toString('base64')}),/metadata is too large/);
  for (const logoDataUrl of ['https://example.invalid/logo.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,' + Buffer.from('not a PNG').toString('base64'), 'data:image/jpeg;base64,' + Buffer.from([255,216,255,255,255,255,217]).toString('base64'), 'data:image/png;base64,' + oversizedPixels.toString('base64'), 'data:image/png;base64,' + Buffer.alloc(256 * 1024 + 1).toString('base64')]) {
    assert.throws(() => validateInvoiceDetails({ logoDataUrl }), { code: 'COMMUNICATION_SETTINGS_INVALID', status: 400 });
  }
});

test('invoice shared fields reject HTML, header injection, unsupported placeholders and invalid payment fields', () => {
  for (const input of [{ brandName: '<script>alert(1)</script>' }, { bankName: 'Bank\r\nInjected' }, { website: 'javascript:alert(1)' }, { website: 'http://example.invalid' }, { website: 'https://user:password@example.invalid' }, { paymentTerms: '{{unknown_variable}}' }, { iban: 'a'.repeat(65) }, { bic: 'a'.repeat(33) }, { unknownField: true }]) assert.throws(() => validateInvoiceDetails(input), { code: 'COMMUNICATION_SETTINGS_INVALID', status: 400 });
});
