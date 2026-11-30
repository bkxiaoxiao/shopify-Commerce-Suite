import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes,createHmac} from 'node:crypto';
import {loadConfig} from '../server/config.js';
import {createStore} from '../server/store.js';
import {createApplication} from '../server/application.js';
import {signToken} from '../server/security.js';
import {createInvoiceSnapshot} from '../server/domain/documents.js';

test('communication previews, channel guards and signed lifecycle/download routes enforce real boundaries',async t=>{
  const secret='communication-fixture-secret-not-a-live-credential';
  const stores=[{id:'de',name:'Example DE',domain:'example-de.myshopify.com',country:'DE',currency:'EUR'},{id:'other',name:'Other',domain:'example-other.myshopify.com',country:'DE',currency:'EUR'}];
  const config=loadConfig({APP_MODE:'production',APP_URL:'https://app.example',DATABASE_URL:'postgresql://unused/test',AUTH_SECRET:randomBytes(48).toString('base64url'),ENCRYPTION_KEY:randomBytes(32).toString('base64'),ADMIN_PASSWORD:'long-private-test-password',SHOPIFY_API_KEY:'communication-fixture-client',SHOPIFY_API_SECRET:secret,STORES_JSON:JSON.stringify(stores),SHOPIFY_FLOW_RESTOCK_TRIGGER_HANDLE:'commerce-suite-restock-ready',SHOPIFY_FLOW_DOCUMENT_TRIGGER_HANDLE:'commerce-suite-document-ready'});
  const store=await createStore({...config,production:false,databaseUrl:undefined});await store.init();
  await store.saveInstallation('de','test-encrypted-placeholder','carrier-placeholder');
  const shopify={findShop:domain=>stores.find(s=>s.domain===domain),credentials:()=>({apiKey:'communication-fixture-client',apiSecret:secret})};
  const server=createApplication({config,store,shopify,runJobs:async()=>{throw new Error('Preview must never run jobs');}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  const cookie=`cs_session=${signToken({role:'admin',shop:stores[0].domain},config.authSecret)}`;
  const request=(path,{method='GET',body,authenticated=true,headers={}}={})=>fetch(base+path,{method,headers:{Origin:config.appUrl,...(authenticated?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  const settings={seller:{name:'Example GmbH',address:['Sample street'],countryCode:'DE'},languageMode:'customer',fallbackLanguage:'de',template:{style:'compact',accentColor:'#123456',showSku:false,note:'For {{customer_name}}',footer:'Example footer'},delivery:{channel:'manual'}};
  const counts=async()=>{const out={};for(const table of ['documents','document_sequences','jobs'])out[table]=Number((await store.pool.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count);return out;};
  const lifecycle=async(enabled,timestamp,{signed=true,domain=stores[0].domain}={})=>{
    const payload={flow_trigger_definition_id:'Restock alert ready',has_enabled_flow:enabled,shopify_domain:domain,shop_id:123,timestamp};
    const raw=JSON.stringify(payload),signature=createHmac('sha256',secret).update(raw).digest('base64');
    return request('/flow/lifecycle-callback',{method:'POST',authenticated:false,body:payload,headers:signed?{'X-Shopify-Hmac-Sha256':signature}:{}});
  };
  try{
    await t.test('preview is authenticated, escaped, localized and never issues a document or job',async()=>{
      const before=await counts();
      assert.equal((await request('/api/stores/de/templates/preview',{method:'POST',authenticated:false,body:{kind:'invoice',settings}})).status,401);
      assert.equal((await request('/api/stores/other/templates/preview',{method:'POST',body:{kind:'invoice',settings}})).status,403);
      const response=await request('/api/stores/de/templates/preview',{method:'POST',body:{kind:'invoice',settings}});
      assert.equal(response.status,200);const result=await response.json();assert.equal(result.sample,true);assert.match(result.html,/PREVIEW-0001/);assert.match(result.html,/RECHNUNG/);assert.match(result.html,/#123456/);assert.match(result.html,/Sample only/);
      const pdf=await request('/api/stores/de/templates/preview',{method:'POST',body:{kind:'invoice',settings,format:'pdf'}});assert.equal(pdf.status,200);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
      const unsafe=await request('/api/stores/de/templates/preview',{method:'POST',body:{kind:'invoice',settings:{...settings,template:{...settings.template,note:'<script>alert(1)</script>'}}}});assert.equal(unsafe.status,400);
      assert.deepEqual(await counts(),before);
    });
    await t.test('capabilities never expose credentials and inactive channels cannot be enabled',async()=>{
      const b=await(await request('/api/bootstrap?store=de')).json();assert.equal(b.communication.resend.configured,false);assert.equal(b.communication.shopifyFlow.restock.published,true);assert.equal(b.communication.shopifyFlow.restock.workflowEnabled,null);assert.ok(!JSON.stringify(b.communication).includes(secret));assert.ok(!JSON.stringify(b.communication).includes(config.authSecret));
      const blocked=await request('/api/state/de/commerce-restock-de',{method:'PUT',body:{revision:0,value:{automatic:true,delivery:{channel:'shopify_flow'}}}});assert.equal(blocked.status,412);assert.equal(await store.get('de','commerce-restock-de'),null);
      assert.equal((await request('/api/state/de/flow-lifecycle:commerce-suite-restock-ready',{method:'PUT',body:{revision:0,value:{enabled:true}}})).status,400);
    });
    await t.test('only signed allowlisted lifecycle updates change readiness and newer timestamps win',async()=>{
      const now=Date.now(),latest=new Date(now).toISOString(),older=new Date(now-60000).toISOString();
      assert.equal((await lifecycle(true,latest,{signed:false})).status,401);
      assert.equal((await lifecycle(true,latest,{domain:'unexpected.myshopify.com'})).status,401);
      assert.equal((await lifecycle(false,latest)).status,200);
      assert.equal((await lifecycle(true,older)).status,200);
      assert.equal((await store.get('de','flow-lifecycle:commerce-suite-restock-ready')).enabled,false);
      const update=await lifecycle(true,new Date(now+1000).toISOString());assert.equal(update.status,200);
      const b=await(await request('/api/bootstrap?store=de')).json();assert.equal(b.communication.shopifyFlow.restock.workflowEnabled,true);
      assert.equal((await request('/api/state/de/commerce-restock-de',{method:'PUT',body:{revision:0,value:{automatic:true,delivery:{channel:'shopify_flow'}}}})).status,200);
    });
    await t.test('PDF bearer links cannot be changed, replayed for another tenant or used after expiry/uninstall',async()=>{
      const document=await store.createDocument('de','download-test','invoice',number=>createInvoiceSnapshot({settings,number,order:{id:'order-1',name:'#SAMPLE',issuedAt:new Date().toISOString(),currency:'EUR',customer:{name:'Customer',email:'customer@example.invalid'},lineItems:[{title:'Sample item',quantity:1,unitPriceMinor:1000,taxMinor:0}],shippingMinor:0,shippingTaxMinor:0,totalMinor:1000}}));
      const grant={purpose:'document-download',shopId:'de',documentId:document.id};
      const path=`/public/documents/de/${document.id}`;
      assert.equal((await request(path,{authenticated:false})).status,401);
      assert.equal((await request(`${path}?token=${signToken({...grant,shopId:'other'},config.authSecret)}`,{authenticated:false})).status,401);
      assert.equal((await request(`${path}?token=${signToken(grant,config.authSecret,-1)}`,{authenticated:false})).status,401);
      const token=signToken(grant,config.authSecret,60),response=await request(`${path}?token=${token}`,{authenticated:false});assert.equal(response.status,200);assert.equal(response.headers.get('referrer-policy'),'no-referrer');assert.match(response.headers.get('cache-control'),/private/);assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
      await store.pool.query('UPDATE installations SET active=false WHERE shop_id=$1',['de']);assert.equal((await request(`${path}?token=${token}`,{authenticated:false})).status,412);
    });
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await store.close();}
});
