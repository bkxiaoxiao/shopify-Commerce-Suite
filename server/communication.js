import {createInvoiceSnapshot,renderDocumentHtml,renderDocumentEmail} from './domain/documents.js';
import {renderRestockEmail} from './domain/restock.js';
import {communicationCapabilities} from './domain/communication-settings.js';

export const FLOW_TRIGGERS={
  'Restock alert ready':'commerce-suite-restock-ready',
  'Document ready':'commerce-suite-document-ready',
};

export async function communicationStatus(config,store,shop){
  const handles=Object.values(FLOW_TRIGGERS);
  const entries=await Promise.all(handles.map(async handle=>[handle,await store.get(shop.id,`flow-lifecycle:${handle}`,null)]));
  return {...communicationCapabilities(config,Object.fromEntries(entries),shop.id),nativeLinks:nativeShopifyLinks(shop)};
}

export function nativeShopifyLinks(shop){
  const handle=shop.domain?.replace(/\.myshopify\.com$/,'');
  if(!handle)return {};
  const base=`https://admin.shopify.com/store/${encodeURIComponent(handle)}`;
  return {documents:shop.domain==='ritfitnessde.myshopify.com'?`${base}/settings/shipping/templates/4478697652`:`${base}/settings/shipping`,documentSettings:`${base}/settings/shipping`,notifications:`${base}/settings/notifications`,flow:`${base}/apps/flow`,messaging:`${base}/apps/shopify-messaging`};
}

export function templatePreview(kind,settings,shop){
  const watermark='PREVIEW / MUSTER — Sample only. This is not an issued invoice.';
  if(kind==='restock'){
    const message=renderRestockEmail({
      settings,
      subscription:{email:'preview@example.invalid',variantId:'gid://shopify/ProductVariant/1',market:shop.country||'DE',language:settings.fallbackLanguage||'de',marketingConsent:false},
      product:{title:'Sample product / Beispielprodukt',variantTitle:'Sample variant',handle:'sample-product'},
      shop:{name:settings.senderName||shop.name||'Preview store',domain:shop.domain||'example.myshopify.com'},
      unsubscribeUrl:'https://example.invalid/preview/unsubscribe',
    });
    return {...message,html:message.html.replace('<body','<body data-preview="true"').replace('<main',`<p style="text-align:center;font:12px Arial;color:#52645b">${watermark}</p><main`),sample:true};
  }
  const seller=settings.seller||{};
  const input={...settings,seller:{...seller,name:seller.name||'Example Company / Musterfirma',address:seller.address?.length?seller.address:['Sample street 1','40212 Düsseldorf'],countryCode:seller.countryCode||shop.country||'DE'},template:{...settings.template,note:`${watermark}\n${settings.template?.note||settings.note||''}`},note:`${watermark}\n${settings.template?.note||settings.note||''}`};
  const snapshot=createInvoiceSnapshot({number:'PREVIEW-0001',type:'invoice',settings:input,order:{id:'preview',name:'SAMPLE-ORDER',currency:shop.currency||'EUR',customerLocale:null,issuedAt:new Date().toISOString(),createdAt:new Date().toISOString(),financialStatus:'PAID',shippingAddress:{name:'Sample recipient / Musterempfänger',address:['Sample delivery address','10115 Berlin'],countryCode:shop.country||'DE'},customer:{name:'Sample customer / Musterkunde',email:'preview@example.invalid',address:['Sample customer address'],countryCode:shop.country||'DE'},lineItems:[{id:'sample',title:'Sample product / Beispielprodukt',sku:'SAMPLE-SKU',quantity:1,unitPriceMinor:10000,taxMinor:1900,taxRate:0.19}],shippingMinor:0,shippingTaxMinor:0,totalMinor:11900}});
  if(kind==='document-email')return {...renderDocumentEmail(snapshot,settings.delivery||{}),sample:true};
  return {html:renderDocumentHtml(snapshot),snapshot,sample:true};
}
