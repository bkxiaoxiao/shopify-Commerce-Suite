import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.js';
import {syncOrderHistoryBulk} from '../server/order-history-bulk.js';

const operationId='gid://shopify/BulkOperation/123456';
const signedUrl='https://storage.googleapis.com/shopify-tiers-assets-prod-us-east1/SAMPLE-history.jsonl?signature=fixture-only';
const money=value=>({shopMoney:{amount:value,currencyCode:'EUR'},presentmentMoney:{amount:value,currencyCode:'EUR'}});
const source=id=>({id:`gid://shopify/Order/${id}`,name:`#SAMPLE-${id}`,createdAt:'2026-03-01T00:00:00Z',updatedAt:'2026-03-02T00:00:00Z',currencyCode:'EUR',presentmentCurrencyCode:'EUR',customerLocale:'de',email:`sample-${id}@example.invalid`,displayFinancialStatus:'PAID',cancelledAt:null,edited:false,estimatedTaxes:false,test:false,refunds:[],billingAddress:{name:'Müller 测试'},currentTotalPriceSet:money('100.00'),totalRefundedSet:money('0.00'),totalOutstandingSet:money('0.00')});

async function fixture(t,{nodes=[source(1),source(2),source(3)],scope='all',range=true}={}){
  const store=await createStore({production:false});await store.init({skipLock:true});t.after(()=>store.close());
  const until=new Date().toISOString(),since=scope==='year'?'2026-01-01T05:00:00.000Z':null;
  const base={resource:'orders',scope,strategy:'bulk',since,until,...(scope==='year'?{year:2026}:{}),syncId:'bulk-fixture'};
  await store.set('uk','last-order-sync',{...base,status:'running',complete:false,count:0,startedAt:until,cursor:null});
  await store.enqueue('uk','sync',base,'bulk-start');
  const body=Buffer.from(nodes.map(value=>JSON.stringify(value)).join('\n')+(nodes.length?'\n':''));
  const model={query:null,starts:0,downloads:0,status:'COMPLETED',range,failStart:false,failStreamOnce:false,url:signedUrl,rootCount:nodes.length,body,requests:[]};
  const operation=()=>({id:operationId,type:'QUERY',query:model.query,status:model.status,rootObjectCount:String(model.rootCount),objectCount:String(model.rootCount),fileSize:String(model.body.length),url:model.rootCount?model.url:null,errorCode:model.status==='FAILED'?'TIMEOUT':null,partialDataUrl:model.status==='FAILED'?signedUrl:null});
  const shopify={store,config:{mode:'production',shopifyApiVersion:'2026-10',stores:[{id:'uk',domain:'fixture.myshopify.com'}]},orderReadAccess:async()=>({allOrders:true,scopes:['read_orders','read_all_orders']}),accessToken:async()=> 'fixture-api-token'};
  shopify.graphql=async(_,query,variables)=>{
    if(query.includes('bulkOperations('))return {bulkOperations:{nodes:model.query?[operation()]:[],pageInfo:{hasNextPage:false,endCursor:null}}};
    assert.match(query,/bulkOperation\(id:\$id\)/);assert.equal(variables.id,operationId);return {bulkOperation:operation()};
  };
  shopify.fetch=async(url,options)=>{
    if(options.method==='POST'){
      model.starts++;model.query=JSON.parse(options.body).variables.query;
      assert.equal(url,'https://fixture.myshopify.com/admin/api/2026-10/graphql.json');assert.equal(options.headers['X-Shopify-Access-Token'],'fixture-api-token');
      if(model.failStart){model.failStart=false;throw new Error(`Synthetic uncertain start ${signedUrl}`);}
      return Response.json({data:{bulkOperationRunQuery:{bulkOperation:{id:operationId,status:'CREATED'},userErrors:[]}}});
    }
    model.downloads++;model.requests.push(options);assert.equal(url,signedUrl);assert.equal(options.headers['X-Shopify-Access-Token'],undefined);assert.equal(options.redirect,'manual');
    const offset=Number(/^bytes=(\d+)-$/.exec(options.headers.Range)[1]),start=model.range?offset:0;
    const data=model.body.subarray(start);let position=0;
    let failed=false;
    let chunkSize=117;
    if(model.failStreamOnce){let end=0;for(let i=0;i<500;i++)end=model.body.indexOf(10,end)+1;chunkSize=end;}
    const stream=new ReadableStream({pull(controller){
      if(model.failStreamOnce&&position>=chunkSize&&!failed){failed=true;model.failStreamOnce=false;controller.error(new Error(`Synthetic interrupted ${signedUrl}`));return;}
      if(position>=data.length){controller.close();return;}
      const next=Math.min(data.length,position+chunkSize);controller.enqueue(data.subarray(position,next));position=next;
    }});
    return new Response(stream,{status:model.range?206:200,headers:model.range?{'Content-Range':`bytes ${offset}-${model.body.length-1}/${model.body.length}`}:{}});
  };
  async function claim(){await store.pool.query("UPDATE jobs SET run_at=now() WHERE status='pending'");const [job]=await store.claim(1);assert.ok(job);return job;}
  async function run(job){const value=await syncOrderHistoryBulk(shopify,job.shop_id,{...job.payload,jobId:job.id,leaseToken:job.lease_token});await store.finish(job);return value;}
  async function next(){return run(await claim());}
  return {store,shopify,model,base,claim,run,next};
}

