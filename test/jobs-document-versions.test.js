import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.js';
import {createJobRunner} from '../server/jobs.js';
import {createInvoiceSnapshot} from '../server/domain/documents.js';
import {verifyToken} from '../server/security.js';

const seller={name:'Example GmbH',address:['Example Street 1','10115 Berlin'],countryCode:'DE'};
const config={mode:'production',production:false,appUrl:'https://version-fixture.example',authSecret:'version-fixture-auth-secret-at-least-32-characters',resendApiKey:'fixture-only-not-a-real-key',mailFrom:'Example <mail@example.com>',stores:[{id:'de',name:'Example DE',domain:'version-fixture.myshopify.com',country:'DE',currency:'EUR'}]};
const order=name=>({id:'gid://shopify/Order/900001',name:'#SAMPLE-ORDER',currency:'EUR',issuedAt:'2026-12-01',taxesIncluded:false,customer:{name,email:'customer@example.invalid',address:['Sample Road 1'],countryCode:'DE'},lineItems:[{id:'sample-line',title:'Sample equipment',quantity:1,unitPriceMinor:10000,taxMinor:1900,taxRate:0.19}],totalMinor:11900});

async function fixture(t){
  const store=await createStore({production:false});await store.init({skipLock:true});t.after(()=>store.close());
  await store.saveInstallation('de','fixture-only-not-a-real-token','fixture-carrier');
  const document=await store.createDocument('de','invoice:900001','invoice',number=>createInvoiceSnapshot({order:order('Original customer'),settings:{seller},number}));
  const originalRead=store.document.bind(store),reads={original:0,versions:[]};
  const snapshots=new Map([[0,document.snapshot],[1,createInvoiceSnapshot({order:order('Reviewed customer'),settings:{seller,languageMode:'fixed',language:'fr'},number:document.snapshot.number})]]);
  store.document=async(shop,id)=>{reads.original++;return originalRead(shop,id);};
  store.documentVersion=async(shop,id,version)=>{assert.equal(shop,'de');assert.equal(id,document.id);reads.versions.push(version);const snapshot=snapshots.get(version);return snapshot?{...document,version,snapshot}:null;};
  store.activeDocument=async()=>{throw new Error('A queued delivery must never select the current active version');};
  return {store,document,reads,snapshots};
}

test('queued invoice emails pin their selected version and legacy jobs retain the original snapshot',async t=>{
  const {store,document,reads,snapshots}=await fixture(t);
  await store.set('de','commerce-documents-de',{settings:{seller,delivery:{channel:'resend',subject:'Invoice for {{customer_name}}'}}});
  for(const [id,version] of [['legacy',undefined],['original',0],['reviewed',1]])await store.enqueue('de','document-email',{documentId:document.id,to:'customer@example.invalid',channel:'resend',...(version===undefined?{}:{documentVersion:version})},id);
  // A later regeneration must not redirect any already queued delivery.
  snapshots.set(2,createInvoiceSnapshot({order:order('Future customer'),settings:{seller},number:document.snapshot.number}));
  const sent=[];
  const runner=createJobRunner({config,store,shopify:{},fetchImpl:async(url,options)=>{sent.push(JSON.parse(options.body));return {ok:true,json:async()=>({id:'fixture-provider-id'})};}});
  const result=await runner(3);assert.ok(result.results.every(value=>value.status==='done'));
  assert.deepEqual(sent.map(message=>message.subject),['Invoice for Original customer','Invoice for Original customer','Invoice for Reviewed customer']);
  assert.equal(reads.original,1);assert.deepEqual(reads.versions,[0,1]);
  assert.ok(sent.every(message=>Buffer.from(message.attachments[0].content,'base64').subarray(0,5).toString()==='%PDF-'));
  assert.equal((await store.pool.query('SELECT count(*)::int AS count FROM documents')).rows[0].count,1);
  assert.equal((await store.pool.query('SELECT counter FROM document_sequences')).rows[0].counter,1);
});

