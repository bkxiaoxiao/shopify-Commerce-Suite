import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {loadConfig} from '../server/config.js';
import {configuredOrderRange,orderImportWindow} from '../server/order-import-range.js';
import {createApplication} from '../server/application.js';
import {createStore} from '../server/store.js';
import {signToken} from '../server/security.js';

const shops=[{id:'de',domain:'fixture-de.myshopify.com',country:'DE',currency:'EUR'},{id:'us',domain:'fixture-us.myshopify.com',country:'US',currency:'USD'}];
const rangeEnv={STORES_JSON:JSON.stringify(shops),ORDER_IMPORT_RANGES_JSON:JSON.stringify({us:{scope:'year',year:2026}})};

test('per-store ranges require known stores and an explicit valid year',()=>{
  const config=loadConfig(rangeEnv);assert.deepEqual(configuredOrderRange(config,'us'),{scope:'year',year:2026});assert.deepEqual(configuredOrderRange(config,'de'),{scope:'all'});
  for(const invalid of [null,[],{unknown:{scope:'all'}},{us:{scope:'year',year:2026.5}},{us:{scope:'all',year:2026}},{us:{scope:'year',year:2026,extra:true}}])assert.throws(()=>loadConfig({...rangeEnv,ORDER_IMPORT_RANGES_JSON:JSON.stringify(invalid)}),/order import|ORDER_IMPORT_RANGES_JSON/);
});

test('annual imports use the Shopify store local year and stop at now or the next local year',async()=>{
  const shopify={graphql:async(id,query)=>{assert.equal(id,'us');assert.match(query,/shop\{ianaTimezone\}/);return {shop:{ianaTimezone:'America/New_York'}};}};
  const current=await orderImportWindow(shopify,'us',{scope:'year',year:2026},new Date('2026-12-04T08:00:00Z'));
  assert.deepEqual(current,{scope:'year',year:2026,since:'2026-01-01T05:00:00.000Z',until:'2026-12-04T08:00:00.000Z',timeZone:'America/New_York'});
  const closed=await orderImportWindow(shopify,'us',{scope:'year',year:2026},new Date('2027-02-04T08:00:00Z'));assert.equal(closed.until,'2027-01-01T05:00:00.000Z');
  shopify.graphql=async()=>({shop:{ianaTimezone:'Europe/Berlin'}});
  const leap=await orderImportWindow(shopify,'de',{scope:'year',year:2024},new Date('2025-02-01'));assert.equal(leap.since,'2023-12-31T23:00:00.000Z');assert.equal(leap.until,'2024-12-31T23:00:00.000Z');
  assert.deepEqual(await orderImportWindow({graphql:()=>{throw new Error('Not needed');}},'de',{scope:'all'},new Date('2026-12-04T08:00:00Z')),{scope:'all',since:null,until:'2026-12-04T08:00:00.000Z'});
});

test('invalid store zones and not-yet-started years never produce an unbounded import',async()=>{
  const shopify={graphql:async()=>({shop:{ianaTimezone:'Invalid/Zone'}})};
  await assert.rejects(orderImportWindow(shopify,'us',{scope:'year',year:2026}),{status:502});
  shopify.graphql=async()=>({shop:{ianaTimezone:'America/New_York'}});
  await assert.rejects(orderImportWindow(shopify,'us',{scope:'year',year:2026},new Date('2026-01-01T04:59:59Z')),{status:400});
});

test('US sync queues only the configured 2026 bulk range and bootstrap describes that policy',async()=>{
  const config=loadConfig({...rangeEnv,APP_MODE:'production',APP_URL:'https://fixture.example',DATABASE_URL:'postgresql://unused/fixture',ADMIN_PASSWORD:randomBytes(32).toString('base64url'),AUTH_SECRET:randomBytes(48).toString('base64url'),ENCRYPTION_KEY:randomBytes(32).toString('base64')});
  const store=await createStore({...config,production:false,databaseUrl:undefined});await store.init();await store.saveInstallation('us','fixture-placeholder');
  const shopify={orderReadAccess:async()=>({allOrders:true,scopes:['read_orders','read_all_orders']}),graphql:async()=>({shop:{ianaTimezone:'America/New_York'}})};
  const server=createApplication({config,store,shopify,runJobs:async()=>{throw new Error('Requests must only queue the import');}});server.listen(0,'127.0.0.1');await once(server,'listening');
  const headers={Origin:config.appUrl,Cookie:`cs_session=${signToken({role:'admin',shop:shops[1].domain},config.authSecret)}`},base=`http://127.0.0.1:${server.address().port}`;
  try{
    const response=await fetch(base+'/api/stores/us/orders/sync',{method:'POST',headers});assert.equal(response.status,202);const result=await response.json();
    const job=(await store.list('jobs','us')).find(job=>job.id===result.jobId),state=await store.get('us','last-order-sync');
    for(const value of [job.payload,state]){assert.equal(value.scope,'year');assert.equal(value.year,2026);assert.equal(value.strategy,'bulk');assert.equal(value.since,'2026-01-01T05:00:00.000Z');assert.ok(Date.parse(value.until)<=Date.now());}
    const bootstrap=await (await fetch(base+'/api/bootstrap?store=us',{headers})).json();assert.deepEqual(bootstrap.orderImportRange,{scope:'year',year:2026});assert.equal(bootstrap.jobs[0].payload,undefined);
    assert.equal((await store.list('documents','us')).length,0);
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await store.close();}
});
