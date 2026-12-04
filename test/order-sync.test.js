import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.js';
import {ShopifyService} from '../server/shopify.js';
import {orderFromGraphql,orderSummaryFromGraphql,normalizeShopifyOrderId} from '../server/order-adapter.js';
import {createInvoiceSnapshot} from '../server/domain/documents.js';
import {createJobRunner} from '../server/jobs.js';
import {seal,unseal} from '../server/security.js';

const money=(amount,currencyCode='GBP')=>({shopMoney:{amount,currencyCode:'GBP'},presentmentMoney:{amount,currencyCode}});
const connection=(nodes,hasNextPage=false,endCursor=null)=>({nodes,pageInfo:{hasNextPage,endCursor}});
const line=(id=11)=>({id:`gid://shopify/LineItem/${id}`,title:'Training rack',sku:'RACK-1',quantity:2,currentQuantity:2,isGiftCard:false,originalUnitPriceSet:money('100.00'),originalTotalSet:money('200.00'),discountAllocations:[{allocatedAmountSet:money('20.00')}],taxLines:[{title:'VAT',rate:0.2,priceSet:money('36.00')}]});
function source(){
  return {id:'gid://shopify/Order/123',name:'#123',createdAt:'2026-11-24T03:00:00Z',updatedAt:'2026-11-24T03:00:01Z',processedAt:'2026-11-24T03:00:00Z',currencyCode:'GBP',presentmentCurrencyCode:'GBP',customerLocale:'de-DE',email:'emma@example.com',displayFinancialStatus:'PAID',cancelledAt:null,edited:false,estimatedTaxes:false,test:false,refunds:[],taxesIncluded:false,billingAddress:{name:'Emma Example',address1:'1 Customer Street',zip:'SW1A 1AA',city:'London',country:'United Kingdom',countryCodeV2:'GB'},
    lineItems:connection([line()]),shippingLines:connection([{id:'gid://shopify/ShippingLine/1',isRemoved:false,originalPriceSet:money('10.00'),discountedPriceSet:money('5.00'),discountAllocations:[{allocatedAmountSet:money('5.00')}],taxLines:[{title:'VAT',rate:0.2,priceSet:money('1.00')}]}]),
    subtotalPriceSet:money('180.00'),currentSubtotalPriceSet:money('180.00'),totalDiscountsSet:money('25.00'),currentTotalDiscountsSet:money('25.00'),totalTaxSet:money('37.00'),currentTotalTaxSet:money('37.00'),totalPriceSet:money('222.00'),originalTotalPriceSet:money('222.00'),currentTotalPriceSet:money('222.00'),currentShippingPriceSet:money('5.00'),totalOutstandingSet:money('0.00'),totalRefundedSet:money('0.00'),totalTipReceivedSet:money('0.00'),originalTotalAdditionalFeesSet:null,currentTotalAdditionalFeesSet:null,originalTotalDutiesSet:null,currentTotalDutiesSet:null};
}
async function fixture(t){const store=await createStore({production:false});await store.init({skipLock:true});t.after(()=>store.close());const config={mode:'production',stores:[{id:'uk',domain:'example.myshopify.com'}]};const shopify=new ShopifyService(config,store,()=>{throw new Error('No external calls expected');});await store.saveInstallation('uk','mock-encrypted-token','mock-carrier');return {store,config,shopify};}
async function syncJob(store,syncId='sync-a',extra={}){
  const until=new Date().toISOString(),since=new Date(Date.parse(until)-60*86400000).toISOString();
  await store.set('uk','last-order-sync',{syncId,since,until,startedAt:until,updatedAt:until,status:'running',complete:false,count:0,reviewRequiredCount:0,cursor:null,...extra});
  await store.enqueue('uk','sync',{resource:'orders',syncId,since,until,...extra},`first-${syncId}`);
  return (await store.claim(1))[0];
}
const options=job=>({...job.payload,jobId:job.id,leaseToken:job.lease_token});
const allAccess=()=>({allOrders:true,scopes:['read_orders','read_all_orders']});
const historicalSource=(id=123)=>({...source(),id:`gid://shopify/Order/${id}`,createdAt:'2020-02-02T03:00:00Z',updatedAt:'2020-02-02T03:00:01Z'});

