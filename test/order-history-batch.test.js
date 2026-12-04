import test from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.js';
import {createJobRunner} from '../server/jobs.js';

async function fixture(t){
  const store=await createStore({production:false});await store.init({skipLock:true});t.after(()=>store.close());
  await store.saveInstallation('uk','fixture-token-not-used','fixture-carrier');
  const config={mode:'production',stores:[{id:'uk',domain:'fixture.myshopify.com',country:'GB',currency:'GBP'}]};
  return {store,config};
}
const history=(page=0)=>({resource:'orders',scope:'all',since:null,until:'2026-12-01T00:00:00.000Z',syncId:'fixture-history',cursor:String(page)});

test('history burst drains more than five durable pages while ordinary jobs keep their five-job budget',async t=>{
  const {store,config}=await fixture(t);let products=0,pages=0;
  for(let i=0;i<7;i++)await store.enqueue('uk','sync',{resource:'products'},`ordinary-${i}`);
  await store.pool.query("UPDATE jobs SET run_at=now()-interval '1 hour' WHERE id LIKE 'ordinary-%'");
  await store.enqueue('uk','sync',history(),'history-0');
  const shopify={syncProducts:async()=>{products++;return 0;},syncOrders:async(id,cursor,options)=>{
    assert.equal(id,'uk');assert.equal(options.scope,'all');assert.ok(options.leaseToken);pages++;
    const next=Number(cursor)+1;if(next<12)await store.enqueue('uk','sync',history(next),`history-${next}`);
    return {orders:25,complete:next===12};
  }};
  const result=await createJobRunner({config,store,shopify})(5);
  assert.equal(products,5);assert.equal(pages,12);assert.equal(result.claimed,17);assert.ok(result.results.every(value=>value.status==='done'));
  assert.equal((await store.pool.query("SELECT count(*)::int AS count FROM jobs WHERE id LIKE 'ordinary-%' AND status='pending'")).rows[0].count,2);
  assert.equal((await store.list('documents','uk')).length,0);
});

test('history-only claims exclude product sync, legacy order imports, webhooks and delivery jobs',async t=>{
  const {store}=await fixture(t);
  for(const [id,kind,payload] of [['product','sync',{resource:'products'}],['legacy','sync',{resource:'orders'}],['webhook','webhook',{}],['email','document-email',{}],['restock','restock-email',{}],['history','sync',history()]])await store.enqueue('uk',kind,payload,id);
  const jobs=await store.claim(5,{orderHistoryOnly:true});assert.deepEqual(jobs.map(job=>job.id),['history']);
  assert.deepEqual(await store.claim(5,{orderHistoryOnly:true}),[]);
  assert.equal((await store.pool.query("SELECT count(*)::int AS count FROM jobs WHERE status='pending'")).rows[0].count,5);
});

test('history burst has a hard hundred-page budget and leaves its continuation durable',async t=>{
  const {store,config}=await fixture(t);let pages=0;
  await store.enqueue('uk','sync',history(),'capped-history-0');
  const shopify={syncOrders:async(_,cursor)=>{pages++;const next=Number(cursor)+1;await store.enqueue('uk','sync',history(next),`capped-history-${next}`);return {orders:25,complete:false};}};
  const result=await createJobRunner({config,store,shopify,now:()=>0})(5);
  assert.equal(pages,100);assert.equal(result.claimed,100);
  const pending=(await store.pool.query("SELECT id,payload FROM jobs WHERE status='pending'")).rows;assert.equal(pending.length,1);assert.equal(pending[0].payload.cursor,'100');
});

test('history burst stops claiming at its time reserve and leaves failures on normal retry backoff',async t=>{
  const {store,config}=await fixture(t);let time=0,pages=0;
  await store.enqueue('uk','sync',history(),'timed-history-0');
  const shopify={syncOrders:async(_,cursor)=>{pages++;time+=18000;const next=Number(cursor)+1;await store.enqueue('uk','sync',history(next),`timed-history-${next}`);return {orders:25,complete:false};}};
  const result=await createJobRunner({config,store,shopify,now:()=>time})(1);assert.equal(result.claimed,2);assert.equal(pages,2);
  assert.equal((await store.pool.query("SELECT count(*)::int AS count FROM jobs WHERE status='pending'")).rows[0].count,1);
  let failedCalls=0;shopify.syncOrders=async()=>{failedCalls++;throw Object.assign(new Error('Fixture upstream failure'),{code:'FIXTURE_RETRY'});};
  time=0;const failed=await createJobRunner({config,store,shopify,now:()=>time})(1);assert.equal(failed.claimed,1);assert.equal(failedCalls,1);assert.equal(failed.results[0].status,'retry_or_failed');
  const retry=(await store.pool.query("SELECT attempts,status,run_at>now() AS delayed FROM jobs WHERE status='pending'")).rows[0];assert.equal(retry.attempts,1);assert.equal(retry.delayed,true);
});
