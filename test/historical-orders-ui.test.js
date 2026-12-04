import test from 'node:test';
import assert from 'node:assert/strict';
import {renderInvoiceWorkspace,bindInvoiceWorkspace} from '../ui/invoice-workspace.js';
import {setLanguage,translateError} from '../ui/i18n.js';

const order=index=>({id:`gid://shopify/Order/${index}`,name:`#SAMPLE-${index}`,createdAt:'2025-01-01T00:00:00Z',customer:{name:`Sample ${index}`,email:`sample-${index}@example.invalid`},financialStatus:'paid',currency:'EUR',totalMinor:11900,invoiceEligibility:{eligible:true}});
const page=(from,total=1005,extra={})=>({orders:Array.from({length:Math.min(20,Math.max(0,total-from+1))},(_,i)=>order(from+i)),total,unfilteredTotal:total,page:Math.max(1,Math.ceil(from/20)),pageSize:20,pageCount:Math.max(1,Math.ceil(total/20)),...extra});
function context(store,api,extra={}){
 const settings={seller:{name:'Sample GmbH',address:['Sample street 1'],countryCode:'DE'},delivery:{channel:'manual'}};
 const payload=page(1),calls=[];
 return {store,calls,icon:()=>'',read:(key,fallback)=>key===`commerce-documents-${store}`?{settings}:key==='last-order-sync'?{syncId:'sample-import',scope:'all',status:'complete',complete:true,count:1005,updatedAt:'2026-12-01T00:00:00Z',...extra.sync}:fallback,navigate:()=>{},toast:()=>{},api:async(...args)=>{calls.push(args);if(args[0].endsWith('/orders/access'))return extra.access||{allOrders:true};return api(...args);},runtime:{data:{orders:payload.orders,ordersPage:payload,documents:[],connection:{connected:true}},currentStore:{currency:'EUR'},hydrate:async()=>{}}};
}
function node(dataset={}){return {dataset,disabled:false,isConnected:true,listeners:{},addEventListener(name,handler){this.listeners[name]=handler;},async emit(name){return this.listeners[name]?.({target:this,currentTarget:this,preventDefault(){}});},async click(){assert.equal(this.disabled,false);await this.emit('click');}};}
const buttons=html=>[...html.matchAll(/<button\b[^>]*data-invoice-action="([^"]+)"[^>]*>/g)].map(match=>Object.assign(node({invoiceAction:match[1]}),{disabled:/\sdisabled(?:\s|>)/.test(match[0])}));
function dom(ctx){
 const workspace={dataset:{store:ctx.store},querySelectorAll:()=>[]},search=node(),filter=node();
 const container={html:'',nodes:[],get innerHTML(){return this.html;},set innerHTML(value){this.nodes.forEach(n=>n.isConnected=false);this.html=value;this.nodes=buttons(value);}};
 const status={html:'',nodes:[],get innerHTML(){return this.html;},set innerHTML(value){this.nodes.forEach(n=>n.isConnected=false);this.html=value;this.nodes=buttons(value);}};
 let top=[];
 const all=()=>[...top,...container.nodes,...status.nodes];
 const document={documentElement:{lang:''},querySelector(selector){if(selector==='#invoice-workspace')return workspace;if(selector==='#invoice-order-list')return container;if(selector==='.invoice-import-status')return status;if(selector==='[name="orderSearch"]')return search;if(selector==='#invoice-order-filter')return filter;if(selector==='[data-invoice-action="sync-orders"]')return all().find(n=>n.dataset.invoiceAction==='sync-orders');return null;},querySelectorAll(selector){if(selector==='#invoice-workspace [data-invoice-action]')return all();return [];}};
 function mount(next=ctx){ctx=next;workspace.dataset.store=ctx.store;const html=renderInvoiceWorkspace(ctx);top.forEach(n=>n.isConnected=false);top=buttons(html).filter(n=>!['previous-page','next-page','reload-orders'].includes(n.dataset.invoiceAction)&&!n.dataset.invoiceAction.startsWith('issue-order:')&&!n.dataset.invoiceAction.startsWith('download:')&&!n.dataset.invoiceAction.startsWith('regenerate:')&&!n.dataset.invoiceAction.startsWith('check-order-access'));
  container.innerHTML=html;status.innerHTML='';bindInvoiceWorkspace(ctx);return html;}
 return {document,container,status,search,filter,mount,button:action=>all().find(n=>n.dataset.invoiceAction===action)};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const debounce=()=>new Promise(resolve=>setTimeout(resolve,275));
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

test('historical order pages use server totals and filters beyond the bootstrap twenty rows',async()=>{
 const prior=globalThis.document;setLanguage('en');
 const ctx=context('history-pages',async path=>{const url=new URL(path,'https://example.invalid');if(url.searchParams.get('filter')==='ready')return page(1,2,{orders:[order(1001),order(1005)],unfilteredTotal:1005});return page((Number(url.searchParams.get('page'))-1)*20+1);});
 const f=dom(ctx);globalThis.document=f.document;
 try{
  let html=f.mount();await settle();assert.match(html,/Shopify orders <span>1005<\/span>/);assert.match(html,/Showing 1–20 of 1005/);
  await f.button('next-page').click();html=renderInvoiceWorkspace(ctx);assert.match(html,/Showing 21–40 of 1005/);assert.match(html,/issue-order:gid:\/\/shopify\/Order\/21"/);assert.doesNotMatch(html,/issue-order:gid:\/\/shopify\/Order\/1"/);
  f.filter.value='ready';await f.filter.emit('change');await settle();html=renderInvoiceWorkspace(ctx);assert.match(html,/Shopify orders <span>1005<\/span>/);assert.match(html,/Showing 1–2 of 2/);assert.match(html,/issue-order:gid:\/\/shopify\/Order\/1005"/);
  assert.ok(ctx.calls.some(([path])=>path.includes('/orders?page=2&search=&filter=all')));assert.ok(ctx.calls.some(([path])=>path.includes('/orders?page=1&search=&filter=ready')));assert.ok(ctx.calls.every(([,options])=>!options?.method||options.method==='GET'),'Browsing never creates invoices or sync jobs');
 }finally{globalThis.document=prior;setLanguage('en');}
});

test('late search results cannot replace a newer query or another store',async()=>{
 const prior=globalThis.document;setLanguage('en');const pending=[];
 const a=context('history-search-a',path=>{const next=deferred();pending.push({path,...next});return next.promise;}),b=context('history-search-b',async()=>page(1,1,{orders:[order(7001)],unfilteredTotal:1}));
 b.runtime.data.ordersPage=page(1,1,{orders:[order(7001)],unfilteredTotal:1});b.runtime.data.orders=b.runtime.data.ordersPage.orders;
 const f=dom(a);globalThis.document=f.document;
 try{
  f.mount();await settle();f.search.value='old';await f.search.emit('input');await debounce();assert.equal(pending.length,1);
  f.search.value='latest';await f.search.emit('input');await debounce();assert.equal(pending.length,2);
  pending[1].resolve(page(1,1,{orders:[order(9005)],unfilteredTotal:1005}));await settle();assert.match(renderInvoiceWorkspace(a),/SAMPLE-9005/);
  pending[0].resolve(page(1,1,{orders:[order(2)],unfilteredTotal:1005}));await settle();let html=renderInvoiceWorkspace(a);assert.match(html,/SAMPLE-9005/);assert.doesNotMatch(html,/SAMPLE-2<\/strong>/);
  f.search.value='third';await f.search.emit('input');await debounce();assert.equal(pending.length,3);f.mount(b);await settle();const before=f.container.innerHTML;
  pending[2].resolve(page(1,1,{orders:[order(9900)],unfilteredTotal:1005}));await settle();assert.equal(f.container.innerHTML,before,'The previous store must not redraw the active store');html=renderInvoiceWorkspace(b);assert.match(html,/SAMPLE-7001/);assert.doesNotMatch(html,/latest|SAMPLE-9900|SAMPLE-9005/);
 }finally{globalThis.document=prior;setLanguage('en');}
});

test('missing full-history permission is actionable and a completed legacy import never claims complete history',async()=>{
 const prior=globalThis.document;setLanguage('en');const ctx=context('history-permission',async()=>{throw new Error('No paging expected');},{access:{allOrders:false},sync:{scope:undefined,count:50}}),f=dom(ctx);globalThis.document=f.document;
 try{
  f.mount();await settle();let html=renderInvoiceWorkspace(ctx);assert.match(html,/read_all_orders/);assert.match(html,/Enable and release this permission/);assert.match(html,/previous import covered only the last 60 days/);assert.doesNotMatch(html,/Full order-history import completed/);assert.equal(f.button('sync-orders').disabled,true);
  setLanguage('zh');html=renderInvoiceWorkspace(ctx);assert.match(html,/尚未授予全历史订单权限/);assert.match(html,/上次导入仅包含最近 60 天/);assert.doesNotMatch(html,/全店历史订单导入已完成/);
 }finally{globalThis.document=prior;setLanguage('en');}
});


test('full-history permission failures retain exact English and explain the required grants in Chinese',()=>{
 const messages=[
  ['Full order history requires read_all_orders and read_orders. Release the updated Shopify app permissions, approve them for this store, then retry.','读取全店历史订单需要 read_all_orders 和 read_orders 权限。请发布更新后的 Shopify 应用权限，为此店铺批准权限后重试。'],
  ['Full order history requires the read_all_orders and read_orders permissions. Release the updated Shopify app permissions and reconnect this store.','读取全店历史订单需要 read_all_orders 和 read_orders 权限。请发布更新后的 Shopify 应用权限，并重新连接此店铺。'],
 ];
 try{for(const [en,zh]of messages){setLanguage('en');assert.equal(translateError(en),en);setLanguage('zh');assert.equal(translateError(en),zh);}}finally{setLanguage('en');}
});


test('the US year range stays explicit in English and Chinese without claiming full-history completion',async()=>{
 const prior=globalThis.document;setLanguage('en');
 const ctx=context('history-year-complete',async()=>{throw new Error('No paging expected');},{sync:{scope:'year',year:2026,count:300}}),f=dom(ctx);
 ctx.runtime.data.orderImportRange={scope:'year',year:2026};globalThis.document=f.document;
 try{
  f.mount();await settle();let html=renderInvoiceWorkspace(ctx);assert.match(html,/This store imports only orders from 2026 by default/);assert.match(html,/Order import for 2026 completed: 300 orders/);assert.doesNotMatch(html,/Full order-history import completed|Refresh to import all store orders/);
  setLanguage('zh');html=renderInvoiceWorkspace(ctx);assert.match(html,/此店铺默认只导入 2026 年订单/);assert.match(html,/2026 年订单导入已完成：300 条/);assert.doesNotMatch(html,/全店历史订单导入已完成|刷新将导入全店订单/);
 }finally{globalThis.document=prior;setLanguage('en');}
});

test('a long yearly import keeps polling after forty updates and reports its actual year',async()=>{
 const prior=globalThis.document,priorSetTimeout=globalThis.setTimeout,priorClearTimeout=globalThis.clearTimeout,scheduled=[];
 setLanguage('en');const ctx=context('history-year-running',async()=>page(1),{sync:{scope:'year',year:2026,status:'running',complete:false}}),f=dom(ctx);
 ctx.runtime.data.orderImportRange={scope:'year',year:2026};globalThis.document=f.document;
 globalThis.setTimeout=(fn,delay)=>{scheduled.push({fn,delay});return scheduled.length;};globalThis.clearTimeout=()=>{};
 try{
  f.mount();await settle();let html=renderInvoiceWorkspace(ctx);assert.match(html,/Importing orders from 2026/);assert.doesNotMatch(html,/Importing the full order history/);
  for(let index=0;index<42;index++){assert.equal(scheduled.length,1);const next=scheduled.shift();assert.equal(next.delay,5000);await next.fn();}
  assert.equal(scheduled.length,1,'A yearly history import must continue refreshing after the old forty-update cutoff');
  setLanguage('zh');html=renderInvoiceWorkspace(ctx);assert.match(html,/正在导入 2026 年订单/);assert.doesNotMatch(html,/正在导入全店历史订单/);assert.ok(ctx.calls.every(([,options])=>!options?.method||options.method==='GET'));
 }finally{globalThis.setTimeout=priorSetTimeout;globalThis.clearTimeout=priorClearTimeout;globalThis.document=prior;setLanguage('en');}
});
