import test from 'node:test';
import assert from 'node:assert/strict';
import {paginateRows,paginationMarkup,bindPagination} from '../ui/pagination.js';
import {renderProductionPage} from '../ui/production.js';
import {setLanguage} from '../ui/i18n.js';

function control(key,direction,disabled=false){const handlers={};return {dataset:{tablePageKey:key,tablePageDirection:direction},disabled,handlers,addEventListener:(type,fn)=>{handlers[type]=fn;},focus:()=>{}};}
function next(store,key,onChange=()=>{}){const button=control(key,'next'),root={querySelectorAll:()=>[button]};bindPagination(root,store,onChange);button.handlers.click({preventDefault(){}});return button;}
const rows=length=>Array.from({length},(_,index)=>({id:`record-${index+1}`}));

test('table paging preserves all rows in groups of 20, clamps after refresh and isolates stores and tables',()=>{
 const source=rows(45),original=structuredClone(source),store='pagination-boundaries';
 let page=paginateRows(store,'jobs',source);assert.equal(page.items.length,20);assert.equal(page.items.at(-1).id,'record-20');assert.equal(page.pageCount,3);assert.equal(page.from,1);assert.equal(page.to,20);
 next(store,'jobs');page=paginateRows(store,'jobs',source);assert.equal(page.page,2);assert.deepEqual(page.items.map(x=>x.id),source.slice(20,40).map(x=>x.id));
 assert.equal(paginateRows(store,'subscriptions',source).page,1);assert.equal(paginateRows('another-pagination-store','jobs',source).page,1);
 next(store,'jobs');page=paginateRows(store,'jobs',source);assert.equal(page.items.length,5);assert.equal(page.hasNext,false);assert.equal(page.to,45);
 let calls=0;next(store,'jobs',()=>calls++);assert.equal(calls,0,'Last-page clicks cannot advance or rerender');
 page=paginateRows(store,'jobs',rows(3));assert.equal(page.page,1);assert.equal(page.items.length,3);assert.equal(paginationMarkup('jobs',page,'Jobs'),'');assert.deepEqual(source,original);
 assert.equal(paginationMarkup('short',paginateRows(store,'short',rows(20)),'Short'),'');assert.equal(paginateRows(store,'empty',[]).from,0);
});

test('pagination controls localize labels, honor disabled controls and retain focus after in-place replacement',()=>{
 const store='pagination-keyboard',items=rows(21);let window=paginateRows(store,'jobs',items),controls=[],focused='';
 const owner={querySelectorAll:()=>controls},root={ownerDocument:owner,querySelectorAll:()=>controls};
 function render(){controls=[control('jobs','previous',!window.hasPrevious),control('jobs','next',!window.hasNext)];for(const button of controls)button.focus=()=>{focused=button.dataset.tablePageDirection;};}
 render();let changes=0;bindPagination(root,store,()=>{changes++;window=paginateRows(store,'jobs',items);render();});
 controls[0].handlers.click({preventDefault(){}});assert.equal(changes,0);
 controls[1].handlers.click({preventDefault(){}});assert.equal(changes,1);assert.equal(window.page,2);assert.equal(focused,'previous');
 setLanguage('en');let html=paginationMarkup('jobs',window,'Background jobs');assert.match(html,/Page 2 of 2/);assert.match(html,/Showing 21–21 of 21 in this list/);assert.match(html,/>Next<\/button>/);
 setLanguage('zh');html=paginationMarkup('jobs',window,'后台任务');assert.match(html,/第 2 \/ 2 页/);assert.match(html,/下一页/);setLanguage('en');
});

function context(store){
 const rules=Array.from({length:45},(_,i)=>({id:`rule-${i}`,name:`Rule ${i}`,countries:['DE'],kind:'flat',priceMinor:100}));
 const bundles=Array.from({length:45},(_,i)=>({id:`bundle-${i}`,name:`Bundle ${i}`,members:[],discount:10}));
 return {store,icon:()=>'',money:value=>String(value),read:(key,fallback)=>key===`shipping-rules-${store}`?rules:key===`commerce-bundles-${store}`?bundles:fallback,runtime:{currentStore:{name:'Fixture shop',currency:'EUR'},data:{connection:{connected:true},products:[],subscriptions:Array.from({length:25},(_,i)=>({id:`subscription-${i}`,email:`subscriber-${i}@example.invalid`,variantId:`variant-${i}`,active:true})),jobs:Array.from({length:45},(_,i)=>({id:`job-${i}`,kind:'sync',status:'failed',created_at:'2026-12-02T01:00:00Z'}))}}};
}

test('full production tables page independently and keep row actions linked to the visible records',()=>{
 const ctx=context('pagination-production');let html=renderProductionPage(ctx,'restock');assert.match(html,/retry:job-19/);assert.doesNotMatch(html,/retry:job-20/);assert.match(html,/subscriber-19@example.invalid/);assert.doesNotMatch(html,/subscriber-20@example.invalid/);
 next(ctx.store,'background-jobs');html=renderProductionPage(ctx,'restock');assert.match(html,/retry:job-20/);assert.doesNotMatch(html,/retry:job-0"/);assert.match(html,/subscriber-0@example.invalid/,'Another table must remain on its own page');
 next(ctx.store,'restock-subscriptions');html=renderProductionPage(ctx,'restock');assert.match(html,/subscriber-20@example.invalid/);assert.doesNotMatch(html,/subscriber-0@example.invalid/);
 html=renderProductionPage(ctx,'shipping');assert.match(html,/edit-rule:rule-19/);assert.doesNotMatch(html,/edit-rule:rule-20/);next(ctx.store,'shipping-rules');html=renderProductionPage(ctx,'shipping');assert.match(html,/edit-rule:rule-20/);
 html=renderProductionPage(ctx,'bundles');assert.match(html,/toggle-bundle:bundle-19/);assert.doesNotMatch(html,/toggle-bundle:bundle-20/);next(ctx.store,'bundle-definitions');html=renderProductionPage(ctx,'bundles');assert.match(html,/toggle-bundle:bundle-20/);
 assert.equal((renderProductionPage(ctx,'overview').match(/data-table-pagination=/g)||[]).length,0,'Short summary tables stay short');
});