test('full-history permissions are verified against the installation and require both order scopes',async t=>{
  const {shopify}=await fixture(t);let handles=['read_orders','read_all_orders'];
  shopify.graphql=async(id,query)=>{assert.equal(id,'uk');assert.match(query,/currentAppInstallation\{id accessScopes\{handle\}\}/);return {currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:handles.map(handle=>({handle}))}};};
  assert.equal((await shopify.orderReadAccess('uk')).allOrders,true);
  handles=['write_orders','read_all_orders'];assert.equal((await shopify.orderReadAccess('uk')).allOrders,true);
  for(const values of [['read_orders'],['read_all_orders'],[]]){handles=values;assert.equal((await shopify.orderReadAccess('uk')).allOrders,false);}
  shopify.graphql=async()=>({currentAppInstallation:{id:'installation',accessScopes:[{}]}});await assert.rejects(shopify.orderReadAccess('uk'),{status:502});
});

test('scope upgrades refresh an existing organization token once and never queue unrelated work',async t=>{
  const {shopify,store,config}=await fixture(t);config.shopifyScopes='read_orders,read_all_orders';let refreshed=false,calls=0;
  shopify.graphql=async()=>{calls++;return {currentAppInstallation:{id:'installation',accessScopes:(refreshed?['read_orders','read_all_orders']:['read_orders']).map(handle=>({handle}))}};};
  shopify.accessToken=async(id,options)=>{assert.equal(id,'uk');assert.deepEqual(options,{refreshClientCredentials:true,refreshMissingScopes:['read_all_orders']});refreshed=true;return 'not-a-real-token';};
  assert.equal((await shopify.orderReadAccess('uk')).allOrders,true);assert.equal(calls,2);assert.equal((await store.list('jobs','uk')).length,0);
  refreshed=false;shopify.accessToken=async()=>{throw Object.assign(new Error('Permissions not yet approved'),{status:412});};assert.equal((await shopify.orderReadAccess('uk')).allOrders,false);
});

test('organization permission refresh replaces an unexpired token only after all required scopes are granted',async t=>{
  const {shopify,store,config}=await fixture(t);config.shopifyScopes='read_orders,read_all_orders';config.encryptionKey=Buffer.alloc(32,17).toString('base64');let grants=0;
  const original=seal({strategy:'client_credentials',access_token:'fixture-old-access',scope:'read_orders',expiresAt:Date.now()+86400000},config.encryptionKey);
  await store.saveInstallation('uk',original,'stable-carrier');
  shopify.tokenRequest=async()=>{grants++;return {strategy:'client_credentials',access_token:'fixture-new-access',scope:'read_orders,read_all_orders',expiresAt:Date.now()+86400000};};
  assert.equal(await shopify.accessToken('uk'),'fixture-old-access');assert.equal(grants,0);
  assert.equal(await shopify.accessToken('uk',{refreshClientCredentials:true}),'fixture-new-access');assert.equal(grants,1);
  const row=await store.installation('uk');assert.equal(row.carrier_token,'stable-carrier');assert.equal(unseal(row.token_cipher,config.encryptionKey).scope,'read_orders,read_all_orders');
  shopify.tokenRequest=async()=>({strategy:'client_credentials',access_token:'insufficient',scope:'read_orders',expiresAt:Date.now()+86400000});
  await assert.rejects(shopify.accessToken('uk',{refreshClientCredentials:true}),{status:412});assert.equal((await store.installation('uk')).token_cipher,row.token_cipher);assert.equal((await store.list('jobs','uk')).length,0);
});

test('installation access does not bypass an older cached token and upgraded tokens are not regranted repeatedly',async t=>{
  const {shopify,store,config}=await fixture(t);config.shopifyScopes='read_orders,read_all_orders';config.encryptionKey=Buffer.alloc(32,18).toString('base64');let grants=0;
  await store.saveInstallation('uk',seal({strategy:'client_credentials',access_token:'fixture-old-access',scope:'read_orders',expiresAt:Date.now()+86400000},config.encryptionKey));
  shopify.graphql=async()=>({currentAppInstallation:{id:'installation',accessScopes:['read_orders','read_all_orders'].map(handle=>({handle}))}});
  shopify.tokenRequest=async()=>{grants++;return {strategy:'client_credentials',access_token:'fixture-new-access',scope:'read_orders,read_all_orders',expiresAt:Date.now()+86400000};};
  assert.equal((await shopify.orderReadAccess('uk')).allOrders,true);assert.equal(grants,1);assert.equal(unseal((await store.installation('uk')).token_cipher,config.encryptionKey).access_token,'fixture-new-access');
  assert.equal((await shopify.orderReadAccess('uk')).allOrders,true);assert.equal(grants,1);
});

