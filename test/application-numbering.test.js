import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {loadConfig} from '../server/config.js';
import {createStore} from '../server/store.js';
import {createApplication} from '../server/application.js';
import {signToken} from '../server/security.js';
import {validateNumberingSettings} from '../server/domain/document-numbering.js';

// A valid, generated 1px fixture PNG with an ancillary text chunk, allowing the
// large-preview request boundary to be tested without using customer media.
function fixtureLogo(){
  const crc=buffer=>{let value=0xffffffff;for(const byte of buffer){value^=byte;for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);}return (value^0xffffffff)>>>0;};
  const chunk=(type,data)=>{const name=Buffer.from(type),length=Buffer.alloc(4),checksum=Buffer.alloc(4);length.writeUInt32BE(data.length);checksum.writeUInt32BE(crc(Buffer.concat([name,data])));return Buffer.concat([length,name,data,checksum]);};
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
  const metadata=Array.from({length:14},(_,index)=>chunk('tEXt',Buffer.concat([Buffer.from(`Fixture${index}\0`),Buffer.alloc(15000,65)])));
  return 'data:image/png;base64,'+Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),...metadata,chunk('IDAT',deflateSync(Buffer.from([0,23,103,78,255]))),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}

test('numbering HTTP settings preserve tenant boundaries and allocate only on deliberate issuance',async t=>{
  const stores=[{id:'de',name:'Example DE',domain:'numbering-de.myshopify.com',country:'DE',currency:'EUR'},{id:'other',name:'Other',domain:'numbering-other.myshopify.com',country:'DE',currency:'EUR'}];
  const config=loadConfig({APP_MODE:'production',APP_URL:'https://numbering.example.invalid',DATABASE_URL:'postgresql://unused/fixture',AUTH_SECRET:randomBytes(48).toString('base64url'),ENCRYPTION_KEY:randomBytes(32).toString('base64'),ADMIN_PASSWORD:'numbering-fixture-only-password',SHOPIFY_API_KEY:'numbering-fixture-client',SHOPIFY_API_SECRET:'numbering-fixture-secret-not-a-real-credential',STORES_JSON:JSON.stringify(stores)});
  const store=await createStore({...config,production:false,databaseUrl:undefined});await store.init();
  await store.saveInstallation('de','fixture-encrypted-placeholder','fixture-carrier');
  const logo=fixtureLogo(),documentSettings={seller:{name:'Example GmbH',address:['Example street 1','Berlin'],countryCode:'DE'},languageMode:'customer',fallbackLanguage:'de',automaticInvoices:false,automaticEmail:false,delivery:{channel:'manual'},template:{style:'reference'},invoiceDetails:{brandName:'Fixture Brand',logoDataUrl:logo,bankName:'Fixture Bank',iban:'DE00000000000000000000',paymentTerms:'Payment due in 14 days'}};
  await store.set('de','commerce-documents-de',{settings:documentSettings});
  const server=createApplication({config,store,shopify:{},runJobs:async()=>{throw new Error('Fixture requests must never run delivery or Shopify jobs');}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`,cookie=`cs_session=${signToken({role:'admin',shop:stores[0].domain},config.authSecret)}`;
  const request=(path,{method='GET',body,authenticated=true,headers={}}={})=>fetch(base+path,{method,headers:{Origin:config.appUrl,Connection:'close',...(authenticated?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  const businessCounts=async()=>{const result={};for(const table of ['documents','document_sequences','document_number_reservations','jobs'])result[table]=Number((await store.pool.query(`SELECT count(*) AS count FROM ${table}`)).rows[0].count);return result;};
  const configured=validateNumberingSettings({invoice:{prefix:'RF',includeYear:false,padding:4,startNumber:7,resetYearly:false,separator:''}});
  let revision=0,firstDocument;
  const manualInput={currency:'EUR',customer:{name:'Fixture customer',address:['Fixture customer street 1'],countryCode:'DE'},lineItems:[{title:'Fixture item',quantity:1,unitPriceMinor:10000,taxMinor:1900}],reference:'Fixture only'};
  try{
    await t.test('authentication, store isolation and generic-state protection apply to both numbering routes',async()=>{
      const before=await businessCounts();
      assert.equal((await request('/api/stores/de/documents/numbering',{authenticated:false})).status,401);
      assert.equal((await request('/api/stores/de/documents/numbering',{headers:{Cookie:'cs_session=invalid'}})).status,401);
      assert.equal((await request('/api/stores/other/documents/numbering')).status,403);
      assert.equal((await request('/api/stores/missing/documents/numbering')).status,403);
      assert.equal((await request('/api/stores/de/documents/numbering',{method:'PUT',authenticated:false,body:{settings:configured,revision:0}})).status,401);
      assert.equal((await request('/api/stores/other/documents/numbering',{method:'PUT',body:{settings:configured,revision:0}})).status,403);
      assert.equal((await request('/api/state/de/document-numbering',{method:'PUT',body:{revision:0,value:configured}})).status,400);
      assert.equal(await store.get('de','document-numbering'),null);
      assert.deepEqual(await businessCounts(),before);
      const asset=await request('/assets/ritfit-invoice-logo.png',{authenticated:false});assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/^image\/png/);assert.equal(Buffer.from(await asset.arrayBuffer()).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    });
    await t.test('GET and settings validation never create a sequence or a financial document',async()=>{
      const before=await businessCounts(),response=await request('/api/stores/de/documents/numbering');assert.equal(response.status,200);
      const value=await response.json();assert.equal(value.revision,0);assert.equal(value.types.invoice.nextNumber,1);assert.match(value.types.invoice.previewNumber,/^INV-\d{4}-000001$/);
      for(const body of [{revision:0},{settings:configured},{settings:configured,revision:0,number:'RF0001'},{settings:{invoice:{startNumber:0}},revision:0},{settings:null,revision:0}])assert.equal((await request('/api/stores/de/documents/numbering',{method:'PUT',body})).status,400);
      assert.deepEqual(await businessCounts(),before);assert.equal(await store.get('de','document-numbering'),null);
    });
    await t.test('saving and concurrent revisions yield a reviewable preview without reserving a number',async()=>{
      const before=await businessCounts(),response=await request('/api/stores/de/documents/numbering',{method:'PUT',body:{settings:configured,revision:0}});assert.equal(response.status,200);
      const value=await response.json();revision=value.revision;assert.equal(revision,1);assert.equal(value.types.invoice.previewNumber,'RF0007');assert.equal(value.types.invoice.usedCount,0);
      const contenders=await Promise.all([1,2].map(()=>request('/api/stores/de/documents/numbering',{method:'PUT',body:{settings:configured,revision}})));
      assert.deepEqual(contenders.map(response=>response.status).sort(),[200,409]);
      const conflict=await contenders.find(response=>response.status===409).json();assert.match(conflict.error,/Numbering settings changed/);
      const latest=await(await request('/api/stores/de/documents/numbering')).json();revision=latest.revision;assert.equal(revision,2);assert.equal(latest.types.invoice.previewNumber,'RF0007');
      assert.deepEqual(await businessCounts(),before);assert.equal(await store.get('other','document-numbering'),null);
    });
    await t.test('bounded large-logo template preview is safe and does not consume the configured start',async()=>{
      const before=await businessCounts(),payload={kind:'invoice',settings:documentSettings};assert.ok(Buffer.byteLength(JSON.stringify(payload))>256*1024);
      const response=await request('/api/stores/de/templates/preview',{method:'POST',body:payload});assert.equal(response.status,200);
      const preview=await response.json();assert.equal(preview.sample,true);assert.match(preview.html,/PREVIEW-0001/);assert.equal(preview.html.includes('data:image/png;base64,'),true);
      assert.equal((await request('/api/stores/de/templates/preview',{method:'POST',body:{...payload,padding:'A'.repeat(524288)}})).status,413);
      assert.equal((await(await request('/api/stores/de/documents/numbering')).json()).types.invoice.previewNumber,'RF0007');assert.deepEqual(await businessCounts(),before);
    });
    await t.test('manual invoice creation uses the configured number and exact retries use one immutable snapshot',async()=>{
      const headers={'Idempotency-Key':'numbering-fixture-invoice-1'};
      const responses=await Promise.all([1,2].map(()=>request('/api/stores/de/invoices/manual',{method:'POST',body:manualInput,headers})));
      assert.ok(responses.every(response=>response.status===201));const [first,repeated]=await Promise.all(responses.map(response=>response.json()));firstDocument=first.document;
      assert.equal(firstDocument.snapshot.number,'RF0007');assert.equal(firstDocument.id,repeated.document.id);assert.equal(firstDocument.snapshot.invoiceDetails.logoDataUrl===logo,true);
      const state=await(await request('/api/stores/de/documents/numbering')).json();assert.equal(state.types.invoice.nextNumber,8);assert.equal(state.types.invoice.usedCount,1);assert.equal(state.types.invoice.lastNumber,'RF0007');
      assert.deepEqual(await businessCounts(),{documents:1,document_sequences:1,document_number_reservations:1,jobs:0});
      const changed=await request('/api/stores/de/invoices/manual',{method:'POST',body:{...manualInput,reference:'Different invoice'},headers});assert.equal(changed.status,412);
      const bootstrap=await(await request('/api/bootstrap?store=de')).json();assert.equal(bootstrap.documents[0].snapshot.invoiceDetails.logoDataUrl,undefined);assert.equal(bootstrap.state['commerce-documents-de'].value.settings.invoiceDetails.logoDataUrl===logo,true);
      assert.equal((await store.document('de',firstDocument.id)).snapshot.invoiceDetails.logoDataUrl===logo,true,'bootstrap projection must not mutate the persisted PDF snapshot');
      const pdf=await request(`/api/stores/de/documents/${firstDocument.id}.pdf`);assert.equal(pdf.status,200);assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
    });
    await t.test('format updates preserve issued numbers, reject lower starts and only affect subsequent documents',async()=>{
      const before=await businessCounts(),next={...configured,invoice:{...configured.invoice,prefix:'NEW'}};
      const saved=await request('/api/stores/de/documents/numbering',{method:'PUT',body:{settings:next,revision}});assert.equal(saved.status,200);const value=await saved.json();revision=value.revision;assert.equal(value.types.invoice.previewNumber,'NEW0008');assert.deepEqual(await businessCounts(),before);
      const lower={...next,invoice:{...next.invoice,startNumber:6}};assert.equal((await request('/api/stores/de/documents/numbering',{method:'PUT',body:{settings:lower,revision}})).status,409);
      const repeated=await(await request('/api/stores/de/invoices/manual',{method:'POST',body:manualInput,headers:{'Idempotency-Key':'numbering-fixture-invoice-1'}})).json();assert.equal(repeated.document.id,firstDocument.id);assert.equal(repeated.document.snapshot.number,'RF0007');assert.deepEqual(await businessCounts(),before);
      const created=await(await request('/api/stores/de/invoices/manual',{method:'POST',body:manualInput,headers:{'Idempotency-Key':'numbering-fixture-invoice-2'}})).json();assert.equal(created.document.snapshot.number,'NEW0008');
      assert.deepEqual(await businessCounts(),{documents:2,document_sequences:1,document_number_reservations:2,jobs:0});
    });
    await t.test('settings-only reads return the exact stored value and revision without reading customer records or other keys',async()=>{
      await store.upsert('orders','de','private-order-fixture',{customer:{name:'Do not export fixture',email:'private-customer@example.invalid'}});
      await store.set('de','unrelated-private-settings',{privateToken:'fixture-only-must-not-be-returned'});
      const expected=await store.get('de','commerce-documents-de'),before=await businessCounts();
      const originalQuery=store.pool.query,originalState=store.state,queries=[];
      store.state=async()=>{throw new Error('Settings-only reads must not load all app state');};
      store.pool.query=async(sql,params)=>{
        queries.push({sql,params});
        assert.match(sql,/^SELECT value,revision FROM app_state WHERE shop_id=\$1 AND key=\$2$/);
        assert.ok(params[1]===`commerce-documents-${params[0]}`,'The settings endpoint must query one tenant-specific state key');
        return originalQuery.call(store.pool,sql,params);
      };
      try{
        assert.equal((await request('/api/stores/de/documents/settings',{authenticated:false})).status,401);
        assert.equal((await request('/api/stores/de/documents/settings',{headers:{Cookie:'cs_session=invalid'}})).status,401);
        assert.equal((await request('/api/stores/other/documents/settings')).status,403);
        assert.equal(queries.length,0,'Rejected requests must not read the settings key');
        const response=await request('/api/stores/de/documents/settings?store=other');assert.equal(response.status,200);assert.match(response.headers.get('cache-control'),/no-store/);
        const result=await response.json();assert.deepEqual(Object.keys(result).sort(),['revision','value']);assert.equal(result.revision,1);assert.deepEqual(result.value,expected);
        assert.equal(result.value.settings.invoiceDetails.logoDataUrl===logo,true,'Settings must retain the stored logo for read-modify-write');
        assert.equal(result.value.settings.template.accentColor,undefined,'Reading must not normalize or replace the stored settings');
        assert.equal(JSON.stringify(result).includes('private-customer@example.invalid'),false);assert.equal(JSON.stringify(result).includes('fixture-only-must-not-be-returned'),false);
        assert.equal(queries.length,1);assert.deepEqual(queries[0].params,['de','commerce-documents-de']);
        const adminCookie=`cs_session=${signToken({role:'admin'},config.authSecret)}`;
        const missing=await request('/api/stores/other/documents/settings',{headers:{Cookie:adminCookie}});assert.equal(missing.status,200);assert.deepEqual(await missing.json(),{value:{settings:{}},revision:0});
        assert.equal(queries.length,2);assert.deepEqual(queries[1].params,['other','commerce-documents-other']);
      }finally{store.pool.query=originalQuery;store.state=originalState;}
      assert.deepEqual(await businessCounts(),before);assert.equal(await store.get('other','commerce-documents-other'),null);
    });
  }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await store.close();}
});
