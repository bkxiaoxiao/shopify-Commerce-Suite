import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {loadConfig} from '../server/config.js';
import {createStore} from '../server/store.js';
import {createApplication} from '../server/application.js';
import {signToken} from '../server/security.js';
import {createInvoiceSnapshot,createManualInvoiceSnapshot} from '../server/domain/documents.js';

const sourceSettings={seller:{name:'Old fixture seller',address:['Fixture seller street 1'],countryCode:'DE',vatNumber:''},languageMode:'customer',fallbackLanguage:'de',template:{style:'classic',note:'Old note',footer:'Old footer'},delivery:{channel:'manual'},automaticEmail:false,automaticInvoices:false};
const latestSettings={...sourceSettings,seller:{...sourceSettings.seller,name:'Updated fixture GmbH',vatNumber:'DE-FIXTURE-ONLY'},template:{style:'reference',showSku:true,note:'New template note',footer:'New template footer'},invoiceDetails:{bankName:'Fixture Bank',paymentTerms:'Invoice {{document_number}} due in 14 days'}};
const confirmed=preview=>({expectedDocumentVersion:preview.documentVersion,expectedSettingsRevision:preview.settingsRevision,expectedOrderUpdatedAt:preview.orderUpdatedAt});

test('invoice regeneration appends reviewed versions with the same number and leaves issuance and delivery unchanged',async t=>{
 const stores=[{id:'de',name:'Example DE',domain:'regenerate-de.myshopify.com',country:'DE',currency:'EUR'},{id:'other',name:'Other',domain:'regenerate-other.myshopify.com',country:'DE',currency:'EUR'}];
 const config=loadConfig({APP_MODE:'production',APP_URL:'https://regenerate.example.invalid',DATABASE_URL:'postgresql://unused/fixture',AUTH_SECRET:randomBytes(48).toString('base64url'),ENCRYPTION_KEY:randomBytes(32).toString('base64'),ADMIN_PASSWORD:'fixture-only-regeneration-password',SHOPIFY_API_KEY:'fixture-regenerate-key',SHOPIFY_API_SECRET:'fixture-regenerate-secret-not-live',STORES_JSON:JSON.stringify(stores)});
 const store=await createStore({...config,production:false,databaseUrl:undefined});await store.init();await store.saveInstallation('de','fixture-encrypted-placeholder','fixture-carrier');await store.set('de','commerce-documents-de',{settings:sourceSettings});
 let sourceUpdatedAt='2026-11-29T12:00:00Z',unit=10000,customerName='Original fixture customer',fetches=0,fetchFailure=null,onFetch=null;
 const order=()=>({id:'gid://shopify/Order/101',name:'#SAMPLE-101',currency:'EUR',shopCurrency:'EUR',customerLocale:'en-GB',issuedAt:'2026-11-01',createdAt:'2026-11-01T12:00:00Z',sourceUpdatedAt,financialStatus:'PAID',customer:{name:customerName,email:'customer@example.invalid',address:['Fixture customer street 1'],countryCode:'DE'},shippingAddress:{name:'Fixture recipient',address:['Fixture delivery street 2'],countryCode:'DE'},lineItems:[{id:'line-1',title:'Fixture item',sku:'FIXTURE-1',quantity:1,unitPriceMinor:unit,taxMinor:Math.round(unit*.19),taxRate:.19}],taxesIncluded:false,shippingMinor:0,shippingTaxMinor:0,totalMinor:Math.round(unit*1.19)});
 const original=await store.createDocument('de','invoice:101','invoice',number=>({...createInvoiceSnapshot({order:order(),settings:{...sourceSettings,issuedAt:'2026-11-15'},number}),source:'shopify',sourceOrderUpdatedAt:sourceUpdatedAt}));
 const originalSnapshot=structuredClone(original.snapshot);
 const manualInput={currency:'EUR',customer:{name:'Manual fixture customer',address:['Manual fixture street'],countryCode:'DE'},customerLocale:'fr',reference:'MANUAL-FIXTURE',note:'Manual-specific note',supplyDate:'2026-11-14',lineItems:[{title:'Manual fixture line',quantity:3,unitPriceMinor:101,taxMinor:58}]};
 const manual=await store.createDocument('de','manual-invoice:fixture','invoice',number=>({...createManualInvoiceSnapshot({input:manualInput,settings:sourceSettings,number,issuedAt:'2026-11-16'}),sourceRequestHash:'manual-fixture-original-hash'}));
 const quote=await store.createDocument('de','quote:fixture','quote',number=>createInvoiceSnapshot({order:order(),settings:sourceSettings,number,type:'quote'}));
 await store.upsert('orders','de',order().id,{...order(),invoiceEligible:true});
 const shopify={fetchOrderForInvoice:async(shop,id)=>{fetches++;assert.equal(shop,'de');assert.equal(id,order().id);if(fetchFailure)throw fetchFailure;if(onFetch){const effect=onFetch;onFetch=null;await effect();}return structuredClone(order());}};
 const server=createApplication({config,store,shopify,runJobs:async()=>{throw new Error('Regeneration must never run jobs');}});server.listen(0,'127.0.0.1');await once(server,'listening');
 const base=`http://127.0.0.1:${server.address().port}`,cookie=`cs_session=${signToken({role:'admin',shop:stores[0].domain},config.authSecret)}`;
 const request=(path,{method='GET',body,headers={},authenticated=true}={})=>fetch(base+path,{method,headers:{Origin:config.appUrl,Connection:'close',...(authenticated?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
 const previewPath=id=>`/api/stores/de/documents/${id}/regenerate/preview`,savePath=id=>`/api/stores/de/documents/${id}/regenerate`;
 const preview=async id=>{const response=await request(previewPath(id),{method:'POST',body:{}});assert.equal(response.status,200);return response.json();};
 const counts=async()=>{const result={};for(const table of ['documents','document_sequences','document_number_reservations','jobs'])result[table]=(await store.pool.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count;result.counters=(await store.pool.query('SELECT sum(counter) AS counter FROM document_sequences')).rows[0].counter;return result;};
 const before=await counts(),numbering=await store.documentNumberingStatus('de');let firstPreview;
 try{
  await t.test('authentication, tenant boundaries, unknown documents and unsupported types reject before regeneration',async()=>{
   assert.equal((await request(previewPath(original.id),{method:'POST',body:{},authenticated:false})).status,401);
   assert.equal((await request(savePath(original.id),{method:'POST',body:{},authenticated:false})).status,401);
   assert.equal((await request(`/api/stores/other/documents/${original.id}/regenerate/preview`,{method:'POST',body:{}})).status,403);
   assert.equal((await request('/api/stores/de/documents/not-present/regenerate/preview',{method:'POST',body:{}})).status,404);
   assert.equal((await request(previewPath(quote.id),{method:'POST',body:{}})).status,400);
   assert.equal((await request(previewPath(original.id),{method:'POST',body:{number:'FORGED'}})).status,400);
   assert.equal((await request(savePath(original.id),{method:'POST',body:{},headers:{'Idempotency-Key':'bad-fixture'}})).status,400);
   assert.equal((await store.pool.query('SELECT count(*) AS count FROM document_revisions')).rows[0].count,0);
   assert.deepEqual(await counts(),before);
  });
  await t.test('preview uses the latest Shopify data and settings while preserving the original issue date and number',async()=>{
   await store.set('de','commerce-documents-de',{settings:latestSettings});unit=12000;customerName='Updated fixture customer';sourceUpdatedAt='2026-12-02T01:00:00Z';
   firstPreview=await preview(original.id);assert.equal(firstPreview.documentVersion,0);assert.equal(firstPreview.settingsRevision,2);assert.equal(firstPreview.orderUpdatedAt,sourceUpdatedAt);
   assert.equal(firstPreview.snapshot.number,originalSnapshot.number);assert.equal(firstPreview.snapshot.issuedAt,'2026-11-15');assert.equal(firstPreview.snapshot.totalMinor,14280);assert.equal(firstPreview.snapshot.customer.name,customerName);assert.equal(firstPreview.snapshot.seller.name,latestSettings.seller.name);assert.equal(firstPreview.snapshot.seller.vatNumber,'DE-FIXTURE-ONLY');assert.equal(firstPreview.snapshot.template.style,'reference');assert.equal(firstPreview.snapshot.invoiceDetails.paymentTerms,`Invoice ${originalSnapshot.number} due in 14 days`);assert.equal(firstPreview.snapshot.sourceOrderUpdatedAt,sourceUpdatedAt);assert.equal(firstPreview.snapshot.orderReference,originalSnapshot.orderReference);assert.match(firstPreview.html,/Updated fixture GmbH/);
   assert.deepEqual(await counts(),before);assert.deepEqual(await store.documentNumberingStatus('de'),numbering);assert.deepEqual((await store.document('de',original.id)).snapshot,originalSnapshot);
  });
  await t.test('stale Shopify and settings previews never create a version',async()=>{
   const headers={'Idempotency-Key':'stale-fixture-order'};sourceUpdatedAt='2026-12-02T02:00:00Z';
   assert.equal((await request(savePath(original.id),{method:'POST',body:confirmed(firstPreview),headers})).status,409);
   const p=await preview(original.id);await store.set('de','commerce-documents-de',{settings:{...latestSettings,template:{...latestSettings.template,footer:'Newest footer'}}});
   assert.equal((await request(savePath(original.id),{method:'POST',body:confirmed(p),headers:{'Idempotency-Key':'stale-fixture-settings'}})).status,409);
   assert.equal((await store.pool.query('SELECT count(*) AS count FROM document_revisions')).rows[0].count,0);assert.deepEqual(await counts(),before);
  });
  await t.test('concurrent exact retries append one version without reserving a new number or sending messages',async()=>{
   const p=await preview(original.id),body=confirmed(p),headers={'Idempotency-Key':'regenerate-fixture-1'};
   const responses=await Promise.all([1,2].map(()=>request(savePath(original.id),{method:'POST',body,headers})));assert.ok(responses.every(value=>value.status===200));
   const results=await Promise.all(responses.map(value=>value.json()));assert.equal(results.filter(value=>value.reused).length,1);for(const result of results){assert.equal(result.document.id,original.id);assert.equal(result.document.snapshot.number,originalSnapshot.number);assert.equal(result.document.version,1);assert.equal(result.document.snapshot.totalMinor,14280);}
   const active=await store.activeDocument('de',original.id);assert.equal(active.version,1);assert.equal(active.snapshot.footer,'Newest footer');assert.deepEqual((await store.document('de',original.id)).snapshot,originalSnapshot);assert.deepEqual((await store.documentVersion('de',original.id,0)).snapshot,originalSnapshot);
   const beforeReplay=fetches;fetchFailure=Object.assign(new Error('Fixture Shopify is unavailable'),{status:502});const replay=await request(savePath(original.id),{method:'POST',body,headers});assert.equal(replay.status,200);assert.equal((await replay.json()).reused,true);assert.equal(fetches,beforeReplay);fetchFailure=null;
   const conflict=await request(savePath(original.id),{method:'POST',body:{...body,expectedDocumentVersion:1},headers});assert.equal(conflict.status,412);
   assert.deepEqual(await counts(),before);assert.deepEqual(await store.documentNumberingStatus('de'),numbering);assert.equal((await store.pool.query('SELECT count(*) AS count FROM document_revisions')).rows[0].count,1);
  });
  await t.test('subsequent regeneration protects stale versions and protected downloads expose explicit history',async()=>{
   const p=await preview(original.id);assert.equal(p.documentVersion,1);unit=13000;sourceUpdatedAt='2026-12-02T03:00:00Z';const next=await preview(original.id);
   const saved=await request(savePath(original.id),{method:'POST',body:confirmed(next),headers:{'Idempotency-Key':'regenerate-fixture-2'}});assert.equal(saved.status,200);assert.equal((await saved.json()).document.version,2);
   assert.equal((await request(savePath(original.id),{method:'POST',body:confirmed(p),headers:{'Idempotency-Key':'regenerate-fixture-stale'}})).status,409);
   const activeHtml=await request(`/api/stores/de/documents/${original.id}.html`);assert.equal(activeHtml.status,200);assert.match(await activeHtml.text(),/Updated fixture GmbH/);
   const oldHtml=await request(`/api/stores/de/documents/${original.id}.html?version=0`);assert.equal(oldHtml.status,200);assert.match(await oldHtml.text(),/Old fixture seller/);
   assert.equal((await request(`/api/stores/de/documents/${original.id}.html?version=-1`)).status,400);assert.equal((await request(`/api/stores/de/documents/${original.id}.html?version=99`)).status,404);
   const pdf=await request(`/api/stores/de/documents/${original.id}.pdf`);assert.equal(pdf.status,200);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
   const bootstrap=await(await request('/api/bootstrap?store=de')).json();const current=bootstrap.documents.find(value=>value.id===original.id);assert.equal(current.version,2);assert.equal(current.snapshot.totalMinor,15470);assert.equal(bootstrap.documents.length,3);assert.equal(bootstrap.orders[0].invoice.number,originalSnapshot.number);
   assert.deepEqual(await counts(),before);assert.deepEqual((await store.document('de',original.id)).snapshot,originalSnapshot);
  });
  await t.test('manual regeneration preserves exact stored financial data, dates, custom note and request provenance',async()=>{
   const beforeFetch=fetches,p=await preview(manual.id);assert.equal(p.source,'manual');assert.equal(p.orderUpdatedAt,null);assert.equal(p.documentVersion,0);
   assert.equal(p.snapshot.number,manual.snapshot.number);assert.equal(p.snapshot.issuedAt,manual.snapshot.issuedAt);assert.equal(p.snapshot.supplyDate,manual.snapshot.supplyDate);assert.equal(p.snapshot.totalMinor,manual.snapshot.totalMinor);assert.deepEqual(p.snapshot.lines,manual.snapshot.lines);assert.deepEqual(p.snapshot.totals,manual.snapshot.totals);assert.equal(p.snapshot.note,'Manual-specific note');assert.equal(p.snapshot.orderReference,'MANUAL-FIXTURE');assert.equal(p.snapshot.sourceRequestHash,'manual-fixture-original-hash');assert.equal(p.snapshot.language,'fr');assert.equal(p.snapshot.seller.name,latestSettings.seller.name);assert.equal(p.snapshot.template.style,'reference');
   const response=await request(savePath(manual.id),{method:'POST',body:confirmed(p),headers:{'Idempotency-Key':'regenerate-manual-fixture'}});assert.equal(response.status,200);assert.equal((await response.json()).document.version,1);assert.equal(fetches,beforeFetch);assert.deepEqual(await counts(),before);
  });
  await t.test('public links remain pinned to their original or explicitly signed version and reject overflow versions',async()=>{
   const publicPath=version=>{const grant={purpose:'document-download',shopId:'de',documentId:original.id,...(version===undefined?{}:{documentVersion:version})};return `/public/documents/de/${original.id}?token=${encodeURIComponent(signToken(grant,config.authSecret))}`;};
   const originalPdf=Buffer.from(await(await request(`/api/stores/de/documents/${original.id}.pdf?version=0`)).arrayBuffer());
   const versionOnePdf=Buffer.from(await(await request(`/api/stores/de/documents/${original.id}.pdf?version=1`)).arrayBuffer());
   const legacy=await request(publicPath());assert.equal(legacy.status,200);assert.deepEqual(Buffer.from(await legacy.arrayBuffer()),originalPdf);
   const pinned=await request(publicPath(1));assert.equal(pinned.status,200);assert.deepEqual(Buffer.from(await pinned.arrayBuffer()),versionOnePdf);assert.notDeepEqual(versionOnePdf,originalPdf);
   assert.equal((await request(publicPath(2147483648))).status,401);assert.equal((await request(`/api/stores/de/documents/${original.id}.pdf?version=2147483648`)).status,400);
   await assert.rejects(store.documentVersion('de',original.id,2147483648),error=>error.status===400);
   const p=await preview(original.id);assert.equal((await request(savePath(original.id),{method:'POST',body:{...confirmed(p),expectedDocumentVersion:2147483648},headers:{'Idempotency-Key':'overflow-fixture'}})).status,400);
   assert.deepEqual(await counts(),before);
  });
  await t.test('two separately reviewed concurrent attempts create one successor, and settings changes during a live fetch are rejected',async()=>{
   const p=await preview(manual.id),priorVersions=(await store.pool.query('SELECT count(*) AS count FROM document_revisions')).rows[0].count;
   const requests=await Promise.all(['parallel-manual-a','parallel-manual-b'].map(key=>request(savePath(manual.id),{method:'POST',body:confirmed(p),headers:{'Idempotency-Key':key}})));
   assert.deepEqual(requests.map(value=>value.status).sort(),[200,409]);assert.equal((await store.pool.query('SELECT count(*) AS count FROM document_revisions')).rows[0].count,priorVersions+1);
   const current=await preview(original.id),beforeRace=await store.activeDocument('de',original.id);
   onFetch=()=>store.set('de','commerce-documents-de',{settings:{...latestSettings,template:{...latestSettings.template,footer:'Changed during fixture fetch'}}});
   assert.equal((await request(savePath(original.id),{method:'POST',body:confirmed(current),headers:{'Idempotency-Key':'settings-race-fixture'}})).status,409);
   assert.deepEqual(await store.activeDocument('de',original.id),beforeRace);assert.deepEqual(await counts(),before);assert.deepEqual(await store.documentNumberingStatus('de'),numbering);
  });
  await t.test('blocked fresh Shopify data never falls back to a cached order or overwrites a version',async()=>{
   const prior=await store.activeDocument('de',original.id);fetchFailure=Object.assign(new Error('Edited Shopify orders require financial review before invoicing'),{status:422});
   assert.equal((await request(previewPath(original.id),{method:'POST',body:{}})).status,422);assert.deepEqual(await store.activeDocument('de',original.id),prior);assert.deepEqual(await counts(),before);fetchFailure=null;
  });
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await store.close();}
});