test('full-history imports include old orders with only a fixed upper snapshot bound and never issue documents',async t=>{
  const {store,shopify}=await fixture(t),job=await syncJob(store,'all-history',{scope:'all',since:null});let accessChecks=0;
  shopify.orderReadAccess=async()=>{accessChecks++;return allAccess();};
  shopify.graphql=async(_,query,variables)=>{assert.match(query,/sortKey:ID,reverse:true/);assert.doesNotMatch(variables.query,/created_at:>=/);assert.equal(variables.query,`created_at:<='${job.payload.until}'`);assert.equal(variables.after,null);return {orders:connection([historicalSource()])};};
  assert.deepEqual(await shopify.syncOrders('uk',null,options(job)),{orders:1,complete:true});
  assert.equal(accessChecks,1);assert.equal((await store.list('orders','uk'))[0].data.createdAt,'2020-02-02T03:00:00.000Z');
  const state=await store.get('uk','last-order-sync');assert.equal(state.scope,'all');assert.equal(state.since,null);assert.equal(state.complete,true);assert.equal(state.count,1);
  assert.equal((await store.list('documents','uk')).length,0);assert.equal((await store.list('jobs','uk')).length,1);
});

test('full-history cursor pages remain replay-safe and retain the original snapshot and scope',async t=>{
  const {store,shopify}=await fixture(t),job=await syncJob(store,'all-pages',{scope:'all',since:null});
  shopify.orderReadAccess=async()=>allAccess();shopify.graphql=async()=>({orders:connection([historicalSource(1000)],true,'page-two')});
  await shopify.syncOrders('uk',null,options(job));assert.equal((await shopify.syncOrders('uk',null,options(job))).duplicate,true);
  assert.equal((await store.get('uk','last-order-sync')).count,1);assert.equal((await store.list('jobs','uk')).length,2);
  await store.finish(job);const next=(await store.claim(1))[0];assert.equal(next.payload.scope,'all');assert.equal(next.payload.since,null);assert.equal(next.payload.until,job.payload.until);assert.equal(next.payload.lastOrderId,'1000');
  shopify.graphql=async(_,query,variables)=>{assert.equal(variables.after,'page-two');return {orders:connection([historicalSource(999)])};};
  await shopify.syncOrders('uk',next.payload.cursor,options(next));assert.equal((await store.get('uk','last-order-sync')).count,2);assert.equal((await store.get('uk','last-order-sync')).complete,true);
});

test('full-history partitions restart before 25000 orders and retain exact large ID boundaries',async t=>{
  const {store,shopify}=await fixture(t),job=await syncJob(store,'all-large',{scope:'all',since:null,cursor:'segment-cursor',lastOrderId:'90071992547409932',connectionCount:4999,count:4999});let accessChecks=0;
  shopify.orderReadAccess=async()=>{accessChecks++;return allAccess();};
  shopify.graphql=async(_,query,variables)=>{assert.equal(variables.after,'segment-cursor');return {orders:connection([historicalSource('90071992547409931')],true,'unused-cursor')};};
  assert.equal((await shopify.syncOrders('uk',job.payload.cursor,options(job))).complete,false);
  const state=await store.get('uk','last-order-sync');assert.equal(state.count,5000);assert.equal(state.cursor,null);assert.equal(state.beforeId,'90071992547409931');assert.equal(state.connectionCount,0);
  await store.finish(job);const next=(await store.claim(1))[0];assert.equal(next.payload.cursor,null);assert.equal(next.payload.beforeId,'90071992547409931');assert.equal(next.payload.connectionCount,0);
  shopify.graphql=async(_,query,variables)=>{assert.equal(variables.after,null);assert.match(variables.query,/ AND id:<90071992547409931$/);assert.match(variables.query,/created_at:<=/);return {orders:connection([historicalSource('90071992547409930')])};};
  await shopify.syncOrders('uk',null,options(next));assert.equal(accessChecks,1);assert.equal((await store.get('uk','last-order-sync')).count,5001);assert.equal((await store.get('uk','last-order-sync')).complete,true);
});

