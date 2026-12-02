import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.js';
import {ShopifyService} from '../server/shopify.js';
import {orderFromGraphql,orderSummaryFromGraphql,normalizeShopifyOrderId} from '../server/order-adapter.js';
import {createInvoiceSnapshot} from '../server/domain/documents.js';
import {createJobRunner} from '../server/jobs.js';

const money=(amount,currencyCode='GBP')=>({shopMoney:{amount,currencyCode:'GBP'},presentmentMoney:{amount,currencyCode}});
const connection=(nodes,hasNextPage=false,endCursor=null)=>({nodes,pageInfo:{hasNextPage,endCursor}});
const line=(id=11)=>({id:`gid://shopify/LineItem/${id}`,title:'Training rack',sku:'RACK-1',quantity:2,currentQuantity:2,isGiftCard:false,originalUnitPriceSet:money('100.00'),originalTotalSet:money('200.00'),discountAllocations:[{allocatedAmountSet:money('20.00')}],taxLines:[{title:'VAT',rate:0.2,priceSet:money('36.00')}]});
function source(){
  return {id:'gid://shopify/Order/123',name:'#123',createdAt:'2026-11-24T03:00:00Z',updatedAt:'2026-11-24T03:00:01Z',processedAt:'2026-11-24T03:00:00Z',currencyCode:'GBP',presentmentCurrencyCode:'GBP',customerLocale:'de-DE',email:'emma@example.com',displayFinancialStatus:'PAID',cancelledAt:null,edited:false,estimatedTaxes:false,test:false,refunds:[],taxesIncluded:false,billingAddress:{name:'Emma Example',address1:'1 Customer Street',zip:'SW1A 1AA',city:'London',country:'United Kingdom',countryCodeV2:'GB'},
    lineItems:connection([line()]),shippingLines:connection([{id:'gid://shopify/ShippingLine/1',isRemoved:false,originalPriceSet:money('10.00'),discountedPriceSet:money('5.00'),discountAllocations:[{allocatedAmountSet:money('5.00')}],taxLines:[{title:'VAT',rate:0.2,priceSet:money('1.00')}]}]),
    subtotalPriceSet:money('180.00'),currentSubtotalPriceSet:money('180.00'),totalDiscountsSet:money('25.00'),currentTotalDiscountsSet:money('25.00'),totalTaxSet:money('37.00'),currentTotalTaxSet:money('37.00'),totalPriceSet:money('222.00'),originalTotalPriceSet:money('222.00'),currentTotalPriceSet:money('222.00'),currentShippingPriceSet:money('5.00'),totalOutstandingSet:money('0.00'),totalRefundedSet:money('0.00'),totalTipReceivedSet:money('0.00'),originalTotalAdditionalFeesSet:null,currentTotalAdditionalFeesSet:null,originalTotalDutiesSet:null,currentTotalDutiesSet:null};
}
async function fixture(t){const store=await createStore({production:false});await store.init({skipLock:true});t.after(()=>store.close());const config={mode:'production',stores:[{id:'uk',domain:'example.myshopify.com'}]};const shopify=new ShopifyService(config,store,()=>{throw new Error('No external calls expected');});await store.saveInstallation('uk','mock-encrypted-token','mock-carrier');return {store,config,shopify};}
async function syncJob(store,syncId='sync-a'){
  const until=new Date().toISOString(),since=new Date(Date.parse(until)-60*86400000).toISOString();
  await store.set('uk','last-order-sync',{syncId,since,until,startedAt:until,updatedAt:until,status:'running',complete:false,count:0,reviewRequiredCount:0,cursor:null});
  await store.enqueue('uk','sync',{resource:'orders',syncId,since,until},`first-${syncId}`);
  return (await store.claim(1))[0];
}
const options=job=>({...job.payload,jobId:job.id,leaseToken:job.lease_token});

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
