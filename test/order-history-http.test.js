import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {loadConfig} from '../server/config.js';
import {createStore} from '../server/store.js';
import {createApplication} from '../server/application.js';
import {signToken} from '../server/security.js';

test('all cached history is searchable beyond 1000 rows through tenant-protected 20-row pages',async t=>{
  const shops=[{id:'de',domain:'fixture-de.myshopify.com',country:'DE',currency:'EUR'},{id:'us',domain:'fixture-us.myshopify.com',country:'US',currency:'USD'}];
  const config=loadConfig({APP_MODE:'production',APP_URL:'https://fixture.example',DATABASE_URL:'postgresql://unused/fixture',ADMIN_PASSWORD:randomBytes(32).toString('base64url'),AUTH_SECRET:randomBytes(48).toString('base64url'),ENCRYPTION_KEY:randomBytes(32).toString('base64'),STORES_JSON:JSON.stringify(shops)});
  const store=await createStore({...config,production:false,databaseUrl:undefined});await store.init();
  const seller={name:'Sample GmbH',countryCode:'DE',address:['Example street 1']};
  await store.set('de','commerce-documents-de',{settings:{seller}});
  await store.saveInstallation('de','synthetic-encrypted-placeholder');
  const values=Array.from({length:1005},(_,index)=>({id:`gid://shopify/Order/${index+1}`,name:`#SAMPLE-${index+1}`,createdAt:new Date(Date.UTC(2020,0,1)+index*86400000).toISOString(),currency:'EUR',totalMinor:1000,invoiceEligible:index===2?'true':index!==1,reviewReason:index===1?'cancelled_order':null,customer:{name:index===0?'Oldest historical sample':'Sample customer',email:`sample-${index+1}@example.invalid`}}));
  await store.pool.query("INSERT INTO orders(shop_id,id,data) SELECT $1,value->>'id',value FROM jsonb_array_elements($2::jsonb)",['de',JSON.stringify(values)]);
  await store.upsert('orders','us','gid://shopify/Order/99999',{...values[0],id:'gid://shopify/Order/99999',name:'#OTHER-STORE-ONLY'});
  const invoice={type:'invoice',number:'SAMPLE-OLD-INVOICE',orderId:values[0].id};
  await store.pool.query('INSERT INTO documents(shop_id,id,source_key,snapshot) VALUES($1,$2,$3,$4)',['de','old-invoice','invoice:1',JSON.stringify(invoice)]);
  let allowed=false,accessCalls=0;
  const shopify={orderReadAccess:async()=>{accessCalls++;return {allOrders:allowed,scopes:allowed?['read_orders','read_all_orders']:['read_orders']};}};
  const server=createApplication({config,store,shopify,runJobs:async()=>{throw new Error('No job execution from list routes');}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`,cookie=`cs_session=${signToken({role:'admin',shop:shops[0].domain},config.authSecret)}`;
  const request=(path,{authenticated=true,method='GET'}={})=>fetch(base+path,{method,headers:{Origin:config.appUrl,...(authenticated?{Cookie:cookie}:{})}});
  try{
    await t.test('bootstrap is bounded, final page includes oldest orders, search spans the full cache',async()=>{
      const bootstrap=await (await request('/api/bootstrap?store=de')).json();
      assert.equal(bootstrap.orders.length,20);assert.equal(bootstrap.ordersPage.total,1005);assert.equal(bootstrap.ordersPage.unfilteredTotal,1005);
      const last=await (await request('/api/stores/de/orders?page=999')).json();
      assert.equal(last.page,51);assert.equal(last.pageCount,51);assert.equal(last.orders.length,5);assert.equal(last.orders.at(-1).id,values[0].id);
      assert.equal(last.orders.at(-1).invoice.id,'old-invoice');assert.equal(last.orders.at(-1).invoiceEligibility.reason,'already_invoiced');
      const found=await (await request('/api/stores/de/orders?search=Oldest%20historical')).json();
      assert.equal(found.total,1);assert.equal(found.unfilteredTotal,1005);assert.equal(found.orders[0].name,'#SAMPLE-1');
      const literal=await (await request('/api/stores/de/orders?search=%25')).json();assert.equal(literal.total,0);
      assert.equal(accessCalls,0,'cached list does not call Shopify or refresh credentials');
    });
    await t.test('filters share issuance eligibility; no cross-store or anonymous access',async()=>{
      const get=async filter=>(await (await request(`/api/stores/de/orders?filter=${filter}`)).json());
      assert.equal((await get('ready')).total,1002);assert.equal((await get('invoiced')).total,1);assert.deepEqual((await get('review')).orders.map(order=>order.name),['#SAMPLE-3','#SAMPLE-2']);
      for(const path of ['/api/stores/de/orders','/api/stores/de/orders/access'])assert.equal((await request(path,{authenticated:false})).status,401);
      assert.equal((await request('/api/stores/us/orders')).status,403);
      for(const query of ['page=0','page=-1','page=1e2','filter=unknown','search='+('a'.repeat(201)),'unapproved=1'])assert.equal((await request('/api/stores/de/orders?'+query)).status,400);
      await store.set('de','commerce-documents-de',{settings:{seller:{name:''}}});assert.equal((await get('ready')).total,0);assert.equal((await get('review')).total,1004);
    });
    await t.test('missing scope blocks import, upgraded full sync supersedes legacy jobs without issuance',async()=>{
      const access=await (await request('/api/stores/de/orders/access')).json();assert.equal(access.allOrders,false);
      const denied=await request('/api/stores/de/orders/sync',{method:'POST'});assert.equal(denied.status,412);assert.match((await denied.json()).error,/read_all_orders/);
      assert.equal((await store.list('jobs','de')).length,0);
      await store.set('de','last-order-sync',{syncId:'legacy',since:'2026-10-01',until:'2026-11-30',status:'running'});
      await store.enqueue('de','sync',{resource:'orders',syncId:'legacy',since:'2026-10-01',until:'2026-11-30'},'legacy-job');
      allowed=true;
      const first=await (await request('/api/stores/de/orders/sync',{method:'POST'})).json();
      const second=await (await request('/api/stores/de/orders/sync',{method:'POST'})).json();assert.equal(second.jobId,first.jobId);assert.equal(second.reused,true);
      const jobs=await store.list('jobs','de');assert.equal(jobs.find(job=>job.id==='legacy-job').status,'cancelled');assert.equal(jobs.find(job=>job.id===first.jobId).payload.scope,'all');
      const state=await store.get('de','last-order-sync');assert.equal(state.scope,'all');assert.equal(state.since,null);assert.equal(state.complete,false);
      assert.equal((await store.list('documents','de')).length,1);assert.equal((await store.pool.query('SELECT count(*) AS count FROM document_sequences')).rows[0].count,0);
      assert.ok(jobs.every(job=>job.kind==='sync'));
    });
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await store.close();}
});