test('full-history imports refuse missing permissions, nonadvancing IDs and orders outside the snapshot',async t=>{
  const {store,shopify}=await fixture(t),job=await syncJob(store,'all-invalid',{scope:'all',since:null});let calls=0;
  shopify.orderReadAccess=async()=>({allOrders:false,scopes:['read_orders']});shopify.graphql=async()=>{calls++;return {orders:connection([])};};
  await assert.rejects(shopify.syncOrders('uk',null,options(job)),error=>error.status===412&&/read_all_orders/.test(error.message));assert.equal(calls,0);
  shopify.orderReadAccess=async()=>allAccess();
  for(const nodes of [[historicalSource(123),historicalSource(123)],[historicalSource(122),historicalSource(123)],[{...historicalSource(123),createdAt:new Date(Date.parse(job.payload.until)+1000).toISOString()}]]){
    shopify.graphql=async()=>({orders:connection(nodes)});await assert.rejects(shopify.syncOrders('uk',null,options(job)),{status:502});
  }
  assert.equal((await store.get('uk','last-order-sync')).count,0);assert.equal((await store.list('orders','uk')).length,0);
});

test('job runner forwards full-history progress fields without creating invoices or email jobs',async t=>{
  const {store,config,shopify}=await fixture(t),job=await syncJob(store,'all-runner',{scope:'all',since:null,beforeId:'999',lastOrderId:'998',connectionCount:25,cursor:'next'});
  await store.pool.query("UPDATE jobs SET status='pending',lease_token=NULL WHERE id=$1",[job.id]);
  shopify.syncOrders=async(id,cursor,options)=>{assert.equal(id,'uk');assert.equal(cursor,'next');assert.equal(options.scope,'all');assert.equal(options.since,null);assert.equal(options.beforeId,'999');assert.equal(options.lastOrderId,'998');assert.equal(options.connectionCount,25);assert.equal(options.syncId,'all-runner');assert.ok(options.leaseToken);return {orders:0,complete:true};};
  await createJobRunner({config,store,shopify})(1);assert.equal((await store.list('jobs','uk')).length,1);assert.equal((await store.list('documents','uk')).length,0);
});

test('complete paid GraphQL order reconciles actual item and shipping discounts without copying full PCD into summaries',()=>{
  const value=source(),before=structuredClone(value),canonical=orderFromGraphql(value);
  assert.deepEqual(value,before);assert.equal(canonical.totalMinor,22200);assert.equal(canonical.shippingMinor,500);assert.equal(canonical.shippingTaxMinor,100);assert.equal(canonical.lineItems[0].discountMinor,2000);
  const summary=orderSummaryFromGraphql(value);assert.equal(summary.invoiceEligible,true);assert.deepEqual(summary.customer,{name:'Emma Example',email:'emma@example.com'});assert.equal(summary.lineItems,undefined);assert.equal(summary.billingAddress,undefined);assert.equal(summary.customer.address,undefined);
  value.totalDiscountsSet=value.currentTotalDiscountsSet=money('20.00');assert.equal(orderFromGraphql(value).totalMinor,22200,'aggregate discount scope never changes exact line and shipping reconciliation');
  value.taxesIncluded=true;value.totalPriceSet=value.currentTotalPriceSet=value.originalTotalPriceSet=money('185.00');assert.equal(orderFromGraphql(value).totalMinor,18500);
});

test('rounded presentment unit prices preserve original exact line totals in invoice snapshots',()=>{
  const value=source();value.lineItems.nodes[0].quantity=value.lineItems.nodes[0].currentQuantity=3;
  value.lineItems.nodes[0].originalUnitPriceSet=money('66.67');
  const canonical=orderFromGraphql(value);assert.equal(canonical.lineItems[0].lineTotalMinor,20000);
  const snapshot=createInvoiceSnapshot({order:canonical,settings:{seller:{name:'Example Ltd',countryCode:'GB',address:['1 Seller Street']}},number:'INV-TEST'});
  assert.equal(snapshot.totalMinor,22200);
  value.presentmentCurrencyCode='EUR';assert.throws(()=>orderFromGraphql(value),{code:'ORDER_DATA_INCOMPLETE'});
});