test('version-pinned invoice retries retain the frozen provider message after another regeneration',async t=>{
  const {store,document,reads,snapshots}=await fixture(t);
  await store.set('de','commerce-documents-de',{settings:{seller,delivery:{channel:'resend',subject:'Invoice for {{customer_name}}'}}});
  await store.enqueue('de','document-email',{documentId:document.id,documentVersion:1,to:'customer@example.invalid',channel:'resend'},'version-mail-retry');
  const sent=[],audit=store.audit.bind(store);let crash=true;
  store.audit=async(...args)=>{if(args[1]==='document.email_accepted'&&crash){crash=false;throw new Error('Fixture failure after provider acceptance');}return audit(...args);};
  const runner=createJobRunner({config,store,shopify:{},fetchImpl:async(url,options)=>{sent.push({body:options.body,key:options.headers['Idempotency-Key']});return {ok:true,json:async()=>({id:'fixture-provider-id'})};}});
  assert.equal((await runner(1)).results[0].status,'retry_or_failed');
  snapshots.set(2,createInvoiceSnapshot({order:order('Future customer'),settings:{seller},number:document.snapshot.number}));
  await store.set('de','commerce-documents-de',{settings:{seller,delivery:{channel:'resend',subject:'Changed after first attempt'}}});
  await store.pool.query("UPDATE jobs SET run_at=now() WHERE id='version-mail-retry'");
  assert.equal((await runner(1)).results[0].status,'done');assert.equal(sent.length,2);assert.deepEqual(sent[0],sent[1]);
  assert.equal(JSON.parse(sent[0].body).subject,'Invoice for Reviewed customer');assert.deepEqual(reads.versions,[1,1]);assert.equal(reads.original,0);
});

test('Flow document grants pin explicit versions while preserving legacy original links',async t=>{
  const {store,document,reads}=await fixture(t),handle='commerce-suite-document-ready';
  await store.set('de','commerce-documents-de',{settings:{seller,delivery:{channel:'shopify_flow'}}});
  await store.set('de',`flow-lifecycle:${handle}`,{enabled:true});
  const events=[],shopify={flowTriggerReceive:async(shop,trigger,payload)=>{assert.equal(shop,'de');assert.equal(trigger,handle);events.push(payload);return {accepted:true};}};
  for(const [id,version]of [['flow-legacy',undefined],['flow-original',0],['flow-reviewed',1]])await store.enqueue('de','document-email',{documentId:document.id,to:'customer@example.invalid',channel:'shopify_flow',...(version===undefined?{}:{documentVersion:version})},id);
  const result=await createJobRunner({config:{...config,flowDocumentTriggerHandle:handle},store,shopify})(3);assert.ok(result.results.every(value=>value.status==='done'));
  const grants=events.map(event=>verifyToken(new URL(event['Document link']).searchParams.get('token'),config.authSecret));
  assert.equal(Object.hasOwn(grants[0],'documentVersion'),false);assert.equal(grants[1].documentVersion,0);assert.equal(grants[2].documentVersion,1);
  for(const grant of grants){assert.equal(grant.shopId,'de');assert.equal(grant.documentId,document.id);assert.equal(grant.purpose,'document-download');assert.equal(grant.exp-grant.iat,7*86400);}
  assert.deepEqual(events.map(event=>event.Language),['de','de','fr']);assert.ok(events.every(event=>event['Document number']===document.snapshot.number));
  assert.equal(reads.original,1);assert.deepEqual(reads.versions,[0,1]);
});

test('malformed or missing pinned versions fail without reading a different version or sending',async t=>{
  const {store,document,reads}=await fixture(t);let sends=0;
  await store.set('de','commerce-documents-de',{settings:{seller,delivery:{channel:'resend'}}});
  const runner=createJobRunner({config,store,shopify:{},fetchImpl:async()=>{sends++;throw new Error('No outbound request expected');}});
  for(const [index,documentVersion]of [-1,'1',1.5,null,2147483648].entries())await store.enqueue('de','document-email',{documentId:document.id,documentVersion,to:'customer@example.invalid',channel:'resend'},`invalid-version-${index}`);
  const invalid=await runner(5);assert.ok(invalid.results.every(value=>value.status==='retry_or_failed'));assert.deepEqual(reads,{original:0,versions:[]});
  await store.enqueue('de','document-email',{documentId:document.id,documentVersion:99,to:'customer@example.invalid',channel:'resend'},'missing-version');
  const missing=await runner(1);assert.equal(missing.results[0].status,'retry_or_failed');assert.deepEqual(reads.versions,[99]);assert.equal(sends,0);assert.equal(reads.original,0);
});
