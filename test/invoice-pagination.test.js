import test from 'node:test';
import assert from 'node:assert/strict';
import {renderInvoiceWorkspace,bindInvoiceWorkspace} from '../ui/invoice-workspace.js';
import {setLanguage} from '../ui/i18n.js';

function ctxFor(store,count=21){
 const settings={seller:{name:'Example company',address:['Example street 1'],countryCode:'DE'},delivery:{channel:'manual'}};
 const documents=Array.from({length:count},(_,index)=>({id:`${store}-document-${index+1}`,snapshot:{type:'invoice',number:`SAMPLE-${index+1}`,source:'manual',customer:{name:`Sample customer ${index+1}`},currency:'EUR',totalMinor:11900,issuedAt:'2026-12-01'}}));
 const calls=[],requests=[];
 return {store,calls,requests,icon:()=>'',read:(key,fallback)=>key===`commerce-documents-${store}`?{settings}:key==='last-order-sync'?{syncId:'fictional-import-complete',status:'complete',complete:true,updatedAt:'2026-12-01T00:00:00Z'}:fallback,navigate:page=>calls.push(page),toast:()=>{},api:async(...args)=>{requests.push(args);throw new Error('Changing a displayed page must not call an API');},runtime:{data:{orders:[],documents,connection:{connected:true}},currentStore:{currency:'EUR'},hydrate:async()=>{}}};
}
function control(dataset={}){
 return {dataset,disabled:false,isConnected:true,listeners:{},addEventListener(name,handler){this.listeners[name]=handler;},setAttribute(){},removeAttribute(){},hasAttribute(name){return name==='disabled'&&this.disabled;},getAttribute(name){return name==='data-table-page-key'?this.dataset.tablePageKey:name==='data-table-page-direction'?this.dataset.tablePageDirection:null;},closest(){return this;},async click(){const handler=this.listeners.click||this.onclick;assert.equal(typeof handler,'function','A rendered pagination control must be bound');await handler({target:this,currentTarget:this,preventDefault(){}});}};
}
function fixture(ctx){
 const tab=control({invoiceAction:'view:documents'}),workspace={dataset:{store:ctx.store},buttons:[],listeners:{},querySelectorAll(){return this.buttons;},querySelector(){return null;},contains(node){return this.buttons.includes(node);},addEventListener(name,handler){this.listeners[name]=handler;}};
 const fakeDocument={documentElement:{lang:''},querySelector:selector=>selector==='#invoice-workspace'?workspace:null,querySelectorAll:selector=>selector==='#invoice-workspace [data-invoice-action]'?[tab]:[]};
 function bindFromHtml(html){
  workspace.buttons=[...html.matchAll(/<button\b[^>]*>/g)].filter(match=>/data-table-page-key=/.test(match[0])).map(match=>{const key=/data-table-page-key="([^"]+)"/.exec(match[0]),direction=/data-table-page-direction="([^"]+)"/.exec(match[0]);assert.ok(key&&direction);return control({tablePageKey:key[1],tablePageDirection:direction[1]});});
  bindInvoiceWorkspace(ctx);
 }
 return {fakeDocument,workspace,tab,bindFromHtml};
}
async function showDocuments(ctx){
 const f=fixture(ctx);globalThis.document=f.fakeDocument;renderInvoiceWorkspace(ctx);bindInvoiceWorkspace(ctx);await f.tab.click();return f;
}
const bodyRows=html=>(/<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1].match(/<tr>/g)||[]).length;

test('issued documents show exactly twenty records per page and page-two actions keep the actual document identity',async()=>{
 const previousDocument=globalThis.document,ctx=ctxFor('invoice-pages');setLanguage('en');
 ctx.rerender=()=>ctx.calls.push('rerender');
 try{
  const f=await showDocuments(ctx);let html=renderInvoiceWorkspace(ctx);assert.equal(bodyRows(html),20);assert.match(html,/download:invoice-pages-document-20/);assert.doesNotMatch(html,/download:invoice-pages-document-21/);assert.match(html,/data-table-page-key="issued-documents"/);
  f.bindFromHtml(html);const next=f.workspace.buttons.find(button=>button.dataset.tablePageDirection==='next');assert.ok(next);await next.click();
  html=renderInvoiceWorkspace(ctx);assert.equal(bodyRows(html),1);assert.match(html,/data-invoice-action="download:invoice-pages-document-21"/);assert.match(html,/data-invoice-action="regenerate:invoice-pages-document-21"/);assert.match(html,/data-production="send-document:invoice-pages-document-21"/);assert.doesNotMatch(html,/download:invoice-pages-document-1"/);assert.deepEqual(ctx.calls,['documents','rerender'],'Paging should redraw in place instead of navigating to the page header');
  ctx.runtime.data.documents=ctx.runtime.data.documents.slice(0,5);html=renderInvoiceWorkspace(ctx);assert.equal(bodyRows(html),5);assert.match(html,/download:invoice-pages-document-1"/);assert.doesNotMatch(html,/data-table-page-key/,'A refreshed short list must clamp back to its only page');
  assert.deepEqual(ctx.requests,[],'Pagination must never create or fetch invoices');
 }finally{globalThis.document=previousDocument;setLanguage('en');}
});

test('issued-document page state is separate for each store and short tables do not display a pager',async()=>{
 const previousDocument=globalThis.document;setLanguage('en');
 try{
  const a=ctxFor('invoice-store-a'),fa=await showDocuments(a);let html=renderInvoiceWorkspace(a);fa.bindFromHtml(html);await fa.workspace.buttons.find(button=>button.dataset.tablePageDirection==='next').click();assert.match(renderInvoiceWorkspace(a),/download:invoice-store-a-document-21/);
  const b=ctxFor('invoice-store-b',20);await showDocuments(b);html=renderInvoiceWorkspace(b);assert.equal(bodyRows(html),20);assert.match(html,/download:invoice-store-b-document-1"/);assert.doesNotMatch(html,/invoice-store-a-document|data-table-page-key/);
  await showDocuments(a);html=renderInvoiceWorkspace(a);assert.equal(bodyRows(html),1);assert.match(html,/download:invoice-store-a-document-21/);assert.doesNotMatch(html,/invoice-store-b-document/);
 }finally{globalThis.document=previousDocument;setLanguage('en');}
});