test('invoice shipping address is separate from billing and remains absent for digital orders',()=>{
  const value=source(); assert.equal(orderFromGraphql(value).shippingAddress,null);
  value.shippingAddress={name:'Different recipient',address1:'Delivery street',zip:'10115',city:'Berlin',country:'Germany',countryCodeV2:'DE'};
  const order=orderFromGraphql(value); assert.equal(order.customer.name,'Emma Example');assert.equal(order.shippingAddress.name,'Different recipient');assert.match(order.shippingAddress.address.join(' '),/Delivery street/);
  assert.equal(orderSummaryFromGraphql(value).shippingAddress,undefined);
  value.shippingAddress.address1='Changed';assert.match(order.shippingAddress.address.join(' '),/Delivery street/);
});

test('unpaid/cancelled/refunded/edited/test or incomplete and unreconciled GraphQL orders fail before issuance',()=>{
  for(const mutate of [v=>v.displayFinancialStatus='AUTHORIZED',v=>v.cancelledAt='2026-11-25T00:00:00Z',v=>v.refunds=[{id:'r'}],v=>v.edited=true,v=>v.test=true,v=>v.estimatedTaxes=true,v=>v.totalOutstandingSet=money('1.00'),v=>delete v.cancelledAt,v=>v.lineItems.pageInfo.hasNextPage=true,v=>delete v.lineItems.nodes[0].taxLines,v=>v.lineItems.nodes[0].currentQuantity=1,v=>v.shippingLines.nodes[0].discountedPriceSet=money('4.00'),v=>v.currentTotalTaxSet=money('36.00'),v=>v.currentTotalDiscountsSet=money('24.00'),v=>v.currentTotalAdditionalFeesSet=money('1.00'),v=>v.currentTotalPriceSet=money('223.00'),v=>v.billingAddress={name:'Emma Example'},v=>delete v.billingAddress.countryCodeV2]){
    const value=source();mutate(value);assert.throws(()=>orderFromGraphql(value),error=>error.code==='ORDER_DATA_INCOMPLETE'&&error.status===422);
  }
  assert.equal(normalizeShopifyOrderId(123),'gid://shopify/Order/123');assert.throws(()=>normalizeShopifyOrderId(Number.MAX_SAFE_INTEGER+1));assert.throws(()=>normalizeShopifyOrderId('gid://shopify/Product/123'));
});