test('bulk history starts once, polls and imports UTF-8 JSONL without issuing invoices or exposing signed URLs',async t=>{
  const {store,model,next}=await fixture(t);
  await store.upsert('orders','uk','2',{id:'2',legacy:'remove me'});
  await store.upsert('orders','uk','gid://shopify/Order/1',{id:'gid://shopify/Order/1',sourceUpdatedAt:'2026-12-01T00:00:00.000Z',name:'Newer cached summary'});
  assert.equal((await next()).phase,'exporting');assert.equal(model.starts,1);assert.match(model.query,/CommerceSuiteOrderHistory_[a-f0-9]{32}/);assert.doesNotMatch(model.query,/created_at:>=/);
  assert.equal((await next()).phase,'importing');assert.equal((await next()).complete,true);
  const state=await store.get('uk','last-order-sync');assert.equal(state.complete,true);assert.equal(state.count,3);assert.ok(!JSON.stringify(state).includes('storage.googleapis.com'));
  const orders=await store.list('orders','uk');assert.equal(orders.length,3);assert.equal(orders.find(value=>value.id==='gid://shopify/Order/1').data.name,'Newer cached summary');assert.equal(orders.some(value=>value.id==='2'),false);
  assert.equal((await store.list('documents','uk')).length,0);assert.equal((await store.list('jobs','uk')).some(job=>job.kind!=='sync'),false);
});

test('a lost bulk-start response is recovered by its unique query and never starts another export',async t=>{
  const {store,model,claim,run,next}=await fixture(t);model.failStart=true;
  const first=await claim();await assert.rejects(run(first),error=>error.code==='BULK_START_UNCERTAIN'&&!error.message.includes('signature'));
  assert.equal((await store.pool.query('SELECT payload FROM jobs WHERE id=$1',[first.id])).rows[0].payload.bulk.startAttempted,true);
  await store.finish(first,new Error('Synthetic retry'));
  assert.equal((await next()).phase,'exporting');assert.equal(model.starts,1);
  await next();assert.equal((await next()).complete,true);assert.equal(model.starts,1);
});

test('a failed or partial bulk operation never downloads partial data or reports completion',async t=>{
  const {store,model,claim,run,next}=await fixture(t);await next();model.status='FAILED';
  await assert.rejects(run(await claim()),{code:'BULK_EXPORT_NOT_COMPLETE'});assert.equal(model.downloads,0);assert.equal((await store.get('uk','last-order-sync')).complete,false);assert.equal((await store.list('orders','uk')).length,0);
});

test('stream interruption resumes at an atomic newline checkpoint and fallback HTTP 200 skips prior bytes',async t=>{
  const {store,model,claim,run,next}=await fixture(t,{nodes:Array.from({length:603},(_,index)=>source(index+1)),range:false});
  await next();await next();model.failStreamOnce=true;
  const first=await claim();await assert.rejects(run(first),error=>error.code==='BULK_STREAM_INTERRUPTED'&&!error.message.includes('signature'));
  const state=await store.get('uk','last-order-sync');assert.equal(state.count,500);assert.equal(state.complete,false);
  const checkpoint=(await store.pool.query('SELECT payload FROM jobs WHERE id=$1',[first.id])).rows[0].payload.bulk;
  assert.equal(checkpoint.processed,500);assert.equal(model.body[checkpoint.offset-1],10);
  await store.finish(first,new Error('Synthetic retry'));assert.equal((await next()).complete,true);
  assert.equal(model.requests.at(-1).headers.Range,`bytes=${checkpoint.offset}-`);assert.equal((await store.get('uk','last-order-sync')).count,603);assert.equal((await store.pool.query("SELECT count(*)::int AS count FROM orders WHERE shop_id='uk'")).rows[0].count,603);
});

test('large completed exports use bounded chunks and durable ranged continuations',async t=>{
  const {store,model,next}=await fixture(t,{nodes:Array.from({length:5003},(_,index)=>source(index+1))});
  await next();await next();assert.equal((await next()).complete,false);
  assert.equal((await store.get('uk','last-order-sync')).count,5000);
  assert.equal((await next()).complete,true);assert.equal(model.requests.length,2);assert.notEqual(model.requests[1].headers.Range,'bytes=0-');
  assert.equal((await store.get('uk','last-order-sync')).count,5003);assert.equal((await store.pool.query("SELECT count(*)::int AS count FROM orders WHERE shop_id='uk'")).rows[0].count,5003);
});

