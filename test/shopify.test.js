import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {loadConfig} from '../server/config.js';
import {createStore} from '../server/store.js';
import {ShopifyService} from '../server/shopify.js';
import {seal,unseal} from '../server/security.js';

async function fixture(t,fetcher,overrides={}){
  const config=loadConfig({APP_MODE:'demo',APP_URL:'http://localhost:8080',STORES_JSON:JSON.stringify([{id:'uk',name:'Fixture',domain:'fixture.myshopify.com',country:'GB',currency:'GBP'}]),SHOPIFY_API_KEY:'fixture-key',SHOPIFY_API_SECRET:randomBytes(32).toString('base64url'),SHOPIFY_STOREFRONT_ACCESS_TOKEN:randomBytes(32).toString('base64url'),...overrides});
  const store=await createStore(config);await store.init({skipLock:true});t.after(()=>store.close());config.mode='production';
  return {config,store,shopify:new ShopifyService(config,store,fetcher)};
}

test('demo cannot connect or use a real Shopify credential even when supplied by mistake',async t=>{
  const {config,store}=await fixture(t,()=>{throw new Error('External request must not occur');});
  const demo=new ShopifyService({...config,mode:'demo'},store,()=>{throw new Error('External request must not occur');});
  await assert.rejects(demo.begin('uk'),{status:412});
  await assert.rejects(demo.accessToken('uk'),{status:412});
});

test('OAuth binds browser state, verifies HMAC and persists only encrypted expiring tokens',async t=>{
  const token={access_token:randomBytes(32).toString('base64url'),refresh_token:randomBytes(32).toString('base64url'),expires_in:3600,refresh_token_expires_in:86400};
  let exchanges=0;
  const {config,store,shopify}=await fixture(t,async(url,options)=>{exchanges++;assert.equal(new URL(url).pathname,'/admin/oauth/access_token');assert.equal(JSON.parse(options.body).expiring,1);return Response.json(token);});
  const begin=await shopify.begin('uk'),state=new URL(begin.url).searchParams.get('state');
  const url=new URL('http://localhost:8080/auth/callback');url.search=new URLSearchParams({shop:'fixture.myshopify.com',state,code:'one-time-code',timestamp:String(Math.floor(Date.now()/1000))});
  const message=[...url.searchParams].sort(([a],[b])=>a.localeCompare(b,'en')).map(([k,v])=>`${k}=${v}`).join('&');url.searchParams.set('hmac',createHmac('sha256',config.credentialsFor('fixture.myshopify.com').apiSecret).update(message).digest('hex'));
  const req={headers:{cookie:begin.cookie.split(';')[0]}};
  await assert.rejects(shopify.callback({headers:{}},url),{status:401});assert.equal(exchanges,0);
  await shopify.callback(req,url);
  const installation=await store.installation('uk');assert.ok(!installation.token_cipher.includes(token.access_token));assert.equal(unseal(installation.token_cipher,config.encryptionKey).refresh_token,token.refresh_token);
  assert.equal((await store.list('jobs','uk')).length,1);
  await assert.rejects(shopify.callback(req,url),{status:401});assert.equal(exchanges,1);
});

test('concurrent requests rotate an expired offline credential once under the database lock',async t=>{
  let refreshes=0;
  const newToken=randomBytes(32).toString('base64url');
  const {config,store,shopify}=await fixture(t,async(url,options)=>{refreshes++;assert.equal(JSON.parse(options.body).grant_type,'refresh_token');return Response.json({access_token:newToken,refresh_token:'new-refresh',expires_in:3600,refresh_token_expires_in:86400});});
  await store.saveInstallation('uk',seal({access_token:'expired-access',refresh_token:'prior-refresh',expiresAt:Date.now()-1,refreshExpiresAt:Date.now()+60000},config.encryptionKey));
  const values=await Promise.all([shopify.accessToken('uk'),shopify.accessToken('uk')]);assert.equal(values.every(v=>v===newToken),true);assert.equal(refreshes,1);
  assert.equal(unseal((await store.installation('uk')).token_cipher,config.encryptionKey).refresh_token,'new-refresh');
});

test('market availability sends a used country context and does not substitute an Admin token',async t=>{
  const {config,shopify}=await fixture(t,async(url,options)=>{const input=JSON.parse(options.body);assert.match(input.query,/@inContext\(country:\$country\)/);assert.equal(input.variables.country,'DE');assert.equal(options.headers['X-Shopify-Access-Token'],undefined);assert.equal(options.headers['Shopify-Storefront-Private-Token'],config.credentialsFor('fixture.myshopify.com').storefrontToken);return Response.json({data:{node:{id:input.variables.id,availableForSale:false}}});});
  assert.equal((await shopify.contextualAvailability('uk','gid://shopify/ProductVariant/1','DE')).availableForSale,false);
});

