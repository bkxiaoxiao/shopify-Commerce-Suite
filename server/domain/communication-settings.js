/** Validated, credential-free communication preferences shared by API and jobs. */
const DOCUMENT_TOKENS = new Set(['shop_name', 'customer_name', 'document_number', 'document_type', 'order_reference']);
const RESTOCK_TOKENS = new Set(['shop_name', 'product_title', 'variant_title', 'product_url']);
const CHANNELS = new Set(['manual', 'resend', 'shopify_flow']);
const SUPPORTED_CUSTOMER_LANGUAGES = new Set(['en', 'de', 'fr']);

function invalid(message, status = 400) {
  const error = new TypeError(message); error.status = status; error.code = 'COMMUNICATION_SETTINGS_INVALID'; throw error;
}
function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(`${name} must be an object`);
  return value;
}
function keys(value, allowed, name) {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalid(`${name} contains an unsupported field`);
}
function text(value, name, max, { header = false, tokens } = {}) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) || (header && /[\r\n]/.test(value))) invalid(`${name} is invalid or too long`);
  if (/<\/?[A-Za-z][^>]*>/.test(value)) invalid(`${name} must use plain text, not HTML`);
  if (tokens) {
    const rest = value.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_, key) => { if (!tokens.has(key)) invalid(`${name} contains an unsupported placeholder`); return ''; });
    if (rest.includes('{{') || rest.includes('}}')) invalid(`${name} contains an invalid placeholder`);
  }
  return value.normalize('NFC').trim();
}
function boolean(value, fallback, name) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') invalid(`${name} must be true or false`);
  return value;
}
function language(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string' || value.length > 30) invalid(`${name} must be a valid language code`);
  try { return Intl.getCanonicalLocales(value)[0] || fallback; } catch { invalid(`${name} must be a valid language code`); }
}
function languageMode(value, legacyLanguage) {
  const result = value ?? (legacyLanguage ? 'fixed' : 'customer');
  if (!['customer', 'fixed'].includes(result)) invalid('languageMode must be customer or fixed');
  return result;
}
function color(value) {
  if (value === undefined) return '#17674e';
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) invalid('accentColor must be a six-digit hex color');
  return value.toLowerCase();
}
function channel(value, fallback = 'manual') {
  const result = value ?? fallback;
  if (!CHANNELS.has(result)) invalid('delivery.channel must be manual, resend or shopify_flow');
  return result;
}
export function interpolateTemplate(value, values = {}) {
  return String(value ?? '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key) => Object.hasOwn(values, key) ? String(values[key] ?? '') : match);
}
export function validateDocumentTemplate(input = {}) {
  object(input, 'Document template'); keys(input, ['style', 'accentColor', 'showSku', 'note', 'footer'], 'Document template');
  const style = input.style ?? 'classic';
  if (!['classic', 'compact', 'reference'].includes(style)) invalid('Document template style must be classic, compact or reference');
  return { style, accentColor: color(input.accentColor), showSku: boolean(input.showSku, true, 'showSku'), note: text(input.note, 'Document note', 4000, { tokens: DOCUMENT_TOKENS }), footer: text(input.footer, 'Document footer', 2000, { tokens: DOCUMENT_TOKENS }) };
}

function invoiceLogo(value) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.length > 350000) invalid('Invoice logo must be a PNG or JPEG image up to 256 KB');
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) invalid('Invoice logo must be a PNG or JPEG data URL');
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 256 * 1024 || buffer.toString('base64') !== match[2]) invalid('Invoice logo must be a PNG or JPEG image up to 256 KB');
  let width, height;
  if (match[1] === 'png') {
    if (buffer.length < 45 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || buffer.subarray(12, 16).toString() !== 'IHDR' || buffer.subarray(-12).toString('hex') !== '0000000049454e44ae426082') invalid('Invoice logo has an invalid PNG header');
    width = buffer.readUInt32BE(16); height = buffer.readUInt32BE(20);
    let offset = 8;
    while (offset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(offset), type = buffer.subarray(offset + 4, offset + 8).toString();
      if (offset + length + 12 > buffer.length || (type === 'IHDR' && length !== 13)) invalid('Invoice logo has an invalid PNG header');
      // The PDF decoder processes text metadata with bounded JavaScript call
      // arguments. Large metadata is unnecessary for a printable brand logo.
      if (['tEXt', 'iTXt', 'zTXt'].includes(type) && length > 32768) invalid('Invoice logo metadata is too large. Export a clean PNG.');
      offset += length + 12;
    }
    if (offset !== buffer.length) invalid('Invoice logo has an invalid PNG header');
  } else {
    if (buffer.length < 4 || buffer[0] !== 255 || buffer[1] !== 216 || buffer[2] !== 255 || buffer[buffer.length - 2] !== 255 || buffer[buffer.length - 1] !== 217) invalid('Invoice logo has an invalid JPEG header');
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 255) break;
      while (offset < buffer.length && buffer[offset] === 255) offset++;
      const marker = buffer[offset++];
      if (marker === 217 || marker === 218) break;
      if (offset + 2 > buffer.length) break;
      const length = buffer.readUInt16BE(offset);
      if (length < 2 || offset + length > buffer.length) break;
      if ([192, 193, 194].includes(marker) && length >= 8) { height = buffer.readUInt16BE(offset + 3); width = buffer.readUInt16BE(offset + 5); break; }
      offset += length;
    }
  }
  if (!width || !height || width > 4096 || height > 4096 || width * height > 4000000) invalid('Invoice logo dimensions are invalid or too large');
  return value;
}

