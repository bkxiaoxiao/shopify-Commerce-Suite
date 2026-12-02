import test from 'node:test';
import assert from 'node:assert/strict';
import {renderInvoiceWorkspace,bindInvoiceWorkspace,regenerateInvoice} from '../ui/invoice-workspace.js';
import {setLanguage,translateError} from '../ui/i18n.js';

function ctxFor(store='ui-regenerate'){
 const settings={seller:{name:'Example company',address:['Example street 1'],countryCode:'DE'},delivery:{channel:'manual'}};
 return {store,icon:()=>'',read:(key,fallback)=>key===`commerce-documents-${store}`?{settings}:fallback,navigate:()=>{},toast:()=>{},runtime:{data:{orders:[],documents:[],connection:{connected:true}},currentStore:{currency:'EUR'},hydrate:async()=>{}}};
}
function fakeDocument(controls={}){return {documentElement:{lang:''},querySelector:selector=>controls[selector]||null,querySelectorAll:()=>[]};}
const preview=(source='shopify')=>({documentId:'document-1',documentVersion:0,settingsRevision:7,orderUpdatedAt:source==='shopify'?'2026-12-02T08:00:00Z':null,source,snapshot:{type:'invoice',number:'INV-2026-000002',currency:'EUR'},html:'<!doctype html><html><body><h1>Latest company & invoice</h1></body></html>'});