test('public market availability uses tokenless Storefront access and rejects unrelated or failed responses',async t=>{
  let response;
  const {shopify}=await fixture(t,async(url,options)=>{
    const input=JSON.parse(options.body);assert.equal(new URL(url).pathname,'/api/2026-10/graphql.json');
    assert.equal(options.headers['Shopify-Storefront-Private-Token'],undefined);
    assert.equal(options.headers['X-Shopify-Access-Token'],undefined);
    assert.equal(input.variables.id,'gid://shopify/ProductVariant/123');assert.equal(input.variables.country,'DE');
    assert.match(input.query,/@inContext\(country:\$country\)/);
    return Response.json(response);
  },{SHOPIFY_STOREFRONT_ACCESS_TOKEN:''});
  response={data:{node:{id:'gid://shopify/ProductVariant/123',availableForSale:true}}};
  assert.equal((await shopify.contextualAvailability('uk','gid://shopify/ProductVariant/123','DE')).availableForSale,true);
  response={data:{node:{id:'gid://shopify/ProductVariant/999',availableForSale:true}}};
  await assert.rejects(shopify.contextualAvailability('uk','gid://shopify/ProductVariant/123','DE'),{status:502});
  response={errors:[{message:'not available'}]};
  await assert.rejects(shopify.contextualAvailability('uk','gid://shopify/ProductVariant/123','DE'),{status:502});
});

test('Flow submits the handle and payload once and treats uncertain responses as requiring review',async t=>{
  let calls=0,response;
  const {shopify}=await fixture(t,async(_url,options)=>{
    calls++;const input=JSON.parse(options.body);
    assert.match(input.query,/flowTriggerReceive\(handle:\$handle,payload:\$payload\)/);
    assert.equal(input.variables.handle,'commerce-suite-restock-ready');assert.deepEqual(input.variables.payload,{'Email':'emma@example.com','Event id':'event-1'});
    if(response instanceof Error)throw response;
    return response;
  });
  shopify.accessToken=async()=> 'fixture-admin-token';
  const payload={'Email':'emma@example.com','Event id':'event-1'};
  response=Response.json({data:{flowTriggerReceive:{userErrors:[]}}});
  assert.deepEqual(await shopify.flowTriggerReceive('uk','commerce-suite-restock-ready',payload),{accepted:true});assert.equal(calls,1);
  response=new Error('Network response lost');
  await assert.rejects(shopify.flowTriggerReceive('uk','commerce-suite-restock-ready',payload),error=>error.code==='FLOW_DELIVERY_UNCERTAIN');assert.equal(calls,2);
  response=Response.json({errors:[{message:'unknown execution error'}]});
  await assert.rejects(shopify.flowTriggerReceive('uk','commerce-suite-restock-ready',payload),error=>error.code==='FLOW_DELIVERY_UNCERTAIN');assert.equal(calls,3);
  response=Response.json({data:{flowTriggerReceive:{userErrors:[{message:'untrusted recipient emma@example.com'}]}}});
  await assert.rejects(shopify.flowTriggerReceive('uk','commerce-suite-restock-ready',payload),error=>error.code==='FLOW_REJECTED'&&!error.message.includes('emma@example.com'));assert.equal(calls,4);
});