test('order summary import is paginated, durable and page replay does not double-count or duplicate jobs',async t=>{
  const {store,shopify}=await fixture(t),job=await syncJob(store);let calls=0;
  shopify.graphql=async(_,query,variables)=>{calls++;assert.match(query,/orders\(first:25/);assert.match(variables.query,/created_at:>=/);assert.equal(variables.after,null);return {orders:connection([source()],true,'next-cursor')};};
  assert.deepEqual(await shopify.syncOrders('uk',null,options(job)),{orders:1,complete:false});
  assert.equal((await store.get('uk','last-order-sync')).count,1);
  assert.equal((await store.list('jobs','uk')).length,2);
  assert.equal((await shopify.syncOrders('uk',null,options(job))).duplicate,true);
  assert.equal((await store.get('uk','last-order-sync')).count,1);assert.equal((await store.list('jobs','uk')).length,2);
  const cached=(await store.list('orders','uk'))[0].data;assert.equal(cached.id,'gid://shopify/Order/123');assert.equal(cached.lineItems,undefined);assert.equal(calls,2);
  await store.finish(job);const next=(await store.claim(1))[0];shopify.graphql=async(_,query,variables)=>{assert.equal(variables.after,'next-cursor');return {orders:connection([])};};
  await shopify.syncOrders('uk',next.payload.cursor,options(next));assert.equal((await store.get('uk','last-order-sync')).complete,true);
});

test('obsolete imports and lost leases cannot overwrite current order summaries or progress',async t=>{
  const {store,shopify}=await fixture(t),job=await syncJob(store);let calls=0;
  shopify.graphql=async()=>{calls++;return {orders:connection([source()])};};
  await store.set('uk','last-order-sync',{...(await store.get('uk','last-order-sync')),syncId:'sync-new'});
  assert.equal((await shopify.syncOrders('uk',null,options(job))).skipped,'obsolete_sync');assert.equal(calls,0);
  await store.set('uk','last-order-sync',{...(await store.get('uk','last-order-sync')),syncId:job.payload.syncId});
  await assert.rejects(shopify.syncOrders('uk',null,{...options(job),leaseToken:'lost'}),{status:409});assert.equal((await store.list('orders','uk')).length,0);assert.equal((await store.get('uk','last-order-sync')).count,0);
});

test('fresh invoice preparation fetches all lines and rejects changing order versions during pagination',async t=>{
  const {store,shopify}=await fixture(t);let changed=false,calls=0;
  shopify.graphql=async(_,query,variables)=>{calls++;assert.equal(variables.id,'gid://shopify/Order/123');if(!variables.after){const value=source();value.lineItems=connection([],true,'lines-cursor');return {order:value};}assert.match(query,/lineItems\(first:25,after:\$after\)/);return {order:{id:'gid://shopify/Order/123',updatedAt:changed?'2026-11-24T03:00:02Z':source().updatedAt,lineItems:connection([line()])}};};
  assert.equal((await shopify.fetchOrderForInvoice('uk','123')).totalMinor,22200);assert.equal(calls,2);assert.equal((await store.list('orders','uk')).length,0,'fresh details never persist as cache');
  changed=true;await assert.rejects(shopify.fetchOrderForInvoice('uk','123'),{status:409});
});

test('summary refresh never regresses a newer cached order version and removes legacy numeric cache keys',async t=>{
  const {store,shopify}=await fixture(t),newer=source();newer.updatedAt='2026-11-25T00:00:00Z';
  await store.upsert('orders','uk','123',{id:'123',lineItems:[{private:'legacy'}]});shopify.graphql=async()=>({order:newer});await shopify.refreshOrder('uk',123);
  shopify.graphql=async()=>({order:source()});await shopify.refreshOrder('uk',123);
  const cached=await store.list('orders','uk');assert.equal(cached.length,1);assert.equal(cached[0].data.sourceUpdatedAt,'2026-11-25T00:00:00.000Z');assert.equal(cached[0].data.lineItems,undefined);
});

test('invoice seller profile uses actual Shopify company or store name and never invents tax registration',async t=>{
  const {shopify}=await fixture(t);let company='Example Legal Ltd';
  shopify.graphql=async(_,query)=>{assert.match(query,/shop\{name contactEmail shopAddress/);return {shop:{name:'Example Store',contactEmail:'billing@example.com',shopAddress:{company,address1:'1 Seller Street',city:'London',zip:'SW1A 1AA',country:'United Kingdom',countryCodeV2:'GB'}}};};
  const profile=await shopify.invoiceSellerProfile('uk');assert.equal(profile.source,'shopify');assert.equal(profile.usedStoreName,false);assert.equal(profile.seller.name,'Example Legal Ltd');assert.deepEqual(profile.seller.address,['1 Seller Street','SW1A 1AA London','United Kingdom']);assert.equal(profile.seller.email,'billing@example.com');assert.equal(profile.seller.vatNumber,'');
  company='';const fallback=await shopify.invoiceSellerProfile('uk');assert.equal(fallback.seller.name,'Example Store');assert.equal(fallback.usedStoreName,true);
});

test('failed current order imports expose a safe error and stale failures cannot overwrite a newer sync',async t=>{
  const {store,config,shopify}=await fixture(t),job=await syncJob(store);
  await store.pool.query("UPDATE jobs SET status='pending',lease_token=NULL WHERE id=$1",[job.id]);
  shopify.syncOrders=async()=>{throw Object.assign(new Error('Private upstream detail'),{code:'SHOPIFY_ACCESS_DENIED'});};
  await createJobRunner({config,store,shopify})(1);assert.equal((await store.get('uk','last-order-sync')).lastErrorCode,'SHOPIFY_ACCESS_DENIED');
  await store.set('uk','last-order-sync',{...(await store.get('uk','last-order-sync')),syncId:'sync-new',status:'running',lastErrorCode:null});
  await store.pool.query('UPDATE jobs SET run_at=now() WHERE id=$1',[job.id]);await createJobRunner({config,store,shopify})(1);
  assert.equal((await store.get('uk','last-order-sync')).status,'running');assert.equal((await store.get('uk','last-order-sync')).lastErrorCode,null);
});