test('issued Shopify orders expose Regenerate in English and Chinese without offering it on uninvoiced rows',()=>{
 const ctx=ctxFor();ctx.runtime.data.orders=[{id:'gid://shopify/Order/1',name:'#SAMPLE-1',currency:'EUR',totalMinor:11900,financialStatus:'PAID',invoice:{id:'document-1',number:'INV-2026-000002'}},{id:'gid://shopify/Order/2',name:'#SAMPLE-2',currency:'EUR',totalMinor:11900,financialStatus:'PAID',invoiceEligibility:{eligible:true}}];
 setLanguage('en');let html=renderInvoiceWorkspace(ctx);assert.match(html,/data-invoice-action="regenerate:document-1"[^>]*>Regenerate</);assert.equal((html.match(/data-invoice-action="regenerate:/g)||[]).length,1);assert.match(html,/data-invoice-action="issue-order:gid:\/\/shopify\/Order\/2"/);
 setLanguage('zh');html=renderInvoiceWorkspace(ctx);assert.match(html,/data-invoice-action="regenerate:document-1"[^>]*>重新生成</);setLanguage('en');
});

test('issued documents offer regeneration for Shopify and manual invoices while keeping quotes and credits separate',async()=>{
 const originalDocument=globalThis.document,ctx=ctxFor('ui-regenerate-documents');let switchView;
 const tab={dataset:{invoiceAction:'view:documents'},isConnected:true,addEventListener:(name,fn)=>{switchView=fn;}};
 globalThis.document=fakeDocument();globalThis.document.querySelectorAll=selector=>selector==='#invoice-workspace [data-invoice-action]'?[tab]:[];
 ctx.runtime.data.orders=[{id:'gid://shopify/Order/1',currency:'EUR',totalMinor:11900,invoice:{id:'shopify-invoice',number:'INV-1'}}];
 ctx.runtime.data.documents=[{id:'shopify-invoice',snapshot:{type:'invoice',number:'INV-1',source:'shopify',orderId:'gid://shopify/Order/1',currency:'EUR',totalMinor:11900}},{id:'manual-invoice',snapshot:{type:'invoice',number:'INV-2',source:'manual',currency:'EUR',totalMinor:11900}},{id:'quote',snapshot:{type:'quote',number:'QUO-1',currency:'EUR',totalMinor:11900}},{id:'credit',snapshot:{type:'credit',number:'CN-1',currency:'EUR',totalMinor:11900}}];
 try{renderInvoiceWorkspace(ctx);bindInvoiceWorkspace(ctx);await switchView();const html=renderInvoiceWorkspace(ctx);assert.match(html,/regenerate:shopify-invoice/);assert.match(html,/regenerate:manual-invoice/);assert.doesNotMatch(html,/regenerate:(?:quote|credit)/);}finally{globalThis.document=originalDocument;}
});

test('regeneration opens a sandboxed latest-template review and confirms once with reviewed versions and a stable retry key',async()=>{
 const originalDocument=globalThis.document,ctx=ctxFor('ui-regenerate-review'),requests=[],messages=[];let modal,release,confirmCalls=0;
 const save={textContent:'',isConnected:true,setAttribute:()=>{},removeAttribute:()=>{}},reload={disabled:false,isConnected:true,addEventListener:()=>{}};
 globalThis.document=fakeDocument({'#modal-save':save,'#invoice-regenerate-refresh':reload});
 ctx.openModal=(title,html,onSave)=>{modal={title,html,onSave};};ctx.toast=text=>messages.push(text);
 ctx.api=async(path,options)=>{requests.push({path,options});if(path.endsWith('/preview'))return preview();confirmCalls++;return new Promise(resolve=>{release=()=>resolve({document:{snapshot:{number:'INV-2026-000002'}}});});};
 try{
  await regenerateInvoice(ctx,'document-1');assert.equal(requests.length,1,'Opening review must not regenerate');assert.match(modal.html,/sandbox=""/);assert.match(modal.html,/referrerpolicy="no-referrer"/);assert.match(modal.html,/srcdoc="&lt;!doctype html&gt;/);assert.match(modal.html,/INV-2026-000002/);assert.match(modal.html,/No email will be sent/);assert.equal(save.textContent,'Regenerate invoice');
  const first=modal.onSave();assert.equal(await modal.onSave(),false);assert.equal(confirmCalls,1);assert.equal(reload.disabled,true);assert.equal(save.disabled,true);assert.equal(save.textContent,'Regenerating…');
  const request=requests[1];assert.equal(request.path,'/api/stores/ui-regenerate-review/documents/document-1/regenerate');assert.deepEqual(request.options.body,{expectedDocumentVersion:0,expectedSettingsRevision:7,expectedOrderUpdatedAt:'2026-12-02T08:00:00Z'});assert.ok(request.options.headers['Idempotency-Key']);
  release();await first;assert.equal(reload.disabled,false);assert.equal(save.disabled,false);assert.equal(save.textContent,'Regenerate invoice');assert.match(messages[0],/Invoice regenerated: INV-2026-000002/);assert.ok(requests.every(x=>!x.path.endsWith('/send')));
 }finally{globalThis.document=originalDocument;}
});

test('manual regeneration uses the saved financial source and retries an uncertain response with the same idempotency key',async()=>{
 const originalDocument=globalThis.document,ctx=ctxFor('ui-regenerate-retry'),requests=[];let modal,attempt=0;
 globalThis.document=fakeDocument();ctx.openModal=(title,html,onSave)=>{modal={html,onSave};};
 ctx.api=async(path,options)=>{requests.push({path,options});if(path.endsWith('/preview'))return preview('manual');if(attempt++===0)throw new Error('Temporary request failure');return {document:{snapshot:{number:'INV-2026-000002'}},reused:true};};
 try{await regenerateInvoice(ctx,'document-1');assert.match(modal.html,/saved manual-invoice items and amounts/);await assert.rejects(modal.onSave(),/Temporary request failure/);await modal.onSave();assert.equal(requests[1].options.headers['Idempotency-Key'],requests[2].options.headers['Idempotency-Key']);assert.equal(requests[1].options.body.expectedOrderUpdatedAt,null);}finally{globalThis.document=originalDocument;}
});

test('a mismatched document or missing reviewed version cannot open a regeneration confirmation',async()=>{
 const ctx=ctxFor('ui-regenerate-invalid');let opened=false;ctx.openModal=()=>{opened=true;};
 for(const response of [{...preview(),documentId:'another-document'},{...preview(),documentVersion:undefined},{...preview(),settingsRevision:undefined},{...preview(),orderUpdatedAt:null},{...preview(),html:' '}]){ctx.api=async()=>response;await assert.rejects(regenerateInvoice(ctx,'document-1'),/preview is unavailable/);}
 assert.equal(opened,false);
 setLanguage('zh');assert.equal(translateError('Invoice settings changed since preview. Refresh and review it again.'),'模板或开票资料在预览后发生变化，请刷新预览并重新核对。');assert.equal(translateError('Invoice version range is exhausted'),'发票版本已达到支持上限，请联系管理员。');setLanguage('en');assert.equal(translateError('Invoice changed since preview. Refresh and review it again.'),'Invoice changed since preview. Refresh and review it again.');
});