export function validateInvoiceDetails(input = {}) {
  object(input, 'Invoice details');
  const headers = ['brandName', 'taxNumber', 'registrationNumber', 'phone', 'website', 'bankName', 'accountName', 'iban', 'bic'];
  keys(input, [...headers, 'logoDataUrl', 'paymentTerms', 'paymentInstructions'], 'Invoice details');
  const limits = { taxNumber: 100, registrationNumber: 100, phone: 100, website: 500, iban: 64, bic: 32 };
  const result = Object.fromEntries(headers.map(key => [key, text(input[key], `Invoice ${key}`, limits[key] ?? 250, { header: true })]));
  result.logoDataUrl = invoiceLogo(input.logoDataUrl);
  for (const key of ['paymentTerms', 'paymentInstructions']) result[key] = text(input[key], `Invoice ${key}`, key === 'paymentTerms' ? 500 : 2000, { tokens: DOCUMENT_TOKENS });
  if (result.website) {
    let url; try { url = new URL(result.website); } catch { invalid('Invoice website must be an HTTPS URL'); }
    if (url.protocol !== 'https:' || url.username || url.password) invalid('Invoice website must be an HTTPS URL');
  }
  return result;
}
export function validateRestockTemplate(input = {}) {
  object(input, 'Restock template'); keys(input, ['subject', 'heading', 'body', 'buttonText', 'accentColor'], 'Restock template');
  return { subject: text(input.subject, 'Restock email subject', 200, { header: true, tokens: RESTOCK_TOKENS }), heading: text(input.heading, 'Restock email heading', 250, { header: true, tokens: RESTOCK_TOKENS }), body: text(input.body, 'Restock email body', 4000, { tokens: RESTOCK_TOKENS }), buttonText: text(input.buttonText, 'Restock button text', 100, { header: true, tokens: RESTOCK_TOKENS }), accentColor: color(input.accentColor) };
}
export function validateDocumentDelivery(input = {}, fallbackChannel = 'manual') {
  object(input, 'Document delivery'); keys(input, ['channel', 'subject', 'body'], 'Document delivery');
  return { channel: channel(input.channel, fallbackChannel), subject: text(input.subject, 'Document email subject', 200, { header: true, tokens: DOCUMENT_TOKENS }), body: text(input.body, 'Document email body', 4000, { tokens: DOCUMENT_TOKENS }) };
}
function seller(input) {
  object(input, 'Seller'); keys(input, ['name', 'address', 'countryCode', 'vatNumber', 'email'], 'Seller');
  const result = {};
  if (input.name !== undefined) result.name = text(input.name, 'Seller name', 250, { header: true });
  if (input.address !== undefined) {
    if (!Array.isArray(input.address) || input.address.length > 20) invalid('Seller address must contain at most 20 lines');
    result.address = input.address.map(value => text(value, 'Seller address line', 300, { header: true }));
  }
  if (input.countryCode !== undefined) { if (typeof input.countryCode !== 'string' || !/^[A-Z]{2}$/.test(input.countryCode)) invalid('Seller countryCode must contain two uppercase letters'); result.countryCode = input.countryCode; }
  if (input.vatNumber !== undefined) result.vatNumber = text(input.vatNumber, 'Seller VAT number', 100, { header: true });
  if (input.email !== undefined) {
    result.email = text(input.email, 'Seller email', 254, { header: true });
    if (result.email && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(result.email)) invalid('Seller email is invalid');
  }
  return result;
}
export function validateDocumentSettings(input = {}) {
  object(input, 'Document settings');
  keys(input, ['seller', 'legalEntity', 'language', 'languageMode', 'fallbackLanguage', 'template', 'invoiceDetails', 'delivery', 'automaticInvoices', 'automaticEmail', 'automaticCreditNotes', 'creditNotes', 'note', 'footer', 'ukVatSupply', 'vatInGbpMinor', 'vatConversion'], 'Document settings');
  const templateInput = input.template === undefined ? {} : object(input.template, 'Document template');
  const result = {
    seller: seller(input.seller ?? input.legalEntity ?? {}),
    invoiceDetails: validateInvoiceDetails(input.invoiceDetails),
    languageMode: languageMode(input.languageMode, input.language),
    fallbackLanguage: language(input.fallbackLanguage, 'de', 'fallbackLanguage'),
    template: validateDocumentTemplate({ ...(input.note !== undefined && !Object.hasOwn(templateInput, 'note') ? { note: input.note } : {}), ...(input.footer !== undefined && !Object.hasOwn(templateInput, 'footer') ? { footer: input.footer } : {}), ...templateInput }),
    delivery: validateDocumentDelivery(input.delivery, input.automaticEmail === true ? 'resend' : 'manual'),
    automaticInvoices: boolean(input.automaticInvoices, false, 'automaticInvoices'),
    automaticEmail: boolean(input.automaticEmail, false, 'automaticEmail'),
    automaticCreditNotes: boolean(input.automaticCreditNotes ?? input.creditNotes, false, 'automaticCreditNotes'),
  };
  if (input.language !== undefined) result.language = language(input.language, 'de', 'language');
  // Preserve supported legacy financial settings. Rendering still reconciles
  // their amounts against the source order before issuing an immutable record.
  for (const key of ['note', 'footer']) if (input[key] !== undefined) result[key] = text(input[key], `Document ${key}`, key === 'note' ? 4000 : 2000, { tokens: DOCUMENT_TOKENS });
  if (input.ukVatSupply !== undefined) result.ukVatSupply = boolean(input.ukVatSupply, false, 'ukVatSupply');
  if (input.vatInGbpMinor !== undefined) { if (!Number.isSafeInteger(input.vatInGbpMinor) || input.vatInGbpMinor < 0) invalid('vatInGbpMinor must be a non-negative safe integer'); result.vatInGbpMinor = input.vatInGbpMinor; }
  if (input.vatConversion !== undefined) {
    object(input.vatConversion, 'VAT conversion'); keys(input.vatConversion, ['source', 'date', 'rate'], 'VAT conversion');
    result.vatConversion = { source: text(input.vatConversion.source, 'VAT conversion source', 200, { header: true }), date: text(input.vatConversion.date, 'VAT conversion date', 30, { header: true }), rate: text(input.vatConversion.rate, 'VAT conversion rate', 80, { header: true }) };
  }
  return result;
}
export function validateRestockSettings(input = {}) {
  object(input, 'Restock settings'); keys(input, ['automatic', 'language', 'languageMode', 'fallbackLanguage', 'senderName', 'template', 'delivery'], 'Restock settings');
  const delivery = input.delivery ?? {};
  object(delivery, 'Restock delivery'); keys(delivery, ['channel'], 'Restock delivery');
  const result = {
    automatic: boolean(input.automatic, false, 'automatic'), languageMode: languageMode(input.languageMode, input.language), fallbackLanguage: language(input.fallbackLanguage, 'de', 'fallbackLanguage'), senderName: text(input.senderName, 'Restock sender name', 250, { header: true }), template: validateRestockTemplate(input.template), delivery: { channel: channel(delivery.channel, input.automatic === true ? 'resend' : 'manual') },
  };
  if (input.language !== undefined) result.language = language(input.language, 'de', 'language');
  return result;
}
function resolveLanguage(settings, requested) {
  const fallback = language(settings?.fallbackLanguage, 'de', 'fallbackLanguage');
  const mode = languageMode(settings?.languageMode, settings?.language);
  if (mode === 'fixed') return language(settings?.language, fallback, 'language');
  if (typeof requested !== 'string' || !requested.trim()) return fallback;
  try { const canonical = Intl.getCanonicalLocales(requested)[0]; return SUPPORTED_CUSTOMER_LANGUAGES.has(canonical?.split('-')[0]) ? canonical : fallback; } catch { return fallback; }
}
export const resolveDocumentLanguage = (settings = {}, customerLocale) => resolveLanguage(settings, customerLocale);
export const resolveRestockLanguage = (settings = {}, requestedLocale) => resolveLanguage(settings, requestedLocale);
export function deliveryChannel(settings = {}, kind = 'documents') {
  if (settings.delivery?.channel !== undefined) return channel(settings.delivery.channel);
  // Existing durable mail jobs predate selectable channels and were Resend jobs.
  return kind === 'restock' && settings.automatic !== true ? 'manual' : 'resend';
}
export function communicationCapabilities(config, flowState = {}, shopId) {
  const real = config.mode !== 'demo';
  const stateFor = handle => {
    const value = handle ? flowState[handle] : undefined;
    return { published: Boolean(real && handle), workflowEnabled: typeof value?.enabled === 'boolean' ? value.enabled : null, updatedAt: value?.updatedAt || null };
  };
  const shop = config.stores?.find(value => value.id === shopId) ?? (config.stores?.length === 1 ? config.stores[0] : null);
  let storefrontConfigured = false;
  if (shop && typeof config.credentialsFor === 'function') storefrontConfigured = Boolean(config.credentialsFor(shop.domain)?.storefrontToken);
  return { resend: { configured: Boolean(real && config.resendApiKey && config.mailFrom), sender: config.mailFrom || null }, shopifyFlow: { restock: stateFor(config.flowRestockTriggerHandle), documents: stateFor(config.flowDocumentTriggerHandle) }, marketAvailability: { configured: Boolean(real && shop?.domain), mode: shop?.domain ? (storefrontConfigured ? 'token' : 'tokenless') : 'unavailable' } };
}
export function assertDeliveryReady(config, settings, kind = 'documents', flowState = {}) {
  const selected = deliveryChannel(settings, kind);
  if (config.mode === 'demo') invalid('Demo mode does not send external messages', 412);
  if (selected === 'manual') invalid('Choose a configured sending channel before sending', 412);
  if (selected === 'resend') { if (!config.resendApiKey || !config.mailFrom) invalid('Email provider and verified sender must be configured', 412); return selected; }
  const handle = kind === 'restock' ? config.flowRestockTriggerHandle : config.flowDocumentTriggerHandle;
  if (!handle) invalid('Shopify Flow trigger is not published for this channel', 412);
  if (flowState[handle]?.enabled !== true) invalid('Enable a workflow for this trigger in Shopify Flow before sending', 412);
  return selected;
}