test('catalog sync keeps inactive inventory and incomplete location counts explicit',async t=>{
  const {store,shopify}=await fixture(t,async()=>{throw new Error('No network expected');});
  shopify.graphql=async(_,query)=>{assert.match(query,/products\(first:1,after:\$after\)/);assert.match(query,/variants\(first:10\)/);assert.match(query,/nodes\{isActive location/);assert.match(query,/inventoryLevels\(first:20\)[\s\S]+pageInfo/);return {products:{nodes:[{id:'gid://shopify/Product/1',title:'Fixture product',handle:'fixture',status:'ACTIVE',variants:{nodes:[{id:'gid://shopify/ProductVariant/1',title:'Default',sku:'fixture',price:'10.29',inventoryQuantity:5,inventoryPolicy:'DENY',inventoryItem:{id:'gid://shopify/InventoryItem/1',tracked:true,measurement:{weight:{value:1.5,unit:'KILOGRAMS'}},inventoryLevels:{nodes:[{isActive:false,location:{id:'location',isActive:true,fulfillsOnlineOrders:true},quantities:[{name:'available',quantity:5}]}],pageInfo:{hasNextPage:true}}}}],pageInfo:{hasNextPage:false}}}],pageInfo:{hasNextPage:false}}};};
  await shopify.syncProducts('uk');
  const data=(await store.list('products','uk'))[0].data;assert.equal(data.priceMinor,1029);assert.equal(data.grams,1500);assert.equal(data.inventoryLevels[0].isActive,false);assert.equal(data.inventoryLevelsTruncated,true);assert.equal(data.published,false);
});

test('bounded catalog queries preserve durable product-cursor pagination',async t=>{
  const {store,shopify}=await fixture(t,async()=>{throw new Error('No network expected');});
  let calls=0;
  shopify.graphql=async(_,query,variables)=>{calls++;assert.match(query,/products\(first:1,after:\$after\)/);assert.equal(variables.after,'current-cursor');return {products:{nodes:[],pageInfo:{hasNextPage:true,endCursor:'next-product-cursor'}}};};
  assert.equal(await shopify.syncProducts('uk','current-cursor'),0);
  const [job]=await store.list('jobs','uk');assert.equal(job.kind,'sync');assert.equal(job.payload.cursor,'next-product-cursor');
  assert.equal((await store.get('uk','last-sync')).complete,false);assert.equal(calls,1);
});

test('Shopify auth mode is explicitly configured and defaults to the existing OAuth path',()=>{
  assert.equal(loadConfig({}).shopifyAuthMode,'oauth');
  assert.equal(loadConfig({SHOPIFY_AUTH_MODE:'client_credentials'}).shopifyAuthMode,'client_credentials');
  assert.throws(()=>loadConfig({SHOPIFY_AUTH_MODE:'unsupported'}),/SHOPIFY_AUTH_MODE/);
});

const clientConfig={SHOPIFY_AUTH_MODE:'client_credentials',SHOPIFY_SCOPES:'read_products,read_inventory'};
const installationData=(overrides={})=>({data:{shop:{id:'gid://shopify/Shop/1',myshopifyDomain:'fixture.myshopify.com',currencyCode:'GBP'},currentAppInstallation:{id:'gid://shopify/AppInstallation/1',accessScopes:[{handle:'write_products'},{handle:'read_inventory'}]},...overrides}});

test('client credentials connect verifies the installed shop and scopes before encrypted persistence and sync',async t=>{
  const accessToken=randomBytes(32).toString('base64url');let calls=0;
  const {config,store,shopify}=await fixture(t,async(url,options)=>{
    calls++;assert.equal(new URL(url).hostname,'fixture.myshopify.com');
    if(new URL(url).pathname==='/admin/oauth/access_token'){
      assert.equal(options.headers['Content-Type'],'application/x-www-form-urlencoded');
      const form=new URLSearchParams(options.body);assert.equal(form.get('grant_type'),'client_credentials');
      assert.equal(form.get('client_id'),'fixture-key');assert.ok(form.get('client_secret')===config.credentialsFor('fixture.myshopify.com').apiSecret);
      assert.equal(form.has('scope'),false);assert.equal(form.has('expiring'),false);assert.equal(form.has('refresh_token'),false);
      return Response.json({access_token:accessToken,scope:'write_products,read_inventory',expires_in:86399});
    }
    assert.ok(options.headers['X-Shopify-Access-Token']===accessToken);
    assert.match(JSON.parse(options.body).query,/currentAppInstallation\{id accessScopes\{handle\}\}/);
    return Response.json(installationData());
  },clientConfig);
  const result=await shopify.connectClientCredentials('uk');
  assert.deepEqual(Object.keys(result).sort(),['connected','jobId']);assert.equal(result.connected,true);assert.equal(calls,2);
  const row=await store.installation('uk');assert.equal(row.active,true);assert.ok(!row.token_cipher.includes(accessToken));
  const token=unseal(row.token_cipher,config.encryptionKey);assert.equal(token.strategy,'client_credentials');assert.equal(token.expires_in,86399);assert.equal(token.refresh_token,undefined);assert.equal(token.refreshExpiresAt,undefined);assert.ok(token.expiresAt>Date.now()+86000*1000);
  const [job]=await store.list('jobs','uk');assert.equal(job.kind,'sync');assert.equal(job.id,result.jobId);assert.deepEqual(job.payload,{resource:'products'});
  assert.deepEqual(await store.get('uk','commerce-documents-uk'),null);assert.deepEqual(await store.get('uk','commerce-restock-uk'),null);
});

test('client credentials requires the configured strategy, allowlist and approved scopes',async t=>{
  let calls=0;
  const {config,store,shopify}=await fixture(t,async()=>{calls++;return Response.json({access_token:'fixture-access',scope:'read_products',expires_in:86399});},clientConfig);
  config.shopifyAuthMode='oauth';await assert.rejects(shopify.connectClientCredentials('uk'),{status:412});assert.equal(calls,0);
  config.shopifyAuthMode='client_credentials';config.allowlist.clear();await assert.rejects(shopify.connectClientCredentials('uk'),{status:403});assert.equal(calls,0);
  config.allowlist.add('fixture.myshopify.com');await assert.rejects(shopify.connectClientCredentials('uk'),error=>error.status===412&&error.message.includes('read_inventory'));assert.equal(calls,1);
  assert.equal(await store.installation('uk'),null);assert.deepEqual(await store.list('jobs','uk'),[]);
  config.mode='demo';await assert.rejects(shopify.connectClientCredentials('uk'),{status:412});assert.equal(calls,1);
});

test('failed organization grants and incomplete tokens never persist an installation',async t=>{
  let response=Response.json({error:'shop_not_permitted',error_description:'untrusted upstream detail'}, {status:403});
  const {store,shopify}=await fixture(t,async()=>response,clientConfig);
  await assert.rejects(shopify.connectClientCredentials('uk'),error=>error.status===412&&!error.message.includes('untrusted upstream detail'));
  for(const token of [{scope:'read_products,read_inventory',expires_in:86399},{access_token:'fixture',scope:'read_products,read_inventory',expires_in:0}]){
    response=Response.json(token);await assert.rejects(shopify.connectClientCredentials('uk'),{status:502});
  }
  assert.equal(await store.installation('uk'),null);assert.deepEqual(await store.list('jobs','uk'),[]);
});

test('client credentials rejects mismatched shop, currency or installation scopes before replacing credentials',async t=>{
  let verification=installationData();
  const {store,shopify}=await fixture(t,async(url)=>new URL(url).pathname==='/admin/oauth/access_token'?Response.json({access_token:'fixture-access',scope:'write_products,read_inventory',expires_in:86399}):Response.json(verification),clientConfig);
  await store.saveInstallation('uk','prior-encrypted-credential','prior-carrier-token');
  const invalid=[
    [installationData({shop:{myshopifyDomain:'other.myshopify.com',currencyCode:'GBP'}}),403],
    [installationData({shop:{myshopifyDomain:'fixture.myshopify.com',currencyCode:'EUR'}}),412],
    [installationData({currentAppInstallation:null}),412],
    [installationData({currentAppInstallation:{id:'installation',accessScopes:[{handle:'read_products'}]}}),412],
  ];
  for(const [payload,status] of invalid){verification=payload;await assert.rejects(shopify.connectClientCredentials('uk'),{status});assert.equal((await store.installation('uk')).token_cipher,'prior-encrypted-credential');}
  assert.deepEqual(await store.list('jobs','uk'),[]);
});

test('expired client credentials tokens regrant once under the installation lock without a refresh token',async t=>{
  let grants=0;const nextToken=randomBytes(32).toString('base64url');
  const {config,store,shopify}=await fixture(t,async(_url,options)=>{
    grants++;const form=new URLSearchParams(options.body);assert.equal(form.get('grant_type'),'client_credentials');assert.equal(form.has('refresh_token'),false);
    return Response.json({access_token:nextToken,scope:'write_products,read_inventory',expires_in:86399});
  },clientConfig);
  await store.saveInstallation('uk',seal({strategy:'client_credentials',access_token:'expired',scope:'write_products,read_inventory',expiresAt:Date.now()-1},config.encryptionKey),'stable-carrier');
  const tokens=await Promise.all([shopify.accessToken('uk'),shopify.accessToken('uk')]);assert.ok(tokens.every(value=>value===nextToken));assert.equal(grants,1);
  const row=await store.installation('uk');assert.equal(row.carrier_token,'stable-carrier');assert.equal(unseal(row.token_cipher,config.encryptionKey).strategy,'client_credentials');
});

test('revoked scopes during client credentials renewal do not overwrite the durable credential',async t=>{
  const {config,store,shopify}=await fixture(t,async()=>Response.json({access_token:'new-but-insufficient',scope:'read_products',expires_in:86399}),clientConfig);
  const cipher=seal({strategy:'client_credentials',access_token:'expired',scope:'read_products,read_inventory',expiresAt:Date.now()-1},config.encryptionKey);
  await store.saveInstallation('uk',cipher);
  await assert.rejects(shopify.accessToken('uk'),error=>error.status===412&&error.message.includes('read_inventory'));
  assert.equal((await store.installation('uk')).token_cipher,cipher);
});
