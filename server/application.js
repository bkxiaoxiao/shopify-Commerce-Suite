import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,extname,sep} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {authenticate,assertOrigin,authorizeStore,cookies,fail,safeEqual,sessionCookie,signToken,verifyToken,verifyWebhook,verifyProxy} from './security.js';
import {validateShippingRules,quoteShipping} from './domain/shipping.js';
import {validateBundles,getRecommendations} from './domain/bundles.js';
import {publishBundle} from './discounts.js';
import {validateQuote,createInvoiceSnapshot,renderDocumentHtml,validateManualInvoice,createManualInvoiceSnapshot,validateInvoiceSeller} from './domain/documents.js';
import {validateSubscription} from './domain/restock.js';
import {decimalMinor} from './shopify.js';
import {orderListPage} from './order-list.js';
import {configuredOrderRange,orderImportWindow} from './order-import-range.js';
import {generatePdf} from './pdf.js';
import {validateDocumentSettings,validateRestockSettings,resolveRestockLanguage,assertDeliveryReady,deliveryChannel} from './domain/communication-settings.js';
import {communicationStatus,templatePreview,FLOW_TRIGGERS} from './communication.js';
import {invoiceOrderId,invoiceSellerReady,existingOrderInvoice,orderInvoiceSnapshot,regeneratedInvoiceSnapshot} from './invoicing.js';

const uiRoot=resolve(fileURLToPath(new URL('../ui/',import.meta.url)));
const topics=new Set(['orders/paid','refunds/create','products/update','products/create','products/delete','inventory_levels/update','inventory_levels/connect','inventory_levels/disconnect','app/uninstalled','customers/data_request','customers/redact','shop/redact']);
const json=(res,status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const send=(res,status,type,body,headers={})=>{res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store',...headers});res.end(body);};
async function body(req,max=1024*1024){
  let size=0,tooLarge=false;const chunks=[];
  // Drain an oversized request without retaining it. Exiting a Readable async
  // iterator early destroys the socket before the client can receive its 413.
  await new Promise((resolve,reject)=>{
    req.on('data',chunk=>{size+=chunk.length;if(size>max){tooLarge=true;chunks.length=0;}else if(!tooLarge)chunks.push(chunk);});
    req.once('end',resolve);req.once('error',reject);req.once('aborted',()=>reject(Object.assign(new Error('Request body was interrupted'),{status:400})));
  });
  if(tooLarge)fail(413,'请求内容过大');return Buffer.concat(chunks);
}
async function jsonBody(req,max){const raw=await body(req,max);if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))fail(415,'请使用 application/json');try{return JSON.parse(raw);}catch{fail(400,'JSON 格式错误');}}
function safeId(value){if(!/^[A-Za-z0-9_:.-]{1,200}$/.test(value||''))fail(400,'无效标识');return value;}
function assertEmail(value){if(typeof value!=='string'||value.length>254||!/^\S+@[^\s<>@]+\.[^\s<>@]+$/.test(value)||/[\r\n<>]/.test(value))fail(400,'邮箱格式错误');return value;}
const toVariant=value=>/^\d+$/.test(value||'')?`gid://shopify/ProductVariant/${value}`:value;
const visibleStores=(config,user)=>config.stores.filter(s=>!user.shop||user.shop===s.domain);
function activeInstallation(value){if(!value?.active||!value.token_cipher)fail(412,'请先连接 Shopify 店铺');}

function validateState(id,key,value,config){
  if(!config.production){if(/^(shipping-rules|commerce-bundles|commerce-documents|commerce-restock|demo-cart|demo-restock|entity|vat|sender|enabled|integration|auto-invoice|auto-restock|failure-alert|commerce-storefront-bundle)-/.test(key))return value;fail(400,'不支持此演示配置');}
  if(key===`shipping-rules-${id}`)return validateShippingRules(value);
  if(key===`commerce-bundles-${id}`){validateBundles(value);if(config.production)for(const b of value)for(const member of b.members||[b.buy,b.get].filter(Boolean)){if(!/^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(member.variantId))fail(400,'组合必须选择实际 Shopify 变体');}return value;}
  if(key===`commerce-documents-${id}`){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['settings','entries'].includes(k))||(value.entries!==undefined&&(!Array.isArray(value.entries)||value.entries.length)))fail(400,'只能修改单据设置，已签发单据不可改写');
    return {settings:validateDocumentSettings(value.settings)};
  }
  if(key===`commerce-restock-${id}`)return validateRestockSettings(value);
  if(new RegExp(`^enabled-${id}-(shipping|bundles|documents|restock)$`).test(key)){if(typeof value!=='boolean')fail(400,'模块开关必须为布尔值');return value;}
  if(key===`capabilities-${id}`){if(!value||!['unknown','standard','plus'].includes(value.plan)||Object.keys(value).some(k=>!['plan','carrierAccess'].includes(k))||typeof value.carrierAccess!=='boolean')fail(400,'套餐能力配置无效');return value;}
  fail(400,'不支持修改此配置项');
}

