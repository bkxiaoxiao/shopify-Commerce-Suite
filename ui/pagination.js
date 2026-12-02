import {t,registerTranslations} from './i18n.js';

registerTranslations({
  '当前列表第 {from}–{to} 条，共 {count} 条':'Showing {from}–{to} of {count} in this list',
  '第 {page} / {pages} 页':'Page {page} of {pages}',
  '分页':'Pagination',
  '上一页':'Previous',
  '下一页':'Next',
});

export const TABLE_PAGE_SIZE=20;
const states=new Map();
const identity=(store,key)=>JSON.stringify([store,key]);
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

export function paginateRows(store,key,rows){
  const source=Array.isArray(rows)?rows:[],total=source.length,pageCount=Math.max(1,Math.ceil(total/TABLE_PAGE_SIZE));
  const page=Math.max(1,Math.min(states.get(identity(store,key))?.page||1,pageCount));
  states.set(identity(store,key),{page,pageCount});
  const start=(page-1)*TABLE_PAGE_SIZE;
  return {items:source.slice(start,start+TABLE_PAGE_SIZE),page,pageCount,total,from:total?start+1:0,to:Math.min(start+TABLE_PAGE_SIZE,total),hasPrevious:page>1,hasNext:page<pageCount};
}

export function paginationMarkup(key,page,label){
  if(page.total<=TABLE_PAGE_SIZE)return '';
  const button=(direction,text,disabled)=>`<button type="button" class="button" data-table-page-key="${esc(key)}" data-table-page-direction="${direction}" ${disabled?'disabled':''}>${t(text)}</button>`;
  return `<nav class="table-pagination" aria-label="${esc(label)} · ${t('分页')}" data-table-pagination="${esc(key)}"><span role="status">${t('当前列表第 {from}–{to} 条，共 {count} 条',{from:page.from,to:page.to,count:page.total})}</span><div>${button('previous','上一页',!page.hasPrevious)}<span class="table-page-position">${t('第 {page} / {pages} 页',{page:page.page,pages:page.pageCount})}</span>${button('next','下一页',!page.hasNext)}</div></nav>`;
}

export function bindPagination(root,store,onChange){
  if(!root?.querySelectorAll)return;
  for(const button of root.querySelectorAll('[data-table-page-key][data-table-page-direction]')){
    const key=button.dataset?.tablePageKey,direction=button.dataset?.tablePageDirection;
    if(!key||!['previous','next'].includes(direction)||button.dataset.tablePageBound)continue;
    button.dataset.tablePageBound='true';
    button.addEventListener('click',event=>{
      event.preventDefault();if(button.disabled)return;
      const id=identity(store,key),before=states.get(id);if(!before)return;
      const page=Math.max(1,Math.min(before.page+(direction==='next'?1:-1),before.pageCount));if(page===before.page)return;
      states.set(id,{...before,page});
      try{onChange({key,page});}catch(error){states.set(id,before);throw error;}
      // Keep keyboard focus on this table after its controls are replaced.
      const owner=root.ownerDocument||globalThis.document;
      const controls=[...(owner?.querySelectorAll?.('[data-table-page-key][data-table-page-direction]')||[])].filter(control=>control.dataset?.tablePageKey===key&&!control.disabled);
      (controls.find(control=>control.dataset.tablePageDirection===direction)||controls[0])?.focus?.({preventScroll:true});
    });
  }
}