test('year-scoped exports preserve the lower bound and cannot import orders outside that year window',async t=>{
  const {store,model,claim,run,next}=await fixture(t,{scope:'year',nodes:[{...source(1),createdAt:'2025-12-31T23:00:00Z'}]});
  await next();assert.match(model.query,/created_at:>='2026-01-01T05:00:00.000Z' AND created_at:</);await next();
  await assert.rejects(run(await claim()),{code:'BULK_ORDER_OUTSIDE_SNAPSHOT'});assert.equal((await store.get('uk','last-order-sync')).scope,'year');assert.equal((await store.get('uk','last-order-sync')).count,0);
});

test('scope, lease and operation ownership checks prevent writes by stale or mismatched workers',async t=>{
  const {store,shopify,model,base,claim,run,next}=await fixture(t);let job=await claim();
  shopify.orderReadAccess=async()=>({allOrders:false});await assert.rejects(run(job),{code:'SHOPIFY_ALL_ORDERS_REQUIRED'});assert.equal(model.starts,0);
  shopify.orderReadAccess=async()=>({allOrders:true});await run(job);await next();job=await claim();
  await store.pool.query("UPDATE jobs SET lease_token='new-owner' WHERE id=$1",[job.id]);await assert.rejects(run(job),{code:'BULK_LEASE_LOST'});assert.equal((await store.list('orders','uk')).length,0);
  await store.set('uk','last-order-sync',{...base,syncId:'new-sync'});assert.equal((await syncOrderHistoryBulk(shopify,'uk',{...job.payload,jobId:job.id,leaseToken:job.lease_token})).skipped,'obsolete_sync');
});

test('unexpected download hosts fail without leaking private URLs',async t=>{
  const {model,claim,run,next}=await fixture(t);await next();model.url='https://evil.example/private?secret=forbidden';
  await assert.rejects(run(await claim()),error=>error.code==='BULK_DOWNLOAD_URL_NOT_APPROVED'&&!error.message.includes('evil.example'));assert.equal(model.downloads,0);
});

test('wrong export counts cannot mark an import complete',async t=>{
  const {store,model,claim,run,next}=await fixture(t);model.rootCount=4;
  await next();await next();await assert.rejects(run(await claim()),{code:'BULK_COUNT_MISMATCH'});
  assert.equal((await store.get('uk','last-order-sync')).complete,false);assert.equal((await store.get('uk','last-order-sync')).count,3);
});

test('a truncated JSONL response cannot complete or checkpoint its unfinished tail',async t=>{
  const {store,shopify,model,claim,run,next}=await fixture(t);await next();await next();
  const end=model.body.indexOf(10)+1;shopify.fetch=async()=>new Response(model.body.subarray(0,end),{status:200});
  await assert.rejects(run(await claim()),{code:'BULK_DOWNLOAD_TRUNCATED'});
  assert.equal((await store.get('uk','last-order-sync')).complete,false);assert.equal((await store.get('uk','last-order-sync')).count,0);assert.equal((await store.list('orders','uk')).length,0);
});

test('expired URLs and invalid range responses cancel the stream and preserve the import checkpoint',async t=>{
  const {store,shopify,claim,run,next}=await fixture(t);await next();await next();let canceled=false;
  shopify.fetch=async()=>new Response(new ReadableStream({cancel(){canceled=true;}}),{status:206,headers:{'Content-Range':'bytes 1-2/3'}});
  const job=await claim();await assert.rejects(run(job),{code:'BULK_DOWNLOAD_RANGE_INVALID'});assert.equal(canceled,true);assert.equal((await store.get('uk','last-order-sync')).count,0);
  shopify.fetch=async()=>new Response(null,{status:403});await assert.rejects(run(job),error=>error.code==='BULK_DOWNLOAD_REJECTED'&&!error.message.includes('signature'));assert.equal((await store.get('uk','last-order-sync')).complete,false);
});

test('replaying a completed ingest job does not double count or download the export twice',async t=>{
  const {store,shopify,model,claim,next}=await fixture(t);await next();await next();const job=await claim();
  const options={...job.payload,jobId:job.id,leaseToken:job.lease_token};
  assert.equal((await syncOrderHistoryBulk(shopify,'uk',options)).complete,true);
  const replay=await syncOrderHistoryBulk(shopify,'uk',options);assert.equal(replay.duplicate,true);assert.equal(replay.complete,true);assert.equal(model.downloads,1);assert.equal((await store.get('uk','last-order-sync')).count,3);
});