export function createApplication({config,store,shopify,runJobs}={}){
  async function bootstrap(id,user){
    const selected=authorizeStore(user,id,config);
    const [state,productRows,documents,subscriptions,jobs,connection]=await Promise.all([store.state(id),store.list('products',id),store.list('documents',id),store.list('subscriptions',id),store.list('jobs',id),store.installation(id)]);
    const ordersPage=await orderListPage(store,id,{},state[`commerce-documents-${id}`]?.value?.settings||{});
    const products=productRows.map(r=>r.data);
    const docValues=documents.map(r=>r.snapshot);
    const documentList=documents.map(row=>row.snapshot?.invoiceDetails?.logoDataUrl?{...row,snapshot:{...row.snapshot,invoiceDetails:{...row.snapshot.invoiceDetails,logoDataUrl:undefined}}}:row);
    return {mode:config.mode,stores:visibleStores(config,user),state,products,documents:documentList,orders:ordersPage.orders,ordersPage,orderImportRange:configuredOrderRange(config,id),invoiceSetup:{sellerReady:invoiceSellerReady(state[`commerce-documents-${id}`]?.value?.settings||{})},subscriptions:subscriptions.map(r=>({...r.data,id:r.id,active:r.active,status:r.data.status||(r.active?'waiting':'unsubscribed')})),jobs:jobs.map(({id,kind,status,attempts,run_at,last_error,created_at})=>({id,kind,status,attempts,run_at,last_error,created_at})),connection:{connected:!!(connection?.active&&connection.token_cipher),lastSync:state['last-sync']?.value||null},communication:await communicationStatus(config,store,selected),metrics:{associatedSalesMinor:null,associatedOrders:null,invoiceCount:docValues.filter(d=>d.type==='invoice').length,subscriptionCount:subscriptions.filter(r=>r.active).length,queuedJobs:jobs.filter(j=>['pending','running'].includes(j.status)).length,quoteOutstandingMinor:docValues.filter(d=>d.type==='quote').reduce((n,d)=>n+d.totalMinor,0),shippingRuleCount:state[`shipping-rules-${id}`]?.value?.length||0,bundleCount:state[`commerce-bundles-${id}`]?.value?.length||0,shippingQuoteCount:null,shippingSuccessRate:null,restockOrderCount:null}};
  }
  async function flowState(id){return Object.fromEntries(await Promise.all(Object.values(FLOW_TRIGGERS).map(async handle=>[handle,await store.get(id,`flow-lifecycle:${handle}`,null)])));}
  async function regenerationPreview(id,documentId){
    const document=await store.activeDocument(id,documentId);if(!document)fail(404,'Document not found');
    if(document.snapshot.type!=='invoice')fail(400,'Only invoices can be regenerated');
    const row=(await store.pool.query('SELECT value,revision FROM app_state WHERE shop_id=$1 AND key=$2',[id,`commerce-documents-${id}`])).rows[0];
    const settings=validateDocumentSettings(row?.value?.settings||{});
    let order=null;
    if(document.snapshot.orderId){
      activeInstallation(await store.installation(id));
      const {gid}=invoiceOrderId(document.snapshot.orderId);order=await shopify.fetchOrderForInvoice(id,gid);
      if(typeof order.sourceUpdatedAt!=='string'||!order.sourceUpdatedAt)fail(422,'The order preview is missing its update time. Refresh it and try again.');
    }
    const snapshot=regeneratedInvoiceSnapshot(document.snapshot,settings,order);
    return {documentId:document.id,documentVersion:document.version,settingsRevision:row?.revision??0,orderUpdatedAt:order?.sourceUpdatedAt??null,snapshot,html:renderDocumentHtml(snapshot),source:order?'shopify':'manual'};
  }
  async function saveSubscription(id,input){
    const preferences=validateRestockSettings(await store.get(id,`commerce-restock-${id}`,{}));
    const subscription=validateSubscription({...input,language:resolveRestockLanguage(preferences,input.language)});
    if(!/^[A-Z]{2}$/.test(subscription.market))fail(400,'市场必须为 ISO 国家代码');
    const product=(await store.pool.query('SELECT data FROM products WHERE shop_id=$1 AND id=$2',[id,subscription.variantId])).rows[0]?.data;
    if(!product)fail(422,'此变体尚未同步，请联系商店');
    const hash=createHash('sha256').update(`${id}:${subscription.email}`).digest('hex');
    if(!await store.throttle(`subscription:${hash}`,10))fail(429,'提交过于频繁，请稍后重试');
    const row=await store.subscribe(id,{...subscription,productTitle:product.name||product.title});
    await store.audit(id,'subscription.created',{subscriptionId:row.id,variantId:subscription.variantId,market:subscription.market});
    return row;
  }
  async function proxy(req,res,url){
    const s=shopify.findShop(url.searchParams.get('shop'));if(!s)fail(403,'Shop not allowed');
    if(!verifyProxy(url.searchParams,shopify.credentials(s.domain).apiSecret))fail(401,'无效代理签名或请求已过期');
    activeInstallation(await store.installation(s.id));
    if(req.method==='POST'&&url.pathname==='/proxy/subscriptions'){const row=await saveSubscription(s.id,await jsonBody(req,16384));return json(res,201,{id:row.id,status:'subscribed'});}
    if(req.method==='GET'&&url.pathname==='/proxy/recommendations'){
      const country=url.searchParams.get('country')||s.country;if(!/^[A-Z]{2}$/.test(country))fail(400,'Invalid country');
      const requested=url.searchParams.get('product_id')||'';
      const productId=/^\d+$/.test(requested)?`gid://shopify/Product/${requested}`:requested;
      const rows=await store.list('products',s.id),bundles=await store.get(s.id,`commerce-bundles-${s.id}`,[]);
      const base=rows.map(r=>({...r.data,id:r.data.variantId||r.data.id}));
      const sourceVariants=base.filter(p=>p.productId===productId||p.id===productId);
      const requestedVariant=url.searchParams.get('variant_id');
      if(requestedVariant&&!/^(?:gid:\/\/shopify\/ProductVariant\/)?[1-9]\d*$/.test(requestedVariant))fail(400,'Invalid variant');
      const selectedVariant=requestedVariant?toVariant(requestedVariant):null;
      const source=selectedVariant?sourceVariants.find(p=>p.id===selectedVariant):sourceVariants.length===1?sourceVariants[0]:null;
      // Product IDs do not identify a choice among size/color variants. Refuse
      // to silently choose a different SKU for an exact-member discount.
      if(!source)return json(res,200,{products:[],...(sourceVariants.length>1&&!selectedVariant?{reason:'variant_required'}:{})});
      const membersOf=b=>b.members?.length?b.members:[b.buy,b.get].filter(Boolean);
      const domainBundles=bundles.map(b=>({...b,products:membersOf(b).map(member=>member.variantId)})).filter(b=>b.products.length>=2);
      const candidates=getRecommendations({bundles:domainBundles,products:base.map(p=>({...p,published:true})),productId:source.id,market:country,limit:6});
      const bundleId=candidates[0]?.bundleId;
      const selectedBundle=bundles.find(b=>b.id===bundleId);
      const members=selectedBundle?membersOf(selectedBundle):[];
      const products=[];
      for(const p of candidates.filter(candidate=>candidate.bundleId===bundleId)){
        const available=await shopify.contextualAvailability(s.id,p.id,country);
        if(available?.id!==p.id||available.availableForSale!==true||!available.price||!/^[A-Z]{3}$/.test(available.price.currencyCode||''))continue;
        const quantity=members.find(member=>member.variantId===p.id)?.quantity||1;
        // Public responses expose the storefront projection only: warehouse
        // locations/quantities, internal inventory IDs and app config stay private.
        products.push({id:p.id,variantId:p.id,productId:p.productId,name:p.name||p.title,title:p.title||p.name,variantTitle:p.variantTitle,handle:p.handle,image:p.image,priceMinor:decimalMinor(available.price.amount),currency:available.price.currencyCode,published:true,availableForSale:true,bundleId,quantity});
      }
      return json(res,200,{products,bundleId:bundleId||null,mainQuantity:members.find(member=>member.variantId===source.id)?.quantity||1});
    }
    fail(404,'接口不存在');
  }
  async function handler(req,res){
    const requestId=randomUUID();res.setHeader('X-Request-Id',requestId);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
    const ancestors=["'self'",'https://admin.shopify.com',...config.stores.filter(s=>s.domain).map(s=>`https://${s.domain}`)].join(' ');
    res.setHeader('Content-Security-Policy',`default-src 'self'; script-src 'self' https://cdn.shopify.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://cdn.shopify.com; connect-src 'self' https://*.myshopify.com; frame-ancestors ${ancestors}; base-uri 'self'; object-src 'none'; form-action 'self'`);
    try{
      const url=new URL(req.url,'http://app.local'),path=url.pathname;
      if(req.method==='GET'&&path==='/healthz')return json(res,200,{ok:true});
      if(req.method==='GET'&&path==='/readyz'){await store.ready();return json(res,200,{ok:true});}
      if(req.method==='GET'&&path==='/runtime-config.js'){
        const shop=url.searchParams.get('shop'),s=config.stores.find(x=>x.domain===shop);
        const runtime={mode:config.mode,stores:config.stores,shopifyApiKey:s?config.credentialsFor(s.domain).apiKey:null};
        return send(res,200,'text/javascript; charset=utf-8',`window.__CLOUD_RUNTIME__=${JSON.stringify(runtime).replace(/</g,'\\u003c')};`);
      }
      if(req.method==='POST'&&path==='/internal/jobs/run'){
        if(!config.taskSecret||!safeEqual(req.headers['x-internal-task-secret'],config.taskSecret))fail(401,'无效任务凭据');
        const result=await runJobs(5);return json(res,200,{ok:true,...result});
      }
      if(req.method==='POST'&&path==='/flow/lifecycle-callback'){
        const raw=await body(req,32768);let payload;try{payload=JSON.parse(raw);}catch{fail(400,'Invalid lifecycle payload');}
        const selected=shopify.findShop(payload?.shopify_domain);
        if(!selected||!verifyWebhook(raw,req.headers['x-shopify-hmac-sha256'],shopify.credentials(selected.domain).apiSecret))fail(401,'Invalid Flow lifecycle signature');
        const handle=FLOW_TRIGGERS[payload.flow_trigger_definition_id];
        const timestamp=Date.parse(payload.timestamp);
        if(!handle||typeof payload.has_enabled_flow!=='boolean'||!Number.isFinite(timestamp)||timestamp>Date.now()+300000)fail(400,'Invalid lifecycle payload');
        const state={enabled:payload.has_enabled_flow,updatedAt:new Date(timestamp).toISOString()};
        const result=await store.pool.query("INSERT INTO app_state(shop_id,key,value) VALUES($1,$2,$3) ON CONFLICT(shop_id,key) DO UPDATE SET value=EXCLUDED.value,revision=app_state.revision+1,updated_at=now() WHERE COALESCE(app_state.value->>'updatedAt','') < EXCLUDED.value->>'updatedAt' RETURNING key",[selected.id,`flow-lifecycle:${handle}`,JSON.stringify(state)]);
        return json(res,200,{received:true,updated:result.rows.length>0});
      }
      const publicDocument=path.match(/^\/public\/documents\/([a-z0-9-]+)\/([A-Za-z0-9-]+)$/);
      if(req.method==='GET'&&publicDocument){
        const [,id,documentId]=publicDocument;
        const grant=verifyToken(url.searchParams.get('token'),config.authSecret);
        if(grant.purpose!=='document-download'||grant.shopId!==id||grant.documentId!==documentId)fail(401,'Invalid document download link');
        activeInstallation(await store.installation(id));
        if(Object.hasOwn(grant,'documentVersion')&&(!Number.isSafeInteger(grant.documentVersion)||grant.documentVersion<0||grant.documentVersion>2147483647))fail(401,'Invalid document download version');
        const document=Object.hasOwn(grant,'documentVersion')?await store.documentVersion(id,documentId,grant.documentVersion):await store.document(id,documentId);if(!document)fail(404,'Document not found');
        const filename=String(document.snapshot.number).replace(/[^A-Za-z0-9._-]/g,'_');
        res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Robots-Tag','noindex, nofollow');
        return send(res,200,'application/pdf',await generatePdf(document.snapshot),{'Cache-Control':'private, no-store','Content-Disposition':`attachment; filename="${filename}.pdf"`});
      }
      if(req.method==='GET'&&path==='/auth/start'){
        const handoff=verifyToken(url.searchParams.get('token'),config.authSecret);
        if(handoff.purpose!=='oauth-handoff'||!handoff.nonce||!config.stores.some(s=>s.id===handoff.storeId))fail(401,'无效授权启动凭据');
        const nonceHash=createHash('sha256').update(`handoff:${handoff.nonce}`).digest('hex');
        if(!await store.consumeNonce(nonceHash,handoff.storeId))fail(401,'授权启动凭据已使用或过期');
        // Set OAuth state as a first-party top-level response. Setting a Lax
        // cookie inside the Shopify iframe is blocked by many browsers.
        const result=await shopify.begin(handoff.storeId);res.setHeader('Set-Cookie',result.cookie);
        res.writeHead(303,{Location:result.url,'Cache-Control':'no-store'});return res.end();
      }
      if(req.method==='GET'&&path==='/auth/callback'){
        const s=await shopify.callback(req,url);
        res.setHeader('Set-Cookie',[sessionCookie(signToken({role:'admin',shop:s.domain},config.authSecret),config.production),'cs_oauth=; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=0']);
        res.writeHead(303,{Location:`/?shop=${encodeURIComponent(s.domain)}#settings`});return res.end();
      }
      if(req.method==='POST'&&path==='/webhooks'){
        const raw=await body(req,4*1024*1024),s=shopify.findShop(req.headers['x-shopify-shop-domain']);
        if(!s||!verifyWebhook(raw,req.headers['x-shopify-hmac-sha256'],shopify.credentials(s.domain).apiSecret))fail(401,'无效 Webhook 签名');
        const topic=req.headers['x-shopify-topic'],eventId=req.headers['x-shopify-event-id']||req.headers['x-shopify-webhook-id'];
        if(!topics.has(topic)||!eventId||eventId.length>200)fail(400,'不支持的事件或缺少事件标识');
        let data;try{data=JSON.parse(raw);}catch{fail(400,'Invalid JSON');}
        const inserted=await store.receipt(s.id,eventId,topic,data);return json(res,200,{received:true,duplicate:!inserted});
      }
      const carrier=path.match(/^\/callbacks\/shipping\/([a-z0-9-]+)\/([A-Za-z0-9_-]+)$/);
      if(req.method==='POST'&&carrier){
        const id=carrier[1],installation=await store.installation(id);
        if(!installation?.active||!safeEqual(installation.carrier_token,carrier[2]))fail(401,'无效运费回调凭据');
        const input=await jsonBody(req),s=config.stores.find(s=>s.id===id);if(!s)fail(404,'Store not found');
        if(input.rate?.currency!==s.currency)return json(res,200,{rates:[]});
        try{return json(res,200,quoteShipping({...input.rate,rules:await store.get(id,`shipping-rules-${id}`,[])}));}catch(error){if(error.status===400)return json(res,200,{rates:[]});throw error;}
      }
      if(path.startsWith('/proxy/'))return await proxy(req,res,url);
      if(path==='/unsubscribe'){
        const token=url.searchParams.get('token'),p=verifyToken(token,config.authSecret);if(p.purpose!=='unsubscribe')fail(403,'无效退订链接');
        if(req.method==='GET')return send(res,200,'text/html; charset=utf-8',`<!doctype html><meta charset="utf-8"><title>Unsubscribe</title><main><h1>Cancel stock notification</h1><p>This cancels only this product notification.</p><form method="post"><button type="submit">Confirm unsubscribe</button></form></main>`);
        if(req.method==='POST'){await store.unsubscribe(p.shopId,p.subscriptionId);return send(res,200,'text/html; charset=utf-8','<!doctype html><meta charset="utf-8"><title>Unsubscribed</title><h1>Stock notification cancelled</h1>');}fail(405,'不支持此请求方法');
      }
      if(path.startsWith('/api/')){
        assertOrigin(req,config);
        if(req.method==='POST'&&path==='/api/login'){
          if(!config.adminPassword)fail(412,'管理员密码登录未启用，请从 Shopify 管理后台打开应用');
          if(!await store.throttle('admin-login',20))fail(429,'登录尝试过于频繁，请 15 分钟后重试');
          const {password}=await jsonBody(req,4096);if(!safeEqual(password,config.adminPassword))fail(401,'密码错误');
          res.setHeader('Set-Cookie',sessionCookie(signToken({role:'admin'},config.authSecret),config.production));return json(res,200,{ok:true});
        }
        const user=authenticate(req,config);
        if(req.method==='POST'&&path==='/api/logout'){res.setHeader('Set-Cookie',sessionCookie('',config.production,true));return json(res,200,{ok:true});}
        if(req.method==='GET'&&path==='/api/bootstrap')return json(res,200,await bootstrap(url.searchParams.get('store')||visibleStores(config,user)[0]?.id,user));
        const stateRoute=path.match(/^\/api\/state\/([a-z0-9-]+)\/([^/]+)$/);
        if(req.method==='PUT'&&stateRoute){
          const [,id,encodedKey]=stateRoute;authorizeStore(user,id,config);const key=decodeURIComponent(encodedKey);const input=await jsonBody(req);
          if(!Number.isInteger(input.revision)||input.revision<0)fail(400,'revision 必须为非负整数');
          const value=validateState(id,key,input.value,config);
          if(config.production&&key===`commerce-documents-${id}`&&value.settings.automaticInvoices)validateInvoiceSeller(value.settings);
          if(config.production&&key===`commerce-documents-${id}`&&value.settings.automaticEmail)assertDeliveryReady(config,value.settings,'documents',await flowState(id));
          if(config.production&&key===`commerce-restock-${id}`&&value.automatic)assertDeliveryReady(config,value,'restock',await flowState(id));
          const revision=await store.put(id,key,value,input.revision);
          await store.audit(id,'settings.updated',{key,revision});return json(res,200,{revision});
        }
        const route=path.match(/^\/api\/stores\/([a-z0-9-]+)\/(.*)$/);
        if(!route)fail(404,'接口不存在');
        const [,id,action]=route,s=authorizeStore(user,id,config);
        if(req.method==='GET'&&action==='documents/settings'){
          const row=(await store.pool.query('SELECT value,revision FROM app_state WHERE shop_id=$1 AND key=$2',[id,`commerce-documents-${id}`])).rows[0];
          return json(res,200,row?{value:row.value,revision:row.revision}:{value:{settings:{}},revision:0});
        }
        if(req.method==='GET'&&action==='documents/numbering')return json(res,200,await store.documentNumberingStatus(id));
        if(req.method==='PUT'&&action==='documents/numbering'){
          const input=await jsonBody(req,16384);
          if(!input||typeof input!=='object'||Array.isArray(input)||!Object.hasOwn(input,'settings')||!Object.hasOwn(input,'revision')||Object.keys(input).some(key=>!['settings','revision'].includes(key)))fail(400,'Provide numbering settings and their revision');
          const result=await store.saveDocumentNumbering(id,input.settings,input.revision);
          await store.audit(id,'documents.numbering_updated',{revision:result.revision});
          return json(res,200,result);
        }
        if(req.method==='POST'&&action==='templates/preview'){
          const input=await jsonBody(req,524288);
          if(!['invoice','restock','document-email'].includes(input.kind)||!['html','pdf',undefined].includes(input.format))fail(400,'Invalid template preview type or format');
          if(input.format==='pdf'&&input.kind!=='invoice')fail(400,'PDF preview is available for invoice templates');
          const settings=input.kind==='restock'?validateRestockSettings(input.settings||{}):validateDocumentSettings(input.settings||{});
          const preview=templatePreview(input.kind,settings,s);
          if(input.format==='pdf')return send(res,200,'application/pdf',await generatePdf(preview.snapshot),{'Content-Disposition':'inline; filename="PREVIEW-0001.pdf"'});
          const {snapshot,...view}=preview;return json(res,200,view);
        }
        if(req.method==='POST'&&action==='connect'){if(!s.domain)fail(412,'请先配置店铺域名');shopify.credentials(s.domain);if(config.shopifyAuthMode==='client_credentials'){const result=await shopify.connectClientCredentials(id);return json(res,200,{connected:true,jobId:result.jobId});}const nonce=randomUUID();await store.nonce(createHash('sha256').update(`handoff:${nonce}`).digest('hex'),id,new Date(Date.now()+60000));const token=signToken({purpose:'oauth-handoff',storeId:id,nonce},config.authSecret,60);return json(res,200,{url:`${config.appUrl}/auth/start?token=${encodeURIComponent(token)}`});}
        if(req.method==='POST'&&action==='sync'){activeInstallation(await store.installation(id));const jobId=await store.enqueue(id,'sync',{resource:'products'});await store.audit(id,'sync.requested',{jobId});return json(res,202,{jobId});}
        if(req.method==='GET'&&action==='orders'){
          if([...url.searchParams.keys()].some(key=>!['page','search','filter'].includes(key)))fail(400,'Invalid order list parameters');
          const settings=(await store.get(id,`commerce-documents-${id}`,{}))?.settings||{};
          return json(res,200,await orderListPage(store,id,{page:url.searchParams.get('page')??1,search:url.searchParams.get('search')??'',filter:url.searchParams.get('filter')??'all'},settings));
        }
        if(req.method==='GET'&&action==='orders/access'){
          activeInstallation(await store.installation(id));
          return json(res,200,await shopify.orderReadAccess(id));
        }
        if(req.method==='POST'&&action==='orders/sync'){
          activeInstallation(await store.installation(id));
          const access=await shopify.orderReadAccess(id);
          if(!access.allOrders)fail(412,'Full order history requires read_all_orders and read_orders. Release the updated Shopify app permissions, approve them for this store, then retry.');
          const window=await orderImportWindow(shopify,id,configuredOrderRange(config,id));
          const result=await store.transaction(async client=>{
            activeInstallation((await client.query('SELECT * FROM installations WHERE shop_id=$1 FOR UPDATE',[id])).rows[0]);
            // Match the worker lock order before superseding an in-flight page.
            await client.query("SELECT value FROM app_state WHERE shop_id=$1 AND key='last-order-sync' FOR UPDATE",[id]);
            const pending=(await client.query("SELECT id,payload FROM jobs WHERE shop_id=$1 AND kind='sync' AND payload->>'resource'='orders' AND payload->>'strategy'='bulk' AND payload->>'scope'=$2 AND COALESCE(payload->>'year','')=$3 AND payload->>'syncId'=(SELECT value->>'syncId' FROM app_state WHERE shop_id=$1 AND key='last-order-sync') AND status IN('pending','running') ORDER BY created_at DESC LIMIT 1",[id,window.scope,String(window.year??'')])).rows[0];
            if(pending){await client.query("UPDATE app_state SET value=(value - 'lastErrorCode') || jsonb_build_object('status','running','updatedAt',$3::text),revision=revision+1,updated_at=now() WHERE shop_id=$1 AND key='last-order-sync' AND value->>'syncId'=$2 AND value->>'status'='failed'",[id,pending.payload.syncId,new Date().toISOString()]);return {jobId:pending.id,reused:true};}
            await client.query("UPDATE jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE shop_id=$1 AND kind='sync' AND payload->>'resource'='orders' AND payload->>'orderId' IS NULL AND status IN('pending','running')",[id]);
            const {since,until,scope}=window,syncId=randomUUID(),jobId=randomUUID(),strategy='bulk';
            const state={...window,syncId,strategy,startedAt:new Date().toISOString(),updatedAt:until,status:'running',complete:false,count:0,reviewRequiredCount:0,cursor:null};
            await client.query('INSERT INTO app_state(shop_id,key,value) VALUES($1,$2,$3) ON CONFLICT(shop_id,key) DO UPDATE SET value=EXCLUDED.value,revision=app_state.revision+1,updated_at=now()',[id,'last-order-sync',JSON.stringify(state)]);
            await store.enqueue(id,'sync',{resource:'orders',...window,strategy,syncId},jobId,client);
            return {jobId,reused:false};
          });
          await store.audit(id,'orders.sync_requested',{jobId:result.jobId,reused:result.reused});return json(res,202,result);
        }
        if(req.method==='POST'&&action==='invoices/seller/import'){
          activeInstallation(await store.installation(id));
          const input=await jsonBody(req,1024);if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length)fail(400,'Store invoice details are read directly from Shopify');
          const profile=await shopify.invoiceSellerProfile(id),key=`commerce-documents-${id}`;
          const current=(await store.pool.query('SELECT value,revision FROM app_state WHERE shop_id=$1 AND key=$2',[id,key])).rows[0];
          const original=current?.value?.settings||{},prior=original.seller||original.legalEntity||{},seller={};
          for(const field of ['name','countryCode','email','vatNumber'])seller[field]=typeof prior[field]==='string'&&prior[field].trim()?prior[field]:profile.seller[field]||'';
          seller.address=Array.isArray(prior.address)&&prior.address.some(line=>String(line).trim())?prior.address:profile.seller.address;
          const settings=validateDocumentSettings({...original,seller});validateInvoiceSeller(settings);
          const revision=await store.put(id,key,{settings},current?.revision||0);
          await store.audit(id,'invoice.seller_imported',{source:'shopify',usedStoreName:profile.usedStoreName===true,vatNumberImported:false});
          return json(res,200,{seller,revision,source:'shopify',usedStoreName:profile.usedStoreName===true,vatNumberImported:false});
        }
        if(req.method==='POST'&&['invoices/from-order/preview','invoices/from-order'].includes(action)){
          activeInstallation(await store.installation(id));
          const input=await jsonBody(req,4096);
          if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['orderId','expectedUpdatedAt'].includes(key)))fail(400,'Provide a Shopify order ID');
          const {gid,sourceKey}=invoiceOrderId(input.orderId);
          const settings=validateDocumentSettings((await store.get(id,`commerce-documents-${id}`,{})).settings||{});
          const existing=await existingOrderInvoice(store,id,gid);
          if(existing)return json(res,200,action.endsWith('/preview')?{order:null,sellerReady:invoiceSellerReady(settings),existingDocument:{id:existing.id,number:existing.snapshot.number}}:{document:existing,reused:true});
          if(!action.endsWith('/preview')&&(typeof input.expectedUpdatedAt!=='string'||!input.expectedUpdatedAt))fail(412,'Preview the current order before issuing an invoice.');
          const order=await shopify.fetchOrderForInvoice(id,gid);
          if(invoiceOrderId(order.id).gid!==gid)fail(502,'Shopify returned a different order');
          if(action.endsWith('/preview'))return json(res,200,{order,sellerReady:invoiceSellerReady(settings),existingDocument:null});
          if(input.expectedUpdatedAt!==undefined&&(typeof input.expectedUpdatedAt!=='string'||input.expectedUpdatedAt!==order.sourceUpdatedAt))fail(412,'Order changed since preview. Refresh and review it before issuing an invoice.');
          validateInvoiceSeller(settings);
          const document=await store.createDocument(id,sourceKey,'invoice',number=>orderInvoiceSnapshot(order,settings,number));
          await store.audit(id,'invoice.issued_from_order',{documentId:document.id,orderId:gid,sourceOrderUpdatedAt:order.sourceUpdatedAt});
          return json(res,201,{document,reused:false});
        }
        if(req.method==='POST'&&action==='invoices/manual'){
          const key=safeId(req.headers['idempotency-key']);
          const input=validateManualInvoice(await jsonBody(req,131072));
          if(input.currency!==s.currency)fail(400,'Manual invoice currency must match the store currency');
          const settings=validateDocumentSettings((await store.get(id,`commerce-documents-${id}`,{})).settings||{});
          validateInvoiceSeller(settings);
          const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])])):value;
          const requestHash=createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');
          const document=await store.createDocument(id,`manual-invoice:${key}`,'invoice',number=>Object.freeze({...createManualInvoiceSnapshot({input,settings,number,issuedAt:new Date().toISOString()}),sourceRequestHash:requestHash}));
          if(document.snapshot.sourceRequestHash!==requestHash)fail(412,'This creation request was already used for a different invoice. Start a new manual invoice.');
          await store.audit(id,'invoice.issued_manually',{documentId:document.id});
          return json(res,201,{document});
        }
        if(req.method==='POST'&&action==='carrier'){activeInstallation(await store.installation(id));const result=await shopify.registerCarrier(id);await store.audit(id,'carrier.registered',{id:result.id});return json(res,201,{carrier:result});}
        if(req.method==='POST'&&action==='shipping/test'){const input=await jsonBody(req);if(input.currency!==s.currency)fail(400,'请使用店铺本位币进行运费测试');return json(res,200,quoteShipping({...input,rules:await store.get(id,`shipping-rules-${id}`,[])}));}
        if(req.method==='POST'&&action==='quotes'){
          const input=await jsonBody(req);if(input.currency!==s.currency)fail(400,'报价币种必须与当前店铺一致');
          const quote=validateQuote({...input,issuedAt:input.issuedAt||new Date().toISOString(),taxesIncluded:input.taxesIncluded??false});
          const settings=(await store.get(id,`commerce-documents-${id}`,{})).settings||{};
          const key=req.headers['idempotency-key']?safeId(req.headers['idempotency-key']):randomUUID();
          const document=await store.createDocument(id,`quote:${key}`,'quote',number=>createInvoiceSnapshot({order:quote,settings,number,type:'quote'}));
          await store.audit(id,'quote.created',{documentId:document.id});return json(res,201,{document});
        }
        const regenerationRoute=action.match(/^documents\/([A-Za-z0-9-]+)\/regenerate(\/preview)?$/);
        if(req.method==='POST'&&regenerationRoute){
          const documentId=regenerationRoute[1],input=await jsonBody(req,4096);
          if(!input||typeof input!=='object'||Array.isArray(input))fail(400,'Invalid invoice regeneration request');
          if(regenerationRoute[2]){
            if(Object.keys(input).length)fail(400,'Regeneration preview does not accept invoice overrides');
            return json(res,200,await regenerationPreview(id,documentId));
          }
          const fields=['expectedDocumentVersion','expectedSettingsRevision','expectedOrderUpdatedAt'];
          if(Object.keys(input).some(key=>!fields.includes(key))||fields.some(key=>!Object.hasOwn(input,key))||!Number.isSafeInteger(input.expectedDocumentVersion)||input.expectedDocumentVersion<0||input.expectedDocumentVersion>2147483647||!Number.isSafeInteger(input.expectedSettingsRevision)||input.expectedSettingsRevision<0||input.expectedSettingsRevision>2147483647||!(input.expectedOrderUpdatedAt===null||typeof input.expectedOrderUpdatedAt==='string'&&input.expectedOrderUpdatedAt))fail(400,'Preview the invoice before regenerating it');
          const requestKey=safeId(req.headers['idempotency-key']),requestHash=createHash('sha256').update(JSON.stringify(fields.map(key=>input[key]))).digest('hex');
          const replay=await store.regenerationRequest(id,documentId,requestKey);
          if(replay){
            if(replay.request_hash!==requestHash)fail(412,'This regeneration request was already used for different inputs');
            return json(res,200,{document:await store.documentVersion(id,documentId,replay.version),reused:true});
          }
          const preview=await regenerationPreview(id,documentId);
          if(preview.documentVersion!==input.expectedDocumentVersion)fail(409,'Invoice changed since preview. Refresh and review it again.');
          if(preview.settingsRevision!==input.expectedSettingsRevision)fail(409,'Invoice settings changed since preview. Refresh and review it again.');
          if(preview.orderUpdatedAt!==input.expectedOrderUpdatedAt)fail(409,'Order changed since regeneration preview. Refresh and review it again.');
          const result=await store.saveDocumentRevision(id,documentId,{requestKey,requestHash,...input,snapshot:preview.snapshot});
          if(!result.reused)await store.audit(id,'invoice.regenerated',{documentId,version:result.document.version,settingsRevision:preview.settingsRevision});
          return json(res,200,result);
        }
        const docRoute=action.match(/^documents\/([A-Za-z0-9-]+)\.(pdf|html)$/);
        if(req.method==='GET'&&docRoute){
          const version=url.searchParams.get('version');if(version!==null&&(!/^(?:0|[1-9]\d*)$/.test(version)||!Number.isSafeInteger(Number(version))||Number(version)>2147483647))fail(400,'Invalid document version');
          const document=version===null?await store.activeDocument(id,docRoute[1]):await store.documentVersion(id,docRoute[1],Number(version));if(!document)fail(404,'单据不存在');
          if(docRoute[2]==='html')return send(res,200,'text/html; charset=utf-8',renderDocumentHtml(document.snapshot));
          return send(res,200,'application/pdf',await generatePdf(document.snapshot),{'Content-Disposition':`attachment; filename="${document.snapshot.number}.pdf"`});
        }
        const mailRoute=action.match(/^documents\/([A-Za-z0-9-]+)\/send$/);
        if(req.method==='POST'&&mailRoute){const settings=validateDocumentSettings((await store.get(id,`commerce-documents-${id}`,{})).settings||{});assertDeliveryReady(config,settings,'documents',await flowState(id));const document=await store.activeDocument(id,mailRoute[1]);if(!document)fail(404,'单据不存在');const input=await jsonBody(req,4096),to=assertEmail(input.to||document.snapshot.customer.email);const requestKey=req.headers['idempotency-key']?safeId(req.headers['idempotency-key']):randomUUID();const channel=deliveryChannel(settings,'documents');const jobId=await store.enqueue(id,'document-email',{documentId:document.id,documentVersion:document.version,to,channel},`document-mail:${id}:${document.id}:${requestKey}`);await store.audit(id,'document.send_requested',{documentId:document.id,documentVersion:document.version,jobId,channel});return json(res,202,{jobId,channel});}
        if(req.method==='POST'&&action==='subscriptions'){const subscription=await saveSubscription(id,await jsonBody(req,16384));return json(res,201,{subscription});}
        const retry=action.match(/^jobs\/(.+)\/retry$/);
        if(req.method==='POST'&&retry){const jobId=decodeURIComponent(retry[1]);const prior=(await store.pool.query('SELECT kind,payload FROM jobs WHERE shop_id=$1 AND id=$2',[id,jobId])).rows[0];if(prior&&['document-email','restock-email'].includes(prior.kind)&&prior.payload.deliveryStartedAt&&Date.now()-Date.parse(prior.payload.deliveryStartedAt)>23*3600000)fail(409,'邮件已超出提供方的安全幂等窗口，请先核对发送记录，再通过单据发送创建新任务');const {rows}=await store.pool.query("UPDATE jobs SET status='pending',attempts=0,run_at=now(),last_error=NULL,lease_token=NULL,lease_until=NULL WHERE shop_id=$1 AND id=$2 AND status='failed' RETURNING id",[id,jobId]);if(!rows.length)fail(409,'仅可重试已失败任务');await store.audit(id,'job.retried',{jobId});return json(res,202,{jobId});}
        const discount=action.match(/^bundles\/([^/]+)\/discount$/);
        if(req.method==='POST'&&discount){
          activeInstallation(await store.installation(id));
          const bundleId=decodeURIComponent(discount[1]),bundles=await store.get(id,`commerce-bundles-${id}`,[]),bundle=bundles.find(b=>b.id===bundleId);if(!bundle)fail(404,'组合不存在');
          return json(res,200,await publishBundle({store,shopify,storeId:id,bundle}));
        }
        fail(404,'接口不存在');
      }
      if(req.method!=='GET'&&req.method!=='HEAD')fail(405,'不支持此请求方法');
      let decoded;try{decoded=decodeURIComponent(path);}catch{fail(400,'Invalid path');}
      const appPage=decoded==='/'||/^\/(?:overview|shipping|bundles|documents|restock|analytics|settings|storefront)$/.test(decoded);
      const file=resolve(uiRoot,appPage?'index.html':`.${decoded}`);
      if(!file.startsWith(uiRoot+sep)||!['.html','.js','.css','.svg','.png','.jpg','.jpeg'].includes(extname(file))||file.endsWith('package.json')||(config.production&&(file.includes('standalone')||file.includes('screenshots'))))fail(404,'文件不存在');
      let content;try{content=await readFile(file);}catch{fail(404,'文件不存在');}
      if(extname(file)==='.html'&&file.endsWith('index.html')){
        const shop=url.searchParams.get('shop'),s=config.stores.find(s=>s.domain===shop),apiKey=s&&config.credentialsFor(s.domain).apiKey;
        if(apiKey)content=Buffer.from(content.toString().replace('</head>',`<meta name="shopify-api-key" content="${String(apiKey).replace(/[^A-Za-z0-9_-]/g,'')}"><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script></head>`));
      }
      send(res,200,{'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg'}[extname(file)],req.method==='HEAD'?'':content);
    }catch(error){
      if(res.headersSent){res.destroy();return;}
      const status=Number.isInteger(error.status)?error.status:500;
      if(status>=500)console.error(JSON.stringify({severity:'ERROR',requestId,status,code:error.code||'INTERNAL_ERROR'}));
      json(res,status,{error:status>=500?'服务暂时无法完成请求，请查看任务或服务日志':error.message,requestId});
    }
  }
  return createServer(handler);
}
